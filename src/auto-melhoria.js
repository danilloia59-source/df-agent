// Auto-melhoria com segurança: o DF Agent altera o próprio código somente
// depois de:
//  1. pedir confirmação no card (feito em chat.js/tools.js);
//  2. tirar uma cópia de segurança do estado atual em DATA_DIR/backups;
//  3. aplicar as alterações numa cópia de trabalho (o código em uso não muda);
//  4. rodar os testes do projeto nessa cópia;
//  5. publicar no GitHub (commit + push na branch) só se todos os testes passarem.
// Se algum teste falhar, a cópia é descartada, nada é publicado e o Danilo
// recebe um aviso claro com o resultado dos testes.

import { spawn } from 'node:child_process';
import { cp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { publicarNoGitHub } from './github.js';
import { executarBackupCodeberg } from './codeberg.js';

const PASTAS_IGNORADAS = new Set(['node_modules', '.git', 'data', 'dist', 'backups', 'coverage', '.cache']);
const BACKUPS_MAX = 10;

function nomeSeguroPasta(nome) {
  return String(nome || 'melhoria').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'melhoria';
}

function filtroCopia(origem) {
  const base = path.basename(origem);
  if (PASTAS_IGNORADAS.has(base)) return false;
  if (/\.(exe|zip|log)$/i.test(base)) return false;
  if (base === '.env' || base.startsWith('.env.') && base !== '.env.example') return false;
  return true;
}

async function copiarArvore(origem, destino) {
  await mkdir(path.dirname(destino), { recursive: true });
  await cp(origem, destino, { recursive: true, filter: filtroCopia, force: true });
}

async function criarBackup({ sourceDir, dataDir, resumo, alteracoes, config }) {
  const agora = new Date();
  const selo = agora.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const id = `${selo}-${Math.random().toString(36).slice(2, 8)}`;
  const base = path.join(dataDir, 'backups', 'auto-melhoria');
  const backupDir = path.join(base, id);
  await copiarArvore(sourceDir, path.join(backupDir, 'arquivos'));
  const manifesto = {
    criadoEm: agora.toISOString(),
    resumo,
    repo: config.repo,
    branch: config.branch,
    arquivosPedidos: alteracoes.map((a) => ({ caminho: a.caminho, modo: a.conteudo !== undefined ? 'substituir_arquivo' : 'trocar_trecho' })),
    pastaDosArquivos: 'arquivos/',
  };
  await writeFile(path.join(backupDir, 'manifesto.json'), JSON.stringify(manifesto, null, 2), 'utf8');
  await writeFile(
    path.join(backupDir, 'COMO-RESTAURAR.txt'),
    [
      'Cópia de segurança feita pelo DF Agent antes de uma auto-melhoria.',
      '',
      'Para voltar o código ao estado desta cópia:',
      `1. Copie o conteúdo da pasta "arquivos" por cima dos arquivos do repositório ${config.repo} (branch ${config.branch}).`,
      '2. Rode os testes do projeto (npm test) e publique com commit e push.',
      '3. Se a melhoria já tiver sido publicada no GitHub, também dá para usar git revert no commit indicado no chat.',
      '',
      `Resumo do que seria mudado: ${resumo}`,
      '',
    ].join('\n'),
    'utf8',
  );
  await limparBackupsAntigos(base);
  return backupDir;
}

async function limparBackupsAntigos(base) {
  try {
    const nomes = (await readdir(base, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    for (const antigo of nomes.slice(0, Math.max(0, nomes.length - BACKUPS_MAX))) {
      await rm(path.join(base, antigo), { recursive: true, force: true });
    }
  } catch {
    /* limpeza é opcional */
  }
}

function ambienteDosTestes() {
  const env = { ...process.env };
  for (const chave of [
    'APP_PASSWORD',
    'AGENT_TOKEN',
    'GITHUB_TOKEN',
    'LLM_API_KEY',
    'TAVILY_API_KEY',
    'TURSO_AUTH_TOKEN',
    'TURSO_DATABASE_URL',
    'GITHUB_API_URL',
    'SELF_TEST_CMD',
    'SELF_GITHUB_REPO',
  ]) {
    delete env[chave];
  }
  env.DF_AUTO_MELHORIA_TESTE = '1';
  return env;
}

function rodarTestes(comando, cwd, timeoutMs) {
  return new Promise((resolve) => {
    let saida = '';
    let encerrado = false;
    let filho;
    const finalizar = (resultado) => {
      if (encerrado) return;
      encerrado = true;
      clearTimeout(timer);
      resolve({ ...resultado, saida });
    };
    try {
      filho = spawn(comando, { cwd, shell: true, env: ambienteDosTestes(), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (erro) {
      resolve({ ok: false, codigo: -1, erro: erro?.message || 'não consegui iniciar os testes', saida: '' });
      return;
    }
    const juntar = (parte) => {
      saida += parte.toString('utf8');
      if (saida.length > 80_000) saida = saida.slice(-60_000);
    };
    filho.stdout.on('data', juntar);
    filho.stderr.on('data', juntar);
    const timer = setTimeout(() => {
      try {
        filho.kill('SIGKILL');
      } catch {
        /* ignora */
      }
      finalizar({ ok: false, codigo: -1, erro: `os testes passaram do tempo limite de ${Math.round(timeoutMs / 1000)} s` });
    }, timeoutMs);
    filho.on('error', (erro) => finalizar({ ok: false, codigo: -1, erro: erro?.message || 'falha ao rodar os testes' }));
    filho.on('close', (codigo) => finalizar({ ok: codigo === 0, codigo }));
  });
}

function resumirTestes(resultado) {
  const texto = String(resultado.saida || '');
  const total = Number((texto.match(/(?:ℹ|#)\s*tests\s+(\d+)/) || [])[1] || 0);
  const passaram = Number((texto.match(/(?:ℹ|#)\s*pass\s+(\d+)/) || [])[1] || 0);
  const falharam = Number((texto.match(/(?:ℹ|#)\s*fail\s+(\d+)/) || [])[1] || 0);
  if (resultado.erro) return { texto: `Não consegui terminar os testes: ${resultado.erro}`, total, passaram, falharam, falhas: [] };
  if (total > 0) {
    if (resultado.ok) return { texto: `${passaram} de ${total} testes passaram.`, total, passaram, falharam, falhas: [] };
    const nomes = [...texto.matchAll(/^✖\s+(.+?)(?:\s+\([\d.]+m?s\))?\s*$/gm)].map((m) => m[1]).filter((n) => !/^failing tests:?$/.test(n));
    return {
      texto: `Os testes falharam (${falharam || Math.max(total - passaram, 1)} de ${total} não passaram).`,
      total,
      passaram,
      falharam: falharam || Math.max(total - passaram, 1),
      falhas: [...new Set(nomes)].slice(0, 5),
    };
  }
  return {
    texto: resultado.ok ? 'Os testes do projeto passaram.' : 'Os testes do projeto falharam.',
    total,
    passaram,
    falharam,
    falhas: [],
  };
}

async function aplicarAlteracoes(workDir, alteracoes) {
  for (const alteracao of alteracoes) {
    const alvo = path.join(workDir, alteracao.caminho);
    if (alteracao.conteudo !== undefined) {
      await mkdir(path.dirname(alvo), { recursive: true });
      await writeFile(alvo, alteracao.conteudo, 'utf8');
      continue;
    }
    let atual;
    try {
      atual = await readFile(alvo, 'utf8');
    } catch {
      throw new Error(`O arquivo ${alteracao.caminho} não existe no projeto para trocar o trecho. Use "conteudo" para criar.`);
    }
    const pos = atual.indexOf(alteracao.antigo);
    if (pos === -1) throw new Error(`O trecho antigo não foi encontrado em ${alteracao.caminho}. Leia o arquivo de novo antes de pedir a troca.`);
    if (atual.indexOf(alteracao.antigo, pos + alteracao.antigo.length) !== -1) {
      throw new Error(`O trecho antigo aparece mais de uma vez em ${alteracao.caminho}. Use um trecho maior e único.`);
    }
    const novo = atual.slice(0, pos) + alteracao.novo + atual.slice(pos + alteracao.antigo.length);
    await writeFile(alvo, novo, 'utf8');
  }
}

/**
 * Executa o fluxo completo de uma auto-melhoria já confirmada pelo Danilo.
 * Devolve { ok, mensagem, backupDir, publicado, commit, testes }.
 * ok=true somente quando os testes passaram E a publicação no GitHub deu certo.
 */
export async function executarAutoMelhoria({ args, config, logger = null }) {
  const auto = config.autoMelhoria;
  const resumo = String(args?.resumo || '').trim() || 'Melhoria no código do DF Agent';
  const alteracoes = Array.isArray(args?.alteracoes) ? args.alteracoes : [];
  const sourceDir = auto.repoDir;
  const workDir = path.join(config.dataDir, 'auto-melhoria', `trabalho-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  let backupDir = '';
  let testes = null;

  try {
    if (!alteracoes.length) throw new Error('Nenhuma alteração foi informada.');

    // 1) Backup do estado atual, antes de qualquer coisa.
    backupDir = await criarBackup({ sourceDir, dataDir: config.dataDir, resumo, alteracoes, config: auto });

    // 2) Cópia de trabalho + alterações.
    await copiarArvore(sourceDir, workDir);
    try {
      await symlink(path.join(sourceDir, 'node_modules'), path.join(workDir, 'node_modules'), 'dir');
    } catch {
      /* sem node_modules no servidor os testes dirão o que falta */
    }
    try {
      await aplicarAlteracoes(workDir, alteracoes);
    } catch (erro) {
      return {
        ok: false,
        backupDir,
        testes: null,
        publicado: null,
        mensagem: `Nada foi publicado. A alteração não pôde ser aplicada e o código atual continua igual.\nO que foi tentado: ${resumo}\nMotivo: ${erro.message}\nBackup do estado anterior: ${backupDir}`,
      };
    }

    // 3) Testes do projeto na cópia de trabalho.
    const bruto = await rodarTestes(auto.testCmd, workDir, auto.timeoutMs);
    testes = resumirTestes(bruto);
    const listaArquivos = alteracoes.map((a) => a.caminho).join(', ');

    if (!bruto.ok) {
      const saidaFinal = String(bruto.saida || '').trim().slice(-1500);
      const linhas = [
        'Nada foi publicado: os testes falharam. A alteração foi desfeita e o código atual continua igual.',
        `O que foi tentado: ${resumo}`,
        `Arquivos: ${listaArquivos}`,
        `Testes: ${testes.texto}`,
      ];
      if (testes.falhas.length) linhas.push(`Testes que falharam: ${testes.falhas.join('; ')}`);
      linhas.push(`Backup do estado anterior: ${backupDir}`);
      if (saidaFinal) linhas.push(`Saída dos testes (final):\n\`\`\`\n${saidaFinal}\n\`\`\``);
      return { ok: false, backupDir, testes, publicado: null, mensagem: linhas.join('\n') };
    }

    // 4) Publicação no GitHub, só com os testes passando.
    if (!config.githubToken) {
      return {
        ok: false,
        backupDir,
        testes,
        publicado: null,
        mensagem: [
          'Os testes passaram, mas nada foi publicado: falta o GITHUB_TOKEN no servidor.',
          `O que foi tentado: ${resumo}`,
          `Arquivos: ${listaArquivos}`,
          `Testes: ${testes.texto}`,
          `Para habilitar a publicação, coloque a variável GITHUB_TOKEN no Render (Environment) com permissão de escrita no repositório ${auto.repo}. Não é preciso colar o valor no chat.`,
          `Backup do estado anterior: ${backupDir}`,
        ].join('\n'),
      };
    }

    const arquivos = [];
    for (const alteracao of alteracoes) {
      const conteudo = await readFile(path.join(workDir, alteracao.caminho), 'utf8');
      arquivos.push({ caminho: alteracao.caminho, conteudo });
    }
    const mensagemCommit = [
      String(args?.mensagemCommit || '').trim() || `Auto-melhoria: ${resumo}`,
      '',
      `Alterado pelo próprio DF Agent a pedido do Danilo, com confirmação no card e testes passando (${testes.texto}).`,
      '',
      '🤖 Generated with Codebuff',
      'Co-Authored-By: Codebuff <noreply@codebuff.com>',
    ].join('\n');
    let publicacao;
    try {
      publicacao = await publicarNoGitHub({
        repo: auto.repo,
        branch: auto.branch,
        mensagem: mensagemCommit,
        arquivos,
        token: config.githubToken,
        apiBase: auto.githubApiUrl,
      });
    } catch (erro) {
      logger?.warn?.(`[auto-melhoria] falha ao publicar: ${erro?.message || erro}`);
      return {
        ok: false,
        backupDir,
        testes,
        publicado: null,
        mensagem: [
          'Os testes passaram, mas não consegui publicar no GitHub. O código em uso continua igual.',
          `O que foi tentado: ${resumo}`,
          `Arquivos: ${listaArquivos}`,
          `Testes: ${testes.texto}`,
          `Motivo: ${erro?.message || 'falha desconhecida ao falar com o GitHub'}`,
          `Backup do estado anterior: ${backupDir}`,
        ].join('\n'),
      };
    }

    // Cópia extra no Codeberg, já com o código novo que acabou de ser publicado.
    let backupCodeberg;
    try {
      backupCodeberg = await executarBackupCodeberg({
        config,
        logger,
        origem: workDir,
        mensagemCommit: `Auto-melhoria: ${resumo}`,
      });
    } catch (erro) {
      backupCodeberg = { ok: false, mensagem: `falha ao atualizar a cópia no Codeberg: ${erro?.message || 'erro desconhecido'}` };
    }
    const linhaCodeberg = backupCodeberg?.ok
      ? `Cópia no Codeberg: ${backupCodeberg.mensagem}`
      : `Aviso sobre o backup no Codeberg: ${backupCodeberg?.mensagem || 'não foi atualizado agora.'} (a publicação no GitHub está feita).`;

    return {
      ok: true,
      backupDir,
      testes,
      publicado: publicacao,
      mensagem: [
        'Melhoria publicada no GitHub.',
        `O que mudou: ${resumo}`,
        `Arquivos alterados: ${listaArquivos}`,
        `Testes: ${testes.texto}`,
        `Commit ${String(publicacao.sha).slice(0, 7)} na branch ${publicacao.branch} de ${publicacao.repo}: ${publicacao.url}`,
        `Backup do estado anterior: ${backupDir}`,
        linhaCodeberg,
      ].join('\n'),
    };
  } catch (erro) {
    logger?.warn?.(`[auto-melhoria] erro: ${erro?.stack || erro}`);
    return {
      ok: false,
      backupDir,
      testes,
      publicado: null,
      mensagem: [
        'Nada foi publicado. A auto-melhoria parou antes de terminar e o código atual continua igual.',
        `O que foi tentado: ${resumo}`,
        `Motivo: ${erro?.message || 'erro desconhecido'}`,
        backupDir ? `Backup do estado anterior: ${backupDir}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export { nomeSeguroPasta };
