import path from 'node:path';

export const APP_NAME = 'DF Agent';
export const APP_VERSION = '1.0.0';

export const PROVEDORES = {
  openrouter: {
    nome: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    modeloPadrao: 'openrouter/free',
  },
  groq: {
    nome: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    modeloPadrao: 'openai/gpt-oss-120b',
  },
  gemini: {
    nome: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    modeloPadrao: 'gemini-3.8-flash',
  },
  custom: {
    nome: 'OpenAI compatível',
    baseUrl: '',
    modeloPadrao: '',
  },
  mock: {
    nome: 'Demonstração (sem modelo real)',
    baseUrl: '',
    modeloPadrao: 'df-agent-demo',
  },
};

export function carregarEnv(caminho = '.env') {
  try {
    process.loadEnvFile(path.resolve(caminho));
  } catch (erro) {
    if (erro?.code !== 'ENOENT') throw erro;
  }
}

export function carregarConfig(env = process.env) {
  const provedor = String(env.LLM_PROVIDER || 'openrouter').trim().toLowerCase();
  if (!PROVEDORES[provedor]) {
    throw new Error(
      `LLM_PROVIDER inválido: "${provedor}". Use openrouter, groq, gemini, custom ou mock.`,
    );
  }
  const def = PROVEDORES[provedor];
  const baseUrl = String(env.LLM_BASE_URL || def.baseUrl || '').trim().replace(/\/+$/, '');
  const modelo = String(env.LLM_MODEL || def.modeloPadrao || '').trim();
  const apiKey = String(env.LLM_API_KEY || '').trim();

  const config = {
    port: Number(env.PORT || 3000),
    host: env.HOST || '0.0.0.0',
    appPassword: String(env.APP_PASSWORD || ''),
    agentToken: String(env.AGENT_TOKEN || ''),
    sessionDays: Number(env.SESSION_DAYS || 30),
    dataDir: path.resolve(env.DATA_DIR || './data'),
    dbUrl: String(env.TURSO_DATABASE_URL || '').trim(),
    dbAuthToken: String(env.TURSO_AUTH_TOKEN || '').trim(),
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
    // Origens públicas extras permitidas para requisições que mudam estado.
    // Útil quando um túnel/proxy reescreve o cabeçalho Host (ex.: previews).
    // No Render e no Caddy com domínio próprio não é necessário.
    publicOrigins: String(env.PUBLIC_ORIGIN || '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    githubToken: String(env.GITHUB_TOKEN || '').trim(),
    tavilyApiKey: String(env.TAVILY_API_KEY || '').trim(),
    resumoACada: Math.max(2, Number(env.SUMMARY_EVERY || 6)),
    tempoAgenteMs: Math.max(10_000, Number(env.AGENT_TIMEOUT_MS || 120_000)),
    tempoInstalacaoMs: Math.max(60_000, Number(env.AGENT_INSTALL_TIMEOUT_MS || 300_000)),
    llm: {
      provedor,
      provedorNome: def.nome,
      apiKey,
      modelo,
      baseUrl,
      appUrl: String(env.LLM_APP_URL || env.APP_URL || '').trim(),
      timeoutMs: Math.max(10_000, Number(env.LLM_TIMEOUT_MS || 90_000)),
      configurado: provedor === 'mock' ? true : Boolean(modelo && baseUrl && (apiKey || provedor === 'custom')),
      modoSimulado: provedor === 'mock',
    },
  };

  if (!Number.isFinite(config.port) || config.port <= 0) {
    throw new Error('PORT inválida.');
  }
  if (config.appPassword.length < 8) {
    throw new Error('APP_PASSWORD é obrigatória e precisa ter pelo menos 8 caracteres.');
  }
  if (config.agentToken.length < 16) {
    throw new Error('AGENT_TOKEN é obrigatório e precisa ter pelo menos 16 caracteres.');
  }
  if (provedor === 'custom' && (!config.llm.baseUrl || !config.llm.modelo)) {
    throw new Error('Com LLM_PROVIDER=custom, defina LLM_BASE_URL e LLM_MODEL.');
  }
  if (config.dbUrl && !config.dbAuthToken && !config.dbUrl.startsWith('file:')) {
    throw new Error('TURSO_DATABASE_URL foi definida, mas TURSO_AUTH_TOKEN está vazia.');
  }

  return config;
}

export function infoPublicaLLM(config) {
  return {
    provedor: config.llm.provedor,
    provedorNome: config.llm.provedorNome,
    modelo: config.llm.modelo,
    configurado: config.llm.configurado,
    modoSimulado: config.llm.modoSimulado,
  };
}
