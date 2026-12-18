// Controle simples de consumo de tokens. A estimativa usa caracteres/4 (sem
// dependência nova) e serve para decisões de contexto e para o resumo diário
// guardado no banco (Turso ou SQLite local).

export function estimarTokens(valor) {
  if (valor == null) return 0;
  const texto = typeof valor === 'string' ? valor : JSON.stringify(valor);
  if (!texto) return 0;
  return Math.max(1, Math.ceil(texto.length / 4));
}

export function estimarTokensMensagens(messages = [], tools = []) {
  let total = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    total += 4;
    total += estimarTokens(m?.content ?? '');
    if (m?.tool_calls) total += estimarTokens(m.tool_calls);
  }
  if (Array.isArray(tools) && tools.length) total += estimarTokens(tools);
  return total;
}

export function estimarTokensResposta(resposta) {
  if (!resposta) return 0;
  let total = estimarTokens(resposta.content ?? '');
  if (Array.isArray(resposta.toolCalls) && resposta.toolCalls.length) {
    total += estimarTokens(
      resposta.toolCalls.map((tc) => ({ name: tc.name, arguments: tc.arguments })),
    );
  }
  return total;
}

export function diaDeHoje(agora = Date.now()) {
  return new Date(agora).toISOString().slice(0, 10);
}

export function formatarEspera(ms) {
  const total = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  if (total < 60) return `${total}s`;
  const min = Math.floor(total / 60);
  const seg = total % 60;
  return seg ? `${min}min ${seg}s` : `${min}min`;
}

export function formatarHora(ms) {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'America/Sao_Paulo',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}
