import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  MOTIVO_MODELO_INDISPONIVEL,
  PRESETS_MODELO,
  PRESET_QWEN,
  carregarConfig,
  infoPublicaLLM,
} from '../src/config.js';
import {
  SENHA_TESTE,
  ambientesParaFechar,
  criarAmbiente,
  criarCliente,
  texto,
} from './helpers.js';

after(async () => {
  for (const amb of [...ambientesParaFechar]) {
    await amb.fechar().catch(() => {});
  }
});

const base = { APP_PASSWORD: 'senha-boa-123', AGENT_TOKEN: 'token-bom-com-20-caracteres' };

test('catálogo traz o preset Qwen 3.8 27B Uncensored como API compatível com OpenAI, sem provedor fixo', () => {
  const qwen = PRESETS_MODELO.find((p) => p.id === PRESET_QWEN);
  assert.ok(qwen, 'preset do Qwen deveria existir');
  assert.equal(qwen.nome, 'Qwen 3.8 27B Uncensored');
  assert.equal(qwen.provedor, null, 'o preset não pode fixar um provedor');
  assert.equal(qwen.api.formato, 'openai-compativel');
  assert.equal(qwen.api.baseUrl, '');
  assert.equal(qwen.api.modelo, '');
  assert.deepEqual(qwen.api.env, {
    baseUrl: 'LLM_BASE_URL',
    modelo: 'LLM_MODEL',
    chave: 'LLM_API_KEY',
  });
  assert.ok(qwen.requisitos.includes('LLM_BASE_URL'));
  assert.ok(qwen.requisitos.includes('LLM_MODEL'));
  assert.ok(qwen.requisitos.includes('LLM_API_KEY'));
  assert.match(qwen.descricao, /abliterated/i);
  assert.match(qwen.descricao, /recusas são reduzidas, não eliminadas/i);

  assert.ok(PRESETS_MODELO.some((p) => p.id === 'gemini-3.8-flash'), 'preset gemini deveria existir');
  assert.ok(!PRESETS_MODELO.some((p) => /openrouter|groq/i.test(p.id)), 'Groq e OpenRouter saíram do catálogo');
});

test('Qwen fica indisponível em Gemini e disponível em API compatível configurada', () => {
  for (const provedor of ['openrouter', 'gemini']) {
    const cfg = carregarConfig({ ...base, LLM_PROVIDER: provedor, LLM_API_KEY: 'x' });
    const info = infoPublicaLLM(cfg);
    const qwen = info.presets.find((p) => p.id === PRESET_QWEN);
    assert.equal(qwen.disponivel, false, `${provedor} não oferece o preset`);
    assert.equal(qwen.motivo, MOTIVO_MODELO_INDISPONIVEL);
    assert.equal(qwen.ativo, false);
    assert.equal(MOTIVO_MODELO_INDISPONIVEL, 'modelo não disponível no provedor configurado');
  }

  // Preset explícito com provedor gratuito: aviso continua, mesmo com chave.
  const conflito = carregarConfig({ ...base, LLM_PROVIDER: 'openrouter', LLM_PRESET: PRESET_QWEN, LLM_API_KEY: 'x' });
  const qwenConflito = infoPublicaLLM(conflito).presets.find((p) => p.id === PRESET_QWEN);
  assert.equal(qwenConflito.disponivel, false);
  assert.equal(qwenConflito.motivo, MOTIVO_MODELO_INDISPONIVEL);

  // Qwen por API compatível com OpenAI: base URL + modelo + chave.
  const qwenCfg = carregarConfig({
    ...base,
    LLM_PRESET: PRESET_QWEN,
    LLM_BASE_URL: 'https://api.exemplo.com/v1',
    LLM_MODEL: 'qwen/qwen3.8-27b',
    LLM_API_KEY: 'chave-qwen-secreta',
  });
  assert.equal(qwenCfg.llm.provedor, 'custom');
  assert.equal(qwenCfg.llm.baseUrl, 'https://api.exemplo.com/v1');
  assert.equal(qwenCfg.llm.modelo, 'qwen/qwen3.8-27b');
  assert.equal(qwenCfg.llm.configurado, true);
  const info = infoPublicaLLM(qwenCfg);
  assert.equal(info.presetAtivo.id, PRESET_QWEN);
  const qwen = info.presets.find((p) => p.id === PRESET_QWEN);
  assert.equal(qwen.disponivel, true);
  assert.equal(qwen.ativo, true);
  assert.equal(qwen.motivo, '');
  assert.ok(!JSON.stringify(info).includes('chave-qwen-secreta'), 'a chave não pode aparecer na sessão');
  assert.ok(!JSON.stringify(info).includes('apiKey'), 'nenhum campo de chave deve ser público');

  // Sem chave o preset não é ativado e o modelo fica sem configuração completa.
  const semChave = carregarConfig({
    ...base,
    LLM_PRESET: PRESET_QWEN,
    LLM_BASE_URL: 'https://api.exemplo.com/v1',
    LLM_MODEL: 'qwen/qwen3.8-27b',
  });
  assert.equal(semChave.llm.configurado, false);
  const qwenSemChave = infoPublicaLLM(semChave).presets.find((p) => p.id === PRESET_QWEN);
  assert.equal(qwenSemChave.disponivel, false);
  assert.match(qwenSemChave.motivo, /LLM_API_KEY/);

  assert.throws(() => carregarConfig({ ...base, LLM_PRESET: PRESET_QWEN }), /LLM_BASE_URL/);
  assert.throws(() => carregarConfig({ ...base, LLM_PRESET: 'nao-existe' }), /LLM_PRESET/);

  // Presets embutidos definem provedor e modelo quando LLM_PROVIDER não é informado.
  const gemini = carregarConfig({ ...base, LLM_PRESET: 'gemini-3.8-flash', LLM_API_KEY: 'x' });
  assert.equal(gemini.llm.provedor, 'gemini');
  assert.equal(gemini.llm.modelo, 'gemini-3.8-flash');
  assert.equal(infoPublicaLLM(gemini).presetAtivo.id, 'gemini-3.8-flash');
});

