const API = 'https://api.github.com';

function validarRepo(repo) {
  const r = String(repo || '').trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r)) {
    throw new Error('Repositório inválido. Use o formato "dono/repositorio", por exemplo "nodejs/node".');
  }
  return r;
}

function normalizarCaminho(caminho) {
  const c = String(caminho || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!c) return '';
  const partes = c.split('/');
  if (partes.some((p) => p === '..' || p === '.' || p === '')) {
    throw new Error('Caminho inválido dentro do repositório.');
  }
  if (c.length > 300) throw new Error('Caminho muito longo.');
  return c;
}

async function chamarGitHub(caminhoApi, { token, raw = false, apiBase = API, metodo = 'GET', corpo } = {}) {
  const headers = {
    'User-Agent': 'DF-Agent',
    Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (corpo !== undefined) headers['Content-Type'] = 'application/json';
  let resp;
  try {
    resp = await fetch(`${apiBase}${caminhoApi}`, {
      method: metodo,
      headers,
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error('Não consegui falar com a API do GitHub agora. Verifique a internet do servidor.');
  }
  if (resp.status === 404) {
    throw new Error('Repositório, arquivo ou recurso não encontrado no GitHub (ou é privado e o GITHUB_TOKEN não tem acesso).');
  }
  if (resp.status === 401) throw new Error('GITHUB_TOKEN inválido ou expirado.');
  if (resp.status === 403) {
    const restante = resp.headers.get('x-ratelimit-remaining');
    if (restante === '0') {
      throw new Error('Limite de requisições do GitHub atingido. Tente em alguns minutos ou configure GITHUB_TOKEN.');
    }
    throw new Error('O GitHub recusou o acesso (HTTP 403). Talvez o GITHUB_TOKEN não tenha permissão para este recurso.');
  }
  if (!resp.ok) {
    let detalhe = '';
    try {
      const erro = await resp.json();
      detalhe = erro?.message ? ` (${String(erro.message).slice(0, 200)})` : '';
    } catch {
      /* sem detalhe */
    }
    throw new Error(`O GitHub respondeu HTTP ${resp.status}${detalhe}.`);
  }
  return raw ? resp : resp.json();
}

function refDaBranch(branch) {
  return String(branch || 'main')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

/**
 * Publica arquivos (texto) no GitHub como um commit novo na branch, sem usar
 * git local: cria blobs, árvore, commit e atualiza a referência via API.
 * Usado pela auto-melhoria, somente depois de a confirmação e os testes passarem.
 */
export async function publicarNoGitHub({ repo, branch = 'main', mensagem, arquivos, token, apiBase = API }) {
  const repoValido = validarRepo(repo);
  if (!token) throw new Error('GITHUB_TOKEN não está configurado no servidor.');
  if (!Array.isArray(arquivos) || arquivos.length === 0) throw new Error('Nenhum arquivo para publicar.');
  const branchLimpa = String(branch || 'main').trim() || 'main';
  const opcoes = { token, apiBase };

  const ref = await chamarGitHub(`/repos/${repoValido}/git/ref/heads/${refDaBranch(branchLimpa)}`, opcoes);
  const commitBase = ref?.object?.sha;
  if (!commitBase) throw new Error(`Não consegui ler a branch ${branchLimpa} do repositório ${repoValido}.`);
  const commitPai = await chamarGitHub(`/repos/${repoValido}/git/commits/${commitBase}`, opcoes);
  const treeBase = commitPai?.tree?.sha;
  if (!treeBase) throw new Error('Não consegui ler a árvore do commit atual do GitHub.');

  const tree = [];
  for (const arquivo of arquivos) {
    const caminho = normalizarCaminho(arquivo.caminho);
    if (!caminho) throw new Error('Caminho de arquivo vazio.');
    const blob = await chamarGitHub(`/repos/${repoValido}/git/blobs`, {
      ...opcoes,
      metodo: 'POST',
      corpo: { content: String(arquivo.conteudo ?? ''), encoding: 'utf-8' },
    });
    tree.push({ path: caminho, mode: '100644', type: 'blob', sha: blob.sha });
  }

  const novaTree = await chamarGitHub(`/repos/${repoValido}/git/trees`, {
    ...opcoes,
    metodo: 'POST',
    corpo: { base_tree: treeBase, tree },
  });
  const novoCommit = await chamarGitHub(`/repos/${repoValido}/git/commits`, {
    ...opcoes,
    metodo: 'POST',
    corpo: { message: String(mensagem || 'Auto-melhoria do DF Agent'), tree: novaTree.sha, parents: [commitBase] },
  });
  try {
    await chamarGitHub(`/repos/${repoValido}/git/refs/heads/${refDaBranch(branchLimpa)}`, {
      ...opcoes,
      metodo: 'PATCH',
      corpo: { sha: novoCommit.sha, force: false },
    });
  } catch (erro) {
    const msg = String(erro?.message || '');
    if (/HTTP 422|HTTP 409/.test(msg)) {
      throw new Error(`A branch ${branchLimpa} mudou no GitHub enquanto a melhoria rodava. Nada foi publicado; tente de novo.`);
    }
    throw erro;
  }
  return {
    repo: repoValido,
    branch: branchLimpa,
    sha: novoCommit.sha,
    url: `https://github.com/${repoValido}/commit/${novoCommit.sha}`,
    arquivos: tree.map((t) => t.path),
  };
}

function formatarInfo(r) {
  const linhas = [
    `Repositório: ${r.full_name}`,
    r.description ? `Descrição: ${r.description}` : null,
    r.private ? 'Visibilidade: privado' : 'Visibilidade: público',
    r.language ? `Linguagem principal: ${r.language}` : null,
    `Estrelas: ${r.stargazers_count} | Forks: ${r.forks_count} | Issues abertas: ${r.open_issues_count}`,
    `Branch padrão: ${r.default_branch}`,
    r.license?.spdx_id ? `Licença: ${r.license.spdx_id}` : null,
    r.topics?.length ? `Tópicos: ${r.topics.join(', ')}` : null,
    r.homepage ? `Site: ${r.homepage}` : null,
    `Atualizado em: ${r.updated_at}`,
    `URL: ${r.html_url}`,
  ];
  return linhas.filter(Boolean).join('\n');
}

export async function consultarGitHub({ repo, acao = 'info', caminho = '' }, { token = '' } = {}) {
  const repoValido = validarRepo(repo);
  const acaoValida = String(acao || 'info').toLowerCase();

  if (acaoValida === 'info') {
    const dados = await chamarGitHub(`/repos/${repoValido}`, { token });
    return formatarInfo(dados);
  }

  if (acaoValida === 'arquivos') {
    const caminhoLimpo = normalizarCaminho(caminho);
    const dados = await chamarGitHub(
      `/repos/${repoValido}/contents/${caminhoLimpo.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`,
      { token },
    );
    if (!Array.isArray(dados)) {
      return `"${caminhoLimpo || '/'}" é um arquivo, não uma pasta. Use a ação "ler_arquivo" para ver o conteúdo.`;
    }
    const linhas = [`Arquivos em ${repoValido}/${caminhoLimpo || ''}:`];
    for (const item of dados.slice(0, 120)) {
      linhas.push(`- [${item.type === 'dir' ? 'pasta' : 'arquivo'}] ${item.name}${item.type === 'file' ? ` (${item.size} bytes)` : ''}`);
    }
    if (dados.length > 120) linhas.push(`... e mais ${dados.length - 120} itens.`);
    if (dados.length === 0) linhas.push('(pasta vazia)');
    return linhas.join('\n');
  }

  if (acaoValida === 'ler_arquivo') {
    const caminhoLimpo = normalizarCaminho(caminho);
    if (!caminhoLimpo) throw new Error('Informe o caminho do arquivo para ler.');
    const encoded = caminhoLimpo.split('/').map(encodeURIComponent).join('/');
    const dados = await chamarGitHub(`/repos/${repoValido}/contents/${encoded}`, { token });
    if (Array.isArray(dados)) throw new Error('Esse caminho é uma pasta. Use a ação "arquivos" para listar.');
    if (Number(dados.size || 0) > 200_000) {
      return `O arquivo ${caminhoLimpo} tem ${dados.size} bytes, grande demais para ler inteiro aqui. Baixe-o ou leia uma parte no seu ambiente.`;
    }
    let conteudo = '';
    if (dados.content && dados.encoding === 'base64') {
      conteudo = Buffer.from(dados.content.replace(/\n/g, ''), 'base64').toString('utf8');
    } else if (dados.download_url) {
      const bruto = await chamarGitHub(`/repos/${repoValido}/contents/${encoded}`, { token, raw: true });
      conteudo = await bruto.text();
    }
    if (conteudo.includes('\u0000')) return `O arquivo ${caminhoLimpo} parece ser binário e não pode ser mostrado como texto.`;
    const cortado = conteudo.length > 12_000;
    return `Arquivo ${repoValido}/${caminhoLimpo} (${dados.size ?? conteudo.length} bytes):\n\n\`\`\`\n${conteudo.slice(0, 12_000)}\n\`\`\`${cortado ? '\n\n[conteúdo cortado em 12.000 caracteres]' : ''}`;
  }

  if (acaoValida === 'issues') {
    const dados = await chamarGitHub(`/repos/${repoValido}/issues?state=open&per_page=10&sort=updated`, { token });
    const issues = (Array.isArray(dados) ? dados : []).filter((i) => !i.pull_request);
    if (!issues.length) return `Nenhuma issue aberta encontrada em ${repoValido}.`;
    return [
      `Issues abertas em ${repoValido} (mostrando ${issues.length}):`,
      ...issues.map(
        (i) =>
          `- #${i.number} ${i.title}${i.labels?.length ? ` [${i.labels.map((l) => l.name).join(', ')}]` : ''}\n  ${i.html_url}`,
      ),
    ].join('\n');
  }

  throw new Error('Ação do GitHub inválida. Use "info", "arquivos", "ler_arquivo" ou "issues".');
}
