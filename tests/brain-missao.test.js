import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  TOKEN_AGENTE_TESTE,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  esperar,
  iniciarAgenteSimulado,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

const TOKEN_BRAIN = 'token-do-brain-de-teste-123456';

function envBrain() {
  return {
    BRAIN_AGENT_TOKEN: TOKEN_BRAIN,
    SUMMARY_EVERY: '1000',
    LLM_PROVIDER: 'custom',
    LLM_MODEL: 'qwen/qwen4-35b-a3b-uncensored',
    LLM_API_KEY: 'chave-fake-brain-teste',
  };
}

async function preparar(handler) {
  const amb = await criarAmbiente({ handler, env: envBrain() });
  const cliente = criarCliente(amb.base);
  const agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE);
  await esperar(async () => amb.app.hub.estaOnline(), { mensagem: 'O agente simulado não ficou online.' });
  return { amb, cliente, agente };
}

test('/api/brain/mission: modelo responde texto real devolve HTTP 200 com ok true', async () => {
  const { amb, cliente, agente } = await preparar(async () => ({ content: 'Resposta real do modelo.' }));
  try {
    const r = await cliente.post('/api/brain/mission', { prompt: 'Faça algo.' }, { token: TOKEN_BRAIN });
    assert.equal(r.status, 200);
    assert.equal(r.dados.ok, true);
    assert.equal(r.dados.output, 'Resposta real do modelo.');
    assert.equal(r.dados.erro, '');
  } finally {
    await agente.parar();
    await amb.fechar();
  }
});

test('/api/brain/mission: modelo devolve vazio devolve HTTP 502 com ok false e erro', async () => {
  const { amb, cliente, agente } = await preparar(async () => ({ content: '   ' }));
  try {
    const r = await cliente.post('/api/brain/mission', { prompt: 'Faça algo.' }, { token: TOKEN_BRAIN });
    assert.equal(r.status, 502);
    assert.equal(r.dados.ok, false);
    assert.equal(r.dados.output, '');
    assert.ok(r.dados.erro && !r.dados.ok, 'deve trazer erro preenchido');
    assert.match(r.dados.erro, /vazia/i);
  } finally {
    await agente.parar();
    await amb.fechar();
  }
});

test('/api/brain/mission: modelo lança erro devolve HTTP 502 com ok false e mensagem clara', async () => {
  const { amb, cliente, agente } = await preparar(async () => {
    throw new Error('falha simulada no provedor');
  });
  try {
    const r = await cliente.post('/api/brain/mission', { prompt: 'Faça algo.' }, { token: TOKEN_BRAIN });
    assert.equal(r.status, 502);
    assert.equal(r.dados.ok, false);
    assert.equal(r.dados.output, '');
    assert.ok(r.dados.erro && r.dados.erro.trim().length > 0, 'deve trazer mensagem de erro');
    assert.match(r.dados.erro, /não respondeu/i);
  } finally {
    await agente.parar();
    await amb.fechar();
  }
});
