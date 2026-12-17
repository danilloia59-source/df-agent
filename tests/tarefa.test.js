import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { podarResultadosAntigos } from '../src/contexto.js';
import { carregarConfig } from '../src/config.js';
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
  texto,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

test('config do modo tarefa completa: CHAT_MAX_STEPS padrão alto, ajustável e limitado', () => {
  const base = { APP_PASSWORD: 'senha-boa-123', AGENT_TOKEN: 'token-bom-com-20-caracteres', LLM_API_KEY: 'x' };
  assert.equal(carregarConfig(base).maxPassos, 60);
  assert.equal(carregarConfig({ ...base, CHAT_MAX_STEPS: '120' }).maxPassos, 120);
  assert.equal(carregarConfig({ ...base, CHAT_MAX_STEPS: 'abc' }).maxPassos, 60);
  assert.equal(carregarConfig({ ...base, CHAT_MAX_STEPS: '0' }).maxPassos, 1);
  assert.equal(carregarConfig({ ...base, CHAT_MAX_STEPS: '9999' }).maxPassos, 500);
});

test('podarResultadosAntigos encurta resultados antigos, preserva os recentes e mantém tool_call_id', () => {
  const msgs = [
    { role: 'system', content: 'sistema' },
    { role: 'user', content: 'faça tudo' },
  ];
  for (let i = 0; i < 6; i++) {
    msgs.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'listar_arquivos', arguments: '{}' } }] });
    msgs.push({ role: 'tool', tool_call_id: `c${i}`, content: `R${i}:${'x'.repeat(1500)}` });
  }
  const { mensagens, cortadas } = podarResultadosAntigos(msgs, { maxChars: 5000 });
  assert.ok(cortadas >= 4);
  const tools = mensagens.filter((m) => m.role === 'tool');
  assert.equal(tools.length, 6, 'nenhum resultado some (tool_call_id continua pareado)');
  tools.forEach((m, i) => assert.equal(m.tool_call_id, `c${i}`));
  // Os dois mais recentes ficam inteiros; os antigos são encurtados.
  assert.equal(tools[4].content.length, 1503);
  assert.equal(tools[5].content.length, 1503);
  for (let i = 0; i < 4; i++) {
    assert.ok(tools[i].content.length < 600, `resultado ${i} deveria ser curto: ${tools[i].content.length}`);
    assert.match(tools[i].content, /resultado antigo resumido/);
  }
  const total = tools.reduce((s, m) => s + m.content.length, 0);
  assert.ok(total <= 5000, `total de resultados deveria caber no limite: ${total}`);
  // System e user não são alterados.
  assert.equal(mensagens[0].content, 'sistema');
  assert.equal(mensagens[1].content, 'faça tudo');
});

