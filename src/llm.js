import { randomUUID } from 'node:crypto';
import { infoPublicaLLM, opcoesRuntimeLLM } from './config.js';

export class LLMError extends Error {
  constructor(message, { status = 0, detalhe = '' } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.detalhe = detalhe;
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

// ------------------------------------------------------------ provedores
export function criarLLM(config, { store = null, logger = null } = {}) {
  const llm = config.llm;
  const info = infoPublicaLLM(config);
  // Preset escolhido no seletor do site (salvo no banco em "ajustes").
  // undefined = ainda não lido do banco; '' = usar o padrão das variáveis.
  let selecionadoId;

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

  async function chamarOpenAICompativel(op, payload, { timeoutMs, maxTentativas = 2 } = {}) {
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
    }

    let ultimoErro = null;
    for (let tentativa = 0; tentativa < maxTentativas; tentativa++) {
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
        ultimoErro = new LLMError(msg);
        if (!foiTimeout && tentativa + 1 < maxTentativas) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        throw ultimoErro;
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
          const detalhe = limparDetalhe(dados?.error?.message || corpoTexto, op.apiKey);
          throw new LLMError(`O provedor do modelo não devolveu resposta.${detalhe ? ` Detalhe: ${detalhe}` : ''}`);
        }
        return normalizarResposta(dados);
      }

      let detalhe = '';
      try {
        const json = JSON.parse(corpoTexto);
        detalhe = json?.error?.message || json?.message || json?.detail || corpoTexto;
      } catch {
        detalhe = corpoTexto;
      }
      detalhe = limparDetalhe(detalhe, op.apiKey);

      const transitorio = [429, 500, 502, 503, 504].includes(resposta.status);
      ultimoErro = new LLMError(mensagemDeErroHttp(resposta.status, detalhe, op.provedorNome), {
        status: resposta.status,
        detalhe,
      });
      if (transitorio && tentativa + 1 < maxTentativas) {
        const espera = resposta.status === 429 ? 2500 : 1000;
        await new Promise((r) => setTimeout(r, espera));
        continue;
      }
      throw ultimoErro;
    }
    throw ultimoErro || new LLMError('Falha desconhecida ao chamar o modelo.');
  }

  async function chat({ messages, tools = [], temperature = 0.4, timeoutMs, maxTokens } = {}) {
    const { opcoes } = opcoesRuntimeLLM(config, await lerSelecionado());
    if (opcoes.length === 1 && opcoes[0].mock) {
      return mockChat({ messages, tools });
    }
          let ultimoErro = null;
      let primeiroErro = null;
      let ultimoNome = '';
      for (let i = 0; i < opcoes.length; i++) {
      const op = opcoes[i];
      const payload = { model: op.modelo, messages, stream: false };
      if (Number.isFinite(temperature)) payload.temperature = temperature;
      if (tools.length) {
        payload.tools = tools;
        payload.tool_choice = 'auto';
      }
      const limiteTokens = Number.isFinite(maxTokens) ? maxTokens : op.maxTokens ?? llm.maxTokens;
      if (Number.isFinite(limiteTokens)) payload.max_tokens = limiteTokens;
      const ehUltimo = i === opcoes.length - 1;
      try {
        // Nos provedores de reserva, tenta uma vez para trocar rápido; o último
        // mantém as duas tentativas para erros passageiros (429/5xx).
        const resposta = await chamarOpenAICompativel(op, payload, { timeoutMs, maxTentativas: ehUltimo ? 2 : 1 });
        const usado = {
          ...resposta,
          presetId: op.id,
          provedor: op.provedor,
          provedorNome: op.provedorNome,
          modelo: op.modelo,
        };
        if (i === 0) return usado;
        const deCurto = nomeCurtoOpcao(opcoes[0]);
        const paraCurto = nomeCurtoOpcao(op);
        const causa = primeiroErro || ultimoErro;
        log(`[llm] fallback: ${opcoes[0].provedor}/${opcoes[0].modelo || opcoes[0].nome} falhou; resposta de ${op.provedor}/${op.modelo || op.nome} (passo ${i + 1} de ${opcoes.length})`);
        return {
          ...usado,
          fallback: {
            deId: opcoes[0].id,
            de: opcoes[0].nome,
            deProvedor: opcoes[0].provedor,
            deModelo: opcoes[0].modelo || '',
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
      } catch (erro) {
        if (erro?.name !== 'LLMError') throw erro;
        if (!primeiroErro) primeiroErro = erro;
        ultimoErro = erro;
        ultimoNome = op.nome;
        logFalha(op, erro);
        // Erro do pedido (400/413, mensagem grande) ou recusa do modelo:
        // não faz fallback; mostra o erro original.
        if (!deveTentarProximo(erro)) throw erro;
        if (ehUltimo) {
          // Se só existem opções da mesma Inferway (ex.: qwen4 e qwen3.8), não
          // há reserva externa: mostra o erro original do provedor.
          const soInferway = opcoes.every((o) => o.provedor === 'custom' && o.baseUrl === opcoes[0].baseUrl);
          if (opcoes.length === 1 || soInferway) throw erro;
          const nomes = opcoes.map((o) => o.nome).join(', ');
          throw new LLMError(`Nenhum dos modelos disponíveis respondeu agora (${nomes}). Último erro (${ultimoNome}): ${erro.message}`, {
            status: erro.status,
            detalhe: erro.detalhe,
          });
        }
      }
    }
    throw ultimoErro || new LLMError('Falha desconhecida ao chamar o modelo.');
  }

  return {
    info,
    chat,
    infoAtual,
    definirModelo,
    lerSelecionado,
  };
}
