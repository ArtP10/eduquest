# syntax=docker/dockerfile:1
# Eduquest on Render (free tier): ONE container running Caddy (public, $PORT) and
# the Node server (127.0.0.1:3000, internal). Build context: REPO ROOT.
ARG NODE_IMAGE=node:24-alpine
ARG CADDY_IMAGE=caddy:2-alpine

# ---- client: Angular production bundle ---------------------------------------
FROM ${NODE_IMAGE} AS client-build
WORKDIR /app
ENV CI=1 NG_CLI_ANALYTICS=false
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --workspace=client --include-workspace-root=false
COPY shared shared
COPY client client
# environment.prod.ts (same-origin API URL) is swapped in by angular.json.
RUN npm run build --workspace=client

# ---- server: tsc build --------------------------------------------------------
FROM ${NODE_IMAGE} AS server-build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --workspace=server --include-workspace-root=false
COPY shared shared
COPY server/tsconfig.json server/
COPY server/src server/src
RUN npm run build --workspace=server

# ---- server: production dependencies only ------------------------------------
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared shared
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --omit=dev --workspace=server --include-workspace-root=false \
 && npm cache clean --force

# ---- caddy binary --------------------------------------------------------------
FROM ${CADDY_IMAGE} AS caddy

# ---- runtime --------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
# Render injects PORT (default 10000); Caddy listens there. The Node server is
# pinned to 3000 by the entrypoint. Heap capped to leave room for Caddy in 512 MB.
ENV NODE_ENV=production \
    NODE_OPTIONS=--max-old-space-size=300 \
    XDG_DATA_HOME=/tmp/caddy-data \
    XDG_CONFIG_HOME=/tmp/caddy-config
WORKDIR /app
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY --from=prod-deps /app/ ./
COPY --from=server-build /app/server/dist server/dist
COPY server/migrations server/migrations
COPY --from=client-build /app/client/dist/client /srv
COPY render/Caddyfile /etc/caddy/Caddyfile

# Entrypoint is written here (not COPY'd) so Windows CRLF checkouts can't break it.
# node-pg-migrate tracks applied migrations, so restarts are safe. If either
# process dies the container exits non-zero so Render restarts it.
RUN <<'SCRIPT'
cat > /usr/local/bin/render-entrypoint.sh <<'EOF2'
#!/bin/sh
set -eu
PUBLIC_PORT="${PORT:-10000}"
export PORT="$PUBLIC_PORT"
# CORS / Socket.IO origin: the public URL Render assigned to this service.
export CLIENT_ORIGIN="${CLIENT_ORIGIN:-${RENDER_EXTERNAL_URL:-http://localhost:$PUBLIC_PORT}}"

MIGRATE=/app/node_modules/.bin/node-pg-migrate
[ -x "$MIGRATE" ] || MIGRATE=/app/server/node_modules/.bin/node-pg-migrate
cd /app/server
echo "Running database migrations..."
"$MIGRATE" up --migrations-dir migrations

echo "Starting server on 127.0.0.1:3000 and Caddy on :$PUBLIC_PORT..."
PORT=3000 node dist/index.js &
NODE_PID=$!
caddy run --config /etc/caddy/Caddyfile --adapter caddyfile &
CADDY_PID=$!

stop() { kill "$NODE_PID" "$CADDY_PID" 2>/dev/null || true; }
trap 'stop; exit 0' TERM INT

# busybox sh has no `wait -n`: poll both PIDs, exit as soon as one is gone.
while kill -0 "$NODE_PID" 2>/dev/null && kill -0 "$CADDY_PID" 2>/dev/null; do
  sleep 1
done
echo "A child process exited; shutting down so the platform restarts the container." >&2
stop
exit 1
EOF2
chmod 0755 /usr/local/bin/render-entrypoint.sh
SCRIPT

USER node
EXPOSE 10000
ENTRYPOINT ["/usr/local/bin/render-entrypoint.sh"]