test('tarefa completa executa mais de 8 passos e vai até o fim (chat do site)', async () => {
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    if (ultima.role === 'user') return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_0' });
    if (ultima.role === 'tool') {
      const passosFeitos = body.messages.filter((m) => m.role === 'tool').length;
      if (passosFeitos < 12) {
        return ferramenta('listar_arquivos', { caminho: '.' }, { id: `c_${passosFeitos}` });
      }
      return texto('Tarefa completa concluída: 12 passos executados e conferidos.');
    }
    return texto('ok');
  };
  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    let r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      hostname: 'PC-TAREFA',
      onCommand: async () => ({ ok: true, saida: 'a.txt' }),
    });
    await esperar(() => agenteOnline(cliente));

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Faça o diagnóstico completo' });
    assert.equal(r.status, 200);
    const ultima = r.dados.mensagens.at(-1);
    assert.equal(ultima.papel, 'assistant');
    assert.match(ultima.conteudo, /Tarefa completa concluída/);
    assert.ok(!/passos demais/i.test(ultima.conteudo));
    assert.equal(agente.comandos.length, 12, 'deveria executar os 12 passos, acima do antigo limite de 8');
    assert.ok(amb.fake.chamadas.length >= 13);
    // O prompt de sistema continua com o modo tarefa completa em todos os passos.
    assert.match(amb.fake.chamadas[0].body.messages[0].content, /Modo tarefa completa/);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('limite de passos ajustável por CHAT_MAX_STEPS encerra com aviso claro em vez de "divida o pedido"', async () => {
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    if (ultima.role === 'tool') return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_loop' });
    return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_inicio' });
  };
  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000', CHAT_MAX_STEPS: '4' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    let r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, { onCommand: async () => ({ ok: true, saida: 'ok' }) });
    await esperar(() => agenteOnline(cliente));

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Tarefa sem fim' });
    assert.equal(r.status, 200);
    const ultima = r.dados.mensagens.at(-1).conteudo;
    assert.match(ultima, /limite de 4 passos/);
    assert.match(ultima, /CHAT_MAX_STEPS/);
    assert.ok(!/passos demais/i.test(ultima));
    assert.equal(agente.comandos.length, 4, 'deve executar exatamente o limite configurado');
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('tarefa completa para em ação destrutiva, espera a confirmação e depois segue até o fim', async () => {
  let listagens = 0;
  const handler = (body) => {
    const msgs = body.messages;
    const ultima = msgs[msgs.length - 1];
    if (ultima.role === 'user' && ultima.content.startsWith('[Evento interno')) {
      if (/Status: recusada/.test(ultima.content)) return texto('Tudo bem, não apaguei; segui com o resto do diagnóstico.');
      if (/apagado: lixo\.tmp/.test(ultima.content)) return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_depois' });
      return texto('Confirmação tratada.');
    }
    if (ultima.role === 'tool') {
      if (/^passo1/.test(ultima.content)) return ferramenta('apagar_arquivo', { caminho: 'lixo.tmp' }, { id: 'c_apagar' });
      if (/^apagado: lixo\.tmp/.test(ultima.content)) return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_depois' });
      if (/^passo2/.test(ultima.content)) return texto('Diagnóstico completo terminado depois da confirmação.');
      return texto('Resultado inesperado no teste.');
    }
    return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_inicio' });
  };

  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    let r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      hostname: 'PC-TAREFA',
      onCommand: async (cmd) => {
        if (cmd.ferramenta === 'apagar_arquivo') return { ok: true, saida: `apagado: ${cmd.argumentos.caminho}` };
        listagens += 1;
        return { ok: true, saida: `passo${listagens}: a.txt` };
      },
    });
    await esperar(() => agenteOnline(cliente));

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Diagnostique e limpe o lixo.tmp' });
    assert.equal(r.status, 200);
    let acao = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(acao, 'apagar arquivo deve pedir confirmação');
    assert.equal(acao.ferramenta, 'apagar_arquivo');
    assert.match(r.dados.mensagens.at(-1).conteudo, /confirmação/i);
    assert.equal(listagens, 1, 'o primeiro passo seguro executou antes de parar');
    assert.equal(
      agente.comandos.filter((c) => c.ferramenta === 'apagar_arquivo').length,
      0,
      'nada destrutivo pode executar antes de confirmar',
    );

    // O Danilo confirma: executa a ação e a tarefa continua sozinha até o fim.
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    acao = r.dados.acoes.find((a) => a.id === acao.id);
    assert.equal(acao.status, 'executada');
    assert.match(r.dados.mensagens.at(-1).conteudo, /Diagnóstico completo terminado/);
    assert.equal(agente.comandos.filter((c) => c.ferramenta === 'apagar_arquivo').length, 1);
    assert.equal(listagens, 2, 'os passos seguintes ao destrutivo rodaram depois da confirmação');
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('tarefa longa: resultados antigos de ferramentas são encurtados antes de enviar ao modelo', async () => {
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    if (ultima.role === 'user') return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_0' });
    if (ultima.role === 'tool') {
      const passosFeitos = body.messages.filter((m) => m.role === 'tool').length;
      if (passosFeitos < 6) return ferramenta('listar_arquivos', { caminho: '.' }, { id: `c_${passosFeitos}` });
      return texto('Fim da tarefa longa.');
    }
    return texto('ok');
  };
  const amb = await criarAmbiente({
    handler,
    env: { SUMMARY_EVERY: '1000', CHAT_CONTEXT_MAX_CHARS: '5000' },
  });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    let r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      onCommand: async () => ({ ok: true, saida: `ARQUIVO:${'y'.repeat(1500)}` }),
    });
    await esperar(() => agenteOnline(cliente));

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Tarefa longa' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Fim da tarefa longa.');
    const ultimaChamada = amb.fake.chamadas.at(-1).body.messages;
    const tools = ultimaChamada.filter((m) => m.role === 'tool');
    assert.equal(tools.length, 6, 'todos os resultados continuam pareados com os tool_calls');
    const total = tools.reduce((s, m) => s + m.content.length, 0);
    assert.ok(total <= 5000, `resultados enviados deveriam caber no limite: ${total}`);
    assert.match(tools[0].content, /resultado antigo resumido/);
    assert.ok(tools[5].content.length >= 1500, 'o resultado mais recente fica inteiro');
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});
