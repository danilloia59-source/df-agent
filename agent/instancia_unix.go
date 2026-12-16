//go:build !windows

package main

// travarInstancia é um no-op fora do Windows. O instalador e o atalho são
// específicos do Windows; no Linux o agente é usado apenas em testes.
func travarInstancia() (bool, error) {
	return true, nil
}
