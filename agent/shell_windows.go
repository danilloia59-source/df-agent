//go:build windows

package main

import (
	"os/exec"
	"strconv"
	"syscall"
)

const (
	criarSemJanela         = 0x08000000
	criarNovoGrupoProcesso = 0x00000200
)

func prepararProcesso(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: criarSemJanela | criarNovoGrupoProcesso,
	}
	// Ao cancelar ou estourar o tempo, mata a árvore inteira do PowerShell
	// (por exemplo, o ping preso dentro de um laço) e não só o shell.
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		matar := exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid))
		matar.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: criarSemJanela}
		_ = matar.Run()
		return cmd.Process.Kill()
	}
}

func shellParaScript(script string) (string, []string) {
	prefixo := "$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
	return "powershell.exe", []string{
		"-NoProfile",
		"-NonInteractive",
		"-ExecutionPolicy",
		"Bypass",
		"-Command",
		prefixo + script,
	}
}
