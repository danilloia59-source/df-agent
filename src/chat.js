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
import { limitarHistorico, podarResultadosAntigos } from './contexto.js';
import { blocoParaModeloAnexo } from './anexos.js';
import { montarResumoDaTarefa } from './resumoTarefa.js';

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
  function historicoParaModelo(mensagens, anexosPorMensagem = new Map()) {
    // Mensagens com anexo podem passar do limite normal de caracteres para o
    // texto extraído (PDF/texto) caber até ATTACH_TEXT_MAX_CHARS; o teto total
    // do contexto continua valendo.
    const limitePorMensagem = config.mensagemMaxChars + config.anexoTextoMaxChars;
    const { mensagens: historico, omitidas } = limitarHistorico(
      mensagens.map((m) => {
        const blocos = (anexosPorMensagem.get(m.id) || []).map((a) =>
          blocoParaModeloAnexo(a, { textoMaxChars: config.anexoTextoMaxChars }),
        );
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
    const { historico, omitidas } = historicoParaModelo(mensagens, anexosPorMensagem);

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
    return [{ role: 'system', content: sistema }, ...historico];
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
    return {
      ferramenta: acao.ferramenta,
      args,
      ok: aprovada && statusFinal === 'executada',
      erro: aprovada && statusFinal !== 'executada' ? resultado : '',
      recusado: !aprovada,
      resumo: args.resumo || '',
    };
  }

  async function executarFerramentaSegura(nome, args, { conversaId }) {
    if (nome === 'salvar_memoria') {
      const duplicada = await store.buscarMemoriaDuplicada(args.tipo, args.conteudo);
      if (duplicada) {
        await store.tocarMemoria(duplicada.id);
        return `Memória já existente (${args.tipo}) atualizada: ${args.conteudo}`;
      }
      await store.adicionarMemoria({ tipo: args.tipo, conteudo: args.conteudo, origemConversaId: conversaId });
      return `Memória salva como ${args.tipo}: ${args.conteudo}`;
    }
    if (nome === 'pesquisar_web') {
      return pesquisarWeb(args.consulta, { tavilyApiKey: config.tavilyApiKey });
    }
    if (nome === 'consultar_github') {
      return consultarGitHub(args, { token: config.githubToken });
    }
    if (nome === 'backup_codeberg') {
      const backup = await executarBackupCodeberg({ config, logger });
      if (!backup.ok) throw new Error(backup.mensagem);
      return backup.mensagem;
    }
    if (FERRAMENTAS_AGENTE.has(nome)) {
      if (!hub.estaOnline()) {
        throw new AgenteOfflineError(
          'O agente do PC está offline. Peça ao Danilo para iniciar o DF Agent no Windows e tente de novo quando aparecer "Agente online" no topo do chat.',
        );
      }
      const timeoutMs = nome === 'instalar_pacote' ? config.tempoInstalacaoMs : config.tempoAgenteMs;
      const resultado = await hub.enviarComando(nome, args, { timeoutMs });
      if (!resultado.ok) {
        throw new Error(resultado.erro || 'O agente no PC não conseguiu concluir a ação.');
      }
      return resultado.saida || '(ação concluída sem saída)';
    }
    throw new Error(`Ferramenta não permitida: ${nome}`);
  }

  async function turnoComModelo(conversaId, { notaInterna = null, passosIniciais = [] } = {}) {
    const mensagens = await montarMensagensBase(conversaId);
    if (notaInterna) mensagens.push({ role: 'user', content: notaInterna });

    const passos = [...passosIniciais];
    const maxPassos = config.maxPassos;
    let avisoFallback = null;
    for (let passo = 0; passo < maxPassos; passo++) {
      // Em tarefas longas, encurta resultados antigos para não estourar o contexto.
      const { mensagens: paraModelo } = podarResultadosAntigos(mensagens, { maxChars: config.contextoMaxChars });
      const resposta = await llm.chat({
        messages: paraModelo,
        tools: DEFINICOES_FERRAMENTAS,
        maxTokens: config.llm.maxTokens,
      });

      if (resposta.fallback) avisoFallback = resposta.fallback;
      if (!resposta.toolCalls || resposta.toolCalls.length === 0) {
        const resumo = montarResumoDaTarefa({ passos, maxPassos });
        const textoResposta = resposta.content || '';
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
          passoPendente = { ferramenta: tc.name, args, ok: false, pendente: true, resumo: args.resumo || '' };
          break;
        }

        try {
          const resultado = await executarFerramentaSegura(tc.name, args, { conversaId });
          passos.push({ ferramenta: tc.name, args, ok: true });
          mensagens.push({ role: 'tool', tool_call_id: tc.id, content: truncar(resultado, LIMITE_RESULTADO) });
        } catch (erro) {
          const texto = erro?.name === 'AgenteOfflineError' ? erro.message : erro?.message || 'falha desconhecida';
          passos.push({ ferramenta: tc.name, args, ok: false, erro: texto });
          mensagens.push({ role: 'tool', tool_call_id: tc.id, content: `ERRO: ${texto}` });
        }
      }

      if (acaoPendente) {
        if (passoPendente) passos.push(passoPendente);
        const base = (resposta.content || '').trim() ||
          'Vou precisar da sua confirmação antes de continuar. Confira a ação abaixo e clique em **Confirmar** ou **Recusar**.';
        const conteudo = avisoFallback ? `${linhaAvisoFallback(avisoFallback)}\n\n${base}` : base;
        const resumo = montarResumoDaTarefa({ passos, maxPassos });
        const mensagem = await salvarResposta(conversaId, conteudo, resumo);
        await gerarResumoSeNecessario(conversaId);
        return { mensagem, acaoPendente };
      }
    }

    const resumoLimite = montarResumoDaTarefa({ passos, limiteAtingido: true, maxPassos });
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
