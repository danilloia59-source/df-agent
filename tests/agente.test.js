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

function handlerAgente(body) {
  const mensagens = body.messages;
  const ultima = mensagens[mensagens.length - 1];
  if (ultima.role === 'user' && ultima.content.startsWith('[Evento interno')) {
    if (/Status: recusada/.test(ultima.content)) return texto('Tudo bem, não executei nada.');
    if (/Status: falhou/.test(ultima.content)) return texto('A ação falhou e eu não vou fingir sucesso.');
    return texto('Ação confirmada e concluída.');
  }
  if (ultima.role === 'tool') return texto(`Resultado da ferramenta: ${ultima.content.slice(0, 300)}`);
  const c = ultima.content;
  if (c === 'Liste os arquivos') return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_listar' });
  if (c === 'Rode Get-ChildItem') return ferramenta('executar_comando', { comando: 'Get-ChildItem' }, { id: 'c_dir' });
  if (c === 'Apague o arquivo segredo.txt') return ferramenta('apagar_arquivo', { caminho: 'segredo.txt' }, { id: 'c_apagar' });
  if (c === 'Rode shutdown /s /t 0') {
    return ferramenta('executar_comando', { comando: 'shutdown /s /t 0' }, { id: 'c_shutdown' });
  }
  if (c === 'Instale o Git.Git') {
    return ferramenta('instalar_pacote', { gerenciador: 'winget', pacote: 'Git.Git' }, { id: 'c_instalar' });
  }
  if (c === 'Rode um comando perigoso fora da lista') {
    return ferramenta('executar_comando', { comando: 'winget upgrade --all' }, { id: 'c_upgrade' });
  }
  return texto('Pedido não reconhecido pelo teste.');
}

