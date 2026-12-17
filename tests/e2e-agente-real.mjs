// Teste ponta a ponta do agente real (binário Go) contra o servidor.
// Uso: DF_AGENT_BIN=agent/bin/df-agent-linux node tests/e2e-agente-real.mjs
// No Windows, use DFAgent.exe com o mesmo config.json apontando para o servidor.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile, symlink, rm, access } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SENHA_TESTE,
  TOKEN_AGENTE_TESTE,
  agenteOnline,
  criarAmbiente,
  criarCliente,
  esperar,
  ferramenta,
  texto,
} from './helpers.js';

const binario = process.env.DF_AGENT_BIN || 'agent/bin/df-agent-linux';

const handler = (body) => {
  const msgs = body.messages;
  const ultima = msgs[msgs.length - 1];
  if (ultima.role === 'user' && ultima.content.startsWith('[Evento interno')) return texto('Evento processado.');
  if (ultima.role === 'tool') return texto(`Resultado: ${ultima.content.slice(0, 600)}`);
  switch (ultima.content) {
    case 'Criar arquivo':
      return ferramenta('escrever_arquivo', { caminho: 'sub/ola.txt', conteudo: 'Olá, Danilo!\n' }, { id: 'c1' });
    case 'Ler arquivo':
      return ferramenta('ler_arquivo', { caminho: 'sub/ola.txt' }, { id: 'c2' });
    case 'Listar':
      return ferramenta('listar_arquivos', {}, { id: 'c3' });
    case 'Listar sub':
      return ferramenta('listar_arquivos', { caminho: 'sub' }, { id: 'c3b' });
    case 'Comando':
      return ferramenta('executar_comando', { comando: 'echo ola-do-agente' }, { id: 'c4' });
    case 'Escapar':
      return ferramenta('ler_arquivo', { caminho: '../fora.txt' }, { id: 'c5' });
    case 'Link':
      return ferramenta('ler_arquivo', { caminho: 'link_fora.txt' }, { id: 'c6' });
    case 'Apagar':
      return ferramenta('apagar_arquivo', { caminho: 'sub/ola.txt' }, { id: 'c7' });
    default:
      return texto('Pedido desconhecido.');
  }
};

