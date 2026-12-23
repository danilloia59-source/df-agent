import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { carregarConfig, opcoesRuntimeLLM } from '../src/config.js';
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

function envBase(extra = {}) {
  return {
    SUMMARY_EVERY: '1000',
    LLM_PROVIDER: 'custom',
    LLM_MODEL: QWEN4,
    LLM_API_KEY: 'chave-inferway-m13',
    LLM_API_KEY_2: 'chave-conta2-m13',
    LLM_MODEL_2: 'modelo-conta2',
    MALIBU_API_KEY: 'chave-malibu-m13',
    ...extra,
  };
}

test('missão 13: Malibu fica por último na cadeia (depois da conta 2 e das extras)', () => {
  const cfg = carregarConfig({
    APP_PASSWORD: 'senha-boa-123',
    AGENT_TOKEN: 'token-bom-com-20-caracteres',
    LLM_PROVIDER: 'custom',
    LLM_BASE_URL: 'https://api.inferway.ai/v1',
    LLM_MODEL: QWEN4,
    LLM_API_KEY: 'chave-inferway-m13',
    LLM_API_KEY_2: 'chave-conta2-m13',
    MALIBU_API_KEY: 'chave-malibu-m13',
    NVIDIA_API_KEY: 'chave-nvidia-m13',
    CLOUDFLARE_API_KEY: 'chave-cloudflare-m13',
    CLOUDFLARE_ACCOUNT_ID: 'conta-cf-m13',
    ORCAROUTER_API_KEY: 'chave-orca-m13',
  });
  const ids = opcoesRuntimeLLM(cfg, '').opcoes.map((o) => o.id);
  assert.deepEqual(ids, [
    'qwen-3.8-27b-uncensored',
    'inferway-qwen3.8-27b-uncensored',
    'inferway-conta2',
    'nvidia-glm5',
    'cloudflare-glm5',
    'orcarouter-glm5',
    'malibu-glm5',
  ]);
  assert.equal(cfg.llm.bloqueioFalhaMs, 6 * 3600_000);
  assert.equal(cfg.llm.bloqueioTimeoutMs, 10 * 60_000);
});

test('missão 13: 402 sem créditos segura o provedor até o reset diário e não repete a chamada nas mensagens seguintes', async () => {
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === QWEN4) {
        return { __status: 429, __erro: 'daily limit exceeded; resets at 21:00' };
      }
      if (body.model === QWEN38) {
        return { __status: 402, __erro: 'insufficient credits' };
      }
      return texto('não deveria responder');
    },
    env: envBase({ MALIBU_API_KEY: '', LLM_API_KEY_2: '' }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Inferway qwen3\.8: sem créditos/);
    assert.deepEqual(
      amb.fake.chamadas.map((c) => c.body.model),
      [QWEN4, QWEN38],
    );

    // Segunda mensagem: qwen4 está sem cota e qwen3.8 sem créditos; nenhuma
    // chamada nova ao provedor (não queima cota nem atrasa de novo).
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi de novo.' });
    assert.equal(r.status, 502);
    assert.equal(amb.fake.chamadas.length, 2, 'nenhuma chamada repetida com os provedores já esgotados');
    assert.match(r.dados.erro, /Inferway qwen3\.8: sem créditos/);

    const diag = await cliente.get('/api/diagnostico');
    const p = (id) => diag.dados.provedores.find((x) => x.id === id);
    assert.equal(p('qwen-3.8-27b-uncensored').estado, 'sem_cota');
    assert.equal(p('inferway-qwen3.8-27b-uncensored').estado, 'falhou');
    assert.equal(p('inferway-qwen3.8-27b-uncensored').motivo, 'sem créditos');
    assert.ok(p('inferway-qwen3.8-27b-uncensored').bloqueadoAte > Date.now());
  } finally {
    await amb.fechar();
  }
});

test('missão 13: chave recusada (401) fica fora da fila e não é chamada de novo a cada mensagem', async () => {
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === QWEN4 || body.model === QWEN38) {
        return { __status: 429, __erro: 'daily limit exceeded; resets at 21:00' };
      }
      if (body.model === 'modelo-conta2') return { __status: 401, __erro: 'invalid api key' };
      return texto('não deveria responder');
    },
    env: envBase({ MALIBU_API_KEY: '' }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 502);
    const antes = amb.fake.chamadas.length;
    const conta2Antes = amb.fake.chamadas.filter((c) => c.body.model === 'modelo-conta2').length;
    assert.equal(conta2Antes, 1);

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi de novo.' });
    assert.equal(r.status, 502);
    assert.equal(
      amb.fake.chamadas.filter((c) => c.body.model === 'modelo-conta2').length,
      1,
      'conta 2 com chave recusada não é chamada de novo',
    );
    assert.equal(amb.fake.chamadas.length, antes, 'nenhuma chamada repetida: Qwen sem cota e conta 2 com chave recusada são pulados');
  } finally {
    await amb.fechar();
  }
});

test('missão 13: Malibu sem resposta a tempo fica em espera por alguns minutos e não segura cada mensagem', async () => {
  const fakeMalibu = await iniciarFakeLLM(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return texto('Resposta atrasada da Malibu.');
  });
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === QWEN4) return { __status: 429, __erro: 'daily limit exceeded; resets at 21:00' };
      if (body.model === QWEN38) return { __status: 402, __erro: 'insufficient credits' };
      return texto('não deveria responder');
    },
    env: envBase({
      LLM_API_KEY_2: '',
      MALIBU_API_KEY: 'chave-malibu-m13',
      MALIBU_BASE_URL: fakeMalibu.url,
    }),
  });
  try {
    // Timeout curto só neste teste para não esperar os 90 s de produção.
    amb.config.llm.timeoutMs = 200;
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Malibu: sem resposta a tempo/);
    assert.equal(fakeMalibu.chamadas.length, 1);
    const qwenAntes = amb.fake.chamadas.length;

    const inicio = Date.now();
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi de novo.' });
    const decorrido = Date.now() - inicio;
    assert.equal(r.status, 502);
    assert.equal(fakeMalibu.chamadas.length, 1, 'Malibu em espera não é chamada de novo');
    assert.equal(amb.fake.chamadas.length, qwenAntes, 'qwen4 sem cota e qwen3.8 sem créditos também são pulados');
    assert.ok(decorrido < 500, `a mensagem deveria falhar rápido (${decorrido} ms)`);

    const diag = await cliente.get('/api/diagnostico');
    const malibu = diag.dados.provedores.find((x) => x.id === 'malibu-glm5');
    assert.equal(malibu.estado, 'falhou');
    assert.equal(malibu.motivo, 'sem resposta a tempo');
    assert.ok(malibu.bloqueadoAte > Date.now());
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});
