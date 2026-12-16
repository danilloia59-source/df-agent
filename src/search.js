const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 DFAgent/1.0';

const ENTIDADES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodificarHtml(texto = '') {
  return String(texto)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const n = parseInt(dec, 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&([a-z]+);/gi, (m, nome) => (nome.toLowerCase() in ENTIDADES ? ENTIDADES[nome.toLowerCase()] : m));
}

function limparTexto(texto = '') {
  return decodificarHtml(String(texto).replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function formatarResultados(consulta, resultados) {
  const linhas = [`Resultados da web para "${consulta}":`, ''];
  resultados.forEach((r, i) => {
    linhas.push(`${i + 1}. ${r.titulo}`);
    linhas.push(`   URL: ${r.url}`);
    if (r.resumo) linhas.push(`   Resumo: ${r.resumo}`);
    linhas.push('');
  });
  return linhas.join('\n').trim().slice(0, 7000);
}

async function buscarTavily(consulta, apiKey) {
  const resp = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query: consulta, max_results: 5, search_depth: 'basic' }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) throw new Error(`Tavily HTTP ${resp.status}`);
  const dados = await resp.json();
  return (dados.results || [])
    .slice(0, 5)
    .map((r) => ({
      titulo: limparTexto(r.title || r.url),
      url: String(r.url || ''),
      resumo: limparTexto(r.content || '').slice(0, 450),
    }))
    .filter((r) => /^https?:\/\//i.test(r.url));
}

async function buscarBingRss(consulta) {
  const url = `https://www.bing.com/search?format=rss&count=6&setlang=pt-BR&q=${encodeURIComponent(consulta)}`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
      'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.6',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) throw new Error(`Bing HTTP ${resp.status}`);
  const xml = await resp.text();
  const itens = [];
  const blocos = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
  for (const bloco of blocos) {
    const titulo = limparTexto((bloco.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const link = decodificarHtml((bloco.match(/<link>([\s\S]*?)<\/link>/i) || [])[1] || '').trim();
    const resumo = limparTexto((bloco.match(/<description>([\s\S]*?)<\/description>/i) || [])[1] || '').slice(0, 450);
    if (titulo && /^https?:\/\//i.test(link)) itens.push({ titulo, url: link, resumo });
    if (itens.length >= 6) break;
  }
  return itens;
}

async function buscarDuckDuckGo(consulta) {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(consulta)}&format=json&no_html=1&skip_disambig=1&kl=br-pt`;
  const resp = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15_000) });
  if (!resp.ok) throw new Error(`DuckDuckGo HTTP ${resp.status}`);
  const dados = await resp.json();
  const itens = [];
  if (dados.AbstractText && dados.AbstractURL) {
    itens.push({ titulo: dados.Heading || consulta, url: dados.AbstractURL, resumo: limparTexto(dados.AbstractText) });
  }
  const tópicos = [];
  for (const t of dados.RelatedTopics || []) {
    if (t.FirstURL && t.Text) tópicos.push(t);
    else if (Array.isArray(t.Topics)) {
      for (const sub of t.Topics) if (sub.FirstURL && sub.Text) tópicos.push(sub);
    }
  }
  for (const t of tópicos.slice(0, 5)) {
    itens.push({ titulo: limparTexto(t.Text).split(' - ')[0].slice(0, 120), url: t.FirstURL, resumo: limparTexto(t.Text).slice(0, 450) });
  }
  return itens;
}

export async function pesquisarWeb(consultaBruta, { tavilyApiKey = '' } = {}) {
  const consulta = String(consultaBruta || '').trim().slice(0, 300);
  if (!consulta) throw new Error('Informe o que pesquisar.');

  let ultimoErro = '';
  if (tavilyApiKey) {
    try {
      const itens = await buscarTavily(consulta, tavilyApiKey);
      if (itens.length) return formatarResultados(consulta, itens);
    } catch (erro) {
      ultimoErro = erro?.message || 'falha no Tavily';
    }
  }

  try {
    const itens = await buscarBingRss(consulta);
    if (itens.length) return formatarResultados(consulta, itens);
  } catch (erro) {
    ultimoErro = erro?.message || 'falha no Bing';
  }

  try {
    const itens = await buscarDuckDuckGo(consulta);
    if (itens.length) return formatarResultados(consulta, itens);
  } catch (erro) {
    ultimoErro = erro?.message || 'falha no DuckDuckGo';
  }

  throw new Error(
    `A busca na web não retornou resultados agora.${ultimoErro ? ` Detalhe técnico: ${ultimoErro}.` : ''} Tente de novo em instantes ou reformule a consulta.`,
  );
}
