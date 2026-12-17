import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carregarConfig, opcoesRuntimeLLM } from '../src/config.js';
import { criarServidor } from '../src/server.js';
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
const MODELO_QWEN38 = 'inferway/qwen3.8-27b-uncensored';
const CHAVE_INFERWAY = 'chave-inferway-secreta-xyz';
const CHAVE_GROQ = 'gsk_groq_secreta_xyz';
const CHAVE_OPENROUTER = 'sk-or-openrouter-secreta-xyz';
const SEGREDOS = [CHAVE_INFERWAY, CHAVE_GROQ, CHAVE_OPENROUTER];

function envCadeia({ groqUrl, openUrl, qwen, comGroq = true, comOpen = true, extra = {} }) {
  const env = {
    SUMMARY_EVERY: '1000',
    LLM_PROVIDER: 'custom',
    LLM_MODEL: MODELO_SEM_FILTRO,
    LLM_API_KEY: CHAVE_INFERWAY,
    ...(qwen ? { LLM_BASE_URL: qwen.url } : {}),
    ...(comGroq ? { GROQ_API_KEY: CHAVE_GROQ, GROQ_BASE_URL: groqUrl } : {}),
    ...(comOpen ? { OPENROUTER_API_KEY: CHAVE_OPENROUTER, OPENROUTER_BASE_URL: openUrl } : {}),
    ...extra,
  };
  return env;
}

function semSegredo(valor) {
  const txt = typeof valor === 'string' ? valor : JSON.stringify(valor);
  for (const segredo of SEGREDOS) {
    assert.ok(!txt.includes(segredo), 'nenhuma chave pode aparecer em log, resposta ou banco');
  }
}

test('fallback: 429 da Inferway (limite diário) cai para a Groq e avisa em uma linha curta', async () => {
  const fakeGroq = await iniciarFakeLLM(() => texto('Resposta da Groq de reserva.'));
  const fakeOpen = await iniciarFakeLLM(() => texto('Resposta do OpenRouter.'));
  const amb = await criarAmbiente({
    handler: () => ({ __status: 429, __erro: 'daily token limit exceeded (quota)' }),
    env: envCadeia({ groqUrl: fakeGroq.url, openUrl: fakeOpen.url }),
  });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    semSegredo(r.dados);
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi, tudo bem?' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Groq de reserva\./);
    assert.match(final.conteudo, /Limite da Inferway atingido\. Resposta veio da Groq\./);
    // O aviso da missão 8 continua existindo, com a linha curta no fim, sem duplicar.
    assert.equal((final.conteudo.match(/\*\*Aviso:\*\*/g) || []).length, 1);
    assert.equal((final.conteudo.match(/Resposta veio da Groq\./g) || []).length, 1);
    semSegredo(final.conteudo);
    assert.equal(r.dados.mensagens.at(-2).conteudo, 'Oi, tudo bem?');

    // Ordem: qwen4 uma vez, qwen3.8 uma vez, Groq 1 vez, OpenRouter nem chamado.
    assert.equal(amb.fake.chamadas.length, 2);
    assert.equal(amb.fake.chamadas[0].body.model, MODELO_SEM_FILTRO);
    assert.equal(amb.fake.chamadas[1].body.model, MODELO_QWEN38);
    assert.equal(amb.fake.chamadas[0].headers.authorization, `Bearer ${CHAVE_INFERWAY}`);
    assert.equal(amb.fake.chamadas[1].headers.authorization, `Bearer ${CHAVE_INFERWAY}`);
    assert.equal(fakeGroq.chamadas.length, 1);
    assert.equal(fakeGroq.chamadas[0].body.model, 'openai/gpt-oss-120b');
    assert.equal(fakeGroq.chamadas[0].headers.authorization, `Bearer ${CHAVE_GROQ}`);
    assert.equal(fakeOpen.chamadas.length, 0);

    // A resposta guardada no banco também não tem chave.
    r = await cliente.get(`/api/conversas/${conv}`);
    semSegredo(r.dados);
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
  }
});

