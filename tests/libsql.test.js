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
  iniciarAgenteSimulado,
  texto,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

test('mesmo fluxo funciona no backend libSQL (usado pelo Turso na nuvem)', async () => {
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    if (ultima.role === 'user' && ultima.content.startsWith('[Evento interno')) return texto('Continuado após a ação.');
    if (ultima.role === 'tool') return texto('Feito pelo modelo.');
    if (ultima.content === 'Lembre disso') {
      return ferramenta('salvar_memoria', { tipo: 'fato', conteudo: 'Fato salvo no libSQL.' }, { id: 'c_mem' });
    }
    if (ultima.content === 'Apague o arquivo nota.txt') {
      return ferramenta('apagar_arquivo', { caminho: 'nota.txt' }, { id: 'c_apagar' });
    }
    return texto('Ok.');
  };

  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000' }, usarLibsql: true });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    r = await cliente.get('/api/estado');
    assert.equal(r.dados.banco, 'libsql-local');

    r = await cliente.post('/api/conversas', {});
    assert.equal(r.status, 201);
    const conv = r.dados.conversa.id;

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Lembre disso' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Feito pelo modelo.');
    r = await cliente.get('/api/memorias');
    assert.equal(r.dados.memorias.length, 1);
    assert.equal(r.dados.memorias[0].conteudo, 'Fato salvo no libSQL.');

    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      agentId: 'agente-libsql',
      onCommand: async (cmd) => ({ ok: true, saida: cmd.ferramenta === 'apagar_arquivo' ? 'nota.txt apagada' : 'ok' }),
    });
    await esperar(() => agenteOnline(cliente), { mensagem: 'agente simulado não ficou online' });

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo nota.txt' });
    assert.equal(r.status, 200);
    const acao = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(acao, 'ação pendente deveria existir');
    assert.equal(agente.comandos.length, 0);

    // Recusar atualiza a linha (rowsAffected) corretamente.
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: false });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes[0].status, 'recusada');
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 409);

    // Pedir de novo, confirmar e executar.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo nota.txt' });
    const pendente = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(pendente);
    r = await cliente.post(`/api/acoes/${pendente.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    const executada = r.dados.acoes.find((a) => a.id === pendente.id);
    assert.equal(executada.status, 'executada');
    assert.match(executada.resultado, /nota\.txt apagada/);
    assert.equal(agente.comandos.length, 1);

    // Atualização de resumo e exclusão também funcionam no libSQL.
    const resumo = await amb.app.store.salvarResumoConversa(conv, '- Resumo libSQL.');
    await amb.app.store.definirResumidaAte(conv, 4);
    r = await cliente.get('/api/memorias');
    assert.ok(r.dados.memorias.some((m) => m.tipo === 'resumo' && m.id === resumo.id));
    assert.equal((await amb.app.store.obterConversa(conv)).resumida_ate, 4);

    r = await cliente.del(`/api/conversas/${conv}`);
    assert.equal(r.status, 200);
    r = await cliente.get('/api/memorias');
    assert.deepEqual(r.dados.memorias.map((m) => m.tipo), ['fato'], 'resumo sai junto com a conversa; fato permanece');
    r = await cliente.get(`/api/conversas/${conv}`);
    assert.equal(r.status, 404);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});
