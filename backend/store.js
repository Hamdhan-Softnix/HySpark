// Storage layer. Uses Upstash Redis (REST API, no dependencies) when configured,
// otherwise falls back to a local JSON file (for local development).
const fs = require("fs");
const path = require("path");
const os = require("os");

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

function redisStore() {
  async function cmd(...args) {
    const res = await fetch(REDIS_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + REDIS_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(args)
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error("Redis: " + (data.error || res.status));
    return data.result;
  }
  const getJson = async key => { const v = await cmd("GET", key); return v ? JSON.parse(v) : null; };

  return {
    kind: "upstash-redis",
    async findUser(phone, email) {
      let id = await cmd("GET", "idx:phone:" + phone);
      if (!id && email) id = await cmd("GET", "idx:email:" + email);
      return id ? getJson("user:" + id) : null;
    },
    async findUserByPhone(phone) {
      const id = await cmd("GET", "idx:phone:" + phone);
      return id ? getJson("user:" + id) : null;
    },
    async findUserByEmail(email) {
      const id = await cmd("GET", "idx:email:" + email);
      return id ? getJson("user:" + id) : null;
    },
    async getUser(id) { return getJson("user:" + id); },
    // Returns false if phone/email already taken (atomic via SET NX).
    async createUser(user, phone) {
      if ((await cmd("SET", "idx:phone:" + phone, user.id, "NX")) !== "OK") return false;
      if (user.email && (await cmd("SET", "idx:email:" + user.email, user.id, "NX")) !== "OK") {
        await cmd("DEL", "idx:phone:" + phone);
        return false;
      }
      await cmd("SET", "user:" + user.id, JSON.stringify(user));
      return true;
    },
    async getState(id) { return getJson("state:" + id); },
    async setState(id, state) { await cmd("SET", "state:" + id, JSON.stringify(state)); },
    async getSecret(fallback) {
      const existing = await cmd("GET", "config:secret");
      if (existing) return existing;
      await cmd("SET", "config:secret", fallback, "NX");
      return cmd("GET", "config:secret");
    }
  };
}

function fileStore() {
  const dir = process.env.DATA_DIR || (process.env.VERCEL ? os.tmpdir() : path.join(__dirname, "data"));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "db.json");
  let db = { users: [], states: {}, secret: null };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch (_) { /* first run */ }
  let timer = null;
  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      fs.writeFile(file + ".tmp", JSON.stringify(db), err => { if (!err) fs.rename(file + ".tmp", file, () => { }); });
    }, 100);
  };
  const phoneOf = u => String(u.phone).replace(/\D/g, "").slice(-10);
  return {
    kind: "file",
    async findUserByPhone(phone) { return db.users.find(u => phoneOf(u) === phone) || null; },
    async findUserByEmail(email) { return db.users.find(u => u.email === email) || null; },
    async getUser(id) { return db.users.find(u => u.id === id) || null; },
    async createUser(user, phone) {
      if (db.users.some(u => phoneOf(u) === phone || (user.email && u.email === user.email))) return false;
      db.users.push(user); persist(); return true;
    },
    async getState(id) { return db.states[id] || null; },
    async setState(id, state) { db.states[id] = state; persist(); },
    async getSecret(fallback) {
      if (!db.secret) { db.secret = fallback; persist(); }
      return db.secret;
    }
  };
}

module.exports = REDIS_URL && REDIS_TOKEN ? redisStore() : fileStore();
