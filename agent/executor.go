package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	limiteLeitura           = 200_000
	limiteEscrita           = 200_000
	limiteSaidaPadrao       = 65_536
	limiteListagem          = 200
	limiteSaidaLista        = 12_000
	limiteAnexoPC           = 24 << 20
	timeoutComandoPadrao    = 120 * time.Second
	timeoutInstalacaoPadrao = 270 * time.Second
)

var (
	pacoteValido  = regexp.MustCompile(`^[A-Za-z0-9._@/+:=\-\[\]]+$`)
	erroForaPasta = errors.New("caminho fora da pasta de trabalho permitida")
)

type Executor struct {
	workspace         string
	timeoutComando    time.Duration
	timeoutInstalacao time.Duration
	limiteSaida       int
}

func novoExecutor(cfg *Config) (*Executor, error) {
	abs, err := filepath.Abs(cfg.PastaTrabalho)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, fmt.Errorf("não consegui criar a pasta de trabalho: %w", err)
	}
	canon, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return nil, fmt.Errorf("não consegui resolver a pasta de trabalho: %w", err)
	}
	info, err := os.Stat(canon)
	if err != nil || !info.IsDir() {
		return nil, fmt.Errorf("%s não é uma pasta válida", canon)
	}
	timeout := time.Duration(cfg.TempoLimiteComandoSegundos) * time.Second
	if timeout <= 0 {
		timeout = timeoutComandoPadrao
	}
	timeoutInst := time.Duration(cfg.TempoLimiteInstalacaoSegundos) * time.Second
	if timeoutInst <= 0 {
		timeoutInst = timeoutInstalacaoPadrao
	}
	limite := cfg.LimiteSaidaBytes
	if limite <= 0 {
		limite = limiteSaidaPadrao
	}
	return &Executor{
		workspace:         canon,
		timeoutComando:    timeout,
		timeoutInstalacao: timeoutInst,
		limiteSaida:       limite,
	}, nil
}

// bufferLimitado guarda até max bytes e conta o que foi descartado.
type bufferLimitado struct {
	mu         sync.Mutex
	buf        bytes.Buffer
	max        int
	descartado int
}

func (b *bufferLimitado) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	restante := b.max - b.buf.Len()
	if restante > 0 {
		if len(p) > restante {
			_, _ = b.buf.Write(p[:restante])
			b.descartado += len(p) - restante
		} else {
			_, _ = b.buf.Write(p)
		}
	} else {
		b.descartado += len(p)
	}
	return len(p), nil
}

func (b *bufferLimitado) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	texto := b.buf.String()
	if b.descartado > 0 {
		texto += fmt.Sprintf("\n[saída cortada: %d caracteres omitidos]", b.descartado)
	}
	return texto
}

func resumir(texto string, max int) string {
	limpo := strings.Join(strings.Fields(texto), " ")
	if len(limpo) <= max {
		return limpo
	}
	if max <= 1 {
		return limpo[:max]
	}
	return limpo[:max-1] + "…"
}

func truncar(texto string, max int) string {
	if len(texto) <= max {
		return texto
	}
	return texto[:max] + "\n[texto cortado]"
}

func executarComando(ctx context.Context, e *Executor, cmd Comando) (resultado Resultado) {
	defer func() {
		if r := recover(); r != nil {
			resultado = Resultado{OK: false, Erro: fmt.Sprintf("erro interno no agente: %v", r)}
		}
	}()
	saida, err := e.executarFerramenta(ctx, cmd.Ferramenta, cmd.Argumentos)
	if err != nil {
		return Resultado{OK: false, Saida: saida, Erro: err.Error()}
	}
	return Resultado{OK: true, Saida: saida}
}

func (e *Executor) executarFerramenta(ctx context.Context, ferramenta string, args map[string]json.RawMessage) (string, error) {
	if args == nil {
		args = map[string]json.RawMessage{}
	}
	switch ferramenta {
	case "executar_comando":
		return e.executarComandoPC(ctx, args)
	case "ler_arquivo":
		return e.lerArquivo(args)
	case "listar_arquivos":
		return e.listarArquivos(args)
	case "escrever_arquivo":
		return e.escreverArquivo(args)
	case "salvar_anexo":
		return e.salvarAnexo(args)
	case "apagar_arquivo":
		return e.apagarArquivo(args)
	case "instalar_pacote":
		return e.instalarPacote(ctx, args)
	default:
		return "", fmt.Errorf("ferramenta desconhecida pelo agente: %s", ferramenta)
	}
}

