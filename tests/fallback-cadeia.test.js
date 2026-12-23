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
const CHAVE_INFERWAY2 = 'chave-inferway2-secreta-xyz';
const CHAVE_MALIBU = 'malibu-secreta-xyz';
const SEGREDOS = [CHAVE_INFERWAY, CHAVE_INFERWAY2, CHAVE_MALIBU];

function envCadeia({ qwen, malibuUrl, conta2Modelo, comMalibu = true, comConta2 = false, extra = {} }) {
  return {
    SUMMARY_EVERY: '1000',
    LLM_PROVIDER: 'custom',
    LLM_MODEL: MODELO_SEM_FILTRO,
    LLM_API_KEY: CHAVE_INFERWAY,
    ...(qwen ? { LLM_BASE_URL: qwen.url } : {}),
    ...(comMalibu ? { MALIBU_API_KEY: CHAVE_MALIBU, MALIBU_BASE_URL: malibuUrl } : {}),
    ...(comConta2
      ? { LLM_API_KEY_2: CHAVE_INFERWAY2, LLM_MODEL_2: conta2Modelo || 'modelo-conta2' }
      : {}),
    ...extra,
  };
}

function semSegredo(valor) {
  const txt = typeof valor === 'string' ? valor : JSON.stringify(valor);
  for (const segredo of SEGREDOS) {
    assert.ok(!txt.includes(segredo), 'nenhuma chave pode aparecer em log, resposta ou banco');
  }
}

