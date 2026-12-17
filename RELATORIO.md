# Relatório de entrega — DF Agent

Data: 16 de dezembro de 2026
Projeto: DF Agent (assistente pessoal de IA com memória e execução no PC)
Pasta: repositório Git local, branch `freebuff/1589647f8f6bc8a72f232d95`

## 1. Resumo

O DF Agent foi construído do zero neste projeto: servidor Node.js com chat web responsivo, login, memória persistente, camada de modelo configurável, ferramentas com confirmação, agente Windows em Go com instalador e arquivos de deploy. O servidor, o protocolo e o agente real (compilado para Linux) foram testados aqui, e a interface foi validada no navegador com um agente real conectado.

O que ainda depende do Danilo: a chave real do modelo, as contas de hospedagem/banco, o deploy, o push do repositório e a instalação do `DFAgent.exe` no Windows. Nada disso pôde ser executado nesta VM Linux, e nenhuma credencial foi inventada ou incluída no projeto.

## 2. O que foi entregue

| Parte | Arquivos principais | Situação |
| --- | --- | --- |
| Servidor HTTP e API | `src/server.js`, `src/start.js`, `src/config.js` | Pronto |
| Banco (SQLite local e Turso/libSQL) | `src/db.js` | Pronto |
| Modelo (OpenRouter, Groq, Gemini, custom, mock) | `src/llm.js`, `src/prompts.js` | Pronto |
| Ferramentas, validação e risco | `src/tools.js`, `src/chat.js`, `src/search.js`, `src/github.js` | Pronto |
| Comunicação servidor-agente | `src/agent-hub.js` | Pronto |
| Interface web | `public/index.html`, `public/app.js`, `public/estilos.css`, `public/markdown.js` | Pronto |
| Agente Go (Windows e Linux) | `agent/*.go` | Pronto |
| Instalador Windows | `agent/instalar.bat`, `agent/instalar.ps1`, `agent/desinstalar.*`, `agent/LEIA-ME.txt` | Pronto, não executado no Windows |
| Pacote Windows | `dist/DFAgent-windows.zip` (3,0 MB, 6 arquivos) | Pronto |
| Executável Windows | `agent/DFAgent.exe` (PE32+ GUI x86-64, 7,1 MB) | Compilado |
| Testes | `tests/api.test.js`, `tests/agente.test.js`, `tests/libsql.test.js`, `tests/unidades.test.js`, `tests/e2e-agente-real.mjs` | 11/11 passando + E2E OK |
| Deploy | `Dockerfile`, `docker-compose.yml`, `render.yaml`, `deploy.sh`, `.dockerignore` | Criados, não executados |
| Documentação | `README.md`, `RELATORIO.md`, `.env.example`, `docs/capturas/` | Pronto |

## 3. O que foi testado e passou

### 3.1. Testes automatizados (`npm test`)

Comando: `npm test` (`node --test --test-concurrency=1 tests/*.test.js`).
Resultado em 16/12/2026: **11 testes, 11 passaram, 0 falhas**, saída 0.

Cobrem:

- Protocolo servidor-agente com agente simulado: ação segura executa sozinha; apagar, instalar, desligar e comando perigoso só são enviados depois de **Confirmar**; **Recusar** não envia nada; falha de instalação é reportada; agente offline é tratado.
- Configuração padrão usa OpenRouter Free e exige `APP_PASSWORD` e `AGENT_TOKEN` fortes.
- Login, sessão em cookie, logout, proteção CSRF por `Origin` (incluindo `PUBLIC_ORIGIN`), bloqueio de rotas sem autenticação e bloqueio após 8 tentativas erradas.
- Chat salva memória via ferramenta, a memória entra numa conversa nova e pode ser vista e apagada.
- Resumo automático a cada 6 mensagens vira memória do tipo `resumo` e é removido junto com a conversa, enquanto fatos/preferências permanecem.
- Erros do provedor (429/5xx) viram mensagens claras em PT-BR e não derrubam o servidor.
- O mesmo fluxo funciona no backend libSQL (`file:`), o mesmo driver usado pelo Turso.
- Markdown do chat escapa HTML e só permite links `http`/`https`.
- Classificador de risco e validação de argumentos das ferramentas.

### 3.2. Agente real no Linux contra o servidor

Comando: `DF_AGENT_BIN=agent/bin/df-agent-linux node tests/e2e-agente-real.mjs`.
Resultado: **`E2E do agente real: OK`** (saída 0).

