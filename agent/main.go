package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"time"
)

const versaoAgente = "1.0.0"

const (
	intervaloMinimoReconexao = 1 * time.Second
	intervaloMaximoReconexao = 30 * time.Second
	limiteRespostaHTTP       = 2 << 20
)

var idValido = regexp.MustCompile(`^[A-Za-z0-9_.:-]{3,80}$`)

type Config struct {
	ServidorURL                string `json:"servidorUrl"`
	Token                      string `json:"token"`
	AgentID                    string `json:"agentId"`
	PastaTrabalho              string `json:"pastaTrabalho"`
	Nome                       string `json:"nome,omitempty"`
	ArquivoLog                 string `json:"arquivoLog,omitempty"`
	TempoLimiteComandoSegundos int    `json:"tempoLimiteComandoSegundos,omitempty"`
}

type Comando struct {
	Tipo       string                     `json:"tipo"`
	ID         string                     `json:"id"`
	Ferramenta string                     `json:"ferramenta"`
	Argumentos map[string]json.RawMessage `json:"argumentos"`
}

type Resultado struct {
	AgentID string `json:"agentId"`
	ID      string `json:"id"`
	OK      bool   `json:"ok"`
	Saida   string `json:"saida"`
	Erro    string `json:"erro"`
}

type dadosPoll struct {
	AgentID   string `json:"agentId"`
	Hostname  string `json:"hostname"`
	Workspace string `json:"workspace"`
	Versao    string `json:"versao"`
	SO        string `json:"so"`
}

func main() {
	flagConfig := flag.String("config", "", "caminho do config.json do agente")
	flagVersao := flag.Bool("version", false, "mostra a versão e sai")
	flag.Parse()

	if *flagVersao {
		fmt.Printf("DF Agent agente %s\n", versaoAgente)
		return
	}

	caminhoConfig, err := resolverCaminhoConfig(*flagConfig)
	if err != nil {
		fmt.Fprintf(os.Stderr, "DF Agent: %v\n", err)
		os.Exit(1)
	}
	cfg, err := carregarConfig(caminhoConfig)
	if err != nil {
		fmt.Fprintf(os.Stderr, "DF Agent: configuração inválida: %v\n", err)
		os.Exit(1)
	}
	logger, fecharLog, err := criarLogger(cfg, caminhoConfig)
	if err != nil {
		fmt.Fprintf(os.Stderr, "DF Agent: não consegui abrir o log: %v\n", err)
		os.Exit(1)
	}
	defer fecharLog()

	liberado, err := travarInstancia()
	if err != nil {
		logger.Printf("Aviso: não consegui verificar instância única: %v", err)
	}
	if !liberado {
		logger.Printf("O DF Agent já está em execução nesta sessão do Windows. Encerrando esta cópia.")
		return
	}

	logger.Printf("Agente %s iniciado | id=%s | servidor=%s | pasta=%s", versaoAgente, cfg.AgentID, cfg.ServidorURL, cfg.PastaTrabalho)

	ctx, cancelar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancelar()

	executor, err := novoExecutor(cfg)
	if err != nil {
		logger.Printf("ERRO ao preparar a pasta de trabalho: %v", err)
		return
	}
	executarLoop(ctx, cfg, executor, logger)
	logger.Printf("DF Agent encerrado.")
}

func resolverCaminhoConfig(informado string) (string, error) {
	if strings.TrimSpace(informado) != "" {
		abs, err := filepath.Abs(informado)
		if err != nil {
			return "", err
		}
		if _, err := os.Stat(abs); err != nil {
			return "", fmt.Errorf("config.json não encontrado em %s", abs)
		}
		return abs, nil
	}
	var candidatos []string
	if exe, err := os.Executable(); err == nil {
		candidatos = append(candidatos, filepath.Join(filepath.Dir(exe), "config.json"))
	}
	if runtime.GOOS == "windows" {
		if base := os.Getenv("LOCALAPPDATA"); base != "" {
			candidatos = append(candidatos, filepath.Join(base, "DFAgent", "config.json"))
		}
	} else {
		if casa, err := os.UserHomeDir(); err == nil {
			candidatos = append(candidatos, filepath.Join(casa, ".config", "df-agent", "config.json"))
		}
	}
	for _, c := range candidatos {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c, nil
		}
	}
	return "", fmt.Errorf("config.json não encontrado. Rode o instalar.bat ou passe o caminho com -config")
}

func gerarID(hostname string) string {
	limpo := regexp.MustCompile(`[^A-Za-z0-9_.-]+`).ReplaceAllString(hostname, "-")
	limpo = strings.Trim(limpo, "-.")
	if len(limpo) > 50 {
		limpo = limpo[:50]
	}
	if limpo == "" {
		limpo = "pc"
	}
	bytes := make([]byte, 4)
	if _, err := rand.Read(bytes); err != nil {
		return limpo + "-agente"
	}
	return limpo + "-" + hex.EncodeToString(bytes)
}

