# Normalize only the app version so release bumps reuse npm ci layers.
FROM node:24-alpine AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
RUN node -e '\
  const fs = require("node:fs"); \
  for (const file of ["package.json", "package-lock.json"]) { \
    const manifest = JSON.parse(fs.readFileSync(file, "utf8")); \
    manifest.version = "0.0.0"; \
    if (file === "package-lock.json") manifest.packages[""].version = manifest.version; \
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n"); \
  }'

FROM node:24-alpine AS deps
WORKDIR /app
COPY --from=manifests /app/package.json /app/package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:24-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
# Finance XLSX import uses the Python standard-library parser; the retired
# Billing PDF/XLSX exporter and its LibreOffice/UNO/fonts are no longer needed.
RUN apk add --no-cache python3
COPY --from=manifests /app/package.json /app/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY package.json package-lock.json ./
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --from=builder /app/tsconfig.json ./tsconfig.json
COPY --from=builder /app/lib ./lib
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
# Exercise the standalone worker entrypoint using only production dependencies.
RUN DATABASE_URL=postgresql://check:check@localhost:5432/check npm run worker -- --check
EXPOSE 3000
CMD ["sh", "scripts/docker-start.sh"]
