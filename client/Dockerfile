# syntax=docker/dockerfile:1
ARG NODE_VERSION=22

# ── Build ─────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
# NEXT_PUBLIC_* values, redirects and rewrites are baked in at build time, so they
# come in as build args (docker-compose.yml fills them from .env).
ARG BACKEND_INTERNAL_URL=http://server:4000
ARG NEXT_PUBLIC_URL
ARG NEXT_PUBLIC_NAME
ARG NEXT_PUBLIC_DESC
ARG NEXT_PUBLIC_SLOGAN
ARG NEXT_PUBLIC_VERSION
ARG NEXT_PUBLIC_DISCORD
ARG NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION
ARG NEXT_PUBLIC_BLOCK_DEVTOOLS
RUN npm run build

# ── Runtime: Next.js standalone server, non-root ──────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