test('fallback: 429 da Inferway (limite diário) cai para a Malibu e avisa em uma linha curta', async () => {
  const fakeMalibu = await iniciarFakeLLM(() => texto('Resposta da Malibu de reserva.'));
  const amb = await criarAmbiente({
    handler: () => ({ __status: 429, __erro: 'daily token limit exceeded (quota)' }),
    env: envCadeia({ malibuUrl: fakeMalibu.url }),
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
    assert.match(final.conteudo, /Resposta da Malibu de reserva\./);
    assert.match(final.conteudo, /Limite da Inferway atingido\. Resposta veio da Malibu\./);
    assert.equal((final.conteudo.match(/\*\*Aviso:\*\*/g) || []).length, 1);
    assert.equal((final.conteudo.match(/Resposta veio da Malibu\./g) || []).length, 1);
    semSegredo(final.conteudo);
    assert.equal(r.dados.mensagens.at(-2).conteudo, 'Oi, tudo bem?');

    // Ordem: qwen4 uma vez, qwen3.8 uma vez, depois Malibu.
    assert.equal(amb.fake.chamadas.length, 2);
    assert.equal(amb.fake.chamadas[0].body.model, MODELO_SEM_FILTRO);
    assert.equal(amb.fake.chamadas[1].body.model, MODELO_QWEN38);
    assert.equal(amb.fake.chamadas[0].headers.authorization, `Bearer ${CHAVE_INFERWAY}`);
    assert.equal(amb.fake.chamadas[1].headers.authorization, `Bearer ${CHAVE_INFERWAY}`);
    assert.equal(fakeMalibu.chamadas.length, 1);
    assert.equal(fakeMalibu.chamadas[0].body.model, 'glm-5.3-flash-uncensored');
    assert.equal(fakeMalibu.chamadas[0].headers.authorization, `Bearer ${CHAVE_MALIBU}`);

    // A resposta guardada no banco também não tem chave.
    r = await cliente.get(`/api/conversas/${conv}`);
    semSegredo(r.dados);
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});

test('fallback: Inferway indisponível (429 e 5xx) cai para a Malibu Free', async () => {
  const fakeMalibu = await iniciarFakeLLM(() => texto('Resposta da Malibu de reserva.'));
  const amb = await criarAmbiente({
    handler: (body) =>
      body.model === MODELO_QWEN38
        ? { __status: 503, __erro: 'service unavailable' }
        : { __status: 429, __erro: 'quota exceeded' },
    env: envCadeia({ malibuUrl: fakeMalibu.url }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Continue.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Malibu de reserva\./);
    assert.match(final.conteudo, /Resposta veio da Malibu\./);
    semSegredo(final.conteudo);
    assert.equal(amb.fake.chamadas.length, 2, 'qwen4 e qwen3.8 tentados antes da Malibu');
    assert.equal(fakeMalibu.chamadas.length, 1);
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});

test('fallback: ordem nova qwen4 -> qwen3.8 -> conta 2 da Inferway -> Malibu (Malibu por último)', async () => {
  const fakeMalibu = await iniciarFakeLLM(() => texto('Resposta da Malibu por último.'));
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === 'modelo-conta2') return { __status: 429, __erro: 'quota exceeded' };
      return { __status: 429, __erro: 'quota exceeded' };
    },
    env: envCadeia({ malibuUrl: fakeMalibu.url, comConta2: true }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Malibu por último\./);
    assert.match(final.conteudo, /Resposta veio da Malibu\./);
    assert.deepEqual(
      amb.fake.chamadas.map((c) => c.body.model),
      [MODELO_SEM_FILTRO, MODELO_QWEN38, 'modelo-conta2'],
    );
    assert.equal(amb.fake.chamadas[2].headers.authorization, `Bearer ${CHAVE_INFERWAY2}`);
    assert.equal(fakeMalibu.chamadas.length, 1, 'Malibu tentada só depois da conta 2');
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});

test('fallback: sem MALIBU_API_KEY e sem conta 2 mostra o erro original, sem aviso de troca', async () => {
  const amb = await criarAmbiente({
    handler: () => ({ __status: 429, __erro: 'quota exceeded' }),
    env: envCadeia({ comMalibu: false }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Limite de uso do provedor atingido \(HTTP 429\)/);
    assert.ok(!/Nenhum dos modelos disponíveis/.test(r.dados.erro), 'com só a Inferway, mantém o erro original');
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
  const fakeMalibu = await iniciarFakeLLM(() => texto('Não deveria ser chamada.'));
  let modo = '400';
  const amb = await criarAmbiente({
    handler: () =>
      modo === '400'
        ? { __status: 400, __erro: 'maximum context length exceeded' }
        : modo === '413'
          ? { __status: 413, __erro: 'request entity too large' }
          : { __status: 403, __erro: 'content policy violation: blocked by safety filter' },
    env: envCadeia({ malibuUrl: fakeMalibu.url }),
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
    assert.equal(fakeMalibu.chamadas.length, 0);

    // 413 de tamanho
    modo = '413';
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Outra grande.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /HTTP 413/);
    assert.equal(amb.fake.chamadas.length, 2);
    assert.equal(fakeMalibu.chamadas.length, 0);

    // Recusa do modelo (política de conteúdo)
    modo = 'recusa';
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Pedido recusado.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /HTTP 403/);
    assert.equal(fakeMalibu.chamadas.length, 0, 'recusa do modelo não troca de provedor');

    // Nenhuma das recusas gerou aviso de fallback no histórico.
    const conversa = await cliente.get(`/api/conversas/${conv}`);
    for (const m of conversa.dados.mensagens) {
      assert.ok(!/Resposta veio/.test(m.conteudo || ''));
    }
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});

test('fallback: Groq e OpenRouter não aparecem na cadeia mesmo se as chaves antigas existirem no ambiente', () => {
  const cfg = carregarConfig({
    APP_PASSWORD: 'senha-boa-123',
    AGENT_TOKEN: 'token-bom-com-20-caracteres',
    LLM_PROVIDER: 'custom',
    LLM_BASE_URL: 'https://api.inferway.ai/v1',
    LLM_MODEL: MODELO_SEM_FILTRO,
    LLM_API_KEY: CHAVE_INFERWAY,
    GROQ_API_KEY: 'gsk_antiga',
    OPENROUTER_API_KEY: 'sk-or-antiga',
    MALIBU_API_KEY: CHAVE_MALIBU,
  });
  const ids = opcoesRuntimeLLM(cfg, '').opcoes.map((o) => o.id);
  assert.deepEqual(ids, [
    'qwen-3.8-27b-uncensored',
    'inferway-qwen3.8-27b-uncensored',
    'malibu-glm5',
  ]);
  assert.ok(!ids.some((id) => /groq|openrouter/.test(id)));
});

test('fallback: nenhuma chave aparece em log, resposta ou banco, mesmo quando o provedor devolve a chave no erro', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'df-fallback-log-'));
  let modo = 'todos-falham';
  const fakeQwen = await iniciarFakeLLM(() =>
    modo === 'todos-falham'
      ? { __status: 429, __erro: `quota exceeded; key=${CHAVE_INFERWAY}` }
      : { __status: 429, __erro: `limite diário; token ${CHAVE_INFERWAY}` },
  );
  const fakeMalibu = await iniciarFakeLLM(() =>
    modo === 'todos-falham'
      ? { __status: 500, __erro: `internal error; authorization Bearer ${CHAVE_MALIBU}` }
      : texto('Resposta da Malibu sem chave.'),
  );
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
    MALIBU_API_KEY: CHAVE_MALIBU,
    MALIBU_BASE_URL: fakeMalibu.url,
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

    // 2) Inferway falha (ecoando a chave) e a Malibu responde: aviso e banco limpos.
    modo = 'malibu-ok';
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Malibu assume.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Malibu sem chave\./);
    assert.match(final.conteudo, /Limite da Inferway atingido\. Resposta veio da Malibu\./);
    semSegredo(final.conteudo);
    semSegredo(logs);
    const conversa = await cliente.get(`/api/conversas/${conv}`);
    semSegredo(conversa.dados);
    const estado = await cliente.get('/api/estado');
    semSegredo(estado.dados);
  } finally {
    await app.fechar();
    await fakeQwen.fechar();
    await fakeMalibu.fechar();
    await rm(dir, { recursive: true, force: true });
  }
});

