import { randomUUID } from 'node:crypto';
import {
  DEFINICOES_FERRAMENTAS,
  FERRAMENTAS_AGENTE,
  avaliarRisco,
  rotuloFerramenta,
  validarArgumentos,
} from './tools.js';
import {
  montarNotaFalhaAcao,
  montarNotaInternaAcao,
  montarPromptResumo,
  montarPromptSistema,
} from './prompts.js';
import { pesquisarWeb } from './search.js';
import { consultarGitHub } from './github.js';
import { AgenteOfflineError } from './agent-hub.js';
import { executarAutoMelhoria } from './auto-melhoria.js';
import { executarBackupCodeberg } from './codeberg.js';
import { compactarMensagens, limitarHistorico, podarResultadosAntigos, truncarEmPalavra } from './contexto.js';
import { blocoParaModeloAnexo } from './anexos.js';
import { montarResumoDaTarefa } from './resumoTarefa.js';
import { estimarTokensMensagens } from './consumo.js';
import { LLMError } from './llm.js';

const PADRAO_OVERFLOW =
  /context[\s_-]?length|maximum context|context window|too long|too large|payload too large|request entity too large|reduce the length|message size|tokens? per minute|por minuto|limite.*minuto/i;

function esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function ehErroDeContexto(erro) {
  const status = Number(erro?.status || 0);
  const detalhe = `${erro?.detalhe || ''} ${erro?.message || ''}`;
  if (status === 400 || status === 413) return true;
  if (status === 429 && PADRAO_OVERFLOW.test(detalhe)) return true;
  return false;
}

function juntarTextoContinuado(anterior, novo) {
  const a = String(anterior || '');
  let b = String(novo || '');
  if (!b) return a;
  if (!a) return b;
  // Evita repetir o trecho final que o modelo já tinha dito.
  const max = Math.min(200, a.length, b.length);
  for (let n = max; n >= 20; n--) {
    if (a.slice(-n) === b.slice(0, n)) {
      b = b.slice(n);
      break;
    }
  }
  return `${a}${b}`;
}

function pareceSucesso(texto) {
  const t = String(texto || '');
  if (!t.trim()) return false;
  if (/\b(n[aã]o|sem|falh|erro|offline|recus|nada foi|n[aã]o consegui|pendente|aguardando)\b/i.test(t)) return false;
  return /\b(conclu[ií]|feito|feita|executad[oa]|instalad[oa]|rodando|de p[ée]|aberto|criad[oa]|salv[oa]|pronto|apagad[oa]|publicad[oa])\b/i.test(t);
}

const PADRAO_CODIGO_SAIDA_FALHA = /\[comando terminou com c[oó]digo de sa[ií]da\s+(-?\d+)\]/i;

function codigoSaidaFalha(saida) {
  const m = String(saida || '').match(PADRAO_CODIGO_SAIDA_FALHA);
  if (!m) return null;
  const codigo = Number(m[1]);
  return Number.isFinite(codigo) && codigo !== 0 ? codigo : null;
}

// Detecta caminho com a mesma pasta repetida em seguida (ex.:
// pasta/pasta/arquivo.js), que costuma indicar que o modelo repetiu a pasta.
function caminhoDuplicadoSuspeito(caminho) {
  const partes = String(caminho || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p && p !== '.')
    .map((p) => p.toLowerCase());
  for (let i = 1; i < partes.length; i++) {
    if (partes[i] === partes[i - 1]) return true;
  }
  return false;
}

function resumoConfirmadoDosPassos(passos) {
  const feitos = passos.filter((p) => p.ok && !p.pendente && !p.recusado && !p.repetido);
  if (!feitos.length) return 'nada';
  return feitos
    .slice(0, 6)
    .map((p) => {
      const a = p.args || {};
      if (p.ferramenta === 'executar_comando') return `comando \`${String(a.comando || '').slice(0, 60)}\``;
      if (['escrever_arquivo', 'ler_arquivo', 'apagar_arquivo'].includes(p.ferramenta)) {
        return `${rotuloFerramenta(p.ferramenta).toLowerCase()} ${String(a.caminho || '').slice(0, 80)}`;
      }
      return rotuloFerramenta(p.ferramenta);
    })
    .join('; ');
}

// Diz se o texto tem a afirmação, ignorando quando ela aparece negada
// (ex.: "não executei nada", "não instalei").
function afirmaNoTexto(texto, padrao) {
  const re = new RegExp(padrao.source, padrao.flags.includes('g') ? padrao.flags : `${padrao.flags}g`);
  let m;
  while ((m = re.exec(texto))) {
    const antes = texto.slice(Math.max(0, m.index - 30), m.index);
    if (!/\b(n[aã]o|nunca|sem)\s+(?:\w+\s+){0,2}$/i.test(antes)) return true;
    if (m[0] === '') re.lastIndex += 1;
  }
  return false;
}

