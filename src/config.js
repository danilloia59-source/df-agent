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
// Modelo extra da Inferway na cadeia de fallback (mesma LLM_BASE_URL e
// LLM_API_KEY do custom, com cota própria). ID interno diferente do preset.
export const MODELO_INFERWAY_QWEN38 = 'inferway/qwen3.8-27b-uncensored';
export const ID_INFERWAY_QWEN38 = 'inferway-qwen3.8-27b-uncensored';
export const ROTULO_INFERWAY_QWEN38 = 'Inferway (qwen3.8-27b-uncensored)';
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
  if (preset.id === 'groq-gpt-oss-120b') {
    if (!llm.groq?.apiKey) {
      return { disponivel: false, motivo: 'falta a chave GROQ_API_KEY no servidor (não é preciso colar no chat)' };
    }
    return { disponivel: true, motivo: '' };
  }
  if (preset.id === 'openrouter-free') {
    if (!llm.openrouter?.apiKey) {
      return { disponivel: false, motivo: 'falta a chave OPENROUTER_API_KEY no servidor (não é preciso colar no chat)' };
    }
    return { disponivel: true, motivo: '' };
  }
  const mesmoModelo = llm.provedor === preset.provedor && llm.modelo === preset.api.modelo;
  if (!mesmoModelo) return { disponivel: false, motivo: MOTIVO_MODELO_INDISPONIVEL };
  if (!llm.configurado) return { disponivel: false, motivo: 'configure LLM_API_KEY para usar este modelo' };
  return { disponivel: true, motivo: '' };
}

