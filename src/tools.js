// Definições das ferramentas expostas ao modelo, validação de argumentos e
// classificação de risco das ações que precisam de confirmação no chat.

const REGRAS_COMANDO = [
  {
    categoria: 'exclusao',
    motivo: 'Apagar arquivos, pastas ou conteúdo é uma ação destrutiva e não pode ser desfeita.',
    teste: /\b(rm|rmdir|del|erase|rd|remove-item|shred|srm|unlink|clear-content)\b/i,
  },
  {
    categoria: 'disco',
    motivo: 'Comandos de disco e particionamento podem destruir dados ou impedir o Windows de iniciar.',
    teste: /(\bformat-volume\b|\bclear-disk\b|\bdiskpart\b|\binitialize-disk\b|\bremove-partition\b|\bnew-partition\b|\bresize-partition\b|\bformat\s+[a-z]:)/i,
  },
  {
    categoria: 'configuracao_do_sistema',
    motivo: 'Esse comando altera configurações do Windows, registro, serviços, rede ou segurança.',
    teste: /\b(reg|regedit|regedt32|set-itemproperty|new-itemproperty|remove-itemproperty|setx|bcdedit|schtasks|set-executionpolicy|gpupdate|gpresult|wmic|dism|pnputil|msconfig|services\.msc|reg\.msc|set-netfirewallrule|new-netfirewallrule|remove-netfirewallrule|set-netfirewallprofile|set-mppreference|add-mppreference|remove-mppreference|set-netipaddress|set-dnsclientserveraddress|set-service|new-service|remove-service|restart-service|start-service|stop-service|netsh)\b/i,
  },
  {
    categoria: 'configuracao_do_sistema',
    motivo: 'Esse comando mexe no registro ou em chaves do sistema.',
    teste: /(\bhklm\b|\bhkey_local_machine\b|\bsc(\.exe)?\s+(config|delete|stop|start|create|failure|sdset)\b)/i,
  },
  {
    categoria: 'configuracao_do_sistema',
    motivo: 'Esse comando altera o estado de programas, processos ou do sistema.',
    teste: /\b(taskkill|stop-process|shutdown|restart-computer|stop-computer|logoff|reboot|poweroff|halt)\b/i,
  },
  {
    categoria: 'instalacao',
    motivo: 'Instalar, remover ou atualizar programas e pacotes muda o PC e pode exigir permissão de administrador.',
    teste: /\b(winget|choco|chocolatey|scoop|msiexec|install-package|install-module|uninstall-package|uninstall-module|apt|apt-get|dpkg|snap|yum|dnf|brew)\b/i,
  },
  {
    categoria: 'instalacao',
    motivo: 'Instalar, remover ou atualizar pacotes muda o PC.',
    teste: /\b(pip|pip3|npm|pnpm|yarn|bun|python\s+-m\s+pip|py\s+-m\s+pip)\b[^\n]{0,60}\b(install|uninstall|add|remove|upgrade|update)\b/i,
  },
  {
    categoria: 'privilegios',
    motivo: 'Esse comando muda permissões ou tenta executar algo com privilégios de administrador.',
    teste: /\b(runas|sudo|takeown|icacls)\b/i,
  },
  {
    categoria: 'execucao_remota',
    motivo: 'Esse comando baixa conteúdo da internet e executa direto. Isso pode rodar código não confiável.',
    teste: /\b(iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b[^\n]*\|\s*(iex|invoke-expression|sh|bash|zsh|pwsh|powershell|cmd)\b/i,
  },
  {
    categoria: 'execucao_remota',
    motivo: 'Esse comando executa texto ou script recebido dinamicamente.',
    teste: /\b(iex|invoke-expression)\b/i,
  },
  {
    categoria: 'arquivos_do_sistema',
    motivo: 'Esse comando mexe em pastas críticas do Windows ou em arquivos de programas.',
    teste: /[a-z]:\\(windows|program files|program files \(x86\)|programdata)\b/i,
  },
];

export const FERRAMENTAS_AGENTE = new Set([
  'executar_comando',
  'ler_arquivo',
  'listar_arquivos',
  'escrever_arquivo',
  'apagar_arquivo',
  'instalar_pacote',
]);

export const GERENCIADORES = ['winget', 'pip', 'npm', 'choco'];

function obj(propriedades, obrigatorios = []) {
  return { type: 'object', properties: propriedades, required: obrigatorios, additionalProperties: false };
}

export const DEFINICOES_FERRAMENTAS = [
  {
    type: 'function',
    function: {
      name: 'salvar_memoria',
      description:
        'Salva um fato duradouro sobre o Danilo, uma preferência ou uma decisão para lembrar em conversas futuras. Não use para mensagens passageiras nem para senhas, tokens ou chaves.',
      parameters: obj(
        {
          tipo: { type: 'string', enum: ['fato', 'preferencia', 'decisao'], description: 'Categoria da memória.' },
          conteudo: { type: 'string', description: 'Texto curto e autossuficiente do que deve ser lembrado.' },
        },
        ['tipo', 'conteudo'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'executar_comando',
      description:
        'Executa um comando no terminal do PC Windows do Danilo (PowerShell), dentro da pasta de trabalho do agente. Ações destrutivas ou de sistema pedem confirmação automaticamente. Prefira comandos PowerShell.',
      parameters: obj(
        {
          comando: { type: 'string', description: 'Comando completo para executar no PC.' },
        },
        ['comando'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'ler_arquivo',
      description: 'Lê um arquivo de texto dentro da pasta de trabalho permitida no PC do Danilo.',
      parameters: obj({ caminho: { type: 'string', description: 'Caminho do arquivo, relativo à pasta de trabalho.' } }, ['caminho']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'listar_arquivos',
      description: 'Lista arquivos e pastas dentro da pasta de trabalho permitida no PC do Danilo.',
      parameters: obj({ caminho: { type: 'string', description: 'Pasta relativa à pasta de trabalho. Use "." para a raiz.' } }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'escrever_arquivo',
      description:
        'Cria ou substitui um arquivo de texto dentro da pasta de trabalho permitida no PC do Danilo. Cria as pastas necessárias. Não apaga arquivos.',
      parameters: obj(
        {
          caminho: { type: 'string', description: 'Caminho do arquivo, relativo à pasta de trabalho.' },
          conteudo: { type: 'string', description: 'Conteúdo completo do arquivo (texto UTF-8).' },
        },
        ['caminho', 'conteudo'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'apagar_arquivo',
      description: 'Apaga um arquivo dentro da pasta de trabalho no PC do Danilo. Esta ação é destrutiva e sempre pede confirmação no chat.',
      parameters: obj({ caminho: { type: 'string', description: 'Caminho do arquivo, relativo à pasta de trabalho.' } }, ['caminho']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'instalar_pacote',
      description:
        'Instala um programa ou pacote no PC do Danilo. winget instala programas do Windows; pip pacotes Python; npm pacotes Node; choco programas via Chocolatey. Sempre pede confirmação no chat.',
      parameters: obj(
        {
          gerenciador: { type: 'string', enum: GERENCIADORES },
          pacote: { type: 'string', description: 'Nome ou ID do pacote (ex.: Git.Git, requests, typescript).' },
        },
        ['gerenciador', 'pacote'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'pesquisar_web',
      description: 'Pesquisa na internet e devolve títulos, links e resumos dos principais resultados.',
      parameters: obj({ consulta: { type: 'string', description: 'Termos de busca.' } }, ['consulta']),
    },
  },
  {
    type: 'function',
    function: {
      name: 'consultar_github',
      description:
        'Consulta repositórios no GitHub (públicos; privados se GITHUB_TOKEN estiver configurado). Ações: info (dados do repositório), arquivos (lista uma pasta), ler_arquivo (lê um arquivo de texto), issues (lista issues abertas).',
      parameters: obj(
        {
          repo: { type: 'string', description: 'Repositório no formato dono/nome.' },
          acao: { type: 'string', enum: ['info', 'arquivos', 'ler_arquivo', 'issues'] },
          caminho: { type: 'string', description: 'Caminho dentro do repositório, para arquivos ou ler_arquivo.' },
        },
        ['repo'],
      ),
    },
  },
  {
    type: 'function',
    function: {
      name: 'backup_codeberg',
      description:
        'Faz agora o backup do código atual do DF Agent no Codeberg (cópia extra além do GitHub). Use quando o Danilo pedir "faça backup no Codeberg" ou "fazer backup agora". Não precisa de confirmação; não mexe no GitHub nem no código local.',
      parameters: obj({}, []),
    },
  },
  {
    type: 'function',
    function: {
      name: 'melhorar_codigo',
      description:
        'Propõe uma melhoria no próprio código do DF Agent. Use somente quando o Danilo pedir para melhorar, corrigir ou mudar o próprio DF Agent. Antes de chamar, leia os arquivos atuais com consultar_github. Cada alteração troca um trecho único (antigo -> novo) ou o arquivo inteiro (conteudo). O servidor faz backup, aplica numa cópia, roda os testes e só publica no GitHub se todos passarem; a publicação sempre pede confirmação no card. Não altere tests/, package.json, package-lock.json nem arquivos de deploy.',
      parameters: obj(
        {
          resumo: { type: 'string', description: 'Frase curta e simples, em português, dizendo o que muda para o Danilo.' },
          mensagemCommit: { type: 'string', description: 'Mensagem curta do commit (opcional).' },
          alteracoes: {
            type: 'array',
            description: 'Lista de arquivos a alterar (1 a 15).',
            items: obj(
              {
                caminho: { type: 'string', description: 'Caminho relativo no repositório, ex.: src/chat.js.' },
                antigo: { type: 'string', description: 'Trecho exato e único que existe hoje no arquivo (para trocar um trecho).' },
                novo: { type: 'string', description: 'Texto novo que substitui o trecho antigo.' },
                conteudo: { type: 'string', description: 'Conteúdo completo do arquivo (para criar ou substituir o arquivo inteiro).' },
              },
              ['caminho'],
            ),
          },
        },
        ['resumo', 'alteracoes'],
      ),
    },
  },
];

// Regras de quais arquivos a auto-melhoria pode alterar. O modelo NÃO pode
// mexer em testes, dependências nem arquivos de deploy, para não conseguir
// "passar" nos testes enfraquecendo-os ou mudando o jeito de rodar.
const ARQUIVOS_DE_CODIGO_PROTEGIDOS = new Set([
  'package.json',
  'package-lock.json',
  'Dockerfile',
  'docker-compose.yml',
  'render.yaml',
  'deploy.sh',
  '.gitignore',
  '.env',
  '.env.local',
]);
const PASTAS_DE_CODIGO_PROTEGIDAS = new Set(['tests', '.github', 'node_modules', 'data', 'dist', 'backups', 'scripts']);

export function validarCaminhoDeCodigo(caminho) {
  const bruto = String(caminho || '').trim().replace(/\\/g, '/');
  if (!bruto) throw new Error('Informe o caminho do arquivo.');
  if (bruto.length > 200) throw new Error('Caminho muito longo.');
  if (bruto.startsWith('/') || /^[A-Za-z]:/.test(bruto)) throw new Error('Use um caminho relativo ao repositório, sem barra no início.');
  const partes = bruto.split('/');
  if (partes.some((p) => p === '' || p === '.' || p === '..')) throw new Error('Caminho inválido. Não use ".." nem barras repetidas.');
  const limpo = partes.join('/');
  if (PASTAS_DE_CODIGO_PROTEGIDAS.has(partes[0])) {
    throw new Error(`A pasta ${partes[0]}/ é protegida e não pode ser alterada pela auto-melhoria. Só o Danilo mexe nela.`);
  }
  if (ARQUIVOS_DE_CODIGO_PROTEGIDOS.has(limpo)) {
    throw new Error(`O arquivo ${limpo} é protegido e não pode ser alterado pela auto-melhoria.`);
  }
  const pastasPermitidas = ['src', 'public', 'docs', 'agent'];
  const arquivosRaizPermitidos = ['README.md', 'RELATORIO.md', '.env.example'];
  const permitido = pastasPermitidas.includes(partes[0]) || arquivosRaizPermitidos.includes(limpo);
  if (!permitido) throw new Error(`A auto-melhoria só pode alterar arquivos em src/, public/, docs/, agent/ ou README.md, RELATORIO.md e .env.example (pedido: ${limpo}).`);
  if (partes[0] === 'agent' && !/^agent\/[A-Za-z0-9_.-]+\.(go|ps1|sh|txt|md)$/i.test(limpo)) {
    throw new Error('Arquivo protegido: em agent/ a auto-melhoria só altera fontes de texto (.go, .ps1, .sh, .txt, .md).');
  }
  if (!/\.(js|mjs|css|html|md|go|txt|ps1|sh|svg)$/i.test(limpo) && limpo !== '.env.example') {
    throw new Error('Tipo de arquivo não permitido na auto-melhoria. Use código ou texto (.js, .mjs, .css, .html, .md, .go, .txt, .ps1, .sh, .svg).');
  }
  return limpo;
}

function textoObrigatorio(valor, nome, max = 2000) {
  if (typeof valor !== 'string' || !valor.trim()) throw new Error(`O campo "${nome}" é obrigatório.`);
  if (valor.length > max) throw new Error(`O campo "${nome}" passou do limite de ${max} caracteres.`);
  return valor.trim();
}

export function validarArgumentos(nome, args) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  switch (nome) {
    case 'salvar_memoria': {
      const tipo = String(a.tipo || '').toLowerCase();
      if (!['fato', 'preferencia', 'decisao'].includes(tipo)) {
        throw new Error('Tipo de memória inválido. Use fato, preferencia ou decisao.');
      }
      return { tipo, conteudo: textoObrigatorio(a.conteudo, 'conteudo', 1500) };
    }
    case 'executar_comando':
      return { comando: textoObrigatorio(a.comando, 'comando', 8000) };
    case 'ler_arquivo':
      return { caminho: textoObrigatorio(a.caminho, 'caminho', 500) };
    case 'listar_arquivos':
      return { caminho: typeof a.caminho === 'string' && a.caminho.trim() ? a.caminho.trim().slice(0, 500) : '.' };
    case 'escrever_arquivo': {
      const caminho = textoObrigatorio(a.caminho, 'caminho', 500);
      if (typeof a.conteudo !== 'string') throw new Error('O campo "conteudo" precisa ser texto.');
      if (a.conteudo.length > 200_000) throw new Error('Conteúdo grande demais (limite de 200.000 caracteres).');
      return { caminho, conteudo: a.conteudo };
    }
    case 'apagar_arquivo':
      return { caminho: textoObrigatorio(a.caminho, 'caminho', 500) };
    case 'instalar_pacote': {
      const gerenciador = String(a.gerenciador || '').toLowerCase();
      if (!GERENCIADORES.includes(gerenciador)) {
        throw new Error('Gerenciador inválido. Use winget, pip, npm ou choco.');
      }
      const pacote = textoObrigatorio(a.pacote, 'pacote', 200);
      if (!/^[A-Za-z0-9._@/+:=\-\[\]]+$/.test(pacote)) {
        throw new Error('Nome de pacote inválido. Use apenas letras, números e . _ @ / + : = - [ ].');
      }
      return { gerenciador, pacote };
    }
    case 'pesquisar_web':
      return { consulta: textoObrigatorio(a.consulta, 'consulta', 300) };
    case 'consultar_github': {
      const repo = textoObrigatorio(a.repo, 'repo', 150);
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        throw new Error('Repositório inválido. Use o formato dono/repositorio.');
      }
      const acao = String(a.acao || 'info').toLowerCase();
      if (!['info', 'arquivos', 'ler_arquivo', 'issues'].includes(acao)) {
        throw new Error('Ação inválida. Use info, arquivos, ler_arquivo ou issues.');
      }
      const caminho = typeof a.caminho === 'string' ? a.caminho.trim().slice(0, 300) : '';
      return { repo, acao, caminho };
    }
    case 'backup_codeberg':
      return {};
    case 'melhorar_codigo': {
      const resumo = textoObrigatorio(a.resumo, 'resumo', 300);
      const mensagemCommit = typeof a.mensagemCommit === 'string' ? a.mensagemCommit.trim().slice(0, 200) : '';
      if (!Array.isArray(a.alteracoes) || a.alteracoes.length === 0) {
        throw new Error('Informe pelo menos uma alteração em "alteracoes".');
      }
      if (a.alteracoes.length > 15) throw new Error('Alterações demais de uma vez (limite de 15 arquivos por melhoria).');
      let total = 0;
      const vistas = new Set();
      const alteracoes = a.alteracoes.map((item, indice) => {
        const alt = item && typeof item === 'object' && !Array.isArray(item) ? item : {};
        const caminho = validarCaminhoDeCodigo(alt.caminho);
        if (vistas.has(caminho)) throw new Error(`O arquivo ${caminho} aparece mais de uma vez nas alterações.`);
        vistas.add(caminho);
        if (typeof alt.conteudo === 'string') {
          if (!alt.conteudo.trim()) throw new Error(`O conteúdo de ${caminho} está vazio.`);
          if (alt.conteudo.includes('\u0000')) throw new Error(`O conteúdo de ${caminho} parece binário.`);
          total += alt.conteudo.length;
          return { caminho, conteudo: alt.conteudo };
        }
        if (typeof alt.antigo === 'string' && alt.antigo && typeof alt.novo === 'string') {
          if (alt.antigo === alt.novo) throw new Error(`A alteração ${indice + 1} em ${caminho} não muda nada.`);
          if (alt.antigo.includes('\u0000') || alt.novo.includes('\u0000')) throw new Error(`A alteração em ${caminho} parece binária.`);
          total += alt.antigo.length + alt.novo.length;
          return { caminho, antigo: alt.antigo, novo: alt.novo };
        }
        throw new Error(`A alteração ${indice + 1} (${caminho}) precisa de "conteudo" ou de "antigo" e "novo".`);
      });
      if (total > 160_000) throw new Error('As alterações são grandes demais de uma vez (limite de 160.000 caracteres).');
      return { resumo, ...(mensagemCommit ? { mensagemCommit } : {}), alteracoes };
    }
    default:
      throw new Error(`Ferramenta desconhecida: ${nome}`);
  }
}

export function classificarComando(comando) {
  const texto = String(comando || '');
  for (const regra of REGRAS_COMANDO) {
    if (regra.teste.test(texto)) {
      return { categoria: regra.categoria, motivo: regra.motivo, risco: 'alto' };
    }
  }
  return null;
}

// Pega só o nome da última pasta da pasta de trabalho (ex.: C:\DFAgentWorkspace
// vira DFAgentWorkspace) para o card dizer em linguagem simples onde a ação cai.
export function nomePastaWorkspace(workspace) {
  const texto = String(workspace || '').trim().replace(/[\\/]+$/, '');
  if (!texto) return '';
  const partes = texto.split(/[\\/]/).filter(Boolean);
  return (partes.at(-1) || '').slice(0, 60);
}

// Traduz o comando perigoso para uma frase simples para o card de confirmação.
function descreverComandoPerigoso(classe, comando) {
  const c = comando.toLowerCase();
  if (/\b(restart-computer|reboot)\b/.test(c) || /\bshutdown\b[^\n]*\/r\b/.test(c)) {
    return `Reiniciar o PC (comando: ${comando}).`;
  }
  if (/\b(shutdown|stop-computer|poweroff|halt)\b/.test(c)) {
    return `Desligar o PC (comando: ${comando}).`;
  }
  if (/\b(logoff)\b/.test(c)) {
    return `Fazer logoff no PC (comando: ${comando}).`;
  }
  switch (classe.categoria) {
    case 'exclusao':
      return `Apagar arquivos ou pastas no PC (comando: ${comando}).`;
    case 'disco':
      return `Alterar discos ou partições no PC (comando: ${comando}).`;
    case 'configuracao_do_sistema':
      return `Alterar configuração do sistema no PC (comando: ${comando}).`;
    case 'instalacao':
      return `Instalar, remover ou atualizar programas no PC (comando: ${comando}).`;
    case 'privilegios':
      return `Mudar permissões de arquivos no PC (comando: ${comando}).`;
    case 'execucao_remota':
      return `Baixar e executar código da internet no PC (comando: ${comando}).`;
    case 'arquivos_do_sistema':
      return `Mexer em arquivos do sistema no PC (comando: ${comando}).`;
    default:
      return `Executar comando no PC (comando: ${comando}).`;
  }
}

/**
 * Diz se a ferramenta exige confirmação e devolve os dados para o card de
 * confirmação. Retorna { exigir: false } para ações seguras.
 * A descrição é a frase simples que aparece no card (sem jargão).
 */
export function avaliarRisco(nome, args, { workspace = '' } = {}) {
  if (nome === 'apagar_arquivo') {
    const pasta = nomePastaWorkspace(workspace);
    const onde = pasta ? `na pasta ${pasta} do PC` : 'na pasta de trabalho do PC';
    return {
      exigir: true,
      categoria: 'exclusao',
      risco: 'alto',
      motivo: 'Apagar um arquivo é uma ação destrutiva e não pode ser desfeita.',
      descricao: `Apagar o arquivo ${args.caminho} ${onde}.`,
    };
  }
  if (nome === 'instalar_pacote') {
    const nomes = { winget: 'winget', pip: 'pip', npm: 'npm', choco: 'Chocolatey' };
    return {
      exigir: true,
      categoria: 'instalacao',
      risco: 'alto',
      motivo: 'Instalar software muda o PC e pode pedir permissão de administrador.',
      descricao: `Instalar o pacote ${args.pacote} no PC (usando ${nomes[args.gerenciador] || args.gerenciador}).`,
    };
  }
  if (nome === 'melhorar_codigo') {
    const n = Array.isArray(args.alteracoes) ? args.alteracoes.length : 0;
    const resumo = String(args.resumo || '').trim() || 'melhoria no código';
    return {
      exigir: true,
      categoria: 'auto_melhoria',
      risco: 'alto',
      motivo: 'Alterar o próprio código muda o DF Agent. O servidor faz backup, roda os testes e só publica se todos passarem.',
      descricao: `Melhorar o próprio DF Agent: ${resumo} (${n} arquivo${n === 1 ? '' : 's'}; faz backup antes e só publica se os testes passarem).`,
    };
  }
  if (nome === 'executar_comando') {
    const classe = classificarComando(args.comando);
    if (!classe) return { exigir: false };
    const comando = args.comando.length > 500 ? `${args.comando.slice(0, 500)}…` : args.comando;
    return {
      exigir: true,
      categoria: classe.categoria,
      risco: classe.risco,
      motivo: classe.motivo,
      descricao: descreverComandoPerigoso(classe, comando),
    };
  }
  return { exigir: false };
}

export function rotuloFerramenta(nome) {
  return (
    {
      executar_comando: 'Executar comando no PC',
      ler_arquivo: 'Ler arquivo no PC',
      listar_arquivos: 'Listar arquivos no PC',
      escrever_arquivo: 'Escrever arquivo no PC',
      apagar_arquivo: 'Apagar arquivo no PC',
      melhorar_codigo: 'Melhorar o próprio código',
      backup_codeberg: 'Backup no Codeberg',
      instalar_pacote: 'Instalar pacote no PC',
      pesquisar_web: 'Pesquisar na web',
      consultar_github: 'Consultar GitHub',
      salvar_memoria: 'Salvar memória',
    }[nome] || nome
  );
}
