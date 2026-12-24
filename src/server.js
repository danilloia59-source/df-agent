import http from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME, APP_VERSION } from './config.js';
import { abrirBanco } from './db.js';
import { criarLLM, LLMError } from './llm.js';
import { executarBackupCodeberg, iniciarBackupAutomaticoInicial } from './codeberg.js';
import { criarHubAgentes } from './agent-hub.js';
import { criarMotorChat, ErroConflito, ErroNaoEncontrado, ErroValidacao } from './chat.js';
import { rotuloFerramenta } from './tools.js';
import {
  DESCRICAO_TIPOS_ACEITOS,
  classificarAnexo,
  extensaoSegura,
  extrairTextoPdf,
  extrairTextoSimples,
  nomeOriginalLimpo,
  nomeParaPc,
} from './anexos.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const COOKIE_SESSAO = 'df_sessao';
const LIMITE_CORPO_PADRAO = 1_000_000;
const LIMITE_CORPO_AGENTE = 200_000;
const TENTATIVAS_LOGIN_MAX = 8;
const JANELA_LOGIN_MS = 15 * 60_000;
const BLOQUEIO_LOGIN_MS = 15 * 60_000;

const ESTATICOS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/estilos.css': ['estilos.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/markdown.js': ['markdown.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml; charset=utf-8'],
};

const CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

class HttpError extends Error {
  constructor(status, mensagem) {
    super(mensagem);
    this.name = 'HttpError';
    this.status = status;
  }
}

function hashToken(valor) {
  return createHash('sha256').update(String(valor), 'utf8').digest('hex');
}

