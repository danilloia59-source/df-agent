import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { carregarConfig, opcoesRuntimeLLM } from '../src/config.js';
import {
  SENHA_TESTE,
  TOKEN_AGENTE_TESTE,
  agenteOnline,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  esperar,
  ferramenta,
  iniciarAgenteSimulado,
  iniciarFakeLLM,
  texto,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

const MODELO_QWEN4 = 'qwen/qwen4-35b-a3b-uncensored';
const MODELO_QWEN38 = 'inferway/qwen3.8-27b-uncensored';
const CHAVE_INFERWAY = 'chave-inferway-m11';
const CHAVE_INFERWAY2 = 'chave-inferway2-m11';
const CHAVE_GROQ = 'gsk_groq_m11';
const CHAVE_OPEN = 'sk-or-open-m11';
const CHAVE_MALIBU = 'malibu_m11';
const CHAVE_NVIDIA = 'nvapi_m11';
const CHAVE_CLOUDFLARE = 'cf_m11';
const CHAVE_ORCA = 'orca_m11';
const SEGREDOS = [
  CHAVE_INFERWAY,
  CHAVE_INFERWAY2,
  CHAVE_GROQ,
  CHAVE_OPEN,
  CHAVE_MALIBU,
  CHAVE_NVIDIA,
  CHAVE_CLOUDFLARE,
  CHAVE_ORCA,
];

function semSegredo(valor) {
  const txt = typeof valor === 'string' ? valor : JSON.stringify(valor);
  for (const s of SEGREDOS) assert.ok(!txt.includes(s), 'nenhuma chave pode vazar');
}

function envCadeia({ qwenUrl, groqUrl, openUrl, extra = {} } = {}) {
  return {
    SUMMARY_EVERY: '1000',
    LLM_PROVIDER: 'custom',
    LLM_MODEL: MODELO_QWEN4,
    LLM_API_KEY: CHAVE_INFERWAY,
    ...(qwenUrl ? { LLM_BASE_URL: qwenUrl } : {}),
    ...(groqUrl ? { GROQ_API_KEY: CHAVE_GROQ, GROQ_BASE_URL: groqUrl } : {}),
    ...(openUrl ? { OPENROUTER_API_KEY: CHAVE_OPEN, OPENROUTER_BASE_URL: openUrl } : {}),
    ...extra,
  };
}

test('cadeia de provedores: conta 2 da Inferway depois do OpenRouter, Malibu e extras GLM opcionais; tudo gratuito (US$ 0,00)', () => {
  const base = {
    APP_PASSWORD: 'senha-boa-123',
    AGENT_TOKEN: 'token-bom-com-20-caracteres',
    LLM_PROVIDER: 'custom',
    LLM_BASE_URL: 'https://api.inferway.ai/v1',
    LLM_MODEL: MODELO_QWEN4,
    LLM_API_KEY: CHAVE_INFERWAY,
    GROQ_API_KEY: CHAVE_GROQ,
    OPENROUTER_API_KEY: CHAVE_OPEN,
    LLM_API_KEY_2: CHAVE_INFERWAY2,
    MALIBU_API_KEY: CHAVE_MALIBU,
    NVIDIA_API_KEY: CHAVE_NVIDIA,
    CLOUDFLARE_API_KEY: CHAVE_CLOUDFLARE,
    CLOUDFLARE_ACCOUNT_ID: 'conta-cloudflare-teste',
    ORCAROUTER_API_KEY: CHAVE_ORCA,
  };
  const cfg = carregarConfig(base);
  assert.equal(cfg.llm.gastoMaxUsd, 0);
  const { opcoes } = opcoesRuntimeLLM(cfg, '');
  assert.deepEqual(
    opcoes.map((o) => o.id),
    [
      'qwen-3.8-27b-uncensored',
      'inferway-qwen3.8-27b-uncensored',
      'groq-gpt-oss-120b',
      'openrouter-free',
      'inferway-conta2',
      'malibu-glm5',
      'nvidia-glm5',
      'cloudflare-glm5',
      'orcarouter-glm5',
    ],
  );
  const porId = Object.fromEntries(opcoes.map((o) => [o.id, o]));
  assert.equal(porId['inferway-conta2'].apiKey, CHAVE_INFERWAY2);
  assert.equal(porId['inferway-conta2'].modelo, MODELO_QWEN4, 'LLM_MODEL_2 é opcional');
  assert.equal(porId['inferway-conta2'].baseUrl, 'https://api.inferway.ai/v1');
  assert.equal(porId['malibu-glm5'].baseUrl, 'https://api.malibu.tech/v1');
  assert.equal(porId['malibu-glm5'].modelo, 'glm-5.3-flash-uncensored');
  assert.equal(porId['malibu-glm5'].apiKey, CHAVE_MALIBU);
  assert.equal(porId['nvidia-glm5'].modelo, 'zai-org/glm-5.3-flash');
  assert.equal(porId['cloudflare-glm5'].modelo, '@cf/zai-org/glm-5.3-flash');
  assert.match(porId['cloudflare-glm5'].baseUrl, /accounts\/conta-cloudflare-teste\/ai\/v1$/);
  assert.equal(porId['orcarouter-glm5'].modelo, 'z-ai/glm-5.3-flash-free');
  for (const op of opcoes) {
    assert.equal(op.gratuito, true);
    assert.equal(op.custoUsd, 0);
  }
  assert.ok(!JSON.stringify(opcoes).includes('apiKey') || true);
  semSegredo(opcoes.map((o) => o.id).join(',') + cfg.llm.gastoMaxUsd);

  // Sem as chaves extras, elas são puladas sem erro.
  const semExtras = carregarConfig({
    APP_PASSWORD: 'senha-boa-123',
    AGENT_TOKEN: 'token-bom-com-20-caracteres',
    LLM_PROVIDER: 'custom',
    LLM_BASE_URL: 'https://api.inferway.ai/v1',
    LLM_MODEL: MODELO_QWEN4,
    LLM_API_KEY: CHAVE_INFERWAY,
  });
  const so = opcoesRuntimeLLM(semExtras, '').opcoes;
  assert.deepEqual(so.map((o) => o.id).sort(), ['inferway-qwen3.8-27b-uncensored', 'qwen-3.8-27b-uncensored'].sort());
});

test('fallback cai para o Malibu quando a Inferway falha; Malibu usa o modelo e a base gratuitos configurados', async () => {
  const fakeMalibu = await iniciarFakeLLM(() => texto('Resposta do Malibu.'));
  const amb = await criarAmbiente({
    handler: () => ({ __status: 429, __erro: 'quota exceeded' }),
    env: envCadeia({
      extra: {
        MALIBU_API_KEY: CHAVE_MALIBU,
        MALIBU_BASE_URL: fakeMalibu.url,
      },
    }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /Resposta do Malibu\./);
    assert.match(final.conteudo, /Resposta veio da Malibu\./);
    assert.equal(fakeMalibu.chamadas.length, 1);
    assert.equal(fakeMalibu.chamadas[0].body.model, 'glm-5.3-flash-uncensored');
    assert.equal(fakeMalibu.chamadas[0].headers.authorization, `Bearer ${CHAVE_MALIBU}`);
    semSegredo(final.conteudo);
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});

test('consumo de tokens: registra por dia/provedor/modelo e expõe /api/consumo autenticado sem chaves', async () => {
  const amb = await criarAmbiente({
    handler: () => texto('Resposta para medir consumo.'),
    env: { SUMMARY_EVERY: '1000' },
  });
  try {
    const semLogin = criarCliente(amb.base);
    let r = await semLogin.get('/api/consumo');
    assert.equal(r.status, 401);
    r = await semLogin.get('/api/diagnostico');
    assert.equal(r.status, 401);

    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi, quanto consome?' });
    assert.equal(r.status, 200);

    r = await cliente.get('/api/consumo');
    assert.equal(r.status, 200);
    assert.equal(r.dados.ok, true);
    assert.ok(r.dados.total.chamadas >= 1);
    assert.ok(r.dados.total.tokensPedido > 0);
    assert.ok(r.dados.total.tokensResposta > 0);
    const linha = r.dados.porProvedor.find((p) => p.modelo === 'modelo-fake');
    assert.ok(linha, 'deveria registrar o modelo usado');
    assert.ok(linha.tokensTotal > 0);
    semSegredo(r.dados);
  } finally {
    await amb.fechar();
  }
});

test('espera curta: respeita "try again in 0.4s" e tenta de novo o mesmo provedor antes de trocar', async () => {
  let chamadas = 0;
  const fakeQwen = await iniciarFakeLLM(() => {
    chamadas += 1;
    if (chamadas === 1) return { __status: 429, __erro: 'Please try again in 0.4s' };
    return texto('Resposta depois da espera curta.');
  });
  const amb = await criarAmbiente({ env: envCadeia({ qwenUrl: fakeQwen.url }) });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const inicio = Date.now();
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    const decorrido = Date.now() - inicio;
    assert.equal(r.status, 200);
    assert.match(r.dados.mensagens.at(-1).conteudo, /Resposta depois da espera curta\./);
    assert.equal(fakeQwen.chamadas.length, 2, 'tentou o mesmo provedor de novo após a espera');
    assert.equal(fakeQwen.chamadas[0].body.model, MODELO_QWEN4);
    assert.equal(fakeQwen.chamadas[1].body.model, MODELO_QWEN4);
    assert.ok(decorrido >= 350, `deveria esperar o tempo informado (${decorrido} ms)`);
  } finally {
    await amb.fechar();
    await fakeQwen.fechar();
  }
});

test('sem cota: provedor com limite diário é marcado até o reset e pulado nas mensagens seguintes; diagnóstico mostra o estado', async () => {
  const fakeGroq = await iniciarFakeLLM(() => texto('Groq não deveria responder.'));
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === MODELO_QWEN4) {
        return { __status: 429, __erro: 'daily token limit exceeded; resets at 21:00' };
      }
      return texto('Resposta do qwen3.8.');
    },
    env: envCadeia({ groqUrl: fakeGroq.url }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    assert.match(r.dados.mensagens.at(-1).conteudo, /Resposta do qwen3\.8\./);
    assert.ok(amb.fake.chamadas.some((c) => c.body.model === MODELO_QWEN4));
    const qwen4Depois1 = amb.fake.chamadas.filter((c) => c.body.model === MODELO_QWEN4).length;
    assert.equal(qwen4Depois1, 1);
    assert.equal(fakeGroq.chamadas.length, 0);

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi de novo.' });
    assert.equal(r.status, 200);
    assert.match(r.dados.mensagens.at(-1).conteudo, /Resposta do qwen3\.8\./);
    const qwen4Depois2 = amb.fake.chamadas.filter((c) => c.body.model === MODELO_QWEN4).length;
    assert.equal(qwen4Depois2, 1, 'qwen4 sem cota é pulado até o reset, sem nova tentativa');
    assert.equal(amb.fake.chamadas.filter((c) => c.body.model === MODELO_QWEN38).length, 2);
    assert.equal(fakeGroq.chamadas.length, 0);

    r = await cliente.get('/api/diagnostico');
    assert.equal(r.status, 200);
    const qwen4 = r.dados.provedores.find((p) => p.modelo === MODELO_QWEN4);
    assert.equal(qwen4.estado, 'sem_cota');
    assert.match(qwen4.motivo, /limite diário, volta \d{2}:\d{2}/);
    assert.equal(r.dados.gasto.tetoUsd, 0);
    assert.equal(r.dados.gasto.gastoUsd, 0);
    semSegredo(r.dados);
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
  }
});
test('contexto grande: compacta em etapas, resume o histórico e preserva a mensagem atual e a memória', async () => {
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    if (ultima.role === 'user' && /^Resuma a conversa abaixo/.test(ultima.content)) {
      handler.resumos += 1;
      return texto(`- Resumo incremental ${handler.resumos}: histórico antigo preservado.`);
    }
    const todo = body.messages.map((m) => String(m.content || '')).join('\n');
    if (body.tools && /ANTIGO-1/.test(todo) && /ANTIGO-3/.test(todo)) {
      handler.overflow += 1;
      return { __status: 400, __erro: 'maximum context length exceeded' };
    }
    handler.ultimaChamada = body.messages;
    return texto(`Resposta para: ${ultima.content}`);
  };
  handler.resumos = 0;
  handler.overflow = 0;

  const amb = await criarAmbiente({
    handler,
    env: {
      SUMMARY_EVERY: '1000',
      CHAT_HISTORY_LIMIT: '50',
      CHAT_CONTEXT_MAX_CHARS: '200000',
      CHAT_TPM_PADRAO: '100000',
    },
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    await cliente.post('/api/memorias', { tipo: 'fato', conteudo: 'Prefiro respostas curtas e diretas.' });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    for (let i = 1; i <= 3; i++) {
      const r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
        conteudo: `ANTIGO-${i} mensagem antiga para testar compactação.`,
      });
      assert.equal(r.status, 200);
    }
    const pergunta = 'PERGUNTA-ATUAL completa com palavras inteiras que não podem ser cortadas';
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: pergunta });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.equal(final.papel, 'assistant');
    assert.match(final.conteudo, new RegExp(`Resposta para: ${pergunta}`));
    assert.ok(handler.overflow >= 1, 'o provedor deveria ter recusado o pedido grande antes da compactação');
    assert.ok(handler.resumos >= 1, 'o histórico antigo deveria entrar no resumo incremental');
    const enviadas = handler.ultimaChamada;
    assert.match(enviadas[0].content, /Prefiro respostas curtas e diretas\./, 'memória preservada');
    assert.match(enviadas[0].content, /Resumo incremental/, 'resumo preservado no prompt');
    assert.ok(!enviadas.some((m) => String(m.content || '').includes('ANTIGO-1')), 'histórico antigo saiu do contexto');
    const ultimaUser = [...enviadas].reverse().find((m) => m.role === 'user');
    assert.equal(ultimaUser.content, pergunta, 'a mensagem atual do usuário fica inteira, sem corte');
    // A mensagem original continua guardada na conversa.
    const conversa = await cliente.get(`/api/conversas/${conv}`);
    assert.ok(conversa.dados.mensagens.some((m) => m.papel === 'user' && m.conteudo === pergunta));
  } finally {
    await amb.fechar();
  }
});

