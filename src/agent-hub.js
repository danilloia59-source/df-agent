import { randomUUID } from 'node:crypto';

const ESPERA_POLL_MS = 25_000;
const JANELA_ONLINE_MS = 55_000;
const LIMITE_SAIDA_PADRAO = 60_000;
const TEMPO_AGENTE_PADRAO_MS = 135_000;

export class AgenteOfflineError extends Error {
  constructor(mensagem = 'O agente do PC está offline. Inicie o DF Agent no Windows e tente de novo.') {
    super(mensagem);
    this.name = 'AgenteOfflineError';
    this.codigo = 'AGENTE_OFFLINE';
  }
}

export class AgenteTimeoutError extends Error {
  constructor(mensagem = 'O agente do PC não respondeu a tempo.') {
    super(mensagem);
    this.name = 'AgenteTimeoutError';
    this.codigo = 'AGENTE_TIMEOUT';
  }
}

function limitarTexto(valor, max) {
  const texto = String(valor ?? '');
  if (texto.length <= max) return texto;
  return `${texto.slice(0, max)}\n\n[texto cortado em ${max} caracteres]`;
}

function agenteIdValido(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_.:-]{3,80}$/.test(id);
}

function textoCurto(valor, max = 160) {
  return typeof valor === 'string' ? valor.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

/**
 * Hub de agentes: o agente no PC faz long-poll em /api/agente/poll.
 * O servidor enfileira comandos e resolve a promessa quando o resultado chega.
 * O agente continua fazendo poll enquanto executa um comando, então:
 *  - fica online no site/chat;
 *  - recebe "cancelar" para um comando em andamento;
 *  - o status mostra qual comando está rodando.
 */
export function criarHubAgentes({ limiteSaida = LIMITE_SAIDA_PADRAO } = {}) {
  const agentes = new Map();
  const comandos = new Map();
  let parado = false;

  function tocarAgente(agentId, info = {}) {
    let a = agentes.get(agentId);
    if (!a) {
      a = {
        id: agentId,
        hostname: '',
        workspace: '',
        versao: '',
        so: '',
        queue: [],
        waiters: new Set(),
        lastSeen: 0,
        connectedAt: Date.now(),
        emAndamento: null,
        pollToken: null,
      };
      agentes.set(agentId, a);
    }
    a.lastSeen = Date.now();
    if (info && typeof info === 'object') {
      if (info.hostname) a.hostname = textoCurto(info.hostname);
      if (info.workspace) a.workspace = textoCurto(info.workspace, 300);
      if (info.versao) a.versao = textoCurto(info.versao, 40);
      if (info.so) a.so = textoCurto(info.so, 80);
    }
    return a;
  }

  function acordar(a) {
    for (const finalizar of [...a.waiters]) finalizar();
  }

  function enfileirarCancelamento(agente, id) {
    if (!agente || !id) return;
    agente.queue.push({ tipo: 'cancelar', id });
    acordar(agente);
  }

  function estaOnline() {
    return Boolean(selecionarAgente());
  }

  function selecionarAgente(agentId = '') {
    const agora = Date.now();
    const online = [...agentes.values()].filter((a) => agora - a.lastSeen <= JANELA_ONLINE_MS && a.lastSeen > 0);
    if (agentId) {
      return online.find((a) => a.id === agentId) || null;
    }
    online.sort((x, y) => y.lastSeen - x.lastSeen);
    return online[0] || null;
  }

  async function poll(agentId, info = {}) {
    if (!agenteIdValido(agentId)) {
      const erro = new Error('agentId inválido.');
      erro.status = 400;
      throw erro;
    }
    if (parado) return null;
    const a = tocarAgente(agentId, info);
    // Só o poll mais recente deste agente entrega comandos. Se houver um poll
    // antigo pendurado (agente reiniciado ou conexão morta), ele é liberado
    // com ping para não "roubar" o comando da fila.
    const token = Symbol('poll');
    a.pollToken = token;
    acordar(a);
    const limite = Date.now() + ESPERA_POLL_MS;
    while (!parado && a.pollToken === token) {
      if (a.queue.length) {
        a.pollToken = null;
        const item = a.queue.shift();
        if (item?.tipo === 'comando') {
          const comando = comandos.get(item.id);
          if (comando) {
            comando.entregueEm = Date.now();
            a.emAndamento = { id: item.id, ferramenta: item.ferramenta, inicioEm: comando.entregueEm };
          }
        }
        return item;
      }
      const restante = limite - Date.now();
      if (restante <= 0) break;
      await new Promise((resolve) => {
        let finalizado = false;
        const finalizar = () => {
          if (finalizado) return;
          finalizado = true;
          clearTimeout(timer);
          a.waiters.delete(finalizar);
          resolve();
        };
        const timer = setTimeout(finalizar, restante);
        a.waiters.add(finalizar);
      });
    }
    if (a.pollToken === token) a.pollToken = null;
    if (parado) return { tipo: 'parar' };
    return null;
  }

  function enviarComando(ferramenta, argumentos, { agentId = '', timeoutMs = TEMPO_AGENTE_PADRAO_MS } = {}) {
    if (parado) return Promise.reject(new AgenteOfflineError('O servidor está encerrando.'));
    const agente = selecionarAgente(agentId);
    if (!agente) return Promise.reject(new AgenteOfflineError());
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const comando = {
        id,
        agenteId: agente.id,
        ferramenta,
        argumentos: argumentos && typeof argumentos === 'object' ? argumentos : {},
        aoResolver: null,
      };
      const timer = setTimeout(() => {
        comandos.delete(id);
        const indice = agente.queue.findIndex((c) => c.tipo === 'comando' && c.id === id);
        if (indice >= 0) {
          agente.queue.splice(indice, 1);
        } else {
          // Já está rodando no PC: pede o cancelamento para o processo ser encerrado.
          enfileirarCancelamento(agente, id);
        }
        if (agente.emAndamento?.id === id) agente.emAndamento = null;
        reject(
          new AgenteTimeoutError(
            'O comando no PC passou do tempo limite e foi cancelado. O agente continua online.',
          ),
        );
      }, timeoutMs);
      comando.aoResolver = (resultado) => {
        clearTimeout(timer);
        if (agente.emAndamento?.id === id) agente.emAndamento = null;
        resolve(resultado);
      };
      comandos.set(id, comando);
      agente.queue.push({ tipo: 'comando', id, ferramenta, argumentos: comando.argumentos });
      acordar(agente);
    });
  }

  function receberResultado(agentId, corpo = {}) {
    if (!agenteIdValido(agentId)) return false;
    const existente = agentes.get(agentId);
    if (existente) existente.lastSeen = Date.now();
    const id = typeof corpo?.id === 'string' ? corpo.id : '';
    if (existente && existente.emAndamento?.id === id) existente.emAndamento = null;
    const comando = comandos.get(id);
    if (!comando || comando.agenteId !== agentId) return false;
    comandos.delete(id);
    comando.aoResolver({
      ok: corpo.ok === true,
      saida: limitarTexto(corpo.saida ?? corpo.output ?? '', limiteSaida),
      erro: limitarTexto(corpo.erro ?? corpo.error ?? '', 4000),
    });
    return true;
  }

  /**
   * Cancela comandos em andamento (ou na fila) e devolve o chat na hora.
   * O agente continua online; recebe um pedido "cancelar" e mata o processo.
   */
  function cancelarComandos({ id = '', agentId = '' } = {}) {
    const alvoId = typeof id === 'string' ? id : '';
    const alvoAgente = typeof agentId === 'string' ? agentId : '';
    let cancelados = 0;
    for (const [cmdId, comando] of [...comandos]) {
      if (alvoId && cmdId !== alvoId) continue;
      if (alvoAgente && comando.agenteId !== alvoAgente) continue;
      const agente = agentes.get(comando.agenteId);
      comandos.delete(cmdId);
      if (agente) {
        const indice = agente.queue.findIndex((c) => c.tipo === 'comando' && c.id === cmdId);
        if (indice >= 0) {
          agente.queue.splice(indice, 1);
        } else {
          enfileirarCancelamento(agente, cmdId);
        }
        if (agente.emAndamento?.id === cmdId) agente.emAndamento = null;
      }
      comando.aoResolver({
        ok: false,
        saida: '',
        erro: 'Ação cancelada a pedido do Danilo. O agente continua online.',
      });
      cancelados++;
    }
    return cancelados;
  }

  function status() {
    const agora = Date.now();
    const agentesLista = [...agentes.values()]
      .map((a) => ({
        id: a.id,
        hostname: a.hostname,
        workspace: a.workspace,
        versao: a.versao,
        so: a.so,
        online: agora - a.lastSeen <= JANELA_ONLINE_MS,
        ultimoContatoEm: a.lastSeen,
        emAndamento: a.emAndamento ? { ...a.emAndamento } : null,
      }))
      .sort((x, y) => y.ultimoContatoEm - x.ultimoContatoEm);
    const online = agentesLista.filter((a) => a.online);
    return {
      online: online.length > 0,
      quantidade: online.length,
      comandosEmAndamento: online.filter((a) => a.emAndamento).length,
      agentes: agentesLista.slice(0, 10),
    };
  }

  function parar() {
    parado = true;
    for (const a of agentes.values()) acordar(a);
    for (const [id, comando] of comandos) {
      comandos.delete(id);
      comando.aoResolver({ ok: false, saida: '', erro: 'Servidor encerrado.' });
    }
  }

  return { poll, enviarComando, receberResultado, cancelarComandos, estaOnline, status, parar };
}
