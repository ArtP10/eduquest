# Eduquest local demo

Self-contained stack (Postgres + server + Caddy serving the web app) with seeded
demo accounts and a ready quiz. **Local only, demo credentials only.**

## Prerequisites
Docker Desktop (running). Nothing else; no `.env` file needed.

## Run
From the repository root:

```
docker compose -f demo/docker-compose.yml up --build
```

The first build takes a few minutes. When it settles, open <http://localhost:8080>.
Only Caddy is published, bound to `127.0.0.1:8080`. If that port is taken, run with
`DEMO_PORT=8081` (e.g. `DEMO_PORT=8081 docker compose ...`) and open that port instead.

## Play
Log in with the **email** (the login form asks for "Correo"):

| Window | Email | Password |
| --- | --- | --- |
| Normal browser window | `demo1@eduquest.local` (user `demo1`) | `123456` |
| Private / different browser | `demo2@eduquest.local` (user `demo2`) | `123456` |

1. In window 1, create a **Battle Royale** room and pick the quiz **Cultura General (Demo)**.
2. In window 2, join with the room code.
3. Start the match from window 1 (Battle Royale needs at least 2 players).

## Notes
- AI/PDF quiz generation needs a Gemini key and is off by default. To enable it:
  `GEMINI_API_KEY=... docker compose -f demo/docker-compose.yml up --build`.
- Demo data is created at server start only because `DEMO_SEED=true` is set in
  `demo/docker-compose.yml`; it is idempotent.
- Reset everything (deletes the database volume): `docker compose -f demo/docker-compose.yml down -v`.
- Stop but keep data: `docker compose -f demo/docker-compose.yml down`.

## En español
Este es un entorno de demostración local. Instala y abre Docker Desktop, y desde la raíz del repositorio ejecuta `docker compose -f demo/docker-compose.yml up --build`. Cuando termine, abre http://localhost:8080 (si ese puerto está ocupado, usa `DEMO_PORT=8081`). Inicia sesión con el correo `demo1@eduquest.local` y la contraseña `123456` en una ventana, y con `demo2@eduquest.local` / `123456` en una ventana privada u otro navegador. En la primera ventana crea una sala de Battle Royale con el cuestionario "Cultura General (Demo)", únete desde la segunda con el código y empieza la partida. Las credenciales son solo para esta demo y funciona únicamente en tu máquina. Para borrar todos los datos y empezar de cero: `docker compose -f demo/docker-compose.yml down -v`.
