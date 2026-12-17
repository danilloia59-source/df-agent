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
const CHAVE_GROQ = 'gsk_groq_secreta';
const CHAVE_OPENROUTER = 'sk-or-openrouter-secreta';
const base = { APP_PASSWORD: 'senha-boa-123', AGENT_TOKEN: 'token-bom-com-20-caracteres' };

test('seletor (config): padrão continua o modelo sem filtro; Groq e OpenRouter aparecem com o motivo quando falta a chave', () => {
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
  const groq = info.presets.find((p) => p.id === 'groq-gpt-oss-120b');
  const open = info.presets.find((p) => p.id === 'openrouter-free');
  assert.equal(qwen.disponivel, true);
  assert.equal(qwen.ativo, true);
  assert.equal(qwen.padrao, true);
  assert.equal(groq.disponivel, false);
  assert.match(groq.motivo, /GROQ_API_KEY/);
  assert.equal(open.disponivel, false);
  assert.match(open.motivo, /OPENROUTER_API_KEY/);
  assert.ok(!JSON.stringify(info).includes(CHAVE_INFERWAY), 'nenhuma chave pode aparecer');
  assert.ok(!JSON.stringify(info).includes('apiKey'));

  const comChaves = carregarConfig({
    ...base,
    LLM_PROVIDER: 'custom',
    LLM_BASE_URL: 'https://api.inferway.ai/v1',
    LLM_MODEL: MODELO_SEM_FILTRO,
    LLM_API_KEY: CHAVE_INFERWAY,
    GROQ_API_KEY: CHAVE_GROQ,
    OPENROUTER_API_KEY: CHAVE_OPENROUTER,
  });
  const info2 = infoPublicaLLM(comChaves);
  assert.equal(info2.presetAtivo.id, PRESET_QWEN);
  assert.equal(info2.presets.find((p) => p.id === 'groq-gpt-oss-120b').disponivel, true);
  assert.equal(info2.presets.find((p) => p.id === 'openrouter-free').disponivel, true);
  for (const segredo of [CHAVE_INFERWAY, CHAVE_GROQ, CHAVE_OPENROUTER]) {
    assert.ok(!JSON.stringify(info2).includes(segredo), 'chave nunca vai para a sessão');
  }
});