test('fallback: Inferway e Groq indisponíveis (429 e 5xx) caem para o OpenRouter Free', async () => {
  const fakeGroq = await iniciarFakeLLM(() => ({ __status: 503, __erro: 'service unavailable' }));
  const fakeOpen = await iniciarFakeLLM(() => texto('Resposta do OpenRouter de reserva.'));
  const amb = await criarAmbiente({
    handler: () => ({ __status: 429, __erro: 'quota exceeded' }),
    env: envCadeia({ groqUrl: fakeGroq.url, openUrl: fakeOpen.url }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Continue.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta do OpenRouter de reserva\./);
    assert.match(final.conteudo, /Limite da Inferway atingido\. Resposta veio do OpenRouter\./);
    semSegredo(final.conteudo);
    assert.equal(amb.fake.chamadas.length, 2, 'qwen4 e qwen3.8 tentados antes da Groq');
    assert.equal(fakeGroq.chamadas.length, 1);
    assert.equal(fakeOpen.chamadas.length, 1);
    assert.equal(fakeOpen.chamadas[0].body.model, 'openrouter/free');
    assert.equal(fakeOpen.chamadas[0].headers.authorization, `Bearer ${CHAVE_OPENROUTER}`);
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
  }
});

test('fallback: sem GROQ_API_KEY e OPENROUTER_API_KEY mostra o erro original, sem aviso de troca', async () => {
  const amb = await criarAmbiente({
    handler: () => ({ __status: 429, __erro: 'quota exceeded' }),
    env: envCadeia({ comGroq: false, comOpen: false }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Limite de uso do provedor atingido \(HTTP 429\)/);
    assert.ok(!/Nenhum dos modelos disponíveis/.test(r.dados.erro), 'com uma opção só, mantém o erro original');
    assert.ok(!/Resposta veio/.test(r.dados.erro));
    semSegredo(r.dados);
    // Só a Inferway foi chamada: qwen4 uma vez e qwen3.8 (último da fila) 2 vezes no 429.
    assert.equal(amb.fake.chamadas.length, 3);
    const conversa = await cliente.get(`/api/conversas/${conv}`);
    assert.equal(conversa.dados.mensagens.length, 1, 'a mensagem do Danilo fica guardada para tentar de novo');
  } finally {
    await amb.fechar();
  }
});

test('fallback: erro 400/413 de tamanho e recusa do modelo NÃO trocam de provedor', async () => {
  const fakeGroq = await iniciarFakeLLM(() => texto('Não deveria ser chamada.'));
  const fakeOpen = await iniciarFakeLLM(() => texto('Não deveria ser chamada.'));
  let modo = '400';
  const amb = await criarAmbiente({
    handler: () =>
      modo === '400'
        ? { __status: 400, __erro: 'maximum context length exceeded' }
        : modo === '413'
          ? { __status: 413, __erro: 'request entity too large' }
          : { __status: 403, __erro: 'content policy violation: blocked by safety filter' },
    env: envCadeia({ groqUrl: fakeGroq.url, openUrl: fakeOpen.url }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    // 400 de contexto
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Mensagem grande.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /HTTP 400/);
    assert.equal(amb.fake.chamadas.length, 1);
    assert.equal(fakeGroq.chamadas.length, 0);
    assert.equal(fakeOpen.chamadas.length, 0);

    // 413 de tamanho
    modo = '413';
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Outra grande.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /HTTP 413/);
    assert.equal(amb.fake.chamadas.length, 2);
    assert.equal(fakeGroq.chamadas.length, 0);
    assert.equal(fakeOpen.chamadas.length, 0);

    // Recusa do modelo (política de conteúdo)
    modo = 'recusa';
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Pedido recusado.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /HTTP 403/);
    assert.equal(fakeGroq.chamadas.length, 0, 'recusa do modelo não troca de provedor');
    assert.equal(fakeOpen.chamadas.length, 0);

    // Nenhuma das recusas gerou aviso de fallback no histórico.
    const conversa = await cliente.get(`/api/conversas/${conv}`);
    for (const m of conversa.dados.mensagens) {
      assert.ok(!/Resposta veio/.test(m.conteudo || ''));
    }
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
  }
});

test('fallback: escolha manual do seletor tem prioridade; as outras entram como reserva na mesma ordem', async () => {
  let respQwen = () => ({ __status: 429, __erro: 'quota exceeded' });
  let respGroq = () => texto('Resposta da Groq escolhida.');
  let respOpen = () => ({ __status: 429, __erro: 'rate limit exceeded' });
  const fakeGroq = await iniciarFakeLLM(() => respGroq());
  const fakeOpen = await iniciarFakeLLM(() => respOpen());
  const amb = await criarAmbiente({
    handler: () => respQwen(),
    env: envCadeia({ groqUrl: fakeGroq.url, openUrl: fakeOpen.url }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    // 1) Escolhe Groq: com Groq de pé, só a Groq responde.
    let r = await cliente.post('/api/modelo', { id: 'groq-gpt-oss-120b' });
    assert.equal(r.status, 200);
    semSegredo(r.dados);
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Pela Groq.' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Resposta da Groq escolhida.');
    assert.equal(fakeGroq.chamadas.length, 1);
    assert.equal(amb.fake.chamadas.length, 0, 'a escolhida é a primeira; a padrão nem é chamada');
    assert.equal(fakeOpen.chamadas.length, 0);

    // 2) Groq escolhida bate no limite: próxima reserva é o padrão (Inferway).
    respGroq = () => ({ __status: 429, __erro: 'quota exceeded' });
    respQwen = () => texto('Resposta da Inferway de reserva.');
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Groq caiu.' });
    assert.equal(r.status, 200);
    let final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Inferway de reserva\./);
    assert.match(final.conteudo, /Limite da Groq atingido\. Resposta veio da Inferway\./);
    assert.equal(fakeGroq.chamadas.length, 2);
    assert.equal(amb.fake.chamadas.length, 1);
    assert.equal(fakeOpen.chamadas.length, 0);
    // A escolha salva continua Groq (o fallback não muda o seletor).
    r = await cliente.get('/api/estado');
    assert.equal(r.dados.llm.presetAtivo.id, 'groq-gpt-oss-120b');

    // 3) Escolhe OpenRouter: ordem vira OpenRouter -> Inferway -> Groq.
    r = await cliente.post('/api/modelo', { id: 'openrouter-free' });
    assert.equal(r.status, 200);
    respOpen = () => ({ __status: 429, __erro: 'rate limit exceeded' });
    respQwen = () => ({ __status: 429, __erro: 'quota exceeded' });
    respGroq = () => texto('Resposta da Groq como terceira opção.');
    const chamadasQwenAntes = amb.fake.chamadas.length;
    const chamadasGroqAntes = fakeGroq.chamadas.length;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'OpenRouter caiu.' });
    assert.equal(r.status, 200);
    final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Groq como terceira opção\./);
    assert.match(final.conteudo, /Limite do OpenRouter atingido\. Resposta veio da Groq\./);
    assert.equal(fakeOpen.chamadas.length, 1, 'a escolhida é tentada uma vez antes de trocar');
    assert.equal(amb.fake.chamadas.length, chamadasQwenAntes + 2, 'qwen4 e qwen3.8 tentados antes da Groq');
    assert.equal(fakeGroq.chamadas.length, chamadasGroqAntes + 1);
    semSegredo(final.conteudo);
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
  }
});