func textoArg(args map[string]json.RawMessage, nome string, obrigatorio bool) (string, error) {
	bruto, ok := args[nome]
	if !ok || len(bruto) == 0 || string(bruto) == "null" {
		if obrigatorio {
			return "", fmt.Errorf("o campo %q é obrigatório", nome)
		}
		return "", nil
	}
	var valor string
	if err := json.Unmarshal(bruto, &valor); err != nil {
		return "", fmt.Errorf("o campo %q precisa ser texto", nome)
	}
	return valor, nil
}

// dentro verifica se alvo está dentro de workspace (comparação sem diferenciar
// maiúsculas/minúsculas no Windows).
func (e *Executor) dentro(alvo string) bool {
	rel, err := filepath.Rel(e.workspace, alvo)
	if err != nil {
		return false
	}
	if runtime.GOOS == "windows" {
		rel = strings.ToLower(rel)
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) && !filepath.IsAbs(rel)
}

// resolver converte um caminho relativo em absoluto dentro da pasta de
// trabalho. Rejeita caminhos absolutos, "..", letras de unidade, links
// simbólicos e qualquer coisa que saia da pasta permitida.
func (e *Executor) resolver(caminho string, permitirRaiz bool) (string, error) {
	caminho = strings.TrimSpace(caminho)
	if strings.ContainsRune(caminho, '\x00') {
		return "", errors.New("caminho inválido")
	}
	if caminho == "" {
		caminho = "."
	}
	if runtime.GOOS == "windows" && strings.Contains(caminho, ":") {
		return "", errors.New("use um caminho relativo à pasta de trabalho, sem letra de unidade")
	}
	if filepath.IsAbs(caminho) || filepath.VolumeName(caminho) != "" || strings.HasPrefix(caminho, "/") || strings.HasPrefix(caminho, "\\") {
		return "", errors.New("use um caminho relativo à pasta de trabalho")
	}
	limpo := filepath.Clean(caminho)
	if limpo == ".." || strings.HasPrefix(limpo, ".."+string(os.PathSeparator)) {
		return "", erroForaPasta
	}
	alvo := filepath.Join(e.workspace, limpo)
	if !e.dentro(alvo) {
		return "", erroForaPasta
	}
	if alvo == e.workspace {
		if permitirRaiz {
			return alvo, nil
		}
		return "", errors.New("esse caminho é a pasta de trabalho inteira, não um arquivo")
	}

	atual := e.workspace
	for _, parte := range strings.Split(limpo, string(os.PathSeparator)) {
		if parte == "" || parte == "." {
			continue
		}
		atual = filepath.Join(atual, parte)
		info, err := os.Lstat(atual)
		if err != nil {
			if os.IsNotExist(err) {
				break
			}
			return "", fmt.Errorf("não consegui acessar %q: %w", limpo, err)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("o caminho contém um link simbólico; isso não é permitido por segurança")
		}
	}
	return alvo, nil
}

func (e *Executor) listarArquivos(args map[string]json.RawMessage) (string, error) {
	caminho, err := textoArg(args, "caminho", false)
	if err != nil {
		return "", err
	}
	caminho = strings.TrimSpace(caminho)
	if caminho == "" {
		caminho = "."
	}
	if len(caminho) > 500 {
		return "", errors.New("caminho muito longo")
	}
	alvo, err := e.resolver(caminho, true)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(alvo)
	if err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("a pasta %q não existe na pasta de trabalho", caminho)
		}
		return "", fmt.Errorf("não consegui acessar %q: %w", caminho, err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%q é um arquivo, não uma pasta", caminho)
	}
	entradas, err := os.ReadDir(alvo)
	if err != nil {
		return "", fmt.Errorf("não consegui listar %q: %w", caminho, err)
	}
	if len(entradas) == 0 {
		return fmt.Sprintf("A pasta %q está vazia.", caminho), nil
	}
	linhas := []string{fmt.Sprintf("Conteúdo de %q (%d item(ns)):", caminho, len(entradas))}
	for i, entrada := range entradas {
		if i >= limiteListagem {
			linhas = append(linhas, fmt.Sprintf("... e mais %d item(ns) (limite de %d).", len(entradas)-limiteListagem, limiteListagem))
			break
		}
		nome := entrada.Name()
		tipo := entrada.Type()
		switch {
		case tipo&os.ModeSymlink != 0:
			linhas = append(linhas, fmt.Sprintf("[link] %s (links não são acessíveis pelo agente)", nome))
		case entrada.IsDir():
			linhas = append(linhas, fmt.Sprintf("[pasta] %s/", nome))
		default:
			tamanho := int64(0)
			if infoEntrada, err := entrada.Info(); err == nil {
				tamanho = infoEntrada.Size()
			}
			linhas = append(linhas, fmt.Sprintf("[arquivo] %s (%d bytes)", nome, tamanho))
		}
	}
	return truncar(strings.Join(linhas, "\n"), limiteSaidaLista), nil
}

