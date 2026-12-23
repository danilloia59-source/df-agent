import { randomUUID } from 'node:crypto';
import { ID_INFERWAY_QWEN38, infoPublicaLLM, opcoesRuntimeLLM } from './config.js';
import { diaDeHoje, estimarTokensMensagens, estimarTokensResposta, formatarHora } from './consumo.js';
import { analisarLimite, motivoDiagnostico } from './limites.js';

export class LLMError extends Error {
  constructor(message, { status = 0, detalhe = '', ...extras } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.detalhe = detalhe;
    Object.assign(this, extras);
  }
}

function mensagemDeErroHttp(status, detalhe, provedor) {
  const d = detalhe ? ` Detalhe do provedor: ${detalhe}` : '';
  if (status === 401 || status === 403) {
    return `O provedor ${provedor} recusou a chave do modelo (HTTP ${status}). Confira LLM_API_KEY e as permissões da chave.${d}`;
  }
  if (status === 404) {
    return `Modelo não encontrado no provedor (HTTP 404). Confira LLM_MODEL.${d}`;
  }
  if (status === 402) {
    return `O provedor informou falta de créditos (HTTP 402). Use um modelo gratuito ou adicione créditos.${d}`;
  }
  if (status === 429) {
    return `Limite de uso do provedor atingido (HTTP 429). Aguarde alguns instantes, troque de modelo ou configure outro provedor.${d}`;
  }
  if (status === 413) {
    return `O pedido ficou grande demais para o provedor do modelo (HTTP 413). Reduza CHAT_HISTORY_LIMIT, CHAT_MESSAGE_MAX_CHARS ou CHAT_CONTEXT_MAX_CHARS no servidor.${d}`;
  }
  if (status === 400) {
    const dica = /context|too long|too large|maximum|token/i.test(detalhe)
      ? ' O pedido pode ter passado do limite de contexto: reduza CHAT_HISTORY_LIMIT, CHAT_MESSAGE_MAX_CHARS, CHAT_CONTEXT_MAX_CHARS ou CHAT_MAX_TOKENS.'
      : '';
    return `O provedor recusou a requisição (HTTP 400).${dica}${d}`;
  }
  if (status >= 500) {
    return `O provedor do modelo está com problema ou sobrecarregado (HTTP ${status}). Tente de novo em instantes.${d}`;
  }
  return `Erro do provedor do modelo (HTTP ${status}).${d}`;
}

function normalizarConteudo(conteudo) {
  if (conteudo == null) return '';
  if (typeof conteudo === 'string') return conteudo;
  if (Array.isArray(conteudo)) {
    return conteudo
      .map((parte) => {
        if (typeof parte === 'string') return parte;
        if (parte && typeof parte.text === 'string') return parte.text;
        return '';
      })
      .join('');
  }
  return String(conteudo);
}

function normalizarResposta(dados) {
  const escolha = dados?.choices?.[0];
  const msg = escolha?.message || {};
  const chamadas = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  return {
    content: normalizarConteudo(msg.content),
    toolCalls: chamadas
      .filter((c) => c?.function?.name)
      .map((c) => {
        let args = c.function.arguments;
        if (typeof args !== 'string') args = JSON.stringify(args ?? {});
        return { id: String(c.id || `call_${randomUUID()}`), name: String(c.function.name), arguments: args };
      }),
    modeloUsado: dados?.model || '',
  };
}

function limparDetalhe(texto, apiKey) {
  let t = String(texto || '').replace(/\s+/g, ' ').trim();
  if (apiKey) t = t.split(apiKey).join('[chave]');
  return t.slice(0, 400);
}

// ------------------------------------------------------------------ mock
// Provedor de demonstração: não chama nenhum modelo. Serve para testar a
// interface e o fluxo de ferramentas sem chave de API. A interface avisa
// claramente que é modo demonstração.

function chamadaFerramenta(nome, args, contador = 1) {
  return {
    content: '',
    toolCalls: [
      {
        id: `mock_${Date.now()}_${contador}`,
        name: nome,
        arguments: JSON.stringify(args),
      },
    ],
    modeloUsado: 'df-agent-demo',
  };
}

function textoMock(content) {
  return { content, toolCalls: [], modeloUsado: 'df-agent-demo' };
}

