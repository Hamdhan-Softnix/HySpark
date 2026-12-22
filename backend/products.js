// Product catalogue stored in the database (owner can add/edit/price/stock). On first use it is
// seeded from the storefront's built-in data.js so nothing is lost.
const crypto = require("crypto");
const { DATA } = require("./catalog");

const CATEGORIES = ["Mobiles", "Charger", "Cable", "Neckband", "Earbuds", "Headphones", "Backcase", "Temper"];
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const money = v => Math.max(0, Math.min(10_000_000, Math.round(Number(v) || 0)));

async function loadAll(store) {
  let list = await store.getConfig("products");
  if (!Array.isArray(list)) {
    list = DATA.products.map(p => ({ ...JSON.parse(JSON.stringify(p)), stock: 10, active: true, seeded: true }));
    await store.setConfig("products", list);
  }
  return list;
}
const saveAll = (store, list) => store.setConfig("products", list);

// What the storefront receives: active products only.
const publicList = list => list.filter(p => p.active !== false);

function slugId(name) {
  const base = clip(name, 40).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "product";
  return base + "-" + crypto.randomBytes(2).toString("hex");
}

// Validates owner input and fills every field the storefront expects. `existing` = product being edited.
function build(input, existing) {
  const e = existing || {};
  const name = clip(input.name ?? e.name, 80);
  const brand = clip(input.brand ?? e.brand, 40);
  const category = CATEGORIES.includes(input.category ?? e.category) ? (input.category ?? e.category) : null;
  if (!name) throw new Error("Product name is required");
  if (!brand) throw new Error("Brand is required");
  if (!category) throw new Error("Choose a valid category");
  const price = money(input.price ?? e.price);
  if (price < 1) throw new Error("Price must be at least ₹1");

  let storages = e.storages;
  if (Array.isArray(input.storages)) {
    storages = input.storages.map(s => ({ size: clip(s.size, 30), price: money(s.price) })).filter(s => s.size && s.price > 0).slice(0, 8);
  }
  if (!storages || !storages.length) storages = [{ size: "Standard", price }];
  // single-variant product: the headline price edit applies to that variant
  else if (storages.length === 1 && input.price !== undefined && !Array.isArray(input.storages)) storages = [{ size: storages[0].size, price }];
  // keep the headline price in step with the cheapest variant
  const headline = Math.min(price, ...storages.map(s => s.price));
  let finishes = e.finishes;
  if (Array.isArray(input.finishes)) {
    finishes = input.finishes.map(f => ({
      label: clip(f.label || f.fullName, 24), fullName: clip(f.fullName || f.label, 40),
      color: /^#[0-9a-fA-F]{6}$/.test(f.color) ? f.color : "#1a1b23"
    })).filter(f => f.label).slice(0, 8);
  }
  if (!finishes || !finishes.length) finishes = [{ label: "Standard", fullName: "Standard", color: "#1a1b23" }];

  const stockRaw = input.stock ?? e.stock;
  const stock = stockRaw === null || stockRaw === "" || stockRaw === undefined ? null : Math.max(0, Math.min(100000, parseInt(stockRaw, 10) || 0));
  const badge = clip(input.badge ?? e.badge ?? "New", 24);
  const img = clip(input.image ?? e.imageHome, 400);
  const p = {
    ...e,
    id: e.id || slugId(name),
    name, brand, category,
    eyebrow: `${category.toUpperCase()} • ${brand.toUpperCase()}`,
    detailEyebrow: `${brand.toUpperCase()} • ${category === "Mobiles" ? "SEALED BOX" : "GENUINE ACCESSORY"}`,
    subtitle: clip(input.subtitle ?? e.subtitle, 100),
    price: headline,
    badge, badgeTone: (input.badgeTone ?? e.badgeTone) === "red" ? "red" : "green",
    is5g: category === "Mobiles" ? !!(input.is5g ?? e.is5g) : false,
    rating: clip(input.rating ?? e.rating ?? "New", 20) || "New",
    emiText: clip(input.emiText ?? e.emiText ?? "In stock at Ramanathapuram showroom", 140),
    finishes, storages,
    specs: Array.isArray(e.specs) ? e.specs : [],
    stock,
    cost: input.cost === undefined ? e.cost : (money(input.cost) || undefined),
    lowStockAt: Math.max(0, parseInt(input.lowStockAt ?? e.lowStockAt, 10) || 0) || undefined,
    active: input.active === undefined ? e.active !== false : !!input.active,
    trending: input.trending === undefined ? !!e.trending : !!input.trending,
    updatedAt: new Date().toISOString()
  };
  if (img) { p.imageHome = img; p.imageCatalog = img; p.imageDetail = img; p.image5g = img; }
  if (!p.imageHome) throw new Error("Add a product image");
  return p;
}

