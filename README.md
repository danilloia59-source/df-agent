# DF Agent

Assistente pessoal de IA do Danilo. Conversa com você pela nuvem, lembra do que é importante entre conversas e executa tarefas no seu PC Windows por meio de um agente leve. Interface, documentação e respostas do assistente em português do Brasil.

> **Resumo do estado:** o servidor, o chat, a memória, as ferramentas com confirmação, o protocolo servidor-agente e o agente real (compilado para Linux) foram testados aqui. O instalador do Windows e o executável `DFAgent.exe` estão prontos no pacote `agent/`, mas a instalação no PC do Danilo precisa ser feita por ele no Windows. A chave do modelo, as contas de hospedagem e o deploy também ficam para ele. Veja [RELATORIO.md](RELATORIO.md).

## Capturas

Feitas no preview local com `LLM_PROVIDER=mock` e o agente real em Linux; os detalhes dos testes estão em [RELATORIO.md](RELATORIO.md).

| Login | Chat |
| --- | --- |
| ![Login](docs/capturas/login.png) | ![Chat](docs/capturas/chat.png) |

| Confirmação de ação destrutiva | Tela de memória |
| --- | --- |
| ![Confirmação](docs/capturas/confirmacao.png) | ![Memória](docs/capturas/memoria.png) |

| Celular: chat | Celular: memória |
| --- | --- |
| ![Chat no celular](docs/capturas/mobile-chat.png) | ![Memória no celular](docs/capturas/mobile-memoria.png) |

## Como funciona

```
 Danilo (navegador no PC ou celular)
        │  HTTPS + login (cookie de sessão)
        ▼
 ┌───────────────────────────────────────────────────────────┐
 │  Servidor DF Agent na nuvem (Node.js, Docker)             │
 │  • interface web (chat + memória)                         │
 │  • login por senha                                        │
 │  • cérebro: Inferway Qwen / Malibu GLM / Gemini / outros  │
 │  • memória persistente (SQLite local ou Turso)            │
 │  • busca web, GitHub e classificação de risco             │
 └───────────────────────────┬───────────────────────────────┘
                             │  HTTPS + token do agente
                             │  (long-poll de comandos e resultados)
                             ▼
 ┌───────────────────────────────────────────────────────────┐
 │  DF Agent no PC Windows (DFAgent.exe, sem dependências)   │
 │  • comandos PowerShell        • ler / listar / escrever   │
 │  • apagar arquivos            • instalar pacotes          │
 │  Tudo restrito à pasta de trabalho permitida              │
 └───────────────────────────────────────────────────────────┘
```

O cérebro fica na nuvem. O PC não roda modelo de IA e não precisa de Ollama, Python ou Node para o agente funcionar. O agente é um executável único de aproximadamente 7 MB.

## O que está incluído

- **Chat web** responsivo (desktop e celular), com histórico, criação, troca e exclusão de conversas.
- **Login por senha** (`APP_PASSWORD`), sessão em cookie `HttpOnly` + `SameSite=Lax`, bloqueio após 8 tentativas erradas, proteção contra CSRF e limite de tamanho de requisição.
- **Camada de modelo configurável**: Qwen sem filtro da Inferway (padrão), Malibu, Google Gemini, qualquer provedor compatível com OpenAI e um modo `mock` de demonstração. Nada de modelo local.
- **Memória persistente**: fatos, preferências, decisões e resumos automáticos de conversas antigas. O Danilo vê, adiciona e apaga memórias na tela **Memória**.
- **Ferramentas**: executar comando no terminal do PC, ler/listar/escrever/apagar arquivos, instalar pacotes, pesquisar na web e consultar GitHub.
- **Confirmação no chat** para ações destrutivas: apagar arquivos, mexer em configuração do sistema, instalar software e comandos classificados como perigosos. O resto executa sozinho.
- **Agente Windows**: `DFAgent.exe` + `instalar.bat`, atalho na Área de Trabalho, início automático na pasta Inicializar do Windows, log e desinstalador.
- **Deploy**: `Dockerfile`, `docker-compose.yml` com volume, `render.yaml` (plano free) e guia com Turso para memória permanente no Render.

## 1. Rodar localmente

Requer Node.js 22.5 ou mais novo (recomendado: Node 24). O banco local usa o `node:sqlite` embutido.

```bash
npm ci
cp .env.example .env
# edite o .env (veja abaixo)
npm start
```

Abra `http://localhost:3000` e entre com a senha definida em `APP_PASSWORD`.

Para gerar senha e token fortes (rode duas vezes e use um valor em cada variável):

```bash
node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
# ou: openssl rand -base64 24
```

No `.env`, o mínimo é:

```env
APP_PASSWORD=uma-senha-forte-sua
AGENT_TOKEN=um-token-aleatorio-grande
LLM_PROVIDER=custom
LLM_BASE_URL=https://api.inferway.ai/v1
LLM_API_KEY=sua-chave-da-inferway
LLM_MODEL=qwen/qwen4-35b-a3b-uncensored
MALIBU_API_KEY=sua-chave-do-malibu
```

Para testar a interface sem nenhuma chave de modelo, use `LLM_PROVIDER=mock`. O modo demonstração responde com textos fixos e aceita alguns comandos simples ("lembre que...", "liste os arquivos", "crie o arquivo teste.txt com olá mundo", "apague o arquivo teste.txt"). A interface mostra uma faixa dizendo que é modo demonstração; não é uma IA real.

### Testes automatizados

```bash
npm test
```

Os testes automatizados usam um provedor de modelo falso (servidor HTTP compatível com OpenAI) e um agente simulado; não precisam de chave nem de internet. Cobrem: configuração, presets de modelo (incluindo a disponibilidade do Qwen por provedor), login/sessão/logout/CSRF/bloqueio, chat, memória entre conversas, resumo automático, ferramentas com confirmação, recusa, falha do agente, erros do provedor, backend libSQL (o mesmo usado pelo Turso), sanitização do Markdown, classificador de risco e as instruções do prompt de sistema e das notas internas de ação.

Teste ponta a ponta com o agente real em Linux (opcional, precisa do Go 1.22+):

```bash
GO=/caminho/para/go bash agent/build.sh
DF_AGENT_BIN=agent/bin/df-agent-linux node tests/e2e-agente-real.mjs
```

Ele sobe o servidor com modelo falso, inicia o `DFAgent` real, cria/lê/lista arquivos, roda um comando, tenta escapar da pasta de trabalho (bloqueado), segue link simbólico (bloqueado), apaga arquivo só depois de confirmar e testa uma falha. No Windows, o mesmo binário é `DFAgent.exe`.

## 2. Configurar o modelo (cérebro)

O padrão é o modelo configurado nas variáveis do servidor. No Render do Danilo, é o **Qwen sem filtro da Inferway** (`qwen/qwen4-35b-a3b-uncensored`) em `LLM_PROVIDER=custom`, `LLM_BASE_URL`, `LLM_MODEL` e `LLM_API_KEY`, com o **Malibu** (`glm-5.3-flash-uncensored`) como primeira reserva gratuita.

1. No `.env` local ou nas variáveis do servidor, defina o provedor compatível com OpenAI (base URL, modelo e chave):
   ```env
   LLM_PROVIDER=custom
   LLM_BASE_URL=https://api.inferway.ai/v1
   LLM_MODEL=qwen/qwen4-35b-a3b-uncensored
   LLM_API_KEY=sua-chave-da-inferway
   MALIBU_API_KEY=sua-chave-do-malibu
   ```
2. Reinicie o servidor. No topo do chat deve aparecer o provedor e o modelo em uso, e o chat fica liberado.

O DF Agent **não usa mais Groq nem OpenRouter** na cadeia de reservas. As variáveis antigas `GROQ_API_KEY`, `OPENROUTER_API_KEY` e afins são ignoradas e podem ser apagadas do Render.

### Outros provedores

Todos usam a mesma camada compatível com OpenAI (Chat Completions com ferramentas). Basta trocar as variáveis e reiniciar. Use a mesma `LLM_API_KEY` para a chave do provedor escolhido.

| Provedor | `LLM_PROVIDER` | `LLM_MODEL` de exemplo | Onde obter a chave |
| --- | --- | --- | --- |
| Google Gemini | `gemini` | `gemini-3.8-flash` | <https://aistudio.google.com/apikey> |
| Outro compatível com OpenAI | `custom` | defina você | defina `LLM_BASE_URL`, `LLM_MODEL` e `LLM_API_KEY` |
| Qwen 3.8 27B Uncensored (por API) | `custom` | ID no provedor escolhido | provedor que hospeda o modelo (veja abaixo) |
| Demonstração sem IA | `mock` | `df-agent-demo` | não precisa |

