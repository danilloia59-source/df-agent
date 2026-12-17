import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const DESCRICAO_CARD = 'Apagar o arquivo teste.txt na pasta DFAgentWorkspace do PC.';

async function existe(caminho) {
  try {
    await access(caminho);
    return true;
  } catch {
    return false;
  }
}

// LLM falso para o fluxo simples de apagar/listar.
function handlerCard() {
  return (body) => {
    const mensagens = body.messages;
    const ultima = mensagens[mensagens.length - 1];
    const conteudo = String(ultima.content || '');
    if (ultima.role === 'user' && conteudo.startsWith('[Evento interno')) {
      if (/Status: recusada/.test(conteudo)) return texto('Tudo bem, não executei nada.');
      if (/Status: falhou/.test(conteudo)) return texto('A ação falhou e eu não vou fingir sucesso.');
      return texto('Ação confirmada e concluída.');
    }
    if (ultima.role === 'tool') return texto(`Resultado da ferramenta: ${conteudo.slice(0, 300)}`);
    if (conteudo === 'Apague o arquivo teste.txt') {
      return ferramenta('apagar_arquivo', { caminho: 'teste.txt' }, { id: 'c_apagar' });
    }
    if (conteudo === 'Liste os arquivos') {
      return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_listar' });
    }
    return texto('ok');
  };
}

// Agente simulado que mexe de verdade em uma pasta temporária do teste.
function iniciarAgenteDaPasta(base, pasta, { comandos, falharApagar = false, hostname = 'PC-CARD' } = {}) {
  return iniciarAgenteSimulado(base, TOKEN_AGENTE_TESTE, {
    hostname,
    onCommand: async (cmd) => {
      comandos.push(cmd);
      if (cmd.ferramenta === 'apagar_arquivo') {
        if (falharApagar) return { ok: false, erro: `Acesso negado ao apagar ${cmd.argumentos.caminho}.` };
        await unlink(join(pasta, cmd.argumentos.caminho));
        return { ok: true, saida: `Arquivo apagado: ${cmd.argumentos.caminho}` };
      }
      if (cmd.ferramenta === 'listar_arquivos') {
        return { ok: true, saida: 'a.txt\noutro.txt' };
      }
      return { ok: true, saida: 'ok simulado' };
    },
  });
}

async function preencher(amb, { pasta, conteudo = 'conteúdo importante' } = {}) {
  const cliente = criarCliente(amb.base);
  const login = await cliente.post('/api/login', { senha: SENHA_TESTE });
  assert.equal(login.status, 200);
  const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
  await writeFile(join(pasta, 'teste.txt'), conteudo);
  return { cliente, conv };
}

test('card de confirmação de ponta a ponta: pedir para apagar teste.txt, confirmar e ver o arquivo sumir', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'df-card-pc-'));
  const amb = await criarAmbiente({ handler: handlerCard(), env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const { cliente, conv } = await preencher(amb, { pasta });
    const comandos = [];
    agente = iniciarAgenteDaPasta(amb.base, pasta, { comandos });
    await esperar(() => agenteOnline(cliente), { mensagem: 'o agente simulado não ficou online' });

    const chamadasAntes = amb.fake.chamadas.length;
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo teste.txt' });
    assert.equal(r.status, 200);

    // O turno para no card: nada foi apagado e o modelo não foi chamado de novo.
    assert.equal(r.dados.acoes.length, 1);
    const card = r.dados.acoes[0];
    assert.equal(card.status, 'pendente');
    assert.equal(card.ferramenta, 'apagar_arquivo');
    assert.equal(card.rotulo, 'Apagar arquivo no PC');
    assert.equal(card.descricao, DESCRICAO_CARD, 'o card diz em linguagem simples o que será feito');
    assert.equal(card.categoria, 'exclusao');
    assert.deepEqual(card.argumentos, { caminho: 'teste.txt' });
    assert.equal(comandos.length, 0, 'não pode mandar apagar antes de confirmar');
    assert.equal(await existe(join(pasta, 'teste.txt')), true, 'o arquivo continua lá antes de confirmar');
    assert.equal(amb.fake.chamadas.length, chamadasAntes + 1, 'o turno espera a resposta do card');
    assert.match(r.dados.mensagens.at(-1).conteudo, /confirmação/i);
    assert.equal(r.dados.mensagens.at(-1).papel, 'assistant');

    // O site recarrega a conversa e o card continua pendente com os botões.
    r = await cliente.get(`/api/conversas/${conv}`);
    assert.equal(r.status, 200);
    const cardRecarregado = r.dados.acoes.find((a) => a.id === card.id);
    assert.equal(cardRecarregado.status, 'pendente');
    assert.equal(cardRecarregado.descricao, DESCRICAO_CARD);

    // Confirmar: executa no PC, o arquivo some e o modelo explica o que aconteceu.
    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    const decidido = r.dados.acoes.find((a) => a.id === card.id);
    assert.equal(decidido.status, 'executada');
    assert.match(decidido.resultado, /Arquivo apagado: teste\.txt/);
    assert.equal(comandos.length, 1);
    assert.equal(comandos[0].ferramenta, 'apagar_arquivo');
    assert.deepEqual(comandos[0].argumentos, { caminho: 'teste.txt' });
    assert.equal(await existe(join(pasta, 'teste.txt')), false, 'o arquivo teste.txt foi apagado de verdade');
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Ação confirmada e concluída.');
    const nota = amb.fake.chamadas.at(-1).body.messages.at(-1);
    assert.equal(nota.role, 'user');
    assert.match(nota.content, /Status: executada/);
    assert.match(nota.content, /Arquivo apagado: teste\.txt/);

    // Clicar de novo no mesmo card não executa duas vezes.
    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 409);
    assert.equal(comandos.length, 1);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
    await rm(pasta, { recursive: true, force: true });
  }
});