// Confere se o texto final do modelo afirma algo que os passos reais do agente
// não confirmam (instalação, servidor rodando, navegador aberto, arquivo
// criado, comando executado ou promessa sem ação). Devolve a lista dessas
// afirmações sem confirmação.
function afirmacoesSemConfirmacao(texto, passos) {
  const t = String(texto || '');
  if (!t.trim()) return [];
  const ok = passos.filter((p) => p.ok && !p.pendente && !p.recusado && !p.repetido);
  const comandosOk = ok.filter((p) => p.ferramenta === 'executar_comando');
  const evidenciaComandos = comandosOk
    .map((p) => `${p.args?.comando || ''} ${p.saida || ''}`)
    .join(' ')
    .toLowerCase();
  const semConfirmacao = [];
  const adicionar = (frase, confirmado) => {
    if (!confirmado) semConfirmacao.push(frase);
  };

  if (afirmaNoTexto(t, /\b(instalei|instalad[oa]s?|depend[eê]ncias instaladas|npm install|pip install|winget install)\b/i)) {
    const confirmado =
      ok.some((p) => p.ferramenta === 'instalar_pacote') ||
      comandosOk.some((p) =>
        /\b(npm|pnpm|yarn|pip|pip3|winget|choco|apt|apt-get)\b[^\n]{0,60}\b(install|add|ci)\b/i.test(
          String(p.args?.comando || ''),
        ),
      );
    adicionar('instalação de dependências', confirmado);
  }

  if (
    afirmaNoTexto(t, /\b(servidor|site|aplicativo|app)\b[^\n]{0,50}\b(rodando|iniciado|de p[ée]|no ar|online|ativo)\b/i) ||
    afirmaNoTexto(t, /\brodando na porta\b/i) ||
    afirmaNoTexto(t, /\blocalhost:\d{2,5}\b/i) ||
    afirmaNoTexto(t, /\bporta\s+\d{2,5}\b/i)
  ) {
    const iniciouAlgo = comandosOk.some((p) =>
      /\b(node|npm\s+(run\s+)?(start|dev)|npx|python|py|uvicorn|flask|dotnet\s+run|go\s+run|http-server|serve|php\s+-S)\b/i.test(
        String(p.args?.comando || ''),
      ),
    );
    const respondeu = /(listening|ouvindo|respondendo|running|started|iniciado|rodando|localhost:\d+|porta\s+\d+|http\/\d(?:\.\d)?\s+200|status(?:\s+code)?\s*:?\s*200)/i.test(
      evidenciaComandos,
    );
    adicionar('servidor rodando', iniciouAlgo && respondeu);
  }

  if (afirmaNoTexto(t, /\b(abri|abriu|aberto)\b[^\n]{0,30}\bnavegador\b|\bnavegador\b[^\n]{0,30}\b(aberto|abri|abriu)\b/i)) {
    const abriu = comandosOk.some((p) =>
      /\b(start-process|start|explorer(?:\.exe)?|msedge|chrome|firefox)\b[^\n]{0,100}\b(http|localhost|\d{2,5})/i.test(
        String(p.args?.comando || ''),
      ),
    );
    adicionar('abertura do navegador', abriu);
  }

  if (afirmaNoTexto(t, /\b(criei|criad[oa]s?|salvei|salv[oa]s?|escrevi|escrit[oa])\b/i) && /\barquivo|\bscript|\bserver|\bindex|\bprojeto/i.test(t)) {
    const confirmado =
      ok.some((p) => p.ferramenta === 'escrever_arquivo' && p.confirmado !== false) ||
      comandosOk.some((p) => /\b(set-content|out-file|new-item|echo|type\s*>)\b/i.test(String(p.args?.comando || '')));
    adicionar('criação de arquivo', confirmado);
  }

  if (afirmaNoTexto(t, /\b(executei|rodei|testei|testad[oa]s?)\b/i)) {
    adicionar('execução ou teste', comandosOk.length > 0 || ok.some((p) => ehPassoDeTeste(p)));
  }

  if (!ok.length && afirmaNoTexto(t, /\b(vou|vamos)\s+(instalar|subir|iniciar|rodar|abrir|criar|executar|testar)\b/i)) {
    // Promessa de ação sem nenhum passo executado neste turno.
    semConfirmacao.push('promessa sem ação executada');
  }

  return [...new Set(semConfirmacao)];
}

function ehPassoDeTeste(passo) {
  return passo.ferramenta === 'executar_comando' && /\b(test|tests|npm|node|pytest|jest|vitest)\b/i.test(String(passo.args?.comando || ''));
}

// O texto final separa o que foi feito e confirmado do que não foi confirmado
// ou falhou. Se não há nada pendente, devolve o texto original intacto.
function ajustarTextoFinal(textoResposta, passos) {
  const texto = String(textoResposta || '');
  const falhas = passos.filter((p) => !p.ok && !p.pendente && !p.recusado && !p.repetido);
  const semConfirmacao = afirmacoesSemConfirmacao(texto, passos);
  if (falhas.length && pareceSucesso(texto)) {
    const motivos = falhas
      .slice(0, 3)
      .map((p) => `${rotuloFerramenta(p.ferramenta)}: ${p.erro || 'falhou'}`)
      .join('; ');
    const feitos = resumoConfirmadoDosPassos(passos);
    const problemas = [...falhas.map((p) => `${rotuloFerramenta(p.ferramenta)}: ${p.erro || 'falhou'}`)];
    for (const f of semConfirmacao) problemas.push(`sem confirmação de ${f}`);
    return `Não executei tudo o que foi pedido. ${motivos}.\n\n**Feito e confirmado:** ${feitos}\n**Não confirmado ou falhou:** ${[...new Set(problemas)].join('; ')}.\n\n${texto}`;
  }
  if (semConfirmacao.length) {
    const feitos = resumoConfirmadoDosPassos(passos);
    const problemas = [
      ...semConfirmacao.map((f) => `sem confirmação de ${f}`),
      ...falhas.map((p) => `${rotuloFerramenta(p.ferramenta)} falhou: ${p.erro || 'falhou'}`),
    ];
    return `Não confirmei com resultado real do agente: ${semConfirmacao.join(', ')}.\n\n**Feito e confirmado:** ${feitos}\n**Não confirmado ou falhou:** ${[...new Set(problemas)].join('; ')}.\n\n${texto}`;
  }
  return texto;
}

function linhaAvisoFallback(f) {
  const base = `> **Aviso:** o modelo escolhido (${f.de}) falhou agora (${f.motivo}). Usei o ${f.para} para continuar sem perder a conversa.`;
  return f.avisoCurto ? `${base} ${f.avisoCurto}` : base;
}

