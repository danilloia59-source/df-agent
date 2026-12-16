import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carregarConfig } from '../src/config.js';
import { criarServidor } from '../src/server.js';

export const SENHA_TESTE = 'senha-de-teste-123';
export const TOKEN_AGENTE_TESTE = 'token-do-agente-de-teste-123456';

export const loggerSilencioso = { log() {}, warn() {}, error() {} };

export function texto(content) {
  return { role: 'assistant', content };
}

export function ferramenta(nome, args, { id = 'call_1', content = '', bruto = false } = {}) {
  return {
    role: 'assistant',
    content,
    tool_calls: [
      {
        id,
        type: 'function',
        function: { name: nome, arguments: bruto ? args : JSON.stringify(args) },
      },
    ],
  };
}

export async function iniciarFakeLLM(handlerRecebido) {
  let handler = handlerRecebido;
  const chamadas = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'rota não encontrada' } }));
      return;
    }
    let bruto = '';
    for await (const parte of req) bruto += parte;
    let body;
    try {
      body = JSON.parse(bruto);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'json inválido' } }));
      return;
    }
    chamadas.push({ body, headers: req.headers });
    let msg;
    try {
      msg = await handler(body, chamadas.length);
    } catch (erro) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: erro.message || 'erro simulado' } }));
      return;
    }
    if (msg && msg.__status) {
      res.writeHead(msg.__status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: msg.__erro || 'erro simulado' } }));
      return;
    }
    const message = {
      role: 'assistant',
      content: msg?.content ?? '',
      ...(msg?.tool_calls ? { tool_calls: msg.tool_calls } : {}),
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-fake',
        object: 'chat.completion',
        model: body.model,
        choices: [{ index: 0, message, finish_reason: msg?.tool_calls?.length ? 'tool_calls' : 'stop' }],
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    chamadas,
    definirHandler(h) {
      handler = h;
    },
    limpar() {
      chamadas.length = 0;
    },
    fechar: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

export function criarCliente(base) {
  let cookie = '';
  async function req(metodo, caminho, { corpo, token, headersExtras = {} } = {}) {
    const headers = { ...headersExtras };
    if (cookie) headers.Cookie = cookie;
    if (corpo !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(base + caminho, {
      method: metodo,
      headers,
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
    });
    const setCookie = resp.headers.get('set-cookie');
    if (setCookie) {
      const m = setCookie.match(/df_sessao=([^;]*)/);
      if (m) cookie = m[1] ? `df_sessao=${m[1]}` : '';
    }
    let dados = null;
    const txt = await resp.text();
    try {
      dados = txt ? JSON.parse(txt) : null;
    } catch {
      dados = txt;
    }
    return { status: resp.status, dados, headers: resp.headers, setCookie };
  }
  return {
    req,
    get: (caminho, opcoes) => req('GET', caminho, opcoes),
    post: (caminho, corpo = {}, opcoes = {}) => req('POST', caminho, { corpo, ...opcoes }),
    del: (caminho) => req('DELETE', caminho),
    get cookie() {
      return cookie;
    },
  };
}

export const ambientesParaFechar = new Set();

export async function criarAmbiente({ handler = null, env = {}, usarLibsql = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'df-agent-teste-'));
  let fake = null;
  const envBase = {
    APP_PASSWORD: SENHA_TESTE,
    AGENT_TOKEN: TOKEN_AGENTE_TESTE,
    DATA_DIR: dir,
    LLM_PROVIDER: 'openrouter',
    LLM_API_KEY: 'chave-fake-de-teste',
    LLM_MODEL: 'modelo-fake',
    SUMMARY_EVERY: '6',
    TRUST_PROXY: '0',
  };
  if (handler) {
    fake = await iniciarFakeLLM(handler);
    envBase.LLM_BASE_URL = fake.url;
  }
  if (usarLibsql) envBase.TURSO_DATABASE_URL = `file:${join(dir, 'df-agent-libsql.db')}`;

  const config = carregarConfig({ ...envBase, ...env });
  const app = await criarServidor(config, { logger: loggerSilencioso });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ambiente = {
    base,
    app,
    config,
    fake,
    dir,
    async fechar() {
      ambientesParaFechar.delete(ambiente);
      await app.fechar();
      if (fake) await fake.fechar();
      await rm(dir, { recursive: true, force: true });
    },
  };
  ambientesParaFechar.add(ambiente);
  return ambiente;
}

export async function esperar(condicao, { tentativas = 160, intervalo = 25, mensagem = 'Condição não satisfeita a tempo.' } = {}) {
  let ultimoErro = null;
  for (let i = 0; i < tentativas; i++) {
    try {
      const resultado = await condicao();
      if (resultado) return resultado;
    } catch (erro) {
      ultimoErro = erro;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalo));
  }
  throw new Error(`${mensagem}${ultimoErro ? ` (${ultimoErro.message})` : ''}`);
}

export async function agenteOnline(cliente) {
  const r = await cliente.get('/api/estado');
  return r.status === 200 && r.dados?.agente?.online === true;
}

export function iniciarAgenteSimulado(base, token = TOKEN_AGENTE_TESTE, { agentId = 'agente-teste', hostname = 'PC-TESTE', onCommand } = {}) {
  let parado = false;
  const comandos = [];
  const controle = new AbortController();
  const cabecalhos = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const executar = onCommand || (async () => ({ ok: true, saida: 'ok simulado' }));

  const laco = (async () => {
    while (!parado) {
      try {
        const resp = await fetch(`${base}/api/agente/poll`, {
          method: 'POST',
          headers: cabecalhos,
          body: JSON.stringify({
            agentId,
            hostname,
            workspace: 'C:\\DFAgentWorkspace',
            versao: 'teste',
            so: 'windows',
          }),
          signal: controle.signal,
        });
        if (parado) break;
        const dados = await resp.json();
        if (dados?.tipo === 'comando') {
          comandos.push(dados);
          let resultado;
          try {
            resultado = await executar(dados);
          } catch (erro) {
            resultado = { ok: false, erro: erro.message || 'falha no agente simulado' };
          }
          await fetch(`${base}/api/agente/resultado`, {
            method: 'POST',
            headers: cabecalhos,
            body: JSON.stringify({
              agentId,
              id: dados.id,
              ok: resultado?.ok === true,
              saida: resultado?.saida || '',
              erro: resultado?.erro || '',
            }),
            signal: controle.signal,
          });
        }
      } catch {
        if (parado) break;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }
  })();

  return {
    comandos,
    async parar() {
      parado = true;
      controle.abort();
      await laco.catch(() => {});
    },
  };
}