test('Qwen configurado por API compatível conversa pelo servidor e aparece na sessão', async () => {
  const amb = await criarAmbiente({
    env: {
      LLM_PROVIDER: 'custom',
      LLM_PRESET: PRESET_QWEN,
      LLM_MODEL: 'qwen/qwen3.8-27b',
      LLM_API_KEY: 'chave-qwen-teste',
    },
    handler: () => texto('Resposta do Qwen de teste.'),
  });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    const qwen = r.dados.llm.presets.find((p) => p.id === PRESET_QWEN);
    assert.equal(r.dados.llm.presetAtivo.id, PRESET_QWEN);
    assert.equal(qwen.disponivel, true);
    assert.equal(qwen.motivo, '');
    assert.ok(!JSON.stringify(r.dados).includes('chave-qwen-teste'));

    r = await cliente.post('/api/conversas', {});
    assert.equal(r.status, 201);
    const id = r.dados.conversa.id;
    r = await cliente.post(`/api/conversas/${id}/mensagens`, { conteudo: 'Olá, Qwen.' });
    assert.equal(r.status, 200);
    assert.equal(r.dados.mensagens.at(-1).conteudo, 'Resposta do Qwen de teste.');
    assert.equal(amb.fake.chamadas[0].body.model, 'qwen/qwen3.8-27b');
    assert.equal(amb.fake.chamadas[0].headers.authorization, 'Bearer chave-qwen-teste');
  } finally {
    await amb.fechar();
  }
});

test('sessão de provedor gratuito informa no seletor que o Qwen não está disponível', async () => {
  const amb = await criarAmbiente({ env: { LLM_PROVIDER: 'openrouter', LLM_MODEL: 'openrouter/free' } });
  try {
    const cliente = criarCliente(amb.base);
    let r = await cliente.post('/api/login', { senha: SENHA_TESTE });
    assert.equal(r.status, 200);
    const qwen = r.dados.llm.presets.find((p) => p.id === PRESET_QWEN);
    assert.equal(qwen.disponivel, false);
    assert.equal(qwen.motivo, 'modelo não disponível no provedor configurado');
    assert.equal(qwen.ativo, false);
    assert.equal(r.dados.llm.presetAtivo.id, 'personalizado');

    r = await cliente.get('/api/estado');
    assert.equal(r.status, 200);
    const qwenEstado = r.dados.llm.presets.find((p) => p.id === PRESET_QWEN);
    assert.equal(qwenEstado.motivo, 'modelo não disponível no provedor configurado');
  } finally {
    await amb.fechar();
  }
});