const LIMITE_RESULTADO = 12_000;
const RESUMO_MAX_TOKENS = 600;
const RESUMO_MAX_CHARS = 2500;

export class ErroConflito extends Error {
  constructor(mensagem) {
    super(mensagem);
    this.name = 'ErroConflito';
    this.status = 409;
  }
}

export class ErroValidacao extends Error {
  constructor(mensagem) {
    super(mensagem);
    this.name = 'ErroValidacao';
    this.status = 400;
  }
}

export class ErroNaoEncontrado extends Error {
  constructor(mensagem = 'Registro não encontrado.') {
    super(mensagem);
    this.name = 'ErroNaoEncontrado';
    this.status = 404;
  }
}

function truncar(texto, max, aviso = true) {
  const t = String(texto ?? '');
  if (t.length <= max) return t;
  return `${t.slice(0, max)}${aviso ? `\n\n[texto cortado em ${max} caracteres]` : ''}`;
}

function extrairArgs(toolCall) {
  const bruto = typeof toolCall.arguments === 'string' ? toolCall.arguments.trim() : '';
  if (!bruto) return {};
  let parsed;
  try {
    parsed = JSON.parse(bruto);
  } catch {
    throw new Error('Os argumentos da ferramenta não são um JSON válido.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Os argumentos da ferramenta precisam ser um objeto JSON.');
  }
  return parsed;
}