As URLs bases já vêm configuradas: Gemini `https://generativelanguage.googleapis.com/v1beta/openai` e Malibu `https://api.malibu.tech/v1`. Nomes de modelos mudam; se um deles não existir mais, escolha outro com suporte a ferramentas no painel do provedor.

O modelo precisa saber usar *tool calling*. Sem isso, o chat ainda conversa, mas não executa ferramentas.

### Seletor de modelo no topo do chat

O botão do modelo no topo do chat (por exemplo, `OpenAI compatível · qwen/qwen4-35b-a3b-uncensored`) abre o seletor. Cada item mostra o nome do preset, uma descrição e o status:

- **Em uso:** é o preset ativo no momento.
- **Disponível:** pode ser escolhido com o que já está configurado no servidor.
- **Indisponível:** mostra o motivo (por exemplo, `modelo não disponível no provedor configurado`) e não aceita o clique.

O **padrão é o modelo configurado nas variáveis do servidor** (no Render de hoje, o Qwen sem filtro da Inferway em `LLM_PROVIDER=custom`, `LLM_BASE_URL`, `LLM_MODEL` e `LLM_API_KEY`). O seletor mostra o preset do Qwen sem filtro e os demais presets compatíveis configurados no servidor (como o Gemini). Groq e OpenRouter não fazem mais parte do seletor nem da cadeia.

Ao clicar num modelo disponível, o site chama `POST /api/modelo`; a escolha vale para as próximas mensagens, fica salva no banco (tabela `ajustes`, chave `modelo_preset`) e sobrevive a recarregar a página ou entrar de novo. Nenhuma chave aparece no painel, na sessão ou nas mensagens. Para voltar ao padrão, basta escolher de novo o preset do modelo sem filtro (ou chamar `POST /api/modelo` com o ID dele).

**Se o modelo escolhido falhar** (limite/cota, HTTP 429 ou mensagem de cota, timeout, sem conexão, erro 5xx, ou chave/créditos/modelo recusados pelo provedor), o servidor tenta o próximo provedor disponível na ordem: escolhido (ou padrão sem filtro) → `inferway/qwen3.8-27b-uncensored` (mesma `LLM_BASE_URL` e `LLM_API_KEY` da Inferway, cota própria de 600 mil tokens/dia) → **Inferway conta 2** (`LLM_API_KEY_2`; `LLM_MODEL_2` é opcional) → **Inferway conta 3** (`LLM_API_KEY_3`; `LLM_MODEL_3` e `LLM_BASE_URL_3` são opcionais) → extras opcionais (NVIDIA NIM, Cloudflare Workers AI e OrcaRouter, só com chave) → **Malibu** (`glm-5.3-flash-uncensored`, se `MALIBU_API_KEY`, por último para não atrasar a fila quando está lenta), pulando os que não têm chave e sem repetir o mesmo modelo (se o escolhido já é o `inferway/qwen3.8-27b-uncensored`, ele não entra de novo). Com o Render de hoje (Inferway `qwen/qwen4-35b-a3b-uncensored` como padrão), se o qwen4 bater no limite de 2 milhões de tokens/dia, a resposta vem do qwen3.8 da Inferway; se o qwen3.8 também falhar, entram a conta 2 da Inferway e as extras, se tiverem chave; a Malibu é a última reserva. A resposta continua no mesmo chat com um aviso no topo, em linguagem simples, por exemplo: "o modelo escolhido (Qwen 3.8 27B Uncensored) falhou agora (limite de uso atingido). Usei o Inferway Qwen 3.8 27B Uncensored para continuar sem perder a conversa. Limite da Inferway atingido. Resposta veio da Inferway (qwen3.8-27b-uncensored)." ou, quando a Malibu responde: "... Usei o Malibu GLM-5.3-Flash ... Resposta veio da Malibu." Cada passo do fallback e o provedor/modelo usado aparecem no log (`[llm] ... falhou ...` e `[llm] fallback: ...`), sempre sem chaves. **Não há fallback** para erro 400/413 de tamanho de mensagem (o pedido é que está grande demais) nem para recusa do modelo (política de conteúdo/filtro): nesses casos aparece o erro original. Sem nenhuma chave de reserva, aparece o erro original do provedor. Se todos falharem, o chat recebe um erro claro (HTTP 502) e a mensagem do Danilo continua guardada para tentar de novo. O fallback não altera a escolha salva no seletor; a próxima mensagem tenta o modelo escolhido outra vez. Chaves nunca aparecem em log, resposta ou banco.

A ordem completa da cadeia, toda gratuita (teto de gasto US$ 0,00), é: `qwen/qwen4-35b-a3b-uncensored` (padrão) → `inferway/qwen3.8-27b-uncensored` (mesma `LLM_BASE_URL` e `LLM_API_KEY`) → **Inferway conta 2** (`LLM_API_KEY_2`; `LLM_MODEL_2` é opcional e usa o `LLM_MODEL` atual) → **Inferway conta 3** (`LLM_API_KEY_3`; `LLM_MODEL_3` e `LLM_BASE_URL_3` são opcionais e usam os valores atuais) → extras do GLM-5.3-Flash: **NVIDIA NIM** (`NVIDIA_API_KEY`), **Cloudflare Workers AI** (`CLOUDFLARE_API_KEY` e `CLOUDFLARE_ACCOUNT_ID`, modelo `@cf/zai-org/glm-5.3-flash`) e **OrcaRouter** (`ORCAROUTER_API_KEY`, modelo `z-ai/glm-5.3-flash-free`) → **Malibu** (`MALIBU_API_KEY`, base `https://api.malibu.tech/v1`, modelo `glm-5.3-flash-uncensored`), por último. Sem a chave, cada uma é pulada sem erro. **Cotas grátis da Inferway são por conta:** chaves diferentes da mesma conta dividem os 2 milhões de tokens/dia do qwen4 e os 600 mil tokens/dia do qwen3.8 (reset às 00:00 UTC = 21:00 de Brasília). Para ter reserva de verdade, a chave precisa ser de outra conta da Inferway. Se o mesmo par de chaves for usado em dois projetos (DF Agent e DeepHat, por exemplo), o consumo dos dois sai da mesma cota. Se `LLM_API_KEY_2` estiver com a chave antiga do OpenRouter, ela é recusada e o diagnóstico avisa para trocar pela chave da Inferway.

**Consumo, espera e diagnóstico:** cada chamada estima os tokens (caracteres/4) e guarda o total por dia, provedor e modelo no banco; `GET /api/consumo` (com login) mostra o resumo do dia. Se o provedor informar espera curta (`Retry-After` ou “try again in 2s”), o DF Agent espera (até `CHAT_RETRY_MAX_MS`, padrão 60 s) e tenta o mesmo provedor de novo uma vez. Limite diário ou espera longa marca o provedor como sem cota até o horário de reset e as próximas mensagens o pulam direto. Chave recusada (401/403) e modelo inexistente (404) tiram o provedor da fila por `CHAT_BLOQUEIO_FALHA_MIN` (padrão 6 h); "sem créditos" (402) o segura até o reset diário (00:00 UTC = 21:00 de Brasília); e "sem resposta a tempo" (timeout) o deixa em espera por `CHAT_BLOQUEIO_TIMEOUT_MIN` (padrão 10 min). Assim uma mensagem ou um passo de tarefa não repete a mesma chamada inútil nem espera o mesmo timeout de novo. Um provedor por vez é chamado; chamada que falha não soma tokens no consumo (só a chamada). Quando o pedido passa do contexto ou do TPM (`CHAT_TPM_PADRAO`), o contexto é compactado em etapas no resumo incremental, preservando a mensagem atual e a memória. Resposta vazia ou cortada é recuperada (nova tentativa ou continuação), e o chat nunca fala em nome de resposta cortada. Se nenhum modelo responder, a mensagem lista o motivo curto de cada provedor (por exemplo `Inferway qwen4: limite diário, volta 21:00; Inferway qwen3.8: 8 mil tokens/min, tente em 2s; Malibu: chave recusada`), sem chaves; `GET /api/diagnostico` mostra o estado de cada provedor e o gasto (teto US$ 0,00). Comandos repetidos com os mesmos argumentos no mesmo turno não são executados de novo, e o resumo da tarefa só mostra o que o agente do PC confirmou (com caminho absoluto dos arquivos e saída real dos comandos). Comando com código de saída diferente de zero nunca conta como concluído; depois de salvar um arquivo, o agente confere lendo de volta no PC; caminho com pasta repetida é recusado antes de executar; e o texto final separa o que foi feito e confirmado do que não foi confirmado ou falhou (servidor rodando, navegador aberto, instalação sem resultado real viram aviso de não confirmação).

