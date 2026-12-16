//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

var (
	kernel32         = syscall.NewLazyDLL("kernel32.dll")
	procCreateMutexW = kernel32.NewProc("CreateMutexW")
	handleMutex      uintptr
)

// travarInstancia impede que duas cópias do agente fiquem rodando ao mesmo
// tempo na mesma sessão do Windows (por exemplo, atalho + início automático).
func travarInstancia() (bool, error) {
	nome, err := syscall.UTF16PtrFromString(`Local\DFAgent_Agente_InstanciaUnica`)
	if err != nil {
		return true, err
	}
	resultado, _, ultimoErro := procCreateMutexW.Call(0, 0, uintptr(unsafe.Pointer(nome)))
	if resultado == 0 {
		return true, ultimoErro
	}
	handleMutex = resultado
	const erroJaExiste = syscall.Errno(183)
	if ultimoErro == erroJaExiste {
		return false, nil
	}
	return true, nil
}
