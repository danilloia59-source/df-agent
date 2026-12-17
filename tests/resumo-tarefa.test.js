import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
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
import { montarResumoDaTarefa } from '../src/resumoTarefa.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

test('resumo da tarefa (unidade): pergunta simples não tem resumo; um passo é curto; vários passos viram quadro', () => {
  assert.equal(montarResumoDaTarefa({ passos: [] }), '');
  assert.equal(montarResumoDaTarefa({ passos: [{ ferramenta: 'listar_arquivos', args: { caminho: '.' }, ok: true }] }),
    '**Resumo:** Listar os arquivos de . no PC — concluído.');
  assert.equal(
    montarResumoDaTarefa({ passos: [{ ferramenta: 'executar_comando', args: { comando: 'npm test' }, ok: true }] }),
    '**Resumo:** Teste `npm test`: concluiu sem erro.',
  );

  const resumo = montarResumoDaTarefa({
    passos: [
      { ferramenta: 'escrever_arquivo', args: { caminho: 'notas.txt' }, ok: true },
      { ferramenta: 'executar_comando', args: { comando: 'npm test' }, ok: true },
      { ferramenta: 'executar_comando', args: { comando: 'Get-ChildItem' }, ok: true },
      { ferramenta: 'ler_arquivo', args: { caminho: 'notas.txt' }, ok: true },
    ],
  });
  assert.match(resumo, /^\*\*Resumo da tarefa\*\*/);
  assert.match(resumo, /- \*\*Feito:\*\* Criar ou alterar o arquivo notas\.txt no PC/);
  assert.match(resumo, /- \*\*Testes e verificações:\*\* Testes: `npm test` concluiu sem erro\. Comandos no PC: 1 concluído\. Leituras e listagens no PC: 1\./);
  assert.match(resumo, /- \*\*Arquivos criados ou alterados:\*\* notas\.txt \(criado ou alterado\)/);
  assert.ok(!/Falhou, foi recusado/.test(resumo));
  assert.ok(!/Próximos passos/.test(resumo));

  const comProblemas = montarResumoDaTarefa({
    passos: [
      { ferramenta: 'executar_comando', args: { comando: 'npm test' }, ok: false, erro: '2 testes falharam' },
      { ferramenta: 'apagar_arquivo', args: { caminho: 'velho.txt' }, ok: false, recusado: true },
      { ferramenta: 'escrever_arquivo', args: { caminho: 'novo.txt' }, ok: false, erro: 'sem permissão' },
      { ferramenta: 'ler_arquivo', args: { caminho: 'x.txt' }, ok: false, erro: 'O agente do PC está offline.' },
    ],
    limiteAtingido: false,
  });
  assert.match(comProblemas, /- \*\*Testes e verificações:\*\* Testes: `npm test` falhou\./);
  assert.match(comProblemas, /Executar no PC: npm test — 2 testes falharam/);
  assert.match(comProblemas, /Apagar o arquivo velho\.txt no PC — recusado pelo Danilo; nada foi executado/);
  assert.match(comProblemas, /Criar ou alterar o arquivo novo\.txt no PC — sem permissão/);
  assert.match(comProblemas, /Inicie o DF Agent no Windows e peça para tentar de novo\./);
  assert.match(comProblemas, /Se quiser, peça outra forma de fazer\./);

  const pendente = montarResumoDaTarefa({
    passos: [{ ferramenta: 'apagar_arquivo', args: { caminho: 'teste.txt' }, ok: false, pendente: true }],
  });
  assert.match(pendente, /aguardando sua confirmação no card/);

  const auto = montarResumoDaTarefa({
    passos: [
      {
        ferramenta: 'melhorar_codigo',
        args: { resumo: 'Ajustar o rodapé', alteracoes: [{ caminho: 'public/index.html' }] },
        ok: true,
        resumo: 'Ajustar o rodapé',
      },
    ],
  });
  assert.match(auto, /\*\*Feito:\*\* Melhorar o próprio DF Agent: Ajustar o rodapé/);
  assert.match(auto, /public\/index\.html \(código do DF Agent, publicado no GitHub\)/);

  const limite = montarResumoDaTarefa({
    passos: [{ ferramenta: 'listar_arquivos', args: { caminho: '.' }, ok: true }],
    limiteAtingido: true,
    maxPassos: 1,
  });
  assert.match(limite, /A tarefa parou no limite de 1 passos sem terminar/);
  assert.match(limite, /Peça para continuar de onde parou\./);
});