O binário Go real foi iniciado contra um servidor temporário e executou: escrever arquivo, ler arquivo, listar pasta, rodar comando, bloquear leitura com `..` para fora da pasta, bloquear leitura por link simbólico, apagar arquivo somente depois da confirmação e reportar erro ao tentar apagar arquivo inexistente. O log do agente confirmou cada comando.

### 3.3. Interface no navegador

Ambiente: preview HTTPS da VM, servidor local em modo `mock` (`LLM_PROVIDER=mock`) e o agente Go real compilado para Linux conectado à pasta `/tmp/df-demo-workspace`. Navegador Chromium controlado por Playwright.

Fluxo verificado de ponta a ponta:

- **Login:** tela de senha, login com `APP_PASSWORD`, sessão mantida, logout.
- **Status:** topo e rodapé mostram `Agente online` / `PC conectado`; o agente aparece online após o long-poll.
- **Memória via chat:** "lembre que eu prefiro respostas curtas e diretas" gerou a memória de preferência e o contador foi para 1; o resumo automático entrou como segunda memória quando a conversa chegou a 6 mensagens.
- **Ferramenta segura:** "liste os arquivos" listou `notas.txt` e `ola.txt` da pasta real; "crie o arquivo teste.txt com conteúdo de teste" criou o arquivo de verdade sem confirmação.
- **Confirmação:** "apague o arquivo ola.txt" mostrou o card de confirmação e **não** alterou o arquivo antes do clique; depois de **Confirmar**, o agente apagou o arquivo e o card passou para `EXECUTADA` com o resultado.
- **Recusa:** "apague o arquivo teste.txt" foi recusado em **Recusar**; o arquivo continuou existindo e o log do agente não registrou nenhum comando de exclusão.
- **Tela Memória:** exibiu preferência e resumo; o botão Apagar abriu o modal próprio de confirmação; a confirmação removeu o item e atualizou o contador; o formulário adicionou uma preferência manualmente.
- **Conversas:** criação de nova conversa ("oi"), troca para a conversa antiga pelo histórico, exclusão da conversa "oi" com modal próprio, retorno automático à conversa restante e remoção do resumo da conversa excluída.
- **Layout:** desktop 1280×800 e celular 390×844; menu lateral vira gaveta com botão ☰; sem rolagem horizontal (`scrollWidth` igual a 390 no celular); mensagens, cards e composer sem cortes.

### 3.4. Serviços externos (testes diretos nos módulos)

- `pesquisarWeb('Node.js 24 release')`: retornou resultados reais via Bing RSS, sem chave.
- `consultarGitHub`: `info`, `arquivos`, `ler_arquivo` e `issues` em `nodejs/node` (público, sem token) retornaram dados reais.
- DuckDuckGo HTML foi bloqueado por anomalia neste IP; o código usa Bing RSS como fonte padrão e DuckDuckGo Instant Answer apenas como alternativa. Tavily é opcional via `TAVILY_API_KEY`.

### 3.5. Compilação e empacotamento

- `go vet ./...` sem erros.
- `agent/DFAgent.exe`: PE32+ executável GUI x86-64 para Windows, 7,1 MB.
- `agent/bin/df-agent-linux`: binário Linux x86-64, 6,9 MB.
- `dist/DFAgent-windows.zip`: 3,0 MB, contém `DFAgent.exe`, `instalar.bat`, `instalar.ps1`, `desinstalar.bat`, `desinstalar.ps1`, `LEIA-ME.txt`.
- Scripts `.bat`/`.ps1` em ASCII puro com quebras CRLF; sintaxe dos dois `.ps1` validada com o parser do PowerShell 7.7.1.
- Nenhum segredo está em arquivos versionáveis: a busca pela senha/token locais encontrou só o `.env`, que é ignorado pelo Git. As chaves falsas dos testes são literais de teste.

## 4. O que não foi testado

