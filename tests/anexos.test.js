import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SENHA_TESTE,
  TOKEN_AGENTE_TESTE,
  agenteOnline,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  esperar,
  iniciarAgenteSimulado,
  texto,
} from './helpers.js';
import { classificarAnexo, extrairTextoPdf, nomeParaPc } from '../src/anexos.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

// Gera um PDF 1.4 minúsculo e válido. Sem texto, gera uma página vazia
// (serve para simular PDF escaneado, sem texto extraível).
function criarPdf(texto = '') {
  const stream = texto ? `BT /F1 18 Tf 72 700 Td (${texto}) Tj ET` : '';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => {
    offs.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offs) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function upload(base, cliente, nome, bytes, tipo = 'application/octet-stream') {
  const resp = await fetch(`${base}/api/anexos?nome=${encodeURIComponent(nome)}`, {
    method: 'POST',
    headers: { 'Content-Type': tipo, ...(cliente.cookie ? { Cookie: cliente.cookie } : {}) },
    body: bytes,
  });
  const dados = await resp.json().catch(() => null);
  return { status: resp.status, dados };
}

async function baixar(base, cliente, url) {
  return fetch(`${base}${url}`, { headers: cliente.cookie ? { Cookie: cliente.cookie } : {} });
}

async function preparar(ambiente) {
  const cliente = criarCliente(ambiente.base);
  const r = await cliente.post('/api/login', { senha: SENHA_TESTE });
  assert.equal(r.status, 200);
  assert.ok(r.dados.anexos?.maxArquivoMb > 0, 'a sessão deve informar os limites de anexo');
  const c = await cliente.post('/api/conversas', {});
  return { cliente, conv: c.dados.conversa.id };
}

test('classificação e nome de anexo: aceita PDF, imagem, vídeo e texto; recusa o resto', () => {
  assert.equal(classificarAnexo('relatorio.pdf', 'application/pdf'), 'pdf');
  assert.equal(classificarAnexo('foto.png', 'image/png'), 'imagem');
  assert.equal(classificarAnexo('clip.mp4', 'video/mp4'), 'video');
  assert.equal(classificarAnexo('notas.md', 'text/markdown'), 'texto');
  assert.equal(classificarAnexo('dados.csv', 'application/octet-stream'), 'texto');
  assert.equal(classificarAnexo('config.json', ''), 'texto');
  assert.equal(classificarAnexo('programa.exe', 'application/x-msdownload'), null);
  assert.equal(classificarAnexo('backup.zip', 'application/zip'), null);
  assert.equal(classificarAnexo('../../fora.txt', 'text/plain'), 'texto');
  assert.match(nomeParaPc('12345678-abcd', 'Relatório Final (2).pdf'), /^12345678-Relatorio_Final_2\.pdf$/);
  assert.ok(!nomeParaPc('12345678', '../../etc/passwd').includes('..'));
});

test('extração de texto de PDF funciona e PDF sem texto devolve vazio', async () => {
  const comTexto = await extrairTextoPdf(criarPdf('Ola PDF de teste do DF Agent'));
  assert.match(comTexto.texto, /Ola PDF de teste do DF Agent/);
  const semTexto = await extrairTextoPdf(criarPdf(''));
  assert.equal(semTexto.texto, '');
  assert.ok(!semTexto.erro);
});

test('anexo de texto sobe pelo servidor, entra no contexto do modelo, aparece na conversa e pode ser baixado', async () => {
  const amb = await criarAmbiente({ handler: () => texto('Recebi o anexo.'), env: { SUMMARY_EVERY: '1000' } });
  try {
    const { cliente, conv } = await preparar(amb);
    const conteudo = 'Arquivo de anotacoes\nLembrete: revisar o backup na sexta-feira.';
    const up = await upload(amb.base, cliente, 'notas.md', Buffer.from(conteudo), 'text/markdown');
    assert.equal(up.status, 201);
    const anexo = up.dados.anexo;
    assert.equal(anexo.nome, 'notas.md');
    assert.equal(anexo.categoria, 'texto');
    assert.equal(anexo.tamanho, Buffer.byteLength(conteudo));
    assert.match(anexo.pcErro, /offline/, 'sem agente, avisa que não salvou no PC');

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
      conteudo: 'Resuma o anexo',
      anexos: [anexo.id],
    });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Recebi o anexo.');
    const userMsg = r.dados.mensagens.find((m) => m.papel === 'user');
    assert.equal(userMsg.anexos.length, 1);
    assert.equal(userMsg.anexos[0].nome, 'notas.md');
    assert.equal(userMsg.anexos[0].url, `/api/anexos/${anexo.id}`);
    assert.ok(!JSON.stringify(r.dados).includes('revisar o backup'), 'o texto extraído não vaza na resposta da API');

    const paraModelo = amb.fake.chamadas[0].body.messages.at(-1).content;
    assert.match(paraModelo, /Resuma o anexo/);
    assert.match(paraModelo, /Anexo "notas\.md" \(texto/);
    assert.match(paraModelo, /revisar o backup na sexta-feira/);

    const resp = await baixar(amb.base, cliente, userMsg.anexos[0].url);
    assert.equal(resp.status, 200);
    assert.match(resp.headers.get('content-type'), /text\/plain/);
    assert.equal(await resp.text(), conteudo);

    // Reutilizar o mesmo anexo em outra mensagem é recusado.
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'De novo', anexos: [anexo.id] });
    assert.equal(r.status, 400);
    assert.match(r.dados.erro, /Anexo inválido ou já enviado/);
  } finally {
    await amb.fechar();
  }
});

