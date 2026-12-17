//go:build !windows

package main

import (
	"os/exec"
	"syscall"
)

func prepararProcesso(cmd *exec.Cmd) {
	// Cria um grupo de processos próprio: ao cancelar ou estourar o tempo,
	// o agente mata o grupo inteiro (shell e filhos, como um laço de ping).
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL); err != nil {
			return cmd.Process.Kill()
		}
		return nil
	}
}

func shellParaScript(script string) (string, []string) {
	return "/bin/sh", []string{"-c", script}
}