func carregarConfig(caminho string) (*Config, error) {
	bruto, err := os.ReadFile(caminho)
	if err != nil {
		return nil, fmt.Errorf("não consegui ler %s: %w", caminho, err)
	}
	var cfg Config
	if err := json.Unmarshal(bruto, &cfg); err != nil {
		return nil, fmt.Errorf("JSON inválido em %s: %w", caminho, err)
	}
	cfg.ServidorURL = strings.TrimRight(strings.TrimSpace(cfg.ServidorURL), "/")
	cfg.Token = strings.TrimSpace(cfg.Token)
	cfg.PastaTrabalho = strings.TrimSpace(cfg.PastaTrabalho)
	cfg.AgentID = strings.TrimSpace(cfg.AgentID)
	cfg.Nome = strings.TrimSpace(cfg.Nome)
	cfg.ArquivoLog = strings.TrimSpace(cfg.ArquivoLog)

	if cfg.ServidorURL == "" {
		return nil, errors.New("servidorUrl está vazio")
	}
	u, err := url.Parse(cfg.ServidorURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, errors.New("servidorUrl precisa ser um endereço http:// ou https:// válido")
	}
	if cfg.Token == "" {
		return nil, errors.New("token do agente está vazio")
	}
	hostname, _ := os.Hostname()
	if cfg.Nome == "" {
		cfg.Nome = hostname
	}
	if cfg.AgentID == "" {
		cfg.AgentID = gerarID(hostname)
	}
	if !idValido.MatchString(cfg.AgentID) {
		return nil, errors.New("agentId inválido (use letras, números, _, ., : e -; de 3 a 80 caracteres)")
	}
	if cfg.PastaTrabalho == "" {
		casa, err := os.UserHomeDir()
		if err != nil {
			return nil, errors.New("pastaTrabalho não definida e não consegui descobrir a pasta do usuário")
		}
		cfg.PastaTrabalho = filepath.Join(casa, "DFAgentWorkspace")
	}
	if !filepath.IsAbs(cfg.PastaTrabalho) {
		cfg.PastaTrabalho = filepath.Join(filepath.Dir(caminho), cfg.PastaTrabalho)
	}
	pastaAbs, err := filepath.Abs(cfg.PastaTrabalho)
	if err != nil {
		return nil, fmt.Errorf("pastaTrabalho inválida: %w", err)
	}
	cfg.PastaTrabalho = pastaAbs
	if err := os.MkdirAll(cfg.PastaTrabalho, 0o755); err != nil {
		return nil, fmt.Errorf("não consegui criar a pasta de trabalho %s: %w", cfg.PastaTrabalho, err)
	}
	if canon, err := filepath.EvalSymlinks(cfg.PastaTrabalho); err == nil {
		cfg.PastaTrabalho = canon
	}
	if cfg.TempoLimiteComandoSegundos <= 0 {
		cfg.TempoLimiteComandoSegundos = 120
	}
	if cfg.TempoLimiteComandoSegundos < 5 {
		cfg.TempoLimiteComandoSegundos = 5
	}
	if cfg.TempoLimiteComandoSegundos > 600 {
		cfg.TempoLimiteComandoSegundos = 600
	}
	if cfg.ArquivoLog == "" {
		cfg.ArquivoLog = filepath.Join(filepath.Dir(caminho), "agent.log")
	} else if !filepath.IsAbs(cfg.ArquivoLog) {
		cfg.ArquivoLog = filepath.Join(filepath.Dir(caminho), cfg.ArquivoLog)
	}
	return &cfg, nil
}

func criarLogger(cfg *Config, caminhoConfig string) (*log.Logger, func(), error) {
	if err := os.MkdirAll(filepath.Dir(cfg.ArquivoLog), 0o755); err != nil {
		return nil, nil, err
	}
	if info, err := os.Stat(cfg.ArquivoLog); err == nil && info.Size() > 2<<20 {
		antigo := cfg.ArquivoLog + ".old"
		_ = os.Remove(antigo)
		if err := os.Rename(cfg.ArquivoLog, antigo); err != nil {
			// Se não der para rotacionar, continua escrevendo no mesmo arquivo.
			_ = err
		}
	}
	arquivo, err := os.OpenFile(cfg.ArquivoLog, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, nil, err
	}
	var destino io.Writer = arquivo
	if os.Getenv("DFAGENT_LOG_STDERR") == "1" {
		destino = io.MultiWriter(arquivo, os.Stderr)
	}
	logger := log.New(destino, "DF Agent | ", log.LstdFlags)
	return logger, func() { _ = arquivo.Close() }, nil
}