func (e *Executor) lerArquivo(args map[string]json.RawMessage) (string, error) {
	caminho, err := textoArg(args, "caminho", true)
	if err != nil {
		return "", err
	}
	caminho = strings.TrimSpace(caminho)
	if caminho == "" {
		return "", errors.New("o campo \"caminho\" não pode ficar vazio")
	}
	if len(caminho) > 500 {
		return "", errors.New("caminho muito longo")
	}
	alvo, err := e.resolver(caminho, false)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(alvo)
	if err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("o arquivo %q não existe na pasta de trabalho", caminho)
		}
		return "", fmt.Errorf("não consegui acessar %q: %w", caminho, err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("%q é uma pasta, não um arquivo", caminho)
	}
	if info.Size() > limiteLeitura {
		return "", fmt.Errorf("o arquivo %q tem %d bytes; o limite de leitura é de %d bytes", caminho, info.Size(), limiteLeitura)
	}
	dados, err := os.ReadFile(alvo)
	if err != nil {
		return "", fmt.Errorf("não consegui ler %q: %w", caminho, err)
	}
	if bytes.IndexByte(dados, 0) >= 0 {
		return "", fmt.Errorf("o arquivo %q parece ser binário e não pode ser lido como texto", caminho)
	}
	if len(dados) == 0 {
		return fmt.Sprintf("(o arquivo %q está vazio)", caminho), nil
	}
	return string(dados), nil
}

func (e *Executor) escreverArquivo(args map[string]json.RawMessage) (string, error) {
	caminho, err := textoArg(args, "caminho", true)
	if err != nil {
		return "", err
	}
	caminho = strings.TrimSpace(caminho)
	if caminho == "" {
		return "", errors.New("o campo \"caminho\" não pode ficar vazio")
	}
	if len(caminho) > 500 {
		return "", errors.New("caminho muito longo")
	}
	bruto, ok := args["conteudo"]
	if !ok || len(bruto) == 0 {
		return "", errors.New("o campo \"conteudo\" é obrigatório")
	}
	var conteudo string
	if err := json.Unmarshal(bruto, &conteudo); err != nil {
		return "", errors.New("o campo \"conteudo\" precisa ser texto")
	}
	if len(conteudo) > limiteEscrita {
		return "", fmt.Errorf("conteúdo grande demais (%d bytes); o limite é de %d bytes", len(conteudo), limiteEscrita)
	}
	alvo, err := e.resolver(caminho, false)
	if err != nil {
		return "", err
	}
	if info, err := os.Stat(alvo); err == nil && info.IsDir() {
		return "", fmt.Errorf("%q é uma pasta; não posso sobrescrevê-la com um arquivo", caminho)
	}
	if err := os.MkdirAll(filepath.Dir(alvo), 0o755); err != nil {
		return "", fmt.Errorf("não consegui criar as pastas de %q: %w", caminho, err)
	}
	if err := os.WriteFile(alvo, []byte(conteudo), 0o644); err != nil {
		return "", fmt.Errorf("não consegui escrever %q: %w", caminho, err)
	}
	// Confere de verdade que o arquivo existe no caminho certo depois de salvar.
	info, err := os.Stat(alvo)
	if err != nil || info.IsDir() || info.Size() != int64(len(conteudo)) {
		return "", fmt.Errorf("o arquivo %q não foi confirmado em %s depois de salvar", caminho, alvo)
	}
	return fmt.Sprintf("Arquivo salvo e confirmado: %s (%d bytes) em %s.", caminho, len(conteudo), alvo), nil
}

