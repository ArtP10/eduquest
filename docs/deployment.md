# Deployment (Railway)

The repo is an **npm workspaces** monorepo:

```
package.json          → workspaces: ["shared", "server", "client"]
shared/               → @eduquest/shared (type-only contracts, no build step)
server/               → @eduquest/server (Node + tsc)
client/               → Angular app
```

There is **one lockfile at the repo root** (`package-lock.json`). Every install
must run from the root so the workspace symlinks (`node_modules/@eduquest/shared`)
are created. This is why every Railway service below uses **Root Directory = `/`**
(the repo root), not `server/` or `client/`.

## Server service

| Setting          | Value                                  |
| ---------------- | -------------------------------------- |
| Root Directory   | `/`                                    |
| Config File      | `server/railway.json`                  |
| Build Command    | `npm ci && npm run build -w server`    |
| Start Command    | `npm run start -w server`              |
| Watch Paths      | `server/**`, `shared/**`               |

Railway only reads a config file at the repo root automatically. Because this
is a two-service monorepo, each service must point at its own file:
**Settings → Config-as-code → Railway Config File → `server/railway.json`**
(or `client/railway.json`). Without that, set the Build/Start commands
directly in the service Settings instead — the values are the same.

Required environment variables: see `server/.env.example`.

## Client service (Angular)

The client build resolves `@eduquest/shared` the same way — so it also needs
Root Directory = `/`.

| Setting          | Value                                  |
| ---------------- | -------------------------------------- |
| Root Directory   | `/`                                    |
| Config File      | `client/railway.json`                  |
| Build Command    | `npm ci && npm run build -w client`    |
| Start Command    | `npm run serve:static -w client`       |
| Watch Paths      | `client/**`, `shared/**`               |

`ng build` only emits static files (to `client/dist/client` — the `browser`
subfolder is flattened away by the `outputPath` override in `angular.json`).
`serve:static` runs the `serve` package over that folder as an SPA (`-s`, so
deep links fall back to `index.html`); `serve` binds to Railway's `$PORT`
automatically.

Alternative with no start command: set the env var
`RAILPACK_SPA_OUTPUT_DIR=client/dist/client` on the client service. Railpack
then serves the folder with Caddy and ignores `serve:static`.

Before the first production build, set `apiUrl` in
`client/src/environments/environment.prod.ts` to the deployed server URL.

## Why not build from inside `server/` or `client/`

Both apps import the shared contracts by package name (`@eduquest/shared/games/jumper/events`).
That name only resolves through the workspace symlink created by a root install.
A build scoped to a subfolder has no root `node_modules`, so the import fails —
which was the original `Cannot find module '../../shared/events.js'` error.
