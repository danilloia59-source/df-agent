# DF Agent - imagem do servidor (cerebro + chat + memoria)
FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

# Dependencias primeiro (melhor cache de build). @libsql/client e usado
# somente quando TURSO_DATABASE_URL esta definida.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY src ./src
COPY public ./public

# Pasta de dados SQLite local (no Render free isso e efemero; use Turso).
RUN mkdir -p /data && chown -R node:node /app /data
USER node

ENV PORT=3000
ENV DATA_DIR=/data
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=8s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/start.js"]
