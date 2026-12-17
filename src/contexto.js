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
