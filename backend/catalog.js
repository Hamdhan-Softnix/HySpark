// Server-side catalogue & pricing. The server never trusts prices sent by the browser:
// it re-prices every cart line from the same data file the storefront uses.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function loadData() {
  const candidates = [path.join(__dirname, "data.js"), path.join(__dirname, "..", "frontend", "js", "data.js")];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      const sandbox = { window: {} };
      vm.runInNewContext(fs.readFileSync(file, "utf8"), sandbox, { filename: file });
      return sandbox.window.HYSPARK_DATA;
    }
  }
  throw new Error("catalog data.js not found");
}
const DATA = loadData();

// Owner-editable repair catalogue: services with variants (each with its own price) and phone brands with model lists.
const clone = o => JSON.parse(JSON.stringify(o));
const REPAIR_DEFAULTS = {
  services: clone(DATA.repairServices || []),
  brands: Object.fromEntries(Object.entries(DATA.repairBrands || {}).map(([k, v]) => [k, (v.models || []).slice()]))
};
const DEFAULT_ICON = "assets/740a11d017b1aa98.svg";
function applyRepair(cfg) {
  const d = cfg && Array.isArray(cfg.services) && cfg.services.length ? cfg : null;
  const services = d ? d.services : REPAIR_DEFAULTS.services, brands = d && d.brands && Object.keys(d.brands).length ? d.brands : REPAIR_DEFAULTS.brands;
  DATA.repairServices = clone(services).map(s => {
    const def = REPAIR_DEFAULTS.services.find(x => x.id === s.id);
    s.icon = s.icon || (def && def.icon) || DEFAULT_ICON;
    s.active = s.active !== false;
    s.basePrice = Math.min(...s.variants.map(v => v.price));
    return s;
  });
  DATA.repairBrands = Object.fromEntries(Object.entries(brands).map(([k, models]) => [k, { modelLabel: k, multiplier: 1, models: models.slice() }]));
}
function currentRepair() {
  return {
    services: clone(DATA.repairServices).map(s => ({ id: s.id, name: s.name, time: s.time, icon: s.icon, active: s.active !== false, variants: s.variants })),
    brands: Object.fromEntries(Object.entries(DATA.repairBrands).map(([k, v]) => [k, v.models || []]))
  };
}
// validates the owner's catalogue; returns { error } or { value }
function cleanRepair(body) {
  const str = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
  const svcIn = body && body.services, brIn = body && body.brands;
  if (!Array.isArray(svcIn) || !svcIn.length || svcIn.length > 40) return { error: "Add at least one service" };
  const used = new Set(), services = [];
  for (const s of svcIn) {
    const name = str(s.name, 60); if (!name) return { error: "Every service needs a name" };
    let id = str(s.id, 40).replace(/[^\w-]/g, "") || ("svc-" + Math.random().toString(36).slice(2, 8));
    while (used.has(id)) id += "x"; used.add(id);
    if (!Array.isArray(s.variants) || !s.variants.length || s.variants.length > 20) return { error: name + ": add at least one option with a price" };
    const vu = new Set(), variants = [];
    for (const v of s.variants) {
      const vn = str(v.name, 60); if (!vn) return { error: name + ": every option needs a name" };
      const price = Number(v.price); if (!Number.isFinite(price) || price < 0 || price > 1000000) return { error: name + " / " + vn + ": enter a valid price" };
      let vid = str(v.id, 40).replace(/[^\w-]/g, "") || ("v-" + Math.random().toString(36).slice(2, 8));
      while (vu.has(vid)) vid += "x"; vu.add(vid);
      variants.push({ id: vid, name: vn, price: Math.round(price) });
    }
    services.push({ id, name, time: str(s.time, 30) || "Same day", icon: str(s.icon, 80) || undefined, active: s.active !== false, variants });
  }
  if (!brIn || typeof brIn !== "object" || !Object.keys(brIn).length || Object.keys(brIn).length > 60) return { error: "Add at least one phone brand" };
  const brands = {};
  for (const [k, list] of Object.entries(brIn)) {
    const bn = str(k, 30); if (!bn) return { error: "Brand name cannot be empty" };
    const models = [...new Set((Array.isArray(list) ? list : []).map(m => str(m, 60)).filter(Boolean))].slice(0, 500);
    brands[bn] = models;
  }
  return { value: { services, brands } };
}

