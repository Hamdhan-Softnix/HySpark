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

// Owner-editable service prices: base price per service (the Apple price) and a price % per brand.
const PRICE_DEFAULTS = {
  services: Object.fromEntries((DATA.repairServices || []).map(s => [s.id, s.basePrice])),
  brands: Object.fromEntries(Object.entries(DATA.repairBrands || {}).map(([k, v]) => [k, v.multiplier]))
};
function applyPricing(p) {
  p = p || {};
  for (const s of DATA.repairServices || []) { const v = Number(p.services && p.services[s.id]); s.basePrice = Number.isFinite(v) && v >= 0 ? Math.round(v) : PRICE_DEFAULTS.services[s.id]; }
  for (const [k, b] of Object.entries(DATA.repairBrands || {})) { const v = Number(p.brands && p.brands[k]); b.multiplier = Number.isFinite(v) && v >= 0.2 && v <= 3 ? v : PRICE_DEFAULTS.brands[k]; }
}
function currentPricing() {
  return {
    services: Object.fromEntries((DATA.repairServices || []).map(s => [s.id, s.basePrice])),
    brands: Object.fromEntries(Object.entries(DATA.repairBrands || {}).map(([k, v]) => [k, v.multiplier]))
  };
}

const BANK_OFFER = 3000;
const clip = (v, n) => String(v ?? "").slice(0, n);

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
    return {
      key, productId: p.id, brand: String(p.brand).toUpperCase(), name: p.name,
      variant: clip(it.variant, 60) || [size, finish].filter(Boolean).join(" • "), price, qty, image: p.imageHome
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

function repairQuote({ serviceId, brand, model, mode, date, slot, quick }) {
  const srv = (DATA.repairServices || []).find(s => s.id === serviceId);
  const b = DATA.repairBrands[brand];
  if (!srv || !b) throw new Error("Invalid repair service or brand");
  const raw = Math.round((srv.basePrice * b.multiplier) / 100) * 100 - 1;
  const price = brand === "Apple" ? srv.basePrice : Math.max(499, raw);
  const modelLabel = b.modelLabel;
  const mdl = clip(model, 60);
  return quick
    ? { title: `${brand}${mdl ? " " + mdl : ""} — ${srv.name}`, subtitle: `Express Lab • ${srv.time}`, price }
    : {
      title: `${mdl ? brand + " " + mdl : modelLabel} — ${srv.name}`,
      subtitle: `${clip(mode, 20) || "Store Visit"} • ${clip(date, 12)} at ${clip(slot, 12)}`,
      price
    };
}

module.exports = { DATA, priceCart, computeTotals, repairQuote, applyPricing, currentPricing, PRICE_DEFAULTS };