test('card de confirmação: recusar não apaga teste.txt e avisa que nada foi executado', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'df-card-pc-'));
  const amb = await criarAmbiente({ handler: handlerCard(), env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const { cliente, conv } = await preencher(amb, { pasta });
    const comandos = [];
    agente = iniciarAgenteDaPasta(amb.base, pasta, { comandos });
    await esperar(() => agenteOnline(cliente));

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo teste.txt' });
    const card = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(card);

    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: false });
    assert.equal(r.status, 200);
    const decidido = r.dados.acoes.find((a) => a.id === card.id);
    assert.equal(decidido.status, 'recusada');
    assert.match(decidido.resultado, /recusada/i);
    assert.equal(comandos.length, 0, 'recusar não pode mandar comando ao PC');
    assert.equal(await existe(join(pasta, 'teste.txt')), true, 'o arquivo continua lá depois de recusar');
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Tudo bem, não executei nada.');
    const nota = amb.fake.chamadas.at(-1).body.messages.at(-1).content;
    assert.match(nota, /Status: recusada/);
    assert.match(nota, /recusou a ação pendente/);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
    await rm(pasta, { recursive: true, force: true });
  }
});

test('card de confirmação: se o PC falhar ao apagar, o card mostra falhou e o chat explica', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'df-card-pc-'));
  const amb = await criarAmbiente({ handler: handlerCard(), env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const { cliente, conv } = await preencher(amb, { pasta });
    const comandos = [];
    agente = iniciarAgenteDaPasta(amb.base, pasta, { comandos, falharApagar: true });
    await esperar(() => agenteOnline(cliente));

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo teste.txt' });
    const card = r.dados.acoes.find((a) => a.status === 'pendente');
    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    const decidido = r.dados.acoes.find((a) => a.id === card.id);
    assert.equal(decidido.status, 'falhou');
    assert.match(decidido.resultado, /Acesso negado ao apagar teste\.txt/);
    assert.equal(await existe(join(pasta, 'teste.txt')), true, 'o arquivo não some quando o PC falha');
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'A ação falhou e eu não vou fingir sucesso.');
    assert.match(amb.fake.chamadas.at(-1).body.messages.at(-1).content, /Status: falhou/);
    assert.equal(comandos.length, 1);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
    await rm(pasta, { recursive: true, force: true });
  }
});