test('seletor: escolher Groq ou OpenRouter vale para as próximas mensagens, fica salvo no banco e sobrevive a recarregar', async () => {
  let respostaInferway = 'Resposta Inferway (sem filtro).';
  let respostaGroq = 'Resposta Groq.';
  let respostaOpen = 'Resposta OpenRouter.';
  const fakeGroq = await iniciarFakeLLM(() => texto(respostaGroq));
  const fakeOpen = await iniciarFakeLLM(() => texto(respostaOpen));
  const amb = await criarAmbiente({
    handler: () => texto(respostaInferway),
    env: {
      SUMMARY_EVERY: '1000',
      LLM_PROVIDER: 'custom',
      LLM_MODEL: MODELO_SEM_FILTRO,
      LLM_API_KEY: CHAVE_INFERWAY,
      GROQ_API_KEY: CHAVE_GROQ,
      GROQ_BASE_URL: fakeGroq.url,
      OPENROUTER_API_KEY: CHAVE_OPENROUTER,
      OPENROUTER_BASE_URL: fakeOpen.url,
    },
  });
  try {
    let cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    assert.equal(r.dados.llm.presetAtivo.id, PRESET_QWEN);
    assert.equal(r.dados.llm.provedor, 'custom');
    const inicial = JSON.stringify(r.dados);
    for (const segredo of [CHAVE_INFERWAY, CHAVE_GROQ, CHAVE_OPENROUTER]) {
      assert.ok(!inicial.includes(segredo), 'a sessão não pode mostrar chave');
    }

    r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;

    // 1) Sem escolher nada: usa o padrão sem filtro (Inferway).
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Olá, sem filtro.' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, respostaInferway);
    assert.equal(amb.fake.chamadas.at(-1).body.model, MODELO_SEM_FILTRO);
    assert.equal(amb.fake.chamadas.at(-1).headers.authorization, `Bearer ${CHAVE_INFERWAY}`);

    // 2) Escolhe Groq no seletor: próxima mensagem vai para a Groq.
    r = await cliente.post('/api/modelo', { id: 'groq-gpt-oss-120b' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.llm.presetAtivo.id, 'groq-gpt-oss-120b');
    assert.equal(r.dados.llm.presetAtivo.selecionado, true);
    assert.equal(r.dados.llm.provedor, 'groq');
    assert.equal(r.dados.llm.modelo, 'openai/gpt-oss-120b');
    const textoGroq = JSON.stringify(r.dados);
    for (const segredo of [CHAVE_INFERWAY, CHAVE_GROQ, CHAVE_OPENROUTER]) {
      assert.ok(!textoGroq.includes(segredo));
    }
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Agora fale pela Groq.' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, respostaGroq);
    assert.equal(fakeGroq.chamadas.at(-1).body.model, 'openai/gpt-oss-120b');
    assert.equal(fakeGroq.chamadas.at(-1).headers.authorization, `Bearer ${CHAVE_GROQ}`);
    const chamadasInferway = amb.fake.chamadas.length;

    // 3) Recarregar a página e entrar de novo mantém o Groq salvo no banco.
    r = await cliente.get('/api/estado');
    assert.equal(r.dados.llm.presetAtivo.id, 'groq-gpt-oss-120b');
    const cliente2 = criarCliente(amb.base);
    r = await cliente2.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.dados.llm.presetAtivo.id, 'groq-gpt-oss-120b');
    cliente = cliente2;

    // 4) OpenRouter Free: usa modelo gratuito compatível e a chave do OpenRouter.
    r = await cliente.post('/api/modelo', { id: 'openrouter-free' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.llm.presetAtivo.id, 'openrouter-free');
    assert.equal(r.dados.llm.provedor, 'openrouter');
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Agora pelo OpenRouter.' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, respostaOpen);
    assert.equal(fakeOpen.chamadas.at(-1).body.model, 'openrouter/free');
    assert.equal(fakeOpen.chamadas.at(-1).headers.authorization, `Bearer ${CHAVE_OPENROUTER}`);

    // 5) Voltar para o sem filtro: próxima mensagem volta para a Inferway.
    r = await cliente.post('/api/modelo', { id: PRESET_QWEN });
    assert.equal(r.status, 200);
    assert.equal(r.dados.llm.presetAtivo.id, PRESET_QWEN);
    respostaInferway = 'De volta ao sem filtro.';
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Volte ao sem filtro.' });
    assert.equal(r.dados.mensagens.at(-1).conteudo, respostaInferway);
    assert.equal(amb.fake.chamadas.length, chamadasInferway + 1);
    assert.equal(amb.fake.chamadas.at(-1).body.model, MODELO_SEM_FILTRO);

    // A conversa inteira continua lá, sem perder mensagens nas trocas.
    r = await cliente.get(`/api/conversas/${conv}`);
    assert.equal(r.dados.mensagens.length, 8);
    assert.equal(fakeGroq.chamadas.length, 1);
    assert.equal(fakeOpen.chamadas.length, 1);

    // Modelo desconhecido ou indisponível é recusado com aviso claro.
    r = await cliente.post('/api/modelo', { id: 'nao-existe' });
    assert.equal(r.status, 400);
    r = await cliente.post('/api/modelo', { id: 'gemini-3.8-flash' });
    assert.equal(r.status, 400);
    assert.match(r.dados.erro, /não está disponível no servidor/);
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
  }
});

test('seletor: modelo escolhido que falha (cota/erro) avisa no chat e usa o próximo disponível sem perder a conversa', async () => {
  let falharInferway = true;
  let falharGroq = false;
  let falharOpen = false;
  const err429 = { __status: 429, __erro: 'quota exceeded' };
  const fakeGroq = await iniciarFakeLLM(() => (falharGroq ? err429 : texto('Resposta de reserva da Groq.')));
  const fakeOpen = await iniciarFakeLLM(() => (falharOpen ? err429 : texto('Resposta de reserva do OpenRouter.')));
  const amb = await criarAmbiente({
    handler: () => (falharInferway ? err429 : texto('Resposta de reserva sem filtro.')),
    env: {
      SUMMARY_EVERY: '1000',
      LLM_PROVIDER: 'custom',
      LLM_MODEL: MODELO_SEM_FILTRO,
      LLM_API_KEY: CHAVE_INFERWAY,
      GROQ_API_KEY: CHAVE_GROQ,
      GROQ_BASE_URL: fakeGroq.url,
      OPENROUTER_API_KEY: CHAVE_OPENROUTER,
      OPENROUTER_BASE_URL: fakeOpen.url,
    },
  });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    // 1) Padrão (Qwen sem filtro) falha com cota: usa a Groq e avisa em linguagem simples.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi, tudo bem?' });
    assert.equal(r.status, 200);
    let final = r.dados.mensagens.at(-1);
    assert.match(
      final.conteudo,
      /^> \*\*Aviso:\*\* o modelo escolhido \(Qwen 3\.8 27B Uncensored\) falhou agora \(limite de uso atingido\)\. Usei o Groq GPT-OSS 120B para continuar sem perder a conversa\./,
    );
    assert.match(final.conteudo, /Resposta de reserva da Groq\./);
    assert.ok(!final.conteudo.includes(CHAVE_INFERWAY) && !final.conteudo.includes(CHAVE_GROQ));
    assert.equal(r.dados.mensagens.at(-2).conteudo, 'Oi, tudo bem?', 'a mensagem do Danilo continua na conversa');
    assert.equal(amb.fake.chamadas.length, 2, 'cada modelo da Inferway é tentado uma vez antes de trocar');
    assert.equal(fakeGroq.chamadas.length, 1);
    assert.equal(fakeOpen.chamadas.length, 0, 'não chama o próximo quando o primeiro de reserva já deu certo');

    // 2) Escolhe Groq e a Groq falha: cai para o sem filtro, avisando.
    r = await cliente.post('/api/modelo', { id: 'groq-gpt-oss-120b' });
    assert.equal(r.status, 200);
    falharGroq = true;
    falharInferway = false;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Agora pela Groq.' });
    assert.equal(r.status, 200);
    final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /^> \*\*Aviso:\*\* o modelo escolhido \(Groq GPT-OSS 120B\) falhou agora \(limite de uso atingido\)\. Usei o Qwen 3\.8 27B Uncensored para continuar sem perder a conversa\./);
    assert.match(final.conteudo, /Resposta de reserva sem filtro\./);
    assert.equal(fakeGroq.chamadas.length, 2);

    // 3) Todos falham: erro claro (502), nada de chave vazando e histórico preservado.
    falharGroq = true;
    falharInferway = true;
    falharOpen = true;
    const antes = (await cliente.get(`/api/conversas/${conv}`)).dados.mensagens.length;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Todo mundo caiu.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Nenhum dos modelos disponíveis respondeu agora/);
    assert.match(r.dados.erro, /Groq GPT-OSS 120B/);
    for (const segredo of [CHAVE_INFERWAY, CHAVE_GROQ, CHAVE_OPENROUTER]) {
      assert.ok(!r.dados.erro.includes(segredo));
    }
    const depois = (await cliente.get(`/api/conversas/${conv}`)).dados.mensagens.length;
    assert.equal(depois, antes + 1, 'a mensagem do Danilo continua guardada para tentar de novo');
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
  }
});

test('seletor sem chaves extras: Groq e OpenRouter aparecem como indisponíveis e não aceitam escolha', async () => {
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
    const groq = r.dados.llm.presets.find((p) => p.id === 'groq-gpt-oss-120b');
    const open = r.dados.llm.presets.find((p) => p.id === 'openrouter-free');
    assert.equal(groq.disponivel, false);
    assert.match(groq.motivo, /GROQ_API_KEY/);
    assert.equal(open.disponivel, false);
    assert.match(open.motivo, /OPENROUTER_API_KEY/);
    assert.equal(r.dados.llm.presetAtivo.id, PRESET_QWEN);

    r = await cliente.post('/api/modelo', { id: 'openrouter-free' });
    assert.equal(r.status, 400);
    assert.match(r.dados.erro, /não está disponível no servidor/);
    assert.match(r.dados.erro, /OPENROUTER_API_KEY/);

    r = await cliente.post('/api/modelo', { id: 'groq-gpt-oss-120b' });
    assert.equal(r.status, 400);
    assert.match(r.dados.erro, /GROQ_API_KEY/);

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
