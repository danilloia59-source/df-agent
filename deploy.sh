#!/usr/bin/env bash
# Deploy do DF Agent em VPS com Docker Compose.
# Uso: ./deploy.sh   (ou: docker compose up -d --build)
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "Arquivo .env nao encontrado. Copie .env.example para .env e preencha antes do deploy."
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker nao encontrado. Instale o Docker Engine e o plugin docker compose antes do deploy."
  exit 1
fi

docker compose up -d --build
docker compose ps
echo
echo "DF Agent no ar em http://127.0.0.1:3000 (use Caddy/Nginx na frente para HTTPS)."
echo "Acompanhe os logs com: docker compose logs -f df-agent"
