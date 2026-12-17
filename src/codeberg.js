// Backup extra do código no Codeberg (Gitea/Forgejo) pela API HTTP, sem git:
//  - cria o repositório se ainda não existir;
//  - envia só os arquivos novos ou alterados e apaga os que sumiram do projeto;
//  - usa o hash git (sha1 "blob ...") para não reenviar o que já está igual;
//  - nunca escreve o token em log, mensagem ou erro.

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const PASTAS_IGNORADAS = new Set(['node_modules', '.git', 'data', 'dist', 'backups', 'coverage', '.cache', 'auto-melhoria']);
const LIMITE_ARQUIVO_BYTES = 3 * 1024 * 1024;
const LIMITE_ARQUIVOS = 400;

class CodebergError extends Error {
  constructor(mensagem, status = 0) {
    super(mensagem);
    this.name = 'CodebergError';
    this.status = status;
  }
}

export function sanitizarToken(texto, token) {
  let t = String(texto ?? '');
  if (token) t = t.split(token).join('[token]');
  return t;
}

function shaGit(buffer) {
  return createHash('sha1').update(`blob ${buffer.length}\0`).update(buffer).digest('hex');
}

function enc(valor) {
  return encodeURIComponent(String(valor));
}

function caminhoApi(caminho) {
  return String(caminho)
    .split('/')
    .map(encodeURIComponent)
    .join('/');
}

async function listarArquivosLocais(origem) {
  const arquivos = [];
  const avisos = [];
  async function andar(dir, rel) {
    let entradas;
    try {
      entradas = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entradas.sort((a, b) => a.name.localeCompare(b.name));
    for (const entrada of entradas) {
      const base = entrada.name;
      if (PASTAS_IGNORADAS.has(base)) continue;
      if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) continue;
      if (/\.(exe|zip|log)$/i.test(base)) continue;
      const abs = path.join(dir, base);
      const caminho = rel ? `${rel}/${base}` : base;
      if (entrada.isDirectory()) {
        await andar(abs, caminho);
        continue;
      }
      if (!entrada.isFile()) continue;
      let buffer;
      try {
        buffer = await readFile(abs);
      } catch {
        continue;
      }
      if (buffer.length > LIMITE_ARQUIVO_BYTES) {
        avisos.push(`${caminho} (${Math.round(buffer.length / (1024 * 1024))} MB, grande demais para o backup)`);
        continue;
      }
      if (arquivos.length >= LIMITE_ARQUIVOS) {
        avisos.push(`limite de ${LIMITE_ARQUIVOS} arquivos por backup atingido`);
        break;
      }
      arquivos.push({ caminho, buffer, sha: shaGit(buffer) });
    }
  }
  await andar(origem, '');
  arquivos.sort((a, b) => a.caminho.localeCompare(b.caminho));
  return { arquivos, avisos };
}