// Stock helpers. A product with stock === null is not tracked (unlimited).
function checkStock(list, lines) {
  const need = {};
  for (const l of lines) need[l.productId] = (need[l.productId] || 0) + l.qty;
  for (const [pid, qty] of Object.entries(need)) {
    const p = list.find(x => x.id === pid);
    if (!p) continue;
    if (p.active === false) throw new Error(`${p.name} is no longer available`);
    if (p.stock !== null && p.stock !== undefined && p.stock < qty) {
      throw new Error(p.stock <= 0 ? `${p.name} is out of stock` : `Only ${p.stock} left of ${p.name}`);
    }
  }
  return need;
}
async function reserve(store, lines) {
  const list = await loadAll(store);
  const need = checkStock(list, lines);
  for (const [pid, qty] of Object.entries(need)) {
    const p = list.find(x => x.id === pid);
    if (p && p.stock !== null && p.stock !== undefined) p.stock -= qty;
  }
  await saveAll(store, list);
}
async function release(store, lines) {
  const list = await loadAll(store);
  for (const l of lines) {
    const p = list.find(x => x.id === l.productId);
    if (p && p.stock !== null && p.stock !== undefined) p.stock += l.qty;
  }
  await saveAll(store, list);
}

// ---- deals (offers shown on the Deals page) ----
const DEAL_TYPES = ["Price Drops", "Bank Offer"];
async function loadDeals(store) {
  let list = await store.getConfig("deals");
  if (!Array.isArray(list)) {
    list = (DATA.deals || []).map(d => ({ ...d, active: true }));
    await store.setConfig("deals", list);
  }
  return list;
}
const saveDeals = (store, list) => store.setConfig("deals", list);
function buildDeal(input, existing, plist) {
  const e = existing || {};
  const prod = plist.find(p => p.id === (input.productId ?? e.productId));
  if (!prod) throw new Error("Choose a product for this deal");
  const title = clip(input.title ?? e.title ?? prod.name, 80);
  if (!title) throw new Error("Deal title is required");
  const dealPrice = money(input.dealPrice ?? e.dealPrice), oldPrice = money(input.oldPrice ?? e.oldPrice ?? prod.price);
  if (dealPrice < 1) throw new Error("Deal price must be at least ₹1");
  if (oldPrice < dealPrice) throw new Error("Old price must be higher than the deal price");
  const type = DEAL_TYPES.includes(input.type ?? e.type) ? (input.type ?? e.type) : "Price Drops";
  return {
    ...e, id: e.id || "deal-" + crypto.randomBytes(3).toString("hex"),
    productId: prod.id, brand: String(prod.brand).toUpperCase(), title,
    badge: clip(input.badge ?? e.badge ?? ("Save ₹" + (oldPrice - dealPrice).toLocaleString("en-IN")), 30),
    badgeTone: (input.badgeTone ?? e.badgeTone) === "red" ? "red" : "green",
    dealPrice, oldPrice, type, image: prod.imageHome,
    active: input.active === undefined ? e.active !== false : !!input.active
  };
}

module.exports = { DEAL_TYPES, loadDeals, saveDeals, buildDeal, CATEGORIES, loadAll, saveAll, publicList, build, reserve, release, checkStock };