test('fallback: nenhuma chave aparece em log, resposta ou banco, mesmo quando o provedor devolve a chave no erro', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'df-fallback-log-'));
  let modo = 'todos-falham';
  const fakeQwen = await iniciarFakeLLM(() =>
    modo === 'todos-falham'
      ? { __status: 429, __erro: `quota exceeded; key=${CHAVE_INFERWAY}` }
      : { __status: 429, __erro: `limite diário; token ${CHAVE_INFERWAY}` },
  );
  const fakeGroq = await iniciarFakeLLM(() =>
    modo === 'todos-falham'
      ? { __status: 500, __erro: `internal error; authorization Bearer ${CHAVE_GROQ}` }
      : texto('Resposta da Groq sem chave.'),
  );
  const fakeOpen = await iniciarFakeLLM(() => ({ __status: 401, __erro: `invalid api key ${CHAVE_OPENROUTER}` }));
  const logs = [];
  const capturador = {
    log: (...a) => logs.push(a.join(' ')),
    warn: (...a) => logs.push(a.join(' ')),
    error: (...a) => logs.push(a.join(' ')),
  };
  const config = carregarConfig({
    APP_PASSWORD: SENHA_TESTE,
    AGENT_TOKEN: 'token-do-agente-de-teste-123456',
    DATA_DIR: dir,
    SUMMARY_EVERY: '1000',
    TRUST_PROXY: '0',
    LLM_PROVIDER: 'custom',
    LLM_MODEL: MODELO_SEM_FILTRO,
    LLM_API_KEY: CHAVE_INFERWAY,
    LLM_BASE_URL: fakeQwen.url,
    GROQ_API_KEY: CHAVE_GROQ,
    GROQ_BASE_URL: fakeGroq.url,
    OPENROUTER_API_KEY: CHAVE_OPENROUTER,
    OPENROUTER_BASE_URL: fakeOpen.url,
  });
  const app = await criarServidor(config, { logger: capturador });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const cliente = criarCliente(`http://127.0.0.1:${app.server.address().port}`);
  try {
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    // 1) Todos falham e os provedores ecoam as chaves nos detalhes de erro.
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Todos caem.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Nenhum dos modelos disponíveis respondeu agora/);
    semSegredo(r.dados);
    semSegredo(logs);

    // 2) Inferway falha (ecoando a chave) e a Groq responde: aviso e banco limpos.
    modo = 'groq-ok';
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Groq assume.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Groq sem chave\./);
    assert.match(final.conteudo, /Limite da Inferway atingido\. Resposta veio da Groq\./);
    semSegredo(final.conteudo);
    semSegredo(logs);
    const conversa = await cliente.get(`/api/conversas/${conv}`);
    semSegredo(conversa.dados);
    const estado = await cliente.get('/api/estado');
    semSegredo(estado.dados);
  } finally {
    await app.fechar();
    await fakeQwen.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
    await rm(dir, { recursive: true, force: true });
  }
});


