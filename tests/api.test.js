import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { carregarConfig } from '../src/config.js';
import {
  SENHA_TESTE,
  TOKEN_AGENTE_TESTE,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  ferramenta,
  texto,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

test('configuração padrão usa OpenRouter Free e exige segredos fortes', () => {
  const base = { APP_PASSWORD: 'senha-boa-123', AGENT_TOKEN: 'token-bom-com-20-caracteres' };
  assert.throws(() => carregarConfig({ ...base, APP_PASSWORD: 'curta' }), /APP_PASSWORD/);
  assert.throws(() => carregarConfig({ ...base, AGENT_TOKEN: 'curto' }), /AGENT_TOKEN/);
  assert.throws(() => carregarConfig({ ...base, LLM_PROVIDER: 'inexistente' }), /LLM_PROVIDER/);
  assert.throws(() => carregarConfig({ ...base, LLM_PROVIDER: 'custom' }), /LLM_BASE_URL/);

  const padrao = carregarConfig(base);
  assert.equal(padrao.llm.provedor, 'openrouter');
  assert.equal(padrao.llm.modelo, 'openrouter/free');
  assert.equal(padrao.llm.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(padrao.llm.configurado, false);

  const groq = carregarConfig({ ...base, LLM_PROVIDER: 'groq', LLM_API_KEY: 'x' });
  assert.equal(groq.llm.baseUrl, 'https://api.groq.com/openai/v1');
  assert.equal(groq.llm.modelo, 'openai/gpt-oss-120b');

  const gemini = carregarConfig({ ...base, LLM_PROVIDER: 'gemini', LLM_API_KEY: 'x' });
  assert.equal(gemini.llm.baseUrl, 'https://generativelanguage.googleapis.com/v1beta/openai');
  assert.equal(gemini.llm.modelo, 'gemini-3.8-flash');

  const demo = carregarConfig({ ...base, LLM_PROVIDER: 'mock' });
  assert.equal(demo.llm.modoSimulado, true);
  assert.equal(demo.llm.configurado, true);
});

test('login, sessão, logout, CSRF e proteção das rotas', async () => {
  const amb = await criarAmbiente({ env: { PUBLIC_ORIGIN: 'https://app.exemplo.com' } });
  try {
    const cliente = criarCliente(amb.base);

    let r = await cliente.get('/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.dados.ok, true);
    assert.equal(r.dados.app, 'DF Agent');

    for (const [metodo, caminho] of [
      ['GET', '/api/conversas'],
      ['POST', '/api/conversas'],
      ['GET', '/api/memorias'],
      ['GET', '/api/estado'],
    ]) {
      r = await cliente.req(metodo, caminho, { corpo: metodo === 'POST' ? {} : undefined });
      assert.equal(r.status, 401, `${metodo} ${caminho} deveria exigir login`);
    }

    r = await cliente.post('/api/agente/poll', { agentId: 'agente-x' });
    assert.equal(r.status, 401);
    r = await cliente.post('/api/agente/poll', { agentId: 'agente-x' }, { token: 'token-errado' });
    assert.equal(r.status, 401);
    r = await cliente.post('/api/agente/resultado', { agentId: 'agente-x', id: 'nada' });
    assert.equal(r.status, 401);

    r = await cliente.get('/api/sessao');
    assert.equal(r.status, 200);
    assert.equal(r.dados.autenticado, false);

    r = await cliente.post('/api/login', { senha: 'senha-errada' });
    assert.equal(r.status, 401);
    assert.match(r.dados.erro, /Senha incorreta/);
    assert.equal(cliente.cookie, '');

    r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    assert.equal(r.dados.ok, true);
    assert.equal(r.dados.autenticado, true);
    assert.match(r.setCookie, /HttpOnly/);
    assert.match(r.setCookie, /SameSite=Lax/);
    assert.match(r.setCookie, /Path=\//);

    r = await cliente.get('/api/sessao');
    assert.equal(r.status, 200);
    assert.equal(r.dados.autenticado, true);
    assert.equal(r.dados.llm.provedor, 'openrouter');
    assert.equal(r.dados.agente.online, false);
    assert.equal(r.dados.banco, 'sqlite');
    const sessaoTexto = JSON.stringify(r.dados);
    assert.ok(!sessaoTexto.includes('chave-fake-de-teste'), 'a chave do modelo não pode aparecer');
    assert.ok(!sessaoTexto.includes(TOKEN_AGENTE_TESTE), 'o token do agente não pode aparecer');

    // CSRF: origem diferente do host é recusada; origem explicitamente permitida passa.
    r = await cliente.post('/api/conversas', {}, { headersExtras: { Origin: 'https://site-malicioso.example' } });
    assert.equal(r.status, 403);
    assert.match(r.dados.erro, /Origem/);
    r = await cliente.post('/api/conversas', {}, { headersExtras: { Origin: 'https://app.exemplo.com' } });
    assert.equal(r.status, 201);
    const conversaExtra = r.dados.conversa.id;
    r = await cliente.del(`/api/conversas/${conversaExtra}`);
    assert.equal(r.status, 200);

    // Sessão criada e limite de corpo.
    r = await cliente.post('/api/conversas', {});
    assert.equal(r.status, 201);
    assert.equal(r.dados.conversa.titulo, 'Nova conversa');
    assert.deepEqual(r.dados.mensagens, []);
    assert.deepEqual(r.dados.acoes, []);

    r = await cliente.post('/api/login', { senha: 'x'.repeat(20_000) });
    assert.ok([400, 413].includes(r.status), `corpo enorme deveria ser recusado (status ${r.status})`);

    r = await cliente.get('/api/rota-que-nao-existe');
    assert.equal(r.status, 404);

    // Página inicial e arquivos estáticos.
    const html = await fetch(`${amb.base}/`);
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-type'), /text\/html/);
    assert.match(html.headers.get('content-security-policy'), /default-src 'self'/);
    const corpoHtml = await html.text();
    assert.match(corpoHtml, /DF Agent/);
    assert.match(corpoHtml, /lang="pt-BR"/);
    const md = await fetch(`${amb.base}/markdown.js`);
    assert.equal(md.status, 200);
    assert.match(md.headers.get('content-type'), /javascript/);

    // Logout invalida a sessão.
    r = await cliente.post('/api/logout', {});
    assert.equal(r.status, 200);
    r = await cliente.get('/api/conversas');
    assert.equal(r.status, 401);
  } finally {
    await amb.fechar();
  }
});

test('login bloqueia após 8 tentativas erradas', async () => {
  const amb = await criarAmbiente();
  try {
    const cliente = criarCliente(amb.base);
    for (let i = 0; i < 8; i++) {
      const r = await cliente.post('/api/login', { senha: `errada-${i}` });
      assert.equal(r.status, 401);
    }
    const r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 429);
    assert.match(r.dados.erro, /Muitas tentativas/);
  } finally {
    await amb.fechar();
  }
});

test('chat salva memória, lembra entre conversas e permite ver e apagar', async () => {
  const handler = (body) => {
    const mensagens = body.messages;
    const ultima = mensagens[mensagens.length - 1];
    if (ultima.role === 'tool') {
      handler.ultimoResultadoTool = ultima.content;
      return texto('Anotado! Vou lembrar disso.');
    }
    if (ultima.role === 'user' && /lembre/i.test(ultima.content)) {
      return ferramenta(
        'salvar_memoria',
        { tipo: 'preferencia', conteudo: 'Prefere respostas curtas e diretas.' },
        { id: 'call_memoria' },
      );
    }
    return texto('Resposta de teste do assistente.');
  };

  const amb = await criarAmbiente({ handler });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);

    // Conversa 1: modelo pede para salvar memória e recebe o resultado da ferramenta.
    r = await cliente.post('/api/conversas', {});
    assert.equal(r.status, 201);
    const conv1 = r.dados.conversa.id;

    r = await cliente.post(`/api/conversas/${conv1}/mensagens`, {
      conteudo: 'Lembre que eu prefiro respostas curtas e diretas.',
    });
    assert.equal(r.status, 200);
    assert.equal(r.dados.conversa.titulo.startsWith('Lembre que eu prefiro'), true);
    assert.equal(r.dados.mensagens.length, 2);
    assert.equal(r.dados.mensagens[0].papel, 'user');
    assert.equal(r.dados.mensagens[1].papel, 'assistant');
    assert.equal(r.dados.mensagens[1].conteudo, 'Anotado! Vou lembrar disso.');
    assert.equal(r.dados.acoes.length, 0);

    assert.equal(amb.fake.chamadas.length, 2);
    const primeira = amb.fake.chamadas[0];
    assert.equal(primeira.headers.authorization, 'Bearer chave-fake-de-teste');
    assert.equal(primeira.headers['x-title'], 'DF Agent');
    assert.ok(primeira.headers['http-referer']);
    assert.equal(primeira.body.model, 'modelo-fake');
    assert.equal(primeira.body.tool_choice, 'auto');
    const nomesFerramentas = new Set(primeira.body.tools.map((t) => t.function.name));
    for (const esperada of [
      'salvar_memoria',
      'executar_comando',
      'ler_arquivo',
      'listar_arquivos',
      'escrever_arquivo',
      'apagar_arquivo',
      'instalar_pacote',
      'pesquisar_web',
      'consultar_github',
    ]) {
      assert.ok(nomesFerramentas.has(esperada), `ferramenta ausente: ${esperada}`);
    }
    const system = primeira.body.messages[0];
    assert.equal(system.role, 'system');
    assert.match(system.content, /DF Agent/);
    assert.match(system.content, /português do Brasil/);
    assert.match(system.content, /Nunca gere código ou instruções para atacar terceiros/);
    assert.match(system.content, /salvar_memoria/);

    const segunda = amb.fake.chamadas[1];
    assert.equal(segunda.body.messages.at(-1).role, 'tool');
    assert.equal(segunda.body.messages.at(-1).tool_call_id, 'call_memoria');
    assert.match(segunda.body.messages.at(-1).content, /Memória salva como preferencia/);
    assert.match(segunda.body.messages.at(-1).content, /Prefere respostas curtas e diretas/);
    assert.match(handler.ultimoResultadoTool, /Memória salva como preferencia/);
    assert.equal(segunda.body.messages.at(-2).role, 'assistant');
    assert.equal(segunda.body.messages.at(-2).tool_calls[0].function.name, 'salvar_memoria');

    // Tela de memória: o fato está salvo.
    r = await cliente.get('/api/memorias');
    assert.equal(r.status, 200);
    assert.equal(r.dados.memorias.length, 1);
    const memoria = r.dados.memorias[0];
    assert.equal(memoria.tipo, 'preferencia');
    assert.equal(memoria.conteudo, 'Prefere respostas curtas e diretas.');
    assert.equal(memoria.origemConversaId, conv1);

    // Conversa 2: o system prompt recebe a memória salva na conversa 1.
    r = await cliente.post('/api/conversas', {});
    const conv2 = r.dados.conversa.id;
    r = await cliente.post(`/api/conversas/${conv2}/mensagens`, { conteudo: 'Qual é a minha preferência?' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.length, 2);
    const chamadaConv2 = amb.fake.chamadas.at(-1);
    assert.equal(chamadaConv2.body.messages[0].role, 'system');
    assert.match(chamadaConv2.body.messages[0].content, /Memória persistente sobre o Danilo/);
    assert.match(chamadaConv2.body.messages[0].content, /Prefere respostas curtas e diretas\./);
    assert.equal(chamadaConv2.body.messages.at(-1).content, 'Qual é a minha preferência?');

    // Apagar memória: some da tela e do prompt.
    r = await cliente.del(`/api/memorias/${memoria.id}`);
    assert.equal(r.status, 200);
    r = await cliente.get('/api/memorias');
    assert.equal(r.dados.memorias.length, 0);
    r = await cliente.del(`/api/memorias/${memoria.id}`);
    assert.equal(r.status, 404);

    r = await cliente.post('/api/conversas', {});
    const conv3 = r.dados.conversa.id;
    r = await cliente.post(`/api/conversas/${conv3}/mensagens`, { conteudo: 'Outra pergunta qualquer.' });
    assert.equal(r.status, 200);
    const chamadaConv3 = amb.fake.chamadas.at(-1);
    assert.ok(!chamadaConv3.body.messages[0].content.includes('Prefere respostas curtas e diretas.'));

    // Memória manual: criar, deduplicar, validar e apagar.
    r = await cliente.post('/api/memorias', { tipo: 'invalido', conteudo: 'x' });
    assert.equal(r.status, 400);
    r = await cliente.post('/api/memorias', { tipo: 'fato', conteudo: 'Mora em São Paulo.' });
    assert.equal(r.status, 201);
    const manual = r.dados.memoria;
    assert.equal(manual.conteudo, 'Mora em São Paulo.');
    r = await cliente.post('/api/memorias', { tipo: 'fato', conteudo: '  mora em são paulo.  ' });
    assert.equal(r.status, 201);
    assert.equal(r.dados.memoria.id, manual.id);
    r = await cliente.get('/api/memorias');
    assert.equal(r.dados.memorias.length, 1);
    r = await cliente.del(`/api/memorias/${manual.id}`);
    assert.equal(r.status, 200);

    // Conversas: listar, excluir e confirmar que sumiu.
    r = await cliente.get('/api/conversas');
    assert.equal(r.status, 200);
    assert.equal(r.dados.conversas.length, 3);
    assert.ok(r.dados.conversas.every((c) => c.ultimaMensagem.length > 0));
    r = await cliente.del(`/api/conversas/${conv1}`);
    assert.equal(r.status, 200);
    r = await cliente.get(`/api/conversas/${conv1}`);
    assert.equal(r.status, 404);
    r = await cliente.del(`/api/conversas/${conv1}`);
    assert.equal(r.status, 404);
    r = await cliente.get(`/api/conversas/${conv2}`);
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.length, 2);
    r = await cliente.get('/api/conversas');
    assert.equal(r.dados.conversas.length, 2);
    const ids = r.dados.conversas.map((c) => c.id);
    assert.ok(ids.includes(conv2) && ids.includes(conv3));
  } finally {
    await amb.fechar();
  }
});

test('resumo automático de conversas antigas entra na memória e é removido com a conversa', async () => {
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    if (ultima.role === 'user' && /^Resuma a conversa abaixo/.test(ultima.content)) {
      handler.resumos += 1;
      return texto(`- Resumo automático ${handler.resumos}: conversa sobre Python e projetos do Danilo.`);
    }
    return texto('Resposta normal do assistente.');
  };
  handler.resumos = 0;

  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '2' } });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);

    r = await cliente.post('/api/conversas', {});
    const conv1 = r.dados.conversa.id;
    r = await cliente.post(`/api/conversas/${conv1}/mensagens`, { conteudo: 'Vamos usar Python no projeto.' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.length, 2);
    assert.equal(amb.fake.chamadas.length, 2, 'uma chamada normal + uma de resumo');
    assert.equal(amb.fake.chamadas[1].body.tools, undefined, 'resumo não deve oferecer ferramentas');

    r = await cliente.get('/api/memorias');
    assert.equal(r.dados.memorias.length, 1);
    let resumo = r.dados.memorias[0];
    assert.equal(resumo.tipo, 'resumo');
    assert.equal(resumo.origemConversaId, conv1);
    assert.match(resumo.conteudo, /Resumo automático 1/);
    let conversa = await amb.app.store.obterConversa(conv1);
    assert.equal(conversa.resumida_ate, 2);

    // Mais uma troca: o mesmo resumo é atualizado, sem duplicar.
    r = await cliente.post(`/api/conversas/${conv1}/mensagens`, { conteudo: 'Qual biblioteca usar?' });
    assert.equal(r.status, 200);
    assert.equal(amb.fake.chamadas.length, 4);
    r = await cliente.get('/api/memorias');
    assert.equal(r.dados.memorias.length, 1);
    resumo = r.dados.memorias[0];
    assert.match(resumo.conteudo, /Resumo automático 2/);
    conversa = await amb.app.store.obterConversa(conv1);
    assert.equal(conversa.resumida_ate, 4);

    // Nova conversa recebe o resumo da conversa antiga no prompt.
    r = await cliente.post('/api/conversas', {});
    const conv2 = r.dados.conversa.id;
    r = await cliente.post(`/api/conversas/${conv2}/mensagens`, { conteudo: 'Oi, tudo bem?' });
    assert.equal(r.status, 200);
    const chamadaNormalConv2 = amb.fake.chamadas.find(
      (c) => c.body.messages.at(-1).role === 'user' && c.body.messages.at(-1).content === 'Oi, tudo bem?',
    );
    assert.ok(chamadaNormalConv2, 'deveria existir a chamada normal da conversa 2');
    assert.match(chamadaNormalConv2.body.messages[0].content, /Resumo automático 2/);
    assert.match(chamadaNormalConv2.body.messages[0].content, /Resumos de conversas/);

    // Excluir a conversa 1 apaga o resumo dela, mas mantém o resumo da conversa 2.
    r = await cliente.get('/api/memorias');
    const resumos = r.dados.memorias.filter((m) => m.tipo === 'resumo');
    assert.equal(resumos.length, 2);
    r = await cliente.del(`/api/conversas/${conv1}`);
    assert.equal(r.status, 200);
    r = await cliente.get('/api/memorias');
    const restantes = r.dados.memorias.filter((m) => m.tipo === 'resumo');
    assert.equal(restantes.length, 1);
    assert.equal(restantes[0].origemConversaId, conv2);
    assert.match(restantes[0].conteudo, /Resumo automático 3/);
  } finally {
    await amb.fechar();
  }
});

test('erros do provedor viram mensagens claras em português e não derrubam o servidor', async () => {
  let modo = 'limite';
  const handler = () => {
    if (modo === 'limite') return { __status: 429, __erro: 'rate limit exceeded' };
    return texto('Resposta recuperada.');
  };
  const amb = await criarAmbiente({ handler });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    let r = await cliente.post('/api/conversas', {});
    const id = r.dados.conversa.id;
    r = await cliente.post(`/api/conversas/${id}/mensagens`, { conteudo: 'Olá' });
    assert.equal(r.status, 502);
    assert.match(r.dados.erro, /Limite de uso do provedor atingido/);
    assert.ok(!r.dados.erro.includes('chave-fake-de-teste'));
    assert.equal(amb.fake.chamadas.length, 2, 'deve tentar de novo uma vez em 429');

    // O servidor continua de pé e o histórico preserva a mensagem do usuário.
    modo = 'ok';
    r = await cliente.get(`/api/conversas/${id}`);
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.length, 1);
    assert.equal(r.dados.mensagens[0].conteudo, 'Olá');
    r = await cliente.post(`/api/conversas/${id}/mensagens`, { conteudo: 'Tenta de novo' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Resposta recuperada.');
  } finally {
    await amb.fechar();
  }
});
