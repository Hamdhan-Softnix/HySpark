# HySpark Mobiles — Sales & Service (Ramanathapuram)

Full-stack web app: mobile store catalogue, cart & orders, exchange, repair booking, accounts.

**Live:** https://hyspark.vercel.app

## Structure
| Path | What |
|---|---|
| `frontend/` | Static single-page app (HTML/CSS/vanilla JS, hash routing) |
| `backend/server.js` | Dependency-free Node HTTP server: static files + REST API |
| `backend/store.js` | Storage layer: Upstash Redis (REST) in production, JSON file locally |
| `build-vercel.js` | Builds `.vercel/output` (static + `/api` function) for Vercel |
| `tests/e2e.js` | End-to-end smoke test (jsdom) against a running server |

## API
`POST /api/auth/signup` · `POST /api/auth/login` · `POST /api/auth/otp` (demo: any 4-digit OTP) ·
`GET /api/me` · `PUT /api/state` (cart, orders, repair tickets, addresses, payment methods) · `GET /api/health`

Passwords are hashed with scrypt; sessions are signed 30-day tokens; auth endpoints are rate-limited.

## Run locally
```
npm start                     # http://localhost:3000 (data in backend/data/db.json)
npm install && npm run test:e2e   # in another terminal, with the server running
```

## Environment variables
| Var | Purpose |
|---|---|
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL`/`_TOKEN`) | Upstash Redis. Without them a local file is used (not persistent on Vercel). |
| `JWT_SECRET` | Optional; otherwise a random secret is generated and stored in the DB. |
| `PORT`, `DATA_DIR` | Local server port / file-DB directory. |

## Deployment
Vercel project is connected to this repo; every push to `main` deploys to production
(`vercel.json`: build `npm run build:vercel`, Build Output API). Add the Upstash env vars in Project → Settings → Environment Variables.