test('card de confirmação com agente offline: avisa na hora, não cria card e não deixa o clique esperando', async () => {
  const amb = await criarAmbiente({ handler: handlerCard(), env: { SUMMARY_EVERY: '1000' } });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    // Pedido de ação destrutiva com o PC offline: sem card, aviso direto.
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo teste.txt' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes.length, 0, 'com agente offline não deve existir card esperando');
    assert.equal(r.dados.mensagens.at(-1).papel, 'assistant');
    assert.match(r.dados.mensagens.at(-1).conteudo, /offline/);
    assert.match(amb.fake.chamadas.at(-1).body.messages.at(-1).content, /não foi criada nem executada/);
    assert.match(amb.fake.chamadas.at(-1).body.messages.at(-1).content, /Não diga que a ação está aguardando confirmação/);

    // Card já pendente e o PC caiu antes do clique: Confirmar devolve 409 com aviso e o card continua pendente.
    const pendente = await amb.app.store.criarAcao({
      conversaId: conv,
      ferramenta: 'apagar_arquivo',
      argumentos: { caminho: 'teste.txt' },
      descricao: 'Apagar o arquivo teste.txt na pasta de trabalho do PC.',
      risco: 'alto',
      categoria: 'exclusao',
    });
    const antes = (await cliente.get(`/api/conversas/${conv}`)).dados.mensagens.length;
    r = await cliente.post(`/api/acoes/${pendente.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 409);
    assert.equal(r.dados.codigo, 'AGENTE_OFFLINE');
    assert.match(r.dados.erro, /agente do PC está offline/);
    assert.match(r.dados.erro, /continua pendente/);
    const depois = await cliente.get(`/api/conversas/${conv}`);
    assert.equal(depois.dados.acoes.find((a) => a.id === pendente.id).status, 'pendente');
    assert.equal(depois.dados.mensagens.length, antes, 'não inventou resposta de execução');
  } finally {
    await amb.fechar();
  }
});

test('modo demonstração (mock) avisa que o PC está offline em vez de pedir confirmação', async () => {
  const amb = await criarAmbiente({ env: { LLM_PROVIDER: 'mock', LLM_API_KEY: '', LLM_MODEL: '', SUMMARY_EVERY: '1000' } });
  try {
    const cliente = criarCliente(amb.base);
    const login = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(login.status, 200);
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo teste.txt' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes.length, 0);
    assert.match(r.dados.mensagens.at(-1).conteudo, /offline/i);
    assert.match(r.dados.mensagens.at(-1).conteudo, /nada foi executado/i);
    assert.doesNotMatch(r.dados.mensagens.at(-1).conteudo, /aguardando a sua confirmação/i);
  } finally {
    await amb.fechar();
  }
});

test('modo tarefa completa: a tarefa pausa no card, confirma a exclusão de teste.txt e continua até o fim', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'df-card-pc-'));
  const handlerTarefa = (body) => {
    const mensagens = body.messages;
    const ultima = mensagens[mensagens.length - 1];
    const conteudo = String(ultima.content || '');
    if (ultima.role === 'user' && conteudo.startsWith('[Evento interno')) {
      if (/Status: executada/.test(conteudo)) {
        return ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_listar' });
      }
      return texto('Tudo bem, parei a tarefa sem apagar nada.');
    }
    if (ultima.role === 'tool') {
      return texto('Tarefa concluída: teste.txt foi apagado e o restante da pasta foi listado.');
    }
    if (ultima.role === 'user' && conteudo === 'Missão: apague teste.txt e liste o resto') {
      return ferramenta('apagar_arquivo', { caminho: 'teste.txt' }, { id: 'c_apagar' });
    }
    return texto('ok');
  };
  const amb = await criarAmbiente({ handler: handlerTarefa, env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const { cliente, conv } = await preencher(amb, { pasta });
    const comandos = [];
    agente = iniciarAgenteDaPasta(amb.base, pasta, { comandos });
    await esperar(() => agenteOnline(cliente));

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
      conteudo: 'Missão: apague teste.txt e liste o resto',
    });
    assert.equal(r.status, 200);
    const card = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(card, 'a tarefa completa para no card de confirmação');
    assert.equal(card.descricao, DESCRICAO_CARD);
    assert.equal(comandos.length, 0, 'pausou antes de apagar');
    assert.equal(await existe(join(pasta, 'teste.txt')), true);

    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    assert.equal(r.dados.acoes.find((a) => a.id === card.id).status, 'executada');
    assert.equal(await existe(join(pasta, 'teste.txt')), false, 'a tarefa apagou teste.txt ao confirmar');
    assert.deepEqual(
      comandos.map((c) => c.ferramenta),
      ['apagar_arquivo', 'listar_arquivos'],
      'depois de confirmar, a tarefa seguiu para o próximo passo',
    );
    assert.equal(
      r.dados.mensagens.at(-1).conteudo,
      'Tarefa concluída: teste.txt foi apagado e o restante da pasta foi listado.',
    );
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
    await rm(pasta, { recursive: true, force: true });
  }
});
