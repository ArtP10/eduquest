# Deploy the Eduquest demo on Render (free tier)

One Docker web service (Caddy + Node server in the same container) plus one free
Postgres, described by `render.yaml` at the repo root.

## Steps

1. Push this branch to GitHub.
2. In the Render dashboard: **New -> Blueprint**, pick the repo and the branch.
3. Fill in the prompted variables:
   - `DEMO_PASSWORD` (required, at least 12 characters): password for the demo users.
   - `GEMINI_API_KEY` (optional): only for AI/PDF quiz generation.
4. Click **Apply**. The first deploy takes roughly 8-12 minutes (client + server build).
5. The URL is on the `eduquest-demo` service page, like `https://eduquest-demo.onrender.com`
   (Render appends a suffix if the name is taken). The app reads it from `RENDER_EXTERNAL_URL`
   for CORS, so no extra configuration is needed.

## Demo day

- Free web services spin down after 15 minutes without traffic; a cold start takes about a
  minute. **Open the URL and `/healthz` about 5 minutes before the demo** and keep the tab open.
- Log in with `demo1@eduquest.local` or `demo2@eduquest.local` and your `DEMO_PASSWORD`.
  The published quiz "Cultura General (Demo)" is seeded on every boot.
- Changing `DEMO_PASSWORD` in the dashboard and redeploying rotates the demo passwords.

## Limits and cleanup

- Free instance: 0.1 CPU / 512 MB, ephemeral filesystem, one instance.
- The free Postgres (1 GB) **expires 30 days after creation**.
- After the demo, suspend or delete the web service and the database (Dashboard -> Settings),
  or delete the Blueprint.

## Local check

```sh
docker build -f render/Dockerfile -t eduquest-render .
docker run --rm -p 127.0.0.1:18080:10000 -e PORT=10000 -e RENDER_EXTERNAL_URL=http://localhost:18080 \
  -e DATABASE_URL=postgres://user:pass@host:5432/db -e JWT_SECRET=change-me \
  -e DEMO_SEED=true -e DEMO_SEED_ALLOW_PUBLIC=true -e DEMO_PASSWORD=at-least-12-chars eduquest-render
```

Avoid host port 10080 for browser tests: Chromium blocks it (`ERR_UNSAFE_PORT`).

## Resumen en espanol

Este repositorio se despliega en el plan gratuito de Render con un unico servicio web Docker
(Caddy y el servidor Node en el mismo contenedor) y una base Postgres gratuita. En el panel de
Render elija New -> Blueprint, seleccione el repositorio y la rama, complete `DEMO_PASSWORD`
(minimo 12 caracteres) y, si lo desea, `GEMINI_API_KEY`, y pulse Apply. El primer despliegue
tarda unos 10 minutos. Abra la URL unos 5 minutos antes de la demo, porque el servicio se
duerme tras 15 minutos sin trafico y tarda cerca de un minuto en despertar. Ingrese con
`demo1@eduquest.local` o `demo2@eduquest.local` y su `DEMO_PASSWORD`. La base gratuita expira a
los 30 dias; suspenda o elimine los recursos al terminar la demo.