const BANK_OFFER = 3000;
const clip = (v, n) => String(v ?? "").slice(0, n);

const MODEL_CATEGORIES = ["Temper", "Backcase"];
function priceCart(items, products = DATA.products, deals = DATA.deals || []) {
  if (!Array.isArray(items) || !items.length) throw new Error("Your cart is empty");
  if (items.length > 20) throw new Error("Too many items in cart");
  const lines = items.map(it => {
    const key = clip(it && it.key, 200);
    const qty = Math.max(1, Math.min(10, parseInt(it && it.qty, 10) || 1));
    if (key.startsWith("deal|")) {
      const d = deals.find(x => x.id === key.slice(5));
      if (!d || d.active === false) throw new Error("A deal in your cart is no longer available");
      return { key, productId: d.productId, brand: d.brand, name: d.title, variant: d.badge, price: d.dealPrice, qty, image: d.image };
    }
    const [pid, finish, size] = key.split("|");
    const p = products.find(x => x.id === pid);
    if (!p || p.active === false) throw new Error("An item in your cart is no longer available");
    const st = (p.storages || []).find(s => s.size === size);
    const price = st ? st.price : p.price;
    // tempered glass / back cases are made for one phone: the customer must tell us which
    let phoneModel = "";
    if (MODEL_CATEGORIES.includes(p.category)) {
      phoneModel = clip(it.phoneModel, 70).trim();
      if (!phoneModel) throw new Error("Please choose your phone model for " + p.name);
    }
    return {
      key, productId: p.id, brand: String(p.brand).toUpperCase(), name: p.name,
      variant: phoneModel ? clip("For " + phoneModel, 60) : (clip(it.variant, 60) || [size, finish].filter(Boolean).join(" • ")), price, qty, image: p.imageHome,
      ...(phoneModel ? { phoneModel } : {})
    };
  });
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  return { lines, subtotal };
}

// All exchange credits the storefront can legitimately produce.
function validExchangeValues() {
  const set = new Set([0]);
  for (const m of DATA.exchangeModels || []) {
    for (const c of DATA.exchangeConditions || []) set.add(Math.round((m.base * c.multiplier) / 100) * 100);
  }
  return set;
}

function computeTotals(subtotal, exchangeCredit) {
  const bankOffer = subtotal > 0 ? BANK_OFFER : 0;
  const credit = validExchangeValues().has(Number(exchangeCredit)) ? Number(exchangeCredit) : 0;
  const exchangeOff = Math.min(credit, Math.max(0, subtotal - bankOffer));
  const total = Math.max(0, subtotal - bankOffer - exchangeOff);
  return { bankOffer, exchangeOff, total };
}

function repairQuote({ serviceId, variantId, brand, model, mode, date, slot, quick }) {
  const srv = (DATA.repairServices || []).find(s => s.id === serviceId && s.active !== false);
  const b = DATA.repairBrands[brand];
  if (!srv || !b) throw new Error("Invalid repair service or brand");
  const variant = srv.variants.find(v => v.id === variantId) || srv.variants[0];
  const price = variant.price;
  const mdl = clip(model, 60);
  const what = `${srv.name}${srv.variants.length > 1 ? " (" + variant.name + ")" : ""}`;
  const who = `${brand}${mdl ? " " + mdl : ""}`;
  return quick
    ? { title: `${who} — ${what}`, subtitle: `Express Lab • ${srv.time}`, price, variant: variant.name }
    : { title: `${who} — ${what}`, subtitle: `${clip(mode, 20) || "Store Visit"} • ${clip(date, 12)} at ${clip(slot, 12)}`, price, variant: variant.name };
}

module.exports = { DATA, priceCart, computeTotals, repairQuote, applyRepair, currentRepair, cleanRepair, REPAIR_DEFAULTS };
