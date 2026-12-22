// HySpark Mobiles — backend (zero dependencies: Node built-ins only).
// Serves the frontend and exposes a JSON API for auth + per-user data.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const FRONTEND_DIR = path.join(__dirname, "..", "frontend");
const store = require("./store");
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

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
function b64(obj) { return Buffer.from(JSON.stringify(obj)).toString("base64url"); }
async function sign(data) { return crypto.createHmac("sha256", await getSecret()).update(data).digest("base64url"); }
async function makeToken(userId) {
  const body = b64({ uid: userId, exp: Date.now() + TOKEN_TTL_MS });
  return `${body}.${await sign(body)}`;
}
async function readToken(token) {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = await sign(body);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    return p.exp > Date.now() ? p.uid : null;
  } catch (_) { return null; }
}
function normPhone(p) { return String(p || "").replace(/\D/g, "").slice(-10); }
function publicUser(u) {
  return { id: u.id, name: u.name, initials: u.initials, phone: u.phone, email: u.email, city: u.city };
}

// ---------- http helpers ----------
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};

// Naive per-IP rate limit for auth endpoints (best effort; resets per server instance).
const hits = new Map();
function rateLimited(req) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const now = Date.now();
  const rec = (hits.get(ip) || []).filter(t => now - t < 60_000);
  rec.push(now);
  hits.set(ip, rec);
  if (hits.size > 5000) hits.clear();
  return rec.length > 20;
}

function send(res, status, body, headers = {}) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...headers });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > 1_000_000) { reject(new Error("too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); }
      catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}
async function authUser(req) {
  const h = req.headers.authorization || "";
  const uid = await readToken(h.startsWith("Bearer ") ? h.slice(7) : "");
  return uid ? store.getUser(uid) : null;
}

const STATE_KEYS = ["cart", "deliveryMode", "exchangeCredit", "orders", "repairTickets", "addresses", "paymentMethods", "customProducts"];

// ---------- API ----------
async function handleApi(req, res, pathname) {
  const m = req.method;
  if (pathname === "/api/health") return send(res, 200, { ok: true });

  let body = {};
  if (m === "POST" || m === "PUT") {
    try { body = await readBody(req); } catch (_) { return send(res, 400, { error: "Invalid JSON body" }); }
  }

  if (m === "POST" && pathname.startsWith("/api/auth/") && rateLimited(req)) {
    return send(res, 429, { error: "Too many attempts. Please wait a minute and try again." });
  }

  if (m === "POST" && pathname === "/api/auth/signup") {
    const name = String(body.name || "").trim();
    const phone = normPhone(body.phone);
    const email = String(body.email || "").trim().toLowerCase();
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
    return send(res, 201, { token: await makeToken(user.id), user: publicUser(user), state: null });
  }

  if (m === "POST" && pathname === "/api/auth/login") {
    const id = String(body.identifier || "").trim().toLowerCase();
    const password = String(body.password || "");
    const phone = normPhone(id);
    const user = (id.includes("@") ? await store.findUserByEmail(id) : null) || (phone.length === 10 ? await store.findUserByPhone(phone) : null);
    if (!user || !verifyPassword(password, user.password)) {
      return send(res, 401, { error: "Invalid phone/email or password" });
    }
    return send(res, 200, { token: await makeToken(user.id), user: publicUser(user), state: await store.getState(user.id) });
  }

  // Demo mobile OTP login: any 4+ digit code for a registered phone number.
  if (m === "POST" && pathname === "/api/auth/otp") {
    const phone = normPhone(body.phone);
    const otp = String(body.otp || "");
    if (!/^\d{4,6}$/.test(otp)) return send(res, 400, { error: "Enter a valid OTP" });
    const user = await store.findUserByPhone(phone);
    if (!user) return send(res, 404, { error: "No account found for this number. Please sign up first." });
    return send(res, 200, { token: await makeToken(user.id), user: publicUser(user), state: await store.getState(user.id) });
  }

  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "Not authenticated" });

  if (m === "GET" && pathname === "/api/me") {
    return send(res, 200, { user: publicUser(user), state: await store.getState(user.id) });
  }

  if (m === "PUT" && pathname === "/api/state") {
    const next = {};
    for (const k of STATE_KEYS) if (k in body) next[k] = body[k];
    await store.setState(user.id, { ...((await store.getState(user.id)) || {}), ...next });
    return send(res, 200, { ok: true });
  }

  send(res, 404, { error: "Not found" });
}

// ---------- static files ----------
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg",
  ".ico": "image/x-icon", ".webp": "image/webp"
};
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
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
  http.createServer(handler).listen(PORT, () => console.log(`HySpark running on http://localhost:${PORT}`));
}
