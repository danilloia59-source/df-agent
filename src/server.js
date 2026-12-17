import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { APP_NAME, APP_VERSION, infoPublicaLLM } from './config.js';
import { abrirBanco } from './db.js';
import { criarLLM, LLMError } from './llm.js';
import { criarHubAgentes } from './agent-hub.js';
import { criarMotorChat, ErroConflito, ErroNaoEncontrado, ErroValidacao } from './chat.js';
import { rotuloFerramenta } from './tools.js';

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
  return { id: m.id, papel: m.papel, conteudo: m.conteudo, criadaEm: m.criada_em };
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
  const llm = criarLLM(config);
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
      llm: infoPublicaLLM(config),
      agente: hub.status(),
      memoriaQuantidade: memorias.length,
      banco: store.backend,
    };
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
    const [mensagens, acoes] = await Promise.all([store.listarMensagens(id), store.listarAcoes(id)]);
    return {
      conversa: mapearConversa(conversa),
      mensagens: mensagens.map(mapearMensagem),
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

    // ------------------------------------------------------- exigem login
    await exigirSessao(req);

    if (metodo === 'GET' && rota === '/api/estado') {
      return responderJson(res, 200, await estadoSessao());
    }

    if (metodo === 'POST' && rota === '/api/agente/cancelar') {
      const corpo = await lerCorpoJson(req, 20_000);
      const cancelados = hub.cancelarComandos({ id: corpo.id, agentId: corpo.agentId });
      return responderJson(res, 200, { ok: true, cancelados, agente: hub.status() });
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
        const existia = await store.excluirConversa(conversaId);
        if (!existia) throw new ErroNaoEncontrado('Conversa não encontrada.');
        return responderJson(res, 200, { ok: true });
      }
      if (metodo === 'POST' && partes.length === 4 && partes[3] === 'mensagens') {
        const corpo = await lerCorpoJson(req, 100_000);
        await motor.enviarMensagem(conversaId, corpo.conteudo);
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

  return { server, store, hub, llm, motor, fechar, config };
}
