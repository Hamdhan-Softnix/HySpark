// HySpark Mobiles — backend (zero dependencies: Node built-ins only).
// Serves the frontend and a JSON API: auth (password + SMS OTP), orders with Razorpay payments,
// repair tickets, per-user data and an admin dashboard API.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const FRONTEND_DIR = path.join(__dirname, "..", "frontend");
const store = require("./store");
const catalog = require("./catalog");
const sms = require("./sms");
const { orderSms, ticketSms, ascii } = require("./messages");
const OWNER_PHONE = process.env.OWNER_PHONE || ""; // shop owner gets an SMS for every new order / repair

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_TTL_MS = 12 * 60 * 60 * 1000;

// ---------- config (all optional; features switch on when their keys exist) ----------
const RZP_KEY_ID = process.env.RAZORPAY_KEY_ID || "";
const RZP_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || "";
const RZP_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || "";
const RZP_BASE = process.env.RAZORPAY_API_BASE || "https://api.razorpay.com";
const TWILIO_SID = process.env.TWILIO_ACCOUNT_SID || "";
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN || "";
const TWILIO_VERIFY = process.env.TWILIO_VERIFY_SID || "";
const TWILIO_BASE = process.env.TWILIO_VERIFY_BASE || "https://verify.twilio.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const razorpayOn = !!(RZP_KEY_ID && RZP_KEY_SECRET);
// OTP mode: "sms" = Twilio Verify; "sms-own" = we generate the code and send it via the SMS provider (Fast2SMS/Twilio);
// "demo" (fixed code 4821) only for local dev / OTP_DEMO=1; else "off".
const otpMode = (TWILIO_SID && TWILIO_TOKEN && TWILIO_VERIFY) ? "sms"
  : sms.enabled ? "sms-own"
  : (process.env.OTP_DEMO === "1" || (!process.env.VERCEL && process.env.NODE_ENV !== "production")) ? "demo" : "off";

// ---- SMS notification helpers ----
// Sends a customer SMS and records the outcome in the record's history. Never throws.
async function notifyCustomer(rec, text) {
  if (!sms.enabled || !text) return;
  const r = await sms.send(rec.customer.phone, text);
  (rec.history = rec.history || []).push({ at: new Date().toISOString(), event: r.ok ? "SMS sent to customer" : "SMS to customer failed" });
}
async function notifyOwner(text) {
  if (sms.enabled && OWNER_PHONE) await sms.send(OWNER_PHONE, text);
}
async function otpHash(phone, code) {
  return crypto.createHmac("sha256", await getSecret()).update(phone + ":" + code).digest("hex");
}

// Signing secret: JWT_SECRET env var, else a random one persisted in the store.
let secretPromise = null;
function getSecret() {
  if (process.env.JWT_SECRET) return Promise.resolve(process.env.JWT_SECRET);
  if (!secretPromise) secretPromise = store.getSecret(crypto.randomBytes(32).toString("hex"));
  return secretPromise;
}

// ---------- auth helpers ----------
function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  const test = crypto.scryptSync(password, salt, 64);
  const orig = Buffer.from(hash, "hex");
  return orig.length === test.length && crypto.timingSafeEqual(orig, test);
}
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function b64(obj) { return Buffer.from(JSON.stringify(obj)).toString("base64url"); }
async function sign(data) { return crypto.createHmac("sha256", await getSecret()).update(data).digest("base64url"); }
async function makeToken(uid, role = "user", pv = 0) {
  const body = b64({ uid, role, pv, exp: Date.now() + (role === "admin" ? ADMIN_TTL_MS : TOKEN_TTL_MS) });
  return `${body}.${await sign(body)}`;
}
async function readToken(token) {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = await sign(body);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    return p.exp > Date.now() ? { uid: p.uid, role: p.role || "user", pv: p.pv || 0 } : null;
  } catch (_) { return null; }
}
function normPhone(p) { return String(p || "").replace(/\D/g, "").slice(-10); }
function publicUser(u) {
  return { id: u.id, name: u.name, initials: u.initials, phone: u.phone, email: u.email, city: u.city, mustChange: !!u.mustChange };
}
const bearer = req => { const h = req.headers.authorization || ""; return h.startsWith("Bearer ") ? h.slice(7) : ""; };
async function authUser(req) {
  const t = await readToken(bearer(req));
  if (!t || t.role !== "user") return null;
  const u = await store.getUser(t.uid);
  return u && (u.pv || 0) === t.pv ? u : null; // password change/reset invalidates older sessions
}
async function isAdmin(req) {
  const t = await readToken(bearer(req));
  return !!(t && t.role === "admin");
}

