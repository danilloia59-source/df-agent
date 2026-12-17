// Teste ponta a ponta do agente real (binário Go) para comandos longos:
// tempo limite + morte do processo, saída limitada, cancelamento e agente
// online enquanto o comando roda.
// Uso: DF_AGENT_BIN=agent/bin/df-agent-linux node tests/e2e-agente-longo.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SENHA_TESTE,
  TOKEN_AGENTE_TESTE,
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
  if (ultima.role === 'tool') return texto(`Resultado: ${ultima.content.slice(0, 500)}`);
  switch (ultima.content) {
    case 'Longo':
      return ferramenta('executar_comando', { comando: 'echo $$ > pid_longo.txt; sleep 30' }, { id: 'c_longo' });
    case 'Saida grande':
      return ferramenta('executar_comando', { comando: 'seq 1 5000' }, { id: 'c_grande' });
    case 'Curto':
      return ferramenta('executar_comando', { comando: 'echo oi-depois-do-cancelamento' }, { id: 'c_curto' });
    default:
      return texto('Pedido desconhecido.');
  }
};

const amb = await criarAmbiente({
  handler,
  env: { SUMMARY_EVERY: '1000', AGENT_TIMEOUT_MS: '30000', AGENT_OUTPUT_MAX_CHARS: '1500' },
});
let processo = null;
try {
  const cliente = criarCliente(amb.base);
  let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
  assert.equal(r.status, 200);
  const workspace = join(amb.dir, 'workspace');
  await mkdir(workspace, { recursive: true });
  const arquivoConfig = join(amb.dir, 'config.json');
  const logProcesso = () => {
    let saida = '';
    processo.stdout.on('data', (d) => (saida += d));
    processo.stderr.on('data', (d) => (saida += d));
    return () => saida;
  };
  async function agenteOnlineId(agentId) {
    const est = await cliente.get('/api/estado');
    return est.dados.agente.agentes.some((a) => a.id === agentId && a.online);
  }
  async function agenteOnlineIdInfo(agentId) {
    const est = await cliente.get('/api/estado');
    return est.dados.agente.agentes.find((a) => a.id === agentId) || null;
  }
  async function iniciarAgente(agentId, envExtra) {
    await writeFile(
      arquivoConfig,
      JSON.stringify({
        servidorUrl: amb.base,
        token: TOKEN_AGENTE_TESTE,
        agentId,
        pastaTrabalho: workspace,
        nome: 'PC-LONGO',
        arquivoLog: join(amb.dir, 'agent.log'),
      }),
    );
    processo = spawn(binario, ['-config', arquivoConfig], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...envExtra },
    });
    const lerLog = logProcesso();
    await esperar(() => agenteOnlineId(agentId), { tentativas: 200, intervalo: 50, mensagem: 'agente real não conectou' });
    return lerLog;
  }
  async function pararAgente() {
    if (!processo || processo.exitCode !== null) return;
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
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  r = await cliente.post('/api/conversas', {});
  const conv = r.dados.conversa.id;

  // Fase 1: agente com tempo limite curto (5 s) e saída limitada (2.000 bytes).
  let lerLog = await iniciarAgente('agente-real-longo-1', { DFAGENT_COMMAND_TIMEOUT_SECONDS: '5', DFAGENT_MAX_OUTPUT_BYTES: '2000' });

  // 1) Comando que passa do tempo limite: processo morto e chat avisado.
  const inicio = Date.now();
  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Longo' });
  const duracao = Date.now() - inicio;
  assert.equal(r.status, 200);
  assert.match(r.dados.mensagens.at(-1).conteudo, /tempo limite de 5s esgotado/);
  assert.match(r.dados.mensagens.at(-1).conteudo, /processo foi encerrado/);
  assert.ok(duracao < 15_000, `o comando demorou demais para ser morto: ${duracao} ms`);
  assert.equal(processo.exitCode, null, 'o agente não pode morrer no tempo limite');
  await new Promise((res) => setTimeout(res, 300));
  const pid = Number((await readFile(join(workspace, 'pid_longo.txt'), 'utf8')).trim());
  assert.ok(pid > 0, 'pid do processo deveria ter sido gravado');
  let vivo = true;
  try {
    process.kill(pid, 0);
  } catch {
    vivo = false;
  }
  assert.equal(vivo, false, `o processo ${pid} deveria ter sido morto no tempo limite`);

  // 2) Agente continua online e executa outro comando depois do tempo limite.
  r = await cliente.get('/api/estado');
  assert.equal(r.dados.agente.online, true);
  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Curto' });
  assert.equal(r.status, 200);
  assert.match(r.dados.mensagens.at(-1).conteudo, /oi-depois-do-cancelamento/);

  // 3) Saída grande cortada (agente em 2.000 bytes, servidor em 1.500 caracteres).
  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Saida grande' });
  assert.equal(r.status, 200);
  const chamadaGrande = amb.fake.chamadas.find(
    (c) => c.body.messages.at(-1).role === 'tool' && /texto cortado em 1500/.test(c.body.messages.at(-1).content),
  );
  assert.ok(chamadaGrande, 'a saída grande deveria ter sido cortada pelo servidor em 1.500 caracteres');
  const conteudoGrande = chamadaGrande.body.messages.at(-1).content;
  assert.ok(conteudoGrande.length < 1600, `saída deveria ser curta: ${conteudoGrande.length}`);
  await pararAgente();

  // Fase 2: agente com tempo limite longo (20 s) para testar o cancelamento.
  lerLog = await iniciarAgente('agente-real-longo-2', { DFAGENT_COMMAND_TIMEOUT_SECONDS: '20', DFAGENT_MAX_OUTPUT_BYTES: '2000' });
  const pendente = cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Longo' });
  await esperar(async () => {
    const ag = await agenteOnlineIdInfo('agente-real-longo-2');
    return ag?.emAndamento?.ferramenta === 'executar_comando';
  }, { tentativas: 100, intervalo: 50, mensagem: 'comando longo não apareceu como em andamento' });

  // Enquanto o comando roda, o agente continua online (o poll não para).
  await new Promise((res) => setTimeout(res, 4000));
  let ag = await agenteOnlineIdInfo('agente-real-longo-2');
  assert.equal(ag?.online, true, 'agente deve ficar online durante o comando');
  assert.equal(processo.exitCode, null);
  assert.equal(ag?.emAndamento?.ferramenta, 'executar_comando');

  // Cancela pelo botão/rota do chat.
  r = await cliente.post('/api/agente/cancelar', {});
  assert.equal(r.status, 200);
  assert.equal(r.dados.cancelados, 1);
  const respostaCancelada = await pendente;
  assert.equal(respostaCancelada.status, 200);
  assert.match(respostaCancelada.dados.mensagens.at(-1).conteudo, /cancelada a pedido do Danilo/);
  await esperar(async () => /Cancelamento solicitado/.test(await readFile(join(amb.dir, 'agent.log'), 'utf8')), {
    mensagem: 'o agente não registrou o cancelamento',
  });
  await new Promise((res) => setTimeout(res, 500));
  const pid2 = Number((await readFile(join(workspace, 'pid_longo.txt'), 'utf8')).trim());
  let vivo2 = true;
  try {
    process.kill(pid2, 0);
  } catch {
    vivo2 = false;
  }
  assert.equal(vivo2, false, `o processo ${pid2} deveria ter sido morto no cancelamento`);

  ag = await agenteOnlineIdInfo('agente-real-longo-2');
  assert.equal(ag?.online, true);
  assert.equal(ag?.emAndamento, null);
  r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Curto' });
  assert.equal(r.status, 200);
  assert.match(r.dados.mensagens.at(-1).conteudo, /oi-depois-do-cancelamento/);

  console.log('E2E do agente real (comandos longos): OK');
  console.log('--- log do agente ---');
  console.log((await readFile(join(amb.dir, 'agent.log'), 'utf8')).trim());
} catch (erro) {
  console.error('E2E do agente real (comandos longos) FALHOU:', erro);
  if (processo) console.error('exitCode=', processo.exitCode);
  try {
    console.error('--- agent.log ---\n' + (await readFile(join(amb.dir, 'agent.log'), 'utf8')));
  } catch {}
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