test('fallback: 429 no qwen4 cai para o qwen3.8 da Inferway antes da Groq, com a mesma URL e chave', async () => {
  const fakeGroq = await iniciarFakeLLM(() => texto('Não deveria ser chamada.'));
  const fakeOpen = await iniciarFakeLLM(() => texto('Não deveria ser chamada.'));
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === MODELO_QWEN38) return texto('Resposta do qwen3.8 da Inferway.');
      return { __status: 429, __erro: `quota diária do qwen4; key=${CHAVE_INFERWAY}` };
    },
    env: envCadeia({ groqUrl: fakeGroq.url, openUrl: fakeOpen.url }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta do qwen3\.8 da Inferway\./);
    assert.match(
      final.conteudo,
      /Limite da Inferway atingido\. Resposta veio da Inferway \(qwen3\.8-27b-uncensored\)\./,
    );
    // O aviso da missão 8 continua com uma única linha, sem duplicar.
    assert.equal((final.conteudo.match(/\*\*Aviso:\*\*/g) || []).length, 1);
    assert.equal((final.conteudo.match(/Resposta veio/g) || []).length, 1);
    semSegredo(final.conteudo);

    // Ordem: qwen4 falha 1 vez, qwen3.8 responde; Groq e OpenRouter nem são chamados.
    assert.equal(amb.fake.chamadas.length, 2);
    assert.equal(amb.fake.chamadas[0].body.model, MODELO_SEM_FILTRO);
    assert.equal(amb.fake.chamadas[1].body.model, MODELO_QWEN38);
    for (const chamada of amb.fake.chamadas) {
      assert.equal(chamada.headers.authorization, `Bearer ${CHAVE_INFERWAY}`, 'mesma chave da Inferway');
    }
    assert.equal(fakeGroq.chamadas.length, 0, 'qwen3.8 vem antes da Groq');
    assert.equal(fakeOpen.chamadas.length, 0);
    semSegredo((await cliente.get(`/api/conversas/${conv}`)).dados);
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
  }
});