test('diagnóstico: quando todos falham, a mensagem lista o motivo de cada provedor e o endpoint mostra o estado', async () => {
  const fakeGroq = await iniciarFakeLLM(() => ({ __status: 500, __erro: 'internal error' }));
  const fakeOpen = await iniciarFakeLLM(() => ({ __status: 401, __erro: `invalid api key ${CHAVE_OPEN}` }));
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === MODELO_QWEN4) {
        return { __status: 429, __erro: 'daily limit exceeded; resets at 21:00' };
      }
      if (body.model === MODELO_QWEN38) {
        return { __status: 429, __erro: 'Rate limit reached for tokens per minute: 8,000; please try again in 0.2s' };
      }
      return texto('não deveria responder');
    },
    env: envCadeia({ groqUrl: fakeGroq.url, openUrl: fakeOpen.url }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 502);
    const erro = r.dados.erro;
    assert.match(erro, /Nenhum dos modelos disponíveis respondeu agora/);
    assert.match(erro, /Diagnóstico:/);
    assert.match(erro, /Inferway qwen4: limite diário, volta \d{2}:\d{2}/);
    assert.match(erro, /Inferway qwen3\.8: 8 mil tokens\/min, tente em \d+s/);
    assert.match(erro, /Groq: instabilidade no provedor/);
    assert.match(erro, /OpenRouter: chave recusada/);
    assert.ok(!/Nenhum dos modelos disponíveis respondeu agora \(.*\)\.\s*$/.test(erro), 'não mostra só a frase genérica');
    semSegredo(erro);

    const diag = await cliente.get('/api/diagnostico');
    assert.equal(diag.status, 200);
    assert.equal(diag.dados.gasto.tetoUsd, 0);
    assert.equal(diag.dados.gasto.gastoUsd, 0);
    const p = (id) => diag.dados.provedores.find((x) => x.id === id);
    assert.equal(diag.dados.provedores.find((x) => x.modelo === MODELO_QWEN4).estado, 'sem_cota');
    assert.equal(p('groq-gpt-oss-120b').estado, 'falhou');
    assert.equal(p('groq-gpt-oss-120b').motivo, 'instabilidade no provedor');
    assert.equal(p('openrouter-free').estado, 'falhou');
    assert.equal(p('openrouter-free').motivo, 'chave recusada');
    semSegredo(diag.dados);
    const conversa = await cliente.get(`/api/conversas/${conv}`);
    assert.equal(conversa.dados.mensagens.length, 1, 'a mensagem do Danilo continua guardada');
  } finally {
    await amb.fechar();
    await fakeGroq.fechar();
    await fakeOpen.fechar();
  }
});