// salvarAnexo grava um anexo recebido do chat (PDF, imagem, vídeo ou texto)
// em anexos/<nome> dentro da pasta de trabalho. O conteúdo vem em base64
// porque pode ser binário. So escreve dentro da pasta permitida.
func (e *Executor) salvarAnexo(args map[string]json.RawMessage) (string, error) {
	nome, err := textoArg(args, "nome", true)
	if err != nil {
		return "", err
	}
	nome = strings.TrimSpace(nome)
	if nome == "" || len(nome) > 200 || nome == "." || nome == ".." || strings.ContainsAny(nome, "/\\\x00") {
		return "", errors.New("nome de anexo inválido")
	}
	bruto, err := textoArg(args, "conteudoBase64", true)
	if err != nil {
		return "", err
	}
	if len(bruto) > limiteAnexoPC*2 {
		return "", errors.New("anexo grande demais para o agente do PC")
	}
	dados, err := base64.StdEncoding.DecodeString(bruto)
	if err != nil {
		return "", errors.New("conteúdo do anexo inválido (base64)")
	}
	if len(dados) > limiteAnexoPC {
		return "", fmt.Errorf("anexo grande demais (%d bytes); o limite no agente é de %d bytes", len(dados), limiteAnexoPC)
	}
	alvo, err := e.resolver(filepath.Join("anexos", nome), false)
	if err != nil {
		return "", err
	}
	if info, err := os.Stat(alvo); err == nil && info.IsDir() {
		return "", fmt.Errorf("%q é uma pasta; não posso gravar o anexo por cima dela", nome)
	}
	if err := os.MkdirAll(filepath.Dir(alvo), 0o755); err != nil {
		return "", fmt.Errorf("não consegui criar a pasta de anexos: %w", err)
	}
	if err := os.WriteFile(alvo, dados, 0o644); err != nil {
		return "", fmt.Errorf("não consegui salvar o anexo %q: %w", nome, err)
	}
	return fmt.Sprintf("Anexo salvo no PC: anexos/%s (%d bytes).", nome, len(dados)), nil
}

func (e *Executor) apagarArquivo(args map[string]json.RawMessage) (string, error) {
	caminho, err := textoArg(args, "caminho", true)
	if err != nil {
		return "", err
	}
	caminho = strings.TrimSpace(caminho)
	if caminho == "" {
		return "", errors.New("o campo \"caminho\" não pode ficar vazio")
	}
	if len(caminho) > 500 {
		return "", errors.New("caminho muito longo")
	}
	alvo, err := e.resolver(caminho, false)
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(alvo)
	if err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("o arquivo %q não existe na pasta de trabalho", caminho)
		}
		return "", fmt.Errorf("não consegui acessar %q: %w", caminho, err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("%q é uma pasta; o agente só apaga arquivos", caminho)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("não apago links simbólicos")
	}
	if err := os.Remove(alvo); err != nil {
		return "", fmt.Errorf("não consegui apagar %q: %w", caminho, err)
	}
	return fmt.Sprintf("Arquivo apagado: %s.", caminho), nil
}

func (e *Executor) executarComandoPC(ctx context.Context, args map[string]json.RawMessage) (string, error) {
	comando, err := textoArg(args, "comando", true)
	if err != nil {
		return "", err
	}
	comando = strings.TrimSpace(comando)
	if comando == "" {
		return "", errors.New("o campo \"comando\" não pode ficar vazio")
	}
	if len(comando) > 8000 {
		return "", errors.New("comando grande demais (limite de 8.000 caracteres)")
	}
	timeout := e.timeoutComando
	if bruto, ok := args["timeoutSegundos"]; ok {
		var segundos int
		if json.Unmarshal(bruto, &segundos) == nil && segundos > 0 {
			timeout = time.Duration(segundos) * time.Second
			// O teto configurado no agente (DFAGENT_COMMAND_TIMEOUT_SECONDS)
			// sempre vale, mesmo que o pedido peça mais tempo.
			if timeout > e.timeoutComando {
				timeout = e.timeoutComando
			}
		}
	}
	programa, argumentos := shellParaScript(comando)
	saida, codigo, err := e.executarProcesso(ctx, programa, argumentos, timeout)
	if err != nil {
		return "", err
	}
	if codigo != 0 {
		aviso := fmt.Sprintf("[comando terminou com código de saída %d]", codigo)
		corpo := truncar(saida, e.limiteSaida+200)
		if strings.TrimSpace(saida) == "" {
			return aviso, fmt.Errorf("comando terminou com código de saída %d", codigo)
		}
		return strings.TrimRight(corpo, "\r\n") + "\n" + aviso, fmt.Errorf("comando terminou com código de saída %d", codigo)
	}
	if strings.TrimSpace(saida) == "" {
		return "(comando concluído sem saída)", nil
	}
	return truncar(saida, e.limiteSaida+200), nil
}

type candidatoInstalacao struct {
	nome string
	args []string
}