const amb = await criarAmbiente({ handler, env: { SUMMARY_EVERY: '1000' } });
let processo = null;
try {
  const cliente = criarCliente(amb.base);
  let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
  assert.equal(r.status, 200);

  const workspace = join(amb.dir, 'workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(amb.dir, 'fora.txt'), 'SEGREDO-QUE-NAO-PODE-VAZAR');
  await symlink(join(amb.dir, 'fora.txt'), join(workspace, 'link_fora.txt'));

  const arquivoConfig = join(amb.dir, 'config.json');
  await writeFile(
    arquivoConfig,
    JSON.stringify({
      servidorUrl: amb.base,
      token: TOKEN_AGENTE_TESTE,
      agentId: 'agente-real-linux',
      pastaTrabalho: workspace,
      nome: 'PC-LINUX-REAL',
      arquivoLog: join(amb.dir, 'agent.log'),
      tempoLimiteComandoSegundos: 20,
    }),
  );

  processo = spawn(binario, ['-config', arquivoConfig], { stdio: ['ignore', 'pipe', 'pipe'] });
  let logProcesso = '';
  processo.stdout.on('data', (d) => (logProcesso += d));
  processo.stderr.on('data', (d) => (logProcesso += d));

  await esperar(() => agenteOnline(cliente), { tentativas: 200, intervalo: 50, mensagem: 'agente real não conectou' });
  r = await cliente.get('/api/estado');
  assert.equal(r.dados.agente.agentes[0].hostname, 'PC-LINUX-REAL');
  assert.equal(Boolean(r.dados.agente.agentes[0].workspace), true);

  r = await cliente.post('/api/conversas', {});
  const conv = r.dados.conversa.id;

  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Criar arquivo' });
  assert.equal(r.status, 200);
  assert.equal(r.dados.acoes.length, 0);
  assert.equal(await readFile(join(workspace, 'sub', 'ola.txt'), 'utf8'), 'Olá, Danilo!\n');
  assert.match(r.dados.mensagens.at(-1).conteudo, /Arquivo salvo: sub\/ola\.txt/);

  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Ler arquivo' });
  assert.equal(r.status, 200);
  assert.match(r.dados.mensagens.at(-1).conteudo, /Olá, Danilo!/);

  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Listar' });
  assert.equal(r.status, 200);
  assert.match(r.dados.mensagens.at(-1).conteudo, /\[pasta\] sub\//);
  assert.match(r.dados.mensagens.at(-1).conteudo, /\[link\] link_fora\.txt/);

  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Listar sub' });
  assert.equal(r.status, 200);
  assert.match(r.dados.mensagens.at(-1).conteudo, /\[arquivo\] ola\.txt/);

  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Comando' });
  assert.equal(r.status, 200);
  assert.match(r.dados.mensagens.at(-1).conteudo, /ola-do-agente/);
  assert.match(r.dados.mensagens.at(-1).conteudo, /código de saída|ola-do-agente/);

  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Escapar' });
  assert.equal(r.status, 200);
  assert.equal(r.dados.acoes.length, 0);
  assert.match(r.dados.mensagens.at(-1).conteudo, /fora da pasta de trabalho permitida/);
  assert.ok(!JSON.stringify(r.dados).includes('SEGREDO-QUE-NAO-PODE-VAZAR'));

  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Link' });
  assert.equal(r.status, 200);
  assert.match(r.dados.mensagens.at(-1).conteudo, /link simbólico/i);
  assert.ok(!JSON.stringify(r.dados).includes('SEGREDO-QUE-NAO-PODE-VAZAR'));

  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apagar' });
  assert.equal(r.status, 200);
  assert.equal(r.dados.acoes.length, 1);
  assert.equal(r.dados.acoes[0].status, 'pendente');
  await access(join(workspace, 'sub', 'ola.txt')); // ainda existe antes de confirmar
  const acao = r.dados.acoes[0];
  r = await cliente.post(`/api/acoes/${acao.id}/decidir`, { aprovar: true });
  assert.equal(r.status, 200);
  assert.equal(r.dados.acoes.find((a) => a.id === acao.id).status, 'executada');
  assert.match(r.dados.acoes.find((a) => a.id === acao.id).resultado, /Arquivo apagado: sub\/ola\.txt/);
  await assert.rejects(access(join(workspace, 'sub', 'ola.txt')));

  // Apagar de novo: o agente devolve erro e a ação fica como falhou.
  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Apagar' });
  const acao2 = r.dados.acoes.find((a) => a.status === 'pendente');
  assert.ok(acao2);
  r = await cliente.post(`/api/acoes/${acao2.id}/decidir`, { aprovar: true });
  assert.equal(r.status, 200);
  const falha = r.dados.acoes.find((a) => a.id === acao2.id);
  assert.equal(falha.status, 'falhou');
  assert.match(falha.resultado, /não existe na pasta de trabalho/);

  // Anexo do chat (missão 4): com o agente online, o binário salva em anexos/.
  const pngFalso = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('anexo-real-no-pc')]);
  const respAnexo = await fetch(`${amb.base}/api/anexos?nome=foto%20do%20chat.png`, {
    method: 'POST',
    headers: { Cookie: cliente.cookie, 'Content-Type': 'image/png' },
    body: pngFalso,
  });
  assert.equal(respAnexo.status, 201);
  const dadosAnexo = await respAnexo.json();
  assert.match(dadosAnexo.anexo.pcCaminho, /^anexos\/[0-9a-f]{8}-foto_do_chat\.png$/);
  assert.equal(dadosAnexo.anexo.pcErro, '');
  const salvoNoPc = await readFile(join(workspace, dadosAnexo.anexo.pcCaminho));
  assert.deepEqual(salvoNoPc, pngFalso, 'o agente real deve gravar os bytes do anexo sem alterar');

  // Processo continua vivo e conectado.
  assert.equal(processo.exitCode, null);
  r = await cliente.get('/api/estado');
  assert.equal(r.dados.agente.online, true);

  console.log('E2E do agente real: OK');
  console.log('--- log do agente ---');
  console.log((await readFile(join(amb.dir, 'agent.log'), 'utf8')).trim());
} catch (erro) {
  console.error('E2E do agente real FALHOU:', erro);
  if (processo) console.error('exitCode=', processo.exitCode);
  process.exitCode = 1;
} finally {
  if (processo && processo.exitCode === null) {
    processo.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try {
          processo.kill('SIGKILL');
        } catch {}
        resolve();
      }, 3000);
      processo.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
  await amb.fechar();
  await rm(amb.dir, { recursive: true, force: true });
}
