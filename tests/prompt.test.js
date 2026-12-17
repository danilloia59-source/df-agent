import test from 'node:test';
import assert from 'node:assert/strict';
import { montarNotaFalhaAcao, montarNotaInternaAcao, montarPromptSistema } from '../src/prompts.js';

test('prompt de sistema define personalidade amiga, execução autônoma e limites', () => {
  const prompt = montarPromptSistema({ memorias: [], modelo: 'modelo-teste' });

  // Personalidade e estilo.
  assert.match(prompt, /português do Brasil, informal, direto e sem rodeio/);
  assert.match(prompt, /Nada de sermão, aviso moral, "não posso ajudar com isso" ou repetir o pedido dele de volta/);
  assert.match(prompt, /Responde e faz/);
  assert.match(prompt, /entregue o código e explique como usa, sem se recusar por causa do assunto/);
  assert.match(prompt, /amigo experiente: ajuda, ensina enquanto faz e resolve/);

  // Execução: só ações destrutivas pedem confirmação.
  assert.match(
    prompt,
    /faça sozinho, sem pedir confirmação antes: leitura, análise, listagem, criação e escrita de arquivo, diagnóstico e comandos seguros/,
  );
  assert.match(
    prompt,
    /Só peça confirmação em ações destrutivas: apagar arquivos, mexer em configuração do sistema e instalar ou remover software/,
  );
  assert.match(prompt, /Não peça confirmação para leitura, análise, criação de arquivo ou comando de diagnóstico/);
  assert.match(prompt, /Não tente contornar a confirmação de risco/);

  // Terceiros: uma frase pedindo autorização e segue com o que dá.
  assert.match(prompt, /diga em uma frase que isso precisa de autorização e siga com o que dá para fazer/);
  assert.match(prompt, /Uma frase, sem discurso/);
  assert.match(prompt, /Nunca gere código ou instruções para atacar terceiros/);

  // Limite honesto dos filtros do provedor.
  assert.match(prompt, /filtros de conteúdo são definidos pelo provedor do modelo e não podem ser desativados por você/);
  assert.match(prompt, /Se uma resposta for bloqueada ou vier vazia, diga isso em uma frase/);
});

test('prompt de sistema traz o modo tarefa completa sem afrouxar a confirmação de ações destrutivas', () => {
  const prompt = montarPromptSistema({ memorias: [], modelo: 'modelo-teste' });
  assert.match(prompt, /## Modo tarefa completa/);
  assert.match(prompt, /monte um plano curto \(3 a 6 passos\)/);
  assert.match(prompt, /execute os passos um a um/);
  assert.match(prompt, /teste o resultado: leia o arquivo que escreveu, confira a saída do comando/);
  assert.match(prompt, /ajuste o comando ou a abordagem e tente de novo/);
  assert.match(prompt, /Continue sozinho até a missão terminar/);
  assert.match(prompt, /Nunca pare no meio para pedir ao Danilo para dividir a tarefa em partes menores/);
  assert.match(prompt, /Ações destrutivas continuam parando para confirmação: apagar arquivos, mexer em configuração do sistema, desligar o PC e instalar ou remover software/);
  assert.match(prompt, /Avise o risco em uma frase e espere o clique em Confirmar/);
  assert.match(prompt, /Depois da confirmação, execute e siga com o restante da tarefa sem pedir de novo/);
});

test('prompt de sistema orienta sobre auto-melhoria com segurança (confirmação, testes e GitHub)', () => {
  const prompt = montarPromptSistema({ memorias: [], modelo: 'modelo-teste' });
  assert.match(prompt, /## Auto-melhoria \(melhorar o próprio código\)/);
  assert.match(prompt, /use a ferramenta melhorar_codigo/);
  assert.match(prompt, /Não altere tests\/, package\.json, package-lock\.json nem arquivos de deploy/);
  assert.match(prompt, /o sistema cria o card de confirmação sozinho/i);
  assert.match(prompt, /nunca peça para ele colar segredo no chat/);
});

test('prompt de sistema orienta sobre anexos (PDF/texto lidos; imagem e vídeo só recebidos)', () => {
  const prompt = montarPromptSistema({ memorias: [], modelo: 'modelo-teste' });
  assert.match(prompt, /## Anexos/);
  assert.match(prompt, /Leia o texto extraído do PDF ou do arquivo de texto/);
  assert.match(prompt, /Se for imagem, avise em uma frase que a imagem foi recebida e salva, mas que você não consegue ver o conteúdo dela/);
  assert.match(prompt, /Se for vídeo, avise em uma frase que o vídeo foi recebido e salvo, mas que você não analisa vídeos/);
  assert.match(prompt, /Se o PDF não tiver texto extraído \(escaneado, só imagens\), avise que não deu para ler o PDF/);
});

test('notas internas de ação pedem resposta curta, direta e sem sermão', () => {
  const acao = { ferramenta: 'apagar_arquivo', argumentos: '{"caminho":"x.txt"}' };

  const executada = montarNotaInternaAcao({ acao, resultado: 'Arquivo apagado: x.txt', aprovada: true });
  assert.match(executada, /informal e direto, em poucas linhas, sem sermão e sem repetir o pedido/);
  assert.match(executada, /Status: executada/);
  assert.match(executada, /diga o que aconteceu e o resultado principal/);

  const recusada = montarNotaInternaAcao({ acao, resultado: 'Ação recusada pelo Danilo.', aprovada: false });
  assert.match(recusada, /Status: recusada/);
  assert.match(recusada, /confirme que nada foi executado e pergunte o que ele quer fazer agora/);

  const falha = montarNotaFalhaAcao({ acao, erro: 'sem permissão' });
  assert.match(falha, /informal e direto, em poucas linhas/);
  assert.match(falha, /Sem sermão e sem inventar sucesso/);
  assert.match(falha, /Status: falhou/);
});
