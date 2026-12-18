// Corte de histórico antes de enviar ao modelo. Mantém o pedido dentro de um
// tamanho seguro para provedores gratuitos (que devolvem HTTP 413 ou 400
// quando o contexto passa do limite).

const SUFIXO_CORTE = '\n[... texto cortado ...]';

export function truncarTexto(texto, max) {
  const t = String(texto ?? '');
  const limite = Math.max(0, Math.floor(Number(max) || 0));
  if (t.length <= limite) return t;
  if (limite <= SUFIXO_CORTE.length) return t.slice(0, limite);
  return `${t.slice(0, limite - SUFIXO_CORTE.length)}${SUFIXO_CORTE}`;
}

/**
 * Limita o histórico a:
 *  - no máximo `limiteMensagens` mensagens (as mais recentes);
 *  - no máximo `maxCharsPorMensagem` caracteres em cada mensagem;
 *  - no máximo `maxCharsTotal` caracteres somando as mensagens.
 * A mensagem mais recente é sempre mantida (cortada se preciso).
 * Devolve `{ mensagens, omitidas }`, em ordem cronológica.
 */
export function limitarHistorico(
  mensagens,
  { limiteMensagens = 20, maxCharsPorMensagem = 4000, maxCharsTotal = 24000 } = {},
) {
  const lista = Array.isArray(mensagens) ? mensagens : [];
  const limite = Math.max(1, Math.floor(Number(limiteMensagens) || 1));
  const porMensagem = Math.max(1, Math.floor(Number(maxCharsPorMensagem) || 1));
  const total = Math.max(1, Math.floor(Number(maxCharsTotal) || 1));

  const selecionadas = lista.slice(Math.max(0, lista.length - limite)).map((m) => ({
    ...m,
    content: truncarTexto(m.content, porMensagem),
  }));

  const mantidas = [];
  let usado = 0;
  for (let i = selecionadas.length - 1; i >= 0; i--) {
    const m = selecionadas[i];
    const restante = total - usado;
    if (restante <= 0) break;
    if (m.content.length <= restante) {
      mantidas.unshift(m);
      usado += m.content.length;
    } else if (mantidas.length === 0) {
      mantidas.unshift({ ...m, content: truncarTexto(m.content, restante) });
      usado += restante;
    } else {
      break;
    }
  }

  return { mensagens: mantidas, omitidas: lista.length - mantidas.length };
}

/**
 * Mantém o turno dentro do limite de contexto quando uma tarefa longa acumula
 * muitos resultados de ferramentas. Encurta os resultados de ferramentas mais
 * antigos (mantendo a estrutura role/tool_call_id), sem mexer nos mais recentes.
 */
export function podarResultadosAntigos(
  mensagens,
  { maxChars = 24000, manterRecentes = 2, maxCharsPorResultado = 1200 } = {},
) {
  const lista = Array.isArray(mensagens) ? mensagens : [];
  const tamanho = (m) => String(m?.content ?? '').length;
  const indicesTool = [];
  let total = 0;
  lista.forEach((m, i) => {
    if (m?.role === 'tool') {
      indicesTool.push(i);
      total += tamanho(m);
    }
  });
  const limiteTotal = Math.max(1, Math.floor(Number(maxChars) || 1));
  if (total <= limiteTotal || !indicesTool.length) return { mensagens: lista, cortadas: 0 };

  const protegidos = new Set(indicesTool.slice(-Math.max(0, Math.floor(Number(manterRecentes) || 0))));
  const saida = lista.slice();
  let cortadas = 0;

  for (const limite of [maxCharsPorResultado, 400]) {
    for (const i of indicesTool) {
      if (total <= limiteTotal) break;
      if (protegidos.has(i)) continue;
      const conteudo = String(saida[i]?.content ?? '');
      if (conteudo.length <= limite) continue;
      const novo = `${truncarTexto(conteudo, limite)}\n[resultado antigo resumido para caber no contexto]`;
      total -= conteudo.length - novo.length;
      saida[i] = { ...saida[i], content: novo };
      cortadas++;
    }
    if (total <= limiteTotal) break;
  }

  return { mensagens: saida, cortadas };
}

/**
 * Corta o texto no limite, sem partir palavra no meio (prefere o último espaço
 * antes do limite). Usado na compactação de contexto.
 */
export function truncarEmPalavra(texto, max, sufixo = SUFIXO_CORTE) {
  const t = String(texto ?? '');
  const limite = Math.max(0, Math.floor(Number(max) || 0));
  if (t.length <= limite) return t;
  const tamSufixo = String(sufixo || '').length;
  const espacoParaTexto = Math.max(0, limite - tamSufixo);
  if (espacoParaTexto <= 0) return t.slice(0, limite);
  const trecho = t.slice(0, espacoParaTexto);
  const ultimoEspaco = Math.max(trecho.lastIndexOf(' '), trecho.lastIndexOf('\n'), trecho.lastIndexOf('\t'));
  const base = ultimoEspaco > Math.floor(espacoParaTexto * 0.5) ? trecho.slice(0, ultimoEspaco) : trecho;
  return `${base.trimEnd()}${sufixo}`;
}

/**
 * Compactação em etapas para caber no contexto/TPM: encurta resultados antigos
 * de ferramentas e mensagens antigas grandes, sem cortar palavra no meio.
 * Nunca mexe no prompt de sistema (memória) nem nas duas últimas mensagens.
 * Devolve { mensagens, reduzido, cortadas }.
 */
export function compactarMensagens(mensagens, { nivel = 1, maxChars = 24_000 } = {}) {
  const lista = Array.isArray(mensagens) ? mensagens.map((m) => ({ ...m })) : [];
  if (lista.length <= 1) return { mensagens: lista, reduzido: false, cortadas: 0 };
  const antes = JSON.stringify(lista);
  let cortadas = 0;
  const limitesResultado = nivel <= 1 ? [1500, 700] : nivel === 2 ? [600, 200] : [150, 60];
  const limiteMensagemAntiga = nivel <= 1 ? 1600 : nivel === 2 ? 700 : 280;
  const resultado = podarResultadosAntigos(lista, {
    maxChars: Math.max(1, Math.floor(Number(maxChars) || 1)),
    manterRecentes: 2,
    maxCharsPorResultado: limitesResultado[0],
  });
  cortadas += resultado.cortadas;
  const saida = resultado.mensagens;
  // Protege a última mensagem do usuário (pedido atual) de qualquer corte.
  let ultimoUsuario = -1;
  for (let i = saida.length - 1; i >= 0; i--) {
    if (saida[i]?.role === 'user') {
      ultimoUsuario = i;
      break;
    }
  }
  // Encurta mensagens antigas (não sistema, não as duas últimas), em palavra inteira.
  for (let i = 1; i < saida.length - 2; i++) {
    const m = saida[i];
    if (!m || m.role === 'system' || i === ultimoUsuario) continue;
    const conteudo = String(m.content ?? '');
    const limite = m.role === 'tool' ? limitesResultado[limitesResultado.length - 1] : limiteMensagemAntiga;
    if (conteudo.length > limite) {
      const sufixo = m.role === 'tool' ? '\n[resultado antigo resumido para caber no contexto]' : '\n[trecho antigo resumido para caber no contexto]';
      saida[i] = { ...m, content: truncarEmPalavra(conteudo, limite, sufixo) };
      cortadas++;
    }
  }
  const reduzido = JSON.stringify(saida) !== antes;
  return { mensagens: saida, reduzido, cortadas };
}
