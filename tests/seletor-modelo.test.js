import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { PRESET_QWEN, carregarConfig, infoPublicaLLM } from '../src/config.js';
import {
  SENHA_TESTE,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  iniciarFakeLLM,
  texto,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

const MODELO_SEM_FILTRO = 'qwen/qwen4-35b-a3b-uncensored';
const CHAVE_INFERWAY = 'chave-inferway-secreta';
const CHAVE_MALIBU = 'malibu-secreta';
const base = { APP_PASSWORD: 'senha-boa-123', AGENT_TOKEN: 'token-bom-com-20-caracteres' };

test('seletor (config): padrão continua o modelo sem filtro; Groq e OpenRouter não aparecem mais', () => {
  const cfg = carregarConfig({
    ...base,
    LLM_PROVIDER: 'custom',
    LLM_BASE_URL: 'https://api.inferway.ai/v1',
    LLM_MODEL: MODELO_SEM_FILTRO,
    LLM_API_KEY: CHAVE_INFERWAY,
  });
  const info = infoPublicaLLM(cfg);
  assert.equal(info.presetAtivo.id, PRESET_QWEN, 'o padrão é o preset sem filtro');
  assert.ok(!info.presetAtivo.selecionado, 'o padrão não é uma escolha salva');
  assert.equal(info.modelo, MODELO_SEM_FILTRO);
  const qwen = info.presets.find((p) => p.id === PRESET_QWEN);
  assert.equal(qwen.disponivel, true);
  assert.equal(qwen.ativo, true);
  assert.equal(qwen.padrao, true);
  assert.ok(!info.presets.some((p) => /openrouter|groq/i.test(p.id)), 'Groq e OpenRouter saíram do seletor');
  assert.ok(!JSON.stringify(info).includes(CHAVE_INFERWAY), 'nenhuma chave pode aparecer');
  assert.ok(!JSON.stringify(info).includes('apiKey'));

  // Chaves antigas de Groq/OpenRouter no ambiente não voltam para o seletor.
  const comChavesAntigas = carregarConfig({
    ...base,
    LLM_PROVIDER: 'custom',
    LLM_BASE_URL: 'https://api.inferway.ai/v1',
    LLM_MODEL: MODELO_SEM_FILTRO,
    LLM_API_KEY: CHAVE_INFERWAY,
    GROQ_API_KEY: 'gsk_antiga',
    OPENROUTER_API_KEY: 'sk-or-antiga',
  });
  const info2 = infoPublicaLLM(comChavesAntigas);
  assert.equal(info2.presetAtivo.id, PRESET_QWEN);
  assert.ok(!info2.presets.some((p) => /openrouter|groq/i.test(p.id)));
  for (const segredo of [CHAVE_INFERWAY, 'gsk_antiga', 'sk-or-antiga']) {
    assert.ok(!JSON.stringify(info2).includes(segredo), 'chave nunca vai para a sessão');
  }
});

test('seletor: escolher o modelo sem filtro vale para as próximas mensagens, fica salvo no banco e sobrevive a recarregar', async () => {
  const amb = await criarAmbiente({
    handler: () => texto('Resposta Inferway (sem filtro).'),
    env: {
      SUMMARY_EVERY: '1000',
      LLM_PROVIDER: 'custom',
      LLM_MODEL: MODELO_SEM_FILTRO,
      LLM_API_KEY: CHAVE_INFERWAY,
    },
  });
  try {
    let cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    assert.equal(r.dados.llm.presetAtivo.id, PRESET_QWEN);
    assert.equal(r.dados.llm.provedor, 'custom');
    assert.ok(!JSON.stringify(r.dados).includes(CHAVE_INFERWAY), 'a sessão não pode mostrar chave');

    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    // Sem escolher nada: usa o padrão sem filtro (Inferway).
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Olá, sem filtro.' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Resposta Inferway (sem filtro).');
    assert.equal(amb.fake.chamadas.at(-1).body.model, MODELO_SEM_FILTRO);
    assert.equal(amb.fake.chamadas.at(-1).headers.authorization, `Bearer ${CHAVE_INFERWAY}`);

    // Escolhe o preset sem filtro no seletor: fica salvo no banco.
    r = await cliente.post('/api/modelo', { id: PRESET_QWEN });
    assert.equal(r.status, 200);
    assert.equal(r.dados.llm.presetAtivo.id, PRESET_QWEN);
    assert.ok(!JSON.stringify(r.dados).includes(CHAVE_INFERWAY));

    // Recarregar a página e entrar de novo mantém a escolha salva.
    r = await cliente.get('/api/estado');
    assert.equal(r.dados.llm.presetAtivo.id, PRESET_QWEN);
    const cliente2 = criarCliente(amb.base);
    r = await cliente2.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.dados.llm.presetAtivo.id, PRESET_QWEN);
    cliente = cliente2;

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'De novo.' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Resposta Inferway (sem filtro).');

    // Modelo desconhecido ou indisponível é recusado com aviso claro.
    r = await cliente.post('/api/modelo', { id: 'nao-existe' });
    assert.equal(r.status, 400);
    r = await cliente.post('/api/modelo', { id: 'gemini-3.8-flash' });
    assert.equal(r.status, 400);
    assert.match(r.dados.erro, /não está disponível no servidor/);
  } finally {
    await amb.fechar();
  }
});