// ---------- http helpers ----------
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};

// Naive per-IP rate limit for sensitive endpoints (best effort; resets per server instance).
const hits = new Map();
const RATE_LIMIT = Number(process.env.RATE_LIMIT) || 20; // requests per minute per IP on auth endpoints
function rateLimited(req, limit = RATE_LIMIT) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const now = Date.now();
  const rec = (hits.get(ip) || []).filter(t => now - t < 60_000);
  rec.push(now);
  hits.set(ip, rec);
  if (hits.size > 5000) hits.clear();
  return rec.length > limit;
}

function send(res, status, body, headers = {}) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...headers });
  res.end(data);
}
function readRaw(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > 1_000_000) { reject(new Error("too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}

// ---------- domain helpers ----------
const ORDER_STATUSES = ["Awaiting Payment", "Confirmed", "Ready for Pickup", "Out for Delivery", "Delivered", "Cancelled"];
const TICKET_STATUSES = ["Checked In", "In Progress", "Ready", "Completed", "Cancelled"];
const TICKET_STAGE = { "Checked In": 1, "In Progress": 2, "Ready": 3, "Completed": 3, "Cancelled": 0 };

function newId() { return "HS-" + crypto.randomBytes(4).toString("hex").slice(0, 6).toUpperCase(); }
function istDate(iso) {
  try { return new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }); }
  catch (_) { return String(iso).slice(0, 10); }
}
function payLabel(o) {
  if (o.paymentStatus === "paid") return o.paymentMethod === "online" ? "Paid online" : "Paid at store";
  if (o.paymentMethod === "online") return "Awaiting payment";
  return "Pay at store";
}
function clientOrder(o) {
  const first = o.items[0];
  const active = !["Delivered", "Cancelled"].includes(o.status);
  return {
    id: "#" + o.id,
    ref: o.id,
    date: (o.status === "Delivered" ? "Delivered " : "Placed ") + istDate(o.status === "Delivered" && o.deliveredAt ? o.deliveredAt : o.createdAt),
    status: o.status,
    statusFilter: o.status === "Delivered" ? "Delivered" : active ? "Active" : "Cancelled",
    tone: o.status === "Delivered" ? "green" : "red",
    productId: first.productId,
    title: o.items.length > 1 ? `${first.name} + ${o.items.length - 1} more` : first.name,
    subtitle: `${first.variant} • ${o.deliveryMode === "Pickup" ? "Showroom Pickup" : "Same-Day Delivery"}`,
    price: o.total,
    footerLeft: payLabel(o),
    image: first.image,
    paymentMethod: o.paymentMethod,
    paymentStatus: o.paymentStatus,
    needsPayment: o.paymentMethod === "online" && o.paymentStatus !== "paid" && o.status === "Awaiting Payment"
  };
}
function clientTicket(t) {
  const active = !["Completed", "Cancelled"].includes(t.status);
  return {
    id: "#" + t.id, ref: t.id, status: t.status, active, title: t.title, subtitle: t.subtitle,
    price: t.price, stage: TICKET_STAGE[t.status] || 1,
    warrantyNote: t.status === "Completed" ? "90-Day HySpark Service Warranty Covered" : undefined
  };
}
async function session(user, extra = {}) {
  const [orders, tickets, state] = await Promise.all([
    store.listRecords("order", user.id), store.listRecords("ticket", user.id), store.getState(user.id)
  ]);
  return { user: publicUser(user), state, orders: orders.map(clientOrder), tickets: tickets.map(clientTicket), ...extra };
}
function markPaid(order, paymentId) {
  if (order.paymentStatus === "paid") return false;
  order.paymentStatus = "paid";
  order.rzpPaymentId = paymentId || order.rzpPaymentId || null;
  if (order.status === "Awaiting Payment") order.status = "Confirmed";
  (order.history = order.history || []).push({ at: new Date().toISOString(), event: "Payment received" });
  return true;
}

// ---------- Razorpay ----------
async function rzpRequest(method, apiPath, body) {
  const res = await fetch(RZP_BASE + apiPath, {
    method,
    headers: {
      Authorization: "Basic " + Buffer.from(RZP_KEY_ID + ":" + RZP_KEY_SECRET).toString("base64"),
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error && data.error.description) || "Razorpay request failed");
  return data;
}
function rzpParams(order, user) {
  return {
    keyId: RZP_KEY_ID, orderId: order.rzpOrderId, amount: order.total * 100, currency: "INR",
    name: "HySpark Mobiles", description: "Order #" + order.id,
    prefill: { name: user.name, contact: user.phone, email: user.email || "" }
  };
}
function verifyRzpSignature(rzpOrderId, paymentId, signature) {
  const expected = crypto.createHmac("sha256", RZP_KEY_SECRET).update(rzpOrderId + "|" + paymentId).digest("hex");
  return typeof signature === "string" && signature.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

// ---------- SMS OTP ----------
const otpCooldown = new Map();
async function twilio(pathSuffix, form) {
  const res = await fetch(`${TWILIO_BASE}/v2/Services/${TWILIO_VERIFY}/${pathSuffix}`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(TWILIO_SID + ":" + TWILIO_TOKEN).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams(form).toString()
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

// ---------- API ----------
const STATE_KEYS = ["cart", "deliveryMode", "exchangeCredit", "addresses", "paymentMethods", "customProducts"];

async function handleApi(req, res, pathname) {
  const m = req.method;
  if (pathname === "/api/health") return send(res, 200, { ok: true });
  if (m === "GET" && pathname === "/api/config") {
    return send(res, 200, { razorpayKeyId: razorpayOn ? RZP_KEY_ID : null, otp: otpMode, adminEnabled: !!ADMIN_PASSWORD, sms: sms.enabled });
  }

  let raw = "", body = {};
  if (m === "POST" || m === "PUT" || m === "PATCH") {
    try { raw = await readRaw(req); body = raw ? JSON.parse(raw) : {}; }
    catch (_) { return send(res, 400, { error: "Invalid JSON body" }); }
  }

  // Razorpay webhook (server-to-server; verified by signature, no user auth)
  if (m === "POST" && pathname === "/api/razorpay/webhook") {
    if (!RZP_WEBHOOK_SECRET) return send(res, 503, { error: "Webhook not configured" });
    const sig = String(req.headers["x-razorpay-signature"] || "");
    const expected = crypto.createHmac("sha256", RZP_WEBHOOK_SECRET).update(raw).digest("hex");
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return send(res, 400, { error: "Bad signature" });
    }
    const pay = body.payload && body.payload.payment && body.payload.payment.entity;
    if ((body.event === "payment.captured" || body.event === "order.paid") && pay && pay.order_id) {
      const oid = await store.getIndex("rzp:" + pay.order_id);
      const order = oid && await store.getRecord("order", oid);
      if (order && markPaid(order, pay.id)) {
        await Promise.all([notifyCustomer(order, orderSms.paid(order)), notifyOwner(`HySpark: Payment Rs.${order.total} received for order #${order.id}`)]);
        await store.saveRecord("order", order);
      }
    }
    return send(res, 200, { ok: true });
  }

  if (m === "POST" && (pathname.startsWith("/api/auth/") || pathname === "/api/admin/login") && rateLimited(req)) {
    return send(res, 429, { error: "Too many attempts. Please wait a minute and try again." });
  }

  // ----- auth -----
  if (m === "POST" && pathname === "/api/auth/signup") {
    const name = String(body.name || "").trim().slice(0, 80);
    const phone = normPhone(body.phone);
    const email = String(body.email || "").trim().toLowerCase().slice(0, 120);
    const password = String(body.password || "");
    if (!name) return send(res, 400, { error: "Name is required" });
    if (phone.length !== 10) return send(res, 400, { error: "Enter a valid 10-digit mobile number" });
    if (password.length < 6) return send(res, 400, { error: "Password must be at least 6 characters" });
    const user = {
      id: crypto.randomUUID(),
      name,
      initials: name.split(/\s+/).slice(0, 2).map(w => w[0].toUpperCase()).join("") || "HS",
      phone: "+91 " + phone.slice(0, 5) + " " + phone.slice(5),
      email,
      city: "Ramanathapuram",
      password: hashPassword(password),
      createdAt: new Date().toISOString()
    };
    if (!(await store.createUser(user, phone))) {
      return send(res, 409, { error: "An account with this phone/email already exists" });
    }
    return send(res, 201, { token: await makeToken(user.id, "user", user.pv || 0), ...(await session(user, { state: null })) });
  }

  if (m === "POST" && pathname === "/api/auth/login") {
    const id = String(body.identifier || "").trim().toLowerCase();
    const password = String(body.password || "");
    const phone = normPhone(id);
    const user = (id.includes("@") ? await store.findUserByEmail(id) : null) || (phone.length === 10 ? await store.findUserByPhone(phone) : null);
    if (!user || !verifyPassword(password, user.password)) {
      return send(res, 401, { error: "Invalid phone/email or password" });
    }
    return send(res, 200, { token: await makeToken(user.id, "user", user.pv || 0), ...(await session(user)) });
  }

  if (m === "POST" && pathname === "/api/auth/otp/send") {
    if (otpMode === "off") return send(res, 503, { error: "OTP login is not available right now. Please use your password." });
    const phone = normPhone(body.phone);
    if (phone.length !== 10) return send(res, 400, { error: "Enter a valid 10-digit mobile number" });
    const user = await store.findUserByPhone(phone);
    if (!user) return send(res, 404, { error: "No account found for this number. Please sign up first." });
    if (Date.now() - (otpCooldown.get(phone) || 0) < 30_000) return send(res, 429, { error: "Please wait 30 seconds before requesting another OTP." });
    otpCooldown.set(phone, Date.now());
    if (otpMode === "sms") {
      const r = await twilio("Verifications", { To: "+91" + phone, Channel: "sms" });
      if (!r.ok) return send(res, 502, { error: "Could not send OTP. Please try again." });
    } else if (otpMode === "sms-own") {
      const code = String(crypto.randomInt(100000, 1000000));
      await store.setIndex("otp:" + phone, JSON.stringify({ h: await otpHash(phone, code), exp: Date.now() + 5 * 60_000, tries: 0 }));
      const r = await sms.send(phone, `HySpark: ${code} is your login OTP. Valid for 5 minutes. Do not share it with anyone.`);
      if (!r.ok) return send(res, 502, { error: "Could not send the SMS. Please try again or use your password." });
    }
    return send(res, 200, { ok: true, demo: otpMode === "demo" });
  }

  if (m === "POST" && pathname === "/api/auth/otp/verify") {
    if (otpMode === "off") return send(res, 503, { error: "OTP login is not available right now." });
    const phone = normPhone(body.phone);
    const code = String(body.otp || "").trim();
    if (!/^\d{4,8}$/.test(code)) return send(res, 400, { error: "Enter the OTP you received" });
    const user = await store.findUserByPhone(phone);
    if (!user) return send(res, 404, { error: "No account found for this number." });
    let approved = false;
    if (otpMode === "sms") {
      const r = await twilio("VerificationCheck", { To: "+91" + phone, Code: code });
      approved = r.ok && r.data.status === "approved";
    } else if (otpMode === "sms-own") {
      const raw = await store.getIndex("otp:" + phone);
      const rec = raw ? JSON.parse(raw) : null;
      if (rec && rec.exp > Date.now() && rec.tries < 5) {
        rec.tries++;
        const given = await otpHash(phone, code);
        approved = rec.h.length === given.length && crypto.timingSafeEqual(Buffer.from(rec.h), Buffer.from(given));
        await store.setIndex("otp:" + phone, approved ? "" : JSON.stringify(rec)); // one-time use / count attempts
      }
    } else {
      approved = code === "4821";
    }
    if (!approved) return send(res, 401, { error: "Incorrect or expired OTP" });
    return send(res, 200, { token: await makeToken(user.id, "user", user.pv || 0), ...(await session(user)) });
  }

  // ----- admin -----
  if (m === "POST" && pathname === "/api/admin/login") {
    if (!ADMIN_PASSWORD) return send(res, 503, { error: "Admin dashboard is not configured" });
    if (!safeEqual(body.password || "", ADMIN_PASSWORD)) return send(res, 401, { error: "Incorrect admin password" });
    return send(res, 200, { token: await makeToken("admin", "admin") });
  }

  if (pathname.startsWith("/api/admin/")) {
    if (!(await isAdmin(req))) return send(res, 401, { error: "Admin login required" });

    if (m === "GET" && pathname === "/api/admin/summary") {
      const [orders, tickets, users] = await Promise.all([store.listRecords("order"), store.listRecords("ticket"), store.listUsers()]);
      const byStatus = {};
      orders.forEach(o => { byStatus[o.status] = (byStatus[o.status] || 0) + 1; });
      const today = istDate(new Date().toISOString());
      const earning = orders.filter(o => o.status !== "Cancelled" && o.paymentStatus === "paid");
      return send(res, 200, {
        orders: orders.length, ordersToday: orders.filter(o => istDate(o.createdAt) === today).length,
        revenue: earning.reduce((s, o) => s + o.total, 0),
        pendingPayment: orders.filter(o => o.status === "Awaiting Payment").length,
        activeOrders: orders.filter(o => !["Delivered", "Cancelled"].includes(o.status)).length,
        activeTickets: tickets.filter(t => !["Completed", "Cancelled"].includes(t.status)).length,
        customers: users.length, byStatus, smsEnabled: sms.enabled, ownerAlerts: !!OWNER_PHONE
      });
    }
    if (m === "GET" && pathname === "/api/admin/orders") {
      return send(res, 200, { orders: await store.listRecords("order"), statuses: ORDER_STATUSES });
    }
    if (m === "GET" && pathname === "/api/admin/tickets") {
      return send(res, 200, { tickets: await store.listRecords("ticket"), statuses: TICKET_STATUSES });
    }
    if (m === "GET" && pathname === "/api/admin/customers") {
      const users = await store.listUsers();
      return send(res, 200, { customers: users.map(u => ({ id: u.id, name: u.name, phone: u.phone, email: u.email, createdAt: u.createdAt })) });
    }
    let mm;
    if (m === "POST" && (mm = pathname.match(/^\/api\/admin\/customers\/([\w-]+)\/reset-password$/))) {
      const u = await store.getUser(mm[1]);
      if (!u) return send(res, 404, { error: "Customer not found" });
      const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      const temp = Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
      u.password = hashPassword(temp);
      u.mustChange = true;
      u.pv = (u.pv || 0) + 1; // signs the customer out everywhere
      u.passwordResetAt = new Date().toISOString();
      await store.updateUser(u);
      return send(res, 200, { tempPassword: temp, customer: { name: u.name, phone: u.phone } });
    }
    if (m === "PATCH" && (mm = pathname.match(/^\/api\/admin\/orders\/([\w-]+)$/))) {
      const order = await store.getRecord("order", mm[1]);
      if (!order) return send(res, 404, { error: "Order not found" });
      order.history = order.history || [];
      const prevStatus = order.status;
      if (body.status) {
        if (!ORDER_STATUSES.includes(body.status)) return send(res, 400, { error: "Invalid status" });
        order.status = body.status;
        if (body.status === "Delivered") {
          order.deliveredAt = new Date().toISOString();
          if (order.paymentMethod === "store") order.paymentStatus = "paid";
        }
        order.history.push({ at: new Date().toISOString(), event: "Status → " + body.status });
        if (body.notify !== false && body.status !== prevStatus) await notifyCustomer(order, orderSms.status(order, body.status));
      }
      if (body.paymentStatus) {
        if (!["pending", "paid", "pay_at_store", "failed", "refunded"].includes(body.paymentStatus)) return send(res, 400, { error: "Invalid payment status" });
        order.paymentStatus = body.paymentStatus;
        order.history.push({ at: new Date().toISOString(), event: "Payment → " + body.paymentStatus });
      }
      await store.saveRecord("order", order);
      return send(res, 200, { order });
    }
    if (m === "PATCH" && (mm = pathname.match(/^\/api\/admin\/tickets\/([\w-]+)$/))) {
      const t = await store.getRecord("ticket", mm[1]);
      if (!t) return send(res, 404, { error: "Ticket not found" });
      if (!TICKET_STATUSES.includes(body.status)) return send(res, 400, { error: "Invalid status" });
      const prevT = t.status;
      t.status = body.status;
      (t.history = t.history || []).push({ at: new Date().toISOString(), event: "Status → " + body.status });
      if (body.notify !== false && body.status !== prevT) await notifyCustomer(t, ticketSms.status(t, body.status));
      await store.saveRecord("ticket", t);
      return send(res, 200, { ticket: t });
    }
    return send(res, 404, { error: "Not found" });
  }

  // ----- signed-in customer -----
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "Not authenticated" });

  if (m === "GET" && pathname === "/api/me") return send(res, 200, await session(user));

  if (m === "POST" && pathname === "/api/auth/change-password") {
    if (rateLimited(req)) return send(res, 429, { error: "Too many attempts. Please wait a minute." });
    const current = String(body.current || ""), next = String(body.next || "");
    if (!verifyPassword(current, user.password)) return send(res, 401, { error: "Current password is incorrect" });
    if (next.length < 6) return send(res, 400, { error: "New password must be at least 6 characters" });
    if (next === current) return send(res, 400, { error: "New password must be different" });
    user.password = hashPassword(next);
    user.mustChange = false;
    user.pv = (user.pv || 0) + 1;
    await store.updateUser(user);
    return send(res, 200, { token: await makeToken(user.id, "user", user.pv), user: publicUser(user) });
  }

  if (m === "PUT" && pathname === "/api/state") {
    const next = {};
    for (const k of STATE_KEYS) if (k in body) next[k] = body[k];
    await store.setState(user.id, { ...((await store.getState(user.id)) || {}), ...next });
    return send(res, 200, { ok: true });
  }

  if (m === "POST" && pathname === "/api/orders") {
    let priced;
    try { priced = catalog.priceCart(body.items); } catch (e) { return send(res, 400, { error: e.message }); }
    const { bankOffer, exchangeOff, total } = catalog.computeTotals(priced.subtotal, body.exchangeCredit);
    const deliveryMode = body.deliveryMode === "Delivery" ? "Delivery" : "Pickup";
    let paymentMethod = body.paymentMethod === "online" ? "online" : "store";
    if (paymentMethod === "online") {
      if (!razorpayOn) return send(res, 400, { error: "Online payment is not available right now. Choose Pay at Store." });
      if (total < 1) paymentMethod = "store"; // nothing to charge
    }
    const stored = (await store.getState(user.id)) || {};
    const addr = (stored.addresses || []).find(a => a.id === body.addressId) || (stored.addresses || []).find(a => a.isDefault) || null;
    const order = {
      id: newId(), userId: user.id, customer: { name: user.name, phone: user.phone, email: user.email },
      items: priced.lines, subtotal: priced.subtotal, bankOffer, exchangeCredit: exchangeOff, total,
      deliveryMode, address: addr ? { label: addr.label, street: addr.street, phone: addr.phone } : null,
      paymentMethod, paymentStatus: paymentMethod === "online" ? "pending" : "pay_at_store",
      status: paymentMethod === "online" ? "Awaiting Payment" : "Confirmed",
      createdAt: new Date().toISOString(),
      history: [{ at: new Date().toISOString(), event: "Order placed" }]
    };
    if (paymentMethod === "online") {
      try {
        const r = await rzpRequest("POST", "/v1/orders", { amount: total * 100, currency: "INR", receipt: order.id, notes: { orderId: order.id } });
        order.rzpOrderId = r.id;
      } catch (e) { return send(res, 502, { error: "Could not start payment: " + e.message }); }
    }
    while (!(await store.createRecord("order", order))) order.id = newId();
    if (order.rzpOrderId) await store.setIndex("rzp:" + order.rzpOrderId, order.id);
    if (paymentMethod === "store" && sms.enabled) {
      await Promise.all([
        notifyCustomer(order, orderSms.placed(order)),
        notifyOwner(`HySpark: New order #${order.id} Rs.${order.total} from ${ascii(user.name)} ${user.phone}`)
      ]);
      await store.saveRecord("order", order);
    }
    return send(res, 201, { order: clientOrder(order), razorpay: order.rzpOrderId ? rzpParams(order, user) : null });
  }

  let om;
  if (m === "POST" && (om = pathname.match(/^\/api\/orders\/([\w-]+)\/pay$/))) {
    const order = await store.getRecord("order", om[1]);
    if (!order || order.userId !== user.id) return send(res, 404, { error: "Order not found" });
    if (order.paymentMethod !== "online" || order.paymentStatus === "paid" || order.status === "Cancelled" || !order.rzpOrderId) {
      return send(res, 400, { error: "This order does not need payment" });
    }
    return send(res, 200, { razorpay: rzpParams(order, user) });
  }

  if (m === "POST" && pathname === "/api/orders/verify") {
    const rzpOrderId = String(body.razorpay_order_id || ""), paymentId = String(body.razorpay_payment_id || "");
    if (!verifyRzpSignature(rzpOrderId, paymentId, body.razorpay_signature)) return send(res, 400, { error: "Payment verification failed" });
    const oid = await store.getIndex("rzp:" + rzpOrderId);
    const order = oid && await store.getRecord("order", oid);
    if (!order || order.userId !== user.id) return send(res, 404, { error: "Order not found" });
    if (markPaid(order, paymentId)) {
      await Promise.all([notifyCustomer(order, orderSms.paid(order)), notifyOwner(`HySpark: New PAID order #${order.id} Rs.${order.total} from ${ascii(user.name)} ${user.phone}`)]);
      await store.saveRecord("order", order);
    }
    return send(res, 200, { order: clientOrder(order) });
  }

  if (m === "POST" && pathname === "/api/tickets") {
    let q;
    try { q = catalog.repairQuote(body); } catch (e) { return send(res, 400, { error: e.message }); }
    const ticket = {
      id: newId(), userId: user.id, customer: { name: user.name, phone: user.phone },
      ...q, status: "Checked In", createdAt: new Date().toISOString(),
      history: [{ at: new Date().toISOString(), event: "Ticket created" }]
    };
    while (!(await store.createRecord("ticket", ticket))) ticket.id = newId();
    if (sms.enabled) {
      await Promise.all([
        notifyCustomer(ticket, ticketSms.created(ticket)),
        notifyOwner(ascii(`HySpark: New repair #${ticket.id} ${ticket.title} from ${user.name} ${user.phone}`))
      ]);
      await store.saveRecord("ticket", ticket);
    }
    return send(res, 201, { ticket: clientTicket(ticket) });
  }

  send(res, 404, { error: "Not found" });
}

// ---------- static files ----------
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg",
  ".ico": "image/x-icon", ".svg": "image/svg+xml", ".webp": "image/webp"
};
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === "/admin") rel = "/admin.html";
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.normalize(path.join(FRONTEND_DIR, rel));
  if (!file.startsWith(FRONTEND_DIR)) return send(res, 403, { error: "Forbidden" });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: "Not found" });
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      ...SECURITY_HEADERS,
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600"
    });
    res.end(data);
  });
}

function handler(req, res) {
  const { pathname } = new URL(req.url, "http://localhost");
  if (pathname.startsWith("/api/")) {
    handleApi(req, res, pathname).catch(e => { console.error(e); send(res, 500, { error: "Server error" }); });
  } else if (req.method === "GET" || req.method === "HEAD") {
    serveStatic(req, res, pathname);
  } else {
    send(res, 405, { error: "Method not allowed" });
  }
}

module.exports = handler;
if (require.main === module) {
  http.createServer(handler).listen(PORT, () =>
    console.log(`HySpark running on http://localhost:${PORT} (payments: ${razorpayOn ? "razorpay" : "store-only"}, otp: ${otpMode}, sms: ${sms.provider || "off"}, admin: ${ADMIN_PASSWORD ? "on" : "off"})`));
}
