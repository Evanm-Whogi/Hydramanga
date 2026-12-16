# syntax=docker/dockerfile:1
# One image for both the API server (default command) and the background worker
# (compose overrides the command with dist/worker.js).
ARG NODE_VERSION=22

# ── Build: compile TypeScript, then drop dev dependencies ─────────────────
FROM node:${NODE_VERSION}-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

# ── Runtime ───────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
# Keep in step with the playwright version in package-lock.json.
ARG PLAYWRIGHT_VERSION=1.57.0
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/pw-browsers \
    PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT=300000 \
    DEBIAN_FRONTEND=noninteractive
WORKDIR /app

# Archive tools for torrent ingest (7z/zip, rar/cbr, JPEG-XL) plus Chromium and its
# system libraries for the Playwright scrapers. The cache mount keeps the Chromium
# download across rebuilds.
RUN --mount=type=cache,target=/var/cache/pw-browsers \
    set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends p7zip-full unar libjxl-tools ca-certificates; \
    mkdir -p /pw-browsers; \
    cp -a /var/cache/pw-browsers/. /pw-browsers/ || true; \
    npx -y playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium; \
    cp -a /pw-browsers/. /var/cache/pw-browsers/; \
    rm -rf /var/lib/apt/lists/* /root/.npm

COPY --from=build /app/package.json /app/tsconfig.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/src/templates ./dist/templates
COPY --from=build /app/src/db/migrations ./src/db/migrations
COPY entrypoint.sh ./entrypoint.sh

EXPOSE 4000
CMD ["./entrypoint.sh"]