func (e *Executor) instalarPacote(ctx context.Context, args map[string]json.RawMessage) (string, error) {
	gerenciador, err := textoArg(args, "gerenciador", true)
	if err != nil {
		return "", err
	}
	pacote, err := textoArg(args, "pacote", true)
	if err != nil {
		return "", err
	}
	gerenciador = strings.ToLower(strings.TrimSpace(gerenciador))
	pacote = strings.TrimSpace(pacote)
	if len(pacote) == 0 || len(pacote) > 200 || !pacoteValido.MatchString(pacote) {
		return "", errors.New("nome de pacote inválido")
	}

	var candidatos []candidatoInstalacao
	switch gerenciador {
	case "winget":
		candidatos = []candidatoInstalacao{{
			nome: "winget",
			args: []string{"install", "--id", pacote, "--exact", "--accept-package-agreements", "--accept-source-agreements", "--silent"},
		}}
	case "choco":
		candidatos = []candidatoInstalacao{{nome: "choco", args: []string{"install", pacote, "-y"}}}
	case "npm":
		candidatos = []candidatoInstalacao{{nome: "npm", args: []string{"install", "-g", pacote}}}
	case "pip":
		if runtime.GOOS == "windows" {
			candidatos = []candidatoInstalacao{
				{nome: "python", args: []string{"-m", "pip", "install", "--user", pacote}},
				{nome: "py", args: []string{"-m", "pip", "install", "--user", pacote}},
			}
		} else {
			candidatos = []candidatoInstalacao{
				{nome: "python3", args: []string{"-m", "pip", "install", "--user", pacote}},
				{nome: "python", args: []string{"-m", "pip", "install", "--user", pacote}},
			}
		}
	default:
		return "", fmt.Errorf("gerenciador inválido: %s (use winget, pip, npm ou choco)", gerenciador)
	}

	var saida string
	var codigo int
	var ultimoErro error
	for i, candidato := range candidatos {
		saida, codigo, err = e.executarProcesso(ctx, candidato.nome, candidato.args, e.timeoutInstalacao)
		if err != nil {
			ultimoErro = err
			if errors.Is(err, exec.ErrNotFound) && i+1 < len(candidatos) {
				continue
			}
			return "", fmt.Errorf("não consegui executar %s: %w", candidato.nome, err)
		}
		ultimoErro = nil
		break
	}
	if ultimoErro != nil {
		return "", fmt.Errorf("não consegui executar o instalador: %w", ultimoErro)
	}
	if codigo != 0 {
		detalhe := resumir(saida, 2500)
		if detalhe == "" {
			detalhe = "sem saída"
		}
		return "", fmt.Errorf("%s terminou com código %d ao instalar %q. Saída: %s", gerenciador, codigo, pacote, detalhe)
	}
	if strings.TrimSpace(saida) == "" {
		return fmt.Sprintf("Pacote %q instalado com %s.", pacote, gerenciador), nil
	}
	return truncar(saida, e.limiteSaida+200), nil
}

func resumoParcial(saida string) string {
	texto := strings.TrimSpace(saida)
	if texto == "" {
		return ""
	}
	return "\nSaída parcial antes de parar:\n" + truncar(texto, 1500)
}

func (e *Executor) executarProcesso(ctx context.Context, nome string, args []string, timeout time.Duration) (string, int, error) {
	if timeout <= 0 {
		timeout = e.timeoutComando
	}
	if timeout <= 0 {
		timeout = timeoutComandoPadrao
	}
	limite := e.limiteSaida
	if limite <= 0 {
		limite = limiteSaidaPadrao
	}
	ctxCmd, cancelar := context.WithTimeout(ctx, timeout)
	defer cancelar()

	cmd := exec.CommandContext(ctxCmd, nome, args...)
	cmd.Dir = e.workspace
	prepararProcesso(cmd)
	buf := &bufferLimitado{max: limite}
	cmd.Stdout = buf
	cmd.Stderr = buf
	cmd.WaitDelay = 5 * time.Second

	err := cmd.Run()
	saida := buf.String()

	if ctxCmd.Err() == context.DeadlineExceeded {
		return saida, -1, fmt.Errorf("tempo limite de %s esgotado; o processo foi encerrado pelo agente%s", timeout, resumoParcial(saida))
	}
	if ctxCmd.Err() == context.Canceled {
		return saida, -1, fmt.Errorf("comando cancelado (a pedido do chat ou porque o agente está encerrando); o processo foi encerrado%s", resumoParcial(saida))
	}
	if ctx.Err() != nil {
		return saida, -1, errors.New("execução cancelada porque o agente está encerrando")
	}
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return saida, exitErr.ExitCode(), nil
		}
		return saida, -1, fmt.Errorf("não consegui iniciar o comando: %w", err)
	}
	return saida, 0, nil
}