test('tarefa completa no site: o resumo aparece no fim mesmo quando o modelo não escreve resumo', async () => {
  const handler = (body) => {
    const msgs = body.messages;
    const ultima = msgs[msgs.length - 1];
    if (ultima.role === 'user') {
      return ferramenta('escrever_arquivo', { caminho: 'notas.txt', conteudo: 'oi' }, { id: 'c1' });
    }
    const tools = msgs.filter((m) => m.role === 'tool').length;
    if (ultima.role === 'tool' && tools === 1) {
      return ferramenta('executar_comando', { comando: 'npm test' }, { id: 'c2' });
    }
    if (ultima.role === 'tool' && tools === 2) {
      return ferramenta('ler_arquivo', { caminho: 'notas.txt' }, { id: 'c3' });
    }
    return texto('Pronto, deixei tudo certo por aí.');
  };
  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      hostname: 'PC-RESUMO',
      onCommand: async (cmd) => {
        if (cmd.ferramenta === 'executar_comando') return { ok: true, saida: 'todos os testes passaram' };
        if (cmd.ferramenta === 'ler_arquivo') return { ok: true, saida: 'oi' };
        return { ok: true, saida: 'ok' };
      },
    });
    await esperar(() => agenteOnline(cliente));

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Crie notas.txt com oi e rode os testes' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.equal(final.papel, 'assistant');
    assert.equal(final.conteudo, 'Pronto, deixei tudo certo por aí.', 'a resposta do modelo continua intacta');
    assert.match(final.resumo, /^\*\*Resumo da tarefa\*\*/);
    assert.match(final.resumo, /Criar ou alterar o arquivo notas\.txt no PC/);
    assert.match(final.resumo, /Testes: `npm test` concluiu sem erro\./);
    assert.match(final.resumo, /notas\.txt \(criado ou alterado\)/);
    assert.doesNotMatch(final.resumo, /Falhou, foi recusado/);

    // O resumo fica guardado no banco e volta ao recarregar a conversa.
    r = await cliente.get(`/api/conversas/${conv}`);
    assert.match(r.dados.mensagens.at(-1).resumo, /\*\*Resumo da tarefa\*\*/);

    // Pergunta simples, sem ferramenta: nenhum resumo no chat.
    amb.fake.definirHandler(() => texto('4.'));
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Quanto é 2 + 2?' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, '4.');
    assert.equal(r.dados.mensagens.at(-1).resumo, '');
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('tarefa no PC com falha e offline: o resumo mostra o que falhou e o próximo passo', async () => {
  const handler = () => {
    return texto('Não consegui ler o arquivo porque o PC está offline.');
  };
  const amb = await criarAmbiente({
    handler: (body) => {
      const ultima = body.messages.at(-1);
      if (ultima.role === 'tool') return texto('Não consegui ler o arquivo porque o PC está offline.');
      return ferramenta('ler_arquivo', { caminho: 'relatorio.txt' }, { id: 'c_ler' });
    },
    env: { SUMMARY_EVERY: '1000' },
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Leia relatorio.txt no PC' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.equal(final.conteudo, 'Não consegui ler o arquivo porque o PC está offline.');
    assert.match(final.resumo, /Falhou, foi recusado ou ficou pendente:/);
    assert.match(final.resumo, /Ler o arquivo relatorio\.txt no PC/);
    assert.match(final.resumo, /offline/);
    assert.match(final.resumo, /\*\*Próximos passos:\*\* Inicie o DF Agent no Windows e peça para tentar de novo\./);
  } finally {
    await amb.fechar();
  }
});

test('card de confirmação: pendente, recusado e confirmado entram no resumo do fim da tarefa', async () => {
  const handler = (body) => {
    const msgs = body.messages;
    const ultima = msgs[msgs.length - 1];
    const conteudo = String(ultima.content || '');
    if (ultima.role === 'user' && conteudo.startsWith('[Evento interno')) {
      if (/Status: recusada/.test(conteudo)) return texto('Tudo bem, não apaguei nada.');
      return texto('Pronto, apaguei teste.txt.');
    }
    if (ultima.role === 'tool') return texto(`Resultado: ${conteudo.slice(0, 100)}`);
    if (conteudo === 'Apague o arquivo teste.txt') {
      return ferramenta('apagar_arquivo', { caminho: 'teste.txt' }, { id: 'c_apagar' });
    }
    return texto('ok');
  };
  const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      hostname: 'PC-RESUMO',
      onCommand: async (cmd) => {
        if (cmd.ferramenta === 'apagar_arquivo') return { ok: true, saida: 'Arquivo apagado: teste.txt' };
        return { ok: true, saida: 'ok' };
      },
    });
    await esperar(() => agenteOnline(cliente));

    // 1) Pedido cria o card e o resumo curto avisa que está aguardando confirmação.
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo teste.txt' });
    let card = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(card);
    assert.match(r.dados.mensagens.at(-1).resumo, /Apagar o arquivo teste\.txt/);
    assert.match(r.dados.mensagens.at(-1).resumo, /aguardando sua confirmação no card/);

    // 2) Recusar: o resumo diz que foi recusado e que nada foi executado.
    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: false });
    assert.equal(r.status, 200);
    let final = r.dados.mensagens.at(-1);
    assert.equal(final.conteudo, 'Tudo bem, não apaguei nada.');
    assert.match(final.resumo, /Apagar o arquivo teste\.txt no PC — recusado pelo Danilo; nada foi executado/);

    // 3) Pedir de novo e confirmar: o resumo mostra o que foi feito e o arquivo apagado.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apague o arquivo teste.txt' });
    card = r.dados.acoes.find((a) => a.status === 'pendente');
    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    final = r.dados.mensagens.at(-1);
    assert.equal(final.conteudo, 'Pronto, apaguei teste.txt.');
    assert.match(final.resumo, /Apagar o arquivo teste\.txt no PC — concluído\./);
    assert.doesNotMatch(final.resumo, /Falhou, foi recusado/);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('tarefa que para no limite de passos mostra resumo com pendência e próximo passo', async () => {
  const amb = await criarAmbiente({
    handler: () => ferramenta('listar_arquivos', { caminho: '.' }, { id: 'c_listar' }),
    env: { SUMMARY_EVERY: '1000', CHAT_MAX_STEPS: '2' },
  });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, { hostname: 'PC-RESUMO' });
    await esperar(() => agenteOnline(cliente));
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Faça tudo' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /limite de 2 passos/);
    assert.match(final.resumo, /\*\*Feito:\*\* Listar os arquivos de \. no PC/);
    assert.match(final.resumo, /parou no limite de 2 passos sem terminar/);
    assert.match(final.resumo, /\*\*Próximos passos:\*\* Peça para continuar de onde parou\./);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});