| Item | Motivo | Como validar depois |
| --- | --- | --- |
| Execução do `instalar.bat` no Windows | VM é Linux | Rodar no PC do Danilo e conferir atalhos, pasta Inicializar e log |
| `DFAgent.exe` em si no Windows (PowerShell 5.1, UAC, `winget`, SmartScreen) | VM é Linux | Testar "liste os arquivos", instalar um pacote pequeno e apagar um arquivo de teste |
| Chamadas reais aos modelos (OpenRouter, Groq, Gemini) | Nenhuma chave real foi fornecida | Configurar `LLM_API_KEY` e conversar; ver o painel do provedor em caso de 429 |
| Turso na nuvem | Sem conta/token do Danilo | Criar banco, configurar `TURSO_DATABASE_URL` e `TURSO_AUTH_TOKEN`, conversar, reiniciar o serviço e ver se a memória permanece |
| Deploy no Render | Sem conta Render/GitHub remoto | Seguir a seção 6 do README e abrir `/api/health` |
| `docker build`, `docker compose` e VPS com Caddy | Docker não está disponível nesta VM | Na VPS, rodar `./deploy.sh` e conferir `https://seu-dominio/api/health` |
| Celular físico | Só houve emulação de viewport 390×844 no Chromium | Abrir no celular do Danilo |
| Login em HTTPS real de produção (cookie `Secure`) | Sem deploy real | Abrir a URL do Render/VPS em HTTPS e conferir se a sessão permanece após recarregar |

## 5. Decisões tomadas

- **Servidor:** Node.js 24 ESM, `node:http`, `node:sqlite` local e `@libsql/client` como única dependência, usada só para Turso/libSQL. Frontend em HTML/CSS/JS puro, sem build.
- **Modelo padrão:** OpenRouter Free, `LLM_PROVIDER=openrouter` e `LLM_MODEL=openrouter/free`. Alternativas prontas: `groq` (`openai/gpt-oss-120b`), `gemini` (`gemini-3.8-flash`), `custom` (qualquer API compatível com OpenAI) e `mock`.
- **Sem modelo local:** nada de Ollama; o PC não carrega modelo.
- **Comunicação agente-servidor:** HTTP long-poll autenticado por `Authorization: Bearer AGENT_TOKEN`, sem WebSocket. O servidor é a única parte que inicia comandos; o agente só responde ao que recebe.
- **Confirmação:** o servidor classifica o risco antes de enfileirar. Ações que exigem confirmação ficam pendentes até o clique em **Confirmar**; nada é enviado ao PC antes disso. A recusa devolve o evento ao modelo sem executar nada.
- **Pasta de trabalho:** o agente só aceita caminhos relativos dentro da pasta escolhida; bloqueia `..`, caminhos absolutos, letras de unidade, `:`, links simbólicos e nomes de controle.
- **Memória:** tipos `fato`, `preferencia`, `decisao` e `resumo`; o resumo é gerado a cada `SUMMARY_EVERY` mensagens (padrão 6); o assistente tem ferramenta para salvar memórias, mas não para apagar; apagar é ato do Danilo na tela própria.
- **Hospedagem recomendada:** Render Free (Docker, sem cartão) + Turso Free para persistência, porque o disco do Render free é efêmero. Alternativa: VPS com `docker compose` + Caddy para HTTPS, com volume local.
- **Segurança do app:** senha única (`APP_PASSWORD`), cookie `HttpOnly`/`SameSite=Lax`/`Secure` atrás de HTTPS, checagem de `Origin` em métodos que mudam estado, limite de tamanho de corpo e bloqueio de tentativas de login. `PUBLIC_ORIGIN` existe só para túneis/previews que reescrevem o cabeçalho `Host`; no Render/Caddy não é necessário.
- **"Sem censura":** o prompt pede respostas diretas e técnicas em desenvolvimento e segurança, incluindo pentest e scripts para ambiente próprio/autorizado, e recusa ataques a terceiros. Os filtros do provedor não são burlados e limites de conteúdo são explicados no README.
- **Interface:** confirmações de exclusão de conversa e de memória usam modal próprio, não `window.confirm`, para funcionar também dentro de previews/iframes.

## 6. O que o Danilo precisa decidir ou fornecer

