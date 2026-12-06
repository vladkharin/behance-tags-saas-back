FROM ghcr.io/puppeteer/puppeteer@sha256:72b163286a6d2fd8d2a0443e260673a0f9f5a0f0a55fb6250c060a6250828f30 AS builder
USER root
WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=true
COPY package.json package-lock.json ./
COPY vendor ./vendor
RUN npm ci --ignore-scripts
COPY . .
RUN npx prisma generate && npm run build

FROM ghcr.io/puppeteer/puppeteer@sha256:72b163286a6d2fd8d2a0443e260673a0f9f5a0f0a55fb6250c060a6250828f30
USER root
WORKDIR /app
ENV NODE_ENV=production \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/home/pptruser/.cache/puppeteer/chrome/linux-158.0.8127.91/chrome-linux64/chrome \
    XDG_CONFIG_HOME=/tmp/chrome-config \
    XDG_CACHE_HOME=/tmp/chrome-cache
COPY package.json package-lock.json ./
COPY vendor ./vendor
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/dist ./dist
COPY prisma ./prisma
COPY scripts/apply-maintenance-migrations.cjs ./scripts/apply-maintenance-migrations.cjs
RUN chown -R pptruser:pptruser /app
EXPOSE 3000
USER pptruser
CMD ["sh", "-c", "node scripts/apply-maintenance-migrations.cjs && exec node dist/src/main.js"]
