import { renderizarMarkdown } from './markdown.js';

const $ = (id) => document.getElementById(id);

const ROTULOS_MEMORIA = {
  fato: 'Fatos',
  preferencia: 'Preferências',
  decisao: 'Decisões e combinados',
  resumo: 'Resumos de conversas',
};

const SUGESTOES = [
  { icone: '🧠', texto: 'Lembre que eu prefiro respostas curtas e diretas.' },
  { icone: '📁', texto: 'Liste os arquivos da pasta de trabalho.' },
  { icone: '🔎', texto: 'Pesquise as novidades do Node.js 24.' },
  { icone: '💻', texto: 'Crie um script Python para organizar meus downloads.' },
];

const ICONE_LIXEIRA =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/></svg>';

const el = {
  login: $('tela-login'),
  app: $('app'),
  formLogin: $('form-login'),
  campoSenha: $('campo-senha'),
  btnEntrar: $('btn-entrar'),
  erroLogin: $('erro-login'),
  fundoSidebar: $('fundo-sidebar'),
  btnMenu: $('btn-menu'),
  btnFecharSidebar: $('btn-fechar-sidebar'),
  btnNova: $('btn-nova'),
  listaConversas: $('lista-conversas'),
  btnMemoria: $('btn-memoria'),
  btnBackupCodeberg: $('btn-backup-codeberg'),
  badgeMemoria: $('badge-memoria'),
  statusRodape: $('status-rodape'),
  btnSair: $('btn-sair'),
  tituloConversa: $('titulo-conversa'),
  subtituloModelo: $('subtitulo-modelo'),
  pillModelo: $('pill-modelo'),
  pillAgente: $('pill-agente'),
  btnCancelarComando: $('btn-cancelar-comando'),
  faixaAviso: $('faixa-aviso'),
  telaChat: $('tela-chat'),
  mensagens: $('mensagens'),
  mensagensConteudo: $('mensagens-conteudo'),
  dicaAgente: $('dica-agente'),
  formMensagem: $('form-mensagem'),
  entrada: $('entrada'),
  btnEnviar: $('btn-enviar'),
  btnAnexar: $('btn-anexar'),
  entradaArquivo: $('entrada-arquivo'),
  anexosPendentes: $('anexos-pendentes'),
  telaMemoria: $('tela-memoria'),
  btnVoltarChat: $('btn-voltar-chat'),
  formMemoria: $('form-memoria'),
  memoriaTipo: $('memoria-tipo'),
  memoriaConteudo: $('memoria-conteudo'),
  btnAddMemoria: $('btn-add-memoria'),
  listaMemorias: $('lista-memorias'),
  toast: $('toast'),
  modalFundo: $('modal-fundo'),
  modalTitulo: $('modal-titulo'),
  modalTexto: $('modal-texto'),
  modalCancelar: $('modal-cancelar'),
  modalBtnConfirmar: $('modal-btn-confirmar'),
  menuModelos: $('menu-modelos'),
  listaModelos: $('lista-modelos'),
};
el.pillModeloTexto = el.pillModelo.querySelector('.pill-texto');
el.pillAgenteTexto = el.pillAgente.querySelector('.pill-texto');

const estado = {
  autenticado: false,
  llm: null,
  agente: { online: false, quantidade: 0, agentes: [] },
  memoriaQuantidade: 0,
  banco: '',
  conversas: [],
  atual: null,
  tela: 'chat',
  memorias: [],
  enviando: false,
  pendenteUsuario: '',
  pendenteAnexos: [],
  anexosPendentes: [],
  anexando: false,
  anexosLimites: null,
  decisao: { id: null, aprovar: null },
  avisoAcao: null,
  trocandoModelo: false,
  backupEmAndamento: false,
  pollTimer: null,
  pollEmAndamento: false,
};

class ApiError extends Error {
  constructor(mensagem, status = 0, codigo = '') {
    super(mensagem);
    this.name = 'ApiError';
    this.status = status;
    this.codigo = codigo;
  }
}

async function api(caminho, { metodo = 'GET', corpo } = {}) {
  let resp;
  try {
    resp = await fetch(caminho, {
      method: metodo,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: corpo !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
    });
  } catch {
    throw new ApiError('Não consegui falar com o servidor. Verifique sua conexão e tente de novo.', 0);
  }
  let dados = null;
  try {
    dados = await resp.json();
  } catch {
    dados = null;
  }
  if (!resp.ok) {
    if (resp.status === 401 && estado.autenticado) {
      mostrarLogin('Sua sessão expirou ou não é mais válida. Entre de novo.');
    }
    throw new ApiError(dados?.erro || `O servidor respondeu com erro ${resp.status}.`, resp.status, dados?.codigo || '');
  }
  return dados;
}

function criar(tag, classe = '', texto = null) {
  const no = document.createElement(tag);
  if (classe) no.className = classe;
  if (texto !== null && texto !== undefined) no.textContent = texto;
  return no;
}

let toastTimer = null;
function toast(mensagem, tipo = 'info') {
  clearTimeout(toastTimer);
  el.toast.textContent = mensagem;
  el.toast.className = `toast ${tipo === 'erro' ? 'erro' : tipo === 'ok' ? 'ok' : ''}`.trim();
  el.toast.hidden = false;
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 5000);
}

// Modal próprio de confirmação (funciona também dentro de iframes/previews,
// onde window.confirm pode ser bloqueado).
let modalCancelarAtual = null;
function confirmarAcao({ titulo, texto, rotulo = 'Confirmar' }) {
  if (modalCancelarAtual) modalCancelarAtual();
  return new Promise((resolve) => {
    const anterior = document.activeElement;
    el.modalTitulo.textContent = titulo;
    el.modalTexto.textContent = texto;
    el.modalBtnConfirmar.textContent = rotulo;
    el.modalFundo.hidden = false;
    el.modalCancelar.focus();

    const encerrar = (resultado) => {
      modalCancelarAtual = null;
      el.modalFundo.hidden = true;
      el.modalBtnConfirmar.removeEventListener('click', aceitar);
      el.modalCancelar.removeEventListener('click', cancelar);
      el.modalFundo.removeEventListener('click', cliqueFundo);
      document.removeEventListener('keydown', aoTeclar, true);
      if (anterior instanceof HTMLElement && document.contains(anterior)) anterior.focus();
      resolve(resultado);
    };
    const aceitar = () => encerrar(true);
    const cancelar = () => encerrar(false);
    const cliqueFundo = (evento) => {
      if (evento.target === el.modalFundo) cancelar();
    };
    const aoTeclar = (evento) => {
      if (evento.key === 'Escape') {
        evento.preventDefault();
        evento.stopPropagation();
        cancelar();
      }
    };
    modalCancelarAtual = cancelar;
    el.modalBtnConfirmar.addEventListener('click', aceitar);
    el.modalCancelar.addEventListener('click', cancelar);
    el.modalFundo.addEventListener('click', cliqueFundo);
    document.addEventListener('keydown', aoTeclar, true);
  });
}

