import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR_PROJETO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

export const PRESET_QWEN = 'qwen-3.8-27b-uncensored';
export const MOTIVO_MODELO_INDISPONIVEL = 'modelo não disponível no provedor configurado';

// Presets de modelo conhecidos pelo DF Agent. Os três primeiros usam os
// provedores gratuitos já configurados. O preset do Qwen não fixa provedor:
// é uma API compatível com OpenAI (base URL + modelo + chave) informada pelo
// Danilo nas variáveis LLM_BASE_URL, LLM_MODEL e LLM_API_KEY.
export const PRESETS_MODELO = [
  {
    id: 'openrouter-free',
    nome: 'OpenRouter Free',
    provedor: 'openrouter',
    api: {
      formato: 'openai-compativel',
      baseUrl: PROVEDORES.openrouter.baseUrl,
      modelo: PROVEDORES.openrouter.modeloPadrao,
    },
    descricao: 'Modelo gratuito roteado pelo OpenRouter (padrão do DF Agent).',
  },
  {
    id: 'groq-gpt-oss-120b',
    nome: 'Groq GPT-OSS 120B',
    provedor: 'groq',
    api: {
      formato: 'openai-compativel',
      baseUrl: PROVEDORES.groq.baseUrl,
      modelo: PROVEDORES.groq.modeloPadrao,
    },
    descricao: 'Modelo gratuito da Groq.',
  },
  {
    id: 'gemini-3.8-flash',
    nome: 'Gemini 3.8 Flash',
    provedor: 'gemini',
    api: {
      formato: 'openai-compativel',
      baseUrl: PROVEDORES.gemini.baseUrl,
      modelo: PROVEDORES.gemini.modeloPadrao,
    },
    descricao: 'Modelo do Google Gemini (free tier).',
  },
  {
    id: PRESET_QWEN,
    nome: 'Qwen 3.8 27B Uncensored',
    provedor: null,
    requerProvedorProprio: true,
    requisitos: ['LLM_BASE_URL', 'LLM_MODEL', 'LLM_API_KEY'],
    api: {
      formato: 'openai-compativel',
      baseUrl: '',
      modelo: '',
      env: {
        baseUrl: 'LLM_BASE_URL',
        modelo: 'LLM_MODEL',
        chave: 'LLM_API_KEY',
      },
    },
    descricao:
      'Ajuste da comunidade (abliterated) do Qwen3.8-27B, publicado no Hugging Face por orcarouter, JonathanColetti, heabsy e outros. Use por API em um provedor compatível com OpenAI que ofereça o modelo; as recusas são reduzidas, não eliminadas.',
  },
];

export function modeloPareceQwenUncensored(modelo) {
  const m = String(modelo || '').toLowerCase();
  return m.includes('qwen') && (m.includes('uncensored') || m.includes('abliterated'));
}

function qwenDisponivelNoAmbiente(llm) {
  if (llm.provedor !== 'custom') return false;
  const pretendido = llm.presetSolicitado === PRESET_QWEN || modeloPareceQwenUncensored(llm.modelo);
  return pretendido && Boolean(llm.baseUrl && llm.modelo && llm.apiKey);
}

function avaliarPreset(preset, llm) {
  if (preset.id === PRESET_QWEN) {
    if (qwenDisponivelNoAmbiente(llm)) return { disponivel: true, motivo: '' };
    if (llm.provedor !== 'custom') return { disponivel: false, motivo: MOTIVO_MODELO_INDISPONIVEL };
    const pretendido = llm.presetSolicitado === PRESET_QWEN || modeloPareceQwenUncensored(llm.modelo);
    if (!pretendido) {
      return {
        disponivel: false,
        motivo: 'para usar por API, defina LLM_PRESET=qwen-3.8-27b-uncensored, LLM_BASE_URL, LLM_MODEL e LLM_API_KEY',
      };
    }
    const faltam = [];
    if (!llm.baseUrl) faltam.push('LLM_BASE_URL');
    if (!llm.modelo) faltam.push('LLM_MODEL');
    if (!llm.apiKey) faltam.push('LLM_API_KEY');
    return { disponivel: false, motivo: `para usar por API, configure ${faltam.join(', ')}` };
  }
  const mesmoModelo = llm.provedor === preset.provedor && llm.modelo === preset.api.modelo;
  if (!mesmoModelo) return { disponivel: false, motivo: MOTIVO_MODELO_INDISPONIVEL };
  if (!llm.configurado) return { disponivel: false, motivo: 'configure LLM_API_KEY para usar este modelo' };
  return { disponivel: true, motivo: '' };
}

