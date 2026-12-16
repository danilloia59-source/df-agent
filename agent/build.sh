#!/usr/bin/env bash
# Compila o agente para Windows (DFAgent.exe), compila a versao Linux para os
# testes locais e monta o zip do pacote em dist/DFAgent-windows.zip.
set -euo pipefail

cd "$(dirname "$0")"
GO="${GO:-go}"
mkdir -p bin

"$GO" vet ./...
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 "$GO" build -trimpath -ldflags "-s -w -H=windowsgui" -o DFAgent.exe .
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 "$GO" build -trimpath -ldflags "-s -w" -o bin/df-agent-linux .

mkdir -p ../dist
rm -f ../dist/DFAgent-windows.zip
if command -v zip >/dev/null 2>&1; then
  zip -q -j ../dist/DFAgent-windows.zip DFAgent.exe instalar.bat instalar.ps1 desinstalar.bat desinstalar.ps1 LEIA-ME.txt
else
  python3 - <<'PY'
import zipfile
from pathlib import Path
arquivos = ["DFAgent.exe", "instalar.bat", "instalar.ps1", "desinstalar.bat", "desinstalar.ps1", "LEIA-ME.txt"]
with zipfile.ZipFile(Path("../dist/DFAgent-windows.zip"), "w", zipfile.ZIP_DEFLATED) as z:
    for nome in arquivos:
        z.write(nome, nome)
PY
fi

ls -lh DFAgent.exe bin/df-agent-linux ../dist/DFAgent-windows.zip
echo "Pacote pronto: dist/DFAgent-windows.zip"