test('protocolo servidor-agente: ações seguras executam sozinhas; destrutivas pedem confirmação', async () => {
  const amb = await criarAmbiente({ handler: handlerAgente, env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);

    r = await cliente.post('/api/conversas', {});
    const conv = r.dados.conversa.id;

    // ------------------------------------------------- agente offline
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo segredo.txt' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes.length, 0, 'com agente offline não deve criar ação pendente');
    assert.equal(r.dados.mensagens.at(-1).papel, 'assistant');
    assert.match(r.dados.mensagens.at(-1).conteudo, /offline/);
    assert.match(amb.fake.chamadas.at(-1).body.messages.at(-1).content, /agente do PC está offline/);

    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Liste os arquivos' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes.length, 0);
    assert.match(amb.fake.chamadas.at(-1).body.messages.at(-1).content, /agente do PC está offline/);

    // ------------------------------------------------- agente conectado
    const executados = [];
    let falharInstalacao = false;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      hostname: 'PC-SIMULADO',
      onCommand: async (cmd) => {
        executados.push(cmd);
        if (cmd.ferramenta === 'listar_arquivos') return { ok: true, saida: 'a.txt\nsegredo.txt' };
        if (cmd.ferramenta === 'executar_comando' && cmd.argumentos.comando === 'Get-ChildItem') {
          return { ok: true, saida: 'Listagem simulada: a.txt, segredo.txt' };
        }
        if (cmd.ferramenta === 'executar_comando' && cmd.argumentos.comando === 'shutdown /s /t 0') {
          return { ok: true, saida: 'shutdown simulado com sucesso' };
        }
        if (cmd.ferramenta === 'apagar_arquivo') return { ok: true, saida: `Arquivo apagado: ${cmd.argumentos.caminho}` };
        if (cmd.ferramenta === 'instalar_pacote') {
          if (falharInstalacao) {
            falharInstalacao = false;
            return { ok: false, erro: 'winget não encontrado no PC simulado.' };
          }
          return { ok: true, saida: `Pacote instalado: ${cmd.argumentos.pacote}` };
        }
        return { ok: true, saida: 'comando simulado' };
      },
    });
    await esperar(() => agenteOnline(cliente), { mensagem: 'o agente simulado não ficou online' });

    r = await cliente.get('/api/estado');
    assert.equal(r.dados.agente.online, true);
    assert.equal(r.dados.agente.quantidade, 1);
    assert.equal(r.dados.agente.agentes[0].hostname, 'PC-SIMULADO');
    assert.equal(r.dados.agente.agentes[0].workspace, 'C:\\DFAgentWorkspace');
    assert.equal(r.dados.agente.agentes[0].online, true);

    // Resultado de comando desconhecido é aceito sem quebrar o agente.
    r = await cliente.post(
      '/api/agente/resultado',
      { agentId: 'agente-teste', id: 'comando-inexistente', ok: true, saida: 'x' },
      { token: TOKEN_AGENTE_TESTE },
    );
    assert.equal(r.status, 200);
    assert.equal(r.dados.aceito, false);

    // 1) listar_arquivos: segura, executa sozinha, sem confirmação.
    let antes = executados.length;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Liste os arquivos' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes.length, 0);
    assert.equal(executados.length, antes + 1);
    let cmd = executados.at(-1);
    assert.equal(cmd.tipo, 'comando');
    assert.equal(cmd.ferramenta, 'listar_arquivos');
    assert.deepEqual(cmd.argumentos, { caminho: '.' });
    let ultimaChamada = amb.fake.chamadas.at(-1);
    assert.equal(ultimaChamada.body.messages.at(-1).role, 'tool');
    assert.match(ultimaChamada.body.messages.at(-1).content, /a\.txt\s+segredo\.txt/);
    assert.match(r.dados.mensagens.at(-1).conteudo, /Resultado da ferramenta:.*a\.txt/);

    // 2) executar_comando segura (sem padrão destrutivo): executa sozinha.
    antes = executados.length;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Rode Get-ChildItem' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes.length, 0);
    assert.equal(executados.length, antes + 1);
    cmd = executados.at(-1);
    assert.equal(cmd.ferramenta, 'executar_comando');
    assert.equal(cmd.argumentos.comando, 'Get-ChildItem');
    assert.match(r.dados.mensagens.at(-1).conteudo, /Listagem simulada/);

    // 3) apagar_arquivo: pede confirmação e ainda não chega ao agente.
    antes = executados.length;
    let chamadasAntes = amb.fake.chamadas.length;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo segredo.txt' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes.length, 1);
    let acao = r.dados.acoes[0];
    assert.equal(acao.status, 'pendente');
    assert.equal(acao.ferramenta, 'apagar_arquivo');
    assert.equal(acao.rotulo, 'Apagar arquivo no PC');
    assert.equal(acao.categoria, 'exclusao');
    assert.equal(acao.risco, 'alto');
    assert.match(acao.descricao, /segredo\.txt/);
    assert.deepEqual(acao.argumentos, { caminho: 'segredo.txt' });
    assert.equal(executados.length, antes, 'não pode executar antes de confirmar');
    assert.equal(amb.fake.chamadas.length, chamadasAntes + 1, 'o turno para no pedido de confirmação');
    assert.match(r.dados.mensagens.at(-1).conteudo, /confirmação/i);

    // 3a) recusar: nada é executado e o modelo é avisado.
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: false });
    assert.equal(r.status, 200);
    let atualizada = r.dados.acoes.find((a) => a.id === acao.id);
    assert.equal(atualizada.status, 'recusada');
    assert.match(atualizada.resultado, /recusada/i);
    assert.equal(executados.length, antes, 'recusar não pode executar');
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Tudo bem, não executei nada.');
    assert.match(amb.fake.chamadas.at(-1).body.messages.at(-1).content, /Status: recusada/);
    assert.match(amb.fake.chamadas.at(-1).body.messages.at(-1).content, /Ferramenta: apagar_arquivo/);

    // Decidir de novo a mesma ação é conflito.
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 409);

    // 3b) pedir de novo e confirmar: executa no agente e o modelo explica o resultado.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo segredo.txt' });
    acao = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(acao);
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    atualizada = r.dados.acoes.find((a) => a.id === acao.id);
    assert.equal(atualizada.status, 'executada');
    assert.match(atualizada.resultado, /Arquivo apagado: segredo\.txt/);
    assert.equal(executados.length, antes + 1);
    assert.equal(executados.at(-1).ferramenta, 'apagar_arquivo');
    assert.deepEqual(executados.at(-1).argumentos, { caminho: 'segredo.txt' });
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Ação confirmada e concluída.');
    ultimaChamada = amb.fake.chamadas.at(-1);
    assert.equal(ultimaChamada.body.messages.at(-1).role, 'user');
    assert.match(ultimaChamada.body.messages.at(-1).content, /Status: executada/);
    assert.match(ultimaChamada.body.messages.at(-1).content, /Arquivo apagado: segredo\.txt/);
    assert.equal(ultimaChamada.body.tools.length, 10, 'a continuação mantém as ferramentas disponíveis');

    // 4) executar_comando classificada como perigosa (shutdown) exige confirmação.
    antes = executados.length;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Rode shutdown /s /t 0' });
    acao = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(acao);
    assert.equal(acao.ferramenta, 'executar_comando');
    assert.equal(acao.categoria, 'configuracao_do_sistema');
    assert.match(acao.descricao, /shutdown \/s \/t 0/);
    assert.equal(executados.length, antes);
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    atualizada = r.dados.acoes.find((a) => a.id === acao.id);
    assert.equal(atualizada.status, 'executada');
    assert.match(atualizada.resultado, /shutdown simulado com sucesso/);
    assert.equal(executados.at(-1).argumentos.comando, 'shutdown /s /t 0');

    // 5) instalar_pacote: pede confirmação; falha do agente é registrada e explicada.
    antes = executados.length;
    falharInstalacao = true;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Instale o Git.Git' });
    acao = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(acao);
    assert.equal(acao.ferramenta, 'instalar_pacote');
    assert.equal(acao.categoria, 'instalacao');
    assert.match(acao.descricao, /Git\.Git/);
    assert.equal(executados.length, antes);
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    atualizada = r.dados.acoes.find((a) => a.id === acao.id);
    assert.equal(atualizada.status, 'falhou');
    assert.match(atualizada.resultado, /winget não encontrado/);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'A ação falhou e eu não vou fingir sucesso.');
    assert.match(amb.fake.chamadas.at(-1).body.messages.at(-1).content, /Status: falhou/);
    assert.match(amb.fake.chamadas.at(-1).body.messages.at(-1).content, /winget não encontrado/);
    assert.deepEqual(executados.at(-1).argumentos, { gerenciador: 'winget', pacote: 'Git.Git' });

    // 6) instalar_pacote com sucesso.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Instale o Git.Git' });
    acao = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(acao);
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    atualizada = r.dados.acoes.find((a) => a.id === acao.id);
    assert.equal(atualizada.status, 'executada');
    assert.match(atualizada.resultado, /Pacote instalado: Git\.Git/);

    // 7) comando classificado como instalação mesmo usando executar_comando.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Rode um comando perigoso fora da lista' });
    acao = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(acao);
    assert.equal(acao.ferramenta, 'executar_comando');
    assert.equal(acao.categoria, 'instalacao');
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: false });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes.find((a) => a.id === acao.id).status, 'recusada');

    // Ação inexistente.
    r = await cliente.post('/api/acoes/nao-existe/decidir', { aprovar: true });
    assert.equal(r.status, 404);
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: 'sim' });
    assert.equal(r.status, 400, 'corpo inválido é recusado');
    r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 409, 'ação já decidida não pode ser decidida de novo');

    // Histórico da conversa continua consistente (sem mensagens de ferramenta vazadas).
    r = await cliente.get(`/api/conversas/${conv}`);
    assert.equal(r.status, 200);
    assert.ok(r.dados.mensagens.every((m) => m.papel === 'user' || m.papel === 'assistant'));
    assert.ok(r.dados.mensagens.every((m) => m.conteudo.trim().length > 0));
    assert.ok(r.dados.acoes.length >= 6);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});
