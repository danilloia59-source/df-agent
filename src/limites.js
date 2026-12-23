// Leitura dos limites informados pelo provedor (Retry-After, "try again in
// 1.56s", "resets at 21h" etc.). Usado para esperar quando a espera é curta ou
// marcar o provedor como "sem cota" até o reset quando o limite é longo/diário.

import { formatarEspera, formatarHora } from './consumo.js';

const UNIDADES = {
  ms: 1,
  s: 1000,
  seg: 1000,
  segundo: 1000,
  segundos: 1000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minuto: 60_000,
  minutos: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hora: 3_600_000,
  horas: 3_600_000,
};

function unidadeMs(unidade) {
  return UNIDADES[String(unidade || 's').toLowerCase()] || 1000;
}

// "1m2.5s", "1h2m", "2.5s", "750ms"
export function duracaoParaMs(texto) {
  const t = String(texto || '').trim().toLowerCase();
  if (!t) return 0;
  if (/^\d+(?:[.,]\d+)?$/.test(t)) return Math.round(Number(t.replace(',', '.')) * 1000);
  let total = 0;
  let achou = false;
  const re = /(\d+(?:[.,]\d+)?)\s*(ms|s|seg(?:undos?)?|m|min(?:utos?)?|h|hrs?|horas?)/g;
  let m;
  while ((m = re.exec(t))) {
    achou = true;
    total += Number(m[1].replace(',', '.')) * unidadeMs(m[2]);
  }
  return achou ? Math.round(total) : 0;
}

function duracaoEmTexto(detalhe) {
  const texto = String(detalhe || '');
  const padroes = [
    /(?:please\s+)?try again in\s+([0-9.,]+\s*(?:ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?))/i,
    /(?:tente|tentar)\s+(?:de novo\s+)?em\s+([0-9.,]+\s*(?:ms|s|seg(?:undos?)?|m|min(?:utos?)?|h|horas?))/i,
    /(?:retry[- ]after|wait|aguarde)\s*:?\s*([0-9.,]+\s*(?:ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?))/i,
    /(?:em|in)\s+(?:cerca de\s+|about\s+)?([0-9.,]+\s*(?:s|seg(?:undos?)?|m|min(?:utos?)?|h|horas?))\b/i,
  ];
  for (const re of padroes) {
    const m = texto.match(re);
    if (m) {
      const ms = duracaoParaMs(m[1]);
      if (ms > 0) return ms;
    }
  }
  return 0;
}

// "resets at 21:00", "resets at 9pm", "reset at 2026-12-17T21:00:00Z", "volta 21h"
function resetEmTexto(detalhe, agora) {
  const texto = String(detalhe || '');
  // Data ISO completa
  const iso = texto.match(
    /(?:reset(?:s)?|volta|reinicia)\w*\s+(?:at|em|às|as)?\s*(\d{4}-\d{2}-\d{2}[T ][0-9:.]+(?:Z|[+-]\d{2}:?\d{2})?)/i,
  );
  if (iso) {
    const ts = Date.parse(iso[1].replace(' ', 'T'));
    if (Number.isFinite(ts)) return ts > agora ? ts : ts + 24 * 3600_000;
  }
  // Hora do dia: "resets at 3pm", "resets at 21:00", "resets at 3:30 pm", "volta 21h"
  const hora = texto.match(
    /(?:reset(?:s)?|volta|reinicia)\w*\s+(?:at|em|às|as)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i,
  );
  if (hora) {
    let h = Number(hora[1]);
    const min = Number(hora[2] || 0);
    const suf = String(hora[3] || '').toLowerCase();
    if (suf === 'pm' && h < 12) h += 12;
    if (suf === 'am' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      const d = new Date(agora);
      d.setHours(h, min, 0, 0);
      let ts = d.getTime();
      if (ts <= agora) ts += 24 * 3600_000;
      return ts;
    }
  }
  // "resets at 21h" (hora com sufixo h)
  const horaH = texto.match(/(?:reset(?:s)?|volta|reinicia)\w*\s+(?:at|em|às|as)?\s*(\d{1,2})\s*h\b/i);
  if (horaH) {
    const h = Number(horaH[1]);
    if (h >= 0 && h <= 23) {
      const d = new Date(agora);
      d.setHours(h, 0, 0, 0);
      let ts = d.getTime();
      if (ts <= agora) ts += 24 * 3600_000;
      return ts;
    }
  }
  return 0;
}

function cabecalho(headers, nome) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(nome) || '');
  const alvo = String(nome).toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === alvo) return String(v ?? '');
  }
  return '';
}

