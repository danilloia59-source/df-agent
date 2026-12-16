//go:build !windows

package main

import "os/exec"

func prepararProcesso(cmd *exec.Cmd) {
	// No Linux/macOS o agente roda normalmente; nada especial é necessário.
}

func shellParaScript(script string) (string, []string) {
	return "/bin/sh", []string{"-c", script}
}