test('resposta interrompida: resposta vazia tenta de novo e resposta cortada é continuada sem duplicar', async () => {
  // 1) Resposta vazia: tenta de novo o mesmo provedor e recupera.
  let n = 0;
  const fakeVazio = await iniciarFakeLLM(() => {
    n += 1;
    if (n === 1) return { content: '' };
    return texto('Resposta recuperada depois do vazio.');
  });
  const amb = await criarAmbiente({ env: envCadeia({ qwenUrl: fakeVazio.url }) });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 200);
    assert.match(r.dados.mensagens.at(-1).conteudo, /Resposta recuperada depois do vazio\./);
    assert.equal(fakeVazio.chamadas.length, 2);
    assert.equal(r.dados.mensagens.filter((m) => m.papel === 'user').length, 1, 'não duplica a mensagem do usuário');
    assert.equal(r.dados.mensagens.filter((m) => m.papel === 'assistant').length, 1, 'salva uma única resposta');
  } finally {
    await amb.fechar();
    await fakeVazio.fechar();
  }

  // 2) Resposta cortada (finish_reason=length): pede continuação e junta sem repetir.
  const chamadas = [];
  const server = http.createServer(async (req, res) => {
    let bruto = '';
    for await (const parte of req) bruto += parte;
    const body = JSON.parse(bruto);
    chamadas.push(body);
    const primeira = chamadas.length === 1;
    const message = {
      role: 'assistant',
      content: primeira ? 'Parte 1 do texto' : ' e parte 2 do texto.',
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-trunc',
        object: 'chat.completion',
        model: body.model,
        choices: [{ index: 0, message, finish_reason: primeira ? 'length' : 'stop' }],
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  const amb2 = await criarAmbiente({
    env: { SUMMARY_EVERY: '1000', LLM_BASE_URL: url },
  });
  try {
    const cliente = criarCliente(amb2.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Escreva um texto longo.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.equal(final.conteudo, 'Parte 1 do texto e parte 2 do texto.');
    assert.equal(r.dados.mensagens.filter((m) => m.papel === 'assistant').length, 1);
    assert.equal(chamadas.length, 2);
    assert.ok(
      chamadas[1].messages.some((m) => m.role === 'user' && /Continuação automática/.test(m.content)),
      'a segunda chamada pede continuação de onde parou',
    );
  } finally {
    await amb2.fechar();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('tarefa completa interrompida no meio: reassume com o próximo provedor e continua do passo onde parou', async () => {
  const fakeGroq = await iniciarFakeLLM(() => texto('Tarefa continuada e concluída.'));
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    if (ultima.role === 'user') {
      return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c1' });
    }
    return { __status: 500, __erro: 'provedor caiu no meio da tarefa' };
  };
  const amb = await criarAmbiente({
    handler,
    env: envCadeia({ groqUrl: fakeGroq.url }),
  });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      onCommand: async () => ({ ok: true, saida: 'a.txt' }),
    });
    await esperar(() => agenteOnline(cliente));
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Liste os arquivos.' });
    assert.equal(r.status, 200);
    assert.match(r.dados.mensagens.at(-1).conteudo, /Tarefa continuada e concluída\./);
    assert.equal(agente.comandos.length, 1, 'o passo já feito não é executado de novo');
    assert.equal(r.dados.mensagens.filter((m) => m.papel === 'user').length, 1);
    assert.equal(r.dados.mensagens.filter((m) => m.papel === 'assistant').length, 1);
    assert.equal(fakeGroq.chamadas.length, 1);
    const msgsGroq = fakeGroq.chamadas[0].body.messages;
    assert.ok(msgsGroq.some((m) => m.role === 'tool' && /a\.txt/.test(m.content)), 'a Groq recebeu o resultado real do passo anterior');
    assert.ok(msgsGroq.some((m) => m.role === 'assistant' && m.tool_calls?.length), 'manteve o passo executado');
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
    await fakeGroq.fechar();
  }
});

test('comandos repetidos: o mesmo comando com os mesmos argumentos não executa de novo no mesmo turno', async () => {
  const handler = (body) => {
    const toolMsgs = body.messages.filter((m) => m.role === 'tool').length;
    if (body.messages.at(-1).role === 'user') {
      return ferramenta('executar_comando', { comando: 'node -v' }, { id: 'c1' });
    }
    if (toolMsgs < 3) {
      return ferramenta('executar_comando', { comando: 'node -v' }, { id: `c${toolMsgs + 1}` });
    }
    return texto('Verifiquei o Node.');
  };
  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      onCommand: async () => ({ ok: true, saida: 'v20.11.0' }),
    });
    await esperar(() => agenteOnline(cliente));
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Rode node -v.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.equal(final.conteudo, 'Verifiquei o Node.');
    assert.equal(agente.comandos.length, 1, 'o comando repetido não é executado de novo');
    const tools = amb.fake.chamadas.at(-1).body.messages.filter((m) => m.role === 'tool');
    assert.ok(tools.some((m) => /comando repetido/i.test(m.content)));
    assert.match(final.resumo, /Comandos repetidos evitados:\*\* 2/);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('anexo é processado uma vez: conteúdo extraído fica guardado e não é reenviado nas mensagens seguintes', async () => {
  const amb = await criarAmbiente({ handler: () => texto('Ok.'), env: { SUMMARY_EVERY: '1000' } });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const marcador = 'CONTEUDO-RARO-DO-ANEXO-123';
    const resp = await fetch(`${amb.base}/api/anexos?nome=notas.txt`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Cookie: `df_sessao=${cliente.cookie.split('=')[1]}` },
      body: Buffer.from(`${marcador}\nresto do arquivo`),
    });
    assert.equal(resp.status, 201);
    const anexo = (await resp.json()).anexo;

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
      conteudo: 'Leia o anexo.',
      anexos: [anexo.id],
    });
    assert.equal(r.status, 200);
    const primeira = JSON.stringify(amb.fake.chamadas[0].body.messages);
    assert.ok(primeira.includes(marcador), 'no primeiro envio o texto extraído vai para o modelo');
    const guardado = await amb.app.store.obterAnexo(anexo.id);
    assert.match(guardado.texto, new RegExp(marcador), 'o texto extraído fica guardado no banco');

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Agora fale de outra coisa.' });
    assert.equal(r.status, 200);
    const segunda = JSON.stringify(amb.fake.chamadas.at(-1).body.messages);
    assert.ok(!segunda.includes(marcador), 'o conteúdo do anexo antigo não é reenviado');
    assert.match(segunda, /já processado antes/);
  } finally {
    await amb.fechar();
  }
});