function formatarData(ms) {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

function podeConversar() {
  return Boolean(estado.llm && (estado.llm.configurado || estado.llm.modoSimulado));
}

function textoModelo() {
  const l = estado.llm;
  if (!l) return 'DF Agent';
  if (l.modoSimulado) return 'Modo demonstração (sem modelo real)';
  if (!l.configurado) return `${l.provedorNome || 'Modelo'} · sem chave configurada`;
  return `${l.provedorNome} · ${l.modelo}`;
}

// ------------------------------------------------------------- login
function definirErroLogin(mensagem = '') {
  el.erroLogin.textContent = mensagem;
  el.erroLogin.hidden = !mensagem;
}

function mostrarLogin(mensagem = '') {
  estado.autenticado = false;
  estado.llm = null;
  estado.agente = { online: false, quantidade: 0, agentes: [] };
  estado.conversas = [];
  estado.atual = null;
  estado.memorias = [];
  estado.enviando = false;
  estado.pendenteUsuario = '';
  estado.decisao = { id: null, aprovar: null };
  estado.tela = 'chat';
  pararPolling();
  fecharSidebar();
  fecharMenuModelos();
  el.app.classList.add('oculto');
  el.login.classList.remove('oculto');
  el.app.setAttribute('aria-hidden', 'true');
  el.login.setAttribute('aria-hidden', 'false');
  el.listaConversas.replaceChildren();
  el.mensagensConteudo.replaceChildren();
  el.listaMemorias.replaceChildren();
  el.badgeMemoria.textContent = '0';
  definirErroLogin(mensagem);
  setTimeout(() => el.campoSenha.focus(), 80);
}

function esconderLogin() {
  el.login.classList.add('oculto');
  el.app.classList.remove('oculto');
  el.login.setAttribute('aria-hidden', 'true');
  el.app.setAttribute('aria-hidden', 'false');
}

async function tratarLogin(evento) {
  evento.preventDefault();
  const senha = el.campoSenha.value;
  if (!senha) {
    definirErroLogin('Digite a senha para entrar.');
    el.campoSenha.focus();
    return;
  }
  if (el.btnEntrar.disabled) return;
  el.btnEntrar.disabled = true;
  el.btnEntrar.textContent = 'Entrando...';
  definirErroLogin('');
  try {
    const dados = await api('/api/login', { metodo: 'POST', corpo: { senha } });
    el.campoSenha.value = '';
    await iniciarApp(dados);
  } catch (erro) {
    definirErroLogin(erro.message);
    el.campoSenha.select?.();
  } finally {
    el.btnEntrar.disabled = false;
    el.btnEntrar.textContent = 'Entrar';
  }
}

// --------------------------------------------------------- inicialização
async function iniciarApp(dadosSessao) {
  estado.autenticado = true;
  aplicarDadosSessao(dadosSessao);
  esconderLogin();
  await carregarConversas();
  if (!estado.autenticado) return;
  await rotearInicial();
  if (!estado.autenticado) return;
  aplicarStatus();
  iniciarPolling();
}

function aplicarDadosSessao(dados) {
  if (!dados) return;
  if (dados.llm) estado.llm = dados.llm;
  if (dados.agente) estado.agente = dados.agente;
  if (dados.anexos) estado.anexosLimites = dados.anexos;
  if (typeof dados.memoriaQuantidade === 'number') estado.memoriaQuantidade = dados.memoriaQuantidade;
  if (typeof dados.banco === 'string') estado.banco = dados.banco;
}

async function rotearInicial() {
  if (location.hash === '#/memoria') {
    await abrirMemoria({ atualizarHash: false });
    return;
  }
  let id = null;
  const m = location.hash.match(/^#\/chat\/([^/]+)$/);
  if (m) {
    try {
      id = decodeURIComponent(m[1]);
    } catch {
      id = null;
    }
  }
  const alvo = (id && estado.conversas.find((c) => c.id === id)) || estado.conversas[0] || null;
  if (alvo) {
    await selecionarConversa(alvo.id, { atualizarHash: true, rolar: true });
  } else {
    estado.atual = null;
    estado.tela = 'chat';
    history.replaceState(null, '', '#/chat');
    mostrarTelaChat();
    renderListaConversas();
  }
}

async function carregarConversas() {
  try {
    const dados = await api('/api/conversas');
    estado.conversas = dados.conversas || [];
    renderListaConversas();
  } catch (erro) {
    if (estado.autenticado) toast(erro.message, 'erro');
  }
}

// ----------------------------------------------------------- status/pills
function iniciarPolling() {
  pararPolling();
  estado.pollTimer = setInterval(() => {
    if (!document.hidden) atualizarStatus();
  }, 8000);
}

function pararPolling() {
  if (estado.pollTimer) clearInterval(estado.pollTimer);
  estado.pollTimer = null;
}

async function atualizarStatus() {
  if (!estado.autenticado || estado.pollEmAndamento) return;
  estado.pollEmAndamento = true;
  try {
    const dados = await api('/api/estado');
    if (!estado.autenticado) return;
    aplicarDadosSessao(dados);
    aplicarStatus();
  } catch {
    // Erros de rede são silenciosos no polling; 401 já troca para o login.
  } finally {
    estado.pollEmAndamento = false;
  }
}

function aplicarStatus() {
  const l = estado.llm;
  if (l) {
    if (l.modoSimulado) {
      el.pillModelo.className = 'pill demo pill-botao';
      el.pillModeloTexto.textContent = 'Modo demonstração';
    } else if (!l.configurado) {
      el.pillModelo.className = 'pill erro pill-botao';
      el.pillModeloTexto.textContent = 'Modelo sem chave';
    } else {
      el.pillModelo.className = 'pill ok pill-botao';
      el.pillModeloTexto.textContent = `${l.provedorNome} · ${l.modelo}`;
    }
    el.pillModelo.title = `Ver modelos e disponibilidade. Provedor: ${l.provedorNome} | Modelo: ${l.modelo}`;
  }
  renderizarListaModelos();

  if (!l) {
    el.faixaAviso.hidden = true;
  } else if (l.modoSimulado) {
    el.faixaAviso.hidden = false;
    el.faixaAviso.className = 'faixa-aviso';
    el.faixaAviso.textContent =
      'Modo demonstração ativo: as respostas são simuladas e não há modelo de IA real conectado. Defina LLM_API_KEY no servidor para conversar de verdade.';
  } else if (!l.configurado) {
    el.faixaAviso.hidden = false;
    el.faixaAviso.className = 'faixa-aviso erro';
    el.faixaAviso.textContent =
      'O modelo de IA ainda não está configurado. Defina LLM_API_KEY (e LLM_MODEL, se precisar) no servidor e reinicie o DF Agent.';
  } else {
    el.faixaAviso.hidden = true;
  }

  const ag = estado.agente || { online: false, agentes: [] };
  const online = Boolean(ag.online);
  el.pillAgente.className = `pill ${online ? 'online' : 'offline'}`;
  el.pillAgenteTexto.textContent = online ? 'Agente online' : 'Agente offline';
  const agente = (ag.agentes || []).find((a) => a.online);
  const emAndamento = agente?.emAndamento || (ag.agentes || []).map((a) => a.emAndamento).find(Boolean) || null;
  el.pillAgente.title = online
    ? `PC: ${agente?.hostname || 'conectado'} | Pasta de trabalho: ${agente?.workspace || '—'}${emAndamento ? ' | Comando em andamento' : ''}`
    : 'O agente do PC não está conectado.';
  if (el.pillAgenteTexto && emAndamento) el.pillAgenteTexto.textContent = 'Comando em andamento';
  if (el.btnCancelarComando) el.btnCancelarComando.hidden = !emAndamento;
  el.dicaAgente.hidden = online;

  el.statusRodape.textContent = `${l?.modelo || 'Modelo'} · PC ${online ? 'conectado' : 'offline'}${estado.banco ? ` · banco ${estado.banco}` : ''}`;
  el.badgeMemoria.textContent = String(estado.memoriaQuantidade ?? 0);
  if (estado.tela === 'chat') el.subtituloModelo.textContent = textoModelo();
  atualizarComposer();
}

// ------------------------------------------------------ seletor de modelo
function fecharMenuModelos() {
  if (!el.menuModelos) return;
  el.menuModelos.hidden = true;
  el.pillModelo.setAttribute('aria-expanded', 'false');
}

function alternarMenuModelos() {
  if (el.menuModelos.hidden) {
    renderizarListaModelos();
    el.menuModelos.hidden = false;
    el.listaModelos.scrollTop = 0;
    el.pillModelo.setAttribute('aria-expanded', 'true');
  } else {
    fecharMenuModelos();
  }
}

function itensModelos() {
  const l = estado.llm;
  if (!l) return [];
  const itens = [];
  const ativo = l.presetAtivo;
  if (ativo?.id === 'mock') {
    itens.push({
      id: 'mock',
      nome: 'Modo demonstração',
      descricao: 'Respostas simuladas, sem modelo de IA real conectado.',
      ativo: true,
      disponivel: true,
      motivo: '',
    });
  } else if (ativo?.id === 'personalizado') {
    itens.push({
      id: 'personalizado',
      nome: 'Personalizado',
      descricao: `${l.provedorNome} · ${l.modelo}`,
      ativo: true,
      disponivel: Boolean(l.configurado),
      motivo: l.configurado ? '' : 'configure LLM_API_KEY no servidor',
    });
  }
  for (const preset of l.presets || []) itens.push(preset);
  return itens;
}

function renderizarListaModelos() {
  if (!el.listaModelos) return;
  const l = estado.llm;
  el.listaModelos.replaceChildren();
  if (!l) return;
  for (const item of itensModelos()) {
    const indisponivel = item.disponivel === false;
    const botao = criar(
      'button',
      `modelo-opcao${item.ativo ? ' ativo' : ''}${indisponivel ? ' indisponivel' : ''}`,
    );
    botao.type = 'button';
    botao.dataset.modeloId = item.id;
    botao.setAttribute('role', 'option');
    botao.setAttribute('aria-selected', item.ativo ? 'true' : 'false');
    if (indisponivel) botao.setAttribute('aria-disabled', 'true');

    const topo = criar('span', 'modelo-topo');
    topo.appendChild(criar('strong', 'modelo-nome', item.nome));
    const rotulo = item.ativo ? 'Em uso' : indisponivel ? 'Indisponível' : 'Disponível';
    topo.appendChild(
      criar('span', `modelo-tag${item.ativo ? ' ativo' : ''}${indisponivel ? ' indisponivel' : ''}`, rotulo),
    );
    botao.appendChild(topo);

    if (item.motivo) botao.appendChild(criar('span', 'modelo-motivo', item.motivo));
    if (item.descricao) botao.appendChild(criar('span', 'modelo-descricao', item.descricao));
    if (Array.isArray(item.requisitos) && item.requisitos.length) {
      botao.appendChild(
        criar('span', 'modelo-dica', `API compatível com OpenAI: defina ${item.requisitos.join(', ')} no servidor.`),
      );
    }
    el.listaModelos.appendChild(botao);
  }
}

async function escolherModelo(id) {
  const item = itensModelos().find((i) => i.id === id);
  if (!item) return;
  if (item.disponivel === false) {
    toast(`${item.nome}: ${item.motivo || 'modelo não disponível no provedor configurado'}`, 'erro');
    return;
  }
  if (item.ativo) {
    fecharMenuModelos();
    return;
  }
  if (estado.trocandoModelo) return;
  estado.trocandoModelo = true;
  try {
    const dados = await api('/api/modelo', { metodo: 'POST', corpo: { id } });
    estado.llm = dados.llm;
    if (estado.autenticado) {
      aplicarStatus();
      toast(
        `Modelo alterado para ${dados.llm.presetAtivo?.nome || dados.llm.modelo}. Vale para as próximas mensagens.`,
        'ok',
      );
    }
  } catch (erro) {
    if (estado.autenticado) toast(erro.message || 'Não consegui trocar o modelo agora.', 'erro');
  } finally {
    estado.trocandoModelo = false;
  }
  fecharMenuModelos();
}

// ------------------------------------------------------------ sidebar
function abrirSidebar() {
  el.app.classList.add('sidebar-aberta');
}

function fecharSidebar() {
  el.app.classList.remove('sidebar-aberta');
}

function renderListaConversas() {
  el.listaConversas.replaceChildren();
  if (!estado.conversas.length) {
    el.listaConversas.appendChild(criar('div', 'conv-vazio', 'Nenhuma conversa ainda. Envie uma mensagem para começar.'));
    return;
  }
  const idAtual = estado.tela === 'chat' ? estado.atual?.conversa?.id : null;
  for (const conv of estado.conversas) {
    const linha = criar('div', `conv-linha${conv.id === idAtual ? ' ativa' : ''}`);
    const item = criar('button', 'conv-item');
    item.type = 'button';
    item.title = conv.titulo;
    item.appendChild(criar('span', 'conv-titulo', conv.titulo));
    item.appendChild(criar('span', 'conv-preview', conv.ultimaMensagem || 'Sem mensagens'));
    item.addEventListener('click', () => {
      if (estado.enviando) {
        toast('Aguarde o DF Agent terminar a resposta antes de trocar de conversa.');
        return;
      }
      fecharSidebar();
      if (conv.id === idAtual) return;
      selecionarConversa(conv.id, { atualizarHash: true, rolar: true });
    });
    const excluir = criar('button', 'conv-excluir');
    excluir.type = 'button';
    excluir.title = 'Excluir conversa';
    excluir.setAttribute('aria-label', `Excluir conversa ${conv.titulo}`);
    excluir.innerHTML = ICONE_LIXEIRA;
    excluir.addEventListener('click', (ev) => {
      ev.stopPropagation();
      excluirConversa(conv);
    });
    linha.appendChild(item);
    linha.appendChild(excluir);
    el.listaConversas.appendChild(linha);
  }
}

async function selecionarConversa(id, { atualizarHash = true, rolar = true } = {}) {
  if (!estado.autenticado || estado.enviando) return;
  try {
    const dados = await api(`/api/conversas/${encodeURIComponent(id)}`);
    estado.atual = dados;
    estado.tela = 'chat';
    if (atualizarHash) history.replaceState(null, '', `#/chat/${dados.conversa.id}`);
    mostrarTelaChat();
    renderListaConversas();
    fecharSidebar();
    if (rolar) rolarParaFim();
    if (podeConversar() && window.matchMedia('(min-width: 901px)').matches) el.entrada.focus();
  } catch (erro) {
    if (!estado.autenticado) return;
    toast(erro.message, 'erro');
    if (erro.status === 404) {
      await carregarConversas();
      if (!estado.autenticado) return;
      if (estado.conversas.length) await selecionarConversa(estado.conversas[0].id, { atualizarHash: true });
      else {
        estado.atual = null;
        estado.tela = 'chat';
        history.replaceState(null, '', '#/chat');
        mostrarTelaChat();
        renderListaConversas();
      }
    }
  }
}

async function novaConversa() {
  if (estado.enviando) {
    toast('Aguarde o DF Agent terminar a resposta antes de criar outra conversa.');
    return;
  }
  el.btnNova.disabled = true;
  try {
    const dados = await api('/api/conversas', { metodo: 'POST', corpo: {} });
    estado.atual = dados;
    estado.tela = 'chat';
    history.replaceState(null, '', `#/chat/${dados.conversa.id}`);
    await carregarConversas();
    if (!estado.autenticado) return;
    mostrarTelaChat();
    fecharSidebar();
    if (podeConversar()) el.entrada.focus();
  } catch (erro) {
    if (estado.autenticado) toast(erro.message, 'erro');
  } finally {
    el.btnNova.disabled = estado.enviando;
  }
}

async function excluirConversa(conv) {
  if (estado.enviando) {
    toast('Aguarde o DF Agent terminar a resposta antes de excluir uma conversa.');
    return;
  }
  const confirmar = await confirmarAcao({
    titulo: 'Excluir conversa?',
    texto: `A conversa "${conv.titulo}" e as mensagens dela serão apagadas. O resumo dessa conversa também será removido; fatos, preferências e decisões continuam guardados.`,
    rotulo: 'Excluir conversa',
  });
  if (!confirmar) return;
  try {
    await api(`/api/conversas/${encodeURIComponent(conv.id)}`, { metodo: 'DELETE' });
    toast('Conversa excluída.', 'ok');
    const eraAtual = estado.atual?.conversa?.id === conv.id;
    await carregarConversas();
    await atualizarStatus();
    if (!estado.autenticado) return;
    if (eraAtual) {
      if (estado.conversas.length) {
        await selecionarConversa(estado.conversas[0].id, { atualizarHash: true, rolar: true });
      } else {
        estado.atual = null;
        estado.tela = 'chat';
        history.replaceState(null, '', '#/chat');
        mostrarTelaChat();
        renderListaConversas();
      }
    } else {
      renderListaConversas();
    }
  } catch (erro) {
    if (estado.autenticado) toast(erro.message, 'erro');
  }
}

// ---------------------------------------------------------------- chat
function mostrarTelaChat() {
  el.telaChat.hidden = false;
  el.telaMemoria.hidden = true;
  el.btnMemoria.classList.remove('ativo');
  estado.tela = 'chat';
  el.tituloConversa.textContent = estado.atual?.conversa?.titulo || 'DF Agent';
  el.subtituloModelo.textContent = textoModelo();
  renderMensagens();
  atualizarComposer();
}

function mostrarTelaChatVazia() {
  estado.atual = null;
  estado.tela = 'chat';
  history.replaceState(null, '', '#/chat');
  mostrarTelaChat();
  renderListaConversas();
}

function ajustarAlturaEntrada() {
  const alt = el.entrada.scrollHeight;
  if (!alt) return;
  el.entrada.style.height = 'auto';
  el.entrada.style.height = `${Math.min(alt, 160)}px`;
}

function atualizarComposer() {
  const ocupado = estado.enviando;
  const bloqueado = ocupado || !podeConversar() || estado.anexando;
  el.entrada.disabled = bloqueado;
  el.btnEnviar.disabled = bloqueado;
  if (el.btnAnexar) el.btnAnexar.disabled = bloqueado;
  el.btnEnviar.classList.toggle('carregando', ocupado);
  el.btnEnviar.setAttribute('aria-label', ocupado ? 'Aguardando resposta' : 'Enviar mensagem');
  el.entrada.placeholder = ocupado
    ? 'DF Agent está trabalhando...'
    : podeConversar()
      ? 'Fale com o DF Agent...'
      : 'Configure o modelo no servidor para conversar';
  el.btnNova.disabled = ocupado;
}

function rolarParaFim() {
  requestAnimationFrame(() => {
    el.mensagens.scrollTop = el.mensagens.scrollHeight;
  });
}

function criarBoasVindas() {
  const wrap = criar('div', 'boas-vindas');
  const img = document.createElement('img');
  img.src = '/favicon.svg';
  img.alt = '';
  img.width = 58;
  img.height = 58;
  img.className = 'boas-logo';
  wrap.appendChild(img);
  wrap.appendChild(criar('h2', '', 'Olá, Danilo. Como posso ajudar?'));
  wrap.appendChild(
    criar(
      'p',
      '',
      'Converse, peça código, pesquise ou mande o DF Agent executar tarefas no seu PC. Ele lembra do que for importante entre as conversas.',
    ),
  );
  const grid = criar('div', 'sugestoes');
  for (const s of SUGESTOES) {
    const btn = criar('button', 'sugestao');
    btn.type = 'button';
    btn.disabled = !podeConversar();
    btn.appendChild(criar('span', 'sugestao-icone', s.icone));
    btn.appendChild(criar('span', 'sugestao-texto', s.texto));
    btn.addEventListener('click', () => enviarMensagem(s.texto));
    grid.appendChild(btn);
  }
  wrap.appendChild(grid);
  return wrap;
}

function formatarTamanho(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function rotuloAnexo(anexo) {
  return { pdf: 'PDF', imagem: 'Imagem', video: 'Vídeo', texto: 'Texto' }[anexo.categoria] || 'Arquivo';
}

function avisoDoAnexo(anexo, { curto = false } = {}) {
  const partes = [];
  if (anexo.aviso) partes.push(anexo.aviso);
  else if (anexo.categoria === 'imagem') partes.push('o modelo não vê imagens: só recebe e guarda');
  else if (anexo.categoria === 'video') partes.push('vídeo não é analisado: só recebe e guarda');
  if (anexo.pcCaminho) partes.push(`salvo no PC em ${anexo.pcCaminho}`);
  else if (anexo.pcErro) partes.push(curto ? 'não foi salvo no PC (agente offline)' : `não foi salvo no PC (${anexo.pcErro})`);
  return partes.join(' · ');
}

function criarBlocoAnexos(anexos) {
  const wrap = criar('div', 'anexos-msg');
  for (const anexo of anexos) {
    const item = criar('div', 'anexo-msg');
    const url = anexo.url || (anexo.id ? `/api/anexos/${encodeURIComponent(anexo.id)}` : '');
    if (url && anexo.categoria === 'imagem') {
      const img = document.createElement('img');
      img.src = url;
      img.alt = anexo.nome || 'imagem anexada';
      img.loading = 'lazy';
      img.className = 'anexo-miniatura';
      item.appendChild(img);
    } else if (url && anexo.categoria === 'video') {
      const video = document.createElement('video');
      video.src = url;
      video.controls = true;
      video.preload = 'metadata';
      video.className = 'anexo-video';
      item.appendChild(video);
    }
    const rotulo = `${rotuloAnexo(anexo)} · ${anexo.nome || 'arquivo'} (${formatarTamanho(anexo.tamanho)})`;
    if (url) {
      const link = criar('a', '', rotulo);
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      item.appendChild(link);
    } else {
      item.appendChild(criar('span', 'anexo-meta', rotulo));
    }
    const aviso = avisoDoAnexo(anexo);
    if (aviso) item.appendChild(criar('span', 'anexo-meta', aviso));
    wrap.appendChild(item);
  }
  return wrap;
}

function criarBolha(mensagem) {
  const ehUsuario = mensagem.papel === 'user';
  const artigo = criar('article', `msg ${ehUsuario ? 'msg-usuario' : 'msg-assistente'}`);
  if (!ehUsuario) {
    const avatar = document.createElement('img');
    avatar.src = '/favicon.svg';
    avatar.alt = '';
    avatar.width = 30;
    avatar.height = 30;
    avatar.className = 'msg-avatar';
    artigo.appendChild(avatar);
  }
  const anexos = Array.isArray(mensagem.anexos) ? mensagem.anexos : [];
  const temTexto = Boolean(String(mensagem.conteudo || '').trim());
  if (!ehUsuario || temTexto) {
    const corpo = criar('div', ehUsuario ? 'msg-corpo' : 'msg-corpo markdown');
    if (ehUsuario) corpo.textContent = mensagem.conteudo;
    else corpo.innerHTML = renderizarMarkdown(mensagem.conteudo);
    artigo.appendChild(corpo);
  }
  if (anexos.length) artigo.appendChild(criarBlocoAnexos(anexos));
  if (!ehUsuario && mensagem.resumo) {
    const resumo = criar('div', 'resumo-tarefa');
    const corpoResumo = criar('div', 'resumo-corpo markdown');
    corpoResumo.innerHTML = renderizarMarkdown(String(mensagem.resumo));
    resumo.appendChild(corpoResumo);
    artigo.appendChild(resumo);
  }
  return artigo;
}

function renderAnexosPendentes() {
  if (!el.anexosPendentes) return;
  el.anexosPendentes.replaceChildren();
  const lista = estado.anexosPendentes || [];
  el.anexosPendentes.hidden = !lista.length;
  for (const anexo of lista) {
    const chip = criar('div', 'anexo-chip');
    chip.appendChild(criar('span', 'anexo-nome', anexo.nome || 'arquivo'));
    chip.appendChild(criar('span', 'anexo-meta', `${rotuloAnexo(anexo)} · ${formatarTamanho(anexo.tamanho)}`));
    const aviso = avisoDoAnexo(anexo, { curto: true });
    if (aviso) chip.appendChild(criar('span', 'anexo-aviso', aviso));
    const remover = criar('button', '', '✕');
    remover.type = 'button';
    remover.dataset.removerAnexo = anexo.id;
    remover.setAttribute('aria-label', `Remover anexo ${anexo.nome || ''}`);
    chip.appendChild(remover);
    el.anexosPendentes.appendChild(chip);
  }
}

async function anexarArquivos(lista) {
  const arquivos = [...(lista || [])];
  if (!arquivos.length || estado.enviando) return;
  if (!podeConversar()) {
    toast('O modelo de IA ainda não está configurado no servidor. Defina LLM_API_KEY e reinicie o DF Agent.', 'erro');
    return;
  }
  for (const arquivo of arquivos) {
    if (!estado.autenticado) return;
    const limite = estado.anexosLimites;
    if (limite?.maxArquivoBytes && arquivo.size > limite.maxArquivoBytes) {
      toast(`"${arquivo.name}" é grande demais. O limite por arquivo é ${limite.maxArquivoMb} MB.`, 'erro');
      continue;
    }
    if (limite?.maxTotalBytes) {
      const somaAtual = estado.anexosPendentes.reduce((s, a) => s + (Number(a.tamanho) || 0), 0);
      if (somaAtual + arquivo.size > limite.maxTotalBytes) {
        toast(`A soma dos anexos passaria do limite total de ${limite.maxTotalMb} MB. Envie a mensagem atual antes de anexar mais.`, 'erro');
        continue;
      }
    }
    estado.anexando = true;
    atualizarComposer();
    toast(`Enviando anexo "${arquivo.name}"...`);
    try {
      const resp = await fetch(`/api/anexos?nome=${encodeURIComponent(arquivo.name)}`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': arquivo.type || 'application/octet-stream' },
        body: arquivo,
      });
      let dados = null;
      try {
        dados = await resp.json();
      } catch {
        dados = null;
      }
      if (!resp.ok) {
        if (resp.status === 401 && estado.autenticado) {
          mostrarLogin('Sua sessão expirou ou não é mais válida. Entre de novo.');
        }
        throw new ApiError(dados?.erro || `Não consegui anexar "${arquivo.name}" (erro ${resp.status}).`, resp.status);
      }
      estado.anexosPendentes.push(dados.anexo);
      const aviso = avisoDoAnexo(dados.anexo, { curto: true });
      toast(`Anexo "${arquivo.name}" pronto.${aviso ? ` ${aviso}.` : ''}`, 'ok');
    } catch (erro) {
      if (estado.autenticado) toast(erro.message || `Não consegui anexar "${arquivo.name}".`, 'erro');
    } finally {
      estado.anexando = false;
      atualizarComposer();
      renderAnexosPendentes();
    }
  }
  renderAnexosPendentes();
  if (estado.autenticado && podeConversar() && !estado.enviando) el.entrada.focus();
}

function criarDigitando() {
  const artigo = criar('article', 'msg msg-assistente');
  const avatar = document.createElement('img');
  avatar.src = '/favicon.svg';
  avatar.alt = '';
  avatar.width = 30;
  avatar.height = 30;
  avatar.className = 'msg-avatar';
  artigo.appendChild(avatar);
  const corpo = criar('div', 'msg-corpo');
  const pontos = criar('div', 'digitando');
  pontos.setAttribute('role', 'status');
  pontos.setAttribute('aria-label', 'DF Agent está pensando');
  pontos.appendChild(criar('span'));
  pontos.appendChild(criar('span'));
  pontos.appendChild(criar('span'));
  corpo.appendChild(pontos);
  artigo.appendChild(corpo);
  return artigo;
}

function criarCartaoAcao(acao) {
  const emAndamento = estado.decisao.id === acao.id;
  const statusVisual = emAndamento ? 'executando' : acao.status;
  const card = criar('div', `acao status-${statusVisual}${emAndamento ? ' processando' : ''}`);
  card.dataset.acaoId = acao.id;

  const topo = criar('div', 'acao-topo');
  const rotulos = {
    pendente: 'Confirmação necessária',
    executando: 'Executando',
    executada: 'Executada',
    falhou: 'Falhou',
    recusada: 'Recusada',
  };
  topo.appendChild(criar('span', 'selo', emAndamento ? 'Processando' : rotulos[acao.status] || acao.status));
  topo.appendChild(criar('span', 'acao-rotulo', acao.rotulo || acao.ferramenta));
  card.appendChild(topo);
  card.appendChild(criar('p', 'acao-desc', acao.descricao));

  if (acao.argumentos && Object.keys(acao.argumentos).length) {
    const detalhes = document.createElement('details');
    detalhes.className = 'acao-detalhes';
    detalhes.appendChild(criar('summary', '', 'Ver detalhes técnicos'));
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(acao.argumentos, null, 2);
    detalhes.appendChild(pre);
    card.appendChild(detalhes);
  }

  if (acao.status === 'pendente' && !emAndamento) {
    const outroProcessando = Boolean(estado.decisao.id) || estado.enviando;
    const botoes = criar('div', 'acao-botoes');
    const confirmar = criar('button', 'btn-confirmar', 'Confirmar');
    confirmar.type = 'button';
    confirmar.dataset.confirmar = acao.id;
    confirmar.disabled = outroProcessando;
    const recusar = criar('button', 'btn-recusar', 'Recusar');
    recusar.type = 'button';
    recusar.dataset.recusar = acao.id;
    recusar.disabled = outroProcessando;
    botoes.appendChild(confirmar);
    botoes.appendChild(recusar);
    card.appendChild(botoes);
    if (estado.avisoAcao?.id === acao.id) {
      const aviso = criar('p', 'acao-aviso', estado.avisoAcao.mensagem);
      aviso.setAttribute('role', 'alert');
      card.appendChild(aviso);
    }
    return card;
  }

  if (emAndamento) {
    const linha = criar('div', 'acao-status executando');
    linha.appendChild(criar('span', 'spin'));
    linha.appendChild(
      criar(
        'span',
        '',
        estado.decisao.aprovar
          ? 'Executando no PC e aguardando o modelo concluir...'
          : 'Registrando a recusa e aguardando o modelo...',
      ),
    );
    card.appendChild(linha);
    return card;
  }

  if (acao.status === 'executando') {
    const linha = criar('div', 'acao-status executando');
    linha.appendChild(criar('span', 'spin'));
    linha.appendChild(criar('span', '', 'Executando no PC...'));
    card.appendChild(linha);
    return card;
  }

  const statusLinha = criar('div', `acao-status ${acao.status}`);
  const icones = { executada: '✓', falhou: '✕', recusada: '—' };
  statusLinha.appendChild(criar('span', '', icones[acao.status] || '•'));
  const textos = {
    executada: 'Ação executada.',
    falhou: 'A ação falhou.',
    recusada: 'Recusada. Nada foi executado.',
  };
  statusLinha.appendChild(criar('span', '', textos[acao.status] || acao.status));
  card.appendChild(statusLinha);

  if (acao.resultado) {
    const detalhes = document.createElement('details');
    detalhes.className = 'acao-resultado';
    detalhes.appendChild(criar('summary', '', 'Ver resultado'));
    const pre = document.createElement('pre');
    pre.textContent = String(acao.resultado).slice(0, 5000);
    detalhes.appendChild(pre);
    card.appendChild(detalhes);
  }
  return card;
}

function renderMensagens() {
  const cont = el.mensagensConteudo;
  cont.replaceChildren();
  const mensagens = [...(estado.atual?.mensagens || [])].sort((a, b) => a.criadaEm - b.criadaEm);
  const acoes = [...(estado.atual?.acoes || [])].sort((a, b) => a.criadaEm - b.criadaEm);

  if (!mensagens.length && !acoes.length && !estado.enviando && !estado.pendenteUsuario) {
    cont.appendChild(criarBoasVindas());
    return;
  }

  // Cada card de ação aparece depois da mensagem que o acompanha (ou no fim).
  const acoesPorMensagem = new Map();
  const restantes = [];
  for (const acao of acoes) {
    let indice = mensagens.findIndex((m) => m.criadaEm >= acao.criadaEm);
    if (indice === -1) {
      restantes.push(acao);
      continue;
    }
    const tempo = mensagens[indice].criadaEm;
    while (indice + 1 < mensagens.length && mensagens[indice + 1].criadaEm === tempo) indice++;
    if (!acoesPorMensagem.has(indice)) acoesPorMensagem.set(indice, []);
    acoesPorMensagem.get(indice).push(acao);
  }

  mensagens.forEach((m, i) => {
    cont.appendChild(criarBolha(m));
    for (const acao of acoesPorMensagem.get(i) || []) cont.appendChild(criarCartaoAcao(acao));
  });
  for (const acao of restantes) cont.appendChild(criarCartaoAcao(acao));
  agendarAtualizacaoAcao(acoes.some((a) => a.status === 'executando'));

  if (estado.pendenteUsuario || estado.pendenteAnexos.length) {
    cont.appendChild(criarBolha({ papel: 'user', conteudo: estado.pendenteUsuario, anexos: estado.pendenteAnexos }));
  }
  if (estado.enviando) cont.appendChild(criarDigitando());
}

async function enviarMensagem(textoBruto) {
  const texto = String(textoBruto ?? '').trim();
  const anexosParaEnviar = estado.anexosPendentes.slice();
  if ((!texto && !anexosParaEnviar.length) || estado.enviando || estado.anexando) return;
  if (!podeConversar()) {
    toast('O modelo de IA ainda não está configurado no servidor. Defina LLM_API_KEY e reinicie o DF Agent.', 'erro');
    return;
  }

  estado.enviando = true;
  estado.pendenteUsuario = texto;
  estado.pendenteAnexos = anexosParaEnviar;
  estado.anexosPendentes = [];
  renderAnexosPendentes();
  el.entrada.value = '';
  ajustarAlturaEntrada();
  atualizarComposer();

  if (!estado.atual) {
    try {
      const nova = await api('/api/conversas', { metodo: 'POST', corpo: {} });
      estado.atual = nova;
      history.replaceState(null, '', `#/chat/${nova.conversa.id}`);
      await carregarConversas();
    } catch (erro) {
      estado.enviando = false;
      estado.pendenteUsuario = '';
      estado.pendenteAnexos = [];
      estado.anexosPendentes = anexosParaEnviar;
      renderAnexosPendentes();
      if (estado.autenticado) {
        toast(erro.message, 'erro');
        mostrarTelaChat();
      }
      return;
    }
  }

  mostrarTelaChat();
  rolarParaFim();
  // Atualiza o status para mostrar "Comando em andamento" e o botão de cancelar.
  setTimeout(() => {
    if (estado.autenticado && estado.enviando) atualizarStatus();
  }, 2500);

  try {
    const id = estado.atual.conversa.id;
    const dados = await api(`/api/conversas/${encodeURIComponent(id)}/mensagens`, {
      metodo: 'POST',
      corpo: { conteudo: texto, anexos: anexosParaEnviar.map((a) => a.id) },
    });
    estado.atual = dados;
    estado.enviando = false;
    estado.pendenteUsuario = '';
    estado.pendenteAnexos = [];
    await carregarConversas();
    await atualizarStatus();
    if (!estado.autenticado) return;
    mostrarTelaChat();
    renderListaConversas();
    rolarParaFim();
    if (podeConversar()) el.entrada.focus();
  } catch (erro) {
    estado.enviando = false;
    estado.pendenteUsuario = '';
    estado.pendenteAnexos = [];
    estado.anexosPendentes = anexosParaEnviar;
    renderAnexosPendentes();
    if (!estado.autenticado) return;
    toast(erro.message, 'erro');
    try {
      if (estado.atual) {
        estado.atual = await api(`/api/conversas/${encodeURIComponent(estado.atual.conversa.id)}`);
      }
    } catch {
      /* mantém o que está na tela */
    }
    if (!estado.autenticado) return;
    mostrarTelaChat();
    renderListaConversas();
  }
}

let timerAcao = null;

// Se a página for recarregada com uma ação ainda "executando", atualiza a
// conversa de tempos em tempos até o servidor concluir a ação.
function agendarAtualizacaoAcao(ativo) {
  if (timerAcao) {
    clearTimeout(timerAcao);
    timerAcao = null;
  }
  if (!ativo || !estado.autenticado || estado.enviando || estado.decisao.id) return;
  const conversaId = estado.atual?.conversa?.id;
  if (!conversaId) return;
  timerAcao = setTimeout(async () => {
    timerAcao = null;
    if (!estado.autenticado || estado.enviando || estado.decisao.id) return;
    if (estado.atual?.conversa?.id !== conversaId) return;
    try {
      const dados = await api(`/api/conversas/${encodeURIComponent(conversaId)}`);
      if (!estado.autenticado || estado.atual?.conversa?.id !== conversaId) return;
      estado.atual = dados;
      if (estado.tela === 'chat') {
        renderMensagens();
        renderListaConversas();
      } else {
        agendarAtualizacaoAcao((dados.acoes || []).some((a) => a.status === 'executando'));
      }
    } catch {
      if (estado.autenticado) agendarAtualizacaoAcao(true);
    }
  }, 2500);
}

async function decidirAcao(id, aprovar) {
  if (estado.decisao.id) {
    toast('Já existe uma ação sendo processada. Aguarde terminar.');
    return;
  }
  if (estado.enviando) return;
  estado.decisao = { id, aprovar };
  estado.avisoAcao = null;
  renderMensagens();
  rolarParaFim();
  try {
    const dados = await api(`/api/acoes/${encodeURIComponent(id)}/decidir`, {
      metodo: 'POST',
      corpo: { aprovar },
    });
    estado.atual = dados;
    estado.decisao = { id: null, aprovar: null };
    await carregarConversas();
    await atualizarStatus();
    if (!estado.autenticado) return;
    mostrarTelaChat();
    renderListaConversas();
    rolarParaFim();
  } catch (erro) {
    estado.decisao = { id: null, aprovar: null };
    if (!estado.autenticado) return;
    const offline = erro.codigo === 'AGENTE_OFFLINE' || /agente do PC est\u00e1 offline/i.test(erro.message || '');
    estado.avisoAcao = offline
      ? { id, mensagem: erro.message || 'O agente do PC está offline. A ação continua pendente. Inicie o DF Agent no Windows e clique em Confirmar de novo.' }
      : { id, mensagem: erro.message || 'Não consegui decidir a ação agora. Tente de novo.' };
    toast(erro.message, 'erro');
    try {
      if (estado.atual) {
        estado.atual = await api(`/api/conversas/${encodeURIComponent(estado.atual.conversa.id)}`);
      }
    } catch {
      /* mantém o que está na tela */
    }
    if (!estado.autenticado) return;
    mostrarTelaChat();
  }
}

// ------------------------------------------------------------- memória
async function abrirMemoria({ atualizarHash = true } = {}) {
  if (!estado.autenticado) return;
  estado.tela = 'memoria';
  if (atualizarHash && location.hash !== '#/memoria') history.replaceState(null, '', '#/memoria');
  el.telaChat.hidden = true;
  el.telaMemoria.hidden = false;
  el.btnMemoria.classList.add('ativo');
  el.tituloConversa.textContent = 'Memória do DF Agent';
  el.subtituloModelo.textContent = 'Fatos, preferências, decisões e resumos';
  fecharSidebar();
  el.listaMemorias.replaceChildren(criar('p', 'memoria-vazia', 'Carregando memória...'));
  try {
    const dados = await api('/api/memorias');
    if (!estado.autenticado) return;
    estado.memorias = dados.memorias || [];
    estado.memoriaQuantidade = estado.memorias.length;
    renderMemorias();
  } catch (erro) {
    if (!estado.autenticado) return;
    el.listaMemorias.replaceChildren(criar('p', 'memoria-vazia', 'Não consegui carregar a memória agora.'));
    toast(erro.message, 'erro');
  }
}

async function recarregarMemorias() {
  const dados = await api('/api/memorias');
  estado.memorias = dados.memorias || [];
  estado.memoriaQuantidade = estado.memorias.length;
  el.badgeMemoria.textContent = String(estado.memoriaQuantidade);
  renderMemorias();
}

function renderMemorias() {
  const cont = el.listaMemorias;
  cont.replaceChildren();
  el.badgeMemoria.textContent = String(estado.memoriaQuantidade ?? estado.memorias.length);
  if (!estado.memorias.length) {
    const vazio = criar('div', 'memoria-vazia');
    vazio.appendChild(criar('strong', '', 'Nada memorizado ainda.'));
    vazio.appendChild(
      document.createTextNode(
        'Conte fatos, preferências e decisões no chat, ou adicione uma memória no campo acima. O DF Agent usa essas informações nas próximas conversas.',
      ),
    );
    cont.appendChild(vazio);
    return;
  }
  for (const tipo of ['fato', 'preferencia', 'decisao', 'resumo']) {
    const itens = estado.memorias.filter((m) => m.tipo === tipo);
    if (!itens.length) continue;
    const grupo = criar('section', 'grupo-memoria');
    const cabecalho = criar('div', 'grupo-cabecalho');
    cabecalho.appendChild(criar('h3', '', ROTULOS_MEMORIA[tipo]));
    cabecalho.appendChild(criar('span', 'grupo-contagem', String(itens.length)));
    grupo.appendChild(cabecalho);
    for (const memoria of itens) {
      const card = criar('article', 'card-memoria');
      const corpo = criar('div', 'card-corpo');
      corpo.appendChild(criar('p', 'card-conteudo', memoria.conteudo));
      const origem = tipo === 'resumo' ? (memoria.origemConversaId ? 'Resumo de conversa' : 'Resumo manual') : 'Memória';
      corpo.appendChild(criar('div', 'card-meta', `${origem} · Atualizado em ${formatarData(memoria.atualizadaEm)}`));
      card.appendChild(corpo);
      const apagar = criar('button', 'btn-apagar-memoria');
      apagar.type = 'button';
      apagar.dataset.apagarMemoria = memoria.id;
      apagar.setAttribute('aria-label', 'Apagar esta memória');
      apagar.innerHTML = ICONE_LIXEIRA;
      apagar.appendChild(criar('span', '', 'Apagar'));
      card.appendChild(apagar);
      grupo.appendChild(card);
    }
    cont.appendChild(grupo);
  }
}

async function adicionarMemoria(evento) {
  evento.preventDefault();
  const tipo = el.memoriaTipo.value;
  const conteudo = el.memoriaConteudo.value.trim();
  if (!conteudo) {
    el.memoriaConteudo.focus();
    return;
  }
  el.btnAddMemoria.disabled = true;
  try {
    await api('/api/memorias', { metodo: 'POST', corpo: { tipo, conteudo } });
    el.memoriaConteudo.value = '';
    await recarregarMemorias();
    toast('Memória adicionada.', 'ok');
  } catch (erro) {
    if (estado.autenticado) toast(erro.message, 'erro');
  } finally {
    el.btnAddMemoria.disabled = false;
    el.memoriaConteudo.focus();
  }
}

async function apagarMemoria(id, botao) {
  const confirmar = await confirmarAcao({
    titulo: 'Apagar memória?',
    texto: 'O DF Agent não vai mais lembrar disso. Essa ação não pode ser desfeita.',
    rotulo: 'Apagar memória',
  });
  if (!confirmar) return;
  if (botao) botao.disabled = true;
  try {
    await api(`/api/memorias/${encodeURIComponent(id)}`, { metodo: 'DELETE' });
    await recarregarMemorias();
    toast('Memória apagada.', 'ok');
  } catch (erro) {
    if (estado.autenticado) {
      toast(erro.message, 'erro');
      if (botao) botao.disabled = false;
    }
  }
}

// ------------------------------------------------------------- eventos
el.formLogin.addEventListener('submit', tratarLogin);

el.formMensagem.addEventListener('submit', (evento) => {
  evento.preventDefault();
  if (estado.enviando) return;
  enviarMensagem(el.entrada.value);
});

el.btnAnexar?.addEventListener('click', () => {
  if (estado.enviando || estado.anexando || !podeConversar()) return;
  el.entradaArquivo?.click();
});

el.entradaArquivo?.addEventListener('change', () => {
  const arquivos = el.entradaArquivo.files ? [...el.entradaArquivo.files] : [];
  el.entradaArquivo.value = '';
  anexarArquivos(arquivos);
});

el.anexosPendentes?.addEventListener('click', (evento) => {
  const alvo = evento.target instanceof Element ? evento.target.closest('[data-remover-anexo]') : null;
  if (!alvo) return;
  const id = alvo.dataset.removerAnexo;
  estado.anexosPendentes = estado.anexosPendentes.filter((a) => a.id !== id);
  renderAnexosPendentes();
  atualizarComposer();
});

el.entrada.addEventListener('input', ajustarAlturaEntrada);
el.entrada.addEventListener('keydown', (evento) => {
  if (evento.key === 'Enter' && !evento.shiftKey && !evento.isComposing) {
    evento.preventDefault();
    if (!estado.enviando && (el.entrada.value.trim() || estado.anexosPendentes.length)) enviarMensagem(el.entrada.value);
  }
});

el.mensagensConteudo.addEventListener('click', (evento) => {
  const alvo = evento.target;
  if (!(alvo instanceof Element)) return;
  const confirmar = alvo.closest('[data-confirmar]');
  if (confirmar) {
    decidirAcao(confirmar.dataset.confirmar, true);
    return;
  }
  const recusar = alvo.closest('[data-recusar]');
  if (recusar) decidirAcao(recusar.dataset.recusar, false);
});

el.listaMemorias.addEventListener('click', (evento) => {
  const alvo = evento.target;
  if (!(alvo instanceof Element)) return;
  const botao = alvo.closest('[data-apagar-memoria]');
  if (botao) apagarMemoria(botao.dataset.apagarMemoria, botao);
});

el.formMemoria.addEventListener('submit', adicionarMemoria);

el.pillModelo.addEventListener('click', (evento) => {
  evento.stopPropagation();
  alternarMenuModelos();
});
el.listaModelos.addEventListener('click', (evento) => {
  const alvo = evento.target instanceof Element ? evento.target.closest('[data-modelo-id]') : null;
  if (alvo) escolherModelo(alvo.dataset.modeloId);
});
document.addEventListener('click', (evento) => {
  if (el.menuModelos.hidden) return;
  if (!(evento.target instanceof Node)) return;
  if (el.menuModelos.contains(evento.target) || el.pillModelo.contains(evento.target)) return;
  fecharMenuModelos();
});
el.btnBackupCodeberg?.addEventListener('click', async () => {
  if (!estado.autenticado || estado.backupEmAndamento) return;
  estado.backupEmAndamento = true;
  el.btnBackupCodeberg.disabled = true;
  toast('Enviando o backup do código para o Codeberg...');
  try {
    const dados = await api('/api/backup/codeberg', { metodo: 'POST', corpo: {} });
    if (estado.autenticado) toast(dados.mensagem || 'Backup no Codeberg atualizado.', 'ok');
  } catch (erro) {
    if (estado.autenticado) toast(erro.message || 'Não consegui fazer o backup no Codeberg agora.', 'erro');
  } finally {
    estado.backupEmAndamento = false;
    if (el.btnBackupCodeberg) el.btnBackupCodeberg.disabled = false;
  }
});
el.btnMemoria.addEventListener('click', () => abrirMemoria({ atualizarHash: true }));
el.btnVoltarChat.addEventListener('click', () => {
  if (estado.atual) {
    history.replaceState(null, '', `#/chat/${estado.atual.conversa.id}`);
  } else {
    history.replaceState(null, '', '#/chat');
    estado.atual = null;
  }
  estado.tela = 'chat';
  mostrarTelaChat();
  renderListaConversas();
  if (podeConversar()) el.entrada.focus();
});
el.btnCancelarComando?.addEventListener('click', async () => {
  el.btnCancelarComando.disabled = true;
  try {
    const dados = await api('/api/agente/cancelar', { metodo: 'POST', corpo: {} });
    toast(
      dados.cancelados
        ? 'Cancelamento pedido ao agente. O resultado aparece no chat em instantes.'
        : 'Nenhum comando em andamento para cancelar.',
    );
    await atualizarStatus();
  } catch (erro) {
    if (estado.autenticado) toast(erro.message, 'erro');
  } finally {
    el.btnCancelarComando.disabled = false;
  }
});

el.btnNova.addEventListener('click', novaConversa);
el.btnMenu.addEventListener('click', abrirSidebar);
el.btnFecharSidebar.addEventListener('click', fecharSidebar);
el.fundoSidebar.addEventListener('click', fecharSidebar);
document.addEventListener('keydown', (evento) => {
  if (evento.key === 'Escape') {
    fecharSidebar();
    fecharMenuModelos();
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && estado.autenticado) atualizarStatus();
});
window.addEventListener('hashchange', async () => {
  if (!estado.autenticado) return;
  if (location.hash === '#/memoria') {
    await abrirMemoria({ atualizarHash: false });
    return;
  }
  const m = location.hash.match(/^#\/chat\/([^/]+)$/);
  if (m) {
    let id = '';
    try {
      id = decodeURIComponent(m[1]);
    } catch {
      id = '';
    }
    if (id) {
      await selecionarConversa(id, { atualizarHash: false });
      return;
    }
  }
  if (estado.tela !== 'chat' || estado.atual) mostrarTelaChatVazia();
});

el.btnSair.addEventListener('click', async () => {
  pararPolling();
  try {
    await api('/api/logout', { metodo: 'POST', corpo: {} });
  } catch {
    /* sai localmente mesmo se o servidor falhar */
  }
  history.replaceState(null, '', location.pathname);
  mostrarLogin();
});

async function iniciar() {
  try {
    const sessao = await api('/api/sessao');
    if (sessao?.autenticado) {
      await iniciarApp(sessao);
    } else {
      mostrarLogin();
    }
  } catch (erro) {
    mostrarLogin(erro?.message || 'Não consegui falar com o servidor. Tente novamente em instantes.');
  }
}

iniciar();