test('fallback: se o qwen3.8 também falhar, cai para a Groq e registra o passo/provedor certos', async () => {
  const fakeGroq = await iniciarFakeLLM(() => texto('Resposta da Groq depois do qwen3.8.'));
  const fakeOpen = await iniciarFakeLLM(() => texto('Não deveria ser chamada.'));
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === MODELO_QWEN38) return { __status: 503, __erro: 'inferway qwen3.8 overloaded' };
      return { __status: 429, __erro: 'quota qwen4' };
    },
    env: envCadeia({ groqUrl: fakeGroq.url, openUrl: fakeOpen.url }),
  });
  try {
    // Metadado do fallback: qwen4 e qwen3.8 são passos distintos da Inferway.
    const resposta = await amb.app.llm.chat({ messages: [{ role: 'user', content: 'Oi.' }] });
    assert.equal(resposta.modelo, 'openai/gpt-oss-120b');
    assert.equal(resposta.provedor, 'groq');
    assert.equal(resposta.presetId, 'groq-gpt-oss-120b');
    assert.equal(resposta.fallback.deProvedor, 'custom');
    assert.equal(resposta.fallback.deModelo, MODELO_SEM_FILTRO);
    assert.equal(resposta.fallback.deId, 'qwen-3.8-27b-uncensored');
    assert.equal(resposta.fallback.paraProvedor, 'groq');
    assert.equal(resposta.fallback.paraModelo, 'openai/gpt-oss-120b');
    assert.equal(resposta.fallback.paraId, 'groq-gpt-oss-120b');
    assert.notEqual(resposta.fallback.deId, resposta.fallback.paraId);
    assert.match(resposta.fallback.avisoCurto, /^Limite da Inferway atingido\. Resposta veio da Groq\.$/);
    assert.equal(amb.fake.chamadas.length, 2);
    assert.deepEqual(
      amb.fake.chamadas.map((c) => c.body.model),
      [MODELO_SEM_FILTRO, MODELO_QWEN38],
    );
    assert.equal(fakeGroq.chamadas.length, 1);
    assert.equal(fakeOpen.chamadas.length, 0);

    // Pelo chat, o aviso e a ordem são os mesmos.
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi de novo.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Groq depois do qwen3\.8\./);
    assert.match(final.conteudo, /Limite da Inferway atingido\. Resposta veio da Groq\./);
    assert.equal(amb.fake.chamadas.length, 4);
    assert.equal(fakeGroq.chamadas.length, 2);
    assert.equal(fakeOpen.chamadas.length, 0);
    semSegredo(final.conteudo);
    semSegredo((await cliente.get(`/api/conversas/${conv}`)).dados);
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
  }
});

test('fallback: sem GROQ_API_KEY e com o qwen3.8 no limite, mostra o erro original da Inferway', async () => {
  const amb = await criarAmbiente({
    handler: (body) => ({
      __status: 429,
      __erro: body.model === MODELO_QWEN38 ? 'cota diária do qwen3.8 esgotada' : 'cota diária do qwen4 esgotada',
    }),
    env: envCadeia({ comGroq: false, comOpen: false }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Limite de uso do provedor atingido \(HTTP 429\)/);
    assert.ok(!/Nenhum dos modelos disponíveis/.test(r.dados.erro), 'sem reserva externa, mantém o erro original');
    assert.ok(!/Groq|OpenRouter/.test(r.dados.erro));
    semSegredo(r.dados);
    // qwen4 falha 1 vez; qwen3.8 é o último e tenta 2 vezes no 429.
    assert.equal(amb.fake.chamadas.length, 3);
    assert.deepEqual(
      amb.fake.chamadas.map((c) => c.body.model),
      [MODELO_SEM_FILTRO, MODELO_QWEN38, MODELO_QWEN38],
    );
    const conversa = await cliente.get(`/api/conversas/${conv}`);
    assert.equal(conversa.dados.mensagens.length, 1, 'a mensagem do Danilo continua guardada');
    assert.ok(!/Resposta veio/.test(conversa.dados.mensagens[0].conteudo || ''));
  } finally {
    await amb.fechar();
  }
});

test('fallback: se o qwen3.8 já é o modelo escolhido, a cadeia não repete o mesmo passo', async () => {
  const fakeGroq = await iniciarFakeLLM(() => texto('Resposta da Groq com qwen3.8 escolhido.'));
  const amb = await criarAmbiente({
    handler: () => ({ __status: 429, __erro: 'quota exceeded' }),
    env: envCadeia({
      groqUrl: fakeGroq.url,
      comOpen: false,
      extra: { LLM_MODEL: MODELO_QWEN38 },
    }),
  });
  try {
    const { opcoes } = opcoesRuntimeLLM(amb.config, '');
    assert.equal(opcoes.filter((o) => o.modelo === MODELO_QWEN38).length, 1, 'qwen3.8 aparece uma vez só');
    assert.equal(opcoes.filter((o) => o.modelo === MODELO_SEM_FILTRO).length, 0, 'não inclui o qwen4 quando o base é o qwen3.8');
    assert.ok(opcoes.some((o) => o.id === 'groq-gpt-oss-120b'));

    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Groq com qwen3\.8 escolhido\./);
    assert.match(final.conteudo, /Resposta veio da Groq\./);
    assert.equal(amb.fake.chamadas.length, 1, 'o qwen3.8 não é tentado duas vezes');
    assert.equal(amb.fake.chamadas[0].body.model, MODELO_QWEN38);
    assert.equal(fakeGroq.chamadas.length, 1);
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
  }
});
