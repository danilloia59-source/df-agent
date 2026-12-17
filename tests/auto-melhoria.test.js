import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SENHA_TESTE,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  ferramenta,
  texto,
} from './helpers.js';
import {
  FERRAMENTAS_AGENTE,
  avaliarRisco,
  rotuloFerramenta,
  validarArgumentos,
  validarCaminhoDeCodigo,
} from '../src/tools.js';
import { publicarNoGitHub } from '../src/github.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

async function existe(caminho) {
  try {
    await access(caminho);
    return true;
  } catch {
    return false;
  }
}

// Projeto de mentira, pequeno, para a cópia de trabalho e os testes rodarem rápido.
async function criarProjetoFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'df-auto-fixture-'));
  await mkdir(join(dir, 'src'), { recursive: true });
  await mkdir(join(dir, 'tests'), { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'node tests/roda.js' } }, null, 2));
  await writeFile(join(dir, 'src', 'app.js'), "export const mensagem = 'funciona';\n");
  await writeFile(join(dir, 'README.md'), '# Projeto de teste\n');
  await writeFile(
    join(dir, 'tests', 'roda.js'),
    [
      "import { readFile } from 'node:fs/promises';",
      "const txt = await readFile('src/app.js', 'utf8');",
      "if (txt.includes('funciona')) {",
      "  console.log('ℹ tests 1');",
      "  console.log('ℹ pass 1');",
      "  console.log('ℹ fail 0');",
      '} else {',
      "  console.log('✖ app mantém a mensagem original');",
      "  console.log('ℹ tests 1');",
      "  console.log('ℹ pass 0');",
      "  console.log('ℹ fail 1');",
      '  process.exit(1);',
      '}',
    ].join('\n'),
  );
  return dir;
}

