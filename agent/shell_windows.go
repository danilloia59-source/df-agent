//go:build windows

package main

import (
	"os/exec"
	"syscall"
)

const criarSemJanela = 0x08000000

func prepararProcesso(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: criarSemJanela,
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
