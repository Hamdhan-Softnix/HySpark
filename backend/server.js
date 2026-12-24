// HySpark Mobiles — backend (zero dependencies: Node built-ins only).
// Serves the frontend and a JSON API: auth (password + SMS OTP), orders with Razorpay payments,
// repair tickets, per-user data and an admin dashboard API.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const FRONTEND_DIR = path.join(__dirname, "..", "frontend");
const OWNER_DIR = path.join(__dirname, "..", "owner");
const store = require("./store");
const catalog = require("./catalog");
const sms = require("./sms");
const products = require("./products");
const { orderSms, ticketSms, ascii } = require("./messages");
const OWNER_PHONE = process.env.OWNER_PHONE || ""; // shop owner gets an SMS for every new order / repair

const TOKEN_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const ADMIN_TTL_MS = 365 * 24 * 60 * 60 * 1000; // stay signed in on this device until Sign out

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
async function adminConfig() { return store.getConfig("admin"); }
// The owner password can be changed from the dashboard (stored hashed in the DB); until then ADMIN_PASSWORD env is used.
async function checkAdminPassword(pw) {
  const cfg = await adminConfig();
  if (cfg && cfg.hash) return verifyPassword(pw, cfg.hash);
  return !!ADMIN_PASSWORD && safeEqual(pw, ADMIN_PASSWORD);
}
async function isAdmin(req) {
  const t = await readToken(bearer(req));
  if (!t || t.role !== "admin") return false;
  const cfg = await adminConfig();
  return t.pv === ((cfg && cfg.pv) || 0); // changing the password signs out other sessions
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
const TICKET_STATUSES = ["Waiting", "Accepted", "In Progress", "Ready", "Completed", "Rejected", "Cancelled", "Checked In"]; // "Checked In" = legacy (same as Accepted)
const TICKET_STAGE = { "Waiting": 1, "Accepted": 1, "Checked In": 1, "In Progress": 2, "Ready": 3, "Completed": 3, "Rejected": 0, "Cancelled": 0 };
const TICKET_CLOSED = ["Completed", "Cancelled", "Rejected"];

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
  const active = !TICKET_CLOSED.includes(t.status);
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

// ---------- shop settings & slots ----------
async function getSettings() {
  const d = catalog.DATA.store;
  const saved = (await store.getConfig("settings")) || {};
  return {
    storeName: d.fullName, address: d.location + ", Tamil Nadu", phone: d.phone, gstin: "", gstRate: 18, lowStock: 3, slotCapacity: 4,
    slots: ["10:30 AM", "1:00 PM", "4:30 PM", "6:30 PM"], ...saved
  };
}
async function slotFull(date, slot, settings) {
  const all = await store.listRecords("ticket", undefined, 2000);
  return all.filter(t => t.date === date && t.slot === slot && !["Cancelled", "Rejected"].includes(t.status)).length >= settings.slotCapacity;
}

// ---------- API ----------
const STATE_KEYS = ["cart", "deliveryMode", "exchangeCredit", "addresses", "paymentMethods", "customProducts"];

async function handleApi(req, res, pathname) {
  const m = req.method;
  if (pathname === "/api/health") return send(res, 200, { ok: true });
  if (pathname === "/api/config" || pathname === "/api/tickets" || pathname.startsWith("/api/admin/tickets") || pathname.startsWith("/api/admin/service-pricing")) catalog.applyPricing(await store.getConfig("servicePricing"));
  if (m === "GET" && pathname === "/api/config") {
    return send(res, 200, { servicePricing: catalog.currentPricing(), razorpayKeyId: razorpayOn ? RZP_KEY_ID : null, otp: otpMode, adminEnabled: !!ADMIN_PASSWORD || !!(await adminConfig()), sms: sms.enabled });
  }
  if (m === "GET" && pathname === "/api/products") {
    return send(res, 200, { products: products.publicList(await products.loadAll(store)) }, { "Cache-Control": "no-store" });
  }
  if (m === "GET" && pathname === "/api/deals") {
    return send(res, 200, { deals: (await products.loadDeals(store)).filter(d => d.active !== false) }, { "Cache-Control": "no-store" });
  }
  let pm;
  if (m === "GET" && (pm = pathname.match(/^\/api\/product-image\/([\w-]+)$/))) {
    const data = await store.getConfig("img:" + pm[1]);
    const mt = data && String(data).match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
    if (!mt) return send(res, 404, { error: "No image" });
    res.writeHead(200, { "Content-Type": mt[1], "Cache-Control": "public, max-age=31536000, immutable", ...SECURITY_HEADERS });
    return res.end(Buffer.from(mt[2], "base64"));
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

  // ----- owner / admin (ERP) -----
  if (m === "POST" && pathname === "/api/admin/login") {
    const cfg = await adminConfig();
    if (!ADMIN_PASSWORD && !(cfg && cfg.hash)) return send(res, 503, { error: "Admin dashboard is not configured" });
    if (!(await checkAdminPassword(body.password || ""))) return send(res, 401, { error: "Incorrect admin password" });
    return send(res, 200, { token: await makeToken("admin", "admin", (cfg && cfg.pv) || 0) });
  }

  if (pathname.startsWith("/api/admin/")) {
    if (!(await isAdmin(req))) return send(res, 401, { error: "Admin login required" });
    const settings = await getSettings();
    let mm;

    // --- password ---
    if (m === "POST" && pathname === "/api/admin/password") {
      if (rateLimited(req)) return send(res, 429, { error: "Too many attempts. Please wait a minute." });
      const next = String(body.next || "");
      if (!(await checkAdminPassword(String(body.current || "")))) return send(res, 401, { error: "Current password is incorrect" });
      if (next.length < 8) return send(res, 400, { error: "New password must be at least 8 characters" });
      if (next === String(body.current)) return send(res, 400, { error: "New password must be different" });
      const cfg = (await adminConfig()) || {};
      const pv = (cfg.pv || 0) + 1; // signs out every other admin session
      await store.setConfig("admin", { hash: hashPassword(next), pv, changedAt: new Date().toISOString() });
      return send(res, 200, { token: await makeToken("admin", "admin", pv) });
    }

    // --- settings ---
    if (m === "GET" && pathname === "/api/admin/settings") return send(res, 200, { settings, categories: products.CATEGORIES });
    if (m === "PUT" && pathname === "/api/admin/settings") {
      const next = {
        storeName: String(body.storeName ?? settings.storeName).trim().slice(0, 80) || settings.storeName,
        address: String(body.address ?? settings.address).trim().slice(0, 200),
        phone: String(body.phone ?? settings.phone).trim().slice(0, 30),
        gstin: String(body.gstin ?? settings.gstin).trim().toUpperCase().slice(0, 20),
        gstRate: Math.max(0, Math.min(40, Number(body.gstRate ?? settings.gstRate) || 0)),
        lowStock: Math.max(0, Math.min(1000, parseInt(body.lowStock ?? settings.lowStock, 10) || 0)),
        slotCapacity: Math.max(1, Math.min(50, parseInt(body.slotCapacity ?? settings.slotCapacity, 10) || 1)),
        slots: Array.isArray(body.slots) && body.slots.length
          ? body.slots.map(s => String(s).trim().slice(0, 12)).filter(Boolean).slice(0, 12) : settings.slots
      };
      await store.setConfig("settings", next);
      return send(res, 200, { settings: next });
    }

    // --- products / inventory ---
    if (m === "GET" && pathname === "/api/admin/products") {
      return send(res, 200, { products: await products.loadAll(store), categories: products.CATEGORIES, lowStock: settings.lowStock });
    }
    if (m === "POST" && pathname === "/api/admin/products") {
      let p;
      try { p = products.build(body, null); } catch (e) { return send(res, 400, { error: e.message }); }
      const list = await products.loadAll(store);
      list.unshift(p);
      await products.saveAll(store, list);
      return send(res, 201, { product: p });
    }
    if ((mm = pathname.match(/^\/api\/admin\/products\/([\w-]+)$/))) {
      const list = await products.loadAll(store);
      const i = list.findIndex(x => x.id === mm[1]);
      if (i < 0) return send(res, 404, { error: "Product not found" });
      if (m === "PUT") {
        try { list[i] = products.build(body, list[i]); } catch (e) { return send(res, 400, { error: e.message }); }
        await products.saveAll(store, list);
        return send(res, 200, { product: list[i] });
      }
      if (m === "DELETE") {
        const [gone] = list.splice(i, 1);
        await products.saveAll(store, list);
        await store.setConfig("img:" + gone.id, null);
        return send(res, 200, { ok: true });
      }
    }
    if (m === "POST" && (mm = pathname.match(/^\/api\/admin\/products\/([\w-]+)\/image$/))) {
      const data = String(body.dataUrl || "");
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data)) return send(res, 400, { error: "Upload a PNG, JPG or WebP image" });
      if (data.length > 700_000) return send(res, 400, { error: "Image is too large (max ~500 KB)" });
      const list = await products.loadAll(store);
      const p = list.find(x => x.id === mm[1]);
      if (!p) return send(res, 404, { error: "Product not found" });
      await store.setConfig("img:" + p.id, data);
      const url = `/api/product-image/${p.id}?v=${Date.now()}`;
      p.imageHome = p.imageCatalog = p.imageDetail = p.image5g = url;
      await products.saveAll(store, list);
      return send(res, 200, { product: p });
    }

    // --- parties (suppliers), purchases, expenses ---
    const rid = () => crypto.randomBytes(4).toString("hex");
    const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));
    const amt = v => Math.max(0, Math.min(100_000_000, Math.round(Number(v) || 0)));
    const payStatus = p => (p.paid >= p.total ? "Paid" : p.paid > 0 ? "Partial" : "Unpaid");
    if (pathname === "/api/admin/parties" || pathname.startsWith("/api/admin/parties/")) {
      const parties = (await store.getConfig("parties")) || [];
      const purchases = (await store.getConfig("purchases")) || [];
      const stats = pid => purchases.filter(x => x.partyId === pid && !x.cancelled).reduce((a, x) => ({ billed: a.billed + x.total, paid: a.paid + x.paid, bills: a.bills + 1 }), { billed: 0, paid: 0, bills: 0 });
      if (m === "GET" && pathname === "/api/admin/parties") return send(res, 200, { parties: parties.map(p => { const s = stats(p.id); return { ...p, ...s, due: s.billed - s.paid }; }) });
      const build = (b, e) => {
        const name = String(b.name ?? e.name ?? "").trim().slice(0, 80);
        if (!name) throw new Error("Party name is required");
        const phone = String(b.phone ?? e.phone ?? "").replace(/\D/g, "").slice(-10);
        if (phone && phone.length !== 10) throw new Error("Phone must be 10 digits");
        return { ...e, id: e.id || rid(), name, phone, gstin: String(b.gstin ?? e.gstin ?? "").trim().toUpperCase().slice(0, 20), address: String(b.address ?? e.address ?? "").trim().slice(0, 200), createdAt: e.createdAt || new Date().toISOString() };
      };
      if (m === "POST" && pathname === "/api/admin/parties") {
        let p; try { p = build(body, {}); } catch (e) { return send(res, 400, { error: e.message }); }
        parties.unshift(p); await store.setConfig("parties", parties); return send(res, 201, { party: p });
      }
      if ((mm = pathname.match(/^\/api\/admin\/parties\/([\w-]+)$/))) {
        const i = parties.findIndex(x => x.id === mm[1]);
        if (i < 0) return send(res, 404, { error: "Party not found" });
        if (m === "PUT") {
          try { parties[i] = build(body, parties[i]); } catch (e) { return send(res, 400, { error: e.message }); }
          await store.setConfig("parties", parties); return send(res, 200, { party: parties[i] });
        }
        if (m === "DELETE") {
          if (purchases.some(x => x.partyId === mm[1])) return send(res, 409, { error: "This party has purchase bills and cannot be removed" });
          parties.splice(i, 1); await store.setConfig("parties", parties); return send(res, 200, { ok: true });
        }
      }
    }
    if (pathname === "/api/admin/purchases" || pathname.startsWith("/api/admin/purchases/")) {
      const purchases = (await store.getConfig("purchases")) || [];
      if (m === "GET" && pathname === "/api/admin/purchases") return send(res, 200, { purchases: purchases.map(p => ({ ...p, status: p.cancelled ? "Cancelled" : payStatus(p) })) });
      if (m === "POST" && pathname === "/api/admin/purchases") {
        const parties = (await store.getConfig("parties")) || [];
        const party = parties.find(x => x.id === body.partyId);
        if (!party) return send(res, 400, { error: "Choose a supplier" });
        const date = isDate(body.date) ? body.date : new Date().toISOString().slice(0, 10);
        const plist = await products.loadAll(store);
        const raw = Array.isArray(body.items) ? body.items.slice(0, 60) : [];
        if (!raw.length) return send(res, 400, { error: "Add at least one item" });
        const items = [];
        for (const it of raw) {
          const p = plist.find(x => x.id === it.productId);
          if (!p) return send(res, 400, { error: "Unknown product in bill" });
          const qty = Math.max(1, Math.min(100000, parseInt(it.qty, 10) || 0));
          const cost = amt(it.cost);
          if (!qty || cost < 1) return send(res, 400, { error: "Enter quantity and cost for " + p.name });
          items.push({ productId: p.id, name: p.name, qty, cost });
        }
        const total = items.reduce((t, x) => t + x.qty * x.cost, 0);
        const paid = Math.min(total, amt(body.paid));
        const payMode = ["Cash", "UPI", "Card", "Bank"].includes(body.payMode) ? body.payMode : "Cash";
        const now = new Date().toISOString();
        const bill = { id: rid(), partyId: party.id, partyName: party.name, invoiceNo: String(body.invoiceNo || "").trim().slice(0, 40), date, items, total, paid, note: String(body.note || "").slice(0, 200), createdAt: now,
          payments: paid ? [{ at: now, amount: paid, payMode }] : [] };
        for (const it of items) { const p = plist.find(x => x.id === it.productId); if (p.stock !== null && p.stock !== undefined) p.stock += it.qty; p.cost = it.cost; }
        await products.saveAll(store, plist);
        purchases.unshift(bill); await store.setConfig("purchases", purchases);
        return send(res, 201, { purchase: { ...bill, status: payStatus(bill) } });
      }
      if (m === "POST" && (mm = pathname.match(/^\/api\/admin\/purchases\/([\w-]+)\/pay$/))) {
        const b = purchases.find(x => x.id === mm[1]);
        if (!b || b.cancelled) return send(res, 404, { error: "Bill not found" });
        const a = Math.min(b.total - b.paid, amt(body.amount));
        if (a < 1) return send(res, 400, { error: "Enter a valid amount (max " + (b.total - b.paid) + ")" });
        b.paid += a; b.payments.push({ at: new Date().toISOString(), amount: a, payMode: ["Cash", "UPI", "Card", "Bank"].includes(body.payMode) ? body.payMode : "Cash" });
        await store.setConfig("purchases", purchases);
        return send(res, 200, { purchase: { ...b, status: payStatus(b) } });
      }
      if (m === "DELETE" && (mm = pathname.match(/^\/api\/admin\/purchases\/([\w-]+)$/))) {
        const b = purchases.find(x => x.id === mm[1]);
        if (!b) return send(res, 404, { error: "Bill not found" });
        if (!b.cancelled) {
          const plist = await products.loadAll(store);
          for (const it of b.items) { const p = plist.find(x => x.id === it.productId); if (p && p.stock !== null && p.stock !== undefined) p.stock = Math.max(0, p.stock - it.qty); }
          await products.saveAll(store, plist);
          b.cancelled = true;
          await store.setConfig("purchases", purchases);
        }
        return send(res, 200, { ok: true });
      }
    }
    const EXPENSE_CATS = ["Rent", "Salary", "Electricity", "Transport", "Marketing", "Repairs & Maintenance", "Tea & Food", "Other"];
    if (pathname === "/api/admin/expenses" || pathname.startsWith("/api/admin/expenses/")) {
      const list = (await store.getConfig("expenses")) || [];
      if (m === "GET") return send(res, 200, { expenses: list, categories: EXPENSE_CATS });
      if (m === "POST" && pathname === "/api/admin/expenses") {
        const amount = amt(body.amount);
        if (amount < 1) return send(res, 400, { error: "Enter the amount" });
        if (!EXPENSE_CATS.includes(body.category)) return send(res, 400, { error: "Choose a category" });
        const e = { id: rid(), date: isDate(body.date) ? body.date : new Date().toISOString().slice(0, 10), category: body.category, amount,
          payMode: ["Cash", "UPI", "Card", "Bank"].includes(body.payMode) ? body.payMode : "Cash", note: String(body.note || "").slice(0, 200), createdAt: new Date().toISOString() };
        if (body.status === "Pending") { e.status = "Pending"; e.paid = false; }
        else { e.status = "Approved"; e.paid = body.paid !== false; if (e.paid) e.paidDate = e.date; }
        list.unshift(e); await store.setConfig("expenses", list); return send(res, 201, { expense: e });
      }
      if (m === "PATCH" && (mm = pathname.match(/^\/api\/admin\/expenses\/([\w-]+)$/))) {
        const x = list.find(y => y.id === mm[1]);
        if (!x) return send(res, 404, { error: "Expense not found" });
        const today = new Date().toISOString().slice(0, 10);
        if (body.status !== undefined) {
          if (!["Pending", "Approved", "Rejected"].includes(body.status)) return send(res, 400, { error: "Invalid status" });
          x.status = body.status; x.decidedAt = new Date().toISOString();
          if (body.status !== "Approved") { x.paid = false; delete x.paidDate; }
        }
        if (body.paid !== undefined) {
          if ((x.status || "Approved") !== "Approved") return send(res, 409, { error: "Approve the expense first" });
          x.paid = !!body.paid;
          if (x.paid) { x.paidDate = isDate(body.paidDate) ? body.paidDate : today; if (["Cash", "UPI", "Card", "Bank"].includes(body.payMode)) x.payMode = body.payMode; } else delete x.paidDate;
        }
        await store.setConfig("expenses", list); return send(res, 200, { expense: x });
      }
      if (m === "DELETE" && (mm = pathname.match(/^\/api\/admin\/expenses\/([\w-]+)$/))) {
        const i = list.findIndex(x => x.id === mm[1]);
        if (i < 0) return send(res, 404, { error: "Expense not found" });
        list.splice(i, 1); await store.setConfig("expenses", list); return send(res, 200, { ok: true });
      }
    }

    // --- HR & payroll: employees, attendance, advances, salary ---
    const ATT = ["Present", "Late", "Half", "Leave", "Absent"];
    const isMonth = x => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(x || ""));
    const todayStr = () => new Date().toISOString().slice(0, 10);
    const MODES = ["Cash", "UPI", "Card", "Bank"];
    const calcPay = (emp, month, att, advs, pays) => {
      const [y, mo] = month.split("-").map(Number);
      const days = new Date(y, mo, 0).getDate();
      let present = 0, half = 0, leave = 0, absent = 0, late = 0;
      for (let d = 1; d <= days; d++) {
        const key = `${month}-${String(d).padStart(2, "0")}`;
        const v = (att[key] || {})[emp.id];
        if (v === "Present" || v === "Late") { present++; if (v === "Late") late++; } else if (v === "Half") half++; else if (v === "Leave") leave++; else if (v === "Absent") absent++;
      }
      const payable = present + half * 0.5 + leave;
      const gross = Math.round((emp.salary / days) * payable);
      const advances = advs.filter(a => a.empId === emp.id).reduce((t, a) => t + a.amount, 0);
      return { days, present, late, half, leave, absent, payable, gross, advances, net: Math.max(0, gross - advances), payment: pays.find(p => p.empId === emp.id) || null };
    };
    if (m === "GET" && pathname === "/api/admin/hr") {
      const q = new URL(req.url, "http://x").searchParams;
      const month = isMonth(q.get("month")) ? q.get("month") : todayStr().slice(0, 7);
      const emps = (await store.getConfig("employees")) || [];
      const attAll = (await store.getConfig("attendance")) || {};
      const att = Object.fromEntries(Object.entries(attAll).filter(([d]) => d.startsWith(month)));
      const advs = ((await store.getConfig("advances")) || []).filter(a => a.date.startsWith(month));
      const pays = ((await store.getConfig("payroll")) || []).filter(p => p.month === month);
      const shown = emps.filter(e => e.active !== false || pays.some(p => p.empId === e.id));
      return send(res, 200, { month, employees: emps, attendance: att, advances: advs, payments: pays, payroll: shown.map(e => ({ empId: e.id, ...calcPay(e, month, att, advs, pays) })) });
    }
    if (pathname === "/api/admin/employees" || pathname.startsWith("/api/admin/employees/")) {
      const emps = (await store.getConfig("employees")) || [];
      const build = (b, e) => {
        const name = String(b.name ?? e.name ?? "").trim().slice(0, 80);
        if (!name) throw new Error("Employee name is required");
        const salary = amt(b.salary ?? e.salary);
        if (salary < 1) throw new Error("Enter the monthly salary");
        const phone = String(b.phone ?? e.phone ?? "").replace(/\D/g, "").slice(-10);
        if (phone && phone.length !== 10) throw new Error("Phone must be 10 digits");
        const joinDate = isDate(b.joinDate) ? b.joinDate : (e.joinDate || todayStr());
        return { ...e, id: e.id || rid(), name, role: String(b.role ?? e.role ?? "").trim().slice(0, 40), phone, salary, joinDate, active: b.active === undefined ? e.active !== false : !!b.active, createdAt: e.createdAt || new Date().toISOString() };
      };
      if (m === "POST" && pathname === "/api/admin/employees") {
        let e; try { e = build(body, {}); } catch (err) { return send(res, 400, { error: err.message }); }
        emps.push(e); await store.setConfig("employees", emps); return send(res, 201, { employee: e });
      }
      if ((mm = pathname.match(/^\/api\/admin\/employees\/([\w-]+)$/))) {
        const i = emps.findIndex(x => x.id === mm[1]);
        if (i < 0) return send(res, 404, { error: "Employee not found" });
        if (m === "PUT") {
          try { emps[i] = build(body, emps[i]); } catch (err) { return send(res, 400, { error: err.message }); }
          await store.setConfig("employees", emps); return send(res, 200, { employee: emps[i] });
        }
        if (m === "DELETE") {
          const pays = (await store.getConfig("payroll")) || [];
          if (pays.some(p => p.empId === mm[1])) return send(res, 409, { error: "This employee has salary records. Mark them inactive instead." });
          emps.splice(i, 1); await store.setConfig("employees", emps); return send(res, 200, { ok: true });
        }
      }
    }
    if (m === "PUT" && pathname === "/api/admin/attendance") {
      if (!isDate(body.date)) return send(res, 400, { error: "Choose a date" });
      if (body.date > new Date(Date.now() + 864e5).toISOString().slice(0, 10)) return send(res, 400, { error: "You cannot mark attendance for a future date" });
      const emps = (await store.getConfig("employees")) || [];
      const att = (await store.getConfig("attendance")) || {};
      const day = att[body.date] || {};
      for (const [eid, v] of Object.entries(body.marks || {})) {
        if (!emps.some(e => e.id === eid)) return send(res, 400, { error: "Unknown employee" });
        if (v === "" || v === null) delete day[eid];
        else if (ATT.includes(v)) day[eid] = v;
        else return send(res, 400, { error: "Invalid attendance status" });
      }
      if (Object.keys(day).length) att[body.date] = day; else delete att[body.date];
      await store.setConfig("attendance", att);
      return send(res, 200, { ok: true });
    }
    if (m === "POST" && pathname === "/api/admin/advances") {
      const emps = (await store.getConfig("employees")) || [];
      const emp = emps.find(e => e.id === body.empId);
      if (!emp) return send(res, 400, { error: "Choose an employee" });
      const amount = amt(body.amount);
      if (amount < 1) return send(res, 400, { error: "Enter the advance amount" });
      const date = isDate(body.date) ? body.date : todayStr();
      const pays = (await store.getConfig("payroll")) || [];
      if (pays.some(p => p.empId === emp.id && p.month === date.slice(0, 7))) return send(res, 409, { error: "Salary for that month is already paid" });
      const payMode = MODES.includes(body.payMode) ? body.payMode : "Cash";
      const exps = (await store.getConfig("expenses")) || [];
      const exp = { id: rid(), date, category: "Salary", amount, payMode, note: "Advance - " + emp.name, createdAt: new Date().toISOString() };
      exps.unshift(exp); await store.setConfig("expenses", exps);
      const advs = (await store.getConfig("advances")) || [];
      const adv = { id: rid(), empId: emp.id, empName: emp.name, date, amount, note: String(body.note || "").slice(0, 120), payMode, expenseId: exp.id };
      advs.unshift(adv); await store.setConfig("advances", advs);
      return send(res, 201, { advance: adv });
    }
    if (m === "DELETE" && (mm = pathname.match(/^\/api\/admin\/advances\/([\w-]+)$/))) {
      const advs = (await store.getConfig("advances")) || [];
      const i = advs.findIndex(x => x.id === mm[1]);
      if (i < 0) return send(res, 404, { error: "Advance not found" });
      const pays = (await store.getConfig("payroll")) || [];
      if (pays.some(p => p.empId === advs[i].empId && p.month === advs[i].date.slice(0, 7))) return send(res, 409, { error: "Salary for that month is already paid. Undo the payment first." });
      const [gone] = advs.splice(i, 1);
      await store.setConfig("advances", advs);
      await store.setConfig("expenses", ((await store.getConfig("expenses")) || []).filter(x => x.id !== gone.expenseId));
      return send(res, 200, { ok: true });
    }
    if (m === "POST" && pathname === "/api/admin/payroll/pay") {
      const emps = (await store.getConfig("employees")) || [];
      const emp = emps.find(e => e.id === body.empId);
      if (!emp) return send(res, 400, { error: "Choose an employee" });
      if (!isMonth(body.month)) return send(res, 400, { error: "Choose a month" });
      const pays = (await store.getConfig("payroll")) || [];
      if (pays.some(p => p.empId === emp.id && p.month === body.month)) return send(res, 409, { error: "Salary for this month is already paid" });
      const att = (await store.getConfig("attendance")) || {};
      const advs = ((await store.getConfig("advances")) || []).filter(a => a.date.startsWith(body.month));
      const c = calcPay(emp, body.month, att, advs, []);
      if (c.net < 1) return send(res, 400, { error: "Nothing to pay: net salary is ₹0. Check attendance and advances." });
      const payMode = MODES.includes(body.payMode) ? body.payMode : "Cash";
      const exps = (await store.getConfig("expenses")) || [];
      const exp = { id: rid(), date: todayStr(), category: "Salary", amount: c.net, payMode, note: `Salary ${body.month} - ${emp.name}`, createdAt: new Date().toISOString() };
      exps.unshift(exp); await store.setConfig("expenses", exps);
      const pay = { id: rid(), empId: emp.id, empName: emp.name, role: emp.role, month: body.month, salary: emp.salary, days: c.days, payable: c.payable, present: c.present, half: c.half, leave: c.leave, absent: c.absent, gross: c.gross, advances: c.advances, net: c.net, payMode, paidAt: new Date().toISOString(), expenseId: exp.id };
      pays.unshift(pay); await store.setConfig("payroll", pays);
      return send(res, 201, { payment: pay });
    }
    if (m === "DELETE" && (mm = pathname.match(/^\/api\/admin\/payroll\/([\w-]+)$/))) {
      const pays = (await store.getConfig("payroll")) || [];
      const i = pays.findIndex(x => x.id === mm[1]);
      if (i < 0) return send(res, 404, { error: "Payment not found" });
      const [gone] = pays.splice(i, 1);
      await store.setConfig("payroll", pays);
      await store.setConfig("expenses", ((await store.getConfig("expenses")) || []).filter(x => x.id !== gone.expenseId));
      return send(res, 200, { ok: true });
    }

    // --- leave management ---
    const LEAVE_TYPES = ["Casual", "Sick", "Unpaid"];
    const getPolicy = async () => ({ Casual: 12, Sick: 6, ...((await store.getConfig("leavePolicy")) || {}) });
    const datesBetween = (a, b) => { const out = []; let d = new Date(a + "T00:00:00Z"); const e = new Date(b + "T00:00:00Z"); while (d <= e) { out.push(d.toISOString().slice(0, 10)); d = new Date(d.getTime() + 864e5); } return out; };
    const paidMonthsOf = async (empId, dates) => { const pays = (await store.getConfig("payroll")) || []; return [...new Set(dates.map(d => d.slice(0, 7)))].filter(mo => pays.some(p => p.empId === empId && p.month === mo)); };
    const usedDays = (leaves, empId, type, year, exceptId) => leaves.filter(l => l.empId === empId && l.type === type && l.status === "Approved" && l.from.slice(0, 4) === String(year) && l.id !== exceptId).reduce((t, l) => t + l.days, 0);
    const leaveStatus = l => (l.type === "Unpaid" ? "Absent" : "Leave");
    const applyLeave = async l => {
      const att = (await store.getConfig("attendance")) || {};
      l.marked = [];
      for (const d of datesBetween(l.from, l.to)) {
        const cur = (att[d] || {})[l.empId];
        if (cur === "Present" || cur === "Half") continue; // already worked that day
        (att[d] = att[d] || {})[l.empId] = leaveStatus(l); l.marked.push(d);
      }
      await store.setConfig("attendance", att);
    };
    const revertLeave = async l => {
      const att = (await store.getConfig("attendance")) || {};
      for (const d of l.marked || []) { if (att[d] && att[d][l.empId] === leaveStatus(l)) { delete att[d][l.empId]; if (!Object.keys(att[d]).length) delete att[d]; } }
      l.marked = [];
      await store.setConfig("attendance", att);
    };
    // returns an error message, or null when the leave was approved
    const approveLeave = async (l, leaves) => {
      const locked = await paidMonthsOf(l.empId, datesBetween(l.from, l.to));
      if (locked.length) return `Salary for ${locked.join(", ")} is already paid. Undo that payment first.`;
      if (l.type !== "Unpaid") {
        const quota = (await getPolicy())[l.type] || 0, used = usedDays(leaves, l.empId, l.type, l.from.slice(0, 4), l.id);
        if (used + l.days > quota) return `Not enough ${l.type} leave. ${Math.max(0, quota - used)} day(s) left this year.`;
      }
      await applyLeave(l);
      l.status = "Approved"; l.decidedAt = new Date().toISOString();
      return null;
    };
    if (m === "GET" && pathname === "/api/admin/leaves") {
      const q = new URL(req.url, "http://x").searchParams;
      const year = /^\d{4}$/.test(q.get("year") || "") ? q.get("year") : todayStr().slice(0, 4);
      const leaves = (await store.getConfig("leaves")) || [];
      const policy = await getPolicy();
      const emps = ((await store.getConfig("employees")) || []).filter(e => e.active !== false);
      const balances = emps.map(e => {
        const row = { empId: e.id, name: e.name, role: e.role, unpaid: usedDays(leaves, e.id, "Unpaid", year) };
        for (const t of ["Casual", "Sick"]) { const used = usedDays(leaves, e.id, t, year); row[t] = { quota: policy[t], used, left: Math.max(0, policy[t] - used) }; }
        return row;
      });
      return send(res, 200, { year, leaves, policy, balances, types: LEAVE_TYPES });
    }
    if (m === "PUT" && pathname === "/api/admin/leave-policy") {
      const p = { Casual: Math.max(0, Math.min(365, parseInt(body.Casual, 10) || 0)), Sick: Math.max(0, Math.min(365, parseInt(body.Sick, 10) || 0)) };
      await store.setConfig("leavePolicy", p);
      return send(res, 200, { policy: p });
    }
    if (m === "POST" && pathname === "/api/admin/leaves") {
      const emp = ((await store.getConfig("employees")) || []).find(e => e.id === body.empId);
      if (!emp) return send(res, 400, { error: "Choose an employee" });
      if (!LEAVE_TYPES.includes(body.type)) return send(res, 400, { error: "Choose a leave type" });
      if (!isDate(body.from) || !isDate(body.to) || body.to < body.from) return send(res, 400, { error: "Choose valid From and To dates" });
      const days = datesBetween(body.from, body.to).length;
      if (days > 60) return send(res, 400, { error: "A single leave can be at most 60 days" });
      const leaves = (await store.getConfig("leaves")) || [];
      const overlap = leaves.find(l => l.empId === emp.id && ["Pending", "Approved"].includes(l.status) && !(body.to < l.from || body.from > l.to));
      if (overlap) return send(res, 409, { error: `${emp.name} already has a leave from ${overlap.from} to ${overlap.to}` });
      const l = { id: rid(), empId: emp.id, empName: emp.name, type: body.type, from: body.from, to: body.to, days, reason: String(body.reason || "").trim().slice(0, 200), status: "Pending", createdAt: new Date().toISOString(), marked: [] };
      if (body.approve) { const err = await approveLeave(l, leaves); if (err) return send(res, 409, { error: err }); }
      leaves.unshift(l); await store.setConfig("leaves", leaves);
      return send(res, 201, { leave: l });
    }
    if ((mm = pathname.match(/^\/api\/admin\/leaves\/([\w-]+)$/))) {
      const leaves = (await store.getConfig("leaves")) || [];
      const l = leaves.find(x => x.id === mm[1]);
      if (!l) return send(res, 404, { error: "Leave not found" });
      if (m === "PATCH") {
        const to = body.status;
        if (!["Pending", "Approved", "Rejected"].includes(to)) return send(res, 400, { error: "Invalid status" });
        if (l.status === "Approved" && to !== "Approved") {
          const locked = await paidMonthsOf(l.empId, l.marked || []);
          if (locked.length) return send(res, 409, { error: `Salary for ${locked.join(", ")} is already paid. Undo that payment first.` });
          await revertLeave(l);
        }
        if (to === "Approved" && l.status !== "Approved") { const err = await approveLeave(l, leaves); if (err) return send(res, 409, { error: err }); }
        l.status = to; l.decidedAt = new Date().toISOString(); if (body.note !== undefined) l.note = String(body.note).slice(0, 200);
        await store.setConfig("leaves", leaves);
        return send(res, 200, { leave: l });
      }
      if (m === "DELETE") {
        if (l.status === "Approved") {
          const locked = await paidMonthsOf(l.empId, l.marked || []);
          if (locked.length) return send(res, 409, { error: `Salary for ${locked.join(", ")} is already paid. Undo that payment first.` });
          await revertLeave(l);
        }
        await store.setConfig("leaves", leaves.filter(x => x.id !== l.id));
        return send(res, 200, { ok: true });
      }
    }

    // --- shift scheduling ---
    const DEFAULT_SHIFTS = [{ name: "Morning", start: "09:00", end: "17:00" }, { name: "Evening", start: "13:00", end: "21:00" }, { name: "Full day", start: "09:00", end: "21:00" }];
    if (m === "GET" && pathname === "/api/admin/shifts") {
      const c = (await store.getConfig("shifts")) || {};
      return send(res, 200, { shifts: c.shifts || DEFAULT_SHIFTS, roster: c.roster || {} });
    }
    if (m === "PUT" && pathname === "/api/admin/shifts") {
      const shifts = (Array.isArray(body.shifts) ? body.shifts : []).slice(0, 10).map(x => ({ name: String(x.name || "").trim().slice(0, 30), start: String(x.start || ""), end: String(x.end || "") }));
      if (!shifts.length) return send(res, 400, { error: "Add at least one shift" });
      if (shifts.some(x => !x.name || !/^([01]\d|2[0-3]):[0-5]\d$/.test(x.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(x.end))) return send(res, 400, { error: "Every shift needs a name and valid start and end times" });
      if (new Set(shifts.map(x => x.name.toLowerCase())).size !== shifts.length) return send(res, 400, { error: "Shift names must be different" });
      const emps = (await store.getConfig("employees")) || [];
      const roster = {};
      for (const [eid, days] of Object.entries(body.roster || {})) {
        if (!emps.some(e => e.id === eid)) continue;
        roster[eid] = {};
        for (let d = 0; d < 7; d++) {
          const v = (days || {})[d];
          if (v === "" || v === undefined || v === null) roster[eid][d] = "";
          else if (shifts.some(x => x.name === v)) roster[eid][d] = v;
          else return send(res, 400, { error: "Unknown shift in roster" });
        }
      }
      await store.setConfig("shifts", { shifts, roster });
      return send(res, 200, { shifts, roster });
    }

    // --- deals ---
    if (m === "GET" && pathname === "/api/admin/deals") return send(res, 200, { deals: await products.loadDeals(store), types: products.DEAL_TYPES });
    if (m === "POST" && pathname === "/api/admin/deals") {
      let d; try { d = products.buildDeal(body, null, await products.loadAll(store)); } catch (e) { return send(res, 400, { error: e.message }); }
      const list = await products.loadDeals(store); list.unshift(d); await products.saveDeals(store, list);
      return send(res, 201, { deal: d });
    }
    if ((mm = pathname.match(/^\/api\/admin\/deals\/([\w-]+)$/))) {
      const list = await products.loadDeals(store);
      const i = list.findIndex(x => x.id === mm[1]);
      if (i < 0) return send(res, 404, { error: "Deal not found" });
      if (m === "PUT") {
        try { list[i] = products.buildDeal(body, list[i], await products.loadAll(store)); } catch (e) { return send(res, 400, { error: e.message }); }
        await products.saveDeals(store, list); return send(res, 200, { deal: list[i] });
      }
      if (m === "DELETE") { list.splice(i, 1); await products.saveDeals(store, list); return send(res, 200, { ok: true }); }
    }

    // --- point of sale (walk-in billing) ---
    if (m === "POST" && pathname === "/api/admin/sales") {
      const list = await products.loadAll(store);
      const raw = Array.isArray(body.items) ? body.items.slice(0, 40) : [];
      if (!raw.length) return send(res, 400, { error: "Add at least one item" });
      const lines = [];
      for (const it of raw) {
        const p = list.find(x => x.id === it.productId);
        if (!p) return send(res, 400, { error: "Unknown product in bill" });
        const qty = Math.max(1, Math.min(100, parseInt(it.qty, 10) || 1));
        const unit = it.unitPrice === undefined || it.unitPrice === "" ? p.price : Math.max(0, Math.round(Number(it.unitPrice) || 0));
        lines.push({ key: "pos|" + p.id, productId: p.id, brand: String(p.brand).toUpperCase(), name: p.name,
          variant: String(it.variant || "").slice(0, 60) || p.subtitle || "Standard", price: unit, qty, image: p.imageHome });
      }
      try { products.checkStock(list, lines); } catch (e) { return send(res, 409, { error: e.message }); }
      const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
      const discount = Math.max(0, Math.min(subtotal, Math.round(Number(body.discount) || 0)));
      const phone10 = normPhone(body.phone);
      const buyer = phone10.length === 10 ? await store.findUserByPhone(phone10) : null;
      const payMode = ["Cash", "UPI", "Card"].includes(body.payMode) ? body.payMode : "Cash";
      const now = new Date().toISOString();
      const order = {
        id: newId(), userId: buyer ? buyer.id : null, source: "pos",
        customer: { name: String(body.customerName || (buyer && buyer.name) || "Walk-in customer").trim().slice(0, 80), phone: phone10.length === 10 ? "+91 " + phone10.slice(0, 5) + " " + phone10.slice(5) : "", email: "" },
        items: lines, subtotal, bankOffer: 0, exchangeCredit: 0, discount, total: subtotal - discount,
        deliveryMode: "Pickup", address: null, paymentMethod: "store", payMode, paymentStatus: "paid",
        status: "Delivered", createdAt: now, deliveredAt: now, note: String(body.note || "").slice(0, 200),
        history: [{ at: now, event: "Counter sale (" + payMode + ")" }]
      };
      await products.reserve(store, lines);
      while (!(await store.createRecord("order", order))) order.id = newId();
      return send(res, 201, { order });
    }

    if (m === "GET" && pathname === "/api/admin/lookup") {
      const phone10 = normPhone(new URL(req.url, "http://x").searchParams.get("phone"));
      const u = phone10.length === 10 ? await store.findUserByPhone(phone10) : null;
      return send(res, 200, { customer: u ? { name: u.name, phone: u.phone } : null });
    }

    // --- reporting ---
    if (m === "GET" && pathname === "/api/admin/summary") {
      const [orders, tickets, users, plist] = await Promise.all([store.listRecords("order", undefined, 1000), store.listRecords("ticket", undefined, 1000), store.listUsers(), products.loadAll(store)]);
      const byStatus = {};
      orders.forEach(o => { byStatus[o.status] = (byStatus[o.status] || 0) + 1; });
      const today = istDate(new Date().toISOString());
      const month = istDate(new Date().toISOString()).slice(3);
      const earning = orders.filter(o => o.status !== "Cancelled" && o.paymentStatus === "paid");
      const tracked = plist.filter(p => p.active !== false && p.stock !== null && p.stock !== undefined);
      return send(res, 200, {
        orders: orders.length, ordersToday: orders.filter(o => istDate(o.createdAt) === today).length,
        revenue: earning.reduce((s, o) => s + o.total, 0),
        salesToday: earning.filter(o => istDate(o.createdAt) === today).reduce((s, o) => s + o.total, 0),
        salesMonth: earning.filter(o => istDate(o.createdAt).slice(3) === month).reduce((s, o) => s + o.total, 0),
        pendingPayment: orders.filter(o => o.status === "Awaiting Payment").length,
        activeOrders: orders.filter(o => !["Delivered", "Cancelled"].includes(o.status)).length,
        activeTickets: tickets.filter(t => !TICKET_CLOSED.includes(t.status)).length,
        waitingTickets: tickets.filter(t => t.status === "Waiting").length,
        customers: users.length, byStatus, smsEnabled: sms.enabled, ownerAlerts: !!OWNER_PHONE,
        payables: ((await store.getConfig("purchases")) || []).filter(x => !x.cancelled).reduce((t, x) => t + x.total - x.paid, 0) + ((await store.getConfig("expenses")) || []).filter(x => (x.status || "Approved") === "Approved" && x.paid === false).reduce((t, x) => t + x.amount, 0),
        expensesTotal: ((await store.getConfig("expenses")) || []).filter(x => (x.status || "Approved") === "Approved").reduce((t, x) => t + x.amount, 0),
        expensesMonth: ((await store.getConfig("expenses")) || []).filter(x => (x.status || "Approved") === "Approved").filter(x => x.date.slice(0, 7) === new Date().toISOString().slice(0, 7)).reduce((t, x) => t + x.amount, 0),
        products: plist.length, lowStock: tracked.filter(p => p.stock > 0 && p.stock <= (p.lowStockAt || settings.lowStock)).length,
        outOfStock: tracked.filter(p => p.stock <= 0).length
      });
    }
    if (m === "GET" && pathname === "/api/admin/orders") {
      return send(res, 200, { orders: await store.listRecords("order", undefined, 1000), statuses: ORDER_STATUSES });
    }
    if (pathname === "/api/admin/service-pricing") {
      if (m === "GET") return send(res, 200, { pricing: catalog.currentPricing(), defaults: catalog.PRICE_DEFAULTS, services: catalog.DATA.repairServices.map(s => ({ id: s.id, name: s.name })), brands: Object.keys(catalog.DATA.repairBrands) });
      if (m === "PUT") {
        const out = { services: {}, brands: {} };
        for (const s of catalog.DATA.repairServices) {
          const v = Number(body.services && body.services[s.id]);
          if (!Number.isFinite(v) || v < 0 || v > 1000000) return send(res, 400, { error: "Enter a valid price for " + s.name });
          out.services[s.id] = Math.round(v);
        }
        for (const b of Object.keys(catalog.DATA.repairBrands)) {
          const v = Number(body.brands && body.brands[b]);
          if (!Number.isFinite(v) || v < 0.2 || v > 3) return send(res, 400, { error: "Brand price % for " + b + " must be between 20 and 300" });
          out.brands[b] = v;
        }
        await store.setConfig("servicePricing", out);
        catalog.applyPricing(out);
        return send(res, 200, { pricing: catalog.currentPricing() });
      }
    }
    if (m === "GET" && pathname === "/api/admin/tickets") {
      return send(res, 200, { tickets: await store.listRecords("ticket", undefined, 1000), statuses: TICKET_STATUSES, settings, services: catalog.DATA.repairServices.map(s => ({ id: s.id, name: s.name, basePrice: s.basePrice })), brands: Object.keys(catalog.DATA.repairBrands) });
    }
    if (m === "GET" && pathname === "/api/admin/customers") {
      const [users, orders] = await Promise.all([store.listUsers(), store.listRecords("order", undefined, 1000)]);
      const agg = {};
      orders.filter(o => o.userId && o.status !== "Cancelled").forEach(o => {
        const a = (agg[o.userId] = agg[o.userId] || { orders: 0, spent: 0 });
        a.orders++; if (o.paymentStatus === "paid") a.spent += o.total;
      });
      return send(res, 200, { customers: users.map(u => ({ id: u.id, name: u.name, phone: u.phone, email: u.email, createdAt: u.createdAt, orders: (agg[u.id] || {}).orders || 0, spent: (agg[u.id] || {}).spent || 0 })) });
    }

    // --- service desk: book a slot for a walk-in / phone customer ---
    if (m === "POST" && pathname === "/api/admin/tickets") {
      const brand = String(body.brand || "");
      let q;
      try { q = catalog.repairQuote({ serviceId: body.serviceId, brand, quick: true }); } catch (e) { return send(res, 400, { error: e.message }); }
      const date = String(body.date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return send(res, 400, { error: "Choose a date" });
      const slot = String(body.slot || "");
      if (!settings.slots.includes(slot)) return send(res, 400, { error: "Choose a time slot" });
      const name = String(body.customerName || "").trim().slice(0, 80);
      const phone10 = normPhone(body.phone);
      if (!name || phone10.length !== 10) return send(res, 400, { error: "Customer name and a 10-digit phone number are required" });
      if (await slotFull(date, slot, settings)) return send(res, 409, { error: "That slot is full. Pick another time." });
      const buyer = await store.findUserByPhone(phone10);
      const model = String(body.model || "").trim().slice(0, 60);
      const price = body.price === undefined || body.price === "" ? q.price : Math.max(0, Math.round(Number(body.price) || 0));
      const ticket = {
        id: newId(), userId: buyer ? buyer.id : null, source: "walkin",
        customer: { name, phone: "+91 " + phone10.slice(0, 5) + " " + phone10.slice(5) },
        title: `${brand}${model ? " " + model : ""} — ${catalog.DATA.repairServices.find(s => s.id === body.serviceId).name}`,
        subtitle: `${String(body.mode || "Store Visit").slice(0, 20)} • ${date} at ${slot}`,
        price, date, slot, notes: String(body.notes || "").slice(0, 300),
        status: "Accepted", createdAt: new Date().toISOString(),
        history: [{ at: new Date().toISOString(), event: "Booked at service desk" }]
      };
      while (!(await store.createRecord("ticket", ticket))) ticket.id = newId();
      if (sms.enabled) { await notifyCustomer(ticket, ticketSms.created(ticket)); await store.saveRecord("ticket", ticket); }
      return send(res, 201, { ticket });
    }
    if (m === "GET" && pathname === "/api/admin/slots") {
      const date = new URL(req.url, "http://x").searchParams.get("date") || "";
      const all = (await store.listRecords("ticket", undefined, 2000)).filter(t => t.date === date && !["Cancelled", "Rejected"].includes(t.status));
      return send(res, 200, { date, capacity: settings.slotCapacity, slots: settings.slots.map(s => ({ slot: s, booked: all.filter(t => t.slot === s).length })) });
    }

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
        // keep stock in step: cancelling returns it, un-cancelling takes it again
        if (body.status === "Cancelled" && prevStatus !== "Cancelled" && !order.stockReleased) {
          await products.release(store, order.items); order.stockReleased = true;
        } else if (prevStatus === "Cancelled" && body.status !== "Cancelled" && order.stockReleased) {
          try { await products.reserve(store, order.items); order.stockReleased = false; } catch (e) { return send(res, 409, { error: "Cannot reopen: " + e.message }); }
        }
        order.status = body.status;
        if (body.status === "Delivered") {
          order.deliveredAt = new Date().toISOString();
          if (order.paymentMethod === "store") order.paymentStatus = "paid";
        }
        order.history.push({ at: new Date().toISOString(), event: "Status → " + body.status });
        if (body.notify !== false && body.status !== prevStatus && order.customer.phone) await notifyCustomer(order, orderSms.status(order, body.status));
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
      // owner can edit the booking: date, time slot, price, customer, job title, notes
      const edits = [];
      if (body.date !== undefined || body.slot !== undefined || body.price !== undefined || body.customerName !== undefined || body.phone !== undefined || body.title !== undefined || body.notes !== undefined) {
        const set = await getSettings();
        const nd = body.date !== undefined ? String(body.date || "") : (t.date || "");
        const ns = body.slot !== undefined ? String(body.slot || "") : (t.slot || "");
        if (nd && !/^\d{4}-\d{2}-\d{2}$/.test(nd)) return send(res, 400, { error: "Enter a valid date" });
        if (ns && !set.slots.includes(ns) && ns !== t.slot) return send(res, 400, { error: "Choose a valid time slot" });
        if (nd && ns && (nd !== t.date || ns !== t.slot)) {
          const all = await store.listRecords("ticket", undefined, 2000);
          const used = all.filter(x => x.id !== t.id && x.date === nd && x.slot === ns && !["Cancelled", "Rejected"].includes(x.status)).length;
          if (used >= set.slotCapacity) return send(res, 409, { error: "That slot is full. Pick another time." });
        }
        const resched = (nd !== (t.date || "")) || (ns !== (t.slot || ""));
        if (resched) {
          const modeStr = String(t.subtitle || "Store Visit").split(" • ")[0];
          t.date = nd || null; t.slot = ns || null;
          if (nd && ns) t.subtitle = `${modeStr} • ${nd} at ${ns}`;
          edits.push(`Rescheduled to ${nd} ${ns}`);
        }
        if (body.price !== undefined && body.price !== "") {
          const p = Math.max(0, Math.round(Number(body.price)));
          if (!Number.isFinite(p)) return send(res, 400, { error: "Enter a valid price" });
          if (p !== t.price) { edits.push(`Price Rs.${t.price} → Rs.${p}`); t.price = p; }
        }
        if (body.customerName !== undefined) { const n = String(body.customerName).trim().slice(0, 80); if (n) { t.customer = { ...(t.customer || {}), name: n }; } }
        if (body.phone !== undefined && String(body.phone).trim()) {
          const d10 = String(body.phone).replace(/\D/g, "").slice(-10);
          if (d10.length !== 10) return send(res, 400, { error: "Phone must be 10 digits" });
          t.customer = { ...(t.customer || {}), phone: "+91 " + d10.slice(0, 5) + " " + d10.slice(5) };
        }
        if (body.title !== undefined && String(body.title).trim()) t.title = String(body.title).trim().slice(0, 120);
        if (body.notes !== undefined) t.notes = String(body.notes).slice(0, 300);
        (t.history = t.history || []).push({ at: new Date().toISOString(), event: "Edited by owner" + (edits.length ? ": " + edits.join(", ") : "") });
        if (resched && body.notify !== false) await notifyCustomer(t, ascii(`HySpark: Your repair #${t.id} is scheduled for ${t.date} ${t.slot || ""}. Call ${process.env.STORE_PHONE || "us"} for changes.`));
      }
      if (body.status !== undefined) {
        if (!TICKET_STATUSES.includes(body.status)) return send(res, 400, { error: "Invalid status" });
        const prevT = t.status;
        t.status = body.status;
        (t.history = t.history || []).push({ at: new Date().toISOString(), event: "Status → " + body.status });
        if (body.notify !== false && body.status !== prevT) await notifyCustomer(t, ticketSms.status(t, body.status));
      }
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
    const plist = await products.loadAll(store);
    try { priced = catalog.priceCart(body.items, plist, await products.loadDeals(store)); } catch (e) { return send(res, 400, { error: e.message }); }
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
    try { await products.reserve(store, priced.lines); } catch (e) { return send(res, 409, { error: e.message }); }
    order.source = "online";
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
    const settings = await getSettings();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? String(body.date) : null;
    const slot = date && settings.slots.includes(String(body.slot || "")) ? String(body.slot) : null;
    if (date && slot && (await slotFull(date, slot, settings))) return send(res, 409, { error: "That time slot is full. Please pick another slot." });
    const ticket = {
      id: newId(), userId: user.id, source: "online", customer: { name: user.name, phone: user.phone },
      ...q, date, slot, status: "Waiting", createdAt: new Date().toISOString(),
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
  ".ico": "image/x-icon", ".svg": "image/svg+xml", ".webp": "image/webp", ".webmanifest": "application/manifest+json"
};
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === "/admin" || rel === "/admin.html" || rel === "/owner") { res.writeHead(302, { Location: "/owner/" }); return res.end(); }
  if (rel.endsWith("/")) rel += "index.html";
  const isOwner = rel.startsWith("/owner/");
  const root = isOwner ? OWNER_DIR : FRONTEND_DIR;
  const file = path.normalize(path.join(root, isOwner ? rel.slice(6) : rel));
  if (!file.startsWith(root)) return send(res, 403, { error: "Forbidden" });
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
    console.log(`HySpark running on http://localhost:${PORT} (payments: ${razorpayOn ? "razorpay" : "store-only"}, otp: ${otpMode}, sms: ${sms.provider || "off"}, owner: /owner/)`));
}
