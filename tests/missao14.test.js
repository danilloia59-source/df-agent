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

const QWEN4 = 'qwen/qwen4-35b-a3b-uncensored';
const QWEN38 = 'inferway/qwen3.8-27b-uncensored';
const CHAVE1 = 'chave-conta1-m14-secreta';
const CHAVE2 = 'chave-conta2-m14-secreta';
const CHAVE3 = 'chave-conta3-m14-secreta';
const CHAVE_MALIBU = 'chave-malibu-m14-secreta';
export const SEGREDOS = [CHAVE1, CHAVE2, CHAVE3, CHAVE_MALIBU];

function semSegredo(valor) {
  const txt = typeof valor === 'string' ? valor : JSON.stringify(valor);
  for (const s of SEGREDOS) assert.ok(!txt.includes(s), 'nenhuma chave pode vazar');
}

function envBase(extra = {}) {
  return {
    SUMMARY_EVERY: '1000',
    LLM_PROVIDER: 'custom',
    LLM_MODEL: QWEN4,
    LLM_API_KEY: CHAVE1,
    LLM_API_KEY_2: CHAVE2,
    LLM_MODEL_2: 'modelo-conta2',
    LLM_API_KEY_3: CHAVE3,
    LLM_MODEL_3: 'modelo-conta3',
    MALIBU_API_KEY: CHAVE_MALIBU,
    ...extra,
  };
}

test('missão 14: cadeia com as 3 contas (qwen4 → qwen3.8 → conta 2 → conta 3 → Malibu) e sem a conta 3', () => {
  const base = {
    APP_PASSWORD: 'senha-boa-123',
    AGENT_TOKEN: 'token-bom-com-20-caracteres',
    LLM_PROVIDER: 'custom',
    LLM_BASE_URL: 'https://api.inferway.ai/v1',
    LLM_MODEL: QWEN4,
    LLM_API_KEY: CHAVE1,
    LLM_API_KEY_2: CHAVE2,
    LLM_API_KEY_3: CHAVE3,
    MALIBU_API_KEY: CHAVE_MALIBU,
    NVIDIA_API_KEY: 'chave-nvidia-m14',
    CLOUDFLARE_API_KEY: 'chave-cloudflare-m14',
    CLOUDFLARE_ACCOUNT_ID: 'conta-cf-m14',
    ORCAROUTER_API_KEY: 'chave-orca-m14',
  };
  const cfg = carregarConfig(base);
  const { opcoes } = opcoesRuntimeLLM(cfg, '');
  assert.deepEqual(opcoes.map((o) => o.id), [
    'qwen-3.8-27b-uncensored',
    'inferway-qwen3.8-27b-uncensored',
    'inferway-conta2',
    'inferway-conta3',
    'nvidia-glm5',
    'cloudflare-glm5',
    'orcarouter-glm5',
    'malibu-glm5',
  ]);
  const porId = Object.fromEntries(opcoes.map((o) => [o.id, o]));
  assert.equal(porId['inferway-conta3'].apiKey, CHAVE3);
  assert.equal(porId['inferway-conta3'].modelo, QWEN4, 'LLM_MODEL_3 é opcional: usa o modelo padrão');
  assert.equal(porId['inferway-conta3'].baseUrl, 'https://api.inferway.ai/v1');
  assert.equal(porId['inferway-conta3'].gratuito, true);
  assert.equal(porId['inferway-conta3'].custoUsd, 0);
  assert.equal(cfg.llm.inferway3.modelo, QWEN4, 'sem LLM_MODEL_3 usa LLM_MODEL');
  assert.equal(cfg.llm.gastoMaxUsd, 0);
  semSegredo(opcoes.map((o) => o.id).join(','));

  // LLM_MODEL_3 e LLM_BASE_URL_3 definidos valem para a conta 3.
  const comPropria = carregarConfig({
    ...base,
    LLM_MODEL_3: 'modelo-conta3',
    LLM_BASE_URL_3: 'https://outra.inferway.ai/v1/',
  });
  const op3 = opcoesRuntimeLLM(comPropria, '').opcoes.find((o) => o.id === 'inferway-conta3');
  assert.equal(op3.modelo, 'modelo-conta3');
  assert.equal(op3.baseUrl, 'https://outra.inferway.ai/v1');

  // Sem LLM_API_KEY_3, a conta 3 é pulada sem erro e continua fora da fila.
  const sem3 = carregarConfig({ ...base, LLM_API_KEY_3: '' });
  const ids = opcoesRuntimeLLM(sem3, '').opcoes.map((o) => o.id);
  assert.deepEqual(ids, [
    'qwen-3.8-27b-uncensored',
    'inferway-qwen3.8-27b-uncensored',
    'inferway-conta2',
    'nvidia-glm5',
    'cloudflare-glm5',
    'orcarouter-glm5',
    'malibu-glm5',
  ]);
});

