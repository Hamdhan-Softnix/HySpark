# HySpark Mobiles

- `frontend/` – static web app (HTML/CSS/JS)
- `backend/server.js` – Node.js server (no dependencies): serves the frontend + REST API
  (`/api/auth/signup`, `/api/auth/login`, `/api/auth/otp`, `/api/me`, `/api/state`)

## Run locally
```
npm start        # http://localhost:3000
```
Env vars: `PORT`, `JWT_SECRET`, `DATA_DIR` (where `db.json` is stored).

## Deploy (Render)
Blueprint in `render.yaml` – New → Blueprint → select this repo. Note: free-tier disk is ephemeral;
attach a persistent disk and set `DATA_DIR` for permanent data.

## Deploy (Vercel)
`npm run build:vercel` generates `.vercel/output` (static frontend + `/api` function), then `vercel deploy --prebuilt`.
Set `JWT_SECRET` in project env vars. Note: Vercel functions have no persistent disk; use a hosted DB for permanent data.

## Database (Upstash Redis)
Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (Vercel Marketplace's `KV_REST_API_URL` / `KV_REST_API_TOKEN` also work).
Without them the server falls back to a local JSON file (dev only). `JWT_SECRET` is optional – if unset a random secret is stored in the DB.

_Auto-deploys from `main` via Vercel (Build: `npm run build:vercel`)._
