import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { carregarConfig, opcoesRuntimeLLM } from '../src/config.js';
import { montarPromptSistema } from '../src/prompts.js';
import {
  SENHA_TESTE,
  TOKEN_AGENTE_TESTE,
  agenteOnline,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  esperar,
  ferramenta,
  iniciarAgenteSimulado,
  iniciarFakeLLM,
  texto,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

const MODELO_QWEN4 = 'qwen/qwen4-35b-a3b-uncensored';
const CHAVE_INFERWAY = 'chave-inferway-m12';
const CHAVE_INFERWAY2 = 'chave-inferway2-m12';

function envBase(extra = {}) {
  return {
    SUMMARY_EVERY: '1000',
    LLM_PROVIDER: 'custom',
    LLM_MODEL: MODELO_QWEN4,
    LLM_API_KEY: CHAVE_INFERWAY,
    ...extra,
  };
}

test('missão 12: prompt e config usam a pasta real C:\\empre\\DFAgentWorkspace e mandam conferir o resultado antes de declarar sucesso', () => {
  const prompt = montarPromptSistema({ memorias: [], modelo: 'modelo-teste' });
  assert.match(prompt, /C:\\empre\\DFAgentWorkspace/);
  assert.match(prompt, /cada comando novo roda a partir dela/);
  assert.match(prompt, /código de saída do comando/);
  assert.match(prompt, /arquivo ou pasta existindo no lugar certo/);
  assert.match(prompt, /servidor respondendo/);
  assert.match(prompt, /separe com clareza o que foi feito e confirmado do que não foi confirmado ou falhou/);
  // A config da cadeia continua sem Groq/OpenRouter.
  const cfg = carregarConfig({
    APP_PASSWORD: 'senha-boa-123',
    AGENT_TOKEN: 'token-bom-com-20-caracteres',
    ...envBase({ LLM_BASE_URL: 'https://api.inferway.ai/v1' }),
  });
  const ids = opcoesRuntimeLLM(cfg, '').opcoes.map((o) => o.id);
  assert.deepEqual(ids, ['qwen-3.8-27b-uncensored', 'inferway-qwen3.8-27b-uncensored']);
});

test('missão 12: comando com código de saída diferente de zero é falha real, nunca sucesso', async () => {
  const handler = (body) => {
    if (body.messages.at(-1).role === 'user') {
      return ferramenta('executar_comando', { comando: 'node server.js' }, { id: 'c1' });
    }
    return texto('Dependências instaladas e servidor rodando na porta 3000.');
  };
  const amb = await criarAmbiente({ handler, env: envBase() });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      onCommand: async () => ({
        ok: true,
        saida: 'npm ERR! code ENOENT\n[comando terminou com código de saída 1]',
      }),
    });
    await esperar(() => agenteOnline(cliente));
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
      conteudo: 'Instale as dependências e suba o servidor.',
    });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    // Mesmo o agente antigo respondendo ok=true, a saída com código 1 vira falha.
    assert.match(final.conteudo, /^Não executei tudo o que foi pedido\./);
    assert.match(final.conteudo, /código de saída 1/);
    assert.match(final.resumo, /Falhou, foi recusado ou ficou pendente:/);
    assert.match(final.resumo, /Executar no PC: node server\.js/);
    assert.doesNotMatch(final.resumo, /Criado ou alterado/);
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('missão 12: arquivo só conta como criado depois de ler de volta no PC; se a leitura falhar, vira falha', async () => {
  const handler = (body) => {
    if (body.messages.at(-1).role === 'user') {
      return ferramenta('escrever_arquivo', { caminho: 'projeto/server.js', conteudo: 'x' }, { id: 'c1' });
    }
    return texto('Arquivo criado e pronto.');
  };
  const amb = await criarAmbiente({ handler, env: envBase() });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE, {
      onCommand: async (cmd) => {
        if (cmd.ferramenta === 'escrever_arquivo') return { ok: true, saida: 'Arquivo salvo' };
        if (cmd.ferramenta === 'ler_arquivo') {
          return { ok: false, erro: 'o arquivo não existe na pasta de trabalho' };
        }
        return { ok: true, saida: 'ok' };
      },
    });
    await esperar(() => agenteOnline(cliente));
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
      conteudo: 'Crie projeto/server.js.',
    });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /^Não executei tudo o que foi pedido\./);
    assert.match(final.conteudo, /não foi confirmado no PC depois de salvar/);
    assert.match(final.resumo, /Falhou, foi recusado ou ficou pendente:/);
    assert.doesNotMatch(final.resumo, /Feito:/);
    assert.ok(
      agente.comandos.some((c) => c.ferramenta === 'ler_arquivo'),
      'depois de escrever, o agente confere lendo de volta',
    );
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('missão 12: caminho com pasta repetida é recusado antes de executar (evita duplicar a pasta)', async () => {
  const handler = (body) => {
    if (body.messages.at(-1).role === 'user') {
      return ferramenta(
        'escrever_arquivo',
        { caminho: 'deepundress-clone/deepundress-clone/server.js', conteudo: 'x' },
        { id: 'c1' },
      );
    }
    return texto('Arquivo criado.');
  };
  const amb = await criarAmbiente({ handler, env: envBase() });
  let agente = null;
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    agente = iniciarAgenteSimulado(amb.base, TOKEN_AGENTE_TESTE);
    await esperar(() => agenteOnline(cliente));
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Crie o arquivo.' });
    assert.equal(r.status, 200);
    const final = r.dados.mensagens.at(-1);
    assert.match(final.conteudo, /^Não executei tudo o que foi pedido\./);
    assert.match(final.conteudo, /Caminho com pasta repetida/);
    assert.equal(agente.comandos.length, 0, 'nada é enviado ao PC com caminho duplicado');
  } finally {
    if (agente) await agente.parar();
    await amb.fechar();
  }
});