function iguaisSeguro(a, b) {
  const ha = createHash('sha256').update(String(a), 'utf8').digest();
  const hb = createHash('sha256').update(String(b), 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

function parseCookies(cabecalho = '') {
  const cookies = {};
  for (const parte of String(cabecalho).split(';')) {
    const i = parte.indexOf('=');
    if (i < 0) continue;
    const nome = parte.slice(0, i).trim();
    if (!nome) continue;
    try {
      cookies[nome] = decodeURIComponent(parte.slice(i + 1).trim());
    } catch {
      cookies[nome] = parte.slice(i + 1).trim();
    }
  }
  return cookies;
}

function mapearMensagem(m) {
  return { id: m.id, papel: m.papel, conteudo: m.conteudo, resumo: m.resumo || '', criadaEm: m.criada_em };
}

function mapearMemoria(m) {
  return {
    id: m.id,
    tipo: m.tipo,
    conteudo: m.conteudo,
    origemConversaId: m.origem_conversa_id || null,
    criadaEm: m.criada_em,
    atualizadaEm: m.atualizada_em,
  };
}

function mapearAcao(a) {
  let argumentos = {};
  try {
    argumentos = JSON.parse(a.argumentos || '{}');
  } catch {
    argumentos = {};
  }
  return {
    id: a.id,
    conversaId: a.conversa_id,
    ferramenta: a.ferramenta,
    rotulo: rotuloFerramenta(a.ferramenta),
    argumentos,
    descricao: a.descricao,
    risco: a.risco,
    categoria: a.categoria,
    status: a.status,
    resultado: a.resultado,
    criadaEm: a.criada_em,
    decididaEm: a.decidida_em,
  };
}

function mapearAnexo(a) {
  return {
    id: a.id,
    nome: a.nome,
    tipo: a.tipo,
    categoria: a.categoria,
    tamanho: Number(a.tamanho || 0),
    aviso: a.aviso || '',
    pcCaminho: a.pc_caminho || '',
    pcErro: a.pc_erro || '',
    criadaEm: a.criada_em,
    url: `/api/anexos/${a.id}`,
  };
}

function mapearConversa(c) {
  return {
    id: c.id,
    titulo: c.titulo,
    criadaEm: c.criada_em,
    atualizadaEm: c.atualizada_em,
  };
}

function extrairBearer(req) {
  const auth = String(req.headers.authorization || '');
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  const alt = req.headers['x-agent-token'];
  return typeof alt === 'string' ? alt.trim() : '';
}

export async function criarServidor(config, { logger = console } = {}) {
  const store = await abrirBanco(config);
  await store.limparSessoesExpiradas();
  const anexosDir = path.join(config.dataDir, 'anexos');
  await mkdir(anexosDir, { recursive: true });
  const llm = criarLLM(config, { store, logger });
  const hub = criarHubAgentes({ limiteSaida: config.agenteSaidaMaxChars });
  const motor = criarMotorChat({ config, store, llm, hub, logger });
  const tentativasLogin = new Map();

  function obterIp(req) {
    if (config.trustProxy) {
      const encaminhado = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (encaminhado) return encaminhado;
    }
    return req.socket.remoteAddress || 'desconhecido';
  }

  function ehHttps(req) {
    if (req.socket.encrypted) return true;
    if (!config.trustProxy) return false;
    return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
  }

  function definirCookieSessao(res, token, { maxAgeSeg, secure }) {
    const partes = [
      `${COOKIE_SESSAO}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.max(0, Math.floor(maxAgeSeg))}`,
    ];
    if (secure) partes.push('Secure');
    res.setHeader('Set-Cookie', partes.join('; '));
  }

  function obterTokenSessao(req) {
    return parseCookies(req.headers.cookie || '')[COOKIE_SESSAO] || '';
  }

  async function sessaoAtual(req) {
    const token = obterTokenSessao(req);
    if (!token) return null;
    const sessao = await store.obterSessao(hashToken(token));
    return sessao ? { token, ...sessao } : null;
  }

  async function exigirSessao(req) {
    const sessao = await sessaoAtual(req);
    if (!sessao) throw new HttpError(401, 'Sessão expirada ou ausente. Faça login para continuar.');
    return sessao;
  }

  async function exigirTokenAgente(req) {
    const token = extrairBearer(req);
    if (!token || !iguaisSeguro(token, config.agentToken)) {
      throw new HttpError(401, 'Token do agente inválido.');
    }
  }

  async function exigirTokenBrain(req) {
    const token = extrairBearer(req);
    if (!config.brainToken) {
      throw new HttpError(503, 'BRAIN_AGENT_TOKEN não configurado no servidor.');
    }
    if (!token || !iguaisSeguro(token, config.brainToken)) {
      throw new HttpError(401, 'Token do DF BRAIN inválido.');
    }
  }

  function bloquearLoginSePreciso(ip) {
    const t = tentativasLogin.get(ip);
    if (!t) return;
    const agora = Date.now();
    if (t.bloqueadoAte && t.bloqueadoAte <= agora) {
      tentativasLogin.delete(ip);
      return;
    }
    if (t.bloqueadoAte && t.bloqueadoAte > agora) {
      const minutos = Math.ceil((t.bloqueadoAte - agora) / 60_000);
      throw new HttpError(429, `Muitas tentativas de login. Tente de novo em ${minutos} minuto(s).`);
    }
  }

  function registrarFalhaLogin(ip) {
    const agora = Date.now();
    let t = tentativasLogin.get(ip);
    if (!t || agora - t.primeira > JANELA_LOGIN_MS) t = { contagem: 0, primeira: agora, bloqueadoAte: 0 };
    t.contagem += 1;
    if (t.contagem >= TENTATIVAS_LOGIN_MAX) t.bloqueadoAte = agora + BLOQUEIO_LOGIN_MS;
    tentativasLogin.set(ip, t);
  }

  async function estadoSessao() {
    const memorias = await store.listarMemorias();
    return {
      autenticado: true,
      app: APP_NAME,
      versao: APP_VERSION,
      llm: await llm.infoAtual(),
      agente: hub.status(),
      memoriaQuantidade: memorias.length,
      banco: store.backend,
      codeberg: {
        configurado: Boolean(config.codeberg.token),
        owner: config.codeberg.owner,
        repo: config.codeberg.repo,
        url: `${config.codeberg.baseUrl}/${config.codeberg.owner}/${config.codeberg.repo}`,
      },
      anexos: {
        maxArquivoMb: Math.round(config.anexosMaxArquivoBytes / (1024 * 1024)),
        maxTotalMb: Math.round(config.anexosMaxTotalBytes / (1024 * 1024)),
        maxArquivoBytes: config.anexosMaxArquivoBytes,
        maxTotalBytes: config.anexosMaxTotalBytes,
        tipos: DESCRICAO_TIPOS_ACEITOS,
      },
    };
  }

  function lerCorpoBruto(req, limite = config.anexosMaxArquivoBytes) {
    return new Promise((resolve, reject) => {
      const partes = [];
      let total = 0;
      let excedeu = false;
      req.on('data', (parte) => {
        if (excedeu) return;
        total += parte.length;
        if (total > limite) {
          excedeu = true;
          const erro = new HttpError(413, 'Arquivo grande demais.');
          reject(erro);
          return;
        }
        partes.push(parte);
      });
      req.on('end', () => {
        if (!excedeu) resolve(Buffer.concat(partes));
      });
      req.on('error', (erro) => {
        if (!excedeu) reject(erro);
      });
    });
  }

  async function lerCorpoJson(req, limite = LIMITE_CORPO_PADRAO) {
    const tipo = String(req.headers['content-type'] || '');
    const partes = [];
    let total = 0;
    for await (const parte of req) {
      total += parte.length;
      if (total > limite) {
        throw new HttpError(413, 'Corpo da requisição grande demais.');
      }
      partes.push(parte);
    }
    const bruto = Buffer.concat(partes).toString('utf8').trim();
    if (!bruto) {
      if (req.method === 'POST' && tipo && !tipo.toLowerCase().includes('application/json')) return {};
      return {};
    }
    try {
      const dados = JSON.parse(bruto);
      if (!dados || typeof dados !== 'object' || Array.isArray(dados)) {
        throw new Error('não é objeto');
      }
      return dados;
    } catch {
      throw new HttpError(400, 'JSON inválido no corpo da requisição.');
    }
  }

  function responderJson(res, status, dados) {
    if (res.writableEnded) return;
    const corpo = JSON.stringify(dados);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(corpo),
      'Cache-Control': 'no-store',
    });
    res.end(corpo);
  }

  async function montarConversa(id) {
    const conversa = await store.obterConversa(id);
    if (!conversa) throw new ErroNaoEncontrado('Conversa não encontrada.');
    const [mensagens, acoes, anexos] = await Promise.all([
      store.listarMensagens(id),
      store.listarAcoes(id),
      store.listarAnexosConversa(id),
    ]);
    const anexosPorMensagem = new Map();
    for (const a of anexos) {
      if (!a.mensagem_id) continue;
      if (!anexosPorMensagem.has(a.mensagem_id)) anexosPorMensagem.set(a.mensagem_id, []);
      anexosPorMensagem.get(a.mensagem_id).push(mapearAnexo(a));
    }
    return {
      conversa: mapearConversa(conversa),
      mensagens: mensagens.map((m) => ({ ...mapearMensagem(m), anexos: anexosPorMensagem.get(m.id) || [] })),
      acoes: acoes.map(mapearAcao),
    };
  }

  async function servirEstatico(req, res, caminho) {
    const item = ESTATICOS[caminho];
    if (!item) return false;
    const [arquivo, tipo] = item;
    let conteudo;
    try {
      conteudo = await readFile(`${PUBLIC_DIR}${arquivo}`);
    } catch {
      throw new HttpError(404, 'Arquivo não encontrado. Publique a pasta public/.');
    }
    const cabecalhos = {
      'Content-Type': tipo,
      'Content-Length': conteudo.length,
      'Cache-Control': 'no-cache',
    };
    if (tipo.startsWith('text/html')) cabecalhos['Content-Security-Policy'] = CSP;
    res.writeHead(200, cabecalhos);
    res.end(req.method === 'HEAD' ? undefined : conteudo);
    return true;
  }

  async function tratarApi(req, res, url, partes) {
    const metodo = req.method || 'GET';
    const rota = `/${partes.join('/')}`;

    // ---------------------------------------------------------- públicos
    if (metodo === 'GET' && rota === '/api/health') {
      return responderJson(res, 200, { ok: true, app: APP_NAME, versao: APP_VERSION, hora: new Date().toISOString() });
    }

    if (metodo === 'GET' && rota === '/api/sessao') {
      const sessao = await sessaoAtual(req);
      if (!sessao) return responderJson(res, 200, { autenticado: false, app: APP_NAME, versao: APP_VERSION });
      return responderJson(res, 200, await estadoSessao());
    }

    if (metodo === 'POST' && rota === '/api/login') {
      const ip = obterIp(req);
      bloquearLoginSePreciso(ip);
      const corpo = await lerCorpoJson(req, 20_000);
      const senha = typeof corpo.senha === 'string' ? corpo.senha : '';
      if (!senha || !iguaisSeguro(senha, config.appPassword)) {
        registrarFalhaLogin(ip);
        const t = tentativasLogin.get(ip);
        const restantes = Math.max(0, TENTATIVAS_LOGIN_MAX - t.contagem);
        throw new HttpError(401, `Senha incorreta.${restantes > 0 ? ` Tentativas restantes antes do bloqueio: ${restantes}.` : ' Login bloqueado por 15 minutos.'}`);
      }
      tentativasLogin.delete(ip);
      const token = randomBytes(32).toString('base64url');
      const maxAgeSeg = config.sessionDays * 86400;
      await store.criarSessao(hashToken(token), Date.now() + maxAgeSeg * 1000);
      definirCookieSessao(res, token, { maxAgeSeg, secure: ehHttps(req) });
      return responderJson(res, 200, { ok: true, ...(await estadoSessao()) });
    }

    if (metodo === 'POST' && rota === '/api/logout') {
      const token = obterTokenSessao(req);
      if (token) await store.excluirSessao(hashToken(token));
      definirCookieSessao(res, '', { maxAgeSeg: 0, secure: ehHttps(req) });
      return responderJson(res, 200, { ok: true });
    }

    // ------------------------------------------------------------- agente
    if (metodo === 'POST' && rota === '/api/agente/poll') {
      await exigirTokenAgente(req);
      const corpo = await lerCorpoJson(req, 20_000);
      const item = await hub.poll(corpo.agentId, {
        hostname: corpo.hostname,
        workspace: corpo.workspace,
        versao: corpo.versao,
        so: corpo.so,
      });
      return responderJson(res, 200, item || { tipo: 'ping' });
    }

    if (metodo === 'POST' && rota === '/api/agente/resultado') {
      await exigirTokenAgente(req);
      const corpo = await lerCorpoJson(req, LIMITE_CORPO_AGENTE);
      const aceito = hub.receberResultado(corpo.agentId, corpo);
      return responderJson(res, 200, { ok: true, aceito });
    }

    // ------------------------------------------------------- DF BRAIN (credencial exclusiva)
    if (metodo === 'POST' && rota === '/api/brain/mission') {
      await exigirTokenBrain(req);
      const corpo = await lerCorpoJson(req, 65_536);
      const prompt = typeof corpo.prompt === 'string' ? corpo.prompt.trim() : '';
      if (!prompt) {
        return responderJson(res, 400, { ok: false, output: '', erro: 'prompt obrigatório.' });
      }
      if (!hub.estaOnline()) {
        return responderJson(res, 409, { ok: false, output: '', erro: 'Agente do PC offline.' });
      }
      // O DF BRAIN envia uma missão de texto. O DF Agent deve responder com o modelo,
      // não executar o texto como comando no PC.
      // ok: true só sai com texto real do modelo; falha vira ok: false com erro.
      let resposta;
      try {
        resposta = await llm.chat({
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.4,
        });
      } catch (erro) {
        const ehLLM = erro instanceof LLMError;
        const status = ehLLM ? 502 : 500;
        const mensagem = ehLLM
          ? `O modelo não respondeu: ${erro?.message || 'falha desconhecida.'}`
          : 'Erro interno ao chamar o modelo. A missão não foi concluída.';
        logger.error(`[DF Agent] POST /api/brain/mission: ${erro?.stack || erro}`);
        return responderJson(res, status, { ok: false, output: '', erro: mensagem });
      }
      const textoResposta = String(resposta?.content ?? '').trim();
      if (!textoResposta) {
        logger.error('[DF Agent] POST /api/brain/mission: o modelo devolveu resposta vazia.');
        return responderJson(res, 502, {
          ok: false,
          output: '',
          erro: 'O modelo devolveu uma resposta vazia. A missão não foi concluída.',
        });
      }
      return responderJson(res, 200, {
        ok: true,
        output: textoResposta,
        erro: '',
      });
    }

    if (metodo === 'GET' && rota === '/api/brain/health') {
      await exigirTokenBrain(req);
      return responderJson(res, 200, { ok: true, app: APP_NAME, versao: APP_VERSION, agente: hub.status() });
    }

    // ------------------------------------------------------- exigem login
    await exigirSessao(req);

    if (metodo === 'POST' && rota === '/api/backup/codeberg') {
      const backup = await executarBackupCodeberg({ config, logger });
      if (!backup.ok) {
        return responderJson(res, backup.faltaToken ? 400 : 502, {
          ok: false,
          erro: backup.mensagem,
          faltaToken: Boolean(backup.faltaToken),
          link: backup.link,
        });
      }
      return responderJson(res, 200, {
        ok: true,
        mensagem: backup.mensagem,
        link: backup.link,
        enviados: backup.enviados,
        apagados: backup.apagados,
        total: backup.total,
      });
    }

    if (metodo === 'POST' && rota === '/api/modelo') {
      const corpo = await lerCorpoJson(req, 20_000);
      const info = await llm.definirModelo(corpo.id);
      return responderJson(res, 200, { ok: true, llm: info });
    }

    if (metodo === 'GET' && rota === '/api/estado') {
      return responderJson(res, 200, await estadoSessao());
    }

    if (metodo === 'GET' && rota === '/api/consumo') {
      return responderJson(res, 200, { ok: true, ...(await llm.resumoConsumo()) });
    }

    if (metodo === 'GET' && rota === '/api/diagnostico') {
      return responderJson(res, 200, { ok: true, ...(await llm.diagnostico()) });
    }

    if (metodo === 'POST' && rota === '/api/agente/cancelar') {
      const corpo = await lerCorpoJson(req, 20_000);
      const cancelados = hub.cancelarComandos({ id: corpo.id, agentId: corpo.agentId });
      return responderJson(res, 200, { ok: true, cancelados, agente: hub.status() });
    }

    if (metodo === 'POST' && rota === '/api/anexos') {
      const nome = nomeOriginalLimpo(url.searchParams.get('nome') || 'arquivo');
      const tipo = String(req.headers['content-type'] || 'application/octet-stream')
        .split(';')[0]
        .trim()
        .toLowerCase()
        .slice(0, 100);
      const categoria = classificarAnexo(nome, tipo);
      if (!categoria) {
        throw new HttpError(400, `Tipo de arquivo não aceito. Envie ${DESCRICAO_TIPOS_ACEITOS}.`);
      }
      const maxArquivoMb = Math.round(config.anexosMaxArquivoBytes / (1024 * 1024));
      const maxTotalMb = Math.round(config.anexosMaxTotalBytes / (1024 * 1024));

      // Limpa anexos pendentes antigos (enviados e nunca usados) e soma os atuais.
      const pendentes = [];
      const agora = Date.now();
      for (const p of await store.listarAnexosPendentes(0)) {
        if (agora - Number(p.criada_em || 0) > 2 * 60 * 60 * 1000) {
          await store.excluirAnexo(p.id);
          await unlink(path.join(anexosDir, p.arquivo)).catch(() => {});
        } else {
          pendentes.push(p);
        }
      }
      const totalPendente = pendentes.reduce((s, p) => s + Number(p.tamanho || 0), 0);
      if (totalPendente >= config.anexosMaxTotalBytes) {
        throw new HttpError(
          413,
          `Limite total de anexos atingido (${maxTotalMb} MB). Envie a mensagem atual ou remova algum anexo antes de anexar mais.`,
        );
      }

      let buffer;
      try {
        buffer = await lerCorpoBruto(req, config.anexosMaxArquivoBytes);
      } catch (erro) {
        if (erro?.status === 413) {
          throw new HttpError(413, `Arquivo grande demais: o limite por arquivo é ${maxArquivoMb} MB.`);
        }
        throw erro;
      }
      if (!buffer.length) throw new HttpError(400, 'O arquivo está vazio.');
      if (totalPendente + buffer.length > config.anexosMaxTotalBytes) {
        throw new HttpError(
          413,
          `A soma dos anexos passou do limite total de ${maxTotalMb} MB. Envie a mensagem atual antes de anexar mais arquivos.`,
        );
      }

      let texto = null;
      let aviso = null;
      if (categoria === 'pdf') {
        const extraido = await extrairTextoPdf(buffer, { maxChars: config.anexoTextoMaxChars });
        if (extraido.texto) texto = extraido.texto;
        else if (extraido.erro) aviso = 'Não consegui ler o texto deste PDF (parece corrompido ou protegido).';
        else aviso = 'Este PDF não tem texto extraível (pode ser escaneado, só imagens).';
      } else if (categoria === 'texto') {
        const extraido = extrairTextoSimples(buffer, { maxChars: config.anexoTextoMaxChars });
        if (extraido.texto) texto = extraido.texto;
        else aviso = 'Não consegui ler o texto deste arquivo (parece binário ou vazio).';
      }

      const id = randomUUID();
      const arquivo = `${id}${extensaoSegura(nome, tipo)}`;
      await writeFile(path.join(anexosDir, arquivo), buffer);

      let pcCaminho = null;
      let pcErro = null;
      if (hub.estaOnline()) {
        try {
          const nomePc = nomeParaPc(id, nome);
          const resultado = await hub.enviarComando(
            'salvar_anexo',
            { nome: nomePc, conteudoBase64: buffer.toString('base64') },
            { timeoutMs: config.tempoAgenteMs },
          );
          if (resultado.ok) pcCaminho = `anexos/${nomePc}`;
          else pcErro = String(resultado.erro || 'falha ao salvar no PC').slice(0, 300);
        } catch (erro) {
          pcErro = `o agente do PC não confirmou o salvamento (${erro?.message || erro})`.slice(0, 300);
        }
      } else {
        pcErro = 'agente do PC offline; salvo só no servidor';
      }

      const anexo = await store.criarAnexo({
        id,
        nome,
        tipo,
        categoria,
        tamanho: buffer.length,
        arquivo,
        texto,
        aviso,
        pcCaminho,
        pcErro,
      });
      return responderJson(res, 201, { anexo: mapearAnexo(anexo) });
    }

    if (partes[1] === 'anexos' && partes[2] && metodo === 'GET' && partes.length === 3) {
      const anexo = await store.obterAnexo(partes[2]);
      if (!anexo) throw new ErroNaoEncontrado('Anexo não encontrado.');
      let dados;
      try {
        dados = await readFile(path.join(anexosDir, anexo.arquivo));
      } catch {
        throw new ErroNaoEncontrado('Arquivo do anexo não encontrado no servidor.');
      }
      const tipoOriginal = String(anexo.tipo || '').toLowerCase();
      let tipoResposta = 'application/octet-stream';
      if (anexo.categoria === 'pdf') tipoResposta = 'application/pdf';
      else if (anexo.categoria === 'imagem' && tipoOriginal.startsWith('image/') && !tipoOriginal.includes('svg')) {
        tipoResposta = tipoOriginal;
      } else if (anexo.categoria === 'video' && tipoOriginal.startsWith('video/')) {
        tipoResposta = tipoOriginal;
      } else if (anexo.categoria === 'texto') {
        tipoResposta = 'text/plain; charset=utf-8';
      }
      const nomeAscii = String(anexo.nome || 'anexo').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
      res.writeHead(200, {
        'Content-Type': tipoResposta,
        'Content-Length': dados.length,
        'Content-Disposition': `inline; filename="${nomeAscii}"; filename*=UTF-8''${encodeURIComponent(anexo.nome || 'anexo')}`,
        'Cache-Control': 'private, max-age=60',
      });
      res.end(dados);
      return;
    }

    if (metodo === 'GET' && rota === '/api/conversas') {
      const conversas = await store.listarConversas();
      return responderJson(res, 200, {
        conversas: conversas.map((c) => ({
          id: c.id,
          titulo: c.titulo,
          criadaEm: c.criada_em,
          atualizadaEm: c.atualizada_em,
          totalMensagens: Number(c.total_mensagens || 0),
          ultimaMensagem: c.ultima_mensagem ? String(c.ultima_mensagem).replace(/\s+/g, ' ').slice(0, 140) : '',
        })),
      });
    }

    if (metodo === 'POST' && rota === '/api/conversas') {
      const corpo = await lerCorpoJson(req, 20_000);
      const titulo =
        typeof corpo.titulo === 'string' && corpo.titulo.trim() ? corpo.titulo.trim().replace(/\s+/g, ' ').slice(0, 80) : 'Nova conversa';
      const conversa = await store.criarConversa(titulo);
      return responderJson(res, 201, {
        conversa: mapearConversa(conversa),
        mensagens: [],
        acoes: [],
      });
    }

    if (partes[1] === 'conversas' && partes[2]) {
      const conversaId = partes[2];
      if (metodo === 'GET' && partes.length === 3) {
        return responderJson(res, 200, await montarConversa(conversaId));
      }
      if (metodo === 'DELETE' && partes.length === 3) {
        const anexos = await store.listarAnexosConversa(conversaId);
        const existia = await store.excluirConversa(conversaId);
        if (!existia) throw new ErroNaoEncontrado('Conversa não encontrada.');
        await Promise.all(anexos.map((a) => unlink(path.join(anexosDir, a.arquivo)).catch(() => {})));
        return responderJson(res, 200, { ok: true });
      }
      if (metodo === 'POST' && partes.length === 4 && partes[3] === 'mensagens') {
        const corpo = await lerCorpoJson(req, 100_000);
        await motor.enviarMensagem(conversaId, corpo.conteudo, {
          anexos: Array.isArray(corpo.anexos) ? corpo.anexos.filter((x) => typeof x === 'string') : [],
        });
        return responderJson(res, 200, await montarConversa(conversaId));
      }
    }

    if (partes[1] === 'acoes' && partes[2] && partes[3] === 'decidir' && metodo === 'POST' && partes.length === 4) {
      const corpo = await lerCorpoJson(req, 20_000);
      const antes = await store.obterAcao(partes[2]);
      if (!antes) throw new ErroNaoEncontrado('Ação não encontrada.');
      await motor.decidirAcao(partes[2], corpo.aprovar);
      return responderJson(res, 200, await montarConversa(antes.conversa_id));
    }

    if (metodo === 'GET' && rota === '/api/memorias') {
      const memorias = await store.listarMemorias();
      return responderJson(res, 200, { memorias: memorias.map(mapearMemoria) });
    }

    if (metodo === 'POST' && rota === '/api/memorias') {
      const corpo = await lerCorpoJson(req, 20_000);
      const tipo = String(corpo.tipo || '').toLowerCase();
      const conteudo = typeof corpo.conteudo === 'string' ? corpo.conteudo.trim() : '';
      if (!['fato', 'preferencia', 'decisao', 'resumo'].includes(tipo)) {
        throw new ErroValidacao('Tipo de memória inválido.');
      }
      if (!conteudo) throw new ErroValidacao('Escreva o conteúdo da memória.');
      if (conteudo.length > 1500) throw new ErroValidacao('Memória grande demais (limite de 1.500 caracteres).');
      const duplicada = await store.buscarMemoriaDuplicada(tipo, conteudo);
      let memoria;
      if (duplicada) {
        await store.tocarMemoria(duplicada.id);
        memoria = await store.get('SELECT * FROM memorias WHERE id = ?', [duplicada.id]);
      } else {
        memoria = await store.adicionarMemoria({ tipo, conteudo });
      }
      return responderJson(res, 201, { memoria: mapearMemoria(memoria) });
    }

    if (partes[1] === 'memorias' && partes[2] && metodo === 'DELETE' && partes.length === 3) {
      const existia = await store.excluirMemoria(partes[2]);
      if (!existia) throw new ErroNaoEncontrado('Memória não encontrada.');
      return responderJson(res, 200, { ok: true });
    }

    throw new HttpError(404, 'Rota não encontrada.');
  }

  async function handler(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    try {
      const metodo = req.method || 'GET';
      const url = new URL(req.url || '/', 'http://localhost');
      let caminho;
      try {
        caminho = decodeURIComponent(url.pathname);
      } catch {
        throw new HttpError(400, 'Endereço inválido.');
      }

      // Proteção extra contra CSRF: se o navegador mandar Origin, ele precisa ser o mesmo host.
      // Atrás de proxy reverso confiável (Render, Caddy, túnel), aceita também o host encaminhado.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(metodo)) {
        const origem = req.headers.origin;
        if (origem) {
          let hostOrigem = '';
          try {
            hostOrigem = new URL(origem).host.toLowerCase();
          } catch {
            hostOrigem = '';
          }
          const hostsPermitidos = new Set();
          if (req.headers.host) hostsPermitidos.add(String(req.headers.host).toLowerCase());
          if (config.trustProxy && req.headers['x-forwarded-host']) {
            for (const h of String(req.headers['x-forwarded-host']).split(',')) {
              const valor = h.trim().toLowerCase();
              if (valor) hostsPermitidos.add(valor);
            }
          }
          for (const permitida of config.publicOrigins || []) {
            try {
              hostsPermitidos.add(new URL(permitida).host.toLowerCase());
            } catch {
              hostsPermitidos.add(String(permitida).toLowerCase());
            }
          }
          if (!hostOrigem || !hostsPermitidos.has(hostOrigem)) {
            if (process.env.DF_DEBUG === '1') {
              logger.warn?.('[origem] bloqueada', {
                origem,
                host: req.headers.host,
                encaminhado: req.headers['x-forwarded-host'],
              });
            }
            throw new HttpError(403, 'Origem não permitida.');
          }
        }
      }

      if (metodo === 'OPTIONS') {
        res.writeHead(204, { Allow: 'GET, POST, DELETE, HEAD, OPTIONS' });
        res.end();
        return;
      }

      if (caminho === '/api' || caminho.startsWith('/api/')) {
        const partes = caminho.split('/').filter(Boolean);
        await tratarApi(req, res, url, partes);
        return;
      }

      if (metodo === 'GET' || metodo === 'HEAD') {
        if (await servirEstatico(req, res, caminho)) return;
        throw new HttpError(404, 'Página não encontrada.');
      }

      throw new HttpError(405, 'Método não permitido.');
    } catch (erro) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      let status = 500;
      if (erro instanceof LLMError) status = 502;
      else if (erro?.name === 'AgenteOfflineError') status = 409;
      else if (Number.isInteger(erro?.status) && erro.status >= 400 && erro.status <= 599) status = erro.status;

      const mensagem =
        status === 500
          ? 'Erro interno do servidor. Tente de novo em instantes.'
          : erro?.message || 'Não foi possível concluir a requisição.';
      if (status >= 500) logger.error(`[DF Agent] ${req.method} ${req.url}: ${erro?.stack || erro}`);
      responderJson(res, status, { erro: mensagem, ...(erro?.codigo ? { codigo: erro.codigo } : {}) });
    }
  }

  const server = http.createServer(handler);
  server.requestTimeout = 360_000;
  server.headersTimeout = 65_000;
  server.on('clientError', (_erro, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });

  const limpeza = setInterval(() => {
    store.limparSessoesExpiradas().catch(() => {});
  }, 6 * 60 * 60 * 1000);
  limpeza.unref?.();

  let fechando = null;
  async function fechar() {
    if (fechando) return fechando;
    fechando = (async () => {
      clearInterval(limpeza);
      hub.parar();
      await new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeIdleConnections?.();
        setTimeout(() => {
          server.closeAllConnections?.();
          resolve();
        }, 1500).unref?.();
      });
      await store.fechar();
    })();
    return fechando;
  }

  iniciarBackupAutomaticoInicial({ config, logger });

  return { server, store, hub, llm, motor, fechar, config };
}
