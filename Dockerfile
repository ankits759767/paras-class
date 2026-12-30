# Multi-stage lightweight Node 22 image for horizontal scaling
FROM node:22-alpine AS base
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN addgroup -S paras && adduser -S paras -G paras \
  && mkdir -p /app/data /app/uploads/notes /app/backups \
  && chown -R paras:paras /app

USER paras
ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1

CMD ["node", "server/index.js"]