test('missão 12: promessa sem confirmação (servidor, navegador, instalação) é separada no texto final', async () => {
  const amb = await criarAmbiente({
    handler: () =>
      texto(
        'Instalei as dependências, subi o servidor Node na porta 3000 e abri o navegador em http://localhost:3000. O site está de pé.',
      ),
    env: envBase(),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, {
      conteudo: 'Crie o clone e abra no navegador.',
    });
    assert.equal(r.status, 200);
    const textoFinal = r.dados.mensagens.at(-1).conteudo;
    assert.match(textoFinal, /^Não confirmei com resultado real do agente: /);
    assert.match(textoFinal, /instalação de dependências/);
    assert.match(textoFinal, /servidor rodando/);
    assert.match(textoFinal, /abertura do navegador/);
    assert.match(textoFinal, /\*\*Feito e confirmado:\*\* nada/);
    assert.match(textoFinal, /\*\*Não confirmado ou falhou:\*\*/);
  } finally {
    await amb.fechar();
  }
});

test('missão 12: LLM_API_KEY_2 com chave errada avisa para conferir se é chave da Inferway, sem vazar a chave', async () => {
  const fakeMalibu = await iniciarFakeLLM(() => ({
    __status: 401,
    __erro: `invalid api key ${CHAVE_INFERWAY2}`,
  }));
  const amb = await criarAmbiente({
    handler: (body) => {
      if (body.model === 'modelo-conta2') {
        return { __status: 401, __erro: `invalid api key ${CHAVE_INFERWAY2}` };
      }
      return { __status: 429, __erro: 'quota exceeded' };
    },
    env: envBase({
      LLM_API_KEY_2: CHAVE_INFERWAY2,
      LLM_MODEL_2: 'modelo-conta2',
      MALIBU_API_KEY: 'chave-malibu-m12',
      MALIBU_BASE_URL: fakeMalibu.url,
    }),
  });
  try {
    const cliente = criarCliente(amb.base);
    await cliente.post('/api/login', { senha: SENHA_TESTE });
    const conv = (await cliente.post('/api/conversas', {})).dados.conversa.id;
    const r = await cliente.post(`/api/conversas/${conv}/mensagens`, { conteudo: 'Oi.' });
    assert.equal(r.status, 502);
    assert.match(
      r.dados.erro,
      /Confira se LLM_API_KEY_2 é a chave da Inferway \(não a chave antiga do OpenRouter\)/,
    );
    assert.ok(!r.dados.erro.includes(CHAVE_INFERWAY2), 'a chave nunca pode vazar');
    const diag = await cliente.get('/api/diagnostico');
    const conta2 = diag.dados.provedores.find((p) => p.id === 'inferway-conta2');
    assert.equal(conta2.estado, 'falhou');
    assert.equal(conta2.motivo, 'chave recusada');
    assert.ok(!JSON.stringify(diag.dados).includes(CHAVE_INFERWAY2));
  } finally {
    await amb.fechar();
    await fakeMalibu.fechar();
  }
});