test('PDF com texto entrega o texto ao modelo; PDF escaneado avisa que não deu para ler', async () => {
  const amb = await criarAmbiente({ handler: () => texto('Ok.'), env: { SUMMARY_EVERY: '1000' } });
  try {
    const { cliente, conv } = await preparar(amb);

    const pdf = criarPdf('Conteudo do relatorio anual: metas atingidas');
    let up = await upload(amb.base, cliente, 'relatorio.pdf', pdf, 'application/pdf');
    assert.equal(up.status, 201);
    assert.equal(up.dados.anexo.categoria, 'pdf');
    const resp = await baixar(amb.base, cliente, `/api/anexos/${up.dados.anexo.id}`);
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get('content-type'), 'application/pdf');
    assert.deepEqual(Buffer.from(await resp.arrayBuffer()), pdf);

    const escaneado = await upload(amb.base, cliente, 'digitalizado.pdf', criarPdf(''), 'application/pdf');
    assert.equal(escaneado.status, 201);
    assert.match(escaneado.dados.anexo.aviso, /não tem texto extraível|escaneado/i);

    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
      conteudo: 'Leia os PDFs',
      anexos: [up.dados.anexo.id, escaneado.dados.anexo.id],
    });
    assert.equal(r.status, 200);
    const msgModelo = amb.fake.chamadas[0].body.messages.at(-1).content;
    assert.match(msgModelo, /Conteudo do relatorio anual: metas atingidas/);
    assert.match(msgModelo, /Texto extraído do anexo/);
    assert.match(msgModelo, /digitalizado\.pdf/);
    assert.match(msgModelo, /não tem texto extraível/);
    assert.match(msgModelo, /Avise o Danilo/);
  } finally {
    await amb.fechar();
  }
});

test('imagem e vídeo são aceitos e guardados; o modelo é avisado que não vê nem analisa o conteúdo', async () => {
  const amb = await criarAmbiente({ handler: () => texto('Ok.'), env: { SUMMARY_EVERY: '1000' } });
  try {
    const { cliente, conv } = await preparar(amb);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('imagem-falsa')]);
    const mp4 = Buffer.from('video-falso-mp4');
    const upImg = await upload(amb.base, cliente, 'foto.png', png, 'image/png');
    assert.equal(upImg.status, 201);
    assert.equal(upImg.dados.anexo.categoria, 'imagem');
    const upVid = await upload(amb.base, cliente, 'clip.mp4', mp4, 'video/mp4');
    assert.equal(upVid.status, 201);
    assert.equal(upVid.dados.anexo.categoria, 'video');

    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
      conteudo: 'Veja o que anexei',
      anexos: [upImg.dados.anexo.id, upVid.dados.anexo.id],
    });
    assert.equal(r.status, 200);
    const msgModelo = amb.fake.chamadas[0].body.messages.at(-1).content;
    assert.match(msgModelo, /foto\.png/);
    assert.match(msgModelo, /não consegue ver imagens/);
    assert.match(msgModelo, /Não invente o que aparece na imagem/);
    assert.match(msgModelo, /clip\.mp4/);
    assert.match(msgModelo, /Vídeos não são analisados/);

    const respImg = await baixar(amb.base, cliente, `/api/anexos/${upImg.dados.anexo.id}`);
    assert.equal(respImg.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await respImg.arrayBuffer()), png);
    const respVid = await baixar(amb.base, cliente, `/api/anexos/${upVid.dados.anexo.id}`);
    assert.equal(respVid.headers.get('content-type'), 'video/mp4');
    assert.deepEqual(Buffer.from(await respVid.arrayBuffer()), mp4);
  } finally {
    await amb.fechar();
  }
});