async function mockChat({ messages }) {
  const ultima = messages[messages.length - 1];
  if (!ultima) return textoMock('Olá! Sou o DF Agent em modo demonstração.');

  if (ultima.role === 'tool') {
    const saida = String(ultima.content || '');
    if (/agente do PC está offline/i.test(saida)) {
      return textoMock(
        'O agente do PC está offline. Nada foi executado e não criei card de confirmação. Inicie o DF Agent no Windows e peça de novo.',
      );
    }
    if (/aguardando confirmação/i.test(saida)) {
      return textoMock(
        'Deixei essa ação aguardando a sua confirmação. Confira o card logo abaixo e clique em **Confirmar** ou **Recusar**.',
      );
    }
    if (/^ERRO/i.test(saida)) {
      return textoMock(`Não consegui concluir a ação.\n\n${saida.slice(0, 1200)}`);
    }
    return textoMock(`Ação concluída. Resultado:\n\n\`\`\`\n${saida.slice(0, 1500) || '(sem saída)'}\n\`\`\``);
  }

  if (ultima.role !== 'user') return textoMock('Certo.');
  const texto = String(ultima.content || '').trim();

  // Pedido de resumo automático
  if (/^Resuma a conversa abaixo/i.test(texto)) {
    return textoMock(
      '- O Danilo conversou com o DF Agent no modo demonstração.\n- Nenhuma informação durável foi extraída automaticamente neste modo.\n- Configure uma chave de modelo real para resumos inteligentes.',
    );
  }

  // Nota interna depois de confirmar/recusar ação
  if (/^\[Evento interno do sistema/i.test(texto)) {
    if (/Status: recusada/i.test(texto)) return textoMock('Tudo bem, não executei nada. Se quiser, posso tentar de outra forma.');
    if (/Status: falhou/i.test(texto)) {
      const erro = (texto.match(/Erro: ([\s\S]*)$/) || [])[1] || 'erro desconhecido';
      return textoMock(`A ação falhou: ${erro.slice(0, 800)}`);
    }
    const resultado = (texto.match(/Resultado: ([\s\S]*?)\n\nResponda/) || [])[1] || '';
    return textoMock(`Ação executada. Resultado:\n\n\`\`\`\n${resultado.slice(0, 1500) || '(sem saída)'}\n\`\`\``);
  }

  // Lembrar fato / preferência / decisão
  const mMemoria = texto.match(/^(?:lembre(?:-se)?|lembra|memorize|guarde)\s+(?:que\s+|isto:\s*|isso:\s*)?(.+)$/is);
  if (mMemoria && mMemoria[1].trim().length > 2) {
    const conteudo = mMemoria[1].trim().slice(0, 1500);
    const tipo = /\b(prefiro|prefere|gosto|não gosto|nao gosto|quero que)\b/i.test(conteudo)
      ? 'preferencia'
      : /\b(decidi|decidimos|vou usar|ficou combinado)\b/i.test(conteudo)
        ? 'decisao'
        : 'fato';
    return chamadaFerramenta('salvar_memoria', { tipo, conteudo });
  }

  // Listar arquivos
  if (/\b(liste|listar|mostre|mostrar|ver)\b[^.!?]*\barquivos?\b/i.test(texto)) {
    const m = texto.match(/\b(?:na|da|em)\s+(?:pasta|diret[oó]rio)\s+["'`]?([^\s"'`]+)/i);
    return chamadaFerramenta('listar_arquivos', { caminho: m ? m[1] : '.' });
  }

  // Apagar arquivo (vai pedir confirmação)
  const mApagar = texto.match(/\b(?:apague|apagar|exclua|excluir|delete|deletar)\s+(?:o\s+)?arquivo\s+["'`]?([^\s"'`]+)/i);
  if (mApagar) {
    return chamadaFerramenta('apagar_arquivo', { caminho: mApagar[1] });
  }

  // Criar arquivo
  const mCriar = texto.match(
    /\b(?:crie|criar|escreva|escrever)\s+(?:o\s+)?arquivo\s+["'`]?([^\s"'`]+)\s+(?:com|conte[uú]do)\s+["'`]?(.+?)[`"']?$/is,
  );
  if (mCriar) {
    return chamadaFerramenta('escrever_arquivo', { caminho: mCriar[1], conteudo: mCriar[2].trim() });
  }

  // Ler arquivo
  const mLer = texto.match(/\b(?:leia|ler|mostre|mostrar)\s+(?:o\s+)?arquivo\s+["'`]?([^\s"'`]+)/i);
  if (mLer) {
    return chamadaFerramenta('ler_arquivo', { caminho: mLer[1] });
  }

  if (/^(oi|olá|ola|bom dia|boa tarde|boa noite)\b/i.test(texto)) {
    return textoMock(
      'Olá, Danilo! Estou em **modo demonstração**, sem um modelo de IA real conectado. Mesmo assim, dá para testar a interface e algumas ferramentas:\n\n- "lembre que eu prefiro respostas curtas"\n- "liste os arquivos"\n- "crie o arquivo teste.txt com olá mundo"\n- "apague o arquivo teste.txt"\n\nPara conversar de verdade, configure `LLM_API_KEY` no servidor.',
    );
  }

  return textoMock(
    'Estou em **modo demonstração** (sem modelo real configurado). Não consigo conversar de verdade ainda.\n\nPara ativar o cérebro, defina `LLM_API_KEY` (e, se quiser, `LLM_MODEL`) no arquivo `.env` ou nas variáveis do servidor. Enquanto isso, posso testar:\n\n- "lembre que eu prefiro respostas curtas"\n- "liste os arquivos"\n- "crie o arquivo teste.txt com olá mundo"\n- "apague o arquivo teste.txt"',
  );
}

// Erros do pedido (mensagem grande demais no 400/413) e recusas do modelo não
// devem trocar de provedor: o próximo também recusaria, e a troca só esconderia
// o problema real. Limite/cota (429 ou mensagem de cota), timeout, rede, 5xx e
// problemas de chave/créditos/modelo do provedor podem cair para o próximo.
const PADRAO_RECUSA_MODELO =
  /\b(refus\w*|content[\s_-]?policy|policy[\s_-]?violation|safety|moderation|content[\s_-]?filter|blocked by|prohibited|not allowed|violates? (our )?(usage|content) polic)/i;
const PADRAO_PEDIDO_GRANDE =
  /context[\s_-]?length|maximum context|context window|too long|too large|payload too large|request entity too large|reduce the length|message size/i;

export function deveTentarProximo(erro) {
  const status = Number(erro?.status || 0);
  const detalhe = String(erro?.detalhe || '');
  if (status === 400 || status === 413) return false;
  if (PADRAO_PEDIDO_GRANDE.test(detalhe)) return false;
  if (PADRAO_RECUSA_MODELO.test(detalhe)) return false;
  if (status >= 400 && status < 500) {
    return [401, 402, 403, 404, 408, 409, 429].includes(status);
  }
  // 5xx do provedor e status 0 (timeout, sem conexão, resposta inválida).
  return true;
}

// Nome curto do provedor para o aviso no chat (ex.: Inferway, Groq, OpenRouter).
function nomeCurtoOpcao(op) {
  if (op.rotulo) return op.rotulo;
  if (op.provedor === 'groq') return 'Groq';
  if (op.provedor === 'openrouter') return 'OpenRouter';
  if (op.provedor === 'gemini') return 'Gemini';
  if (op.provedor === 'custom') {
    try {
      const hostname = new URL(op.baseUrl).hostname;
      const local = /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) || hostname === 'localhost' || !hostname.includes('.');
      if (!local) {
        const host = hostname.replace(/^api\./i, '').split('.')[0];
        if (host) return host.charAt(0).toUpperCase() + host.slice(1);
      }
    } catch {
      // baseUrl inválida: cai no nome abaixo
    }
    // Sem domínio (ex.: servidor local de teste), usa o nome conhecido do preset.
    if (/qwen.*uncensored|uncensored.*qwen/i.test(String(op.modelo || '')) || /qwen/i.test(String(op.nome || ''))) {
      return 'Inferway';
    }
    return 'provedor atual';
  }
  return op.provedorNome || op.nome || 'provedor';
}

function artigoDo(nome) {
  return /openrouter|gemini/i.test(String(nome || '')) ? 'do' : 'da';
}

function noProvedor(nome) {
  return /openrouter|gemini/i.test(String(nome || '')) ? `no ${nome}` : `na ${nome}`;
}

// Frase curta do motivo da troca, para a linha de aviso no chat.
function motivoCurto(erro, deCurto) {
  const status = Number(erro?.status || 0);
  const msg = String(erro?.message || '');
  const detalhe = String(erro?.detalhe || '');
  if (status === 429 || /quota|rate[\s_-]?limit|limite (de uso|di[aá]rio)|daily limit|tokens? per day|too many requests|esgotad/i.test(detalhe)) {
    return `Limite ${artigoDo(deCurto)} ${deCurto} atingido`;
  }
  if (status >= 500) return `${deCurto} está com problema`;
  if (status === 401 || status === 403) return `Chave ${artigoDo(deCurto)} ${deCurto} recusada`;
  if (status === 402) return `Sem créditos ${noProvedor(deCurto)}`;
  if (status === 404) return `Modelo não encontrado ${noProvedor(deCurto)}`;
  if (/demorou demais/i.test(msg)) return `${deCurto} demorou demais para responder`;
  if (/não consegui falar/i.test(msg)) return `Sem conexão ${artigoDo(deCurto)} ${deCurto}`;
  return `${deCurto} falhou agora`;
}

// Traduz a falha do provedor para uma frase curta e simples (sem detalhe técnico).
function motivoSimples(erro) {
  const status = Number(erro?.status || 0);
  if (status === 429) return 'limite de uso atingido';
  if (status === 401 || status === 403) return 'chave recusada pelo provedor';
  if (status === 402) return 'sem créditos no provedor';
  if (status === 404) return 'modelo não encontrado no provedor';
  if (status >= 500) return 'provedor com problema ou sobrecarregado';
  const msg = String(erro?.message || '');
  if (/demorou demais/i.test(msg)) return 'o provedor demorou demais para responder';
  if (/não consegui falar/i.test(msg)) return 'sem conexão com o provedor';
  return 'erro no provedor';
}

// (o bloco de provedores fica no fim do arquivo)

// ------------------------------------------------------------ provedores

function chaveOp(op) {
  return `${op.id}|${op.provedor}|${op.baseUrl || ''}|${op.modelo || ''}`;
}

function nomeDiagnostico(op) {
  if (op.id === ID_INFERWAY_QWEN38) return 'Inferway qwen3.8';
  if (op.id === 'inferway-conta2') return 'Inferway conta 2';
  if (op.id === 'inferway-conta3') return 'Inferway conta 3';
  if (op.provedor === 'custom') {
    if (/qwen4/i.test(String(op.modelo || ''))) return 'Inferway qwen4';
    return nomeCurtoOpcao(op);
  }
  if (op.provedor === 'groq') return 'Groq';
  if (op.provedor === 'openrouter') return 'OpenRouter';
  if (op.provedor === 'malibu') return 'Malibu';
  if (op.provedor === 'nvidia') return 'NVIDIA NIM';
  if (op.provedor === 'cloudflare') return 'Cloudflare';
  if (op.provedor === 'orcarouter') return 'OrcaRouter';
  return nomeCurtoOpcao(op);
}

function esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

// A cota diária gratuita da Inferway (e de outros provedores) volta às 00:00
// UTC, ou seja, 21:00 de Brasília. Usado para segurar "sem créditos" até lá.
function proximaMeiaNoiteUtc(agora = Date.now()) {
  const d = new Date(agora);
  d.setUTCHours(24, 0, 0, 0);
  return d.getTime();
}

// Provedor que não volta em segundos (chave recusada, sem créditos, modelo
// inexistente ou timeout): devolve { ate, motivo } para tirá-lo da fila por um
// tempo e não repetir a mesma chamada a cada mensagem ou passo da tarefa.
function bloqueioParaErro(erro, { agora = Date.now(), falhaMs = 0, timeoutMs = 0 } = {}) {
  const status = Number(erro?.status || 0);
  const msg = String(erro?.message || '');
  const analise = erro?.analise || {};
  if (status === 401 || status === 403) {
    if (!falhaMs) return null;
    return { ate: agora + falhaMs, motivo: 'chave recusada' };
  }
  if (status === 402) {
    const reset = Number(analise.resetEm || 0);
    return { ate: reset > agora ? reset : proximaMeiaNoiteUtc(agora), motivo: 'sem créditos' };
  }
  if (status === 404) {
    if (!falhaMs) return null;
    return { ate: agora + falhaMs, motivo: 'modelo não encontrado' };
  }
  if (status === 0 && /demorou demais/i.test(msg)) {
    if (!timeoutMs) return null;
    return { ate: agora + timeoutMs, motivo: 'sem resposta a tempo' };
  }
  return null;
}

export function criarLLM(config, { store = null, logger = null } = {}) {
  const llm = config.llm;
  const info = infoPublicaLLM(config);
  // Preset escolhido no seletor do site (salvo no banco em "ajustes").
  // undefined = ainda não lido do banco; '' = usar o padrão das variáveis.
  let selecionadoId;
  // Provedores marcados como "sem cota" até o horário de reset.
  const semCota = new Map();
  // Provedores em espera depois de chave recusada, sem créditos, modelo
  // inexistente ou timeout (chave -> { ate, motivo, status }).
  const bloqueado = new Map();
  // Uso de tokens no último minuto, por provedor/modelo (decisões de TPM).
  const usoMinuto = new Map();
  // Último resultado de cada provedor (para o diagnóstico).
  const ultimoResultado = new Map();

  async function lerSelecionado() {
    if (selecionadoId !== undefined) return selecionadoId;
    try {
      const linha = store ? await store.obterAjuste('modelo_preset') : null;
      selecionadoId = linha?.valor || '';
    } catch {
      selecionadoId = '';
    }
    return selecionadoId;
  }

  async function infoAtual() {
    return infoPublicaLLM(config, await lerSelecionado());
  }

  // Escolhe um preset disponível e salva no banco. Vale para as próximas mensagens.
  async function definirModelo(id) {
    const alvo = String(id || '').trim();
    const base = infoPublicaLLM(config, '');
    if (llm.modoSimulado) {
      if (alvo !== 'mock') {
        const erro = new Error('No modo demonstração não existe outro modelo para escolher.');
        erro.status = 400;
        throw erro;
      }
      selecionadoId = '';
      return infoAtual();
    }
    if (alvo === 'personalizado') {
      selecionadoId = '';
      if (store) await store.definirAjuste('modelo_preset', '');
      return infoAtual();
    }
    const preset = base.presets.find((p) => p.id === alvo);
    if (!preset) {
      const erro = new Error('Modelo desconhecido. Escolha uma das opções do seletor.');
      erro.status = 400;
      throw erro;
    }
    if (!preset.disponivel) {
      const erro = new Error(`${preset.nome} não está disponível no servidor: ${preset.motivo || 'falta configuração'}.`);
      erro.status = 400;
      throw erro;
    }
    selecionadoId = preset.id;
    if (store) await store.definirAjuste('modelo_preset', preset.id);
    return infoAtual();
  }

  function log(msg) {
    try {
      logger?.log?.(msg);
    } catch {
      // logger é opcional; nunca derruba a chamada
    }
  }

  function logFalha(op, erro) {
    const status = Number(erro?.status || 0);
    const marca = `${op.provedor}/${op.modelo || op.nome}`;
    log(`[llm] ${marca} falhou${status ? ` HTTP ${status}` : ''} (${motivoSimples(erro)})`);
  }

  function registrarUso(op, tokensPedido, tokensResposta) {
    const chave = chaveOp(op);
    const agora = Date.now();
    const lista = usoMinuto.get(chave) || [];
    lista.push({ ts: agora, tokens: Math.max(0, Number(tokensPedido || 0) + Number(tokensResposta || 0)) });
    while (lista.length && agora - lista[0].ts > 60_000) lista.shift();
    usoMinuto.set(chave, lista);
    if (store?.registrarConsumo) {
      store
        .registrarConsumo({
          provedor: op.provedor,
          modelo: op.modelo || op.nome,
          tokensPedido,
          tokensResposta,
          chamadas: 1,
          ts: agora,
        })
        .catch(() => {});
    }
  }

  function tokensNoMinuto(chave) {
    const agora = Date.now();
    const lista = (usoMinuto.get(chave) || []).filter((x) => agora - x.ts <= 60_000);
    usoMinuto.set(chave, lista);
    return lista.reduce((s, x) => s + Number(x.tokens || 0), 0);
  }

  async function orcamentoAtual() {
    const { opcoes } = opcoesRuntimeLLM(config, await lerSelecionado());
    const op = opcoes[0];
    if (!op || op.mock) return null;
    const tpm = llm.tpmPadrao;
    const usado = tokensNoMinuto(chaveOp(op));
    return {
      opId: op.id,
      provedor: op.provedor,
      modelo: op.modelo || '',
      tpm,
      usado,
      restante: Math.max(0, tpm - usado),
    };
  }

  async function resumoConsumo() {
    const dia = diaDeHoje();
    let linhas = [];
    try {
      if (store?.listarConsumoDia) linhas = await store.listarConsumoDia(dia);
    } catch {
      linhas = [];
    }
    const porProvedor = linhas.map((l) => {
      const tokensPedido = Number(l.tokens_pedido || 0);
      const tokensResposta = Number(l.tokens_resposta || 0);
      return {
        provedor: l.provedor,
        modelo: l.modelo,
        chamadas: Number(l.chamadas || 0),
        tokensPedido,
        tokensResposta,
        tokensTotal: tokensPedido + tokensResposta,
      };
    });
    const total = porProvedor.reduce(
      (acc, p) => {
        acc.chamadas += p.chamadas;
        acc.tokensPedido += p.tokensPedido;
        acc.tokensResposta += p.tokensResposta;
        acc.tokensTotal += p.tokensTotal;
        return acc;
      },
      { chamadas: 0, tokensPedido: 0, tokensResposta: 0, tokensTotal: 0 },
    );
    return { dia, total, porProvedor, estimativa: 'caracteres/4' };
  }

  async function diagnostico() {
    const { opcoes } = opcoesRuntimeLLM(config, await lerSelecionado());
    const agora = Date.now();
    const vistos = new Set();
    const provedores = [];
    for (const op of opcoes) {
      const chave = chaveOp(op);
      vistos.add(op.provedor + '|' + (op.modelo || ''));
      const cd = semCota.get(chave);
      const bl = bloqueado.get(chave);
      const blAtivo = bl && bl.ate > agora ? bl : null;
      const ult = ultimoResultado.get(chave);
      let estado = 'disponivel';
      let motivo = '';
      if (!op.mock && !op.apiKey) {
        estado = 'sem_chave';
        motivo = 'sem chave';
      } else if (cd && cd.ate > agora) {
        estado = 'sem_cota';
        motivo = motivoDiagnostico({ ...(cd.erro || {}), semCotaAte: cd.ate }, { agora });
      } else if (blAtivo) {
        estado = 'falhou';
        motivo = blAtivo.motivo;
      } else if (ult && ult.ok === false) {
        estado = 'falhou';
        motivo = ult.motivo || 'falhou agora';
      } else if (ult && ult.ok) {
        estado = 'respondeu';
      }
      provedores.push({
        id: op.id,
        nome: op.nome,
        provedor: op.provedor,
        modelo: op.modelo || '',
        estado,
        motivo,
        semCotaAte: cd && cd.ate > agora ? cd.ate : null,
        bloqueadoAte: blAtivo ? blAtivo.ate : null,
        ultimoUsoEm: ult?.ts || null,
        gratuito: op.gratuito !== false,
      });
    }
    // Provedores configuráveis que ficaram sem chave (aparecem como "sem chave").
    const opcionais = [
      ['inferway-conta2', 'Inferway conta 2', 'custom', llm.inferway2?.apiKey],
      ['inferway-conta3', 'Inferway conta 3', 'custom', llm.inferway3?.apiKey],
      ['malibu-glm5', 'Malibu', 'malibu', llm.malibu?.apiKey],
      ['nvidia-glm5', 'NVIDIA NIM', 'nvidia', llm.nvidia?.apiKey],
      ['cloudflare-glm5', 'Cloudflare Workers AI', 'cloudflare', llm.cloudflare?.apiKey && llm.cloudflare?.baseUrl],
      ['orcarouter-glm5', 'OrcaRouter', 'orcarouter', llm.orcarouter?.apiKey],
    ];
    for (const [id, nome, provedor, chave] of opcionais) {
      if (chave) continue;
      if (provedores.some((p) => p.id === id)) continue;
      provedores.push({
        id,
        nome,
        provedor,
        modelo: id === 'inferway-conta3' ? llm.inferway3?.modelo || '' : '',
        estado: 'sem_chave',
        motivo: 'sem chave',
        semCotaAte: null,
        ultimoUsoEm: null,
        gratuito: true,
      });
    }
    return {
      provedores,
      gasto: { tetoUsd: llm.gastoMaxUsd ?? 0, gastoUsd: 0 },
      consumo: await resumoConsumo(),
    };
  }

  // Remove do detalhe de erro todas as chaves conhecidas (não só a do
  // provedor chamado): um provedor pode ecoar a chave de outro na mensagem.
  function limparDetalheProvedor(texto, op) {
    let t = limparDetalhe(texto, op.apiKey);
    const chaves = [
      llm.apiKey,
      llm.inferway2?.apiKey,
      llm.inferway3?.apiKey,
      llm.malibu?.apiKey,
      llm.nvidia?.apiKey,
      llm.cloudflare?.apiKey,
      llm.orcarouter?.apiKey,
    ];
    for (const chave of chaves) {
      if (chave) t = t.split(chave).join('[chave]');
    }
    return t;
  }

  async function chamarUmaVez(op, payload, timeoutMs) {
    if (!op.baseUrl || !op.modelo) {
      throw new LLMError(
        'O modelo de IA ainda não está configurado no servidor. Defina LLM_API_KEY (e LLM_MODEL, se necessário) e reinicie.',
      );
    }
    const url = `${op.baseUrl}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (op.apiKey) headers.Authorization = `Bearer ${op.apiKey}`;
    if (op.provedor === 'openrouter') {
      headers['HTTP-Referer'] = op.appUrl || llm.appUrl || 'https://df-agent.local';
      headers['X-Title'] = 'DF Agent';
    } else if (op.provedor === 'cloudflare') {
      // Workers AI aceita a chave no Authorization (compatível com OpenAI).
      headers.Authorization = `Bearer ${op.apiKey}`;
    }

    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(), timeoutMs || op.timeoutMs || llm.timeoutMs);
    let resposta;
    try {
      resposta = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controle.signal,
      });
    } catch (erro) {
      clearTimeout(timer);
      const foiTimeout = erro?.name === 'AbortError';
      const msg = foiTimeout
        ? 'O provedor do modelo demorou demais para responder. Tente de novo ou use um modelo mais rápido.'
        : 'Não consegui falar com o provedor do modelo. Verifique a conexão do servidor com a internet.';
      throw new LLMError(msg);
    }

    let corpoTexto = '';
    try {
      corpoTexto = await resposta.text();
    } catch {
      corpoTexto = '';
    }
    clearTimeout(timer);

    if (resposta.ok) {
      let dados;
      try {
        dados = JSON.parse(corpoTexto);
      } catch {
        throw new LLMError('O provedor do modelo devolveu uma resposta inválida (não é JSON).');
      }
      if (!Array.isArray(dados?.choices) || !dados.choices.length) {
        const detalhe = limparDetalheProvedor(dados?.error?.message || corpoTexto, op);
        throw new LLMError(`O provedor do modelo não devolveu resposta.${detalhe ? ` Detalhe: ${detalhe}` : ''}`, {
          detalhe,
          vazia: true,
        });
      }
      const escolha = dados.choices[0];
      const normal = normalizarResposta(dados);
      if (!normal.content.trim() && !normal.toolCalls.length) {
        throw new LLMError('O provedor do modelo devolveu uma resposta vazia.', {
          detalhe: 'resposta vazia',
          vazia: true,
        });
      }
      const finishReason = String(escolha?.finish_reason || '');
      return {
        ...normal,
        finishReason,
        truncada: finishReason === 'length',
      };
    }

    let detalhe = '';
    try {
      const json = JSON.parse(corpoTexto);
      detalhe = json?.error?.message || json?.message || json?.detail || corpoTexto;
    } catch {
      detalhe = corpoTexto;
    }
    detalhe = limparDetalheProvedor(detalhe, op);

    const analise = analisarLimite({
      status: resposta.status,
      headers: resposta.headers,
      detalhe,
      tetoMs: llm.esperaMaxMs,
      cooldownPadraoMs: llm.semCotaPadraoMs,
    });
    let msgErro = mensagemDeErroHttp(resposta.status, detalhe, op.provedorNome);
    if (op.id === 'inferway-conta2' && (resposta.status === 401 || resposta.status === 403)) {
      msgErro += ' Confira se LLM_API_KEY_2 é a chave da Inferway (não a chave antiga do OpenRouter).';
    }
    if (op.id === 'inferway-conta3' && (resposta.status === 401 || resposta.status === 403)) {
      msgErro += ' Confira se LLM_API_KEY_3 é a chave da Inferway.';
    }
    const erro = new LLMError(msgErro, {
      status: resposta.status,
      detalhe,
      analise,
    });
    erro.analise = analise;
    erro.esperaMs = analise.esperaMs;
    erro.resetEm = analise.resetEm;
    throw erro;
  }

  async function chat({ messages, tools = [], temperature = 0.4, timeoutMs, maxTokens } = {}) {
    const { opcoes } = opcoesRuntimeLLM(config, await lerSelecionado());
    if (opcoes.length === 1 && opcoes[0].mock) {
      return mockChat({ messages, tools });
    }
    // Teto de gasto: só provedores gratuitos entram na chamada.
    const teto = Number(llm.gastoMaxUsd ?? 0);
    const elegiveis = opcoes.filter((op) => {
      if (op.gratuito === false) return false;
      if (Number(op.custoUsd || 0) > teto) return false;
      return true;
    });
    if (!elegiveis.length) {
      throw new LLMError('Nenhum provedor gratuito está disponível com o teto de gasto US$ 0,00.');
    }

    const diagnosticos = new Map();
    let primeiroErro = null;
    let ultimoErro = null;
    let ultimoNome = '';

    for (let i = 0; i < elegiveis.length; i++) {
      const op = elegiveis[i];
      const chave = chaveOp(op);
      const ehUltimo = i === elegiveis.length - 1;
      const agora = Date.now();
      const cd = semCota.get(chave);
      if (cd && cd.ate > agora) {
        const erroSkip = new LLMError(`Sem cota até ${formatarHora(cd.ate)}.`, {
          status: 429,
          detalhe: cd.erro?.detalhe || 'limite diário',
        });
        erroSkip.semCotaAte = cd.ate;
        erroSkip.analise = { limiteDiario: true, resetEm: cd.ate, esperaMs: cd.ate - agora };
        diagnosticos.set(chave, { op, erro: erroSkip });
        if (!primeiroErro) primeiroErro = erroSkip;
        ultimoErro = erroSkip;
        ultimoNome = op.nome;
        log(`[llm] ${op.provedor}/${op.modelo} pulado: sem cota até ${formatarHora(cd.ate)}`);
        continue;
      }
      const bl = bloqueado.get(chave);
      if (bl && bl.ate > agora) {
        const erroSkip = new LLMError(
          bl.status === 402
            ? `Sem créditos no provedor até ${formatarHora(bl.ate)}.`
            : `Provedor indisponível (${bl.motivo}) até ${formatarHora(bl.ate)}.`,
          { status: bl.status || 429, detalhe: bl.motivo, bloqueado: true, motivo: bl.motivo },
        );
        erroSkip.semCotaAte = bl.ate;
        diagnosticos.set(chave, { op, erro: erroSkip });
        if (!primeiroErro) primeiroErro = erroSkip;
        ultimoErro = erroSkip;
        ultimoNome = op.nome;
        log(`[llm] ${op.provedor}/${op.modelo} pulado: ${bl.motivo} até ${formatarHora(bl.ate)}`);
        continue;
      }

      const payload = { model: op.modelo, messages, stream: false };
      if (Number.isFinite(temperature)) payload.temperature = temperature;
      if (tools.length) {
        payload.tools = tools;
        payload.tool_choice = 'auto';
      }
      const limiteTokens = Number.isFinite(maxTokens) ? maxTokens : op.maxTokens ?? llm.maxTokens;
      if (Number.isFinite(limiteTokens)) payload.max_tokens = limiteTokens;

      let respostaOp = null;
      let erroOp = null;
      let tentativas = 0;
      let esperouCurto = false;
      const maxTentativas = ehUltimo ? 2 : 1;

      while (true) {
        const tokensPedido = estimarTokensMensagens(payload.messages, payload.tools || []);
        try {
          const resposta = await chamarUmaVez(op, payload, timeoutMs);
          tentativas++;
          registrarUso(op, tokensPedido, estimarTokensResposta(resposta));
          ultimoResultado.set(chave, { ok: true, ts: Date.now(), motivo: '' });
          respostaOp = resposta;
          erroOp = null;
          break;
        } catch (erro) {
          tentativas++;
          if (erro?.name !== 'LLMError') throw erro;
          // Chamada que falhou não gastou tokens no provedor; conta só a chamada.
          registrarUso(op, 0, 0);
          erroOp = erro;
          const motivo = motivoDiagnostico(erro, { agora: Date.now() });
          ultimoResultado.set(chave, { ok: false, ts: Date.now(), motivo });
          logFalha(op, erro);

          const analise = erro.analise || {};
          const limiteLongo =
            (erro.status === 429 || erro.status === 503) &&
            (analise.limiteDiario || analise.resetEm || (analise.esperaMs || 0) > llm.esperaMaxMs);
          if (limiteLongo) {
            const ate =
              analise.resetEm ||
              Date.now() + ((analise.esperaMs || 0) > llm.esperaMaxMs ? analise.esperaMs : llm.semCotaPadraoMs);
            semCota.set(chave, { ate, erro });
            erro.semCotaAte = ate;
          }

          // Erro do pedido (400/413, mensagem grande) ou recusa do modelo não
          // trocam de provedor: mostra o erro original.
          if (!deveTentarProximo(erro)) {
            diagnosticos.set(chave, { op, erro });
            if (!primeiroErro) primeiroErro = erro;
            ultimoErro = erro;
            throw erro;
          }

          // Chave recusada, sem créditos, modelo inexistente ou timeout: tira o
          // provedor da fila por um tempo (até o reset diário no 402; alguns
          // minutos no timeout; horas em chave/modelo) para não repetir a mesma
          // chamada inútil a cada passo nem esperar o mesmo timeout de novo.
          const bloqueio = bloqueioParaErro(erro, {
            agora: Date.now(),
            falhaMs: llm.bloqueioFalhaMs,
            timeoutMs: llm.bloqueioTimeoutMs,
          });
          if (bloqueio && bloqueio.ate > Date.now()) {
            bloqueado.set(chave, { ...bloqueio, status: Number(erro.status || 0) });
            log(`[llm] ${op.provedor}/${op.modelo} em espera até ${formatarHora(bloqueio.ate)} (${bloqueio.motivo})`);
          }

          // Espera curta informada pelo provedor (Retry-After / "try again in 2s"):
          // espera e tenta de novo o mesmo provedor uma vez antes de trocar.
          if (
            !esperouCurto &&
            !erro.vazia &&
            (erro.status === 429 || erro.status === 503) &&
            !analise.limiteDiario &&
            analise.esperaMs > 0 &&
            analise.esperaMs <= llm.esperaMaxMs
          ) {
            esperouCurto = true;
            log(`[llm] ${op.provedor}/${op.modelo} pediu espera curta; aguardando antes de tentar de novo`);
            await esperar(analise.esperaMs);
            continue;
          }

          // Resposta vazia: tenta de novo o mesmo provedor uma vez.
          if (erro.vazia && tentativas < 2) {
            await esperar(250);
            continue;
          }

          // Falha passageira de rede: tenta de novo uma vez.
          if (
            erro.status === 0 &&
            !erro.vazia &&
            !/demorou demais/i.test(String(erro.message || '')) &&
            tentativas < maxTentativas + 1
          ) {
            await esperar(800);
            continue;
          }

          // Último provedor: mantém as duas tentativas para 429/5xx passageiros
          // quando o provedor não informou um reset longo.
          const transitorio = [429, 500, 502, 503, 504].includes(erro.status);
          if (
            ehUltimo &&
            transitorio &&
            tentativas < maxTentativas &&
            !analise.resetInformado &&
            !((analise.esperaMs || 0) > llm.esperaMaxMs)
          ) {
            await esperar(erro.status === 429 ? 2500 : 1000);
            continue;
          }
          break;
        }
      }

      if (respostaOp) {
        diagnosticos.set(chave, { op, erro: null });
        const usado = {
          ...respostaOp,
          presetId: op.id,
          provedor: op.provedor,
          provedorNome: op.provedorNome,
          modelo: op.modelo,
        };
        if (i === 0) return usado;
        const deCurto = nomeCurtoOpcao(elegiveis[0]);
        const paraCurto = nomeCurtoOpcao(op);
        const causa = primeiroErro || erroOp || ultimoErro;
        log(`[llm] fallback: ${elegiveis[0].provedor}/${elegiveis[0].modelo || elegiveis[0].nome} falhou; resposta de ${op.provedor}/${op.modelo || op.nome} (passo ${i + 1} de ${elegiveis.length})`);
        return {
          ...usado,
          fallback: {
            deId: elegiveis[0].id,
            de: elegiveis[0].nome,
            deProvedor: elegiveis[0].provedor,
            deModelo: elegiveis[0].modelo || '',
            deCurto,
            paraId: op.id,
            para: op.nome,
            paraProvedor: op.provedor,
            paraModelo: op.modelo || '',
            paraCurto,
            motivo: motivoSimples(causa),
            avisoCurto: `${motivoCurto(causa, deCurto)}. Resposta veio ${artigoDo(paraCurto)} ${paraCurto}.`,
          },
        };
      }

      diagnosticos.set(chave, { op, erro: erroOp });
      if (!primeiroErro) primeiroErro = erroOp;
      ultimoErro = erroOp;
      ultimoNome = op.nome;
    }

    // Nenhum respondeu: lista o motivo curto de cada provedor, sem chave.
    const agora = Date.now();
    const itens = elegiveis.map((op) => {
      const d = diagnosticos.get(chaveOp(op));
      const motivo = d?.erro ? motivoDiagnostico(d.erro, { agora }) : 'não respondeu';
      return `${nomeDiagnostico(op)}: ${motivo}`;
    });
    const textoDiag = `Diagnóstico: ${itens.join('; ')}.`;
    const baseErro = ultimoErro || primeiroErro || new LLMError('Falha desconhecida ao chamar o modelo.');
    const soInferway = elegiveis.every((o) => o.provedor === 'custom' && o.baseUrl === elegiveis[0].baseUrl);
    // Aviso da conta 2 aparece mesmo quando outro provedor é o último da fila.
    const conta2Recusada = elegiveis.some((o) => {
      if (o.id !== 'inferway-conta2') return false;
      const status = Number(diagnosticos.get(chaveOp(o))?.erro?.status || 0);
      return status === 401 || status === 403;
    });
    const avisoConta2 = conta2Recusada
      ? ' Confira se LLM_API_KEY_2 é a chave da Inferway (não a chave antiga do OpenRouter).'
      : '';
    const conta3Recusada = elegiveis.some((o) => {
      if (o.id !== 'inferway-conta3') return false;
      const status = Number(diagnosticos.get(chaveOp(o))?.erro?.status || 0);
      return status === 401 || status === 403;
    });
    const avisoConta3 = conta3Recusada ? ' Confira se LLM_API_KEY_3 é a chave da Inferway.' : '';
    const avisoChaves = `${avisoConta2}${avisoConta3}`;
    if (elegiveis.length === 1 || soInferway) {
      throw new LLMError(`${baseErro.message}${avisoChaves}\n\n${textoDiag}`, {
        status: baseErro.status,
        detalhe: baseErro.detalhe,
      });
    }
    const nomes = elegiveis.map((o) => o.nome).join(', ');
    throw new LLMError(`Nenhum dos modelos disponíveis respondeu agora (${nomes}). Último erro (${ultimoNome}): ${baseErro.message}${avisoChaves}\n\n${textoDiag}`, {
      status: baseErro.status,
      detalhe: baseErro.detalhe,
    });
  }

  return {
    info,
    chat,
    infoAtual,
    definirModelo,
    lerSelecionado,
    orcamentoAtual,
    resumoConsumo,
    diagnostico,
  };
}