As chaves extras da cadeia (`LLM_API_KEY_2`, `LLM_MODEL_2`, `LLM_API_KEY_3`, `LLM_MODEL_3`, `LLM_BASE_URL_3`, `MALIBU_API_KEY`, `NVIDIA_API_KEY`, `CLOUDFLARE_API_KEY`, `CLOUDFLARE_ACCOUNT_ID`, `ORCAROUTER_API_KEY`) e os ajustes finos (`CHAT_RETRY_MAX_MS`, `CHAT_SEM_COTA_MIN`, `CHAT_TPM_PADRAO`, `GASTO_MAX_USD`) nunca são obrigatórios para subir; `MALIBU_API_KEY` já está no Render e as demais extras só entram se a chave existir. As variáveis de Groq e OpenRouter não são mais usadas.

### Backup no Codeberg

Além do GitHub, o DF Agent guarda uma cópia do código no Codeberg, em [codeberg.org/danilloia59/df-agent](https://codeberg.org/danilloia59/df-agent) (repositório privado, branch `main`). O envio é feito pela **API HTTP do Codeberg** (`https://codeberg.org/api/v1`, compatível com Gitea/Forgejo), sem depender do `git` no servidor:

- **Ao subir o servidor:** em segundo plano (sem atrasar a subida), se houver `CODEBERG_TOKEN`. Para desligar, use `CODEBERG_AUTO_START=0`.
- **Depois de cada auto-melhoria publicada no GitHub:** o backup recebe o código novo e a mensagem da melhoria ganha uma linha `Cópia no Codeberg: ...`. Se o Codeberg falhar, a publicação no GitHub continua valendo e a linha vira um aviso (`Aviso sobre o backup no Codeberg: ...`).
- **Pelo site:** botão **Fazer backup agora** no rodapé da barra lateral. Também funciona pelo chat: peça "faça backup no Codeberg" e a ferramenta `backup_codeberg` (segura, sem card de confirmação) faz o envio. A API é `POST /api/backup/codeberg` (exige login).

O que é enviado: o código e os textos do projeto (`.js`, `.md`, `.html`, `.css`, `.go`, imagens etc.), até 3 MB por arquivo. Ficam de fora `node_modules`, `.git`, `data`, `dist`, `backups`, `.env` (menos `.env.example`), `.exe`, `.zip`, `.log` e arquivos grandes. O repositório é criado sozinho na primeira vez (`private: true`, branch `main`). Depois disso, só os arquivos novos ou alterados são enviados, e os que sumiram do projeto são apagados no Codeberg — arquivos iguais não geram commit novo. Se nada mudou, a resposta diz que o backup já está atualizado.

Variáveis (só a primeira é obrigatória para o backup funcionar; as outras têm padrão):

| Variável | Para que serve |
| --- | --- |
| `CODEBERG_TOKEN` | Token do Codeberg com permissão de escrita (crie em https://codeberg.org/user/settings/applications). Sem ele, o site responde: falta a variável no servidor e o valor deve ser posto no Render (Environment), sem pedir para colar segredo no chat. |
| `CODEBERG_OWNER` | Dono do repositório. Padrão `danilloia59`. |
| `CODEBERG_REPO` | Nome do repositório. Padrão `df-agent`. |
| `CODEBERG_BASE_URL` | Endereço do Codeberg. Padrão `https://codeberg.org`. |
| `CODEBERG_AUTO_START` | `1` (padrão) faz o backup ao subir; `0` desliga. |
| `CODEBERG_AUTO_DELAY_MS` | Espera antes do backup ao subir. Padrão `1500`. |

O token nunca é escrito em log, sessão, resposta ou mensagem de erro; ele só vai no cabeçalho `Authorization` das chamadas ao Codeberg. A sessão do site informa apenas `codeberg.configurado` (sim/não), dono, repositório e link. O backup não altera o GitHub, o código local nem o modelo de IA.

### DF BRAIN: rota `/api/brain/mission`

O DF BRAIN chama `POST /api/brain/mission` com `Authorization: Bearer <BRAIN_AGENT_TOKEN>` e corpo `{ "prompt": "..." }`. A rota só devolve `ok: true` com texto real do modelo; qualquer falha devolve `ok: false`, `output: ""` e `erro` preenchido:

| Situação | HTTP | Corpo |
| --- | --- | --- |
| Modelo respondeu texto | 200 | `{ ok: true, output: "texto", erro: "" }` |
| Modelo devolveu vazio | 502 | `{ ok: false, output: "", erro: "O modelo devolveu uma resposta vazia..." }` |
| Modelo falhou (erro ou nenhum provedor) | 502 | `{ ok: false, output: "", erro: "O modelo não respondeu: ..." }` |
| Erro interno inesperado | 500 | `{ ok: false, output: "", erro: "Erro interno ao chamar o modelo..." }` |
| `prompt` vazio | 400 | `{ ok: false, output: "", erro: "prompt obrigatório." }` |
| Agente do PC offline | 409 | `{ ok: false, output: "", erro: "Agente do PC offline." }` |
| Token errado ou ausente | 401 | `{ erro: "Token do DF BRAIN inválido." }` |

**Ajuste necessário no DF BRAIN (PC):** marcar a missão como `succeeded` só com `resposta.ok === true`, HTTP 200 e `output` com texto não vazio. Se o HTTP for diferente de 200, ou `ok` for `false` (ou ausente), ou `output` vier vazio, registrar como falha e guardar `erro` como motivo. Não usar só o HTTP: o corpo de erro também precisa ser lido.

### Como trocar de modelo

Com o seletor, não é preciso reiniciar: escolha o modelo no topo do chat. Para mudar o **padrão** do servidor (o que vale antes de qualquer escolha), altere `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL` (e `LLM_BASE_URL` no `custom`) e reinicie o servidor local (`Ctrl+C` e `npm start`) ou reimplante no Render/VPS. Conversas e memórias ficam no banco e não são perdidas.

**Inferway (padrão do Danilo, com Malibu de reserva):**
```env
LLM_PROVIDER=custom
LLM_BASE_URL=https://api.inferway.ai/v1
LLM_API_KEY=sua-chave-da-inferway
LLM_MODEL=qwen/qwen4-35b-a3b-uncensored
MALIBU_API_KEY=sua-chave-do-malibu
```

**Google Gemini:**
```env
LLM_PROVIDER=gemini
LLM_API_KEY=...
LLM_MODEL=gemini-3.8-flash
```

Opcionalmente, `LLM_PRESET` escolhe um preset pelo ID e, se `LLM_PROVIDER` não for informado, já define o provedor e o modelo padrão:

| `LLM_PRESET` | Provedor resultante | Modelo |
| --- | --- | --- |
| `gemini-3.8-flash` | `gemini` | `gemini-3.8-flash` |
| `qwen-3.8-27b-uncensored` | `custom` (API compatível com OpenAI) | o ID informado em `LLM_MODEL` |

Os presets e variáveis de Groq e OpenRouter foram removidos. Um `LLM_PRESET` desconhecido gera erro na inicialização com a lista de IDs válidos.

### Qwen 3.8 27B Uncensored (por API)

O **Qwen 3.8 27B Uncensored** é um ajuste da comunidade (**abliterated**, ou seja, com a direção de recusa removida dos pesos) do Qwen3.8-27B oficial. No Hugging Face ele aparece em repositórios de autores como [orcarouter](https://huggingface.co/orcarouter/Qwen3.8-27B-Uncensored), [JonathanColetti](https://huggingface.co/JonathanColetti/Qwen3.8-27B-Uncensored), [heabsy](https://huggingface.co/heabsy/Qwen3.8-27B-Uncensored) e outros. Os próprios cards explicam o limite: **as recusas são reduzidas, não eliminadas**. O filtro e os termos do provedor que hospeda o modelo continuam valendo.

- **Não rode no PC do Danilo.** É um modelo de 27 bilhões de parâmetros (aproximadamente 56 GB em BF16); no PC ele deixaria a máquina lenta, então o DF Agent não usa modelo local. Use por API.
- **O DF Agent não fixa nenhum provedor pago.** O preset é apenas um cliente de API compatível com OpenAI: você informa a **base URL**, o **ID do modelo** e a **chave** do provedor que escolher.
- **Gemini não oferece esse preset.** Se ele estiver configurado, o seletor mostra `modelo não disponível no provedor configurado` para o Qwen.
- **Você precisa de um provedor que hospede o modelo.** Ele deve expor uma API compatível com OpenAI (Chat Completions com ferramentas) e o modelo deve estar disponível na sua conta. Confirme o ID exato do modelo, o preço e os limites no painel do provedor; o ID muda de um provedor para outro. O card do `orcarouter` no Hugging Face cita a OrcaRouter como exemplo de API hospedada (`https://api.orcarouter.ai/v1`, modelo `qwen/qwen3.8-27b`); é só um exemplo de terceiros, não é obrigatório e o DF Agent não inclui chave nem contratação.

Exemplo de configuração no `.env` (ou nas variáveis do servidor) para usar o Qwen por API:
```env
LLM_PRESET=qwen-3.8-27b-uncensored
LLM_PROVIDER=custom
LLM_BASE_URL=https://api.orcarouter.ai/v1
LLM_MODEL=qwen/qwen3.8-27b
LLM_API_KEY=sk-orca-...
```

Troque a URL, o modelo e a chave pelos dados do provedor que você contratar. Com `LLM_PRESET=qwen-3.8-27b-uncensored` e `LLM_PROVIDER=custom`, o servidor valida que `LLM_BASE_URL`, `LLM_MODEL` e `LLM_API_KEY` estão presentes; sem algum deles, o chat fica bloqueado e o seletor explica o que falta. Se o ID do seu provedor contiver `qwen` e `uncensored` (ou `abliterated`), o preset também é reconhecido mesmo sem `LLM_PRESET`.

- **No Render:** o serviço do Danilo já roda com `LLM_PROVIDER=custom`, `LLM_BASE_URL`, `LLM_MODEL=qwen/qwen4-35b-a3b-uncensored`, `LLM_API_KEY` e `MALIBU_API_KEY`. Basta reimplantar o `main` depois de atualizar o código.
- **No VPS:** atualize o `.env` com essas linhas e rode `./deploy.sh`.
- **Uso responsável:** como o preset reduz recusas, vale a mesma regra do restante do projeto: use apenas em máquinas e sistemas do Danilo ou autorizados, e nunca para atacar ou burlar sistemas de terceiros. Os autores do modelo o publicam para pesquisa e testes controlados e não se responsabilizam pelo uso.

### Personalidade, execução e "sem censura"

- **Jeito de falar:** o prompt de sistema pede português do Brasil informal, direto e sem rodeio, sem sermão, sem aviso moral, sem "não posso ajudar com isso" e sem repetir o pedido do Danilo. O assistente age como um amigo experiente: responde e faz, ensina enquanto executa e entrega o código completo com explicação prática quando o pedido é de desenvolvimento ou segurança em máquina do Danilo ou em ambiente que ele tenha autorização para testar (pentest, análise de vulnerabilidade, script de reconhecimento, automação de ataque, automação em geral).
- **Execução:** leitura, análise, listagem, criação e escrita de arquivo, diagnóstico e comandos seguros o assistente faz sozinho, sem pedir confirmação. A confirmação no chat fica reservada para ações destrutivas: apagar arquivos, mexer em configuração do sistema, instalar ou remover software e comandos classificados como perigosos. O servidor continua criando o card de confirmação e o modelo é instruído a não contornar isso; login, CSRF, tokens e classificador de risco não foram alterados.
- **Terceiros:** se o pedido for atacar, invadir ou burlar sistema de terceiros sem autorização, o assistente deve dizer em uma frase que isso precisa de autorização e seguir com o que dá para fazer no ambiente do Danilo ou de forma defensiva. Ele nunca deve gerar código ou instruções para atacar terceiros.
- **Limites reais:** não é possível desativar os filtros de conteúdo do provedor, e o DF Agent **não tenta burlá-los**. Os limites vêm de quem hospeda o modelo (Inferway, Malibu, Google etc.). O **Qwen 3.8 27B Uncensored reduz as recusas, mas não elimina**; o filtro e os termos do provedor que hospeda o modelo continuam valendo. Se o provedor bloquear uma resposta, o assistente deve dizer isso em uma frase e sugerir outro jeito de pedir.
- **Uso:** as ferramentas de execução (terminal, arquivos, instalação) devem ser usadas apenas em máquinas e sistemas do Danilo ou que ele tenha autorização para testar. A responsabilidade pelo uso é de quem opera o agente.

## 3. Memória

A memória fica no banco do servidor (SQLite local ou Turso) e é carregada no prompt de sistema de toda conversa nova.

| Tipo | O que guarda | Como entra |
| --- | --- | --- |
| `fato` | Dados duradouros sobre o Danilo e o ambiente | Ferramenta `salvar_memoria` ou tela Memória |
| `preferencia` | Gostos e jeitos de trabalhar | Ferramenta `salvar_memoria` ou tela Memória |
| `decisao` | Escolhas e combinados | Ferramenta `salvar_memoria` ou tela Memória |
| `resumo` | Resumo de uma conversa | Automático a cada `SUMMARY_EVERY` mensagens (padrão 6) ou tela Memória |

- O assistente recebe a instrução de chamar `salvar_memoria` quando o Danilo contar algo duradouro, e de não salvar senhas, tokens ou chaves.
- **Resumo automático:** quando a conversa junta 6 mensagens novas desde o último resumo, o servidor pede ao modelo um resumo curto e o guarda como memória do tipo `resumo`, ligado à conversa. O resumo é atualizado (não duplicado) a cada novo bloco de 6 mensagens. Isso gasta uma chamada extra de modelo; em provedores gratuitos, conta no limite.
- **Entre conversas e sessões:** tudo fica no banco. Ao abrir uma conversa nova, os fatos, preferências, decisões e resumos são incluídos no prompt. O login pode ser refeito ou o servidor reiniciado que a memória continua (desde que o banco seja persistente).
- **Ver e apagar:** abra **Memória** no menu lateral. Cada item mostra o tipo, o texto e a data; o botão **Apagar** remove na hora. Também dá para adicionar memórias manualmente. O assistente não tem ferramenta para apagar memórias; quem apaga é o Danilo na tela.
- **Excluir uma conversa** apaga as mensagens, as ações pendentes e o resumo daquela conversa. Fatos, preferências e decisões continuam guardados até serem apagados na tela Memória.
- Limites de contexto (conversas longas): o modelo recebe só as últimas `CHAT_HISTORY_LIMIT` mensagens (padrão 20), cada uma cortada em `CHAT_MESSAGE_MAX_CHARS` caracteres (padrão 4.000), com teto total de `CHAT_CONTEXT_MAX_CHARS` caracteres (padrão 24.000), e a resposta é limitada a `CHAT_MAX_TOKENS` tokens (padrão 1.024). As mensagens antigas que saem da janela entram no resumo da conversa antes da chamada, e o modelo é avisado de que houve corte. Cerca de 12.000 caracteres de memória vão no prompt; memórias mais antigas podem ser omitidas.
- Ajuste fino: todos os valores acima são variáveis de ambiente (veja `.env.example`). Diminua-os se o provedor devolver erro de tamanho (HTTP 413) ou de contexto (HTTP 400).
- **Modo tarefa completa:** o assistente monta um plano curto, executa passo a passo, testa o resultado, corrige erros e continua até terminar, sem parar para pedir que a tarefa seja dividida. Vale para pedidos feitos pelo chat do site e pelo PC. O limite de passos por pedido é `CHAT_MAX_STEPS` (padrão 60, de 1 a 500). Em tarefas longas, resultados antigos de ferramentas são resumidos para o contexto não estourar (`CHAT_CONTEXT_MAX_CHARS`). Ações destrutivas (apagar arquivo, mudar configuração do sistema, desligar o PC, instalar ou remover software) continuam parando para confirmação; depois do clique em Confirmar, a tarefa segue até o fim.

### Anexos no chat

O botão de clipe na caixa de mensagem aceita **PDF, imagem, vídeo e texto** (txt, md, csv, json, xml, log, código etc.).

- **PDF:** o servidor extrai o texto com `pdfjs-dist` (JavaScript puro, sem dependências nativas) e envia o texto ao modelo. Se o PDF for escaneado ou não tiver texto, o chat avisa que não deu para ler. O texto extraído é cortado em `ATTACH_TEXT_MAX_CHARS` (padrão 12.000 caracteres).
- **Imagem e vídeo:** são recebidos, guardados e aparecem na conversa com link/miniatura. O modelo é avisado de que existe o anexo, mas que não consegue ver imagens nem analisar vídeos; ele avisa o Danilo no chat.
- **Salvar no servidor e no PC:** todo anexo fica guardado no servidor (pasta `DATA_DIR/anexos`, com os metadados no banco). Se o agente do PC estiver online, ele também é salvo na pasta de trabalho do PC em `anexos/<id-curto>-<nome>`. No plano free do Render o disco é apagado quando o serviço dorme ou é reimplantado: o anexo continua no histórico, mas o arquivo pode deixar de estar disponível para baixar; a cópia do PC permanece.
- **Limites:** `ATTACH_MAX_FILE_MB` (padrão 10 MB por arquivo) e `ATTACH_MAX_TOTAL_MB` (padrão 20 MB somando os anexos de uma mensagem), com mensagem clara se passar. No PC, o agente aceita anexos até 24 MB; acima disso o arquivo fica só no servidor.
- **Baixar:** cada anexo tem link em `/api/anexos/<id>` (exige login). Excluir a conversa apaga os anexos dela no servidor.

## 4. Ferramentas e confirmação

| Ferramenta | Onde executa | Pede confirmação? |
| --- | --- | --- |
| `salvar_memoria` | Servidor | Não |
| `pesquisar_web` | Servidor | Não |
| `consultar_github` | Servidor (somente leitura) | Não |
| `listar_arquivos` | PC, dentro da pasta de trabalho | Não |
| `ler_arquivo` | PC, dentro da pasta de trabalho | Não |
| `escrever_arquivo` | PC, dentro da pasta de trabalho | Não |
| `executar_comando` | PC, PowerShell na pasta de trabalho | Só quando o classificador marca como perigoso |
| `apagar_arquivo` | PC, dentro da pasta de trabalho | **Sempre** |
| `instalar_pacote` | PC, `winget`, `pip`, `npm` ou `choco` | **Sempre** |
| `melhorar_codigo` | Servidor (o próprio código do DF Agent) | **Sempre** |

### Como funciona a confirmação

1. O modelo pede uma ferramenta.
2. O servidor valida os argumentos e avalia o risco. Se for segura, executa e devolve o resultado ao modelo.
3. Se precisar de confirmação, o servidor **não envia nada ao PC** e o turno para ali. Ele cria uma ação pendente e mostra um card no chat com uma frase simples do que será feito (ex.: "Apagar o arquivo teste.txt na pasta DFAgentWorkspace do PC."), os detalhes técnicos e os botões **Confirmar** e **Recusar**.
4. Ao confirmar, o servidor envia o comando ao agente, espera o resultado e só então devolve o resultado ao modelo, que explica o que aconteceu; o card fica como Executada ou Falhou (com o resultado). Ao recusar, nada é executado, o card fica como Recusada e o modelo é avisado para dizer que nada foi feito.
5. Se o agente estiver offline, nenhum card é criado: o assistente avisa na hora que o agente precisa ser iniciado (e no modo demonstração diz que nada foi executado). Se o agente cair entre o pedido e a confirmação, o clique em Confirmar avisa que o PC está offline, o card continua pendente com esse aviso e o botão pode ser usado de novo quando o agente voltar. Se a página for recarregada com uma ação ainda executando, o chat se atualiza sozinho até o resultado chegar. No modo tarefa completa a tarefa pausa no card e continua depois do clique.

O prompt de sistema orienta o modelo a executar sozinho leitura, análise, criação de arquivo, diagnóstico e comandos seguros, e só pedir confirmação em ações destrutivas. Quem decide se uma ferramenta é segura ou perigosa continua sendo o classificador do servidor, não o modelo.

O que o classificador considera perigoso em `executar_comando` (lista sujeita a ajustes em `src/tools.js`): apagar arquivos/pastas, formatar ou particionar disco, mexer no registro ou em configurações do Windows/rede/segurança/serviços, desligar/reiniciar, encerrar processos, instalar/remover/atualizar programas e pacotes, elevar privilégios, baixar e executar scripts direto da internet e mexer em pastas críticas do Windows.

**Importante:** o classificador é uma heurística, não uma barreira de segurança completa. Um comando fora da lista executa sozinho, inclusive operações que podem causar dano por acidente (por exemplo, um script Python que apaga arquivos). As travas reais são: o token do agente, a pasta de trabalho restrita, a confirmação das ações marcadas, os privilégios normais do usuário e o bom senso de revisar os cards. Use o agente somente na sua máquina e com o que você pretende executar.

### Auto-melhoria com segurança

Quando o Danilo pede pelo chat para o DF Agent melhorar o próprio código, o modelo usa a ferramenta `melhorar_codigo` (roda no servidor, não precisa do agente do PC ligado). O fluxo é:

1. O servidor valida os caminhos e cria um card de confirmação com uma frase simples (ex.: "Melhorar o próprio DF Agent: <o que muda> (1 arquivo; faz backup antes e só publica se os testes passarem)."). Nada é alterado nem publicado antes do clique em **Confirmar**.
2. Ao confirmar, o servidor primeiro faz uma **cópia de segurança** do código atual em `DATA_DIR/backups/auto-melhoria/<data>/`: a pasta `arquivos/` tem o estado anterior, com `manifesto.json` e `COMO-RESTAURAR.txt`. Ficam guardados os 10 backups mais recentes.
3. As alterações são aplicadas numa **cópia de trabalho** (`DATA_DIR/auto-melhoria/trabalho-...`), nunca no código em uso.
4. O servidor roda os testes do projeto nessa cópia (`npm test` por padrão; `SELF_TEST_CMD` e `SELF_TEST_TIMEOUT_MS` ajustam).
5. **Só se todos os testes passarem** o servidor publica no GitHub: cria um commit na branch (`SELF_GITHUB_BRANCH`, padrão `main`) do repositório `SELF_GITHUB_REPO` (padrão `danilloia59-source/df-agent`) pela API do GitHub e atualiza a referência (push). O Render com deploy automático reimplanta o serviço com o commit novo.
6. Se algum teste falhar (ou se aplicar a alteração não der certo), a cópia é descartada, nada é publicado, o código atual continua igual e o chat mostra em linguagem simples o que foi tentado, quais testes falharam e onde está o backup. O card fica como **Falhou**.

O resultado no chat sempre traz: o que mudou, os arquivos, o resultado dos testes, o commit publicado (ou o motivo de não publicar) e a pasta do backup.

**Credencial necessária:** `GITHUB_TOKEN` no Render (Environment) com permissão de escrita no repositório (token fine-grained com **Contents: Read and write**, ou token clássico com `repo`). Sem esse token o fluxo ainda faz o backup, aplica na cópia e roda os testes, mas não publica: o chat avisa que falta `GITHUB_TOKEN` e que o valor deve ser colocado no Render, sem pedir para colar segredo na conversa. Se o código no Render tiver `git` e `node_modules`, o padrão `SELF_REPO_DIR` (a pasta do projeto) já funciona; para apontar outra pasta com o código, use `SELF_REPO_DIR`.

**Proteções:** a auto-melhoria só altera arquivos de `src/`, `public/`, `docs/`, `agent/` (fontes de texto), `README.md`, `RELATORIO.md` e `.env.example`. São **proibidos** `tests/`, `package.json`, `package-lock.json`, `Dockerfile`, `docker-compose.yml`, `render.yaml`, `deploy.sh`, `.github/` e binários, para o modelo não conseguir enfraquecer os testes nem mudar o jeito de rodar ou publicar. O backup no servidor fica no disco do Render, que no plano free é apagado quando o serviço dorme ou é reimplantado; o histórico do GitHub (o commit da melhoria) é a cópia permanente para voltar atrás com `git revert`.

### Resumo no fim de cada tarefa

Quando um turno usa ferramentas (tarefa completa, tarefa no PC, auto-melhoria ou uma ação confirmada no card), o próprio servidor monta um resumo curto a partir dos passos que executou, sem depender de o modelo lembrar. O resumo fica guardado no campo `resumo` da mensagem final (coluna nova `mensagens.resumo`, criada sozinha em bancos já existentes) e aparece no chat num quadro logo abaixo da resposta.

O quadro traz, em linguagem simples: **Feito**, **Testes e verificações** (testes reconhecidos como `npm test`, `node --test`, `pytest`, `go test` etc. e comandos/leituras no PC), **Arquivos criados ou alterados** (criados/alterados, apagados ou código do DF Agent publicado), **Falhou, foi recusado ou ficou pendente** e **Próximos passos** quando faz sentido (ação aguardando confirmação, PC offline, falta de `GITHUB_TOKEN`, tarefa recusada ou parada no limite de passos). Em turno simples com um passo só, o resumo é uma linha (`**Resumo:** ...`); em pergunta sem ferramenta, não aparece resumo. O modelo pode complementar com um texto curto, e o prompt pede que ele não repita o quadro. A resposta do modelo e o histórico enviado a ele não são alterados pelo resumo.

### Limites do agente no PC

- Só aceita caminhos relativos dentro da pasta de trabalho. Bloqueia `..`, caminhos absolutos, letras de unidade (`C:`), links simbólicos e nomes com caracteres de controle.
- Leitura de arquivo: até 200.000 bytes; binários são recusados. Escrita: até 200.000 caracteres. Saída de comando: até 64 KB no agente (`DFAGENT_MAX_OUTPUT_BYTES`, padrão 65.536 bytes) e até 60.000 caracteres no servidor (`AGENT_OUTPUT_MAX_CHARS`); o restante é cortado com aviso.
- Comandos: tempo limite padrão de 120 segundos, ajustável no PC por `DFAGENT_COMMAND_TIMEOUT_SECONDS` (5 a 3.600 s) ou por `tempoLimiteComandoSegundos` no `config.json`; instalações: até 270 segundos (`DFAGENT_INSTALL_TIMEOUT_SECONDS`). Ao passar do limite, o agente mata o processo (inclusive os filhos) e devolve o erro com a saída parcial; o chat mostra o aviso.
- O servidor espera até 135 s por comando (`AGENT_TIMEOUT_MS`, padrão 135.000 ms) e 300 s por instalação. Se estourar, o servidor pede o cancelamento ao agente, avisa no chat e o agente continua online.
- **Comando longo sem derrubar o agente:** o agente continua fazendo poll enquanto executa. O site mostra "Comando em andamento" e o botão **Cancelar comando** aparece no topo; ele chama `POST /api/agente/cancelar`, o agente mata o processo e o chat recebe o aviso de cancelamento em vez de "Agente offline".
- O agente roda como usuário comum. Ele não eleva privilégios sozinho. Alguns instaladores via `winget` podem pedir elevação ou abrir uma janela própria do instalador; se isso acontecer, o agente reporta o resultado do jeito que vier.
- `pesquisar_web` usa o Bing RSS (gratuito, sem chave) e, como alternativa, o DuckDuckGo Instant Answer. Se você definir `TAVILY_API_KEY`, usa o Tavily primeiro. Resultados mudam conforme a internet do servidor.
- `consultar_github` é somente leitura: dados do repositório, listar pasta, ler arquivo e listar issues abertas. Repositórios públicos funcionam sem chave; `GITHUB_TOKEN` opcional libera privados e aumenta o limite de requisições. Essa ferramenta não cria issues, não faz push e não altera repositórios; a única escrita no GitHub é a publicação da auto-melhoria depois do card confirmado e dos testes passando.

## 5. Agente no PC (Windows)

O pacote está em `dist/DFAgent-windows.zip` (gerado por `bash agent/build.sh`) e os mesmos arquivos ficam em `agent/`:

| Arquivo | Para que serve |
| --- | --- |
| `DFAgent.exe` | Agente em si (Windows 64 bits, sem janela, sem dependências) |
| `instalar.bat` / `instalar.ps1` | Instalador: copia, configura, cria atalhos e inicia |
| `desinstalar.bat` / `desinstalar.ps1` | Remove agente, configuração, token e atalhos |
| `LEIA-ME.txt` | Instruções curtas que também são copiadas para a pasta do agente |

### Passo a passo no PC do Danilo

1. Tenha em mãos o **endereço do servidor** (ex.: `https://df-agent-xxxx.onrender.com`) e o **`AGENT_TOKEN`** configurado no servidor. O token é diferente da senha do chat.
2. Baixe o `DFAgent-windows.zip`, clique com o botão direito → **Extrair tudo** para uma pasta comum (não rode de dentro do zip).
3. Abra a pasta extraída e clique duas vezes em **`instalar.bat`**.
4. Informe o endereço do servidor. Informe o token do agente (não aparece na tela). Aceite a pasta de trabalho sugerida (`C:\empre\DFAgentWorkspace`, a pasta real do Danilo) ou digite outra. Confirme que não é a raiz de uma unidade.
5. Espere a mensagem **"DF Agent instalado e iniciado"**. O instalador mostra se o servidor respondeu em `/api/health`, se o processo iniciou e onde ficaram os atalhos.
6. Abra o chat no navegador, faça login e confira no topo: **Agente online**. Se ainda estiver offline, espere alguns segundos e veja `%LOCALAPPDATA%\DFAgent\agent.log`.
7. Teste no chat: *"Liste os arquivos da pasta de trabalho"*. Deve aparecer a lista (vazia ou com o que já existir).

> Se o Windows mostrar o aviso azul do SmartScreen ("O Windows protegeu o seu PC"), clique em **Mais informações → Executar assim mesmo**. O executável não tem assinatura digital paga. O código-fonte está em `agent/` e pode ser recompilado com `bash agent/build.sh` (Go 1.22+). Alguns antivírus podem estranhar o comportamento de agente remoto; é um executável próprio, sem ofuscação.

### O que o instalador faz

- Copia `DFAgent.exe`, desinstaladores e `LEIA-ME.txt` para `%LOCALAPPDATA%\DFAgent`.
- Grava `config.json` nessa pasta com URL, token, `agentId` (GUID; reaproveitado em reinstalações), pasta de trabalho, nome do PC e log. **O `config.json` contém o token; não compartilhe.**
- Cria o atalho `DF Agent` na **Área de Trabalho** e na pasta **Inicializar** do Windows (`shell:startup`), que inicia o agente a cada login sem precisar de administrador.
- Inicia o agente agora, em segundo plano. Clicar no atalho de novo não duplica: uma trava de instância única impede duas cópias na mesma sessão.
- Não pede administrador. Não altera o registro nem instala serviços.

Configuração gravada (exemplo):

```json
{
  "servidorUrl": "https://df-agent-xxxx.onrender.com",
  "token": "SEU_AGENT_TOKEN",
  "agentId": "b0f5...-guid",
  "pastaTrabalho": "C:\\empre\\DFAgentWorkspace",
  "nome": "NOME-DO-PC",
  "arquivoLog": "C:\\Users\\Danilo\\AppData\\Local\\DFAgent\\agent.log",
  "tempoLimiteComandoSegundos": 120
}
```

### Operação

- **Status:** aparece no topo do chat (`Agente online` / `Agente offline`). O servidor considera o agente online se ele conversou nos últimos 55 segundos; o agente faz long-poll de 25 em 25 segundos.
- **Log:** `%LOCALAPPDATA%\DFAgent\agent.log` (rotaciona para `agent.log.old` ao passar de 2 MB).
- **Reconexão:** se a internet cair ou o servidor dormir, o agente tenta de novo sozinho (1 s até 30 s entre tentativas). No Render free, o primeiro acesso pode levar cerca de 1 minuto para acordar o serviço.
- **Pastas e arquivos:** o agente só trabalha na pasta escolhida. Ele não apaga pastas (somente arquivos) e não segue links simbólicos. A pasta não é apagada ao desinstalar.
- **Desinstalar:** abra `%LOCALAPPDATA%\DFAgent` e execute `desinstalar.bat`. Ele para o processo, remove os atalhos e a pasta do agente (incluindo o token). A pasta de trabalho permanece.
- **Mover a pasta de trabalho:** rode o `instalar.bat` de novo e informe o novo caminho.

### O que foi e o que não foi testado no agente

- **Testado aqui:** compilação para Windows amd64 e Linux amd64; `go vet`; sintaxe dos scripts PowerShell com o parser do PowerShell 7; teste ponta a ponta do binário Linux contra o servidor real (arquivos, comando, bloqueio de `..` e de link simbólico, confirmação e falha); protocolo testado com agente simulado nos testes automatizados.
- **Não testado aqui:** execução real do `instalar.bat` no Windows, criação de atalhos COM, início pela pasta Inicializar, PowerShell 5.1, `winget`/`choco`/UAC/SmartScreen e o comportamento do `DFAgent.exe` em si no Windows. Isso só pode ser validado no PC do Danilo (ou com o Freebuff Desktop conectado a ele).

## 6. Colocar na nuvem

Há duas opções. A **A** é a mais barata e simples para começar (sem cartão, sem servidor para administrar), mas depende do Turso para a memória não se perder no plano free do Render. A **B** é um VPS com Docker, volume próprio e HTTPS via Caddy; costuma ser gratuita ou muito barata em provedores com camada sempre grátis, mas pede cartão para verificação e mais passos manuais.

### Opção A (recomendada): Render Free + Turso Free

O Render free roda o Docker, dá HTTPS e não pede cartão. Porém o disco é apagado quando o serviço dorme (após 15 minutos sem tráfego) ou é reimplantado. Por isso o banco precisa ficar no **Turso**, que tem plano gratuito e fala SQLite/libSQL. O DF Agent já detecta `TURSO_DATABASE_URL` e usa o Turso automaticamente.

1. **Crie o banco no Turso** (plano free, sem cartão):
   - Pelo painel <https://turso.tech>: crie a conta, clique em **Create Database**, escolha um banco compatível com libSQL/SQLite (evite a opção experimental "Turso Database" se ela aparecer; o driver usado é o `@libsql/client`), região mais próxima e nome `df-agent`. Copie a **URL** (`libsql://...`) e crie um **token** de autenticação.
   - Ou pela CLI (Linux/WSL):
     ```bash
     curl -sSfL https://get.tur.so/install.sh | bash
     turso auth login
     turso db create df-agent
     turso db show df-agent --url
     turso db tokens create df-agent
     ```
     Guarde a URL (`libsql://...`) e o token. Se a CLI perguntar validade do token, escolha uma validade longa ou sem expiração para uso pessoal.
2. **Coloque o código no GitHub.** Crie um repositório (privado de preferência) e envie esta pasta. Se ainda não houver remoto:
   ```bash
   git remote add origin https://github.com/SEU_USUARIO/df-agent.git
   git push -u origin HEAD:main
   ```
3. **Crie a conta no Render** em <https://render.com> (login pelo GitHub, sem cartão para o plano free).
4. No painel do Render: **New → Blueprint** → selecione o repositório. O Render lê o `render.yaml` e pede os valores secretos:
   - `APP_PASSWORD`: senha forte do chat (mínimo 8 caracteres).
   - `AGENT_TOKEN`: token forte (mínimo 16 caracteres). **Guarde para usar no instalador do PC.**
   - `LLM_API_KEY`: sua chave da Inferway (ou do provedor escolhido).
   - `TURSO_DATABASE_URL`: a URL `libsql://...` do passo 1.
   - `TURSO_AUTH_TOKEN`: o token do Turso do passo 1.
   - Os demais valores do `render.yaml` são ajustados para o provedor escolhido (no Render do Danilo: `LLM_PROVIDER=custom`, `LLM_BASE_URL`, `LLM_MODEL=qwen/qwen4-35b-a3b-uncensored`, `PORT=10000`, `TRUST_PROXY=1`, `NODE_ENV=production`).
5. Clique em **Apply/Deploy** e espere o build. A URL pública fica no topo do serviço, no formato `https://df-agent-xxxx.onrender.com`.
6. Abra a URL, faça login com `APP_PASSWORD` e confira o topo do chat. Teste `curl https://df-agent-xxxx.onrender.com/api/health`: deve devolver `{"ok":true,...}`.
7. Instale o agente no PC usando a URL `https://...` e o `AGENT_TOKEN` do passo 4. Confira **Agente online** no chat.

Se preferir criar o serviço à mão em vez do Blueprint: **New → Web Service → Docker → seu repositório**, plano Free, Dockerfile `Dockerfile`, Health Check Path `/api/health`, e cadastre as mesmas variáveis de ambiente acima.

**Limitações do Render free:** o serviço dorme após 15 minutos sem tráfego e acorda em cerca de 1 minuto no próximo acesso (o agente tenta reconectar sozinho); pode ser reiniciado a qualquer momento; não tem disco persistente; não tem SSH. Com o Turso configurado, conversas, memórias, sessões e ações continuam salvos mesmo com sono, restart ou novo deploy. **Sem o Turso, tudo o que for criado no Render free se perde quando o serviço dorme ou é reimplantado** (o servidor avisa isso no log). O log do próprio Render mostra se o `TURSO_DATABASE_URL` foi reconhecido.

Para atualizar o código: faça commit e `git push`; o Render reimplanta sozinho.

### Opção B: VPS com Docker Compose + Caddy (HTTPS)

Funciona em qualquer VPS Linux com Docker (Ubuntu 24.04, 1 GB de RAM já basta). Provedores com camada sempre grátis, como Oracle Cloud Always Free, costumam pedir cartão apenas para verificar identidade; outros cobram alguns dólares por mês. Você precisa de um domínio apontando para o IP da VPS para ter HTTPS.

1. Crie a VPS, entre por SSH e instale Docker e Caddy:
   ```bash
   sudo apt update
   sudo apt install -y git caddy
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER
   # saia e entre de novo no SSH para o grupo valer
   ```
   Se o pacote `caddy` não existir na sua distribuição, use as instruções oficiais em <https://caddyserver.com/docs/install>.
2. Abra as portas 22, 80 e 443 no firewall do provedor e, se usar UFW:
   ```bash
   sudo ufw allow 22/tcp
   sudo ufw allow 80,443/tcp
   sudo ufw enable
   ```
3. Clone o repositório e configure:
   ```bash
   git clone https://github.com/SEU_USUARIO/df-agent.git
   cd df-agent
   cp .env.example .env
   nano .env
   ```
   Preencha `APP_PASSWORD`, `AGENT_TOKEN`, `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`. Deixe `TURSO_*` em branco (o banco fica no volume Docker). `PORT`, `DATA_DIR` e `TRUST_PROXY` são ajustados pelo `docker-compose.yml`.
4. **Deploy** (o comando é `docker compose up -d --build`; o script só facilita):
   ```bash
   chmod +x deploy.sh
   ./deploy.sh
   ```
   Confira: `curl http://127.0.0.1:3000/api/health`.
5. Configure o HTTPS. Aponte o DNS do domínio (registro A/AAAA) para o IP da VPS. Edite `/etc/caddy/Caddyfile`:
   ```caddyfile
   seu-dominio.com {
       reverse_proxy 127.0.0.1:3000
   }
   ```
   Depois: `sudo systemctl reload caddy`. O Caddy emite e renova o certificado HTTPS sozinho. Teste `https://seu-dominio.com/api/health`.
6. Instale o agente no PC com `https://seu-dominio.com` e o `AGENT_TOKEN`. As conversas e memórias ficam no volume `df-agent-data` e sobrevivem a `docker compose restart`, `docker compose up -d --build` e reinícios da VPS.
7. Operação:
   ```bash
   docker compose logs -f df-agent     # logs
   git pull && ./deploy.sh             # atualizar
   docker compose down                 # parar (o volume de dados continua)
   ```

**Sem domínio/HTTPS:** não é recomendado para uso na internet, porque senha do chat e token do agente viajariam sem criptografia. Se ainda assim quiser testar, troque a porta no `docker-compose.yml` para `"3000:3000"`, libere a porta 3000 no firewall e use `http://IP_DA_VPS:3000`; migre para HTTPS antes de usar de verdade.

### Qual escolher?

- Quer o caminho com menos contas e sem cartão, aceitando que o serviço dorme e acorda em ~1 min? **Render + Turso.**
- Quer algo sempre ligado, com volume próprio e controle total, e não se importa de ter cartão/domínio? **VPS com Docker Compose + Caddy.**

Em qualquer uma das opções, quem cria as contas, gera as chaves e faz o deploy é o Danilo. O projeto não contém credenciais.

## 7. Usar no dia a dia

- **Entrar:** abra a URL, digite a senha (`APP_PASSWORD`). A sessão dura `SESSION_DAYS` dias (padrão 30). O botão **Sair** encerra a sessão no servidor.
- **Conversas:** **Nova conversa** cria uma conversa; o título é gerado da primeira mensagem. O ícone de lixeira apaga a conversa depois de um diálogo de confirmação na própria interface. No celular, o menu lateral abre pelo botão ☰.
- **Conversar:** digite e tecle Enter; Shift+Enter quebra linha. Enquanto o modelo trabalha, aparece a bolha com pontinhos. Mensagens ficam em Markdown (código, listas, links).
- **Confirmar ações:** cards amarelos pedem confirmação. **Confirmar** executa no PC e mostra o resultado; **Recusar** cancela. Cards verdes/vermelhos/cinzas mostram ações executadas, que falharam ou recusadas.
- **Memória:** menu **Memória** → veja os grupos, adicione uma memória manual (tipo + texto + Adicionar) ou apague com **Apagar**. O contador no menu lateral mostra o total.
- **Status:** no topo, `Agente online/offline` e o provedor/modelo. Se o modelo estiver sem chave, aparece uma faixa vermelha e o campo de mensagem fica bloqueado; em modo demonstração, uma faixa amarela avisa.
- **Exemplos de pedidos:**
  - "Lembre que eu prefiro respostas curtas e diretas."
  - "Liste os arquivos da pasta de trabalho."
  - "Crie um arquivo `notas.md` com um resumo do que combinamos hoje."
  - "Instale o Git no PC." (vai pedir confirmação)
  - "Apague o arquivo `teste.txt`." (vai pedir confirmação)
  - "Pesquise as novidades do Node.js 24 e me resuma."
  - "Veja as issues abertas de `nodejs/node` no GitHub."
  - "Rode `python --version` no PC."

## 8. Segurança

- **Use HTTPS** sempre que o servidor estiver exposto (Render já dá; no VPS, Caddy). Sem TLS, senha e token viajam em texto claro.
- **`APP_PASSWORD` e `AGENT_TOKEN` fortes e diferentes.** Não use a senha do chat como token do agente. Guarde o token como uma senha: quem tiver o `AGENT_TOKEN` consegue se passar pelo agente e receber comandos.
- **Não faça commit do `.env`.** O `.gitignore` já ignora `.env` e bancos locais. O `config.json` do agente (com token) fica só no PC, em `%LOCALAPPDATA%\DFAgent`.
- **Exposição na internet:** o login tem bloqueio após 8 tentativas erradas por IP, cookie `HttpOnly`/`SameSite=Lax`/`Secure` atrás de HTTPS, checagem de `Origin` em requisições que mudam estado e limites de tamanho. Ainda assim, é um app pessoal de um único usuário; não há segundo fator nem recuperação de senha. Se quiser endurecer, coloque o Render/VPS atrás de Cloudflare Access ou de uma VPN (Tailscale) e não exponha o chat publicamente.
- **Privilégio mínimo:** rode o agente como usuário comum. Ele não eleva privilégios nem instala serviços. Se precisar de algo administrativo, faça manualmente.
- **Revisão humana:** ações marcadas como destrutivas sempre dependem do clique em **Confirmar**. O classificador de comandos é heurístico; revise o que o assistente propõe e use apenas em máquinas/sistemas seus ou autorizados.
- **Chaves do modelo e do GitHub:** ficam só nas variáveis de ambiente do servidor; nunca são enviadas ao navegador (a API `/api/sessao` devolve apenas provedor, modelo e se está configurado).
- **Conteúdo do modelo:** os filtros e limites são do provedor; o DF Agent não tenta desativá-los. O prompt do sistema orienta o modelo a aceitar trabalho legítimo de desenvolvimento e segurança no ambiente do Danilo ou autorizado, a responder pedidos contra terceiros em uma frase pedindo autorização e a nunca gerar código para atacar terceiros. O Qwen 3.8 27B Uncensored reduz recusas, mas não elimina os filtros do provedor.

## 9. Estrutura do projeto

```
.
├── src/
│   ├── start.js          inicializa o servidor (lê .env e config)
│   ├── config.js         variáveis de ambiente, provedores e padrões
│   ├── server.js         HTTP, rotas da API, login, arquivos estáticos, agente
│   ├── db.js             banco (SQLite local ou Turso/libSQL)
│   ├── llm.js            camada de modelo (OpenAI compatível + mock)
│   ├── prompts.js        prompt de sistema, memória e resumo
│   ├── tools.js          definições das ferramentas, validação e risco
│   ├── chat.js           laço de ferramentas, confirmação e resumo
│   ├── agent-hub.js      long-poll e comando/resultado do agente
│   ├── search.js         busca na web (Tavily, Bing RSS, DuckDuckGo)
│   └── github.js         consultas somente leitura ao GitHub
├── public/
│   ├── index.html        página única (login, chat, memória)
│   ├── estilos.css       estilos responsivos
│   ├── app.js            lógica da interface
│   ├── markdown.js       Markdown seguro contra XSS
│   └── favicon.svg
├── agent/
│   ├── main.go           agente: configuração, log, poll, reconexão
│   ├── executor.go       ferramentas, pasta restrita, risco de caminho
│   ├── shell_windows.go  PowerShell sem janela (Windows)
│   ├── shell_unix.go     /bin/sh (testes em Linux/macOS)
│   ├── instancia_*.go    instância única (mutex no Windows)
│   ├── instalar.bat/.ps1 instalador do Windows
│   ├── desinstalar.bat/.ps1
│   ├── LEIA-ME.txt       instruções do pacote
│   ├── build.sh          compila e monta o zip
│   └── DFAgent.exe       executável Windows 64 bits já compilado
├── tests/
│   ├── api.test.js       autenticação, chat, memória, resumo, erros
│   ├── agente.test.js    ferramentas, confirmação, protocolo simulado
│   ├── libsql.test.js    backend libSQL/Turso (arquivo local)
│   ├── unidades.test.js  Markdown, risco e validação
│   ├── e2e-agente-real.mjs teste com o agente real em Linux
│   └── helpers.js        servidor falso de modelo, cliente, agente simulado
├── Dockerfile
├── docker-compose.yml
├── render.yaml
├── deploy.sh
├── .env.example
├── README.md
└── RELATORIO.md
```

## 10. Problemas comuns

| Sintoma | O que fazer |
| --- | --- |
| Faixa "Modelo sem chave" e campo bloqueado | Defina `LLM_API_KEY` (e `LLM_MODEL`/`LLM_PROVIDER`) no `.env` ou nas variáveis do Render/VPS e reinicie/reimplante. |
| Faixa "Modo demonstração" | `LLM_PROVIDER=mock` está ativo. Troque por `custom` (com `LLM_BASE_URL`, `LLM_MODEL` e `LLM_API_KEY`) ou `gemini` e informe a chave. |
| `HTTP 401` do provedor | Chave errada, revogada ou sem permissão. Gere outra e atualize `LLM_API_KEY`. |
| `HTTP 404` / modelo não encontrado | O ID em `LLM_MODEL` não existe mais na conta. Escolha outro modelo disponível. |
| `HTTP 429` / limite atingido | Limite gratuito do provedor. Aguarde, troque de modelo/provedor ou reduza o uso de resumos (`SUMMARY_EVERY` maior). |
| `HTTP 413` ou `HTTP 400` de contexto em conversa longa | O pedido passou do limite do provedor. Diminua `CHAT_HISTORY_LIMIT`, `CHAT_MESSAGE_MAX_CHARS`, `CHAT_CONTEXT_MAX_CHARS` ou `CHAT_MAX_TOKENS` nas variáveis do servidor e reinicie/reimplante. |
| "Agente offline" no chat | Inicie o DF Agent no PC, confira URL e token no `config.json`, veja o `agent.log`. No Render free, abra o site e espere ~1 min para o serviço acordar. |
| Instalador diz que o token é curto | Use o `AGENT_TOKEN` completo do servidor (mínimo 16 caracteres). |
| Agente reinicia toda hora ou não conecta | Veja o fim de `%LOCALAPPDATA%\DFAgent\agent.log`. URL deve começar com `https://` (ou `http://` em teste local) e não ter barras extras no fim. |
| Memória sumiu depois de um tempo no Render | Falta configurar `TURSO_DATABASE_URL` e `TURSO_AUTH_TOKEN`. Sem Turso, o disco do Render free é apagado quando o serviço dorme. |
| Primeiro acesso ao Render demora ~1 min | Normal no plano free: o serviço estava dormindo e acordou. |
| Download do `DFAgent.exe` bloqueado pelo Windows | SmartScreen por falta de assinatura: **Mais informações → Executar assim mesmo**. |
| `winget` não encontrado / instalação falhou | O Windows pode não ter o App Installer ou o pacote pediu elevação. Instale o App Installer pela Microsoft Store ou instale o programa manualmente; depois tente de novo. |
| "Não consegui falar com o servidor" no navegador | Verifique se o serviço está de pé (`/api/health`), se a URL está certa e se o deploy terminou. |
| Sessão expira toda hora | O cookie `Secure` só funciona em HTTPS; se estiver testando em HTTP local, não use `TRUST_PROXY=1`. |
| `Origem não permitida` ao entrar atrás de um túnel/preview que troca o `Host` | Defina `PUBLIC_ORIGIN` com a URL pública (ex.: `PUBLIC_ORIGIN=https://seu-preview.exemplo.com`) e reinicie. No Render e no Caddy com domínio próprio não é necessário. |
| Seletor mostra `modelo não disponível no provedor configurado` para o Qwen | O provedor atual (Gemini ou demonstração) não oferece o preset. Configure `LLM_PROVIDER=custom`, `LLM_BASE_URL`, `LLM_MODEL` e `LLM_API_KEY` de um provedor que hospede o modelo (com `LLM_PRESET=qwen-3.8-27b-uncensored`) e reinicie/reimplante. |
| `LLM_PRESET inválido` ao iniciar | Use um dos IDs da tabela de presets (`gemini-3.8-flash`, `qwen-3.8-27b-uncensored`). |
| Qwen configurado mas chat bloqueado ou com aviso de chave | Confira se `LLM_BASE_URL`, `LLM_MODEL` e `LLM_API_KEY` estão preenchidos e se `LLM_PROVIDER=custom`. |

## 11. O que falta e o que depende do Danilo

O DF Agent está construído e testado localmente. Para ele ficar online e executando no PC, o Danilo precisa:

1. **Decidir o provedor/modelo** e fornecer a chave (recomendado: Qwen sem filtro da Inferway com `LLM_API_KEY` e `MALIBU_API_KEY` como reserva; alternativa: Gemini).
2. **Escolher a hospedagem:** Render Free + Turso Free (recomendado para começar, sem cartão) **ou** uma VPS com Docker Compose + Caddy (pede cartão e, para HTTPS, um domínio).
3. **Criar as contas necessárias:** GitHub (para o repositório), Render e Turso (ou VPS + domínio). Nenhuma credencial está incluída no projeto.
4. **Definir `APP_PASSWORD` e `AGENT_TOKEN`** e cadastrá-los nas variáveis do servidor. Guardar o `AGENT_TOKEN` para o instalador.
5. **Fazer o deploy** seguindo a seção 6 e abrir o chat uma vez.
6. **Rodar o `instalar.bat` no PC Windows** com a URL pública e o `AGENT_TOKEN`, e confirmar que aparece **Agente online**. Essa etapa não pôde ser testada daqui.
7. **Testar de verdade:** conversar com o modelo real, pedir uma ação segura (listar arquivos), uma que exija confirmação (apagar um arquivo de teste) e conferir a tela Memória.

Detalhes de testes, limitações e pendências estão em [RELATORIO.md](RELATORIO.md).