// GitHub falso que responde os endpoints de git data usados na publicação.
async function iniciarGitHubFalso({ token = 'ghp_token_de_teste', repo = 'dono/df-agent' } = {}) {
  const estado = { ref: 'sha-base-do-main', blobs: [], tree: null, commit: null, mutacoes: [], authRecebida: [] };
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
    const auth = req.headers.authorization || '';
    if (req.method !== 'GET') estado.authRecebida.push(auth);
    if (auth !== `Bearer ${token}`) return responder(401, { message: 'Bad credentials' });
    const prefixo = `/repos/${repo}/git`;
    if (req.method === 'GET' && url.pathname === `${prefixo}/ref/heads/main`) {
      return responder(200, { ref: 'refs/heads/main', object: { sha: estado.ref, type: 'commit' } });
    }
    if (req.method === 'GET' && url.pathname === `${prefixo}/commits/${estado.ref}`) {
      return responder(200, { sha: estado.ref, tree: { sha: 'tree-base' } });
    }
    if (req.method === 'POST' && url.pathname === `${prefixo}/blobs`) {
      estado.mutacoes.push('blob');
      contador++;
      const blob = { sha: `blob-${contador}`, content: body?.content ?? '', encoding: body?.encoding ?? '' };
      estado.blobs.push(blob);
      return responder(201, { sha: blob.sha });
    }
    if (req.method === 'POST' && url.pathname === `${prefixo}/trees`) {
      estado.mutacoes.push('tree');
      contador++;
      estado.tree = { sha: `tree-${contador}`, base_tree: body?.base_tree, tree: body?.tree || [] };
      return responder(201, { sha: estado.tree.sha });
    }
    if (req.method === 'POST' && url.pathname === `${prefixo}/commits`) {
      estado.mutacoes.push('commit');
      contador++;
      estado.commit = {
        sha: `commit-${contador}`,
        message: body?.message || '',
        tree: body?.tree,
        parents: body?.parents || [],
      };
      return responder(201, { sha: estado.commit.sha });
    }
    if (req.method === 'PATCH' && url.pathname === `${prefixo}/refs/heads/main`) {
      estado.mutacoes.push('patch_ref');
      if (body?.sha !== estado.commit?.sha) return responder(422, { message: 'Reference update failed' });
      estado.ref = body.sha;
      return responder(200, { ref: 'refs/heads/main', object: { sha: estado.ref } });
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

function handlerMelhoria(novoValor = "'funciona-melhorado'") {
  return (body) => {
    const mensagens = body.messages;
    const ultima = mensagens[mensagens.length - 1];
    const conteudo = String(ultima.content || '');
    if (ultima.role === 'user' && conteudo.startsWith('[Evento interno')) {
      if (/Status: falhou/.test(conteudo)) return texto('Não deu: nada foi publicado e o código continua igual.');
      return texto('Pronto, melhorei o código, os testes passaram e publiquei.');
    }
    if (ultima.role === 'tool') return texto(`Resultado: ${conteudo.slice(0, 300)}`);
    if (conteudo === 'Melhore o DF Agent: troque a mensagem padrão') {
      return ferramenta(
        'melhorar_codigo',
        {
          resumo: 'Trocar a mensagem padrão para funciona-melhorado',
          alteracoes: [{ caminho: 'src/app.js', antigo: "'funciona'", novo: novoValor }],
        },
        { id: 'c_melhorar' },
      );
    }
    return texto('ok');
  };
}

async function criarAmbienteMelhoria({ fixture, github, env = {}, novoValor = "'funciona-melhorado'" } = {}) {
  return criarAmbiente({
    handler: handlerMelhoria(novoValor),
    env: {
      SUMMARY_EVERY: '1000',
      GITHUB_TOKEN: 'ghp_token_de_teste',
      GITHUB_API_URL: github.url,
      SELF_GITHUB_REPO: 'dono/df-agent',
      SELF_GITHUB_BRANCH: 'main',
      SELF_REPO_DIR: fixture,
      SELF_TEST_CMD: 'node tests/roda.js',
      ...env,
    },
  });
}

async function entrarECriarConversa(amb) {
  const cliente = criarCliente(amb.base);
  const login = await cliente.post('/api/login', { senha: SENHA_TESTE });
  assert.equal(login.status, 200);
  const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
  return { cliente, conv };
}

async function acharBackup(amb) {
  const base = join(amb.dir, 'backups', 'auto-melhoria');
  const dirs = await readdir(base, { withFileTypes: true });
  const pastas = dirs.filter((d) => d.isDirectory()).map((d) => d.name);
  assert.ok(pastas.length >= 1, 'deve existir uma pasta de backup');
  return join(base, pastas[0]);
}

test('ferramenta melhorar_codigo: sempre pede confirmação, protege testes/deploy e valida caminhos', () => {
  assert.equal(FERRAMENTAS_AGENTE.has('melhorar_codigo'), false, 'roda no servidor, não no PC');

  const risco = avaliarRisco('melhorar_codigo', {
    resumo: 'Trocar a mensagem padrão para funciona-melhorado',
    alteracoes: [{ caminho: 'src/app.js', antigo: 'a', novo: 'b' }],
  });
  assert.equal(risco.exigir, true);
  assert.equal(risco.categoria, 'auto_melhoria');
  assert.equal(risco.risco, 'alto');
  assert.match(risco.descricao, /^Melhorar o próprio DF Agent: Trocar a mensagem padrão para funciona-melhorado/);
  assert.match(risco.descricao, /faz backup antes e só publica se os testes passarem/);
  assert.equal(rotuloFerramenta('melhorar_codigo'), 'Melhorar o próprio código');

  const valido = validarArgumentos('melhorar_codigo', {
    resumo: '  Ajuste  ',
    alteracoes: [{ caminho: 'src/app.js', antigo: "'a'", novo: "'b'" }],
  });
  assert.equal(valido.resumo, 'Ajuste');
  assert.deepEqual(valido.alteracoes, [{ caminho: 'src/app.js', antigo: "'a'", novo: "'b'" }]);

  assert.equal(validarCaminhoDeCodigo('public\\app.js'), 'public/app.js');
  for (const proibido of [
    'tests/roda.js',
    'package.json',
    'package-lock.json',
    'render.yaml',
    'Dockerfile',
    'deploy.sh',
    'src/../secreto.js',
    '/etc/passwd',
    '.env',
    '.github/workflows/deploy.yml',
    'agent/DFAgent.exe',
    'data/banco.db',
    'src/segredo.exe',
    'outro/arquivo.js',
  ]) {
    assert.throws(() => validarCaminhoDeCodigo(proibido), /protegid|inválido|relativo|não permitido|auto-melhoria só pode/i, proibido);
  }

  assert.throws(() => validarArgumentos('melhorar_codigo', { resumo: 'x', alteracoes: [] }), /pelo menos uma alteração/);
  assert.throws(
    () => validarArgumentos('melhorar_codigo', { resumo: 'x', alteracoes: [{ caminho: 'src/a.js', antigo: 'a', novo: 'a' }] }),
    /não muda nada/,
  );
  assert.throws(
    () => validarArgumentos('melhorar_codigo', { resumo: 'x', alteracoes: [{ caminho: 'tests/a.js', conteudo: 'x' }] }),
    /protegida/,
  );
  assert.throws(
    () =>
      validarArgumentos('melhorar_codigo', {
        resumo: 'x',
        alteracoes: [
          { caminho: 'src/a.js', antigo: 'a', novo: 'b' },
          { caminho: 'src/a.js', antigo: 'c', novo: 'd' },
        ],
      }),
    /aparece mais de uma vez/,
  );
});

test('publicarNoGitHub recusa token vazio e cria commit na branch com token válido (fake API)', async () => {
  const github = await iniciarGitHubFalso();
  try {
    await assert.rejects(
      publicarNoGitHub({ repo: 'dono/df-agent', branch: 'main', mensagem: 'x', arquivos: [{ caminho: 'src/a.js', conteudo: 'x' }], token: '', apiBase: github.url }),
      /GITHUB_TOKEN não está configurado/,
    );
    const r = await publicarNoGitHub({
      repo: 'dono/df-agent',
      branch: 'main',
      mensagem: 'Teste de publicação',
      arquivos: [{ caminho: 'src/app.js', conteudo: "export const x = 1;\n" }],
      token: 'ghp_token_de_teste',
      apiBase: github.url,
    });
    assert.match(r.url, /^https:\/\/github\.com\/dono\/df-agent\/commit\/commit-/);
    assert.equal(github.estado.ref, github.estado.commit.sha);
    assert.equal(github.estado.commit.tree, github.estado.tree.sha);
    assert.equal(github.estado.blobs[0].content, "export const x = 1;\n");
    assert.equal(github.estado.tree.tree[0].path, 'src/app.js');
    assert.ok(github.estado.authRecebida.every((a) => a === 'Bearer ghp_token_de_teste'));
  } finally {
    await github.fechar();
  }
});

test('auto-melhoria de ponta a ponta: card espera confirmação; confirmar faz backup, testa e publica no GitHub', async () => {
  const fixture = await criarProjetoFixture();
  const github = await iniciarGitHubFalso();
  const amb = await criarAmbienteMelhoria({ fixture, github });
  try {
    // Sem agente do PC: a auto-melhoria roda no servidor e não pode exigir PC online.
    const { cliente, conv } = await entrarECriarConversa(amb);
    const chamadasAntes = amb.fake.chamadas.length;
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Melhore o DF Agent: troque a mensagem padrão' });
    assert.equal(r.status, 200);

    // O turno para no card de confirmação; nada foi alterado nem publicado.
    assert.equal(r.dados.acoes.length, 1);
    const card = r.dados.acoes[0];
    assert.equal(card.status, 'pendente');
    assert.equal(card.ferramenta, 'melhorar_codigo');
    assert.equal(card.rotulo, 'Melhorar o próprio código');
    assert.equal(card.categoria, 'auto_melhoria');
    assert.match(card.descricao, /^Melhorar o próprio DF Agent: Trocar a mensagem padrão para funciona-melhorado/);
    assert.match(card.descricao, /1 arquivo/);
    assert.equal(amb.fake.chamadas.length, chamadasAntes + 1, 'o turno espera o clique');
    assert.equal(github.estado.mutacoes.length, 0, 'nada pode ser publicado antes de confirmar');
    assert.equal(await readFile(join(fixture, 'src', 'app.js'), 'utf8'), "export const mensagem = 'funciona';\n");
    assert.equal(await existe(join(amb.dir, 'backups')), false, 'backup só é feito na execução, não antes de confirmar');

    // Confirmar: backup -> alteração na cópia -> testes -> commit e push no GitHub.
    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    const decidido = r.dados.acoes.find((a) => a.id === card.id);
    assert.equal(decidido.status, 'executada');
    assert.match(decidido.resultado, /Melhoria publicada no GitHub\./);
    assert.match(decidido.resultado, /O que mudou: Trocar a mensagem padrão para funciona-melhorado/);
    assert.match(decidido.resultado, /Arquivos alterados: src\/app\.js/);
    assert.match(decidido.resultado, /Testes: 1 de 1 testes passaram\./);
    assert.match(decidido.resultado, /Commit commit-\w* na branch main de dono\/df-agent/);

    // Código em uso não é mexido; o commit publicado tem a alteração.
    assert.equal(await readFile(join(fixture, 'src', 'app.js'), 'utf8'), "export const mensagem = 'funciona';\n");
    assert.equal(github.estado.blobs.length, 1);
    assert.equal(github.estado.blobs[0].content, "export const mensagem = 'funciona-melhorado';\n");
    assert.equal(github.estado.commit.message.includes('Trocar a mensagem padrão para funciona-melhorado'), true);
    assert.match(github.estado.commit.message, /testes passando/);
    assert.equal(github.estado.ref, github.estado.commit.sha, 'a branch main foi atualizada com o commit novo');
    assert.deepEqual(github.estado.mutacoes, ['blob', 'tree', 'commit', 'patch_ref']);
    assert.ok(github.estado.authRecebida.every((a) => a === 'Bearer ghp_token_de_teste'));

    // Backup guardado com o estado anterior e instruções de restauração.
    const backupDir = await acharBackup(amb);
    const manifesto = JSON.parse(await readFile(join(backupDir, 'manifesto.json'), 'utf8'));
    assert.equal(manifesto.resumo, 'Trocar a mensagem padrão para funciona-melhorado');
    assert.equal(manifesto.repo, 'dono/df-agent');
    assert.equal(await readFile(join(backupDir, 'arquivos', 'src', 'app.js'), 'utf8'), "export const mensagem = 'funciona';\n");
    assert.match(await readFile(join(backupDir, 'COMO-RESTAURAR.txt'), 'utf8'), /voltar o código ao estado desta cópia/);

    // A cópia de trabalho temporária foi limpa.
    assert.deepEqual(await readdir(join(amb.dir, 'auto-melhoria')).catch(() => []), []);

    // O chat mostra o resultado em linguagem simples e o modelo recebeu o evento.
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Pronto, melhorei o código, os testes passaram e publiquei.');
    const nota = amb.fake.chamadas.at(-1).body.messages.at(-1).content;
    assert.match(nota, /Status: executada/);
    assert.match(nota, /Melhoria publicada no GitHub\./);
  } finally {
    await amb.fechar();
    await github.fechar();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('auto-melhoria: se um teste falhar, desfaz a alteração, avisa o Danilo e não publica nada', async () => {
  const fixture = await criarProjetoFixture();
  const github = await iniciarGitHubFalso();
  const amb = await criarAmbienteMelhoria({ fixture, github, novoValor: "'quebrado'" });
  try {
    const { cliente, conv } = await entrarECriarConversa(amb);
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Melhore o DF Agent: troque a mensagem padrão' });
    const card = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(card);

    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    const decidido = r.dados.acoes.find((a) => a.id === card.id);
    assert.equal(decidido.status, 'falhou');
    assert.match(decidido.resultado, /Nada foi publicado: os testes falharam\./);
    assert.match(decidido.resultado, /A alteração foi desfeita e o código atual continua igual\./);
    assert.match(decidido.resultado, /O que foi tentado: Trocar a mensagem padrão para funciona-melhorado/);
    assert.match(decidido.resultado, /Testes: Os testes falharam \(1 de 1 não passaram\)\./);
    assert.match(decidido.resultado, /app mantém a mensagem original/);
    assert.match(decidido.resultado, /Backup do estado anterior: /);

    // Nada foi criado no GitHub e o código em uso ficou igual.
    assert.equal(github.estado.mutacoes.length, 0, 'nenhuma escrita no GitHub quando os testes falham');
    assert.equal(github.estado.authRecebida.length, 0);
    assert.equal(await readFile(join(fixture, 'src', 'app.js'), 'utf8'), "export const mensagem = 'funciona';\n");
    assert.deepEqual(await readdir(join(amb.dir, 'auto-melhoria')).catch(() => []), [], 'cópia de trabalho com a alteração foi descartada');

    // Backup do estado anterior foi guardado mesmo com falha.
    const backupDir = await acharBackup(amb);
    assert.equal(await readFile(join(backupDir, 'arquivos', 'src', 'app.js'), 'utf8'), "export const mensagem = 'funciona';\n");

    // O chat avisa que nada foi publicado.
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Não deu: nada foi publicado e o código continua igual.');
    const nota = amb.fake.chamadas.at(-1).body.messages.at(-1).content;
    assert.match(nota, /Status: falhou/);
    assert.match(nota, /Nada foi publicado/);
  } finally {
    await amb.fechar();
    await github.fechar();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('auto-melhoria sem GITHUB_TOKEN: testa o que dá, não publica e diz exatamente qual variável colocar no Render', async () => {
  const fixture = await criarProjetoFixture();
  const github = await iniciarGitHubFalso();
  const amb = await criarAmbienteMelhoria({ fixture, github, env: { GITHUB_TOKEN: '' } });
  try {
    const { cliente, conv } = await entrarECriarConversa(amb);
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Melhore o DF Agent: troque a mensagem padrão' });
    const card = r.dados.acoes.find((a) => a.status === 'pendente');
    assert.ok(card, 'a falta de token não impede o card nem o trabalho seguro');

    r = await cliente.post(`/api/acoes/${card.id}/decidir`, { aprovar: true });
    assert.equal(r.status, 200);
    const decidido = r.dados.acoes.find((a) => a.id === card.id);
    assert.equal(decidido.status, 'falhou');
    assert.match(decidido.resultado, /Os testes passaram, mas nada foi publicado: falta o GITHUB_TOKEN no servidor\./);
    assert.match(decidido.resultado, /Testes: 1 de 1 testes passaram\./);
    assert.match(decidido.resultado, /coloque a variável GITHUB_TOKEN no Render \(Environment\) com permissão de escrita no repositório dono\/df-agent/);
    assert.match(decidido.resultado, /Não é preciso colar o valor no chat\./);

    assert.equal(github.estado.mutacoes.length, 0);
    assert.equal(await readFile(join(fixture, 'src', 'app.js'), 'utf8'), "export const mensagem = 'funciona';\n");
    await acharBackup(amb);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Não deu: nada foi publicado e o código continua igual.');
  } finally {
    await amb.fechar();
    await github.fechar();
    await rm(fixture, { recursive: true, force: true });
  }
});