function determinarPresetAtivo(llm) {
  if (llm.modoSimulado) {
    return { id: 'mock', nome: 'Modo demonstração', disponivel: true, motivo: '' };
  }
  if (qwenDisponivelNoAmbiente(llm)) {
    return { id: PRESET_QWEN, nome: 'Qwen 3.8 27B Uncensored', disponivel: true, motivo: '' };
  }
  const embutido = PRESETS_MODELO.find(
    (p) => p.id !== PRESET_QWEN && p.provedor === llm.provedor && p.api.modelo === llm.modelo,
  );
  if (embutido) return { id: embutido.id, nome: embutido.nome, disponivel: Boolean(llm.configurado), motivo: '' };
  return {
    id: 'personalizado',
    nome: llm.modelo || llm.provedorNome || 'Personalizado',
    disponivel: Boolean(llm.configurado),
    motivo: '',
  };
}

function inteiroEnv(valor, padrao, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (valor === undefined || valor === null || String(valor).trim() === '') return padrao;
  const n = Number(valor);
  if (!Number.isFinite(n)) return padrao;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function carregarEnv(caminho = '.env') {
  try {
    process.loadEnvFile(path.resolve(caminho));
  } catch (erro) {
    if (erro?.code !== 'ENOENT') throw erro;
  }
}

export function carregarConfig(env = process.env) {
  const presetSolicitado = String(env.LLM_PRESET || '').trim().toLowerCase();
  const presetDef = presetSolicitado ? PRESETS_MODELO.find((p) => p.id === presetSolicitado) : null;
  if (presetSolicitado && !presetDef) {
    throw new Error(
      `LLM_PRESET inválido: "${presetSolicitado}". Use ${PRESETS_MODELO.map((p) => p.id).join(', ')}.`,
    );
  }
  const provedorInformado = String(env.LLM_PROVIDER || '').trim().toLowerCase();
  // Sem LLM_PROVIDER explícito: um preset escolhido define a conexão padrão.
  // O Qwen não tem provedor fixo; usa o modo custom (API compatível com OpenAI).
  const provedor =
    provedorInformado || (presetDef ? presetDef.provedor || 'custom' : 'openrouter');
  if (!PROVEDORES[provedor]) {
    throw new Error(
      `LLM_PROVIDER inválido: "${provedor}". Use openrouter, groq, gemini, custom ou mock.`,
    );
  }
  const def = PROVEDORES[provedor];
  const presetDefineConexao = Boolean(presetDef && !provedorInformado);
  const baseUrl = String(
    env.LLM_BASE_URL || (presetDefineConexao ? presetDef.api.baseUrl : def.baseUrl) || '',
  )
    .trim()
    .replace(/\/+$/, '');
  const modelo = String(
    env.LLM_MODEL || (presetDefineConexao ? presetDef.api.modelo : def.modeloPadrao) || '',
  ).trim();
  const apiKey = String(env.LLM_API_KEY || '').trim();
  const qwenPretendido = presetSolicitado === PRESET_QWEN || modeloPareceQwenUncensored(modelo);
  // O preset do Qwen exige chave; o modo custom genérico continua aceitando APIs sem chave.
  const chaveOk = Boolean(apiKey) || (provedor === 'custom' && !qwenPretendido);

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
    // Limites de contexto para conversas longas (cabe no plano grátis).
    historicoLimite: inteiroEnv(env.CHAT_HISTORY_LIMIT, 20, { min: 2, max: 200 }),
    mensagemMaxChars: inteiroEnv(env.CHAT_MESSAGE_MAX_CHARS, 4000, { min: 200, max: 100_000 }),
    contextoMaxChars: inteiroEnv(env.CHAT_CONTEXT_MAX_CHARS, 24_000, { min: 1000, max: 400_000 }),
    // Modo tarefa completa: passos de ferramenta por turno. Padrão alto para ir
    // até o fim; pode ser ajustado por CHAT_MAX_STEPS.
    maxPassos: inteiroEnv(env.CHAT_MAX_STEPS, 60, { min: 1, max: 500 }),
    // O servidor espera um pouco mais que o agente (padrão 120 s no PC) para
    // receber o erro de tempo limite dele antes de cancelar pelo servidor.
    tempoAgenteMs: inteiroEnv(env.AGENT_TIMEOUT_MS, 135_000, { min: 1000, max: 3_600_000 }),
    tempoInstalacaoMs: Math.max(60_000, Number(env.AGENT_INSTALL_TIMEOUT_MS || 300_000)),
    agenteSaidaMaxChars: inteiroEnv(env.AGENT_OUTPUT_MAX_CHARS, 60_000, { min: 1000, max: 1_000_000 }),
    // Anexos do chat (PDF, imagem, vídeo e texto).
    anexosMaxArquivoBytes: inteiroEnv(env.ATTACH_MAX_FILE_MB, 10, { min: 1, max: 50 }) * 1024 * 1024,
    anexosMaxTotalBytes: inteiroEnv(env.ATTACH_MAX_TOTAL_MB, 20, { min: 1, max: 100 }) * 1024 * 1024,
    anexoTextoMaxChars: inteiroEnv(env.ATTACH_TEXT_MAX_CHARS, 12_000, { min: 500, max: 200_000 }),
    // Auto-melhoria: o DF Agent altera o próprio código com backup, testes e
    // publicação no GitHub só depois da confirmação no card. GITHUB_TOKEN
    // (já usado para leitura) precisa ter permissão de escrita no repositório.
    autoMelhoria: {
      repo: String(env.SELF_GITHUB_REPO || 'danilloia59-source/df-agent').trim() || 'danilloia59-source/df-agent',
      branch: String(env.SELF_GITHUB_BRANCH || 'main').trim() || 'main',
      repoDir: path.resolve(env.SELF_REPO_DIR || DIR_PROJETO),
      testCmd: String(env.SELF_TEST_CMD || 'npm test').trim() || 'npm test',
      timeoutMs: inteiroEnv(env.SELF_TEST_TIMEOUT_MS, 240_000, { min: 5000, max: 600_000 }),
      githubApiUrl: (String(env.GITHUB_API_URL || 'https://api.github.com').trim() || 'https://api.github.com').replace(/\/+$/, ''),
    },
    llm: {
      provedor,
      provedorNome: def.nome,
      apiKey,
      modelo,
      baseUrl,
      appUrl: String(env.LLM_APP_URL || env.APP_URL || '').trim(),
      timeoutMs: Math.max(10_000, Number(env.LLM_TIMEOUT_MS || 90_000)),
      maxTokens: inteiroEnv(env.CHAT_MAX_TOKENS, 1024, { min: 64, max: 8192 }),
      presetSolicitado,
      configurado: provedor === 'mock' ? true : Boolean(modelo && baseUrl && chaveOk),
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
    throw new Error(
      'Com LLM_PROVIDER=custom (ou LLM_PRESET=qwen-3.8-27b-uncensored), defina LLM_BASE_URL e LLM_MODEL.',
    );
  }
  if (config.dbUrl && !config.dbAuthToken && !config.dbUrl.startsWith('file:')) {
    throw new Error('TURSO_DATABASE_URL foi definida, mas TURSO_AUTH_TOKEN está vazia.');
  }

  return config;
}

export function infoPublicaLLM(config) {
  const llm = config.llm;
  const presetAtivo = determinarPresetAtivo(llm);
  const presets = PRESETS_MODELO.map((preset) => {
    const avaliacao = avaliarPreset(preset, llm);
    return {
      id: preset.id,
      nome: preset.nome,
      api: preset.api.formato,
      descricao: preset.descricao,
      disponivel: avaliacao.disponivel,
      motivo: avaliacao.motivo,
      ativo: presetAtivo.id === preset.id,
      ...(preset.requisitos ? { requisitos: preset.requisitos } : {}),
    };
  });
  return {
    provedor: llm.provedor,
    provedorNome: llm.provedorNome,
    modelo: llm.modelo,
    configurado: llm.configurado,
    modoSimulado: llm.modoSimulado,
    presetAtivo,
    presets,
  };
}