export function lerRetryAfter(headers, agora = Date.now()) {
  for (const nome of ['retry-after', 'x-ratelimit-reset-tokens', 'x-ratelimit-reset-requests']) {
    const valor = cabecalho(headers, nome).trim();
    if (!valor) continue;
    if (/^\d+(?:[.,]\d+)?$/.test(valor)) {
      // Retry-After numérico é em segundos; os x-ratelimit-reset-* costumam ser duração ("1m2s")
      const ms = nome === 'retry-after' ? Number(valor.replace(',', '.')) * 1000 : duracaoParaMs(valor);
      if (ms > 0) return Math.round(ms);
    }
    const data = Date.parse(valor);
    if (Number.isFinite(data)) {
      const ms = data - agora;
      if (ms > 0) return ms;
    }
    const dur = duracaoParaMs(valor);
    if (dur > 0) return dur;
  }
  return 0;
}

/**
 * Analisa uma resposta de limite (429/503) e devolve:
 *  { esperaMs, resetEm, limiteDiario, porMinuto }
 * esperaMs é a espera curta para tentar de novo o mesmo provedor.
 * resetEm é o horário (ms) em que o provedor volta, quando informado.
 */
export function analisarLimite({
  status = 0,
  headers = null,
  detalhe = '',
  agora = Date.now(),
  tetoMs = 60_000,
  cooldownPadraoMs = 6 * 3600_000,
} = {}) {
  const texto = String(detalhe || '');
  const retryHeader = lerRetryAfter(headers, agora);
  const esperaTexto = duracaoEmTexto(texto);
  const resetTexto = resetEmTexto(texto, agora);
  const limiteDiario =
    /\b(daily|per day|tokens? per day|day limit|di[aá]ri[oa]|por dia|cota do dia)\b/i.test(texto) ||
    /\breset(?:s)?\s+at\b/i.test(texto) ||
    Boolean(resetTexto);
  const porMinuto =
    /\b(per minute|tokens? per minute|\/\s*min|por minuto|minute limit|tpm)\b/i.test(texto);

  let esperaMs = retryHeader || esperaTexto || 0;
  let resetEm = resetTexto || 0;
  const resetInformado = Boolean(resetEm || (retryHeader > tetoMs) || (esperaTexto > tetoMs));
  if (!resetEm && esperaMs > tetoMs) resetEm = agora + esperaMs;
  if (!resetEm && limiteDiario && esperaMs > 0) resetEm = agora + esperaMs;
  if (!esperaMs && resetEm) esperaMs = Math.max(0, resetEm - agora);
  if ((limiteDiario || esperaMs > tetoMs) && !resetEm) resetEm = agora + cooldownPadraoMs;
  if (status && status !== 429 && status !== 503) {
    return { esperaMs: 0, resetEm: 0, limiteDiario: false, porMinuto: false, resetInformado: false };
  }
  return { esperaMs, resetEm, limiteDiario, porMinuto, resetInformado };
}

// Frase curta do motivo para o diagnóstico no chat (em português, sem chaves).
export function motivoDiagnostico(erro, { agora = Date.now() } = {}) {
  if (!erro) return 'não respondeu';
  const status = Number(erro.status || 0);
  const detalhe = String(erro.detalhe || '');
  const analise = erro.analise || {};
  const resetEm = Number(analise.resetEm || erro.resetEm || 0);
  const esperaMs = Number(analise.esperaMs || erro.esperaMs || 0);
  if (analise.limiteDiario || resetEm) {
    const ate = resetEm || erro.semCotaAte || analise.resetEm || 0;
    return ate ? `limite diário, volta ${formatarHora(ate)}` : 'limite diário';
  }
  // Provedor colocado em espera depois de chave recusada, falta de créditos,
  // modelo inexistente ou timeout: mostra o motivo real, não "sem cota".
  if (erro.bloqueado) {
    if (erro.motivo) return erro.motivo;
    if (status === 401 || status === 403) return 'chave recusada';
    if (status === 402) return 'sem créditos';
    if (status === 404) return 'modelo não encontrado';
    return 'falhou agora';
  }
  if (erro.semCotaAte && erro.semCotaAte > agora) {
    return `sem cota até ${formatarHora(erro.semCotaAte)}`;
  }
  if (status === 429) {
    if (analise.porMinuto || /tokens? per minute|por minuto/i.test(detalhe)) {
      const espera = esperaMs > 0 ? `, tente em ${formatarEspera(esperaMs)}` : '';
      const limite = /8000|8[.,]?000|8 mil/.test(detalhe) ? '8 mil tokens/min' : 'limite de tokens/min';
      return `${limite}${espera}`;
    }
    if (esperaMs > 0) return `limite de uso, tente em ${formatarEspera(esperaMs)}`;
    return 'limite de uso atingido';
  }
  if (status === 401 || status === 403) return 'chave recusada';
  if (status === 402) return 'sem créditos';
  if (status === 404) return 'modelo não encontrado';
  if (status === 400 || status === 413) return 'pedido recusado pelo provedor';
  if (status >= 500) return 'instabilidade no provedor';
  if (erro.vazia || /vazia/i.test(detalhe)) return 'resposta vazia';
  if (erro.truncada) return 'resposta cortada';
  const msg = String(erro.message || '');
  if (/demorou demais/i.test(msg)) return 'sem resposta a tempo';
  if (/não consegui falar/i.test(msg)) return 'sem conexão';
  return 'falhou agora';
}