test('mensagem só com anexo é aceita; sem texto e sem anexo, ou com anexo inválido, é recusada', async () => {
  const amb = await criarAmbiente({ handler: () => texto('Ok.'), env: { SUMMARY_EVERY: '1000' } });
  try {
    const { cliente, conv } = await preparar(amb);
    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: '   ' });
    assert.equal(r.status, 400);
    assert.match(r.dados.erro, /anexe um arquivo/);
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi', anexos: ['nao-existe'] });
    assert.equal(r.status, 400);
    assert.match(r.dados.erro, /Anexo inválido/);

    const up = await upload(amb.base, cliente, 'solto.txt', Buffer.from('so anexo'), 'text/plain');
    assert.equal(up.status, 201);
    r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: '', anexos: [up.dados.anexo.id] });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Ok.');
    assert.equal(r.dados.conversa.titulo, 'Anexo: solto.txt');
  } finally {
    await amb.fechar();
  }
});

test('tipos não aceitos e limites de tamanho por arquivo e total dão mensagem clara', async () => {
  const amb = await criarAmbiente({
    handler: () => texto('Ok.'),
    env: { SUMMARY_EVERY: '1000', ATTACH_MAX_FILE_MB: '1', ATTACH_MAX_TOTAL_MB: '1' },
  });
  try {
    const { cliente } = await preparar(amb);
    let up = await upload(amb.base, cliente, 'programa.exe', Buffer.from('MZ'), 'application/x-msdownload');
    assert.equal(up.status, 400);
    assert.match(up.dados.erro, /Tipo de arquivo não aceito/);
    assert.match(up.dados.erro, /PDF, imagem/);

    up = await upload(amb.base, cliente, 'grande.txt', Buffer.alloc(1024 * 1024 + 10, 65), 'text/plain');
    assert.equal(up.status, 413);
    assert.match(up.dados.erro, /limite por arquivo é 1 MB/);

    const meioMb = Buffer.alloc(600 * 1024, 66);
    up = await upload(amb.base, cliente, 'a.txt', meioMb, 'text/plain');
    assert.equal(up.status, 201);
    up = await upload(amb.base, cliente, 'b.txt', meioMb, 'text/plain');
    assert.equal(up.status, 413);
    assert.match(up.dados.erro, /limite total de 1 MB/);
  } finally {
    await amb.fechar();
  }
});

test('com agente online, o anexo é salvo no PC em anexos/ com o conteúdo intacto; ao excluir a conversa, some do servidor', async () => {
  const amb = await criarAmbiente({ handler: () => texto('Guardei.'), env: { SUMMARY_EVERY: '1000' } });
  let agente = null;
  try {
    const { cliente, conv } = await preparar(amb);
    const salvos = [];
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      hostname: 'PC-ANEXO',
      onCommand: async (cmd) => {
        if (cmd.ferramenta === 'salvar_anexo') {
          salvos.push(cmd.argumentos);
          const bytes = Buffer.from(cmd.argumentos.conteudoBase64, 'base64');
          return { ok: true, saida: `Anexo salvo no PC: anexos/${cmd.argumentos.nome} (${bytes.length} bytes).` };
        }
        return { ok: true, saida: 'ok' };
      },
    });
    await esperar(() => agenteOnline(cliente));

    const pdf = criarPdf('Anexo importante para o PC');
    const up = await upload(amb.base, cliente, 'Importante.pdf', pdf, 'application/pdf');
    assert.equal(up.status, 201);
    assert.match(up.dados.anexo.pcCaminho, /^anexos\/[0-9a-f]{8}-Importante\.pdf$/);
    assert.equal(up.dados.anexo.pcErro, '');
    assert.equal(salvos.length, 1);
    assert.equal(salvos[0].nome, up.dados.anexo.pcCaminho.replace(/^anexos\//, ''));
    assert.deepEqual(Buffer.from(salvos[0].conteudoBase64, 'base64'), pdf);

    let r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Leia', anexos: [up.dados.anexo.id] });
    assert.equal(r.status, 200);
    const msgModelo = amb.fake.chamadas[0].body.messages.at(-1).content;
    assert.match(msgModelo, /Salvo no PC em: anexos\//);
    assert.match(msgModelo, /Anexo importante para o PC/);
    // Arquivo existe mesmo na pasta de anexos do servidor.
    await access(join(amb.dir, 'anexos'));

    // O arquivo servido é o mesmo que foi enviado.
    const resp = await baixar(amb.base, cliente, `/api/anexos/${up.dados.anexo.id}`);
    assert.deepEqual(Buffer.from(await resp.arrayBuffer()), pdf);

    // Excluir a conversa remove o anexo do servidor.
    r = await cliente.del(`/api/conversas/${conv}`);
    assert.equal(r.status, 200);
    const depois = await baixar(amb.base, cliente, `/api/anexos/${up.dados.anexo.id}`);
    assert.equal(depois.status, 404);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});
