import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  SENHA_TESTE,
  TOKEN_AGENTE_TESTE,
  agenteOnline,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  esperar,
  ferramenta,
  texto,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

/**
 * Agente simulado que, como o agente real, continua fazendo poll enquanto um
 * comando está em andamento. O comando "comando-longo" só termina quando
 * recebe um pedido "cancelar"; "saida-grande" devolve 5.000 caracteres.
 */
function iniciarAgenteAssincrono(base, token = TOKEN_AGENTE_TESTE) {
  let parado = false;
  const controle = new AbortController();
  const cabecalhos = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const comandos = [];
  const cancelados = [];
  let emAndamento = null;
  const laco = (async () => {
    while (!parado) {
      try {
        const resp = await fetch(`${base}/api/agente/poll`, {
          method: 'POST',
          headers: cabecalhos,
          body: JSON.stringify({ agentId: 'agente-teste', hostname: 'PC-RAPIDO', workspace: 'C:\\DFAgentWorkspace', versao: 'teste', so: 'windows' }),
          signal: controle.signal,
        });
        if (parado) break;
        const dados = await resp.json();
        if (dados?.tipo === 'comando') {
          comandos.push(dados);
          const cmd = dados.argumentos?.comando || '';
          if (dados.ferramenta === 'executar_comando' && cmd === 'comando-longo') {
            emAndamento = { id: dados.id };
            continue;
          }
          const saida = dados.ferramenta === 'executar_comando' && cmd === 'saida-grande' ? 'A'.repeat(5000) : 'ok';
          await fetch(`${base}/api/agente/resultado`, {
            method: 'POST',
            headers: cabecalhos,
            body: JSON.stringify({ agentId: 'agente-teste', id: dados.id, ok: true, saida, erro: '' }),
            signal: controle.signal,
          });
        } else if (dados?.tipo === 'cancelar') {
          cancelados.push(dados.id);
          if (emAndamento?.id === dados.id) {
            emAndamento = null;
            await fetch(`${base}/api/agente/resultado`, {
              method: 'POST',
              headers: cabecalhos,
              body: JSON.stringify({
                agentId: 'agente-teste',
                id: dados.id,
                ok: false,
                saida: '',
                erro: 'comando cancelado a pedido do chat; o processo foi encerrado',
              }),
              signal: controle.signal,
            });
          }
        }
      } catch {
        if (parado) break;
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  })();
  return {
    comandos,
    cancelados,
    async parar() {
      parado = true;
      controle.abort();
      await laco.catch(() => {});
    },
  };
}

function handlerLongo(body) {
  const ultima = body.messages[body.messages.length - 1];
  if (ultima.role === 'tool') return texto(`Resultado da ferramenta: ${ultima.content.slice(0, 300)}`);
  const c = ultima.content;
  if (c === 'Rode comando longo') return ferramenta('executar_comando', { comando: 'comando-longo' }, { id: 'c_longo' });
  if (c === 'Rode saida grande') return ferramenta('executar_comando', { comando: 'saida-grande' }, { id: 'c_grande' });
  return texto('Ok.');
}

test('comando longo: agente continua online, aparece como em andamento e o chat cancela sem ficar offline', async () => {
  const amb = await criarAmbiente({ handler: handlerLongo, env: { SUMMARY_EVERY: '1000', AGENT_TIMEOUT_MS: '20000' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;
    agente = iniciarAgenteAssincrono(amb.base);
    await esperar(() => agenteOnline(cliente));

    const pendente = cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Rode comando longo' });
    await esperar(async () => {
      const est = await cliente.get('/api/estado');
      return est.dados.agente.agentes[0]?.emAndamento?.ferramenta === 'executar_comando';
    }, { mensagem: 'o comando não apareceu como em andamento' });

    r = await cliente.get('/api/estado');
    assert.equal(r.dados.agente.online, true, 'agente deve continuar online durante o comando');
    assert.equal(r.dados.agente.comandosEmAndamento, 1);
    assert.equal(r.dados.agente.agentes[0].emAndamento.ferramenta, 'executar_comando');

    r = await cliente.post('/api/agente/cancelar', {});
    assert.equal(r.status, 200);
    assert.equal(r.dados.cancelados, 1);
    assert.equal(r.dados.agente.agentes[0].emAndamento, null);

    const resposta = await pendente;
    assert.equal(resposta.status, 200);
    const ultima = resposta.dados.mensagens.at(-1);
    assert.equal(ultima.papel, 'assistant');
    assert.match(ultima.conteudo, /cancelada a pedido do Danilo/);
    assert.match(ultima.conteudo, /continua online/);

    await esperar(() => agente.cancelados.length === 1, { mensagem: 'o agente não recebeu o pedido de cancelamento' });
    await esperar(async () => {
      const est = await cliente.get('/api/estado');
      return est.dados.agente.online === true && est.dados.agente.agentes[0]?.emAndamento === null;
    });

    // O agente continua trabalhando depois do cancelamento.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Ok.');

    // Cancelar sem nada em andamento não quebra.
    r = await cliente.post('/api/agente/cancelar', {});
    assert.equal(r.status, 200);
    assert.equal(r.dados.cancelados, 0);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('comando longo: estouro do tempo do servidor cancela o comando no PC e avisa o chat', async () => {
  const amb = await criarAmbiente({ handler: handlerLongo, env: { SUMMARY_EVERY: '1000', AGENT_TIMEOUT_MS: '1200' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    let r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;
    agente = iniciarAgenteAssincrono(amb.base);
    await esperar(() => agenteOnline(cliente));

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Rode comando longo' });
    assert.equal(r.status, 200);
    assert.match(r.dados.mensagens.at(-1).conteudo, /tempo limite e foi cancelado/);
    assert.match(r.dados.mensagens.at(-1).conteudo, /continua online/);
    await esperar(() => agente.cancelados.length === 1, { mensagem: 'o agente não recebeu o cancelamento por tempo' });

    r = await cliente.get('/api/estado');
    assert.equal(r.dados.agente.online, true);
    assert.equal(r.dados.agente.agentes[0].emAndamento, null);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('poll novo do mesmo agente substitui o poll antigo e o comando não se perde', async () => {
  const amb = await criarAmbiente({ handler: () => texto('ok'), env: { SUMMARY_EVERY: '1000' } });
  try {
    const hub = amb.app.hub;
    const antigo = hub.poll('agente-poll', { hostname: 'PC' });
    const novo = hub.poll('agente-poll', { hostname: 'PC' });
    assert.equal(await antigo, null, 'o poll antigo deve ser liberado com ping');

    const envio = hub.enviarComando('listar_arquivos', { caminho: '.' }, { timeoutMs: 2000 });
    const item = await novo;
    assert.equal(item.tipo, 'comando');
    assert.equal(item.ferramenta, 'listar_arquivos');
    assert.equal(hub.status().agentes[0].emAndamento.ferramenta, 'listar_arquivos');
    assert.equal(hub.receberResultado('agente-poll', { id: item.id, ok: true, saida: 'ok' }), true);
    const resultado = await envio;
    assert.equal(resultado.ok, true);
    assert.equal(resultado.saida, 'ok');
    assert.equal(hub.status().agentes[0].emAndamento, null);
  } finally {
    amb.app.hub.parar();
    await amb.fechar();
  }
});

test('saída de comando é limitada pelo AGENT_OUTPUT_MAX_CHARS antes de ir para o modelo', async () => {
  const amb = await criarAmbiente({
    handler: handlerLongo,
    env: { SUMMARY_EVERY: '1000', AGENT_TIMEOUT_MS: '10000', AGENT_OUTPUT_MAX_CHARS: '1000' },
  });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    let r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;
    agente = iniciarAgenteAssincrono(amb.base);
    await esperar(() => agenteOnline(cliente));

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Rode saida grande' });
    assert.equal(r.status, 200);
    const chamadaFerramenta = amb.fake.chamadas.find(
      (c) => c.body.messages.at(-1).role === 'tool' && c.body.messages.at(-1).content.includes('texto cortado em 1000'),
    );
    assert.ok(chamadaFerramenta, 'a saída grande deveria ter sido cortada no limite configurado');
    const conteudo = chamadaFerramenta.body.messages.at(-1).content;
    assert.ok(conteudo.startsWith('A'.repeat(1000)));
    assert.ok(conteudo.length < 1100);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});