test('fallback: 429 no qwen4 cai para o qwen3.8 da Inferway antes da Malibu, com a mesma URL e chave', async () => {
  const fakeMalibu = await iniciarFakeLLM(() => texto('Não deveria ser chamada.'));
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === MODELO_QWEN38) return texto('Resposta do qwen3.8 da Inferway.');
      return { __status: 429, __erro: `quota diária do qwen4; key=${CHAVE_INFERWAY}` };
    },
    env: envCadeia({ malibuUrl: fakeMalibu.url }),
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
    assert.equal((final.conteudo.match(/\*\*Aviso:\*\*/g) || []).length, 1);
    assert.equal((final.conteudo.match(/Resposta veio/g) || []).length, 1);
    semSegredo(final.conteudo);

    assert.equal(amb.fake.chamadas.length, 2);
    assert.equal(amb.fake.chamadas[0].body.model, MODELO_SEM_FILTRO);
    assert.equal(amb.fake.chamadas[1].body.model, MODELO_QWEN38);
    for (const chamada of amb.fake.chamadas) {
      assert.equal(chamada.headers.authorization, `Bearer ${CHAVE_INFERWAY}`, 'mesma chave da Inferway');
    }
    assert.equal(fakeMalibu.chamadas.length, 0, 'qwen3.8 vem antes da Malibu');
    semSegredo((await cliente.get(`/api/conversas/${conv}`)).dados);
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});