function criarCliente({ baseUrl, token }) {
  const api = `${baseUrl}/api/v1`;
  async function req(metodo, caminho, corpo) {
    const headers = { 'User-Agent': 'DF-Agent', Accept: 'application/json' };
    if (token) headers.Authorization = `token ${token}`;
    if (corpo !== undefined) headers['Content-Type'] = 'application/json';
    let resp;
    try {
      resp = await fetch(`${api}${caminho}`, {
        method: metodo,
        headers,
        body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new CodebergError('Não consegui falar com o Codeberg agora. Verifique a internet do servidor.');
    }
    let texto = '';
    try {
      texto = await resp.text();
    } catch {
      texto = '';
    }
    let dados = null;
    try {
      dados = texto ? JSON.parse(texto) : null;
    } catch {
      dados = null;
    }
    if (!resp.ok) {
      const detalhe = sanitizarToken(dados?.message || dados?.error || texto || '', token).replace(/\s+/g, ' ').trim().slice(0, 180);
      if (resp.status === 401 || resp.status === 403) {
        throw new CodebergError(
          `O Codeberg recusou o CODEBERG_TOKEN (HTTP ${resp.status}). Confira se o token tem permissão de escrita.`,
          resp.status,
        );
      }
      if (resp.status === 404) throw new CodebergError('Repositório ou recurso não encontrado no Codeberg.', 404);
      throw new CodebergError(`O Codeberg respondeu HTTP ${resp.status}${detalhe ? `: ${detalhe}` : ''}.`, resp.status);
    }
    return dados;
  }
  return { req };
}

async function garantirRepositorio(api, cb) {
  const { owner, repo } = cb;
  try {
    return await api.req('GET', `/repos/${enc(owner)}/${enc(repo)}`);
  } catch (erro) {
    if (erro.status !== 404) throw erro;
  }
  const usuario = await api.req('GET', '/user');
  const login = String(usuario?.login || '');
  const corpo = {
    name: repo,
    private: true,
    default_branch: cb.branch,
    auto_init: false,
    description: 'Backup do codigo do DF Agent',
  };
  try {
    if (login && login.toLowerCase() !== owner.toLowerCase()) {
      return await api.req('POST', `/orgs/${enc(owner)}/repos`, corpo);
    }
    return await api.req('POST', '/user/repos', corpo);
  } catch (erro) {
    if (erro.status === 409 || erro.status === 422) {
      return await api.req('GET', `/repos/${enc(owner)}/${enc(repo)}`);
    }
    throw erro;
  }
}

async function lerEstadoRemoto(api, cb) {
  const base = `/repos/${enc(cb.owner)}/${enc(cb.repo)}`;
  let info;
  try {
    info = await api.req('GET', `${base}/branches/${enc(cb.branch)}`);
  } catch (erro) {
    if (erro.status === 404 || erro.status === 409) return { arquivos: new Map(), vazio: true };
    throw erro;
  }
  const sha = info?.commit?.id || info?.commit?.sha || '';
  const arquivos = new Map();
  if (!sha) return { arquivos, vazio: true };
  for (let pagina = 1; pagina <= 50; pagina++) {
    const dados = await api.req('GET', `${base}/git/trees/${enc(sha)}?recursive=1&per_page=100&page=${pagina}`);
    const tree = Array.isArray(dados?.tree) ? dados.tree : [];
    for (const item of tree) {
      if (item?.type === 'blob' && item.path) arquivos.set(item.path, String(item.sha || ''));
    }
    if (tree.length < 100 || !dados?.truncated) break;
  }
  return { arquivos, vazio: false };
}

async function executarInterno({ config, logger = null, origem, mensagemCommit }) {
  const cb = config.codeberg;
  const link = `${cb.baseUrl}/${cb.owner}/${cb.repo}`;
  if (!cb.token) {
    return {
      ok: false,
      faltaToken: true,
      link,
      enviados: 0,
      apagados: 0,
      mensagem:
        'Falta o CODEBERG_TOKEN no servidor, então o backup não foi feito. Coloque a variável CODEBERG_TOKEN no Render (Environment) com permissão de escrita no Codeberg. Não é preciso colar o valor no chat.',
    };
  }
  try {
    const api = criarCliente(cb);
    const repo = await garantirRepositorio(api, cb);
    const pasta = origem || config.autoMelhoria.repoDir;
    const { arquivos, avisos } = await listarArquivosLocais(pasta);
    const remoto = await lerEstadoRemoto(api, cb);
    const locais = new Set(arquivos.map((a) => a.caminho));
    const baseApi = `/repos/${enc(cb.owner)}/${enc(cb.repo)}/contents`;
    const mensagemBase = String(mensagemCommit || '').trim() || 'Backup do codigo do DF Agent';
    const enviados = [];
    const apagados = [];
    let primeiro = remoto.vazio;

    for (const arq of arquivos) {
      if (remoto.arquivos.get(arq.caminho) === arq.sha) continue;
      const corpo = { content: arq.buffer.toString('base64'), message: `${mensagemBase}: ${arq.caminho}` };
      const url = `${baseApi}/${caminhoApi(arq.caminho)}`;
      if (remoto.arquivos.has(arq.caminho)) {
        await api.req('PUT', url, { ...corpo, sha: remoto.arquivos.get(arq.caminho), branch: cb.branch });
      } else if (primeiro) {
        // Repositório vazio: o primeiro arquivo cria a branch. Se o Codeberg
        // reclamar da branch explícita, tenta sem ela (vale a branch padrão).
        try {
          await api.req('POST', url, { ...corpo, branch: cb.branch });
        } catch (erro) {
          if ([404, 409, 422].includes(erro.status)) await api.req('POST', url, corpo);
          else throw erro;
        }
        primeiro = false;
      } else {
        await api.req('POST', url, { ...corpo, branch: cb.branch });
      }
      enviados.push(arq.caminho);
    }

    for (const [caminho, sha] of remoto.arquivos) {
      if (locais.has(caminho)) continue;
      await api.req('DELETE', `${baseApi}/${caminhoApi(caminho)}`, {
        sha,
        message: `${mensagemBase}: apagar ${caminho}`,
        branch: cb.branch,
      });
      apagados.push(caminho);
    }

    const total = arquivos.length;
    let mensagem;
    if (!enviados.length && !apagados.length) {
      mensagem = `O backup no Codeberg já está atualizado (nenhum arquivo mudou, ${total} arquivos iguais). Link: ${link}`;
    } else {
      const partes = [];
      if (enviados.length) partes.push(`${enviados.length} arquivo(s) enviado(s)`);
      if (apagados.length) partes.push(`${apagados.length} apagado(s)`);
      mensagem = `Backup no Codeberg atualizado: ${partes.join(', ')}. Link: ${link}`;
    }
    if (avisos.length) mensagem += ` Observações: ${avisos.slice(0, 3).join('; ')}${avisos.length > 3 ? `; e mais ${avisos.length - 3}` : ''}.`;
    if (logger?.log && (enviados.length || apagados.length)) logger.log(`[codeberg] backup: ${enviados.length} enviado(s), ${apagados.length} apagado(s) em ${link}`);
    return {
      ok: true,
      faltaToken: false,
      link,
      repo: repo?.full_name || `${cb.owner}/${cb.repo}`,
      enviados: enviados.length,
      apagados: apagados.length,
      total,
      arquivosEnviados: enviados,
      arquivosApagados: apagados,
      mensagem,
    };
  } catch (erro) {
    const limpa = sanitizarToken(erro?.message || 'erro desconhecido', cb.token);
    logger?.warn?.(`[codeberg] backup falhou: ${limpa}`);
    return {
      ok: false,
      faltaToken: false,
      link,
      enviados: 0,
      apagados: 0,
      mensagem: `Não consegui atualizar o backup no Codeberg agora: ${limpa} O GitHub continua intacto e o DF Agent segue funcionando.`,
    };
  }
}

// Fila simples para não rodar dois backups ao mesmo tempo no mesmo processo.
let fila = Promise.resolve();

export function executarBackupCodeberg({ config, logger = null, origem, mensagemCommit } = {}) {
  const tarefa = () => executarInterno({ config, logger, origem, mensagemCommit });
  const resultado = fila.then(tarefa, tarefa);
  fila = resultado.then(
    () => {},
    () => {},
  );
  return resultado;
}

// Ao subir o servidor, atualiza o Codeberg em segundo plano se houver token.
// Não atrasa a subida nem derruba o servidor se o Codeberg estiver fora.
export function iniciarBackupAutomaticoInicial({ config, logger = console } = {}) {
  const cb = config?.codeberg;
  if (!cb?.token || !cb.autoStart) return null;
  const atraso = Number.isFinite(cb.autoDelayMs) ? Math.max(0, cb.autoDelayMs) : 1500;
  const timer = setTimeout(() => {
    executarBackupCodeberg({ config, logger })
      .then((r) => {
        if (r.ok) logger.log?.(`[codeberg] backup automático ao subir: ${r.mensagem}`);
        else logger.warn?.(`[codeberg] backup automático ao subir não feito: ${r.mensagem}`);
      })
      .catch((erro) => logger.warn?.(`[codeberg] falha no backup automático: ${sanitizarToken(erro?.message || erro, cb.token)}`));
  }, atraso);
  timer.unref?.();
  return timer;
}