function gerarTitulo(texto) {
  const limpo = String(texto || '')
    .replace(/[#*`_>\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!limpo) return 'Nova conversa';
  return limpo.length > 48 ? `${limpo.slice(0, 48).trimEnd()}…` : limpo;
}

export function criarMotorChat({ config, store, llm, hub, logger = console }) {
  function historicoParaModelo(mensagens, anexosPorMensagem = new Map(), { ultimaUsuarioId = '' } = {}) {
    // Mensagens com anexo podem passar do limite normal de caracteres para o
    // texto extraído (PDF/texto) caber até ATTACH_TEXT_MAX_CHARS; o teto total
    // do contexto continua valendo. O conteúdo extraído é processado e guardado
    // uma vez no envio; nas mensagens antigas o arquivo não é reenviado.
    const limitePorMensagem = config.mensagemMaxChars + config.anexoTextoMaxChars;
    const { mensagens: historico, omitidas } = limitarHistorico(
      mensagens.map((m) => {
        const anexos = anexosPorMensagem.get(m.id) || [];
        const blocos = anexos.map((a) => {
          if (m.id === ultimaUsuarioId) {
            return blocoParaModeloAnexo(a, { textoMaxChars: config.anexoTextoMaxChars });
          }
          return `[Anexo "${a.nome}" já processado antes (${a.categoria || 'arquivo'}); conteúdo extraído guardado no histórico, arquivo não reenviado.]`;
        });
        let content = truncar(m.conteudo, config.mensagemMaxChars, false);
        if (blocos.length) content = `${content}${content ? '\n\n' : ''}${blocos.join('\n\n')}`;
        return { papel: m.papel === 'assistant' ? 'assistant' : 'user', content };
      }),
      {
        limiteMensagens: config.historicoLimite,
        maxCharsPorMensagem: limitePorMensagem,
        maxCharsTotal: config.contextoMaxChars,
      },
    );
    return {
      historico: historico.map((m) => ({ role: m.papel, content: m.content })),
      omitidas,
    };
  }

  async function montarMensagensBase(conversaId) {
    let [mensagens, memorias, anexos] = await Promise.all([
      store.listarMensagens(conversaId),
      store.listarMemorias(),
      store.listarAnexosConversa(conversaId),
    ]);
    const anexosPorMensagem = new Map();
    for (const a of anexos) {
      if (!a.mensagem_id) continue;
      if (!anexosPorMensagem.has(a.mensagem_id)) anexosPorMensagem.set(a.mensagem_id, []);
      anexosPorMensagem.get(a.mensagem_id).push(a);
    }
    const ultimaUsuario = [...mensagens].reverse().find((m) => m.papel === 'user');
    const { historico, omitidas } = historicoParaModelo(mensagens, anexosPorMensagem, {
      ultimaUsuarioId: ultimaUsuario?.id || '',
    });

    // Se sobrou histórico antigo fora da janela enviada, garante que ele está
    // coberto pelo resumo da conversa antes de chamar o modelo.
    if (omitidas > 0) {
      try {
        const resumo = await resumirOmitidas(conversaId, omitidas);
        if (resumo) memorias = await store.listarMemorias();
      } catch (erro) {
        logger.warn?.(`[resumo] falhou ao resumir histórico antigo da conversa ${conversaId}: ${erro?.message || erro}`);
      }
    }

    const infoAtual = llm.infoAtual ? await llm.infoAtual() : llm.info;
    let sistema = montarPromptSistema({ memorias, modelo: infoAtual.modelo });
    if (omitidas > 0) {
      sistema += `\n\n## Histórico longo\nAs ${omitidas} mensagens mais antigas desta conversa não foram enviadas para caber no limite do provedor. O resumo da conversa e a memória persistente estão no bloco acima. Se o Danilo citar algo antigo que não está no contexto, diga em uma frase que não tem esse trecho e peça para ele lembrar.`;
    }
    return {
      mensagens: [{ role: 'system', content: sistema }, ...historico],
      historicoQuantidade: historico.length,
      omitidas,
    };
  }

  async function salvarResposta(conversaId, conteudo, resumo = '') {
    const texto = String(conteudo || '').trim() || 'Certo.';
    return store.adicionarMensagem(conversaId, 'assistant', texto, Date.now(), resumo || null);
  }

  // Passo correspondente a uma ação decidida no card (confirmada ou recusada),
  // para o resumo do fim da tarefa continuar a partir dela.
  function passoDaAcaoDecidida(acao, { aprovada, statusFinal = 'executada', resultado = '' }) {
    let args = {};
    try {
      args = JSON.parse(acao.argumentos || '{}');
    } catch {
      args = {};
    }
    const agenteInfo = hub.status().agentes.find((a) => a.online) || null;
    return {
      ferramenta: acao.ferramenta,
      args,
      ok: aprovada && statusFinal === 'executada',
      erro: aprovada && statusFinal !== 'executada' ? resultado : '',
      recusado: !aprovada,
      resumo: args.resumo || '',
      saida: aprovada && statusFinal === 'executada' ? truncar(resultado, 600) : '',
      caminhoAbsoluto: ['escrever_arquivo', 'ler_arquivo', 'apagar_arquivo'].includes(acao.ferramenta)
        ? caminhoAbsolutoNoPc(agenteInfo?.workspace, args.caminho)
        : '',
    };
  }

  function caminhoAbsolutoNoPc(workspace, caminho) {
    const c = String(caminho || '').trim();
    if (!c) return '';
    if (/^[A-Za-z]:/.test(c) || c.startsWith('\\\\') || c.startsWith('//') || c.startsWith('/')) return c;
    const ws = String(workspace || '').trim().replace(/[\\/]+$/, '');
    if (!ws) return '';
    return `${ws}\\${c.replace(/^[\\/]+/, '').replace(/\//g, '\\')}`;
  }

  async function executarFerramentaSegura(nome, args, { conversaId }) {
    if (nome === 'salvar_memoria') {
      const duplicada = await store.buscarMemoriaDuplicada(args.tipo, args.conteudo);
      if (duplicada) {
        await store.tocarMemoria(duplicada.id);
        return { saida: `Memória já existente (${args.tipo}) atualizada: ${args.conteudo}`, origem: 'memoria' };
      }
      await store.adicionarMemoria({ tipo: args.tipo, conteudo: args.conteudo, origemConversaId: conversaId });
      return { saida: `Memória salva como ${args.tipo}: ${args.conteudo}`, origem: 'memoria' };
    }
    if (nome === 'pesquisar_web') {
      return { saida: await pesquisarWeb(args.consulta, { tavilyApiKey: config.tavilyApiKey }), origem: 'web' };
    }
    if (nome === 'consultar_github') {
      return { saida: await consultarGitHub(args, { token: config.githubToken }), origem: 'github' };
    }
    if (nome === 'backup_codeberg') {
      const backup = await executarBackupCodeberg({ config, logger });
      if (!backup.ok) throw new Error(backup.mensagem);
      return { saida: backup.mensagem, origem: 'codeberg' };
    }
    if (FERRAMENTAS_AGENTE.has(nome)) {
      if (!hub.estaOnline()) {
        throw new AgenteOfflineError(
          'O agente do PC está offline. Peça ao Danilo para iniciar o DF Agent no Windows e tente de novo quando aparecer "Agente online" no topo do chat.',
        );
      }
      const agenteInfo = hub.status().agentes.find((a) => a.online) || null;
      const timeoutMs = nome === 'instalar_pacote' ? config.tempoInstalacaoMs : config.tempoAgenteMs;
      if (
        (nome === 'escrever_arquivo' || nome === 'ler_arquivo' || nome === 'apagar_arquivo') &&
        caminhoDuplicadoSuspeito(args.caminho)
      ) {
        throw new Error(
          `Caminho com pasta repetida ("${args.caminho}"). Use o caminho relativo certo dentro de ${agenteInfo?.workspace || 'C:\\empre\\DFAgentWorkspace'}, sem repetir a pasta.`,
        );
      }
      const resultado = await hub.enviarComando(nome, args, { timeoutMs });
      // Só conta como executado quando o agente do PC confirmou (ok === true).
      if (resultado?.ok !== true) {
        const saidaFalha = String(resultado?.saida || '').trim();
        const erroAgente = resultado?.erro || 'O agente no PC não conseguiu concluir a ação.';
        throw new Error(`${erroAgente}${saidaFalha ? ` Saída real: ${truncar(saidaFalha, 1200)}` : ''}`);
      }
      const saida = String(resultado.saida || '').trim();
      // O agente antigo devolvia ok=true mesmo com código de saída diferente de
      // zero. Confere a saída real para nunca tratar comando falho como feito.
      if (nome === 'executar_comando') {
        const codigo = codigoSaidaFalha(saida);
        if (codigo !== null) {
          throw new Error(
            `O comando terminou com código de saída ${codigo} e não foi concluído.${saida ? ` Saída real: ${truncar(saida, 1200)}` : ''}`,
          );
        }
      }
      // Depois de salvar um arquivo, confere de verdade no PC se ele existe no
      // caminho certo (lendo de volta antes de dizer que foi criado).
      if (nome === 'escrever_arquivo') {
        let verificacao = null;
        try {
          verificacao = await hub.enviarComando('ler_arquivo', { caminho: args.caminho }, { timeoutMs: config.tempoAgenteMs });
        } catch (erro) {
          throw new Error(
            `O arquivo "${args.caminho}" não foi confirmado no PC depois de salvar: ${erro?.message || 'falha ao ler de volta'}`,
          );
        }
        if (verificacao?.ok !== true) {
          throw new Error(
            `O arquivo "${args.caminho}" não foi confirmado no PC depois de salvar: ${verificacao?.erro || 'não consegui ler o arquivo de volta'}`,
          );
        }
      }
      return {
        saida: saida || '(ação concluída sem saída)',
        origem: 'pc',
        saidaBruta: saida,
        confirmado: true,
        workspace: agenteInfo?.workspace || '',
        caminhoAbsoluto:
          nome === 'escrever_arquivo' || nome === 'ler_arquivo' || nome === 'apagar_arquivo'
            ? caminhoAbsolutoNoPc(agenteInfo?.workspace, args.caminho)
            : '',
      };
    }
    throw new Error(`Ferramenta não permitida: ${nome}`);
  }

  async function turnoComModelo(conversaId, { notaInterna = null, passosIniciais = [] } = {}) {
    const base = await montarMensagensBase(conversaId);
    const mensagens = base.mensagens;
    const historico = {
      quantidade: base.historicoQuantidade,
      resumidaAte: base.omitidas,
      removidas: 0,
    };
    if (notaInterna) mensagens.push({ role: 'user', content: notaInterna });

    const passos = [...passosIniciais];
    const maxPassos = config.maxPassos;
    let avisoFallback = null;
    const assinaturas = new Map();
    let repetidosEvitados = 0;

    // Compacta o contexto em etapas: primeiro encurta resultados/trechos
    // antigos; depois resume no resumo incremental e tira as mensagens mais
    // antigas do histórico (mantendo sempre o sistema/memória, a mensagem
    // atual e os últimos passos).
    async function reduzirContexto(nivel) {
      const comp = compactarMensagens(mensagens, { nivel, maxChars: config.contextoMaxChars });
      let mudou = comp.reduzido;
      if (comp.reduzido) {
        mensagens.length = 0;
        mensagens.push(...comp.mensagens);
      }
      if (nivel >= 2 && historico.quantidade > 2) {
        const disponiveis = historico.quantidade - 2;
        const remover = nivel === 2 ? Math.max(1, Math.ceil(disponiveis / 2)) : disponiveis;
        if (remover > 0) {
          try {
            await resumirOmitidas(conversaId, historico.resumidaAte + remover);
          } catch (erro) {
            logger.warn?.(`[contexto] falha ao resumir antes de compactar: ${erro?.message || erro}`);
          }
          mensagens.splice(1, remover);
          historico.quantidade -= remover;
          historico.resumidaAte += remover;
          historico.removidas += remover;
          mudou = true;
        }
      }
      return mudou;
    }

    async function chamarProtegido() {
      const tools = DEFINICOES_FERRAMENTAS;
      const maxTokens = config.llm.maxTokens;
      // Controle preventivo: se o pedido passar do orçamento de tokens/min do
      // provedor, compacta antes de chamar.
      for (let etapa = 0; etapa < 3; etapa++) {
        const orcamento = llm.orcamentoAtual ? await llm.orcamentoAtual() : null;
        if (!orcamento) break;
        const { mensagens: podadas } = podarResultadosAntigos(mensagens, { maxChars: config.contextoMaxChars });
        const estimado = estimarTokensMensagens(podadas, tools);
        if (orcamento.restante <= 0 || estimado <= orcamento.restante) break;
        const nivel = etapa === 0 ? 2 : 3;
        const mudou = await reduzirContexto(nivel);
        logger.log?.(`[contexto] compactado (nível ${nivel}) para caber em ${orcamento.restante} tokens/min`);
        if (!mudou) break;
      }
      let nivelReativo = 0;
      for (let tentativa = 0; tentativa < 4; tentativa++) {
        const { mensagens: paraModelo } = podarResultadosAntigos(mensagens, { maxChars: config.contextoMaxChars });
        try {
          return await llm.chat({ messages: paraModelo, tools, maxTokens });
        } catch (erro) {
          if (erro?.name !== 'LLMError' || !ehErroDeContexto(erro) || tentativa >= 3) throw erro;
          let mudou = false;
          while (!mudou && nivelReativo < 3) {
            nivelReativo += 1;
            mudou = await reduzirContexto(nivelReativo);
          }
          if (!mudou) throw erro;
          logger.log?.(`[contexto] pedido grande demais; contexto compactado (nível ${nivelReativo}) e nova tentativa`);
        }
      }
      throw new LLMError('Não foi possível reduzir o contexto o suficiente para o provedor.');
    }

    // Chama o modelo e recupera resposta interrompida (finish_reason=length):
    // pede a continuação a partir de onde parou, sem duplicar o texto.
    async function obterRespostaComRecuperacao() {
      let resposta = await chamarProtegido();
      if (resposta.fallback) avisoFallback = resposta.fallback;
      if (resposta.truncada && (!resposta.toolCalls || resposta.toolCalls.length === 0)) {
        let texto = resposta.content || '';
        for (let cont = 0; cont < 2 && resposta.truncada; cont++) {
          const continuacao = [
            ...mensagens,
            { role: 'assistant', content: texto },
            {
              role: 'user',
              content:
                '[Continuação automática — não é uma nova mensagem do Danilo] A resposta anterior foi cortada pelo limite do provedor. Continue exatamente de onde parou, sem repetir o que já foi dito e sem recomeçar.',
            },
          ];
          try {
            const { mensagens: podadas } = podarResultadosAntigos(continuacao, { maxChars: config.contextoMaxChars });
            const contResposta = await llm.chat({
              messages: podadas,
              tools: DEFINICOES_FERRAMENTAS,
              maxTokens: config.llm.maxTokens,
            });
            if (contResposta.fallback) avisoFallback = contResposta.fallback;
            texto = juntarTextoContinuado(texto, contResposta.content || '');
            resposta = {
              ...contResposta,
              content: texto,
              toolCalls: contResposta.toolCalls || [],
              truncada: contResposta.truncada,
            };
            if (resposta.toolCalls.length) break;
          } catch {
            break;
          }
        }
        if (!resposta.toolCalls?.length) {
          resposta = { ...resposta, content: texto, toolCalls: [], truncada: false };
        }
      }
      return resposta;
    }

    for (let passo = 0; passo < maxPassos; passo++) {
      let resposta;
      try {
        resposta = await obterRespostaComRecuperacao();
      } catch (erro) {
        if (erro?.name !== 'LLMError' || passos.length === 0) throw erro;
        // Falhou no meio da tarefa: tenta de novo/reassumir mantendo o que já
        // foi feito. Se ainda assim não der, salva o progresso real.
        let recuperada = null;
        for (let t = 0; t < 2 && !recuperada; t++) {
          await esperar(400 * (t + 1));
          try {
            recuperada = await obterRespostaComRecuperacao();
          } catch {
            recuperada = null;
          }
        }
        if (!recuperada) {
          const resumoParcial = montarResumoDaTarefa({ passos, maxPassos, repetidosEvitados });
          const texto = `Não consegui continuar a tarefa agora porque os modelos/provedores não responderam. Nada além do que está no resumo abaixo foi executado de verdade.${resumoParcial ? `\n\n${resumoParcial}` : ''}\n\nDiga "continuar" para eu retomar do passo onde parei.`;
          const mensagem = await salvarResposta(conversaId, texto, resumoParcial);
          await gerarResumoSeNecessario(conversaId);
          return { mensagem, acaoPendente: null };
        }
        resposta = recuperada;
      }

      if (!resposta.toolCalls || resposta.toolCalls.length === 0) {
        const resumo = montarResumoDaTarefa({ passos, maxPassos, repetidosEvitados });
        let textoResposta = resposta.content || '';
        textoResposta = ajustarTextoFinal(textoResposta, passos);
        const conteudo = avisoFallback
          ? `${linhaAvisoFallback(avisoFallback)}${textoResposta ? `\n\n${textoResposta}` : ''}`
          : textoResposta;
        const mensagem = await salvarResposta(conversaId, conteudo, resumo);
        await gerarResumoSeNecessario(conversaId);
        return { mensagem, acaoPendente: null };
      }

      mensagens.push({
        role: 'assistant',
        content: resposta.content || '',
        tool_calls: resposta.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        })),
      });

      let acaoPendente = null;
      let passoPendente = null;

      for (const tc of resposta.toolCalls) {
        let args;
        try {
          args = validarArgumentos(tc.name, extrairArgs(tc));
        } catch (erro) {
          passos.push({ ferramenta: tc.name, args: {}, ok: false, erro: `argumentos inválidos: ${erro.message}` });
          mensagens.push({ role: 'tool', tool_call_id: tc.id, content: `ERRO: ${erro.message}` });
          continue;
        }

        // Detecta comandos repetidos no mesmo turno: não executa de novo.
        if (tc.name === 'executar_comando') {
          const assinatura = `${tc.name}:${JSON.stringify(args)}`;
          const contagem = assinaturas.get(assinatura) || 0;
          assinaturas.set(assinatura, contagem + 1);
          if (contagem >= 1) {
            repetidosEvitados++;
            passos.push({
              ferramenta: tc.name,
              args,
              ok: false,
              repetido: true,
              erro: 'comando repetido: já tinha sido executado neste turno',
            });
            mensagens.push({
              role: 'tool',
              tool_call_id: tc.id,
              content:
                'ERRO: comando repetido detectado. Este comando já foi executado com os mesmos argumentos neste turno; não executei de novo. Use o resultado anterior e mude de estratégia.',
            });
            continue;
          }
        }

        const agenteInfo = hub.status().agentes.find((a) => a.online) || null;
        const risco = avaliarRisco(tc.name, args, { workspace: agenteInfo?.workspace || '' });
        if (risco.exigir) {
          // A auto-melhoria roda no servidor; só ferramentas do PC exigem agente online.
          if (FERRAMENTAS_AGENTE.has(tc.name) && !hub.estaOnline()) {
            const textoOffline =
              'o agente do PC está offline, então a ação não foi criada nem executada. Avise o Danilo para iniciar o DF Agent no Windows. Não diga que a ação está aguardando confirmação.';
            passos.push({ ferramenta: tc.name, args, ok: false, erro: textoOffline });
            mensagens.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: `ERRO: ${textoOffline}`,
            });
            continue;
          }
          acaoPendente = await store.criarAcao({
            conversaId,
            ferramenta: tc.name,
            argumentos: args,
            descricao: risco.descricao,
            risco: risco.risco,
            categoria: risco.categoria,
          });
          passoPendente = {
            ferramenta: tc.name,
            args,
            ok: false,
            pendente: true,
            resumo: args.resumo || '',
            caminhoAbsoluto:
              tc.name === 'apagar_arquivo' ? caminhoAbsolutoNoPc(agenteInfo?.workspace, args.caminho) : '',
          };
          break;
        }

        try {
          const exec = await executarFerramentaSegura(tc.name, args, { conversaId });
          const saida = String(exec?.saida ?? '');
          passos.push({
            ferramenta: tc.name,
            args,
            ok: true,
            saida: truncar(saida, 600),
            origem: exec?.origem || '',
            confirmado: Boolean(exec?.confirmado),
            caminhoAbsoluto: exec?.caminhoAbsoluto || '',
            workspace: exec?.workspace || '',
          });
          mensagens.push({ role: 'tool', tool_call_id: tc.id, content: truncar(saida, LIMITE_RESULTADO) });
        } catch (erro) {
          const texto = erro?.name === 'AgenteOfflineError' ? erro.message : erro?.message || 'falha desconhecida';
          passos.push({ ferramenta: tc.name, args, ok: false, erro: texto });
          mensagens.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: `ERRO: ${texto}\nEsta ação não foi executada. Não afirme que ela foi concluída; explique a falha ao Danilo.`,
          });
        }
      }

      if (acaoPendente) {
        if (passoPendente) passos.push(passoPendente);
        const baseTexto = (resposta.content || '').trim() ||
          'Vou precisar da sua confirmação antes de continuar. Confira a ação abaixo e clique em **Confirmar** ou **Recusar**.';
        const conteudo = avisoFallback ? `${linhaAvisoFallback(avisoFallback)}\n\n${baseTexto}` : baseTexto;
        const resumo = montarResumoDaTarefa({ passos, maxPassos, repetidosEvitados });
        const mensagem = await salvarResposta(conversaId, conteudo, resumo);
        await gerarResumoSeNecessario(conversaId);
        return { mensagem, acaoPendente };
      }
    }

    const resumoLimite = montarResumoDaTarefa({ passos, limiteAtingido: true, maxPassos, repetidosEvitados });
    const mensagem = await salvarResposta(
      conversaId,
      `Atingi o limite de ${maxPassos} passos desta tarefa sem chegar ao fim. Nada do que apareceu acima foi inventado; se alguma ação foi executada, ela já aconteceu de verdade. Para ir além, aumente CHAT_MAX_STEPS no servidor ou peça para eu continuar de onde parei.`,
      resumoLimite,
    );
    await gerarResumoSeNecessario(conversaId);
    return { mensagem, acaoPendente: null };
  }

  async function gerarResumoSeNecessario(conversaId, { forcar = false } = {}) {
    try {
      const conversa = await store.obterConversa(conversaId);
      if (!conversa) return null;
      const total = await store.contarMensagens(conversaId);
      const faltando = total - Number(conversa.resumida_ate || 0);
      if (!forcar && (total < config.resumoACada || faltando < config.resumoACada)) return null;
      return await gerarResumo(conversaId, total);
    } catch (erro) {
      logger.warn?.(`[resumo] falhou na conversa ${conversaId}: ${erro?.message || erro}`);
      return null;
    }
  }

  // Garante que o resumo cobre as mensagens antigas que saíram da janela enviada.
  async function resumirOmitidas(conversaId, omitidas) {
    const conversa = await store.obterConversa(conversaId);
    if (!conversa) return null;
    if (Number(conversa.resumida_ate || 0) >= omitidas) return null;
    return await gerarResumo(conversaId, omitidas);
  }

  // Resume, de forma incremental, as mensagens ainda não resumidas até `ateTotal`.
  // O resumo anterior é mantido como base para não perder o que já foi resumido.
  async function gerarResumo(conversaId, ateTotal) {
    const conversa = await store.obterConversa(conversaId);
    if (!conversa) return null;
    const mensagens = await store.listarMensagens(conversaId);
    const total = Math.min(mensagens.length, Math.max(0, Math.floor(Number(ateTotal) || 0)));
    const jaResumidas = Math.min(total, Math.max(0, Number(conversa.resumida_ate || 0)));
    if (total <= jaResumidas) return null;

    const novas = mensagens.slice(jaResumidas, total);
    const orcamento = config.contextoMaxChars;
    const linhas = [];
    let usado = 0;
    for (const m of novas) {
      const linha = `${m.papel === 'user' ? 'Danilo' : 'DF Agent'}: ${truncar(m.conteudo, 1500, false)}`;
      if (linhas.length > 0 && usado + linha.length > orcamento) break;
      linhas.push(linha);
      usado += linha.length;
    }
    const transcricao = linhas.join('\n\n');
    if (!transcricao.trim()) return null;

    const anterior = await store.get(
      "SELECT conteudo FROM memorias WHERE tipo = 'resumo' AND origem_conversa_id = ? LIMIT 1",
      [conversaId],
    );
    const textoParaResumir = anterior?.conteudo
      ? `Resumo anterior da conversa (mantenha o que continuar valendo):\n${anterior.conteudo}\n\nMensagens novas:\n${transcricao}`
      : transcricao;

    const resposta = await llm.chat({
      messages: montarPromptResumo(textoParaResumir),
      tools: [],
      temperature: 0.2,
      maxTokens: Math.min(config.llm.maxTokens, RESUMO_MAX_TOKENS),
    });
    const resumo = String(resposta.content || '').trim().slice(0, RESUMO_MAX_CHARS);
    if (!resumo) return null;
    const memoria = await store.salvarResumoConversa(conversaId, resumo);
    await store.definirResumidaAte(conversaId, jaResumidas + linhas.length);
    return memoria;
  }

  async function enviarMensagem(conversaId, conteudoBruto, { anexos = [] } = {}) {
    const conversa = await store.obterConversa(conversaId);
    if (!conversa) throw new ErroNaoEncontrado('Conversa não encontrada.');
    const conteudo = String(conteudoBruto ?? '').trim();
    const idsAnexos = [...new Set((Array.isArray(anexos) ? anexos : []).filter((x) => typeof x === 'string' && x))];
    if (!conteudo && !idsAnexos.length) {
      throw new ErroValidacao('Escreva uma mensagem ou anexe um arquivo antes de enviar.');
    }
    if (conteudo.length > 8000) throw new ErroValidacao('Mensagem grande demais (limite de 8.000 caracteres).');

    let totalAnexos = 0;
    let primeiroNomeAnexo = '';
    for (const id of idsAnexos) {
      const anexo = await store.obterAnexo(id);
      if (!anexo || anexo.mensagem_id) {
        throw new ErroValidacao('Anexo inválido ou já enviado. Anexe o arquivo de novo.');
      }
      totalAnexos += Number(anexo.tamanho || 0);
      if (!primeiroNomeAnexo) primeiroNomeAnexo = anexo.nome || 'arquivo';
    }
    if (totalAnexos > config.anexosMaxTotalBytes) {
      throw new ErroValidacao(
        `A soma dos anexos passou do limite total de ${Math.round(config.anexosMaxTotalBytes / (1024 * 1024))} MB.`,
      );
    }

    const totalAntes = await store.contarMensagens(conversaId);
    if (totalAntes === 0) {
      const titulo = conteudo || `Anexo: ${primeiroNomeAnexo}`;
      await store.atualizarTituloConversa(conversaId, gerarTitulo(titulo));
    }
    const mensagemUsuario = await store.adicionarMensagem(conversaId, 'user', conteudo);
    if (idsAnexos.length) {
      const vinculados = await store.vincularAnexos(idsAnexos, conversaId, mensagemUsuario.id);
      if (vinculados !== idsAnexos.length) {
        throw new ErroValidacao('Anexo inválido ou já enviado. Anexe o arquivo de novo.');
      }
    }
    const resultado = await turnoComModelo(conversaId);
    return { mensagemUsuario, ...resultado };
  }

  async function decidirAcao(acaoId, aprovar) {
    if (typeof aprovar !== 'boolean') throw new ErroValidacao('Informe "aprovar": true ou false.');
    const acao = await store.obterAcao(acaoId);
    if (!acao) throw new ErroNaoEncontrado('Ação não encontrada.');
    if (acao.status !== 'pendente') throw new ErroConflito('Esta ação já foi decidida.');

    if (!aprovar) {
      const ok = await store.recusarAcao(acaoId);
      if (!ok) throw new ErroConflito('Esta ação já foi decidida.');
      const atualizada = await store.obterAcao(acaoId);
      const nota = montarNotaInternaAcao({ acao: atualizada, resultado: 'Ação recusada pelo Danilo.', aprovada: false });
      const passoRecusado = passoDaAcaoDecidida(atualizada || acao, { aprovada: false });
      try {
        await turnoComModelo(acao.conversa_id, { notaInterna: nota, passosIniciais: [passoRecusado] });
      } catch (erro) {
        logger.warn?.(`[acao] falha ao continuar após recusa: ${erro?.message || erro}`);
        await salvarResposta(acao.conversa_id, 'Tudo bem, não executei nada. Se quiser, posso tentar de outra forma.');
      }
      return { acao: await store.obterAcao(acaoId) };
    }

    const ehAutoMelhoria = acao.ferramenta === 'melhorar_codigo';
    if (!ehAutoMelhoria && !hub.estaOnline()) {
      throw new AgenteOfflineError(
        'O agente do PC está offline. A ação continua pendente. Inicie o DF Agent no Windows e clique em Confirmar de novo.',
      );
    }

    let args = {};
    try {
      args = JSON.parse(acao.argumentos || '{}');
    } catch {
      args = {};
    }

    const iniciou = await store.iniciarAcao(acaoId);
    if (!iniciou) throw new ErroConflito('Esta ação já foi decidida.');

    let statusFinal = 'executada';
    let resultadoTexto = '';
    if (ehAutoMelhoria) {
      try {
        const resultado = await executarAutoMelhoria({ args, config, logger });
        statusFinal = resultado.ok ? 'executada' : 'falhou';
        resultadoTexto = resultado.mensagem;
      } catch (erro) {
        statusFinal = 'falhou';
        resultadoTexto = `Nada foi publicado. A auto-melhoria falhou: ${erro?.message || 'erro desconhecido'}`;
      }
    } else {
      try {
        const timeoutMs = acao.ferramenta === 'instalar_pacote' ? config.tempoInstalacaoMs : config.tempoAgenteMs;
        const resultado = await hub.enviarComando(acao.ferramenta, args, { timeoutMs });
        if (resultado.ok) {
          statusFinal = 'executada';
          resultadoTexto = resultado.saida || '(ação concluída sem saída)';
        } else {
          statusFinal = 'falhou';
          resultadoTexto = resultado.erro || 'O agente no PC não conseguiu concluir a ação.';
        }
      } catch (erro) {
        statusFinal = 'falhou';
        resultadoTexto = erro?.message || 'Falha ao falar com o agente do PC.';
      }
    }

    await store.concluirAcao(acaoId, statusFinal, truncar(resultadoTexto, 20_000));
    const atualizada = await store.obterAcao(acaoId);
    const nota =
      statusFinal === 'executada'
        ? montarNotaInternaAcao({ acao: atualizada, resultado: resultadoTexto, aprovada: true })
        : montarNotaFalhaAcao({ acao: atualizada, erro: resultadoTexto });

    const passoAcao = passoDaAcaoDecidida(atualizada || acao, { aprovada: true, statusFinal, resultado: resultadoTexto });
    try {
      await turnoComModelo(acao.conversa_id, { notaInterna: nota, passosIniciais: [passoAcao] });
    } catch (erro) {
      logger.warn?.(`[acao] falha ao continuar após execução: ${erro?.message || erro}`);
      const fallback =
        statusFinal === 'executada'
          ? `A ação **${rotuloFerramenta(acao.ferramenta)}** foi executada, mas não consegui gerar a explicação com o modelo agora. Resultado:\n\n\`\`\`\n${truncar(resultadoTexto, 3000)}\n\`\`\``
          : `A ação **${rotuloFerramenta(acao.ferramenta)}** falhou: ${truncar(resultadoTexto, 1500)}`;
      await salvarResposta(acao.conversa_id, fallback);
    }
    return { acao: await store.obterAcao(acaoId) };
  }

  return {
    enviarMensagem,
    decidirAcao,
    gerarResumoSeNecessario,
  };
}