func dormir(ctx context.Context, duracao time.Duration) bool {
	timer := time.NewTimer(duracao)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func executarLoop(ctx context.Context, cfg *Config, executor *Executor, logger *log.Logger) {
	cliente := &http.Client{Timeout: 45 * time.Second}
	backoff := intervaloMinimoReconexao
	conectado := false
	ultimoAviso := time.Time{}

	for {
		if ctx.Err() != nil {
			return
		}
		comando, err := fazerPoll(ctx, cliente, cfg, executor.workspace)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			if conectado {
				logger.Printf("Desconectado do servidor: %v", err)
				conectado = false
			} else if time.Since(ultimoAviso) >= 20*time.Second || backoff == intervaloMinimoReconexao {
				logger.Printf("Sem conexão com o servidor (%v). Próxima tentativa em %s.", err, backoff)
				ultimoAviso = time.Now()
			}
			if !dormir(ctx, backoff) {
				return
			}
			backoff *= 2
			if backoff > intervaloMaximoReconexao {
				backoff = intervaloMaximoReconexao
			}
			continue
		}

		if !conectado {
			logger.Printf("Conectado ao servidor. Aguardando comandos...")
			conectado = true
			ultimoAviso = time.Time{}
		}
		backoff = intervaloMinimoReconexao

		if comando == nil {
			continue
		}
		if comando.Tipo == "parar" {
			return
		}
		if comando.Tipo != "comando" || comando.ID == "" {
			continue
		}

		inicio := time.Now()
		resultado := executarComando(ctx, executor, *comando)
		resultado.AgentID = cfg.AgentID
		resultado.ID = comando.ID
		if resultado.OK {
			logger.Printf("Comando %s concluído | ferramenta=%s | duração=%s", comando.ID, comando.Ferramenta, time.Since(inicio).Round(time.Millisecond))
		} else {
			logger.Printf("Comando %s falhou | ferramenta=%s | duração=%s | erro=%s", comando.ID, comando.Ferramenta, time.Since(inicio).Round(time.Millisecond), resumir(resultado.Erro, 300))
		}
		if err := enviarResultado(ctx, cliente, cfg, resultado); err != nil && ctx.Err() == nil {
			logger.Printf("Falha ao enviar o resultado do comando %s: %v", comando.ID, err)
		}
	}
}

func fazerPoll(ctx context.Context, cliente *http.Client, cfg *Config, workspace string) (*Comando, error) {
	hostname, _ := os.Hostname()
	if cfg.Nome != "" {
		hostname = cfg.Nome
	}
	corpo, err := json.Marshal(dadosPoll{
		AgentID:   cfg.AgentID,
		Hostname:  hostname,
		Workspace: workspace,
		Versao:    versaoAgente,
		SO:        runtime.GOOS + "/" + runtime.GOARCH,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.ServidorURL+"/api/agente/poll", bytes.NewReader(corpo))
	if err != nil {
		return nil, err
	}
	definirCabecalhos(req, cfg.Token)

	resp, err := cliente.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("falha de rede: %w", err)
	}
	defer resp.Body.Close()
	conteudo, _ := io.ReadAll(io.LimitReader(resp.Body, limiteRespostaHTTP))

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, fmt.Errorf("HTTP %d: o servidor recusou o token do agente; confira o token em config.json", resp.StatusCode)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, resumir(string(conteudo), 200))
	}

	var comando Comando
	if err := json.Unmarshal(conteudo, &comando); err != nil {
		return nil, fmt.Errorf("resposta inválida do servidor: %w", err)
	}
	switch comando.Tipo {
	case "ping":
		return nil, nil
	case "parar":
		return &comando, nil
	case "comando":
		if comando.Argumentos == nil {
			comando.Argumentos = map[string]json.RawMessage{}
		}
		return &comando, nil
	default:
		return nil, nil
	}
}

func enviarResultado(ctx context.Context, cliente *http.Client, cfg *Config, resultado Resultado) error {
	corpo, err := json.Marshal(resultado)
	if err != nil {
		return err
	}
	var ultimoErro error
	for tentativa := 0; tentativa < 3; tentativa++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.ServidorURL+"/api/agente/resultado", bytes.NewReader(corpo))
		if err != nil {
			return err
		}
		definirCabecalhos(req, cfg.Token)
		resp, err := cliente.Do(req)
		if err == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
			ultimoErro = fmt.Errorf("HTTP %d", resp.StatusCode)
			if resp.StatusCode >= 400 && resp.StatusCode < 500 {
				return ultimoErro
			}
		} else {
			ultimoErro = err
		}
		if !dormir(ctx, time.Duration(tentativa+1)*time.Second) {
			return ctx.Err()
		}
	}
	return ultimoErro
}

func definirCabecalhos(req *http.Request, token string) {
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("User-Agent", "DFAgent-Agente/"+versaoAgente)
	req.Header.Set("Accept", "application/json")
}
