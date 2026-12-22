// HySpark Mobiles — backend (zero dependencies: Node built-ins only).
// Serves the frontend and exposes a JSON API for auth + per-user data.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const FRONTEND_DIR = path.join(__dirname, "..", "frontend");
const DATA_DIR = process.env.DATA_DIR || (process.env.VERCEL ? require("os").tmpdir() : path.join(__dirname, "data"));
const DB_FILE = path.join(DATA_DIR, "db.json");
const SECRET = process.env.JWT_SECRET ||
  (process.env.VERCEL ? require("crypto").createHash("sha256").update("hyspark|" + (process.env.VERCEL_PROJECT_ID || "") + (process.env.VERCEL_URL || "")).digest("hex") : loadOrCreateSecret());
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadOrCreateSecret() {
  const dir = process.env.DATA_DIR || (process.env.VERCEL ? require("os").tmpdir() : path.join(__dirname, "data"));
  const file = path.join(dir, ".secret");
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8");
  const s = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(file, s);
  return s;
}

// ---------- tiny JSON "database" ----------
let db = { users: [], states: {} };
try {
  db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
} catch (_) { /* first run */ }

let writeTimer = null;
function persist() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    const tmp = DB_FILE + ".tmp";
    fs.writeFile(tmp, JSON.stringify(db), err => {
      if (!err) fs.rename(tmp, DB_FILE, () => { });
    });
  }, 100);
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
function sign(data) { return crypto.createHmac("sha256", SECRET).update(data).digest("base64url"); }
function makeToken(userId) {
  const body = b64({ uid: userId, exp: Date.now() + TOKEN_TTL_MS });
  return `${body}.${sign(body)}`;
}
function readToken(token) {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = sign(body);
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
function send(res, status, body, headers = {}) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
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
function authUser(req) {
  const h = req.headers.authorization || "";
  const uid = readToken(h.startsWith("Bearer ") ? h.slice(7) : "");
  return uid ? db.users.find(u => u.id === uid) : null;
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

  if (m === "POST" && pathname === "/api/auth/signup") {
    const name = String(body.name || "").trim();
    const phone = normPhone(body.phone);
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!name) return send(res, 400, { error: "Name is required" });
    if (phone.length !== 10) return send(res, 400, { error: "Enter a valid 10-digit mobile number" });
    if (password.length < 6) return send(res, 400, { error: "Password must be at least 6 characters" });
    if (db.users.some(u => normPhone(u.phone) === phone || (email && u.email === email))) {
      return send(res, 409, { error: "An account with this phone/email already exists" });
    }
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
    db.users.push(user);
    persist();
    return send(res, 201, { token: makeToken(user.id), user: publicUser(user), state: null });
  }

  if (m === "POST" && pathname === "/api/auth/login") {
    const id = String(body.identifier || "").trim().toLowerCase();
    const password = String(body.password || "");
    const phone = normPhone(id);
    const user = db.users.find(u => (u.email && u.email === id) || (phone.length === 10 && normPhone(u.phone) === phone));
    if (!user || !verifyPassword(password, user.password)) {
      return send(res, 401, { error: "Invalid phone/email or password" });
    }
    return send(res, 200, { token: makeToken(user.id), user: publicUser(user), state: db.states[user.id] || null });
  }

  // Demo mobile OTP login: any 4+ digit code for a registered phone number.
  if (m === "POST" && pathname === "/api/auth/otp") {
    const phone = normPhone(body.phone);
    const otp = String(body.otp || "");
    if (!/^\d{4,6}$/.test(otp)) return send(res, 400, { error: "Enter a valid OTP" });
    const user = db.users.find(u => normPhone(u.phone) === phone);
    if (!user) return send(res, 404, { error: "No account found for this number. Please sign up first." });
    return send(res, 200, { token: makeToken(user.id), user: publicUser(user), state: db.states[user.id] || null });
  }

  const user = authUser(req);
  if (!user) return send(res, 401, { error: "Not authenticated" });

  if (m === "GET" && pathname === "/api/me") {
    return send(res, 200, { user: publicUser(user), state: db.states[user.id] || null });
  }

  if (m === "PUT" && pathname === "/api/state") {
    const next = {};
    for (const k of STATE_KEYS) if (k in body) next[k] = body[k];
    db.states[user.id] = { ...(db.states[user.id] || {}), ...next };
    persist();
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
