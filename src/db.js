import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sessoes (
    token_hash TEXT PRIMARY KEY,
    criado_em INTEGER NOT NULL,
    expira_em INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS conversas (
    id TEXT PRIMARY KEY,
    titulo TEXT NOT NULL,
    criada_em INTEGER NOT NULL,
    atualizada_em INTEGER NOT NULL,
    resumida_ate INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS mensagens (
    id TEXT PRIMARY KEY,
    conversa_id TEXT NOT NULL,
    papel TEXT NOT NULL,
    conteudo TEXT NOT NULL,
    resumo TEXT,
    criada_em INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_mensagens_conversa ON mensagens(conversa_id, criada_em)`,
  `CREATE TABLE IF NOT EXISTS memorias (
    id TEXT PRIMARY KEY,
    tipo TEXT NOT NULL,
    conteudo TEXT NOT NULL,
    origem_conversa_id TEXT,
    criada_em INTEGER NOT NULL,
    atualizada_em INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memorias_tipo ON memorias(tipo)`,
  `CREATE TABLE IF NOT EXISTS acoes (
    id TEXT PRIMARY KEY,
    conversa_id TEXT NOT NULL,
    ferramenta TEXT NOT NULL,
    argumentos TEXT NOT NULL,
    descricao TEXT NOT NULL,
    risco TEXT NOT NULL,
    categoria TEXT NOT NULL,
    status TEXT NOT NULL,
    resultado TEXT,
    criada_em INTEGER NOT NULL,
    decidida_em INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_acoes_conversa ON acoes(conversa_id, criada_em)`,
  `CREATE TABLE IF NOT EXISTS anexos (
    id TEXT PRIMARY KEY,
    conversa_id TEXT,
    mensagem_id TEXT,
    nome TEXT NOT NULL,
    tipo TEXT NOT NULL,
    categoria TEXT NOT NULL,
    tamanho INTEGER NOT NULL,
    arquivo TEXT NOT NULL,
    texto TEXT,
    aviso TEXT,
    pc_caminho TEXT,
    pc_erro TEXT,
    criada_em INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_anexos_conversa ON anexos(conversa_id, criada_em)`,
  `CREATE INDEX IF NOT EXISTS idx_anexos_mensagem ON anexos(mensagem_id)`,
  `CREATE TABLE IF NOT EXISTS ajustes (
    chave TEXT PRIMARY KEY,
    valor TEXT NOT NULL,
    atualizada_em INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS consumo_tokens (
    dia TEXT NOT NULL,
    provedor TEXT NOT NULL,
    modelo TEXT NOT NULL,
    chamadas INTEGER NOT NULL DEFAULT 0,
    tokens_pedido INTEGER NOT NULL DEFAULT 0,
    tokens_resposta INTEGER NOT NULL DEFAULT 0,
    atualizado_em INTEGER NOT NULL,
    PRIMARY KEY (dia, provedor, modelo)
  )`,
];

function agoraMs() {
  return Date.now();
}

/**
 * Abre o banco. Usa SQLite local (node:sqlite) por padrão e Turso/libSQL
 * quando TURSO_DATABASE_URL está definida, para manter os dados na nuvem
 * mesmo em hosts com disco efêmero (como o plano free do Render).
 */
export async function abrirBanco(config) {
  let all;
  let run;
  let fechar;
  let backend;

  if (config.dbUrl) {
    const { createClient } = await import('@libsql/client');
    const client = createClient({
      url: config.dbUrl,
      authToken: config.dbAuthToken || undefined,
    });
    const executar = async (sql, args = []) => {
      const res = await client.execute({ sql, args });
      const linhas = (res.rows || []).map((linha) => {
        const obj = {};
        for (const coluna of res.columns || []) obj[coluna] = linha[coluna];
        return obj;
      });
      return { linhas, mudancas: Number(res.rowsAffected || 0) };
    };
    all = async (sql, args = []) => (await executar(sql, args)).linhas;
    run = async (sql, args = []) => {
      const r = await executar(sql, args);
      return { mudancas: r.mudancas };
    };
    backend = config.dbUrl.startsWith('file:') ? 'libsql-local' : 'turso';
    for (const stmt of SCHEMA) await client.execute(stmt);
    fechar = () => {
      try {
        client.close();
      } catch {
        /* já fechado */
      }
    };
  } else {
    const { DatabaseSync } = await import('node:sqlite');
    mkdirSync(config.dataDir, { recursive: true });
    const db = new DatabaseSync(join(config.dataDir, 'df-agent.db'));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    for (const stmt of SCHEMA) db.exec(stmt);
    all = async (sql, args = []) => db.prepare(sql).all(...args);
    run = async (sql, args = []) => {
      const r = db.prepare(sql).run(...args);
      return { mudancas: Number(r.changes || 0) };
    };
    backend = 'sqlite';
    fechar = () => {
      try {
        db.close();
      } catch {
        /* já fechado */
      }
    };
  }

  const get = async (sql, args = []) => (await all(sql, args))[0] ?? null;

  // Bancos já existentes (sqlite/Turso) ganham a coluna nova sem perder dados.
  try {
    const colunas = await all('PRAGMA table_info(mensagens)');
    if (!colunas.some((c) => c.name === 'resumo')) {
      await run('ALTER TABLE mensagens ADD COLUMN resumo TEXT');
    }
  } catch {
    /* se o PRAGMA não estiver disponível, o CREATE TABLE acima já cobre bancos novos */
  }

  return {
    backend,
    all,
    get,
    run,
    fechar,

    // ---------------------------------------------------------------- sessões
    async criarSessao(tokenHash, expiraEm) {
      await run('INSERT INTO sessoes (token_hash, criado_em, expira_em) VALUES (?, ?, ?)', [
        tokenHash,
        agoraMs(),
        expiraEm,
      ]);
    },
    async obterSessao(tokenHash, agora = agoraMs()) {
      return get('SELECT token_hash, criado_em, expira_em FROM sessoes WHERE token_hash = ? AND expira_em > ?', [
        tokenHash,
        agora,
      ]);
    },
    async excluirSessao(tokenHash) {
      await run('DELETE FROM sessoes WHERE token_hash = ?', [tokenHash]);
    },
    async limparSessoesExpiradas(agora = agoraMs()) {
      await run('DELETE FROM sessoes WHERE expira_em <= ?', [agora]);
    },

    // ------------------------------------------------------------ conversas
    async listarConversas() {
      return all(
        `SELECT c.id, c.titulo, c.criada_em, c.atualizada_em, c.resumida_ate,
          (SELECT COUNT(*) FROM mensagens m WHERE m.conversa_id = c.id) AS total_mensagens,
          (SELECT m.conteudo FROM mensagens m WHERE m.conversa_id = c.id
             ORDER BY m.criada_em DESC, m.rowid DESC LIMIT 1) AS ultima_mensagem
         FROM conversas c
         ORDER BY c.atualizada_em DESC, c.rowid DESC`,
      );
    },
    async criarConversa(titulo = 'Nova conversa') {
      const id = randomUUID();
      const ts = agoraMs();
      await run('INSERT INTO conversas (id, titulo, criada_em, atualizada_em, resumida_ate) VALUES (?, ?, ?, ?, 0)', [
        id,
        titulo,
        ts,
        ts,
      ]);
      return get('SELECT * FROM conversas WHERE id = ?', [id]);
    },
    async obterConversa(id) {
      return get('SELECT * FROM conversas WHERE id = ?', [id]);
    },
    async atualizarTituloConversa(id, titulo, ts = agoraMs()) {
      await run('UPDATE conversas SET titulo = ?, atualizada_em = ? WHERE id = ?', [titulo, ts, id]);
    },
    async tocarConversa(id, ts = agoraMs()) {
      await run('UPDATE conversas SET atualizada_em = ? WHERE id = ?', [ts, id]);
    },
    async definirResumidaAte(id, total) {
      await run('UPDATE conversas SET resumida_ate = ? WHERE id = ?', [total, id]);
    },
    async excluirConversa(id) {
      await run("DELETE FROM memorias WHERE origem_conversa_id = ? AND tipo = 'resumo'", [id]);
      await run('DELETE FROM anexos WHERE conversa_id = ?', [id]);
      await run('DELETE FROM acoes WHERE conversa_id = ?', [id]);
      await run('DELETE FROM mensagens WHERE conversa_id = ?', [id]);
      const r = await run('DELETE FROM conversas WHERE id = ?', [id]);
      return r.mudancas > 0;
    },

    // -------------------------------------------------------------- consumo
    async registrarConsumo({
      provedor,
      modelo,
      tokensPedido = 0,
      tokensResposta = 0,
      chamadas = 1,
      dia = new Date().toISOString().slice(0, 10),
      ts = agoraMs(),
    }) {
      await run(
        `INSERT INTO consumo_tokens (dia, provedor, modelo, chamadas, tokens_pedido, tokens_resposta, atualizado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(dia, provedor, modelo) DO UPDATE SET
           chamadas = chamadas + excluded.chamadas,
           tokens_pedido = tokens_pedido + excluded.tokens_pedido,
           tokens_resposta = tokens_resposta + excluded.tokens_resposta,
           atualizado_em = excluded.atualizado_em`,
        [
          String(dia),
          String(provedor || 'desconhecido'),
          String(modelo || 'desconhecido'),
          Math.max(0, Math.floor(Number(chamadas) || 0)),
          Math.max(0, Math.floor(Number(tokensPedido) || 0)),
          Math.max(0, Math.floor(Number(tokensResposta) || 0)),
          ts,
        ],
      );
    },
    async listarConsumoDia(dia = new Date().toISOString().slice(0, 10)) {
      return all(
        'SELECT dia, provedor, modelo, chamadas, tokens_pedido, tokens_resposta, atualizado_em FROM consumo_tokens WHERE dia = ? ORDER BY provedor ASC, modelo ASC',
        [String(dia)],
      );
    },

    // -------------------------------------------------------------- ajustes
    async obterAjuste(chave) {
      return get('SELECT chave, valor, atualizada_em FROM ajustes WHERE chave = ?', [chave]);
    },
    async definirAjuste(chave, valor, ts = agoraMs()) {
      await run(
        `INSERT INTO ajustes (chave, valor, atualizada_em) VALUES (?, ?, ?)
         ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, atualizada_em = excluded.atualizada_em`,
        [chave, String(valor ?? ''), ts],
      );
      return get('SELECT chave, valor, atualizada_em FROM ajustes WHERE chave = ?', [chave]);
    },

    // ------------------------------------------------------------ mensagens
    async listarMensagens(conversaId) {
      return all(
        'SELECT id, papel, conteudo, resumo, criada_em FROM mensagens WHERE conversa_id = ? ORDER BY criada_em ASC, rowid ASC',
        [conversaId],
      );
    },
    async adicionarMensagem(conversaId, papel, conteudo, ts = agoraMs(), resumo = null) {
      const id = randomUUID();
      const resumoLimpo = typeof resumo === 'string' && resumo.trim() ? resumo.trim() : null;
      await run('INSERT INTO mensagens (id, conversa_id, papel, conteudo, resumo, criada_em) VALUES (?, ?, ?, ?, ?, ?)', [
        id,
        conversaId,
        papel,
        conteudo,
        resumoLimpo,
        ts,
      ]);
      await run('UPDATE conversas SET atualizada_em = ? WHERE id = ?', [ts, conversaId]);
      return { id, conversa_id: conversaId, papel, conteudo, resumo: resumoLimpo, criada_em: ts };
    },
    async contarMensagens(conversaId) {
      const linha = await get('SELECT COUNT(*) AS total FROM mensagens WHERE conversa_id = ?', [conversaId]);
      return Number(linha?.total || 0);
    },

    // -------------------------------------------------------------- memórias
    async listarMemorias() {
      return all('SELECT * FROM memorias ORDER BY criada_em DESC, rowid DESC');
    },
    async buscarMemoriaDuplicada(tipo, conteudo) {
      return get(
        'SELECT * FROM memorias WHERE tipo = ? AND lower(trim(conteudo)) = lower(trim(?)) LIMIT 1',
        [tipo, conteudo],
      );
    },
    async adicionarMemoria({ tipo, conteudo, origemConversaId = null, ts = agoraMs() }) {
      const id = randomUUID();
      await run(
        'INSERT INTO memorias (id, tipo, conteudo, origem_conversa_id, criada_em, atualizada_em) VALUES (?, ?, ?, ?, ?, ?)',
        [id, tipo, conteudo, origemConversaId, ts, ts],
      );
      return get('SELECT * FROM memorias WHERE id = ?', [id]);
    },
    async tocarMemoria(id, ts = agoraMs()) {
      await run('UPDATE memorias SET atualizada_em = ? WHERE id = ?', [ts, id]);
    },
    async excluirMemoria(id) {
      const r = await run('DELETE FROM memorias WHERE id = ?', [id]);
      return r.mudancas > 0;
    },
    async salvarResumoConversa(conversaId, conteudo, ts = agoraMs()) {
      const existente = await get(
        "SELECT * FROM memorias WHERE tipo = 'resumo' AND origem_conversa_id = ? LIMIT 1",
        [conversaId],
      );
      if (existente) {
        await run('UPDATE memorias SET conteudo = ?, atualizada_em = ? WHERE id = ?', [conteudo, ts, existente.id]);
        return get('SELECT * FROM memorias WHERE id = ?', [existente.id]);
      }
      return this.adicionarMemoria({ tipo: 'resumo', conteudo, origemConversaId: conversaId, ts });
    },

    // --------------------------------------------------------------- anexos
    async criarAnexo({ id, nome, tipo, categoria, tamanho, arquivo, texto = null, aviso = null, pcCaminho = null, pcErro = null, ts = agoraMs() }) {
      await run(
        `INSERT INTO anexos (id, conversa_id, mensagem_id, nome, tipo, categoria, tamanho, arquivo, texto, aviso, pc_caminho, pc_erro, criada_em)
         VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, nome, tipo, categoria, tamanho, arquivo, texto, aviso, pcCaminho, pcErro, ts],
      );
      return get('SELECT * FROM anexos WHERE id = ?', [id]);
    },
    async obterAnexo(id) {
      return get('SELECT * FROM anexos WHERE id = ?', [id]);
    },
    async listarAnexosConversa(conversaId) {
      return all('SELECT * FROM anexos WHERE conversa_id = ? ORDER BY criada_em ASC, rowid ASC', [conversaId]);
    },
    async listarAnexosPendentes(desde = 0) {
      return all('SELECT * FROM anexos WHERE mensagem_id IS NULL AND criada_em >= ? ORDER BY criada_em ASC, rowid ASC', [
        desde,
      ]);
    },
    async vincularAnexos(ids, conversaId, mensagemId) {
      let vinculados = 0;
      for (const id of ids) {
        const r = await run(
          'UPDATE anexos SET conversa_id = ?, mensagem_id = ? WHERE id = ? AND mensagem_id IS NULL',
          [conversaId, mensagemId, id],
        );
        vinculados += r.mudancas > 0 ? 1 : 0;
      }
      return vinculados;
    },
    async excluirAnexo(id) {
      const r = await run('DELETE FROM anexos WHERE id = ?', [id]);
      return r.mudancas > 0;
    },

    // ---------------------------------------------------------------- ações
    async criarAcao({ conversaId, ferramenta, argumentos, descricao, risco, categoria, ts = agoraMs() }) {
      const id = randomUUID();
      await run(
        `INSERT INTO acoes (id, conversa_id, ferramenta, argumentos, descricao, risco, categoria, status, resultado, criada_em, decidida_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pendente', NULL, ?, NULL)`,
        [
          id,
          conversaId,
          ferramenta,
          JSON.stringify(argumentos ?? {}),
          descricao,
          risco,
          categoria,
          ts,
        ],
      );
      return get('SELECT * FROM acoes WHERE id = ?', [id]);
    },
    async obterAcao(id) {
      return get('SELECT * FROM acoes WHERE id = ?', [id]);
    },
    async listarAcoes(conversaId) {
      return all('SELECT * FROM acoes WHERE conversa_id = ? ORDER BY criada_em ASC, rowid ASC', [conversaId]);
    },
    async iniciarAcao(id, ts = agoraMs()) {
      const r = await run("UPDATE acoes SET status = 'executando', decidida_em = ? WHERE id = ? AND status = 'pendente'", [
        ts,
        id,
      ]);
      return r.mudancas > 0;
    },
    async recusarAcao(id, ts = agoraMs()) {
      const r = await run(
        "UPDATE acoes SET status = 'recusada', decidida_em = ?, resultado = 'Ação recusada pelo Danilo.' WHERE id = ? AND status = 'pendente'",
        [ts, id],
      );
      return r.mudancas > 0;
    },
    async concluirAcao(id, status, resultado, ts = agoraMs()) {
      await run('UPDATE acoes SET status = ?, resultado = ?, decidida_em = COALESCE(decidida_em, ?) WHERE id = ?', [
        status,
        resultado,
        ts,
        id,
      ]);
    },
  };
}
