// Renderizador de Markdown simples e seguro para o chat.
// Todo HTML vindo do texto é escapado antes de qualquer formatação.
// Não aceita HTML cru nem links que não sejam http(s).

function escaparHtml(texto) {
  return String(texto)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatarInline(linha) {
  const codigos = [];
  let t = escaparHtml(linha);
  t = t.replace(/`([^`\n]+)`/g, (_m, codigo) => {
    codigos.push(codigo);
    return `\uE000I${codigos.length - 1}\uE001`;
  });
  t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, rotulo, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${rotulo}</a>`;
  });
  t = t.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  t = t.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?:;])/g, '$1<em>$2</em>');
  t = t.replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?:;])/g, '$1<em>$2</em>');
  t = t.replace(/\uE000I(\d+)\uE001/g, (_m, i) => `<code>${codigos[Number(i)] ?? ''}</code>`);
  return t;
}

export function renderizarMarkdown(entrada) {
  const texto = String(entrada ?? '').replace(/\r\n?/g, '\n');
  const blocos = [];
  const comMarcadores = texto.replace(/```([A-Za-z0-9_+-]*)[ \t]*\n?([\s\S]*?)```/g, (_m, _lang, codigo) => {
    blocos.push(`<pre class="bloco-codigo"><code>${escaparHtml(codigo.replace(/\n$/, ''))}</code></pre>`);
    return `\n\uE000B${blocos.length - 1}\uE001\n`;
  });

  const linhas = comMarcadores.split('\n');
  let html = '';
  let lista = null;
  let paragrafo = [];

  const fecharLista = () => {
    if (lista) {
      html += `</${lista}>`;
      lista = null;
    }
  };
  const fecharParagrafo = () => {
    if (paragrafo.length) {
      html += `<p>${paragrafo.join('<br>')}</p>`;
      paragrafo = [];
    }
  };
  const fecharTudo = () => {
    fecharParagrafo();
    fecharLista();
  };

  for (const linha of linhas) {
    const bloco = linha.match(/^\s*\uE000B(\d+)\uE001\s*$/);
    if (bloco) {
      fecharTudo();
      html += blocos[Number(bloco[1])] || '';
      continue;
    }
    if (!linha.trim()) {
      fecharTudo();
      continue;
    }
    const titulo = linha.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (titulo) {
      fecharTudo();
      html += `<h4>${formatarInline(titulo[2].trim())}</h4>`;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(linha)) {
      fecharTudo();
      html += '<hr>';
      continue;
    }
    const itemUl = linha.match(/^\s*[-*+]\s+(.*)$/);
    if (itemUl) {
      fecharParagrafo();
      if (lista !== 'ul') {
        fecharLista();
        html += '<ul>';
        lista = 'ul';
      }
      html += `<li>${formatarInline(itemUl[1])}</li>`;
      continue;
    }
    const itemOl = linha.match(/^\s*\d+[.)]\s+(.*)$/);
    if (itemOl) {
      fecharParagrafo();
      if (lista !== 'ol') {
        fecharLista();
        html += '<ol>';
        lista = 'ol';
      }
      html += `<li>${formatarInline(itemOl[1])}</li>`;
      continue;
    }
    const citacao = linha.match(/^\s*&gt;\s?(.*)$/);
    if (citacao) {
      fecharTudo();
      html += `<blockquote>${formatarInline(citacao[1])}</blockquote>`;
      continue;
    }
    fecharLista();
    paragrafo.push(formatarInline(linha.trim()));
  }
  fecharTudo();

  html = html.replace(/\uE000B(\d+)\uE001/g, (_m, i) => blocos[Number(i)] || '');
  return html || '<p></p>';
}