1. **Provedor do modelo e chave.** Decidir entre OpenRouter Free (recomendado; `LLM_API_KEY` de <https://openrouter.ai/keys>), Groq ou Gemini. Sem chave real, o chat só funciona em modo demonstração.
2. **Hospedagem.** Escolher Render Free + Turso Free (recomendado para começar: sem cartão, mas dorme após 15 min e precisa do Turso para memória permanente) ou VPS com Docker + Caddy (sempre ligado, mas pede cartão/domínio e configuração de DNS).
3. **Contas e credenciais.** Criar as contas: GitHub (para o repositório), Render e Turso, ou VPS + domínio. Gerar senha e token fortes para `APP_PASSWORD` e `AGENT_TOKEN`; nenhuma credencial está no projeto.
4. **Enviar o código ao GitHub.** O repositório local não tem remoto. Criar um repositório (privado de preferência) e rodar:
   ```bash
   git remote add origin https://github.com/SEU_USUARIO/df-agent.git
   git push -u origin HEAD:main
   ```
5. **Fazer o deploy.** Seguir a seção 6 do `README.md` (Render Blueprint com `render.yaml` e Turso, ou VPS com `./deploy.sh` e Caddy). Conferir `https://sua-url/api/health` e fazer login.
6. **Instalar o agente no PC Windows.** Extrair `dist/DFAgent-windows.zip`, clicar duas vezes em `instalar.bat`, informar a URL pública e o `AGENT_TOKEN`, escolher a pasta de trabalho. Isso não foi possível testar aqui.
7. **Validar de verdade.** Conversar com o modelo real, pedir "liste os arquivos", testar uma ação com confirmação (apagar um arquivo de teste), recusar outra e conferir a tela Memória.

## 7. Limitações e riscos conhecidos

- O classificador de risco é uma heurística por expressões regulares. Ele marca muitos comandos destrutivos, mas não é uma barreira completa: um script Python ou um comando fora da lista executa sem confirmação. As travas reais são o token, a pasta restrita, o usuário comum do Windows e a revisão dos cards.
- O agente Windows não foi executado nesta VM. O instalador foi escrito para não exigir administrador, mas `winget` pode pedir elevação ou abrir a interface do próprio instalador; nesse caso o agente reporta o que recebeu.
- O executável não é assinado; o SmartScreen pode pedir "Mais informações → Executar assim mesmo".
- No Render free, o serviço dorme sem tráfego e acorda em cerca de 1 minuto; o agente reconecta sozinho. Sem Turso, os dados do plano free são perdidos ao dormir ou reimplantar.
- O app tem um único usuário e não tem recuperação de senha nem segundo fator. Para exposição pública, recomenda-se senha longa e, se quiser mais proteção, Cloudflare Access ou VPN.
- O modo `mock` é apenas demonstração: não conversa de verdade nem resume de forma inteligente.
- Modo tarefa completa: o prompt pede plano curto, execução passo a passo, teste e correção de erros até o fim; o limite de passos é `CHAT_MAX_STEPS` (padrão 60, até 500), substituindo o antigo limite fixo de 8. Ações destrutivas continuam pedindo confirmação e a tarefa retoma depois da decisão.
- O contexto usado por conversa é limitado por variáveis de ambiente: `CHAT_HISTORY_LIMIT` (padrão 20 mensagens), `CHAT_MESSAGE_MAX_CHARS` (padrão 4.000 caracteres por mensagem), `CHAT_CONTEXT_MAX_CHARS` (padrão 24.000 caracteres no total), `CHAT_MAX_TOKENS` (padrão 1.024 tokens de resposta) e cerca de 12.000 caracteres de memória; mensagens antigas fora da janela são resumidas e resumos gastam chamadas extras de modelo, que contam nos limites gratuitos.
- A busca web padrão depende do Bing RSS, que pode mudar ou bloquear requisições; Tavily é a alternativa com chave.
- O nome "DF Agent" é provisório e pode ser alterado.

## 8. Capturas da interface

Todas foram feitas no preview local com o modo demonstração e o agente real em Linux.

| Login | Chat |
| --- | --- |
| ![Tela de login](docs/capturas/login.png) | ![Chat com nova conversa](docs/capturas/chat.png) |

| Confirmação de ação destrutiva | Ação executada |
| --- | --- |
| ![Card de confirmação](docs/capturas/confirmacao.png) | ![Card de ação executada](docs/capturas/acao-executada.png) |

| Tela de memória | Modal de confirmação |
| --- | --- |
| ![Tela de memória](docs/capturas/memoria.png) | ![Modal de confirmação](docs/capturas/modal-confirmacao.png) |

| Celular: chat | Celular: memória |
| --- | --- |
| ![Chat no celular](docs/capturas/mobile-chat.png) | ![Memória no celular](docs/capturas/mobile-memoria.png) |

## 9. Conclusão

O DF Agent está construído, documentado e testado no que é possível testar fora do Windows e sem contas externas. Para colocá-lo online e executando no PC, o Danilo precisa fornecer a chave do modelo, escolher e criar a hospedagem (Render + Turso ou VPS), configurar `APP_PASSWORD` e `AGENT_TOKEN`, fazer o deploy e rodar o `instalar.bat` no PC Windows.