// Preset que vale quando o Danilo não escolheu outro no seletor: o que vem das
// variáveis do servidor (no Render de hoje, o Qwen sem filtro da Inferway).
function presetPadrao(llm) {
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

function determinarPresetAtivo(llm, selecionadoId = '') {
  const padrao = presetPadrao(llm);
  const escolhido = String(selecionadoId || '').trim();
  if (escolhido && escolhido !== padrao.id) {
    const preset = PRESETS_MODELO.find((p) => p.id === escolhido);
    if (preset && avaliarPreset(preset, llm).disponivel) {
      return { id: preset.id, nome: preset.nome, disponivel: true, motivo: '', selecionado: true };
    }
  }
  return padrao;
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
    // Backup extra do código no Codeberg (API Gitea/Forgejo, sem git no servidor).
    codeberg: {
      token: String(env.CODEBERG_TOKEN || '').trim(),
      baseUrl: (String(env.CODEBERG_BASE_URL || 'https://codeberg.org').trim() || 'https://codeberg.org').replace(/\/+$/, ''),
      owner: String(env.CODEBERG_OWNER || 'danilloia59').trim() || 'danilloia59',
      repo: String(env.CODEBERG_REPO || 'df-agent').trim() || 'df-agent',
      branch: String(env.CODEBERG_BRANCH || 'main').trim() || 'main',
      autoStart: env.CODEBERG_AUTO_START !== '0',
      autoDelayMs: inteiroEnv(env.CODEBERG_AUTO_DELAY_MS, 1500, { min: 0, max: 60_000 }),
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
      // Chaves e modelos dos outros provedores gratuitos que o seletor do site
      // pode usar sem mexer no Render. Nunca vão para a interface.
      groq: {
        apiKey: String(env.GROQ_API_KEY || (provedor === 'groq' ? apiKey : '')).trim(),
        modelo:
          String(env.GROQ_MODEL || '').trim() || (provedor === 'groq' ? modelo : '') || PROVEDORES.groq.modeloPadrao,
        baseUrl: (provedor === 'groq' ? baseUrl : String(env.GROQ_BASE_URL || PROVEDORES.groq.baseUrl)).trim().replace(/\/+$/, ''),
      },
      openrouter: {
        apiKey: String(env.OPENROUTER_API_KEY || (provedor === 'openrouter' ? apiKey : '')).trim(),
        modelo:
          String(env.OPENROUTER_MODEL || '').trim() || (provedor === 'openrouter' ? modelo : '') || 'openrouter/free',
        baseUrl: (provedor === 'openrouter' ? baseUrl : String(env.OPENROUTER_BASE_URL || PROVEDORES.openrouter.baseUrl)).trim().replace(/\/+$/, ''),
      },
      // Conta 2 da Inferway (mesma LLM_BASE_URL, chave e modelo próprios;
      // LLM_MODEL_2 é opcional e usa o modelo atual quando não informado).
      inferway2: {
        apiKey: String(env.LLM_API_KEY_2 || '').trim(),
        modelo: String(env.LLM_MODEL_2 || '').trim() || modelo,
        baseUrl: (String(env.LLM_BASE_URL_2 || (provedor === 'custom' ? baseUrl : '')).trim()).replace(/\/+$/, ''),
      },
      // Malibu: reserva gratuita com ferramentas (GLM-5.3-Flash uncensored).
      malibu: {
        apiKey: String(env.MALIBU_API_KEY || '').trim(),
        modelo: String(env.MALIBU_MODEL || '').trim() || 'glm-5.3-flash-uncensored',
        baseUrl: (String(env.MALIBU_BASE_URL || 'https://api.malibu.tech/v1').trim() || 'https://api.malibu.tech/v1').replace(/\/+$/, ''),
      },
      // Reservas extras opcionais do GLM-5.3-Flash grátis. Sem a chave, são
      // ignoradas sem erro.
      nvidia: {
        apiKey: String(env.NVIDIA_API_KEY || env.NIM_API_KEY || '').trim(),
        modelo: String(env.NVIDIA_MODEL || '').trim() || 'zai-org/glm-5.3-flash',
        baseUrl: (String(env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').trim() || 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, ''),
      },
      cloudflare: {
        apiKey: String(env.CLOUDFLARE_API_KEY || '').trim(),
        accountId: String(env.CLOUDFLARE_ACCOUNT_ID || '').trim(),
        modelo: String(env.CLOUDFLARE_MODEL || '').trim() || '@cf/zai-org/glm-5.3-flash',
        baseUrl: (String(
          env.CLOUDFLARE_BASE_URL ||
            (String(env.CLOUDFLARE_ACCOUNT_ID || '').trim()
              ? `https://api.cloudflare.com/client/v4/accounts/${String(env.CLOUDFLARE_ACCOUNT_ID).trim()}/ai/v1`
              : ''),
        ).trim()).replace(/\/+$/, ''),
      },
      orcarouter: {
        apiKey: String(env.ORCAROUTER_API_KEY || '').trim(),
        modelo: String(env.ORCAROUTER_MODEL || '').trim() || 'z-ai/glm-5.3-flash-free',
        baseUrl: (String(env.ORCAROUTER_BASE_URL || 'https://api.orcarouter.ai/v1').trim() || 'https://api.orcarouter.ai/v1').replace(/\/+$/, ''),
      },
      // Teto de gasto: US$ 0,00 por padrão. Todos os provedores da cadeia são
      // gratuitos; nenhuma opção paga é incluída.
      gastoMaxUsd: Math.max(0, Number(env.GASTO_MAX_USD || 0) || 0),
      // Espera curta máxima quando o provedor informa Retry-After/tempo de reset.
      esperaMaxMs: inteiroEnv(env.CHAT_RETRY_MAX_MS, 60_000, { min: 0, max: 300_000 }),
      // Tempo padrão de "sem cota" quando o provedor diz limite diário sem hora.
      semCotaPadraoMs: inteiroEnv(env.CHAT_SEM_COTA_MIN, 360, { min: 1, max: 43_200 }) * 60_000,
      // Limites de tokens por minuto usados para controle preventivo de contexto.
      tpmGroq: inteiroEnv(env.CHAT_TPM_GROQ, 8000, { min: 1000, max: 10_000_000 }),
      tpmPadrao: inteiroEnv(env.CHAT_TPM_PADRAO, 24_000, { min: 1000, max: 10_000_000 }),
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

export function infoPublicaLLM(config, selecionadoId = '') {
  const llm = config.llm;
  const padrao = presetPadrao(llm);
  const presetAtivo = determinarPresetAtivo(llm, selecionadoId);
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
      padrao: padrao.id === preset.id,
      ...(preset.requisitos ? { requisitos: preset.requisitos } : {}),
    };
  });

  // O topo do seletor mostra o provedor e o modelo que estão em uso agora.
  let provedor = llm.provedor;
  let provedorNome = llm.provedorNome;
  let modelo = llm.modelo;
  let configurado = llm.configurado;
  if (!llm.modoSimulado) {
    if (presetAtivo.id === 'groq-gpt-oss-120b') {
      provedor = 'groq';
      provedorNome = PROVEDORES.groq.nome;
      modelo = llm.groq.modelo;
      configurado = Boolean(llm.groq.apiKey);
    } else if (presetAtivo.id === 'openrouter-free') {
      provedor = 'openrouter';
      provedorNome = PROVEDORES.openrouter.nome;
      modelo = llm.openrouter.modelo;
      configurado = Boolean(llm.openrouter.apiKey);
    }
  }

  return {
    provedor,
    provedorNome,
    modelo,
    configurado,
    modoSimulado: llm.modoSimulado,
    presetAtivo,
    presets,
    selecionado: Boolean(presetAtivo.selecionado),
    padrao: padrao.id,
    gastoMaxUsd: llm.gastoMaxUsd ?? 0,
  };
}

// Monta os provedores que o chat pode chamar: primeiro o escolhido (ou o
// padrão das variáveis do servidor) e depois os outros disponíveis, na ordem
// de fallback. Uso interno do servidor; contém chaves e não vai para o site.
export function opcoesRuntimeLLM(config, selecionadoId = '') {
  const llm = config.llm;
  const padrao = presetPadrao(llm);
  if (llm.modoSimulado) {
    return { ativoId: 'mock', opcoes: [{ id: 'mock', nome: 'Modo demonstração', provedorNome: 'Demonstração', mock: true, gratuito: true, custoUsd: 0 }] };
  }
  const ativo = determinarPresetAtivo(llm, selecionadoId);
  const base = {
    provedor: llm.provedor,
    provedorNome: llm.provedorNome,
    baseUrl: llm.baseUrl,
    modelo: llm.modelo,
    apiKey: llm.apiKey,
    appUrl: llm.appUrl,
    timeoutMs: llm.timeoutMs,
    maxTokens: llm.maxTokens,
  };
  const mapa = new Map();
  const gratuito = { gratuito: true, custoUsd: 0 };
  mapa.set(padrao.id, { ...base, ...gratuito, id: padrao.id, nome: padrao.nome });
  if (llm.provedor !== 'groq' && llm.groq?.apiKey) {
    mapa.set('groq-gpt-oss-120b', {
      id: 'groq-gpt-oss-120b',
      nome: 'Groq GPT-OSS 120B',
      provedor: 'groq',
      provedorNome: PROVEDORES.groq.nome,
      baseUrl: llm.groq.baseUrl,
      modelo: llm.groq.modelo,
      apiKey: llm.groq.apiKey,
      appUrl: llm.appUrl,
      timeoutMs: llm.timeoutMs,
      maxTokens: llm.maxTokens,
      ...gratuito,
    });
  }
  // Segundo modelo sem censura da Inferway: mesma base URL e mesma chave do
  // provedor custom atual, com cota própria (600 mil tokens/dia). Só entra
  // quando o custom é da Inferway (ou modelo Qwen uncensored) e ainda não é
  // esse mesmo modelo — se o qwen3.8 já é o escolhido, não repete o passo.
  const mesmoModeloQwen38 = (modelo) =>
    String(modelo || '').trim().toLowerCase() === MODELO_INFERWAY_QWEN38;
  const temQwen38NoMapa = [...mapa.values()].some((o) => mesmoModeloQwen38(o.modelo) && o.baseUrl === llm.baseUrl);
  if (
    llm.provedor === 'custom' &&
    llm.baseUrl &&
    llm.apiKey &&
    !mesmoModeloQwen38(llm.modelo) &&
    !temQwen38NoMapa &&
    (modeloPareceQwenUncensored(llm.modelo) || /inferway/i.test(llm.baseUrl))
  ) {
    mapa.set(ID_INFERWAY_QWEN38, {
      id: ID_INFERWAY_QWEN38,
      nome: 'Inferway Qwen 3.8 27B Uncensored',
      provedor: 'custom',
      provedorNome: 'Inferway',
      baseUrl: llm.baseUrl,
      modelo: MODELO_INFERWAY_QWEN38,
      apiKey: llm.apiKey,
      appUrl: llm.appUrl,
      timeoutMs: llm.timeoutMs,
      maxTokens: llm.maxTokens,
      rotulo: ROTULO_INFERWAY_QWEN38,
      ...gratuito,
    });
  }
  if (llm.provedor !== 'openrouter' && llm.openrouter?.apiKey) {
    mapa.set('openrouter-free', {
      id: 'openrouter-free',
      nome: 'OpenRouter Free',
      provedor: 'openrouter',
      provedorNome: PROVEDORES.openrouter.nome,
      baseUrl: llm.openrouter.baseUrl,
      modelo: llm.openrouter.modelo,
      apiKey: llm.openrouter.apiKey,
      appUrl: llm.appUrl,
      timeoutMs: llm.timeoutMs,
      maxTokens: llm.maxTokens,
      ...gratuito,
    });
  }
  // Conta 2 da Inferway: depois do OpenRouter, com chave própria (opcional).
  if (llm.inferway2?.apiKey && llm.inferway2?.baseUrl && llm.inferway2?.modelo) {
    mapa.set('inferway-conta2', {
      id: 'inferway-conta2',
      nome: 'Inferway conta 2',
      provedor: 'custom',
      provedorNome: 'Inferway',
      baseUrl: llm.inferway2.baseUrl,
      modelo: llm.inferway2.modelo,
      apiKey: llm.inferway2.apiKey,
      appUrl: llm.appUrl,
      timeoutMs: llm.timeoutMs,
      maxTokens: llm.maxTokens,
      rotulo: 'Inferway conta 2',
      ...gratuito,
    });
  }
  // Malibu (GLM-5.3-Flash uncensored): reserva gratuita com ferramentas.
  if (llm.malibu?.apiKey && llm.malibu?.baseUrl && llm.malibu?.modelo) {
    mapa.set('malibu-glm5', {
      id: 'malibu-glm5',
      nome: 'Malibu GLM-5.3-Flash',
      provedor: 'malibu',
      provedorNome: 'Malibu',
      baseUrl: llm.malibu.baseUrl,
      modelo: llm.malibu.modelo,
      apiKey: llm.malibu.apiKey,
      appUrl: llm.appUrl,
      timeoutMs: llm.timeoutMs,
      maxTokens: llm.maxTokens,
      rotulo: 'Malibu',
      ...gratuito,
    });
  }
  // Reservas extras opcionais do GLM-5.3-Flash grátis. Só entram com a chave.
  if (llm.nvidia?.apiKey && llm.nvidia?.baseUrl && llm.nvidia?.modelo) {
    mapa.set('nvidia-glm5', {
      id: 'nvidia-glm5',
      nome: 'NVIDIA NIM GLM-5.3-Flash',
      provedor: 'nvidia',
      provedorNome: 'NVIDIA NIM',
      baseUrl: llm.nvidia.baseUrl,
      modelo: llm.nvidia.modelo,
      apiKey: llm.nvidia.apiKey,
      appUrl: llm.appUrl,
      timeoutMs: llm.timeoutMs,
      maxTokens: llm.maxTokens,
      rotulo: 'NVIDIA NIM',
      ...gratuito,
    });
  }
  if (llm.cloudflare?.apiKey && llm.cloudflare?.baseUrl && llm.cloudflare?.modelo) {
    mapa.set('cloudflare-glm5', {
      id: 'cloudflare-glm5',
      nome: 'Cloudflare Workers AI GLM-5.3-Flash',
      provedor: 'cloudflare',
      provedorNome: 'Cloudflare Workers AI',
      baseUrl: llm.cloudflare.baseUrl,
      modelo: llm.cloudflare.modelo,
      apiKey: llm.cloudflare.apiKey,
      appUrl: llm.appUrl,
      timeoutMs: llm.timeoutMs,
      maxTokens: llm.maxTokens,
      rotulo: 'Cloudflare',
      ...gratuito,
    });
  }
  if (llm.orcarouter?.apiKey && llm.orcarouter?.baseUrl && llm.orcarouter?.modelo) {
    mapa.set('orcarouter-glm5', {
      id: 'orcarouter-glm5',
      nome: 'OrcaRouter GLM-5.3-Flash Free',
      provedor: 'orcarouter',
      provedorNome: 'OrcaRouter',
      baseUrl: llm.orcarouter.baseUrl,
      modelo: llm.orcarouter.modelo,
      apiKey: llm.orcarouter.apiKey,
      appUrl: llm.appUrl,
      timeoutMs: llm.timeoutMs,
      maxTokens: llm.maxTokens,
      rotulo: 'OrcaRouter',
      ...gratuito,
    });
  }
  const ativoId = mapa.has(ativo.id) ? ativo.id : padrao.id;
  const ordem = [
    ativoId,
    padrao.id,
    ID_INFERWAY_QWEN38,
    'groq-gpt-oss-120b',
    'openrouter-free',
    'inferway-conta2',
    'malibu-glm5',
    'nvidia-glm5',
    'cloudflare-glm5',
    'orcarouter-glm5',
  ];
  const vistos = new Set();
  const opcoes = [];
  for (const id of ordem) {
    if (!id || vistos.has(id) || !mapa.has(id)) continue;
    vistos.add(id);
    opcoes.push({ ...mapa.get(id), ativo: id === ativoId });
  }
  return { ativoId, opcoes };
}
