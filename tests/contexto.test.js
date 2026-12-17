import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { limitarHistorico, truncarTexto } from '../src/contexto.js';
import { carregarConfig } from '../src/config.js';
import {
  SENHA_TESTE,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  texto,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

test('limitarHistorico corta por quantidade, por tamanho de mensagem e por total, mantendo a mais recente', () => {
  const msgs = Array.from({ length: 10 }, (_, i) => ({ papel: 'user', content: `m${i} ${'x'.repeat(30)}` }));

  const porQtd = limitarHistorico(msgs, { limiteMensagens: 3, maxCharsPorMensagem: 1000, maxCharsTotal: 10000 });
  assert.equal(porQtd.mensagens.length, 3);
  assert.equal(porQtd.omitidas, 7);
  assert.match(porQtd.mensagens[0].content, /^m7 /);
  assert.match(porQtd.mensagens[2].content, /^m9 /);

  const longa = 'a'.repeat(5000);
  const porMensagem = limitarHistorico([{ papel: 'user', content: longa }], {
    limiteMensagens: 5,
    maxCharsPorMensagem: 300,
    maxCharsTotal: 10_000,
  });
  assert.equal(porMensagem.mensagens[0].content.length, 300);
  assert.match(porMensagem.mensagens[0].content, /cortado/);
  assert.equal(truncarTexto('curto', 100), 'curto');

  const porTotal = limitarHistorico(msgs, { limiteMensagens: 10, maxCharsPorMensagem: 1000, maxCharsTotal: 80 });
  assert.ok(porTotal.mensagens.length >= 1);
  assert.ok(porTotal.mensagens.length < 10);
  assert.ok(porTotal.mensagens.reduce((s, m) => s + m.content.length, 0) <= 80);
  assert.match(porTotal.mensagens.at(-1).content, /^m9 /);
  assert.equal(porTotal.omitidas, 10 - porTotal.mensagens.length);

  // A mensagem mais recente nunca some, mesmo maior que o orçamento total.
  const so = limitarHistorico([{ papel: 'user', content: 'z'.repeat(500) }], {
    limiteMensagens: 5,
    maxCharsPorMensagem: 1000,
    maxCharsTotal: 100,
  });
  assert.equal(so.mensagens.length, 1);
  assert.equal(so.mensagens[0].content.length, 100);
});

test('config lê os limites de conversa longa com padrões seguros e valores válidos', () => {
  const base = { APP_PASSWORD: 'senha-boa-123', AGENT_TOKEN: 'token-bom-com-20-caracteres' };
  const padrao = carregarConfig({ ...base, LLM_API_KEY: 'x' });
  assert.equal(padrao.historicoLimite, 20);
  assert.equal(padrao.mensagemMaxChars, 4000);
  assert.equal(padrao.contextoMaxChars, 24_000);
  assert.equal(padrao.llm.maxTokens, 1024);

  const ajustado = carregarConfig({
    ...base,
    LLM_API_KEY: 'x',
    CHAT_HISTORY_LIMIT: '8',
    CHAT_MESSAGE_MAX_CHARS: '1500',
    CHAT_CONTEXT_MAX_CHARS: '9000',
    CHAT_MAX_TOKENS: '700',
  });
  assert.equal(ajustado.historicoLimite, 8);
  assert.equal(ajustado.mensagemMaxChars, 1500);
  assert.equal(ajustado.contextoMaxChars, 9000);
  assert.equal(ajustado.llm.maxTokens, 700);

  const invalido = carregarConfig({ ...base, LLM_API_KEY: 'x', CHAT_HISTORY_LIMIT: 'abc', CHAT_MAX_TOKENS: '1' });
  assert.equal(invalido.historicoLimite, 20);
  assert.equal(invalido.llm.maxTokens, 64);
});

test('conversa longa envia só as últimas mensagens, trunca as grandes, manda max_tokens e resume o que ficou para trás', async () => {
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    if (ultima.role === 'user' && /^Resuma a conversa abaixo/.test(ultima.content)) {
      handler.resumos += 1;
      return texto(`- Resumo ${handler.resumos} do histórico antigo.`);
    }
    return texto('Resposta curta.');
  };
  handler.resumos = 0;

  const amb = await criarAmbiente({
    handler,
    env: {
      SUMMARY_EVERY: '1000',
      CHAT_HISTORY_LIMIT: '4',
      CHAT_MESSAGE_MAX_CHARS: '400',
      CHAT_CONTEXT_MAX_CHARS: '1200',
      CHAT_MAX_TOKENS: '300',
    },
  });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;

    for (let i = 1; i <= 4; i++) {
      const trecho = `MARCADOR-ANTIGO-${i} `;
      r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: `${trecho}${'x'.repeat(i === 3 ? 3000 : 50)}` });
      assert.equal(r.status, 200);
    }

    const normal = [...amb.fake.chamadas].reverse().find((c) => c.body.tools !== undefined);
    assert.ok(normal, 'deveria existir chamada normal com ferramentas');
    assert.equal(normal.body.max_tokens, 300);
    const msgs = normal.body.messages;
    assert.equal(msgs[0].role, 'system');
    assert.ok(msgs.length - 1 <= 4, `no máximo 4 mensagens de histórico; veio ${msgs.length - 1}`);
    for (const m of msgs.slice(1)) {
      assert.ok(m.content.length <= 400, `mensagem deveria ser truncada: ${m.content.length}`);
    }
    const historicoTotal = msgs.slice(1).reduce((s, m) => s + m.content.length, 0);
    assert.ok(historicoTotal <= 1200, `histórico deveria respeitar o total: ${historicoTotal}`);

    // Mensagens antigas fora da janela foram resumidas na memória.
    assert.ok(handler.resumos >= 1, 'resumo do histórico antigo deveria ser gerado');
    r = await cliente.get('/api/memorias');
    const resumo = r.dados.memorias.find((m) => m.tipo === 'resumo' && m.origemConversaId === conv);
    assert.ok(resumo, 'resumo deveria estar salvo como memória');
    assert.match(resumo.conteudo, /- Resumo \d+ do histórico antigo/);
    const conversa = await amb.app.store.obterConversa(conv);
    assert.ok(conversa.resumida_ate >= 2, 'resumida_ate deveria cobrir as mensagens antigas');

    // O sistema avisa que houve corte e a memória traz o resumo.
    assert.match(msgs[0].content, /Histórico longo/);
    assert.match(msgs[0].content, /Resumo \d+ do histórico antigo/);
    // A mensagem mais recente do usuário continua inteira na janela.
    const ultimaUser = msgs.filter((m) => m.role === 'user').at(-1);
    assert.match(ultimaUser.content, /^MARCADOR-ANTIGO-4 /);
  } finally {
    await amb.fechar();
  }
});
