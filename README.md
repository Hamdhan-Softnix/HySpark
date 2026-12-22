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
| `backend/sms.js`, `backend/messages.js` | SMS providers (Fast2SMS/Twilio) and message texts |
| `backend/store.js` | Storage: Upstash Redis in production, JSON file locally |
| `build-vercel.js` | Builds `.vercel/output` (static + `/api` function) |
| `tests/` | `npm test`: API + browser-flow + admin tests with mock Razorpay/Twilio |

## Features & how they work
- **Payments:** at checkout the customer picks *Pay Online* (Razorpay: UPI/cards/netbanking) or *Pay at Store/on Delivery*.
  The server re-prices the cart, creates a Razorpay order, and confirms payment by verifying Razorpay's HMAC signature
  (plus an optional webhook as a safety net). Abandoned payments stay as **Awaiting Payment** with a *Pay Now* button.
- **SMS notifications:** customers get an SMS when their order is placed/paid and whenever the admin changes the order or repair-ticket status; the shop owner (`OWNER_PHONE`) gets an alert for every new order/repair. Admin can switch customer SMS on/off per update (checkbox in the dashboard). A failed SMS never blocks an order and is noted in the order history.
- **OTP login:** a 6-digit OTP is sent by SMS (5-minute expiry, single use, locked after 5 wrong tries). Without any SMS provider, OTP login is hidden in production (demo code `4821` works only locally).
- **Admin dashboard (`/admin`):** password login; summary cards, order list with search/filter, change order status & payment status,
  repair-ticket status, customer list. Customers see status changes on their *My Orders* / *Repair Tickets* pages.
- **Forgotten passwords:** in the admin dashboard → Customers → *Reset password* issues a one-time temporary password (shown once; tell it to the customer). All of the customer's sessions are signed out, and after logging in with the temporary password they must choose a new one. Customers can also change their password from the Account page.
- **Security:** scrypt password hashing, signed session tokens, rate-limited auth, server-side price/total calculation,
  orders & tickets can't be edited from the browser, admin token separate from customer tokens.

## Environment variables
| Var | Needed for |
|---|---|
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL`/`_TOKEN`) | Upstash Redis (required in production) |
| `ADMIN_PASSWORD` | Admin dashboard login |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Online payments (without them only Pay-at-Store is offered) |
| `RAZORPAY_WEBHOOK_SECRET` | Optional. Webhook URL: `https://<domain>/api/razorpay/webhook`, events `payment.captured`, `order.paid` |
| `FAST2SMS_API_KEY` (optional `FAST2SMS_ROUTE`, default `q`) | **SMS** notifications + OTP via Fast2SMS (India) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` + `TWILIO_FROM` or `TWILIO_MESSAGING_SID` | SMS via Twilio instead (add `TWILIO_VERIFY_SID` to use Twilio Verify for OTP) |
| `OWNER_PHONE` | 10-digit number that receives new-order / new-repair alerts |
| `SMS_PROVIDER` | Optional: force `fast2sms` or `twilio` when both are configured |
| `RATE_LIMIT` | Optional: auth requests per minute per IP (default 20) |
| `JWT_SECRET` | Optional; otherwise generated and stored in the DB |
| `OTP_DEMO=1` | Force demo OTP (code 4821) — never use in production |

## Run & test locally
```
npm start          # http://localhost:3000, admin at /admin needs ADMIN_PASSWORD
npm install && npm test
```

## Deployment
Vercel project is connected to this repo; every push to `main` deploys (`vercel.json`: `npm run build:vercel`, Build Output API).

## Owner ERP (`/owner/`)

A separate owner app (folder `owner/`) on the same backend: dashboard, counter billing (POS) with printable invoice, products & stock (add/edit/price/images), orders & sales, **Service Desk** (slot booking with capacity board), customers (reset password), reports (CSV), settings.

- Sign in at `/owner/` (`/admin` redirects there) with the `ADMIN_PASSWORD` env value. **Change it in Settings → Change owner password**; the new password is stored hashed in the database and overrides the env value.
- Forgot the changed password? Delete the Upstash key `cfg:admin` (or the `config.admin` entry in the local JSON db) to fall back to `ADMIN_PASSWORD`.
- The product catalogue lives in the database (seeded from `frontend/js/data.js` on first use). Stock is reduced on online orders and counter sales, and returned when an order is cancelled. Leave Stock blank for untracked items.