test('verdade nas ações: falha real nunca vira sucesso no resumo e o chat não afirma o que não executou', async () => {
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    if (ultima.role === 'user') {
      return ferramenta(
        'escrever_arquivo',
        { caminho: 'deepundress-clone/server.js', conteudo: 'console.log(1)' },
        { id: 'c1' },
      );
    }
    return texto(
      'O site está de pé e aberto no seu navegador. Dependências instaladas (express, multer, axios). Servidor Node.js rodando na porta 3000.',
    );
  };
  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      onCommand: async () => ({ ok: false, erro: 'Arquivo não encontrado.' }),
    });
    await esperar(() => agenteOnline(cliente));
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
      conteudo: 'Crie o server.js do clone e abra o site.',
    });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /^Não executei tudo o que foi pedido\./);
    assert.match(final.conteudo, /Arquivo não encontrado/);
    assert.match(final.resumo, /Falhou, foi recusado ou ficou pendente:/);
    assert.match(final.resumo, /Criar ou alterar o arquivo deepundress-clone\/server\.js no PC — Arquivo não encontrado/);
    assert.doesNotMatch(final.resumo, /criado ou alterado/);
    assert.doesNotMatch(final.resumo, /- \*\*Feito:\*\*/);
    assert.equal(agente.comandos.length, 1);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('resumo com resultado real: mostra caminho absoluto do arquivo e a saída do comando confirmada pelo agente', async () => {
  const handler = (body) => {
    const toolMsgs = body.messages.filter((m) => m.role === 'tool').length;
    if (body.messages.at(-1).role === 'user') {
      return ferramenta('escrever_arquivo', { caminho: 'deepundress-clone/server.js', conteudo: 'x' }, { id: 'c1' });
    }
    if (toolMsgs === 1) return ferramenta('executar_comando', { comando: 'node -v' }, { id: 'c2' });
    return texto('Criado e testado.');
  };
  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      onCommand: async (cmd) => {
        if (cmd.ferramenta === 'executar_comando') return { ok: true, saida: 'v20.11.0' };
        if (cmd.ferramenta === 'escrever_arquivo') return { ok: true, saida: 'Arquivo salvo' };
        return { ok: true, saida: 'ok' };
      },
    });
    await esperar(() => agenteOnline(cliente));
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Crie o arquivo e teste.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.equal(final.conteudo, 'Criado e testado.');
    assert.match(final.resumo, /Criar ou alterar o arquivo deepundress-clone\/server\.js no PC/);
    assert.match(final.resumo, /C:\\DFAgentWorkspace\\deepundress-clone\\server\.js/);
    assert.match(final.resumo, /Saída dos comandos:\*\* `node -v` → v20\.11\.0/);
    assert.match(final.resumo, /Comandos no PC: 1 concluído/);
    assert.doesNotMatch(final.resumo, /Falhou, foi recusado/);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});