test('missão 14: diagnóstico mostra nome, modelo e estado da conta 3 (com chave e sem chave)', async () => {
  const amb = await criarAmbiente({
    handler: () => texto('Resposta da conta 1.'),
    env: envBase({ LLM_API_KEY_3: '', MALIBU_API_KEY: '' }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const diag = await cliente.get('/api/diagnostico');
    assert.equal(diag.status, 200);
    const p3 = diag.dados.provedores.find((x) => x.id === 'inferway-conta3');
    assert.ok(p3, 'conta 3 aparece no diagnóstico mesmo sem chave');
    assert.equal(p3.nome, 'Inferway conta 3');
    assert.equal(p3.modelo, 'modelo-conta3');
    assert.equal(p3.estado, 'sem_chave');
    assert.equal(p3.motivo, 'sem chave');
    semSegredo(diag.dados);
  } finally {
    await amb.fechar();
  }

  const amb2 = await criarAmbiente({
    handler: () => texto('Resposta da conta 1.'),
    env: envBase({ MALIBU_API_KEY: '' }),
  });
  try {
    const cliente = criarCliente(amb2.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const diag = await cliente.get('/api/diagnostico');
    assert.equal(diag.status, 200);
    const p3 = diag.dados.provedores.find((x) => x.id === 'inferway-conta3');
    assert.equal(p3.nome, 'Inferway conta 3');
    assert.equal(p3.modelo, 'modelo-conta3');
    assert.equal(p3.estado, 'disponivel');
    assert.ok(diag.dados.provedores.some((x) => x.id === 'inferway-conta2'));
    semSegredo(diag.dados);
  } finally {
    await amb2.fechar();
  }
});

test('missão 14: 402 na conta 1 cai para a conta 2 e depois para a conta 3', async () => {
  const chavesPorModelo = [];
  const amb = await criarAmbiente({
    handler: (body, n) => {
      // O helper guarda os headers de cada chamada em fake.chamadas.
      const auth = amb.fake.chamadas[n - 1].headers.authorization;
      chavesPorModelo.push({ modelo: body.model, auth });
      if (auth === `Bearer ${CHAVE3}`) return texto('Resposta da conta 3.');
      return { __status: 402, __erro: 'insufficient credits' };
    },
    env: envBase({ MALIBU_API_KEY: '' }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da conta 3\./);
    assert.match(final.conteudo, /Resposta veio da Inferway conta 3\./);
    assert.deepEqual(
      chavesPorModelo.map((c) => [c.modelo, c.auth]),
      [
        [QWEN4, `Bearer ${CHAVE1}`],
        [QWEN38, `Bearer ${CHAVE1}`],
        ['modelo-conta2', `Bearer ${CHAVE2}`],
        ['modelo-conta3', `Bearer ${CHAVE3}`],
      ],
      'ordem: qwen4 (conta 1) → qwen3.8 (conta 1) → conta 2 → conta 3',
    );
    semSegredo(final.conteudo);
    // A conta 1 (qwen4/qwen3.8) e a conta 2 ficaram em espera (402); a conta 3 respondeu.
    const diag = await cliente.get('/api/diagnostico');
    const p = (id) => diag.dados.provedores.find((x) => x.id === id);
    assert.equal(p('qwen-3.8-27b-uncensored').estado, 'falhou');
    assert.equal(p('inferway-qwen3.8-27b-uncensored').motivo, 'sem créditos');
    assert.equal(p('inferway-conta2').motivo, 'sem créditos');
    assert.equal(p('inferway-conta3').estado, 'respondeu');
    semSegredo(diag.dados);
  } finally {
    await amb.fechar();
  }
});

test('missão 14: bloqueio da conta 2 (401) não derruba a conta 3, e a conta 3 não é repetida quando bloqueada', async () => {
  let conta3Responde = true;
  const amb = await criarAmbiente({
    handler: (body, n) => {
      const auth = amb.fake.chamadas[n - 1].headers.authorization;
      if (auth === `Bearer ${CHAVE1}`) return { __status: 402, __erro: 'insufficient credits' };
      if (auth === `Bearer ${CHAVE2}`) return { __status: 401, __erro: 'invalid api key' };
      if (auth === `Bearer ${CHAVE3}`) {
        return conta3Responde ? texto('Resposta da conta 3.') : { __status: 401, __erro: 'invalid api key' };
      }
      return texto('não deveria responder');
    },
    env: envBase({ MALIBU_API_KEY: '' }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    assert.match(r.dados.mensagens.at(-1).conteudo, /Resposta da conta 3\./);
    assert.equal(amb.fake.chamadas.length, 4);

    // Segunda mensagem: conta 1 (402) e conta 2 (401) estão em espera; só a conta 3 é chamada.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi de novo.' });
    assert.equal(r.status, 200);
    assert.equal(amb.fake.chamadas.length, 5, 'conta 2 bloqueada não é chamada de novo');
    assert.equal(amb.fake.chamadas[4].headers.authorization, `Bearer ${CHAVE3}`);

    const diag = await cliente.get('/api/diagnostico');
    const p = (id) => diag.dados.provedores.find((x) => x.id === id);
    assert.equal(p('inferway-conta2').estado, 'falhou');
    assert.equal(p('inferway-conta2').motivo, 'chave recusada');
    assert.ok(p('inferway-conta2').bloqueadoAte > Date.now());
    assert.equal(p('inferway-conta3').estado, 'respondeu');
    assert.equal(p('inferway-conta3').bloqueadoAte, null);

    // Agora a conta 3 também recusa a chave: entra em espera por 6 h e não é repetida.
    conta3Responde = false;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Terceira.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Confira se LLM_API_KEY_3 é a chave da Inferway\./);
    const total = amb.fake.chamadas.length;
    const diag2 = await cliente.get('/api/diagnostico');
    const c3 = diag2.dados.provedores.find((x) => x.id === 'inferway-conta3');
    assert.equal(c3.estado, 'falhou');
    assert.equal(c3.motivo, 'chave recusada');
    assert.ok(c3.bloqueadoAte > Date.now());
    semSegredo(diag2.dados);
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Quarta.' });
    assert.equal(r.status, 502);
    assert.equal(amb.fake.chamadas.length, total, 'nenhuma chamada repetida com todos em espera');
  } finally {
    await amb.fechar();
  }
});

test('missão 14: nenhuma chave (conta 1, 2, 3 e Malibu) aparece em log, resposta ou banco', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'df-missao14-log-'));
  const logs = [];
  const capturador = {
    log: (...a) => logs.push(a.join(' ')),
    warn: (...a) => logs.push(a.join(' ')),
    error: (...a) => logs.push(a.join(' ')),
  };
  // Todas as contas apontam para o mesmo fake e ecoam as 4 chaves.
  let respondeu3 = false;
  const fake = await iniciarFakeLLM(() => {
    const auth = fake.chamadas.at(-1).headers.authorization;
    if (auth === `Bearer ${CHAVE3}`) {
      return respondeu3
        ? texto('Resposta da conta 3 sem chave.')
        : { __status: 500, __erro: `erro interno: ${CHAVE1} ${CHAVE2} ${CHAVE3} ${CHAVE_MALIBU}` };
    }
    return { __status: 401, __erro: `invalid key: ${CHAVE1} ${CHAVE2} ${CHAVE3} ${CHAVE_MALIBU}` };
  });
  const config = carregarConfig({
    APP_PASSWORD: SENHA_TESTE,
    AGENT_TOKEN: 'token-do-agente-de-teste-123456',
    DATA_DIR: dir,
    SUMMARY_EVERY: '1000',
    TRUST_PROXY: '0',
    LLM_PROVIDER: 'custom',
    LLM_BASE_URL: fake.url,
    LLM_MODEL: QWEN4,
    LLM_API_KEY: CHAVE1,
    LLM_API_KEY_2: CHAVE2,
    LLM_MODEL_2: 'modelo-conta2',
    LLM_API_KEY_3: CHAVE3,
    LLM_MODEL_3: 'modelo-conta3',
    MALIBU_API_KEY: CHAVE_MALIBU,
    MALIBU_BASE_URL: fake.url,
  });
  const app = await criarServidor(config, { logger: capturador });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const cliente = criarCliente(`http://127.0.0.1:${app.server.address().port}`);
  try {
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    // 1) Todos falham e os provedores ecoam as 4 chaves no erro.
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Todos caem.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Nenhum dos modelos disponíveis respondeu agora/);
    semSegredo(r.dados);
    semSegredo(logs);

    // 2) A conta 3 responde depois dos outros falharem (ecoando as chaves).
    respondeu3 = true;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Conta 3 assume.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta da conta 3 sem chave\./);
    semSegredo(final.conteudo);
    semSegredo(logs);
    const conversa = await cliente.get(`/api/conversas/${conv}`);
    semSegredo(conversa.dados);
    const estado = await cliente.get('/api/estado');
    semSegredo(estado.dados);
    const diag = await cliente.get('/api/diagnostico');
    semSegredo(diag.dados);
  } finally {
    await app.fechar();
    await fake.fechar();
    await rm(dir, { recursive: true, force: true });
  }
});
