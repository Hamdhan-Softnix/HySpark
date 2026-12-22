# HySpark Mobiles — Sales & Service (Ramanathapuram)

Full-stack web app: mobile store catalogue, cart, **Razorpay payments**, **SMS OTP login**, exchange,
repair booking and an **admin dashboard**.

**Live:** https://hyspark.vercel.app  ·  **Admin:** https://hyspark.vercel.app/admin

## Structure
| Path | What |
|---|---|
| `frontend/` | Storefront SPA (`index.html`, vanilla JS) and admin dashboard (`admin.html`, `admin.js`) |
| `backend/server.js` | Dependency-free Node server: static files + REST API |
| `backend/catalog.js` | Server-side pricing from the same catalogue (browser prices are never trusted) |
| `backend/store.js` | Storage: Upstash Redis in production, JSON file locally |
| `build-vercel.js` | Builds `.vercel/output` (static + `/api` function) |
| `tests/` | `npm test`: API + browser-flow + admin tests with mock Razorpay/Twilio |

## Features & how they work
- **Payments:** at checkout the customer picks *Pay Online* (Razorpay: UPI/cards/netbanking) or *Pay at Store/on Delivery*.
  The server re-prices the cart, creates a Razorpay order, and confirms payment by verifying Razorpay's HMAC signature
  (plus an optional webhook as a safety net). Abandoned payments stay as **Awaiting Payment** with a *Pay Now* button.
- **OTP login:** Twilio Verify sends a real SMS. Without Twilio keys, OTP login is hidden in production (demo code `4821` works only locally).
- **Admin dashboard (`/admin`):** password login; summary cards, order list with search/filter, change order status & payment status,
  repair-ticket status, customer list. Customers see status changes on their *My Orders* / *Repair Tickets* pages.
- **Security:** scrypt password hashing, signed session tokens, rate-limited auth, server-side price/total calculation,
  orders & tickets can't be edited from the browser, admin token separate from customer tokens.

## Environment variables
| Var | Needed for |
|---|---|
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL`/`_TOKEN`) | Upstash Redis (required in production) |
| `ADMIN_PASSWORD` | Admin dashboard login |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Online payments (without them only Pay-at-Store is offered) |
| `RAZORPAY_WEBHOOK_SECRET` | Optional. Webhook URL: `https://<domain>/api/razorpay/webhook`, events `payment.captured`, `order.paid` |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SID` | SMS OTP login (Twilio Verify service) |
| `JWT_SECRET` | Optional; otherwise generated and stored in the DB |
| `OTP_DEMO=1` | Force demo OTP (code 4821) — never use in production |

## Run & test locally
```
npm start          # http://localhost:3000, admin at /admin needs ADMIN_PASSWORD
npm install && npm test
```

## Deployment
Vercel project is connected to this repo; every push to `main` deploys (`vercel.json`: `npm run build:vercel`, Build Output API).