test('fallback: se o qwen3.8 também falhar, cai para a Malibu e registra o passo/provedor certos', async () => {
  const fakeMalibu = await iniciarFakeLLM(() => texto('Resposta da Malibu depois do qwen3.8.'));
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === MODELO_QWEN38) return { __status: 503, __erro: 'inferway qwen3.8 overloaded' };
      return { __status: 429, __erro: 'quota qwen4' };
    },
    env: envCadeia({ malibuUrl: fakeMalibu.url }),
  });
  try {
    // Metadado do fallback: qwen4 e qwen3.8 são passos distintos da Inferway.
    const resposta = await amb.app.llm.chat({ messages: [{ role: 'user', content: 'Oi.' }] });
    assert.equal(resposta.modelo, 'glm-5.3-flash-uncensored');
    assert.equal(resposta.provedor, 'malibu');
    assert.equal(resposta.presetId, 'malibu-glm5');
    assert.equal(resposta.fallback.deProvedor, 'custom');
    assert.equal(resposta.fallback.deModelo, MODELO_SEM_FILTRO);
    assert.equal(resposta.fallback.deId, 'qwen-3.8-27b-uncensored');
    assert.equal(resposta.fallback.paraProvedor, 'malibu');
    assert.equal(resposta.fallback.paraModelo, 'glm-5.3-flash-uncensored');
    assert.equal(resposta.fallback.paraId, 'malibu-glm5');
    assert.notEqual(resposta.fallback.deId, resposta.fallback.paraId);
    assert.match(resposta.fallback.avisoCurto, /^Limite da Inferway atingido\. Resposta veio da Malibu\.$/);
    assert.equal(amb.fake.chamadas.length, 2);
    assert.deepEqual(
      amb.fake.chamadas.map((c) => c.body.model),
      [MODELO_SEM_FILTRO, MODELO_QWEN38],
    );
    assert.equal(fakeMalibu.chamadas.length, 1);

    // Pelo chat, o aviso e a ordem são os mesmos.
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi de novo.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Malibu depois do qwen3\.8\./);
    assert.match(final.conteudo, /Limite da Inferway atingido\. Resposta veio da Malibu\./);
    assert.equal(amb.fake.chamadas.length, 4);
    assert.equal(fakeMalibu.chamadas.length, 2);
    semSegredo(final.conteudo);
    semSegredo((await cliente.get(`/api/conversas/${conv}`)).dados);
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});

test('fallback: sem MALIBU_API_KEY e com o qwen3.8 no limite, mostra o erro original da Inferway', async () => {
  const amb = await criarAmbiente({
    handler: (body) => ({
      __status: 429,
      __erro: body.model === MODELO_QWEN38 ? 'cota diária do qwen3.8 esgotada' : 'cota diária do qwen4 esgotada',
    }),
    env: envCadeia({ comMalibu: false }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Limite de uso do provedor atingido \(HTTP 429\)/);
    assert.ok(!/Nenhum dos modelos disponíveis/.test(r.dados.erro), 'sem reserva externa, mantém o erro original');
    assert.ok(!/Malibu|Groq|OpenRouter/.test(r.dados.erro));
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
  const fakeMalibu = await iniciarFakeLLM(() => texto('Resposta da Malibu com qwen3.8 escolhido.'));
  const amb = await criarAmbiente({
    handler: () => ({ __status: 429, __erro: 'quota exceeded' }),
    env: envCadeia({
      malibuUrl: fakeMalibu.url,
      extra: { LLM_MODEL: MODELO_QWEN38 },
    }),
  });
  try {
    const { opcoes } = opcoesRuntimeLLM(amb.config, '');
    assert.equal(opcoes.filter((o) => o.modelo === MODELO_QWEN38).length, 1, 'qwen3.8 aparece uma vez só');
    assert.equal(opcoes.filter((o) => o.modelo === MODELO_SEM_FILTRO).length, 0, 'não inclui o qwen4 quando o base é o qwen3.8');
    assert.ok(opcoes.some((o) => o.id === 'malibu-glm5'));

    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da Malibu com qwen3\.8 escolhido\./);
    assert.match(final.conteudo, /Resposta veio da Malibu\./);
    assert.equal(amb.fake.chamadas.length, 1, 'o qwen3.8 não é tentado duas vezes');
    assert.equal(amb.fake.chamadas[0].body.model, MODELO_QWEN38);
    assert.equal(fakeMalibu.chamadas.length, 1);
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});
