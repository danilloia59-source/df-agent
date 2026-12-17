import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SENHA_TESTE,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  esperar,
  ferramenta,
  texto,
} from './helpers.js';
import { executarBackupCodeberg } from '../src/codeberg.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

const TOKEN_CODEBERG = 'cb_token_super_secreto_123';
const TOKEN_GITHUB = 'ghp_token_github_secreto_123';

function shaGit(buffer) {
  return createHash('sha1').update(`blob ${buffer.length}\0`).update(buffer).digest('hex');
}

// Codeberg falso (API Gitea/Forgejo): usuário, repositórios, branches,
// árvore e contents (criar, atualizar e apagar arquivo).
async function iniciarCodebergFalso({ token = TOKEN_CODEBERG, login = 'danilloia59' } = {}) {
  const estado = {
    repos: new Map(),
    arquivos: new Map(),
    mutacoes: [],
    requisicoes: [],
    auth: [],
    falharEscrita: false,
  };
  let contador = 0;
  let commitSha = 'commit-0';
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let bruto = '';
    for await (const parte of req) bruto += parte;
    let body = null;
    try {
      body = bruto ? JSON.parse(bruto) : null;
    } catch {
      body = null;
    }
    const responder = (status, dados) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(dados));
    };
    estado.requisicoes.push({ metodo: req.method, url: req.url });
    const auth = req.headers.authorization || '';
    estado.auth.push(auth);
    if (auth !== `token ${token}`) return responder(401, { message: 'token is required' });
    if (!url.pathname.startsWith('/api/v1/')) return responder(404, { message: 'Not Found' });
    const caminho = url.pathname.slice('/api/v1'.length);
    if (req.method === 'GET' && caminho === '/user') return responder(200, { login });

    if (req.method === 'POST' && (caminho === '/user/repos' || /^\/orgs\/[^/]+\/repos$/.test(caminho))) {
      if (estado.falharEscrita) return responder(500, { message: 'Codeberg fora do ar' });
      const dono = login;
      const nome = String(body?.name || '');
      const full = `${dono}/${nome}`;
      if (estado.repos.has(full)) return responder(409, { message: 'repository already exists' });
      estado.repos.set(full, { full_name: full, private: Boolean(body?.private), default_branch: body?.default_branch || 'main' });
      estado.arquivos.set(full, new Map());
      estado.mutacoes.push('criar_repositorio');
      return responder(201, estado.repos.get(full));
    }

    const m = caminho.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    if (!m) return responder(404, { message: 'Not Found' });
    const full = `${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}`;
    const resto = m[3] || '';
    if (!estado.repos.has(full)) return responder(404, { message: 'Not Found' });
    const arquivos = estado.arquivos.get(full);

    if (req.method === 'GET' && resto === '') return responder(200, estado.repos.get(full));
    if (req.method === 'GET' && /^\/branches\/[^/]+$/.test(resto)) {
      if (!arquivos.size) return responder(404, { message: 'branch not found' });
      return responder(200, { name: decodeURIComponent(resto.split('/')[2]), commit: { id: commitSha } });
    }
    if (req.method === 'GET' && /^\/git\/trees\/[^/]+$/.test(resto)) {
      const tree = [...arquivos.entries()].map(([path, dado]) => ({ path, type: 'blob', sha: dado.sha }));
      return responder(200, { sha: commitSha, tree, truncated: false });
    }
    const cm = resto.match(/^\/contents\/(.+)$/);
    if (cm) {
      const caminhoArquivo = cm[1].split('/').map(decodeURIComponent).join('/');
      if (req.method === 'POST') {
        if (estado.falharEscrita) return responder(500, { message: 'Codeberg fora do ar' });
        if (arquivos.has(caminhoArquivo)) return responder(422, { message: 'file already exists' });
        const buffer = Buffer.from(String(body?.content || ''), 'base64');
        const sha = shaGit(buffer);
        arquivos.set(caminhoArquivo, { sha, buffer });
        contador += 1;
        commitSha = `commit-${contador}`;
        estado.mutacoes.push(`criar:${caminhoArquivo}`);
        return responder(201, { content: { path: caminhoArquivo, sha } });
      }
      if (req.method === 'PUT') {
        if (estado.falharEscrita) return responder(500, { message: 'Codeberg fora do ar' });
        const atual = arquivos.get(caminhoArquivo);
        if (!atual) return responder(404, { message: 'Not Found' });
        if (body?.sha !== atual.sha) return responder(409, { message: 'sha does not match' });
        const buffer = Buffer.from(String(body?.content || ''), 'base64');
        const sha = shaGit(buffer);
        arquivos.set(caminhoArquivo, { sha, buffer });
        contador += 1;
        commitSha = `commit-${contador}`;
        estado.mutacoes.push(`atualizar:${caminhoArquivo}`);
        return responder(200, { content: { path: caminhoArquivo, sha } });
      }
      if (req.method === 'DELETE') {
        if (estado.falharEscrita) return responder(500, { message: 'Codeberg fora do ar' });
        const atual = arquivos.get(caminhoArquivo);
        if (!atual) return responder(404, { message: 'Not Found' });
        if (body?.sha !== atual.sha) return responder(409, { message: 'sha does not match' });
        arquivos.delete(caminhoArquivo);
        contador += 1;
        commitSha = `commit-${contador}`;
        estado.mutacoes.push(`apagar:${caminhoArquivo}`);
        return responder(200, {});
      }
    }
    return responder(404, { message: 'Not Found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    estado,
    conteudo(full, caminho) {
      const dado = estado.arquivos.get(full)?.get(caminho);
      return dado ? dado.buffer.toString('utf8') : null;
    },
    fechar: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

// GitHub falso mínimo para a publicação da auto-melhoria.
async function iniciarGitHubFalso({ token = TOKEN_GITHUB, repo = 'dono/df-agent' } = {}) {
  const estado = { ref: 'sha-base', blobs: [], commit: null, mutacoes: [] };
  let contador = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let bruto = '';
    for await (const parte of req) bruto += parte;
    let body = null;
    try {
      body = bruto ? JSON.parse(bruto) : null;
    } catch {
      body = null;
    }
    const responder = (status, dados) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(dados));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return responder(401, { message: 'Bad credentials' });
    const prefixo = `/repos/${repo}/git`;
    if (req.method === 'GET' && url.pathname === `${prefixo}/ref/heads/main`) {
      return responder(200, { object: { sha: estado.ref } });
    }
    if (req.method === 'GET' && url.pathname === `${prefixo}/commits/${estado.ref}`) {
      return responder(200, { sha: estado.ref, tree: { sha: 'tree-base' } });
    }
    if (req.method === 'POST' && url.pathname === `${prefixo}/blobs`) {
      contador += 1;
      const blob = { sha: `blob-${contador}`, content: body?.content ?? '' };
      estado.blobs.push(blob);
      estado.mutacoes.push('blob');
      return responder(201, { sha: blob.sha });
    }
    if (req.method === 'POST' && url.pathname === `${prefixo}/trees`) {
      contador += 1;
      estado.mutacoes.push('tree');
      return responder(201, { sha: `tree-${contador}` });
    }
    if (req.method === 'POST' && url.pathname === `${prefixo}/commits`) {
      contador += 1;
      estado.commit = { sha: `commit-${contador}`, message: body?.message || '', tree: body?.tree };
      estado.mutacoes.push('commit');
      return responder(201, { sha: estado.commit.sha });
    }
    if (req.method === 'PATCH' && url.pathname === `${prefixo}/refs/heads/main`) {
      estado.ref = body?.sha || estado.ref;
      estado.mutacoes.push('patch_ref');
      return responder(200, { object: { sha: estado.ref } });
    }
    return responder(404, { message: 'Not Found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    estado,
    fechar: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

async function criarProjeto() {
  const dir = await mkdtemp(join(tmpdir(), 'df-codeberg-fixture-'));
  await mkdir(join(dir, 'src'), { recursive: true });
  await mkdir(join(dir, 'docs'), { recursive: true });
  await writeFile(join(dir, 'README.md'), '# Projeto de teste\n');
  await writeFile(join(dir, 'src', 'app.js'), "export const mensagem = 'funciona';\n");
  await writeFile(join(dir, 'docs', 'nota.md'), 'Nota de teste.\n');
  await writeFile(join(dir, '.env'), 'SEGREDO=nao-pode-subir\n');
  await writeFile(join(dir, 'programa.exe'), 'binario-ignorado');
  return dir;
}

async function criarAmbienteComCodeberg({ fixture, codeberg, env = {}, handler = () => texto('ok') } = {}) {
  return criarAmbiente({
    handler,
    env: {
      SUMMARY_EVERY: '1000',
      CODEBERG_TOKEN: TOKEN_CODEBERG,
      CODEBERG_BASE_URL: codeberg.url,
      CODEBERG_OWNER: 'danilloia59',
      CODEBERG_REPO: 'df-agent',
      CODEBERG_AUTO_START: '0',
      SELF_REPO_DIR: fixture,
      ...env,
    },
  });
}

test('backup no Codeberg sem CODEBERG_TOKEN: avisa em linguagem simples e não pede segredo no chat', async () => {
  const amb = await criarAmbiente({ env: { CODEBERG_AUTO_START: '0' } });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    assert.equal(r.dados.codeberg.configurado, false);
    assert.equal(r.dados.codeberg.url, 'https://codeberg.org/danilloia59/df-agent');

    r = await cliente.post('/api/backup/codeberg', {});
    assert.equal(r.status, 400);
    assert.equal(r.dados.ok, false);
    assert.equal(r.dados.faltaToken, true);
    assert.match(r.dados.erro, /Falta o CODEBERG_TOKEN no servidor/);
    assert.match(r.dados.erro, /Coloque a variável CODEBERG_TOKEN no Render \(Environment\) com permissão de escrita no Codeberg/);
    assert.match(r.dados.erro, /Não é preciso colar o valor no chat/);

    // Chamada direta do módulo também devolve o aviso, sem tocar na rede.
    const direto = await executarBackupCodeberg({ config: amb.config });
    assert.equal(direto.ok, false);
    assert.equal(direto.faltaToken, true);
    assert.match(direto.mensagem, /CODEBERG_TOKEN/);
  } finally {
    await amb.fechar();
  }
});

test('backup no Codeberg (manual): cria o repositório, envia tudo, não reenvia iguais e sincroniza mudanças', async () => {
  const fixture = await criarProjeto();
  const codeberg = await iniciarCodebergFalso();
  const amb = await criarAmbienteComCodeberg({ fixture, codeberg });
  const repo = 'danilloia59/df-agent';
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    assert.equal(r.dados.codeberg.configurado, true);
    assert.equal(r.dados.codeberg.url, `${codeberg.url}/danilloia59/df-agent`);
    assert.ok(!JSON.stringify(r.dados).includes(TOKEN_CODEBERG), 'o token nunca vai para a sessão');

    // 1) Primeiro backup: cria o repositório privado e envia os arquivos do projeto.
    r = await cliente.post('/api/backup/codeberg', {});
    assert.equal(r.status, 200);
    assert.equal(r.dados.ok, true);
    assert.match(r.dados.mensagem, /Backup no Codeberg atualizado: 3 arquivo\(s\) enviado\(s\)/);
    assert.match(r.dados.mensagem, new RegExp(`${codeberg.url}/danilloia59/df-agent`));
    assert.ok(!JSON.stringify(r.dados).includes(TOKEN_CODEBERG));
    assert.deepEqual([...codeberg.estado.repos.keys()], [repo]);
    assert.equal(codeberg.estado.repos.get(repo).private, true);
    assert.equal(codeberg.estado.repos.get(repo).default_branch, 'main');
    assert.equal(codeberg.conteudo(repo, 'src/app.js'), "export const mensagem = 'funciona';\n");
    assert.equal(codeberg.conteudo(repo, 'docs/nota.md'), 'Nota de teste.\n');
    assert.equal(codeberg.conteudo(repo, 'README.md'), '# Projeto de teste\n');
    assert.equal(codeberg.conteudo(repo, '.env'), null, '.env não pode subir');
    assert.equal(codeberg.conteudo(repo, 'programa.exe'), null, 'binário .exe não sobe');
    assert.ok(codeberg.estado.auth.every((a) => a === `token ${TOKEN_CODEBERG}`));
    assert.ok(codeberg.estado.requisicoes.every((q) => !q.url.includes(TOKEN_CODEBERG)), 'token nunca na URL');

    // 2) Backup de novo sem mudanças: não reenvia nada.
    const mutacoesAntes = codeberg.estado.mutacoes.length;
    r = await cliente.post('/api/backup/codeberg', {});
    assert.equal(r.status, 200);
    assert.match(r.dados.mensagem, /já está atualizado \(nenhum arquivo mudou, 3 arquivos iguais\)/);
    assert.equal(codeberg.estado.mutacoes.length, mutacoesAntes, 'nenhuma escrita quando nada mudou');

    // 3) Mudou um arquivo, apagou outro e criou um novo: sincroniza só as diferenças.
    await writeFile(join(fixture, 'src', 'app.js'), "export const mensagem = 'funciona-melhorado';\n");
    await unlink(join(fixture, 'docs', 'nota.md'));
    await writeFile(join(fixture, 'src', 'novo.js'), 'export const novo = 1;\n');
    r = await cliente.post('/api/backup/codeberg', {});
    assert.equal(r.status, 200);
    assert.match(r.dados.mensagem, /Backup no Codeberg atualizado: 2 arquivo\(s\) enviado\(s\), 1 apagado\(s\)/);
    assert.equal(codeberg.conteudo(repo, 'src/app.js'), "export const mensagem = 'funciona-melhorado';\n");
    assert.equal(codeberg.conteudo(repo, 'src/novo.js'), 'export const novo = 1;\n');
    assert.equal(codeberg.conteudo(repo, 'docs/nota.md'), null);

    // 4) Token recusado pelo Codeberg: erro claro e sem vazar o token.
    const configRuim = { ...amb.config, codeberg: { ...amb.config.codeberg, token: 'token-errado-secreto' } };
    const ruim = await executarBackupCodeberg({ config: configRuim });
    assert.equal(ruim.ok, false);
    assert.match(ruim.mensagem, /O Codeberg recusou o CODEBERG_TOKEN/);
    assert.ok(!ruim.mensagem.includes('token-errado-secreto'));
  } finally {
    await amb.fechar();
    await codeberg.fechar();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('auto-melhoria publicada no GitHub atualiza o backup no Codeberg com o código novo', async () => {
  const fixture = await criarProjeto();
  await mkdir(join(fixture, 'tests'), { recursive: true });
  await writeFile(
    join(fixture, 'package.json'),
    JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'node tests/roda.js' } }),
  );
  await writeFile(
    join(fixture, 'tests', 'roda.js'),
    [
      "import { readFile } from 'node:fs/promises';",
      "const txt = await readFile('src/app.js', 'utf8');",
      "console.log('ℹ tests 1');",
      "if (txt.includes('funciona')) { console.log('ℹ pass 1'); console.log('ℹ fail 0'); }",
      "else { console.log('ℹ pass 0'); console.log('ℹ fail 1'); process.exit(1); }",
    ].join('\n'),
  );
  const github = await iniciarGitHubFalso();
  const codeberg = await iniciarCodebergFalso();
  let melhoriasPedidas = 0;
  const handler = (body) => {
    const ultima = body.messages[body.messages.length - 1];
    const conteudo = String(ultima.content || '');
    if (ultima.role === 'user' && conteudo.startsWith('[Evento interno')) {
      if (/Status: falhou/.test(conteudo)) return texto('Nada foi publicado.');
      return texto('Melhoria publicada e backup feito.');
    }
    if (ultima.role === 'tool') return texto(`Resultado: ${conteudo.slice(0, 200)}`);
    melhoriasPedidas += 1;
    const novo = melhoriasPedidas === 1 ? "'funciona-melhorado'" : "'funciona-verso-2'";
    return ferramenta(
      'melhorar_codigo',
      {
        resumo: 'Trocar a mensagem padrão',
        alteracoes: [{ caminho: 'src/app.js', antigo: "'funciona'", novo }],
      },
      { id: `c_melhorar_${melhoriasPedidas}` },
    );
  };
  const amb = await criarAmbiente({
    handler,
    env: {
      SUMMARY_EVERY: '1000',
      GITHUB_TOKEN: TOKEN_GITHUB,
      GITHUB_API_URL: github.url,
      SELF_GITHUB_REPO: 'dono/df-agent',
      SELF_GITHUB_BRANCH: 'main',
      SELF_REPO_DIR: fixture,
      SELF_TEST_CMD: 'node tests/roda.js',
      CODEBERG_TOKEN: TOKEN_CODEBERG,
      CODEBERG_BASE_URL: codeberg.url,
      CODEBERG_AUTO_START: '0',
    },
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;

    // 1) Melhoria publicada com sucesso: o Codeberg recebe o código já alterado.
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Melhore o DF Agent' });
    const card = r.dados.acoes.find((a) => a.status === 'pendente');
    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    let decidido = r.dados.acoes.find((a) => a.id === card.id);
    assert.equal(decidido.status, 'executada');
    assert.match(decidido.resultado, /Melhoria publicada no GitHub\./);
    assert.match(decidido.resultado, /Cópia no Codeberg: Backup no Codeberg atualizado/);
    const repo = 'danilloia59/df-agent';
    assert.equal(codeberg.conteudo(repo, 'src/app.js'), "export const mensagem = 'funciona-melhorado';\n");
    assert.ok(!decidido.resultado.includes(TOKEN_CODEBERG));
    assert.ok(!decidido.resultado.includes(TOKEN_GITHUB));
    assert.equal(github.estado.ref, github.estado.commit.sha);

    // 2) Codeberg fora do ar: a melhoria no GitHub continua publicada e o card avisa.
    codeberg.estado.falharEscrita = true;
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Melhore o DF Agent de novo' });
    const card2 = r.dados.acoes.find((a) => a.status === 'pendente');
    r = await cliente.post(`/api/acoes/${card2.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    decidido = r.dados.acoes.find((a) => a.id === card2.id);
    assert.equal(decidido.status, 'executada');
    assert.match(decidido.resultado, /Melhoria publicada no GitHub\./);
    assert.match(decidido.resultado, /Aviso sobre o backup no Codeberg: Não consegui atualizar o backup no Codeberg agora/);
    assert.match(decidido.resultado, /a publicação no GitHub está feita/);
    assert.ok(!decidido.resultado.includes(TOKEN_CODEBERG));
    assert.equal(github.estado.ref, github.estado.commit.sha);
  } finally {
    await amb.fechar();
    await github.fechar();
    await codeberg.fechar();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('backup automático ao subir o servidor e pelo chat (ferramenta backup_codeberg)', async () => {
  const fixture = await criarProjeto();
  const codeberg = await iniciarCodebergFalso();
  const amb = await criarAmbienteComCodeberg({
    fixture,
    codeberg,
    env: { CODEBERG_AUTO_START: '1', CODEBERG_AUTO_DELAY_MS: '10' },
  });
  try {
    const repo = 'danilloia59/df-agent';
    // Ao subir, o servidor manda o backup sozinho em segundo plano.
    await esperar(() => codeberg.conteudo(repo, 'src/app.js') === "export const mensagem = 'funciona';\n", {
      mensagem: 'o backup automático ao subir não chegou ao Codeberg',
    });

    // Pelo chat: "faça backup no Codeberg" usa a ferramenta e não pede card.
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    let chamadas = 0;
    amb.fake.definirHandler((body) => {
      const ultima = body.messages[body.messages.length - 1];
      if (ultima.role === 'tool') return texto(`Certo: ${ultima.content.slice(0, 120)}`);
      chamadas += 1;
      return ferramenta('backup_codeberg', {}, { id: 'c_backup' });
    });
    await writeFile(join(fixture, 'src', 'app.js'), "export const mensagem = 'funciona';\n// nova linha\n");
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Faça backup no Codeberg' });
    assert.equal(r.status, 200);
    assert.equal(chamadas, 1);
    assert.equal(r.dados.acoes.length, 0, 'backup é ação segura, sem card de confirmação');
    assert.match(r.dados.mensagens.at(-1).conteudo, /Backup no Codeberg atualizado/);
    assert.equal(codeberg.conteudo(repo, 'src/app.js'), "export const mensagem = 'funciona';\n// nova linha\n");
  } finally {
    await amb.fechar();
    await codeberg.fechar();
    await rm(fixture, { recursive: true, force: true });
  }
});