test('seletor: modelo escolhido que falha (cota/erro) avisa no chat e usa a Malibu como reserva sem perder a conversa', async () => {
  let falharInferway = true;
  let falharMalibu = false;
  const err429 = { __status: 429, __erro: 'quota exceeded' };
  const fakeMalibu = await iniciarFakeLLM(() =>
    falharMalibu ? err429 : texto('Resposta de reserva da Malibu.'),
  );
  const amb = await criarAmbiente({
    handler: () => (falharInferway ? err429 : texto('Resposta de reserva sem filtro.')),
    env: {
      SUMMARY_EVERY: '1000',
      LLM_PROVIDER: 'custom',
      LLM_MODEL: MODELO_SEM_FILTRO,
      LLM_API_KEY: CHAVE_INFERWAY,
      MALIBU_API_KEY: CHAVE_MALIBU,
      MALIBU_BASE_URL: fakeMalibu.url,
    },
  });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    // 1) Padrão (Qwen sem filtro) falha com cota: usa a Malibu e avisa em linguagem simples.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi, tudo bem?' });
    assert.equal(r.status, 200);
    let final = r.dados.mensagens.at(-1);
    assert.match(
      final.conteudo,
      /^> \*\*Aviso:\*\* o modelo escolhido \(Qwen 3\.8 27B Uncensored\) falhou agora \(limite de uso atingido\)\. Usei o Malibu GLM-5\.3-Flash para continuar sem perder a conversa\./,
    );
    assert.match(final.conteudo, /Resposta de reserva da Malibu\./);
    assert.ok(!final.conteudo.includes(CHAVE_INFERWAY) && !final.conteudo.includes(CHAVE_MALIBU));
    assert.equal(r.dados.mensagens.at(-2).conteudo, 'Oi, tudo bem?', 'a mensagem do Danilo continua na conversa');
    assert.equal(amb.fake.chamadas.length, 2, 'cada modelo da Inferway é tentado uma vez antes de trocar');
    assert.equal(fakeMalibu.chamadas.length, 1);

    // 2) Todos falham: erro claro (502), nada de chave vazando e histórico preservado.
    falharMalibu = true;
    falharInferway = true;
    const antes = (await cliente.get(`/api/conversas/${conv}`)).dados.mensagens.length;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Todo mundo caiu.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Nenhum dos modelos disponíveis respondeu agora/);
    assert.match(r.dados.erro, /Malibu/);
    for (const segredo of [CHAVE_INFERWAY, CHAVE_MALIBU]) {
      assert.ok(!r.dados.erro.includes(segredo));
    }
    const depois = (await cliente.get(`/api/conversas/${conv}`)).dados.mensagens.length;
    assert.equal(depois, antes + 1, 'a mensagem do Danilo continua guardada para tentar de novo');
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});

test('seletor sem chaves extras: só o padrão sem filtro funciona e o padrão continua igual', async () => {
  const amb = await criarAmbiente({
    handler: () => texto('Resposta sem filtro.'),
    env: {
      SUMMARY_EVERY: '1000',
      LLM_PROVIDER: 'custom',
      LLM_MODEL: MODELO_SEM_FILTRO,
      LLM_API_KEY: CHAVE_INFERWAY,
    },
  });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    assert.equal(r.dados.llm.presetAtivo.id, PRESET_QWEN);
    assert.ok(!r.dados.llm.presets.some((p) => /groq|openrouter/i.test(p.id)));
    for (const id of ['groq-gpt-oss-120b', 'openrouter-free']) {
      r = await cliente.post('/api/modelo', { id });
      assert.equal(r.status, 400, `${id} não existe mais`);
      assert.match(r.dados.erro, /Modelo desconhecido/);
    }

    // O padrão sem filtro continua funcionando normalmente.
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Resposta sem filtro.');
    assert.equal(amb.fake.chamadas.at(-1).body.model, MODELO_SEM_FILTRO);
  } finally {
    await amb.fechar();
  }
});
