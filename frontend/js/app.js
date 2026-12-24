// HySpark Mobiles — Full Interactive Web Application (16 Figma Views)
(function () {
  const DATA = window.HYSPARK_DATA;
  const STORAGE_KEY = "hyspark_mobiles_state_v1";

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function loadState() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          ...clone(DATA.initialState),
          ...parsed,
          customProducts: parsed.customProducts || []
        };
      }
    } catch (_) { }
    return { ...clone(DATA.initialState), customProducts: [] };
  }

  let state = loadState();

  // ---------- Backend API ----------
  const TOKEN_KEY = "hyspark_token";
  // Orders & repair tickets live on the server only (they cannot be edited from the browser).
  const SYNC_KEYS = ["cart", "deliveryMode", "exchangeCredit", "addresses", "paymentMethods", "customProducts"];
  let appConfig = { razorpayKeyId: null, otp: "off" };

  async function api(path, method = "GET", body) {
    const token = localStorage.getItem(TOKEN_KEY);
    const res = await fetch("/api" + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || "Request failed");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  let syncTimer = null;
  function syncToServer() {
    if (!localStorage.getItem(TOKEN_KEY) || !state.user.loggedIn) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      const payload = {};
      SYNC_KEYS.forEach(k => { payload[k] = state[k]; });
      api("/state", "PUT", payload).catch(err => {
        if (err.status === 401) { localStorage.removeItem(TOKEN_KEY); }
      });
    }, 400);
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) { }
    syncToServer();
  }

  // Apply an auth response ({ token, user, state }) to local state.
  function applyAuth(data) {
    localStorage.setItem(TOKEN_KEY, data.token);
    const base = clone(DATA.initialState);
    const fresh = data.state
      ? data.state
      : {
        cart: [], orders: [], repairTickets: [],
        addresses: base.addresses.filter(a => a.type === "store").map(a => ({ ...a, isDefault: true })),
        paymentMethods: [
          { id: "pay-upi", type: "upi", title: "UPI / QR at Store", subtitle: "Pay via any UPI app", status: "Default", isDefault: true },
          { id: "pay-card", type: "card", title: "Card / EMI at Store", subtitle: "Credit & debit cards accepted", status: "Eligible", isDefault: false }
        ]
      }; // brand-new account: no demo data
    state = {
      ...base,
      ...fresh,
      customProducts: (fresh.customProducts) || [],
      orders: data.orders || [],
      repairTickets: data.tickets || [],
      user: { ...base.user, ...data.user, loggedIn: true }
    };
    saveState();
  }

  async function loadConfig() {
    // fetched in parallel so the first paint is not delayed
    const [cfg, prods, deals] = await Promise.all([api("/config").catch(() => null), api("/products").catch(() => null), api("/deals").catch(() => null)]);
    if (cfg && cfg.repair && Array.isArray(cfg.repair.services) && cfg.repair.services.length) { // owner-managed services, options, prices and phone models
      DATA.repairServices = cfg.repair.services.filter(s => s.active !== false && s.variants && s.variants.length).map(s => ({ ...s, basePrice: Math.min(...s.variants.map(v => v.price)), icon: s.icon || "assets/740a11d017b1aa98.svg" }));
      if (cfg.repair.brands && Object.keys(cfg.repair.brands).length) DATA.repairBrands = Object.fromEntries(Object.entries(cfg.repair.brands).map(([k, models]) => [k, { modelLabel: k, multiplier: 1, models }]));
    }
    if (cfg) { appConfig = cfg; ui.payMethod = cfg.razorpayKeyId ? "online" : "store"; } else ui.payMethod = "store";
    if (prods && Array.isArray(prods.products) && prods.products.length) DATA.products = prods.products; // else keep bundled catalogue
    if (deals && Array.isArray(deals.deals)) DATA.deals = deals.deals;
  }

  // Re-read orders/tickets from the server (admin may have changed their status).
  async function refreshRemote() {
    if (!localStorage.getItem(TOKEN_KEY) || !state.user.loggedIn) return;
    try {
      const d = await api("/me");
      state.orders = d.orders || [];
      state.repairTickets = d.tickets || [];
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (_) { }
      render();
    } catch (_) { }
  }

  function upsertOrder(o) {
    const i = state.orders.findIndex(x => x.ref === o.ref);
    if (i >= 0) state.orders[i] = o; else state.orders.unshift(o);
  }

  function loadRazorpay() {
    return new Promise((resolve, reject) => {
      if (window.Razorpay) return resolve();
      const sc = document.createElement("script");
      sc.src = "https://checkout.razorpay.com/v1/checkout.js";
      sc.onload = resolve;
      sc.onerror = () => reject(new Error("Could not load the payment window. Check your internet connection."));
      document.head.appendChild(sc);
    });
  }

  // Opens Razorpay Checkout; verifies the payment on the server. Resolves true if paid.
  async function completePayment(rz) {
    await loadRazorpay();
    const result = await new Promise(resolve => {
      const box = new window.Razorpay({
        key: rz.keyId, amount: rz.amount, currency: rz.currency, name: rz.name,
        description: rz.description, order_id: rz.orderId, prefill: rz.prefill,
        theme: { color: "#E5322D" },
        handler: resp => resolve({ ok: true, resp }),
        modal: { ondismiss: () => resolve({ ok: false }) }
      });
      box.on("payment.failed", r => toast((r.error && r.error.description) || "Payment failed. Please try again."));
      box.open();
    });
    if (!result.ok) { toast("Payment not completed. You can pay later from My Orders."); return false; }
    const v = await api("/orders/verify", "POST", result.resp);
    upsertOrder(v.order);
    saveState();
    toast("Payment successful! Your order is confirmed.");
    return true;
  }

  async function restoreSession() {
    await loadConfig();
    if (!localStorage.getItem(TOKEN_KEY)) {
      state.user.loggedIn = false; // no server session -> must log in
      return;
    }
    try {
      const data = await api("/me");
      applyAuth({ token: localStorage.getItem(TOKEN_KEY), user: data.user, state: data.state, orders: data.orders, tickets: data.tickets });
    } catch (err) {
      if (err.status === 401) {
        localStorage.removeItem(TOKEN_KEY);
        state.user.loggedIn = false;
        saveState();
      }
    }
  }

  async function submitAuth(form, path, payload, welcome) {
    const btn = form.querySelector("button[type=submit]");
    if (btn) btn.disabled = true;
    try {
      const data = await api(path, "POST", payload);
      applyAuth(data);
      toast(welcome(data.user));
      closeModal();
      navigate("home");
      if (data.user.mustChange) openPasswordModal(true);
    } catch (err) {
      toast(err.message || "Something went wrong");
      if (btn) btn.disabled = false;
    }
  }

  // Transient UI state
  const ui = {
    homeBrand: "All",
    productCat: "All",
    productPrice: "All Prices",
    searchQuery: "",
    filter5g: "All 5G",
    filterDeal: "All Deals",
    orderFilter: "All",
    pdpFinishIdx: 0,
    pdpBrand: "Apple",
    pdpModelSel: "",
    pdpModelOther: "",
    pdpStorageIdx: 0,
    exchangeModelIdx: 0,
    exchangeCondition: "Flawless",
    serviceBrand: "Apple",
    serviceModel: "",
    serviceModelOther: "",
    serviceId: "screen",
    repairBrand: "Apple",
    repairModelSel: "",
    repairModelOther: "",
    repairServiceId: "screen",
    repairVariant: "",
    serviceVariants: {},
    repairMode: "Store Visit",
    repairDate: isoDate(new Date()),
    repairQuickDateIdx: 0,
    repairTimeSlot: "10:30 AM",
    payMethod: "store",
    showLoginPassword: false,
    showSignupPassword: false
  };

  function allProducts() {
    return [...DATA.products, ...(state.customProducts || [])];
  }

  const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const DAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  function isoDate(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function addDays(n) { const d = new Date(); d.setDate(d.getDate() + n); return d; }
  function longDate(d) { return String(d.getDate()).padStart(2, "0") + " " + MONTHS[d.getMonth()] + " " + d.getFullYear(); }

  function formatINR(num) {
    return "₹" + Number(num || 0).toLocaleString("en-IN");
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toast(message) {
    const root = document.getElementById("toast-root");
    if (!root) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3000);
  }

  function closeModal() {
    const root = document.getElementById("modal-root");
    if (root) root.innerHTML = "";
  }

  function getCartCount() {
    return state.cart.reduce((sum, item) => sum + item.qty, 0);
  }

  // Repair price = the price of the chosen option (e.g. AMOLED display, Type-C port). Same for every brand.
  function getVariant(srv, id) { return (srv.variants || []).find(v => v.id === id) || (srv.variants || [])[0] || { id: "", name: "", price: srv.basePrice || 0 }; }
  function getServicePrice(_brand, srv, variantId) { return getVariant(srv, variantId).price; }

  function getExchangeValue() {
    const model = DATA.exchangeModels[ui.exchangeModelIdx] || DATA.exchangeModels[0];
    const cond = DATA.exchangeConditions.find(c => c.name === ui.exchangeCondition) || DATA.exchangeConditions[0];
    return Math.round((model.base * cond.multiplier) / 100) * 100;
  }

  const isCheckout = () => getRoute().route === "checkout";
  const screenItems = () => (isCheckout() ? (ui.buyNow ? [ui.buyNow] : []) : state.cart);
  // Buy button: go straight to checkout with just this item (the cart is not touched)
  function buyNow(item) {
    const sp = DATA.products.find(x => x.id === item.productId);
    if (sp && sp.stock === 0) { toast("Sorry, this item is out of stock"); return; }
    ui.buyNow = { ...item, qty: 1 };
    navigate("checkout");
  }

  function addToCartItem(item) {
    const sp = DATA.products.find(x => x.id === item.productId);
    if (sp && sp.stock === 0) { toast("Sorry, this item is out of stock"); return; }
    const existing = state.cart.find(c => c.key === item.key);
    if (existing) {
      existing.qty += 1;
    } else {
      state.cart.push({ ...item, qty: 1 });
    }
    saveState();
    toast(`Added ${item.name} to cart`);
    render();
  }

  function getRoute() {
    const hash = window.location.hash.replace(/^#/, "") || "login";
    const [path, queryStr] = hash.split("?");
    const parts = path.split("/").filter(Boolean);
    const params = new URLSearchParams(queryStr || "");
    return { route: parts[0] || "home", sub: parts[1] || "", params };
  }

  function navigate(hash) {
    window.location.hash = hash.startsWith("#") ? hash : "#" + hash;
  }

  // ---------- Shared Header & Footer ----------
  function renderHeader(activeNav, options = {}) {
    const cartCount = getCartCount();
    const showSearch = options.showSearch !== false;
    const accountLabel = state.user.loggedIn ? state.user.name : "Login";
    const accountHref = state.user.loggedIn ? "#account" : "#login";

    return `
      <header class="site-header">
        <div class="container header-inner">
          <a href="#home" class="brand-link">
            <span class="brand-mark">HS</span>
            <span class="brand-text">
              <span class="brand-name">${esc(DATA.store.name)}</span>
              <span class="brand-loc">
                <img src="${DATA.assets.pin}" alt="" />
                <span>${esc(DATA.store.location)}</span>
              </span>
            </span>
          </a>

          <nav class="main-nav" aria-label="Main navigation">
            <a href="#home" class="nav-link ${activeNav === "home" ? "active" : ""}">Home</a>
            <a href="#products" class="nav-link ${activeNav === "products" ? "active" : ""}">Products</a>
            <a href="#service" class="nav-link ${activeNav === "service" ? "active" : ""}">Service</a>
            <a href="#book-repair" class="nav-link ${activeNav === "book-repair" ? "active" : ""}">Book Repair</a>
          </nav>

          <div class="header-actions">
            ${showSearch ? `
              <div class="header-search">
                <img src="${DATA.assets.search}" alt="" />
                <input
                  id="global-search-input"
                  type="search"
                  value="${esc(ui.searchQuery)}"
                  placeholder="${activeNav === "products" ? "Search iPhone, Samsung, OnePlus..." : "Search iPhone, Samsung, 5G..."}"
                  aria-label="Search smartphones and accessories"
                />
              </div>
            ` : ""}
            <a href="#cart" class="header-chip-btn ${activeNav === "cart" ? "active" : ""}">
              <img src="${activeNav === "cart" ? DATA.assets.cartActive : DATA.assets.cart}" alt="" />
              <span>Cart</span>
              <span class="cart-badge">${cartCount}</span>
            </a>
            <a href="${accountHref}" class="header-chip-btn header-account-chip ${activeNav === "account" ? "active" : ""}">
              <img src="${DATA.assets.user}" alt="" />
              <span class="header-account-label">${esc(accountLabel)}</span>
            </a>
          </div>
        </div>
      </header>
    `;
  }

  function renderFooter(activeNav = "") {
    const cartCount = getCartCount();
    return `
      <footer class="site-footer">
        <div class="container footer-inner">
          <span>${esc(DATA.store.fullName)} • ${esc(DATA.store.location)}</span>
          <span>${esc(DATA.store.phone)}</span>
        </div>
      </footer>
      <nav class="mobile-bottom-nav" aria-label="Mobile navigation">
        <a href="#home" class="mobile-nav-item ${activeNav === "home" ? "active" : ""}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
          <span>Home</span>
        </a>
        <a href="#products" class="mobile-nav-item ${activeNav === "products" ? "active" : ""}">
          <img src="${DATA.assets.phoneIcon}" alt="" style="width:18px;height:18px;" />
          <span>Products</span>
        </a>
        <a href="#service" class="mobile-nav-item ${activeNav === "service" ? "active" : ""}">
          <img src="${DATA.assets.repairIcon}" alt="" style="width:18px;height:18px;" />
          <span>Service</span>
        </a>
        <a href="#cart" class="mobile-nav-item ${activeNav === "cart" ? "active" : ""}">
          <img src="${activeNav === "cart" ? DATA.assets.cartActive : DATA.assets.cart}" alt="" style="width:18px;height:18px;" />
          <span>Cart (${cartCount})</span>
        </a>
        <a href="${state.user.loggedIn ? "#account" : "#login"}" class="mobile-nav-item ${activeNav === "account" ? "active" : ""}">
          <img src="${DATA.assets.user}" alt="" style="width:18px;height:18px;" />
          <span>Account</span>
        </a>
      </nav>
    `;
  }

  // ---------- Product Card Helper ----------
  function renderProductCard(p, options = {}) {
    const imgSrc = options.use5gImage ? (p.image5g || p.imageHome) : (options.useCatalogImage ? (p.imageCatalog || p.imageHome) : p.imageHome);
    const badgeLabel = options.use5gBadge ? (p.badge5g || p.badge) : p.badge;
    const badgeTone = options.use5gBadge ? (p.badge5gTone || p.badgeTone) : p.badgeTone;
    const eyebrow = options.showCategoryEyebrow ? p.eyebrow : p.brand.toUpperCase();

    return `
      <article class="product-card">
        <div>
          <div class="product-thumb-wrap" data-open-product="${esc(p.id)}">
            <img src="${esc(imgSrc)}" alt="${esc(p.name)}" loading="lazy" />
            ${badgeLabel ? `
              <span class="badge-pill ${badgeTone === "green" ? "badge-green" : "badge-red"} product-badge-pos">
                ${esc(badgeLabel)}
              </span>
            ` : ""}
          </div>
          <div class="product-body" data-open-product="${esc(p.id)}">
            <span class="eyebrow">${esc(eyebrow)}</span>
            <h3 class="h3-card">${esc(p.name)}</h3>
            <p class="subtext-sm">${esc(p.subtitle)}</p>
          </div>
        </div>
        <div class="product-footer">
          <span class="price-bold">${formatINR(p.price)}</span>
          <span style="display:flex;gap:6px;align-items:center;">
            <button type="button" class="btn-secondary btn-sm" data-cart-product="${esc(p.id)}" title="Add to cart" aria-label="Add to cart">+ Cart</button>
            <button type="button" class="btn-primary btn-sm" data-buy-product="${esc(p.id)}">Buy</button>
          </span>
        </div>
      </article>
    `;
  }

  // ---------- 1. HOME ----------
  function renderHome() {
    const trendingPhones = allProducts().filter(p => p.trending).filter(p =>
      ui.homeBrand === "All" ? true : p.brand.toLowerCase() === ui.homeBrand.toLowerCase()
    );
    const brands = ["All", "Apple", "Samsung", "OnePlus", "Nothing"];

    return `
      ${renderHeader("home", { showSearch: true })}
      <main class="container page-main home-gap">
        <section class="quick-actions-grid" aria-label="Quick actions">
          <a href="#5g" class="quick-action-card">
            <span class="icon-circle"><img src="${DATA.assets.phoneIcon}" alt="" /></span>
            <span>
              <strong class="h3-card" style="display:block;">5G Phones</strong>
              <span class="subtext-sm">Ready stock in store</span>
            </span>
          </a>
          <a href="#deals" class="quick-action-card">
            <span class="icon-circle"><img src="${DATA.assets.dealsIcon}" alt="" /></span>
            <span>
              <strong class="h3-card" style="display:block;">Deals</strong>
              <span class="subtext-sm">Up to ₹10,000 off</span>
            </span>
          </a>
          <a href="#exchange" class="quick-action-card">
            <span class="icon-circle"><img src="${DATA.assets.exchangeIcon}" alt="" /></span>
            <span>
              <strong class="h3-card" style="display:block;">Exchange</strong>
              <span class="subtext-sm">Instant old phone value</span>
            </span>
          </a>
          <a href="#service" class="quick-action-card">
            <span class="icon-circle"><img src="${DATA.assets.repairIcon}" alt="" /></span>
            <span>
              <strong class="h3-card" style="display:block;">Repair</strong>
              <span class="subtext-sm">60-min express lab</span>
            </span>
          </a>
        </section>

        <section class="hero-card" aria-label="Mega 5G Fest Promotion">
          <div class="hero-copy">
            <span class="badge-pill badge-white">MEGA 5G FEST</span>
            <h1 class="hero-title">Upgrade to 5G Today</h1>
            <p class="hero-subtitle">Up to ₹12,000 exchange bonus + No-Cost EMI across Apple, Samsung, OnePlus &amp; Nothing in Ramanathapuram.</p>
            <div class="hero-ctas">
              <a href="#products" class="hero-btn-white">
                <span>Shop Now</span>
                <img src="${DATA.assets.arrowRed}" alt="" />
              </a>
              <a href="#book-repair" class="hero-btn-ghost">Book Repair</a>
            </div>
          </div>
          <div class="hero-media">
            <img src="${DATA.assets.hero}" alt="Latest 5G smartphones at HySpark Mobiles" />
          </div>
        </section>

        <section style="display:flex;flex-direction:column;gap:16px;">
          <div class="section-header">
            <div class="section-header-left">
              <h2 class="h2-section">Trending Mobiles</h2>
              <div class="pill-tabs" role="tablist" aria-label="Filter by brand">
                ${brands.map(b => `
                  <button type="button" class="pill-tab ${ui.homeBrand === b ? "active" : ""}" data-home-brand="${b}">${b}</button>
                `).join("")}
              </div>
            </div>
            <a href="#products?cat=Mobiles" class="link-red">View All →</a>
          </div>
          <div class="grid-4">
            ${trendingPhones.map(p => renderProductCard(p)).join("")}
          </div>
        </section>

        <section style="display:flex;flex-direction:column;gap:16px;">
          <div class="section-header">
            <div>
              <h2 class="h2-section">Accessories &amp; Essentials</h2>
              <p class="subtext-sm">Original chargers, cables, audio &amp; protection in Ramanathapuram</p>
            </div>
            <a href="#products" class="link-red">View All Products →</a>
          </div>
          <div class="grid-4">
            ${DATA.accessoryCategories.map(cat => `
              <a href="#products?cat=${encodeURIComponent(cat.filter)}" class="product-card">
                <div>
                  <div class="product-thumb-wrap">
                    <img src="${esc(cat.img)}" alt="${esc(cat.name)}" loading="lazy" />
                  </div>
                  <div class="product-body">
                    <h3 class="h3-card">${esc(cat.name)}</h3>
                    <p class="subtext-sm">${esc(cat.desc)}</p>
                  </div>
                </div>
                <div class="product-footer">
                  <span class="link-red" style="font-size:12px;">View All →</span>
                </div>
              </a>
            `).join("")}
          </div>
        </section>

        <section class="repair-strip">
          <div class="repair-strip-left">
            <span class="icon-square size-48">
              <img src="${DATA.assets.shield}" alt="" style="width:24px;height:24px;" />
            </span>
            <div>
              <h2 class="h2-card">Need Mobile Repair?</h2>
              <p class="subtext">60-min express service in Ramanathapuram • 90-Day Warranty • ${esc(DATA.store.phone)}</p>
            </div>
          </div>
          <a href="#book-repair" class="btn-primary">Book Repair Slot</a>
        </section>
      </main>
      ${renderFooter("home")}
    `;
  }

  // ---------- 2. PRODUCTS ----------
  function renderProducts(params) {
    if (params && params.get("cat")) {
      ui.productCat = params.get("cat");
    }
    const categories = ["All", "Mobiles", "Charger", "Cable", "Headphones", "Earbuds", "Neckband", "Backcase", "Temper"];
    const priceRanges = ["All Prices", "Under ₹6k", "₹20k – ₹80k", "₹80k+"];

    const list = allProducts().filter(p => {
      if (ui.productCat !== "All" && p.category !== ui.productCat) return false;
      if (ui.productPrice === "Under ₹6k" && p.price >= 6000) return false;
      if (ui.productPrice === "₹20k – ₹80k" && (p.price < 20000 || p.price > 80000)) return false;
      if (ui.productPrice === "₹80k+" && p.price <= 80000) return false;
      if (ui.searchQuery.trim()) {
        const q = ui.searchQuery.trim().toLowerCase();
        const hay = `${p.name} ${p.brand} ${p.category} ${p.subtitle}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return `
      ${renderHeader("products", { showSearch: true })}
      <main class="container page-main">
        <div style="display:flex;flex-direction:column;gap:16px;">
          <div class="section-header">
            <div style="display:flex;align-items:baseline;gap:12px;">
              <h1 class="h1-page">All Products</h1>
              <span style="font-weight:600;font-size:14px;color:var(--text-secondary);">${list.length} items</span>
            </div>
       
          </div>

          <div class="section-header" style="gap:12px;">
            <div class="pill-tabs" role="tablist" aria-label="Filter by category">
              ${categories.map(c => `
                <button type="button" class="pill-tab ${ui.productCat === c ? "active" : ""}" data-prod-cat="${c}">${c}</button>
              `).join("")}
            </div>
            <div class="price-chips" role="tablist" aria-label="Filter by price range">
              ${priceRanges.map(pr => `
                <button type="button" class="price-chip ${ui.productPrice === pr ? "active" : ""}" data-prod-price="${pr}">${pr}</button>
              `).join("")}
            </div>
          </div>
        </div>

        ${list.length ? `
          <section class="grid-3">
            ${list.map(p => renderProductCard(p, { showCategoryEyebrow: true, useCatalogImage: true })).join("")}
          </section>
        ` : `
          <div class="card-panel" style="align-items:center;text-align:center;padding:48px 24px;">
            <h2 class="h2-card">No matching products found</h2>
            <p class="subtext">Try clearing your search or selecting another category or price filter.</p>
            <button type="button" id="reset-prod-filters" class="btn-primary">Reset Filters</button>
          </div>
        `}
      </main>
      ${renderFooter("products")}
    `;
  }

  // ---------- 3. PRODUCT DETAIL ----------
  function renderProductDetail(productId) {
    const products = allProducts();
    const p = products.find(item => item.id === productId) || products[0];
    const finishes = p.finishes && p.finishes.length ? p.finishes : [{ label: "Standard", fullName: "Standard Edition", color: "#1a1b23" }];
    const storages = p.storages && p.storages.length ? p.storages : [{ size: "Standard", price: p.price }];

    const fIdx = Math.min(ui.pdpFinishIdx, finishes.length - 1);
    const sIdx = Math.min(ui.pdpStorageIdx, storages.length - 1);
    const selectedFinish = finishes[fIdx];
    const selectedStorage = storages[sIdx];
    const activePrice = selectedStorage.price;

    return `
      ${renderHeader("products", { showSearch: false })}
      <main class="container page-main">
        <nav class="breadcrumb" aria-label="Breadcrumb">
          <a href="#home">Home</a>
          <span>/</span>
          <a href="#products">Products</a>
          <span>/</span>
          <span class="current">${esc(p.name)}</span>
        </nav>

        <div class="split-12" style="gap:32px;">
          <div class="col-span-5" style="display:flex;flex-direction:column;gap:16px;">
            <div class="pdp-gallery">
              <img src="${esc(p.imageDetail || p.imageHome)}" alt="${esc(p.name)}" />
              <span class="badge-pill badge-green product-badge-pos">
                <span class="dot-green"></span>
                <span>In Stock • Ramanathapuram</span>
              </span>
            </div>
            <div class="specs-grid">
              ${(p.specs || []).map(sp => `
                <div class="spec-card">
                  <img src="${esc(sp.icon)}" alt="" />
                  <div>
                    <div class="spec-title">${esc(sp.title)}</div>
                    <div class="subtext-sm">${esc(sp.desc)}</div>
                  </div>
                </div>
              `).join("")}
            </div>
          </div>

          <div class="col-span-7 card-panel radius-24" style="gap:20px;">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span class="eyebrow" style="font-size:12px;">${esc(p.detailEyebrow || p.eyebrow)}</span>
              <span style="display:inline-flex;align-items:center;gap:4px;font-weight:600;font-size:12px;">
                <img src="${DATA.assets.star}" alt="" style="width:16px;height:16px;" />
                <span>${esc(p.rating || "4.8 (90)")}</span>
              </span>
            </div>

            <h1 class="h1-page">${esc(p.name)}</h1>

            <div class="pdp-price-block">
              <div>
                <div class="pdp-price-xl">${formatINR(activePrice)}</div>
                <p class="subtext">${esc(p.emiText || "No-cost EMI available • Store Pickup")}</p>
              </div>
              <span class="pdp-variant-pill">${esc(selectedStorage.size)} • ${esc(selectedFinish.label)}</span>
            </div>

            <div style="display:flex;flex-direction:column;gap:8px;">
              <div style="display:flex;align-items:center;justify-content:space-between;">
                <span style="font-weight:600;font-size:14px;">Finish</span>
                <span class="subtext">${esc(selectedFinish.fullName)}</span>
              </div>
              <div class="option-grid-4">
                ${finishes.map((fn, idx) => `
                  <button type="button" class="option-btn ${idx === fIdx ? "active" : ""}" data-pdp-finish="${idx}">
                    <span class="swatch-dot" style="background:${esc(fn.color)};"></span>
                    <span>${esc(fn.label)}</span>
                  </button>
                `).join("")}
              </div>
            </div>

            <div style="display:flex;flex-direction:column;gap:8px;">
              <span style="font-weight:600;font-size:14px;">Storage</span>
              <div class="option-grid-4">
                ${storages.map((st, idx) => `
                  <button type="button" class="storage-btn ${idx === sIdx ? "active" : ""}" data-pdp-storage="${idx}">
                    <span class="h3-card">${esc(st.size)}</span>
                    <span class="subtext-sm">${formatINR(st.price)}</span>
                  </button>
                `).join("")}
              </div>
            </div>

            ${needsPhoneModel(p) ? `<div class="card-panel pad-21" id="pdp-model-box" style="gap:10px;">
              <span style="font-weight:600;font-size:14px;">Which phone is this ${p.category === "Temper" ? "tempered glass" : "back cover"} for?</span>
              <label class="field-group"><span class="field-label">Phone brand</span>
                <select id="pdp-brand-select" class="field-select">${Object.keys(DATA.repairBrands).map(b => `<option value="${esc(b)}" ${ui.pdpBrand === b ? "selected" : ""}>${esc(b)}</option>`).join("")}</select></label>
              ${modelPicker("pdp", ui.pdpBrand, ui.pdpModelSel, ui.pdpModelOther)}
            </div>` : ""}

            <div class="pdp-actions">
              <button type="button" id="pdp-add-cart" class="btn-secondary" data-pid="${esc(p.id)}">
                <img src="${DATA.assets.addToCart}" alt="" style="width:16px;height:16px;" />
                <span>Add to Cart</span>
              </button>
              <button type="button" id="pdp-buy-now" class="btn-primary" data-pid="${esc(p.id)}">
                <span>Buy — ${formatINR(activePrice)}</span>
              </button>
            </div>
          </div>
        </div>
      </main>
      ${renderFooter("products")}
    `;
  }

  // ---------- 4. 5G PHONES ----------
  function render5gPhones() {
    const phones5g = allProducts().filter(p => p.is5g).filter(p => {
      if (ui.filter5g === "Under ₹35k") return p.price < 35000;
      if (ui.filter5g === "₹35k – ₹75k") return p.price >= 35000 && p.price <= 75000;
      if (ui.filter5g === "Flagship") return p.price > 75000;
      return true;
    });
    const tabs = ["All 5G", "Under ₹35k", "₹35k – ₹75k", "Flagship"];

    return `
      ${renderHeader("products", { showSearch: false })}
      <main class="container page-main">
        <section class="banner-5g">
          <div style="display:flex;align-items:center;gap:16px;">
            <span class="icon-square size-48 bg-red" style="font-family:var(--font-display);font-weight:800;font-size:15px;letter-spacing:0.4px;">
              5G
            </span>
            <div>
              <h1 class="h1-page">True 5G Ready Smartphones</h1>
              <p class="subtext">No-Cost EMI • Same-day showroom pickup in Ramanathapuram</p>
            </div>
          </div>
          <span class="badge-pill badge-white" style="padding:6px 14px;font-size:12px;">${phones5g.length} models</span>
        </section>

        <div class="pill-tabs">
          ${tabs.map(t => `
            <button type="button" class="pill-tab ${ui.filter5g === t ? "active" : ""}" data-5g-tab="${t}">${t}</button>
          `).join("")}
        </div>

        <section class="grid-4">
          ${phones5g.map(p => renderProductCard(p, { use5gImage: true, use5gBadge: true })).join("")}
        </section>
      </main>
      ${renderFooter("products")}
    `;
  }

  // ---------- 5. DEALS ----------
  function renderDeals() {
    const dealTabs = ["All Deals", "Price Drops", "Bank Offer"];
    const deals = DATA.deals.filter(d => ui.filterDeal === "All Deals" ? true : d.type === ui.filterDeal);

    return `
      ${renderHeader("home", { showSearch: false })}
      <main class="container page-main">
        <section class="banner-deals">
          <div style="display:flex;flex-direction:column;gap:6px;">
            <span class="badge-pill badge-white">FLASH SALE • RAMANATHAPURAM</span>
            <h1 class="h1-page">Today's Deals — Up to ₹10,000 Off</h1>
            <p class="subtext">Instant HDFC &amp; ICICI card discount + free tempered glass on all flagship phones.</p>
          </div>
          <span class="icon-square size-56 bg-white">
            <img src="${DATA.assets.dealsIcon}" alt="" style="width:28px;height:28px;" />
          </span>
        </section>

        <div class="pill-tabs">
          ${dealTabs.map(t => `
            <button type="button" class="pill-tab ${ui.filterDeal === t ? "active" : ""}" data-deal-tab="${t}">${t}</button>
          `).join("")}
        </div>

        <section class="grid-2">
          ${deals.map(d => `
            <article class="deal-card">
              <div class="deal-thumb" style="cursor:pointer;" data-open-product="${esc(d.productId)}">
                <img src="${esc(d.image)}" alt="${esc(d.title)}" />
              </div>
              <div class="deal-info">
                <div class="deal-top">
                  <span class="badge-pill ${d.badgeTone === "green" ? "badge-green" : "badge-red"}">${esc(d.badge)}</span>
                  <span class="eyebrow">${esc(d.brand)}</span>
                </div>
                <h2 class="h3-card" style="cursor:pointer;" data-open-product="${esc(d.productId)}">${esc(d.title)}</h2>
                <div class="deal-bottom">
                  <div>
                    <span class="price-bold red">${formatINR(d.dealPrice)}</span>
                    <span class="strike-price">${formatINR(d.oldPrice)}</span>
                  </div>
                  <button type="button" class="btn-primary btn-md" data-grab-deal="${esc(d.id)}">Grab Deal</button>
                </div>
              </div>
            </article>
          `).join("")}
        </section>
      </main>
      ${renderFooter("home")}
    `;
  }

  // ---------- 6. EXCHANGE ----------
  function renderExchange() {
    const value = getExchangeValue();
    return `
      ${renderHeader("home", { showSearch: false })}
      <main class="container page-main">
        <div>
          <h1 class="h1-page">Phone Exchange</h1>
          <p class="subtext">Get instant value for your old smartphone in Ramanathapuram and upgrade to 5G.</p>
        </div>

        <div class="split-12">
          <section class="col-span-7 card-panel">
            <h2 class="h2-card">Check Your Old Phone</h2>
            <label class="field-group">
              <span class="field-label">Your Current Phone</span>
              <select id="exchange-model-select" class="field-select">
                ${DATA.exchangeModels.map((m, idx) => `
                  <option value="${idx}" ${idx === ui.exchangeModelIdx ? "selected" : ""}>${esc(m.name)}</option>
                `).join("")}
              </select>
            </label>

            <div class="field-group">
              <span class="field-label">Phone Condition</span>
              <div class="segmented-3">
                ${DATA.exchangeConditions.map(c => `
                  <button type="button" class="seg-btn ${ui.exchangeCondition === c.name ? "active" : ""}" data-ex-cond="${esc(c.name)}">${esc(c.name)}</button>
                `).join("")}
              </div>
            </div>

            <button type="button" id="apply-exchange-btn" class="btn-primary btn-lg">
              <span>Apply Exchange &amp; Shop</span>
              <img src="${DATA.assets.arrowWhite}" alt="" style="width:16px;height:16px;" />
            </button>
          </section>

          <div class="col-span-5" style="display:flex;flex-direction:column;gap:20px;">
            <section class="red-summary-card">
              <div>
                <div style="font-size:11px;font-weight:600;letter-spacing:0.4px;">ESTIMATED EXCHANGE VALUE</div>
                <div style="font-family:var(--font-display);font-weight:800;font-size:32px;line-height:38px;">${formatINR(value)}</div>
                <div style="font-size:13px;">Includes up to ₹5,000 HySpark bonus</div>
              </div>
              <span class="icon-square size-48 bg-white">
                <img src="${DATA.assets.exchangeIcon}" alt="" style="width:24px;height:24px;" />
              </span>
            </section>

            <section class="card-panel pad-21">
              <h2 class="h3-card">How It Works in Ramanathapuram</h2>
              <div class="exchange-steps">
                <div class="step-box">
                  <img src="${DATA.assets.exStep1}" alt="" />
                  <span style="font-size:11px;font-weight:600;">Pick New 5G</span>
                </div>
                <div class="step-box">
                  <img src="${DATA.assets.exStep2}" alt="" />
                  <span style="font-size:11px;font-weight:600;">60-Sec Check</span>
                </div>
                <div class="step-box">
                  <img src="${DATA.assets.exStep3}" alt="" />
                  <span style="font-size:11px;font-weight:600;">Instant Off</span>
                </div>
              </div>
            </section>
          </div>
        </div>
      </main>
      ${renderFooter("home")}
    `;
  }

  // ---------- 7. MOBILE SERVICE ----------
  // tempered glass & back covers must be ordered for a specific phone model
  const MODEL_CATEGORIES = ["Temper", "Backcase"];
  const needsPhoneModel = p => !!p && MODEL_CATEGORIES.includes(p.category);
  const phoneModelText = () => { const m = chosenModel(ui.pdpModelSel, ui.pdpModelOther); return m ? (ui.pdpBrand + " " + m).trim() : ""; };

  // ---- phone model picker: choose from the brand's list, or type a model that is not listed ----
  const OTHER_MODEL = "__other";
  function modelPicker(prefix, brand, selected, other) {
    const list = (DATA.repairBrands[brand] && DATA.repairBrands[brand].models) || [];
    return `<div class="field-group" style="gap:8px;">
        <span class="field-label">Phone model</span>
        <select id="${prefix}-model-select" class="field-select">
          <option value="" ${selected ? "" : "selected"} disabled>Select your ${esc(brand)} model</option>
          ${list.map(m => `<option value="${esc(m)}" ${selected === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
          <option value="${OTHER_MODEL}" ${selected === OTHER_MODEL ? "selected" : ""}>Other — my model is not in the list</option>
        </select>
        <input id="${prefix}-model-other" type="text" class="field-input" maxlength="60" placeholder="Type your phone model (e.g. Redmi Note 7)" value="${esc(other || "")}" style="${selected === OTHER_MODEL ? "" : "display:none;"}" />
      </div>`;
  }
  function chosenModel(selected, other) {
    if (selected === OTHER_MODEL) return String(other || "").trim();
    return selected || "";
  }
  function bindModelPicker(prefix, onChange) {
    const sel = document.getElementById(prefix + "-model-select"), oth = document.getElementById(prefix + "-model-other");
    if (!sel) return;
    sel.addEventListener("change", () => { oth.style.display = sel.value === OTHER_MODEL ? "" : "none"; if (sel.value === OTHER_MODEL) oth.focus(); onChange(sel.value, oth.value); });
    oth.addEventListener("input", () => onChange(sel.value, oth.value));
  }

  function renderService() {
    const brands = Object.keys(DATA.repairBrands);
    const activeService = DATA.repairServices.find(s => s.id === ui.serviceId) || DATA.repairServices[0];
    const activeVariant = getVariant(activeService, ui.serviceVariants[activeService.id]);
    const activePrice = activeVariant.price;

    return `
      ${renderHeader("service", { showSearch: false })}
      <main class="container page-main">
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="section-header">
            <div>
              <h1 class="h1-page">Mobile Service</h1>
              <p class="subtext">Pick your phone brand to see instant Ramanathapuram repair prices.</p>
            </div>
            <span class="badge-pill badge-green" style="padding:6px 12px;font-size:12px;">
              <span class="dot-green" style="width:8px;height:8px;"></span>
              <span>90-Day Warranty</span>
            </span>
          </div>

          <div class="pill-tabs">
            ${brands.map(b => `
              <button type="button" class="pill-tab ${ui.serviceBrand === b ? "active" : ""}" data-srv-brand="${b}">${b}</button>
            `).join("")}
          </div>
          <div class="card-panel pad-21" id="service-model-box" style="max-width:520px;">
            ${modelPicker("srv", ui.serviceBrand, ui.serviceModel, ui.serviceModelOther)}
          </div>
        </div>

        <div class="split-12">
          <section class="col-span-8 service-grid-3">
            ${DATA.repairServices.map(srv => {
      const vsel = getVariant(srv, ui.serviceVariants[srv.id]);
      const price = vsel.price;
      return `
                <article class="service-card ${ui.serviceId === srv.id ? "selected" : ""}">
                  <div style="display:flex;flex-direction:column;gap:8px;">
                    <span class="icon-square">
                      <img src="${esc(srv.icon)}" alt="" style="width:16px;height:16px;" />
                    </span>
                    <div>
                      <h2 class="h3-card">${esc(srv.name)}</h2>
                      <p class="subtext-sm">${esc(srv.time)}</p>
                    </div>
                    ${srv.variants.length > 1 ? `<select class="field-select" data-srv-variant="${esc(srv.id)}" aria-label="${esc(srv.name)} type" style="margin-top:4px;">
                      ${srv.variants.map(v => `<option value="${esc(v.id)}" ${v.id === vsel.id ? "selected" : ""}>${esc(v.name)} — ${formatINR(v.price)}</option>`).join("")}
                    </select>` : `<p class="subtext-sm">${esc(vsel.name)}</p>`}
                  </div>
                  <div class="service-card-footer">
                    <span class="price-bold red" id="srv-price-${esc(srv.id)}">${formatINR(price)}</span>
                    <button type="button" class="btn-primary btn-sm" data-select-srv="${srv.id}">Book</button>
                  </div>
                </article>
              `;
    }).join("")}
          </section>

          <aside class="col-span-4 card-panel pad-21">
            <div style="display:flex;flex-direction:column;gap:6px;">
              <h2 class="h2-card">Quick Slot Booking</h2>
              <div>
                <span class="badge-pill badge-red" style="padding:4px 10px;font-size:12px;">
                  ${esc(ui.serviceBrand)}${chosenModel(ui.serviceModel, ui.serviceModelOther) ? " " + esc(chosenModel(ui.serviceModel, ui.serviceModelOther)) : ""} • ${esc(activeService.name)}${activeService.variants.length > 1 ? " (" + esc(activeVariant.name) + ")" : ""} • ${formatINR(activePrice)}
                </span>
              </div>
            </div>
            <form id="quick-service-form" style="display:flex;flex-direction:column;gap:12px;">
              <label class="field-group">
                <span class="field-label">Your Name</span>
                <input type="text" name="customerName" class="field-input" value="${esc(state.user.name)}" required />
              </label>
              <label class="field-group">
                <span class="field-label">Mobile Number</span>
                <input type="tel" name="customerPhone" class="field-input" value="${esc(state.user.phone)}" required />
              </label>
              <button type="submit" class="btn-primary" style="width:100%;">Confirm Repair Slot</button>
            </form>
          </aside>
        </div>
      </main>
      ${renderFooter("service")}
    `;
  }

  // ---------- 8. BOOK REPAIR SLOT ----------
  function renderBookRepair() {
    const brandNames = Object.keys(DATA.repairBrands);
    const activeService = DATA.repairServices.find(s => s.id === ui.repairServiceId) || DATA.repairServices[0];
    const matchedBrand = ui.repairBrand;
    const repairVariant = getVariant(activeService, ui.repairVariant);
    const price = repairVariant.price;
    const quickDates = [0, 1, 2, 3].map(n => {
      const d = addDays(n);
      return {
        top: n === 0 ? "Today" : n === 1 ? "Tom" : DAYS[d.getDay()],
        sub: d.getDate() + " " + MONTHS[d.getMonth()],
        iso: isoDate(d)
      };
    });
    const timeSlots = ["10:30 AM", "1:00 PM", "4:30 PM", "6:30 PM"];

    return `
      ${renderHeader("book-repair", { showSearch: false })}
      <main class="container page-main">
        <div>
          <h1 class="h1-page">Book Repair Slot</h1>
          <p class="subtext">Ramanathapuram Lab • 60-minute express service with 90-day warranty.</p>
        </div>

        <div class="split-12">
          <div class="col-span-7" style="display:flex;flex-direction:column;gap:20px;">
            <section class="card-panel pad-21" style="flex-direction:row;flex-wrap:wrap;gap:16px;">
              <label class="field-group" style="flex:1;min-width:220px;">
                <span class="field-label">Phone Brand</span>
                <select id="repair-brand-select" class="field-select">
                  ${brandNames.map(m => `<option value="${esc(m)}" ${ui.repairBrand === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
                </select>
              </label>
              <div style="flex:1;min-width:220px;">${modelPicker("rep", ui.repairBrand, ui.repairModelSel, ui.repairModelOther)}</div>
              <label class="field-group" style="flex:1;min-width:220px;">
                <span class="field-label">Repair Service</span>
                <select id="repair-service-select" class="field-select">
                  ${DATA.repairServices.map(s => `<option value="${s.id}" ${activeService.id === s.id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}
                </select>
              </label>
              <label class="field-group" style="flex:1;min-width:220px;">
                <span class="field-label">Type / Option</span>
                <select id="repair-variant-select" class="field-select">
                  ${activeService.variants.map(v => `<option value="${esc(v.id)}" ${v.id === repairVariant.id ? "selected" : ""}>${esc(v.name)} — ${formatINR(v.price)}</option>`).join("")}
                </select>
              </label>
            </section>

            <section class="mode-row">
              <button type="button" class="mode-card ${ui.repairMode === "Store Visit" ? "active" : ""}" data-repair-mode="Store Visit">
                <span class="mode-card-title">
                  <img src="${DATA.assets.storeVisit}" alt="" />
                  <span>Store Visit</span>
                </span>
                <span class="subtext-sm">60-min Express</span>
              </button>
              <button type="button" class="mode-card ${ui.repairMode === "Pickup" ? "active" : ""}" data-repair-mode="Pickup">
                <span class="mode-card-title">
                  <img src="${DATA.assets.pickupScooter}" alt="" />
                  <span>Pickup</span>
                </span>
                <span class="subtext-sm">Free in Ramanathapuram</span>
              </button>
            </section>

            <section class="card-panel pad-21">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                <span style="font-weight:600;font-size:14px;">Choose Date &amp; Time</span>
                <input id="repair-date-input" type="date" class="field-input" style="width:auto;padding:7px 13px;font-size:12px;font-weight:600;" value="${esc(ui.repairDate)}" />
              </div>
              <div class="date-slot-grid">
                ${quickDates.map((d, idx) => `
                  <button type="button" class="slot-btn ${ui.repairQuickDateIdx === idx ? "active" : ""}" data-quick-date="${idx}" data-iso="${d.iso}">
                    <span style="font-size:11px;">${d.top}</span>
                    <span style="font-weight:400;font-size:13px;">${d.sub}</span>
                  </button>
                `).join("")}
              </div>
              <div class="date-slot-grid">
                ${timeSlots.map(t => `
                  <button type="button" class="slot-btn ${ui.repairTimeSlot === t ? "active" : ""}" data-time-slot="${t}">${t}</button>
                `).join("")}
              </div>
            </section>
          </div>

          <div class="col-span-5" style="display:flex;flex-direction:column;gap:20px;">
            <section class="card-panel pad-21" style="flex-direction:row;align-items:center;justify-content:space-between;">
              <div style="display:flex;align-items:center;gap:12px;">
                <span class="icon-square size-48">
                  <img src="${esc(activeService.icon)}" alt="" style="width:20px;height:20px;" />
                </span>
                <div>
                  <h2 class="h3-card">${esc(activeService.name)}</h2>
                  <p class="subtext-sm">${esc(matchedBrand)} • ${esc(repairVariant.name)} • ${esc(activeService.time)} • 90-Day Warranty</p>
                </div>
              </div>
              <span class="price-bold red" style="font-size:24px;">${formatINR(price)}</span>
            </section>

            <form id="full-repair-form" class="card-panel pad-21">
              <label class="field-group">
                <span class="field-label">Your Name</span>
                <input type="text" name="customerName" class="field-input" value="${esc(state.user.name)}" required />
              </label>
              <label class="field-group">
                <span class="field-label">Mobile Number</span>
                <input type="tel" name="customerPhone" class="field-input" value="${esc(state.user.phone)}" required />
              </label>
              <button type="submit" class="btn-primary btn-lg">
                <span>Confirm Booking — ${formatINR(price)}</span>
                <img src="${DATA.assets.checkWhite}" alt="" style="width:16px;height:16px;" />
              </button>
            </form>
          </div>
        </div>
      </main>
      ${renderFooter("book-repair")}
    `;
  }

  // ---------- 9. CART ----------
  function renderCart() {
    const items = screenItems(), co = isCheckout();
    if (co && !items.length) { setTimeout(() => navigate("home"), 0); return ""; }
    const count = items.reduce((t, i) => t + i.qty, 0);
    const subtotal = items.reduce((s, item) => s + item.price * item.qty, 0);
    const bankOffer = subtotal > 0 ? 3000 : 0;
    const exchangeOff = subtotal > 0 ? Math.min(state.exchangeCredit || 0, Math.max(0, subtotal - bankOffer)) : 0;
    const total = Math.max(0, subtotal - bankOffer - exchangeOff);
    const hasAdapter = !co && state.cart.some(i => i.productId === "apple-20w-charger");

    return `
      ${renderHeader("cart", { showSearch: false })}
      <main class="container page-main">
        <div style="display:flex;align-items:baseline;justify-content:space-between;">
          <h1 class="h1-page">${co ? "Buy Now" : "My Cart"}</h1>
          <span style="font-weight:600;font-size:14px;color:var(--text-secondary);">${count} ${count === 1 ? "item" : "items"}</span>
        </div>

        <div class="split-12">
          <div class="col-span-7" style="display:flex;flex-direction:column;gap:16px;">
            ${items.length ? items.map(item => `
              <section class="cart-item-card">
                <div class="cart-thumb">
                  <img src="${esc(item.image)}" alt="${esc(item.name)}" />
                </div>
                <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;">
                  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;">
                    <div>
                      <span class="eyebrow">${esc(item.brand)}</span>
                      <h2 class="h3-card">${esc(item.name)}</h2>
                      <p class="subtext-sm">${esc(item.variant)}</p>
                    </div>
                    <span class="price-bold">${formatINR(item.price * item.qty)}</span>
                  </div>
                  <div style="display:flex;align-items:center;justify-content:space-between;">
                    <div class="qty-box">
                      <button type="button" class="qty-btn" data-qty-dec="${esc(item.key)}" aria-label="Decrease quantity">-</button>
                      <span class="qty-val">${item.qty}</span>
                      <button type="button" class="qty-btn" data-qty-inc="${esc(item.key)}" aria-label="Increase quantity">+</button>
                    </div>
                    <span class="badge-pill badge-green">In Stock</span>
                  </div>
                </div>
              </section>
            `).join("") : `
              <section class="card-panel" style="align-items:center;text-align:center;padding:36px;">
                <h2 class="h2-card">Your cart is empty</h2>
                <p class="subtext">Explore flagship 5G smartphones and genuine accessories.</p>
                <a href="#products" class="btn-primary">Browse Products</a>
              </section>
            `}

            ${!hasAdapter ? `
              <section class="card-panel pad-21" style="flex-direction:row;align-items:center;justify-content:space-between;">
                <div style="display:flex;align-items:center;gap:12px;">
                  <span class="icon-square size-44">
                    <img src="${DATA.assets.addonAdapter}" alt="" style="width:20px;height:20px;" />
                  </span>
                  <div>
                    <h2 class="h3-card">20W USB-C Adapter</h2>
                    <p class="subtext-sm">Original Apple • ₹1,900</p>
                  </div>
                </div>
                <button type="button" id="add-adapter-addon" class="btn-outline-red">Add</button>
              </section>
            ` : ""}

            <section class="mode-row">
              <button type="button" class="mode-card ${state.deliveryMode === "Pickup" ? "active" : ""}" data-delivery-mode="Pickup">
                <span class="mode-card-title">
                  <img src="${DATA.assets.storeVisit}" alt="" />
                  <span>Pickup</span>
                </span>
                <span class="subtext-sm">30 mins in Store</span>
              </button>
              <button type="button" class="mode-card ${state.deliveryMode === "Delivery" ? "active" : ""}" data-delivery-mode="Delivery">
                <span class="mode-card-title">
                  <img src="${DATA.assets.delivery}" alt="" />
                  <span>Delivery</span>
                </span>
                <span class="subtext-sm">Free Same-Day</span>
              </button>
            </section>
          </div>

          <aside class="col-span-5 card-panel pad-21" style="gap:12px;">
            <h2 class="h2-card">Price Details</h2>
            <div class="price-row">
              <span>Subtotal</span>
              <span style="color:var(--text-primary);">${formatINR(subtotal)}</span>
            </div>
            <div class="price-row green">
              <span>Instant Bank Offer</span>
              <span>-${formatINR(bankOffer)}</span>
            </div>
            ${exchangeOff > 0 ? `
              <div class="price-row green">
                <span>Exchange Bonus Applied</span>
                <span>-${formatINR(exchangeOff)}</span>
              </div>
            ` : ""}
            <div class="price-row">
              <span>Delivery</span>
              <span style="color:var(--badge-green-dot);">FREE</span>
            </div>
            <div class="price-total-row">
              <span class="h2-card">Total</span>
              <span class="price-bold red" style="font-size:24px;">${formatINR(total)}</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px;">
              <span class="field-label">Payment</span>
              ${appConfig.razorpayKeyId ? `
                <button type="button" class="mode-card ${ui.payMethod === "online" ? "active" : ""}" data-pay-method="online" style="width:100%;">
                  <span class="mode-card-title"><span>Pay Online</span></span>
                  <span class="subtext-sm">UPI • Cards • Net Banking • Wallets (Razorpay)</span>
                </button>` : ""}
              <button type="button" class="mode-card ${ui.payMethod === "store" || !appConfig.razorpayKeyId ? "active" : ""}" data-pay-method="store" style="width:100%;">
                <span class="mode-card-title"><span>${state.deliveryMode === "Pickup" ? "Pay at Store" : "Pay on Delivery"}</span></span>
                <span class="subtext-sm">Cash / UPI / Card when you collect</span>
              </button>
            </div>
            <button type="button" id="place-order-btn" class="btn-primary btn-lg" style="margin-top:8px;" ${items.length ? "" : "disabled"}>
              <span>${ui.payMethod === "online" && appConfig.razorpayKeyId ? "Pay" : "Place Order"} — ${formatINR(total)}</span>
              <img src="${DATA.assets.arrowWhiteCart}" alt="" style="width:16px;height:16px;" />
            </button>
          </aside>
        </div>
      </main>
      ${renderFooter("cart")}
    `;
  }

  // ---------- 10. ACCOUNT ----------
  function renderAccount() {
    const activeOrders = state.orders.filter(o => o.statusFilter === "Active").length;
    const activeTickets = state.repairTickets.filter(t => t.active).length;
    const defAddr = state.addresses.find(a => a.isDefault) || state.addresses[0];

    return `
      ${renderHeader("account", { showSearch: false })}
      <main class="container page-main">
        <section class="card-panel" style="flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:space-between;">
          <div style="display:flex;align-items:center;gap:16px;">
            <span class="avatar-circle">${esc(state.user.initials)}</span>
            <div>
              <h1 class="h2-section">${esc(state.user.name)}</h1>
              <p class="subtext">${esc(state.user.phone)} • ${esc(state.user.city)}</p>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:12px;">
            <span class="badge-pill badge-green" style="padding:4px 12px;font-size:12px;">Verified</span>
            <button type="button" id="change-pw-btn" class="btn-secondary" style="padding:9px 17px;font-size:12px;">Change Password</button>
            <button type="button" id="signout-btn" class="btn-secondary" style="padding:9px 17px;font-size:12px;color:var(--brand-red);">
              <img src="${DATA.assets.signOut}" alt="" style="width:16px;height:16px;" />
              <span>Switch Account / Sign Out</span>
            </button>
          </div>
        </section>

        <div class="split-12">
          <div class="col-span-7" style="display:flex;flex-direction:column;gap:20px;">
            <div class="grid-2" style="gap:16px;">
              <a href="#orders" class="card-panel pad-21" style="gap:8px;">
                <span class="icon-square">
                  <img src="${DATA.assets.ordersIcon}" alt="" style="width:16px;height:16px;" />
                </span>
                <strong class="h3-card">My Orders</strong>
                <span class="subtext-sm">${state.orders.length} orders • ${activeOrders} active</span>
              </a>
              <a href="#repair-tickets" class="card-panel pad-21" style="gap:8px;">
                <span class="icon-square">
                  <img src="${DATA.assets.ticketsIcon}" alt="" style="width:16px;height:16px;" />
                </span>
                <strong class="h3-card">Repair Tickets</strong>
                <span class="subtext-sm">${activeTickets} active • 90-Day Warranty</span>
              </a>
            </div>

            <div class="account-menu-list">
              <a href="#saved-addresses" class="account-menu-row">
                <div class="account-menu-left">
                  <img src="${DATA.assets.addressIcon}" alt="" />
                  <div>
                    <div class="h3-card">Saved Address</div>
                    <div class="subtext-sm">${esc(defAddr ? defAddr.street : "Ramanathapuram")}</div>
                  </div>
                </div>
                <img src="${DATA.assets.chevronRight}" alt="" class="account-menu-chevron" />
              </a>
              <a href="#emi-payments" class="account-menu-row">
                <div class="account-menu-left">
                  <img src="${DATA.assets.emiIcon}" alt="" />
                  <div>
                    <div class="h3-card">EMI &amp; Payments</div>
                    <div class="subtext-sm">UPI &amp; No-Cost EMI Cards</div>
                  </div>
                </div>
                <img src="${DATA.assets.chevronRight}" alt="" class="account-menu-chevron" />
              </a>
              <a href="tel:+917598474375" class="account-menu-row" id="support-call-link">
                <div class="account-menu-left">
                  <img src="${DATA.assets.supportIcon}" alt="" />
                  <div>
                    <div class="h3-card">Showroom Support</div>
                    <div class="subtext-sm">${esc(DATA.store.phone)}</div>
                  </div>
                </div>
                <img src="${DATA.assets.callIcon}" alt="" class="account-menu-chevron" />
              </a>
            </div>
          </div>

          <aside class="col-span-5 card-panel pad-21">
            <span class="eyebrow">MY REGISTERED DEVICE</span>
            <div style="display:flex;align-items:center;gap:16px;">
              <div style="width:80px;height:80px;background:var(--bg-subtle);border:1px solid var(--border-color);border-radius:12px;overflow:hidden;flex-shrink:0;">
                <img src="assets/13b4f7daa3f577e7.png" alt="iPhone 16 Pro" style="width:100%;height:100%;object-fit:cover;" />
              </div>
              <div>
                <h2 class="h2-card">iPhone 16 Pro • 128 GB</h2>
                <p class="subtext-sm">HySpark Care Active • 90-Day Repair Warranty</p>
              </div>
            </div>
            <a href="#product/iphone-16-pro" class="btn-secondary" style="width:100%;font-size:12px;">View Device Details</a>
          </aside>
        </div>
      </main>
      ${renderFooter("account")}
    `;
  }

  // ---------- 11. MY ORDERS ----------
  function renderOrders() {
    const allCount = state.orders.length;
    const activeCount = state.orders.filter(o => o.statusFilter === "Active").length;
    const deliveredCount = state.orders.filter(o => o.statusFilter === "Delivered").length;
    const list = state.orders.filter(o => ui.orderFilter === "All" ? true : o.statusFilter === ui.orderFilter);

    return `
      ${renderHeader("account", { showSearch: false })}
      <main class="container page-main">
        <div class="section-header">
          <div>
            <a href="#account" class="back-link">
              <img src="${DATA.assets.arrowBack}" alt="" />
              <span>Back to Account</span>
            </a>
            <h1 class="h1-page">My Orders</h1>
            <p class="subtext">Ramanathapuram • Order History &amp; Store Pickup</p>
          </div>
          <div class="pill-tabs">
            <button type="button" class="pill-tab ${ui.orderFilter === "All" ? "active" : ""}" data-order-filter="All">All (${allCount})</button>
            <button type="button" class="pill-tab ${ui.orderFilter === "Active" ? "active" : ""}" data-order-filter="Active">Active (${activeCount})</button>
            <button type="button" class="pill-tab ${ui.orderFilter === "Delivered" ? "active" : ""}" data-order-filter="Delivered">Delivered (${deliveredCount})</button>
          </div>
        </div>

        <section class="grid-2" style="gap:24px;">
          ${list.map(o => `
            <article class="card-panel ${o.statusFilter === "Active" ? "active-red" : ""}" style="justify-content:space-between;">
              <div style="display:flex;flex-direction:column;gap:16px;">
                <div style="display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--border-color);padding-bottom:13px;">
                  <div>
                    <div style="font-weight:600;font-size:12px;letter-spacing:0.2px;color:var(--text-secondary);">ORDER ${esc(o.id)}</div>
                    <div class="subtext-sm">${esc(o.date)}</div>
                  </div>
                  <span class="badge-pill ${o.tone === "green" ? "badge-green" : "badge-red"}">${esc(o.status)}</span>
                </div>
                <div style="display:flex;align-items:center;gap:16px;">
                  <div class="cart-thumb">
                    <img src="${esc(o.image)}" alt="${esc(o.title)}" />
                  </div>
                  <div>
                    <h2 class="h2-card">${esc(o.title)}</h2>
                    <p class="subtext">${esc(o.subtitle)}</p>
                    <div class="price-bold">${formatINR(o.price)}</div>
                  </div>
                </div>
              </div>
              <div style="border-top:1px solid var(--border-color);padding-top:13px;display:flex;align-items:center;justify-content:space-between;">
                <span class="subtext-sm">${esc(o.footerLeft)}</span>
                ${o.needsPayment
        ? `<button type="button" class="btn-primary btn-md" data-pay-order="${esc(o.ref)}">Pay Now</button>`
        : o.statusFilter === "Active"
        ? `<a href="tel:+917598474375" class="btn-primary btn-md" data-call-store="1">Call Store</a>`
        : `<button type="button" class="btn-secondary" style="padding:8px 16px;font-size:12px;" data-buy-again="${esc(o.productId)}">Buy Again</button>`}
              </div>
            </article>
          `).join("")}
        </section>
      </main>
      ${renderFooter("account")}
    `;
  }

  // ---------- 12. REPAIR TICKETS ----------
  function renderRepairTickets() {
    return `
      ${renderHeader("account", { showSearch: false })}
      <main class="container page-main">
        <div class="section-header">
          <div>
            <a href="#account" class="back-link">
              <img src="${DATA.assets.arrowBack}" alt="" />
              <span>Back to Account</span>
            </a>
            <h1 class="h1-page">Repair Tickets</h1>
            <p class="subtext">90-Day Warranty • Ramanathapuram Express Lab</p>
          </div>
          <a href="#book-repair" class="btn-primary">
            <img src="${DATA.assets.bookWrench}" alt="" style="width:16px;height:16px;" />
            <span>Book New Repair Slot</span>
          </a>
        </div>

        <section class="grid-2" style="gap:24px;">
          ${state.repairTickets.map(t => `
            <article class="card-panel ${t.active ? "active-red" : ""}" style="justify-content:space-between;gap:20px;">
              <div style="display:flex;flex-direction:column;gap:16px;">
                <div style="display:flex;align-items:center;justify-content:space-between;">
                  <span style="font-weight:600;font-size:12px;letter-spacing:0.2px;color:${t.active ? "var(--brand-red)" : "var(--text-secondary)"};">TICKET ${esc(t.id)}</span>
                  <span class="badge-pill ${t.active ? "badge-red" : "badge-green"}">${esc(t.status)}</span>
                </div>
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;">
                  <div>
                    <h2 class="h2-card">${esc(t.title)}</h2>
                    <p class="subtext">${esc(t.subtitle)}</p>
                  </div>
                  <span class="price-bold ${t.active ? "red" : ""}">${formatINR(t.price)}</span>
                </div>
              </div>
              ${t.active ? `
                <div class="tracker-steps">
                  <div class="tracker-step ${t.stage >= 1 ? (t.stage === 1 ? "current" : "done") : "pending"}">1. ${t.status === "Waiting" ? "Waiting for approval" : t.status === "Rejected" ? "Not accepted" : "Accepted"}</div>
                  <div class="tracker-step ${t.stage === 2 ? "current" : (t.stage > 2 ? "done" : "pending")}">2. Repairing</div>
                  <div class="tracker-step ${t.stage >= 3 ? "done" : "pending"}">3. Ready</div>
                </div>
              ` : `
                <div style="background:var(--bg-subtle);padding:12px;display:flex;align-items:center;justify-content:space-between;">
                  <span class="subtext-sm">${esc(t.warrantyNote)}</span>
                  <a href="tel:+917598474375" class="link-red" style="font-size:12px;" data-call-store="1">Call Lab</a>
                </div>
              `}
            </article>
          `).join("")}
        </section>
      </main>
      ${renderFooter("account")}
    `;
  }

  // ---------- 13. SAVED ADDRESSES ----------
  function renderSavedAddresses() {
    return `
      ${renderHeader("account", { showSearch: false })}
      <main class="container page-main">
        <div>
          <a href="#account" class="back-link">
            <img src="${DATA.assets.arrowBack}" alt="" />
            <span>Back to Account</span>
          </a>
          <h1 class="h1-page">Saved Addresses</h1>
          <p class="subtext">Ramanathapuram Delivery &amp; Showroom Pickup</p>
        </div>

        <div class="split-12">
          <div class="col-span-7" style="display:flex;flex-direction:column;gap:16px;">
            ${state.addresses.map(a => `
              <button type="button" class="card-panel pad-21 ${a.isDefault ? "active-red-2" : ""}" style="flex-direction:row;align-items:flex-start;justify-content:space-between;text-align:left;" data-select-addr="${esc(a.id)}">
                <div style="display:flex;align-items:flex-start;gap:16px;">
                  <span class="icon-square size-44 ${a.isDefault ? "" : "bg-subtle"}">
                    <img src="${a.type === "store" ? DATA.assets.addrStore : DATA.assets.addrHome}" alt="" style="width:20px;height:20px;" />
                  </span>
                  <div style="display:flex;flex-direction:column;gap:4px;">
                    <div style="display:flex;align-items:center;gap:8px;">
                      <strong class="h2-card">${esc(a.label)}</strong>
                      ${a.isDefault ? `<span class="badge-pill badge-red">Default</span>` : ""}
                    </div>
                    <span class="subtext">${esc(a.street)}</span>
                    <span class="subtext-sm">${esc(a.phone)}</span>
                  </div>
                </div>
                ${a.isDefault ? `<img src="${DATA.assets.addrCheck}" alt="Default" style="width:20px;height:20px;flex-shrink:0;" />` : ""}
              </button>
            `).join("")}
          </div>

          <section class="col-span-5 card-panel">
            <h2 class="h2-card">Add New Address</h2>
            <form id="add-address-form" style="display:flex;flex-direction:column;gap:16px;">
              <label class="field-group">
                <span class="field-label">Label (Home / Office)</span>
                <input type="text" name="label" class="field-input" placeholder="Office" required />
              </label>
              <label class="field-group">
                <span class="field-label">Street &amp; Area</span>
                <input type="text" name="street" class="field-input" placeholder="Door No, Street, Ramanathapuram" required />
              </label>
              <button type="submit" class="btn-primary" style="width:100%;">Save Address</button>
            </form>
          </section>
        </div>
      </main>
      ${renderFooter("account")}
    `;
  }

  // ---------- 14. EMI & PAYMENTS ----------
  function renderEmiPayments() {
    return `
      ${renderHeader("account", { showSearch: false })}
      <main class="container page-main">
        <div class="section-header">
          <div>
            <a href="#account" class="back-link">
              <img src="${DATA.assets.arrowBack}" alt="" />
              <span>Back to Account</span>
            </a>
            <h1 class="h1-page">EMI &amp; Payments</h1>
            <p class="subtext">UPI &amp; No-Cost EMI Cards</p>
          </div>
          <a href="#5g" class="btn-primary">
            <span>Shop Phones with No-Cost EMI</span>
            <img src="${DATA.assets.arrowWhite}" alt="" style="width:16px;height:16px;" />
          </a>
        </div>

        <div class="split-12">
          <section class="col-span-5 red-summary-card rounded-24">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span style="font-size:12px;font-weight:600;letter-spacing:0.2px;">ACTIVE NO-COST EMI</span>
              <span class="badge-pill badge-white" style="padding:4px 12px;">2 / 12 Paid</span>
            </div>
            <div style="display:flex;align-items:baseline;justify-content:space-between;font-family:var(--font-display);font-weight:600;font-size:16px;padding-top:4px;">
              <span>₹9,992/mo</span>
              <span>iPhone 16 Pro</span>
            </div>
            <p style="margin:0;font-size:15px;">Next auto-debit: 05 Jan 2027 • HDFC Millennia</p>
          </section>

          <section class="col-span-7 account-menu-list">
            ${state.paymentMethods.map(pm => `
              <button type="button" class="account-menu-row" style="width:100%;border-left:none;border-right:none;border-bottom:none;background:transparent;text-align:left;" data-select-pm="${esc(pm.id)}">
                <div class="account-menu-left" style="gap:16px;">
                  <span class="icon-square size-44 ${pm.isDefault ? "" : "bg-subtle"}">
                    <img src="${pm.type === "upi" ? DATA.assets.upiQr : DATA.assets.cardIcon}" alt="" style="width:20px;height:20px;" />
                  </span>
                  <div>
                    <div class="h3-card">${esc(pm.title)}</div>
                    <div class="subtext-sm">${esc(pm.subtitle)}</div>
                  </div>
                </div>
                ${pm.isDefault
        ? `<span class="badge-pill badge-green" style="padding:4px 12px;">Default</span>`
        : `<span class="link-red" style="font-size:12px;">Eligible</span>`}
              </button>
            `).join("")}
          </section>
        </div>
      </main>
      ${renderFooter("account")}
    `;
  }

  // ---------- 15. LOGIN ----------
  function renderLogin() {
    return `
      <div class="auth-shell">
        <header class="auth-topbar">
          <a href="#home" class="brand-link">
            <span class="brand-mark">HS</span>
            <span class="brand-name">HySpark Mobiles</span>
          </a>
          <a href="#home" class="nav-link" style="display:inline-flex;align-items:center;gap:4px;">
            <img src="${DATA.assets.arrowBackStore}" alt="" style="width:16px;height:16px;" />
            <span>Store</span>
          </a>
        </header>

        <main class="auth-card">
          <div class="auth-visual-panel">
            <div style="display:flex;flex-direction:column;gap:12px;">
              <div><span class="badge-pill badge-red" style="padding:4px 10px;font-size:12px;">CUSTOMER PORTAL</span></div>
              <h2 class="h2-section">Your mobile care, in one place.</h2>
            </div>
            <div class="auth-img-box">
              <img src="${DATA.assets.loginImg}" alt="HySpark Mobiles flagship smartphones" />
            </div>
            <div class="auth-benefits">
              <div class="auth-benefit-item"><img src="${DATA.assets.ticketsIcon}" alt="" /><span>Live repair stage tracking</span></div>
              <div class="auth-benefit-item"><img src="${DATA.assets.loginShield}" alt="" /><span>90-day digital warranty cards</span></div>
              <div class="auth-benefit-item"><img src="${DATA.assets.loginInvoice}" alt="" /><span>Instant GST invoices &amp; orders</span></div>
            </div>
          </div>

          <div class="auth-form-panel">
            <div>
              <h1 class="h2-section">Login to HySpark</h1>
              <p class="subtext-sm">Sign in with your mobile number or email.</p>
            </div>
            <form id="login-form" style="display:flex;flex-direction:column;gap:16px;">
              <label class="field-group">
                <span class="field-label">Phone or Email</span>
                <div class="input-icon-wrap">
                  <img src="${DATA.assets.loginPhone}" alt="" class="input-icon-left" />
                  <input type="text" name="identifier" class="field-input bg-white"  required />
                </div>
              </label>
              <div class="field-group">
                <div style="display:flex;align-items:center;justify-content:space-between;">
                  <span class="field-label">Password</span>
                  <button type="button" id="forgot-pw-btn" class="link-red" style="border:none;background:none;padding:0;font-size:12px;">Forgot password?</button>
                </div>
                <div class="input-icon-wrap">
                  <img src="${DATA.assets.loginLock}" alt="" class="input-icon-left" />
                  <input id="login-password-input" type="${ui.showLoginPassword ? "text" : "password"}" name="password" class="field-input bg-white"  required />
                  <button type="button" id="toggle-login-pw" class="input-icon-right-btn" aria-label="Show password">
                    <img src="${DATA.assets.eye}" alt="" />
                  </button>
                </div>
              </div>
              <button type="submit" class="btn-primary" style="width:100%;">Login</button>
            </form>
            ${appConfig.otp !== "off" ? `
            <div class="or-divider">or</div>
            <button type="button" id="otp-login-btn" class="btn-secondary" style="width:100%;">
              <img src="${DATA.assets.otpIcon}" alt="" style="width:16px;height:16px;" />
              <span>Login with Mobile OTP</span>
            </button>` : ""}
            <p class="subtext-sm" style="text-align:center;">
              New to HySpark Mobiles? <a href="#signup" class="link-red" style="font-size:12px;">Create Account</a>
            </p>
          </div>
        </main>

        <footer class="auth-footer">
          HySpark Mobiles • Ramathapuram, Ramanathapuram • ${esc(DATA.store.phone)}
        </footer>
      </div>
    `;
  }

  // ---------- 16. SIGN UP ----------
  function renderSignup() {
    return `
      <div class="auth-shell">
        <header class="auth-topbar">
          <a href="#home" class="brand-link">
            <span class="brand-mark">HS</span>
            <span class="brand-name">HySpark Mobiles</span>
          </a>
          <a href="#home" class="nav-link" style="display:inline-flex;align-items:center;gap:4px;">
            <img src="${DATA.assets.arrowBackStore}" alt="" style="width:16px;height:16px;" />
            <span>Store</span>
          </a>
        </header>

        <main class="auth-card">
          <div class="auth-visual-panel">
            <div style="display:flex;flex-direction:column;gap:12px;">
              <div><span class="badge-pill badge-red" style="padding:4px 10px;font-size:12px;">JOIN IN 30 SECONDS</span></div>
              <h2 class="h2-section">Shop phones &amp; book repairs faster.</h2>
            </div>
            <div class="auth-img-box">
              <img src="${DATA.assets.signupImg}" alt="HySpark Mobiles showroom smartphones" />
            </div>
            <div class="auth-benefits">
              <div class="auth-benefit-item"><img src="${DATA.assets.signupBolt}" alt="" /><span>60-minute express repair slots</span></div>
              <div class="auth-benefit-item"><img src="${DATA.assets.signupDelivery}" alt="" /><span>Express delivery in Ramanathapuram</span></div>
              <div class="auth-benefit-item"><img src="${DATA.assets.signupExchange}" alt="" /><span>Instant old-phone exchange quotes</span></div>
            </div>
          </div>

          <div class="auth-form-panel">
            <div>
              <h1 class="h2-section">Create your account</h1>
              <p class="subtext-sm">Save your devices, orders, and warranty.</p>
            </div>
            <form id="signup-form" style="display:flex;flex-direction:column;gap:16px;">
              <label class="field-group">
                <span class="field-label">Full Name</span>
                <input type="text" name="fullName" class="field-input bg-white" placeholder="Enter Your Name" required />
              </label>
              <div class="grid-2" style="gap:16px;">
                <label class="field-group">
                  <span class="field-label">Mobile Number</span>
                  <div class="input-icon-wrap">
                    <img src="${DATA.assets.signupPhone}" alt="" class="input-icon-left" />
                    <input type="tel" name="phone" class="field-input bg-white" style="padding-right:15px;" placeholder="Enter Your Mobile Number" required />
                  </div>
                </label>
                <label class="field-group">
                  <span class="field-label">Email (Optional)</span>
                  <input type="email" name="email" class="field-input bg-white" placeholder="Enter Your Gmail" />
                </label>
              </div>
              <label class="field-group">
                <span class="field-label">Create Password</span>
                <div class="input-icon-wrap">
                  <img src="${DATA.assets.loginLock}" alt="" class="input-icon-left" />
                  <input type="${ui.showSignupPassword ? "text" : "password"}" name="password" class="field-input bg-white" placeholder="Enter Your Password" minlength="6" required />
                  <button type="button" id="toggle-signup-pw" class="input-icon-right-btn" aria-label="Show password">
                    <img src="${DATA.assets.eye}" alt="" />
                  </button>
                </div>
              </label>
              <button type="submit" class="btn-primary" style="width:100%;">Create Account</button>
            </form>
            <p class="subtext-sm" style="text-align:center;">
              Already have an account? <a href="#login" class="link-red" style="font-size:12px;">Login</a>
            </p>
          </div>
        </main>

        <footer class="auth-footer">
          HySpark Mobiles • Ramathapuram, Ramanathapuram • ${esc(DATA.store.phone)}
        </footer>
      </div>
    `;
  }

  // ---------- Modals ----------
  function openAddProductModal() {
    const root = document.getElementById("modal-root");
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="add-prod-title">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <h2 id="add-prod-title" class="h2-card">Add New Product</h2>
            <button type="button" id="close-modal-btn" class="btn-secondary" style="padding:4px 10px;">✕</button>
          </div>
          <form id="add-product-form" style="display:flex;flex-direction:column;gap:12px;">
            <label class="field-group">
              <span class="field-label">Product Name</span>
              <input type="text" name="name" class="field-input" placeholder="e.g., Pixel 9 Pro 5G" required />
            </label>
            <div class="grid-2" style="gap:12px;">
              <label class="field-group">
                <span class="field-label">Brand</span>
                <input type="text" name="brand" class="field-input" placeholder="Google" required />
              </label>
              <label class="field-group">
                <span class="field-label">Category</span>
                <select name="category" class="field-select">
                  <option>Mobiles</option>
                  <option>Charger</option>
                  <option>Cable</option>
                  <option>Headphones</option>
                  <option>Earbuds</option>
                  <option>Neckband</option>
                  <option>Backcase</option>
                  <option>Temper</option>
                </select>
              </label>
            </div>
            <div class="grid-2" style="gap:12px;">
              <label class="field-group">
                <span class="field-label">Price (₹)</span>
                <input type="number" name="price" class="field-input" placeholder="89999" min="99" required />
              </label>
              <label class="field-group">
                <span class="field-label">Specs Subtitle</span>
                <input type="text" name="subtitle" class="field-input" placeholder="256 GB • Tensor G4" required />
              </label>
            </div>
            <button type="submit" class="btn-primary" style="width:100%;">Save Product to Store</button>
          </form>
        </div>
      </div>
    `;
  }

  // Change-password dialog. forced=true (after an admin reset) cannot be dismissed.
  function openPasswordModal(forced) {
    const root = document.getElementById("modal-root");
    const close = () => { root.innerHTML = ""; };
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="pw-title">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <h2 id="pw-title" class="h2-card">${forced ? "Set a new password" : "Change password"}</h2>
            ${forced ? "" : '<button type="button" id="close-modal-btn" class="btn-secondary" style="padding:4px 10px;">✕</button>'}
          </div>
          ${forced ? '<p class="subtext-sm">Your password was reset by the store. Enter the temporary password you were given, then choose your own.</p>' : ""}
          <form id="pw-form" style="display:flex;flex-direction:column;gap:12px;">
            <input type="password" name="current" class="field-input" placeholder="${forced ? "Temporary password" : "Current password"}" autocomplete="current-password" required />
            <input type="password" name="next" class="field-input" placeholder="New password (min 6 characters)" minlength="6" autocomplete="new-password" required />
            <input type="password" name="confirm" class="field-input" placeholder="Confirm new password" minlength="6" autocomplete="new-password" required />
            <button type="submit" class="btn-primary" style="width:100%;">Save password</button>
          </form>
        </div>
      </div>
    `;
    if (!forced) {
      document.getElementById("close-modal-btn").addEventListener("click", close);
      document.getElementById("modal-backdrop").addEventListener("click", e => { if (e.target.id === "modal-backdrop") close(); });
    }
    const form = document.getElementById("pw-form");
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const fd = new FormData(form);
      if (fd.get("next") !== fd.get("confirm")) return toast("New passwords do not match");
      const btn = form.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        const d = await api("/auth/change-password", "POST", { current: String(fd.get("current")), next: String(fd.get("next")) });
        localStorage.setItem(TOKEN_KEY, d.token);
        state.user = { ...state.user, ...d.user, mustChange: false };
        saveState();
        close();
        toast("Password updated");
      } catch (err) { toast(err.message); btn.disabled = false; }
    });
  }

  function openOtpModal() {
    const root = document.getElementById("modal-root");
    const demo = appConfig.otp === "demo";
    const close = () => { root.innerHTML = ""; };
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="otp-title">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <h2 id="otp-title" class="h2-card">Login with Mobile OTP</h2>
            <button type="button" id="close-modal-btn" class="btn-secondary" style="padding:4px 10px;">✕</button>
          </div>
          <form id="otp-phone-form" style="display:flex;flex-direction:column;gap:12px;">
            <p class="subtext-sm">Enter your registered mobile number. We'll send a 6-digit OTP by SMS.</p>
            <input type="tel" name="phone" class="field-input" placeholder="10-digit mobile number" required />
            <button type="submit" class="btn-primary" style="width:100%;">Send OTP</button>
          </form>
          <form id="otp-verify-form" style="display:none;flex-direction:column;gap:12px;">
            <p class="subtext-sm" id="otp-hint"></p>
            <input type="text" name="otp" class="field-input" inputmode="numeric" maxlength="8" placeholder="Enter OTP" autocomplete="one-time-code" required />
            <button type="submit" class="btn-primary" style="width:100%;">Verify &amp; Sign In</button>
            <button type="button" id="otp-resend" class="link-red" style="border:none;background:none;padding:0;font-size:12px;">Resend OTP</button>
          </form>
        </div>
      </div>
    `;
    document.getElementById("close-modal-btn").addEventListener("click", close);
    document.getElementById("modal-backdrop").addEventListener("click", e => { if (e.target.id === "modal-backdrop") close(); });
    const phoneForm = document.getElementById("otp-phone-form");
    const verifyForm = document.getElementById("otp-verify-form");
    let phone = "";
    async function sendOtp() {
      try {
        await api("/auth/otp/send", "POST", { phone });
        phoneForm.style.display = "none";
        verifyForm.style.display = "flex";
        document.getElementById("otp-hint").textContent = demo
          ? `Demo mode: enter 4821 (no SMS is sent).`
          : `OTP sent to +91 ${phone}. It expires in a few minutes.`;
        verifyForm.querySelector("[name=otp]").focus();
      } catch (e) { toast(e.message); }
    }
    phoneForm.addEventListener("submit", e => {
      e.preventDefault();
      phone = String(new FormData(phoneForm).get("phone") || "").replace(/\D/g, "").slice(-10);
      sendOtp();
    });
    document.getElementById("otp-resend").addEventListener("click", sendOtp);
    verifyForm.addEventListener("submit", e => {
      e.preventDefault();
      submitAuth(verifyForm, "/auth/otp/verify", { phone, otp: String(new FormData(verifyForm).get("otp") || "") },
        u => `Welcome back, ${u.name}!`);
    });
  }


  function render() {
    const { route, sub, params } = getRoute();
    const app = document.getElementById("app");
    if (!app) return;

    // Route guards (run before rendering so protected pages never flash)
    const PROTECTED_ROUTES = ["account", "orders", "repair-tickets", "saved-addresses", "emi-payments", "cart", "checkout"];
    if (state.user.loggedIn && (route === "login" || route === "signup")) { navigate("home"); return; }
    if (!state.user.loggedIn && PROTECTED_ROUTES.includes(route)) { navigate("login"); return; }

    let html = "";
    switch (route) {
      case "home": html = renderHome(); break;
      case "products": html = renderProducts(params); break;
      case "product": html = renderProductDetail(sub); break;
      case "5g": html = render5gPhones(); break;
      case "deals": html = renderDeals(); break;
      case "exchange": html = renderExchange(); break;
      case "service": html = renderService(); break;
      case "book-repair": html = renderBookRepair(); break;
      case "cart": html = renderCart(); break;
      case "checkout": html = renderCart(); break;
      case "account": html = renderAccount(); break;
      case "orders": html = renderOrders(); break;
      case "repair-tickets": html = renderRepairTickets(); break;
      case "saved-addresses": html = renderSavedAddresses(); break;
      case "emi-payments": html = renderEmiPayments(); break;
      case "login": html = renderLogin(); break;
      case "signup": html = renderSignup(); break;
      default: html = renderHome();
    }

    const routeKey = route + "/" + sub;
    app.classList.toggle("route-enter", routeKey !== ui.lastRouteKey);
    ui.lastRouteKey = routeKey;
    app.innerHTML = html;
    bindEvents();
  }

  function bindEvents() {
    const { route } = getRoute();
    // Search input
    const searchEl = document.getElementById("global-search-input");
    if (searchEl) {
      searchEl.addEventListener("input", e => {
        ui.searchQuery = e.target.value;
        if (getRoute().route === "products") {
          const val = ui.searchQuery;
          render();
          const re = document.getElementById("global-search-input");
          if (re) {
            re.focus();
            re.setSelectionRange(val.length, val.length);
          }
        }
      });
      searchEl.addEventListener("keydown", e => {
        if (e.key === "Enter") {
          ui.productCat = "All";
          navigate("products");
        }
      });
    }

    // Open product detail
    document.querySelectorAll("[data-open-product]").forEach(el => {
      el.addEventListener("click", () => {
        ui.pdpFinishIdx = 0;
        ui.pdpStorageIdx = 0;
        navigate(`product/${el.dataset.openProduct}`);
      });
    });

    // Quick Buy on product card
    document.querySelectorAll("[data-buy-product]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const p = allProducts().find(x => x.id === btn.dataset.buyProduct);
        if (!p) return;
        if (needsPhoneModel(p)) { toast("Choose your phone model first"); navigate(`product/${p.id}`); return; }
        const f = (p.finishes && p.finishes[0]?.fullName) || "Standard";
        const s = (p.storages && p.storages[0]?.size) || "Standard";
        buyNow({
          key: `${p.id}|${f}|${s}`,
          productId: p.id,
          brand: p.brand.toUpperCase(),
          name: p.name,
          variant: `${s} • ${f}`,
          price: p.price,
          image: p.imageHome
        });
      });
    });

    // Add to cart from a product card (stays on the page)
    document.querySelectorAll("[data-cart-product]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const p = allProducts().find(x => x.id === btn.dataset.cartProduct);
        if (!p) return;
        if (needsPhoneModel(p)) { toast("Choose your phone model first"); navigate(`product/${p.id}`); return; }
        const f = (p.finishes && p.finishes[0]?.fullName) || "Standard";
        const sz = (p.storages && p.storages[0]?.size) || "Standard";
        addToCartItem({ key: `${p.id}|${f}|${sz}`, productId: p.id, brand: p.brand.toUpperCase(), name: p.name, variant: `${sz} • ${f}`, price: p.price, image: p.imageHome });
      });
    });

    // Home brand tabs
    document.querySelectorAll("[data-home-brand]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.homeBrand = btn.dataset.homeBrand;
        render();
      });
    });

    // Products category & price tabs
    document.querySelectorAll("[data-prod-cat]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.productCat = btn.dataset.prodCat;
        navigate("products");
        render();
      });
    });
    document.querySelectorAll("[data-prod-price]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.productPrice = btn.dataset.prodPrice;
        render();
      });
    });
    const resetFiltersBtn = document.getElementById("reset-prod-filters");
    if (resetFiltersBtn) {
      resetFiltersBtn.addEventListener("click", () => {
        ui.productCat = "All";
        ui.productPrice = "All Prices";
        ui.searchQuery = "";
        render();
      });
    }
    const openAddProdBtn = document.getElementById("open-add-product-btn");
    if (openAddProdBtn) openAddProdBtn.addEventListener("click", openAddProductModal);

    // PDP finish & storage & actions
    document.querySelectorAll("[data-pdp-finish]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.pdpFinishIdx = Number(btn.dataset.pdpFinish);
        render();
      });
    });
    document.querySelectorAll("[data-pdp-storage]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.pdpStorageIdx = Number(btn.dataset.pdpStorage);
        render();
      });
    });
    const pdpAdd = document.getElementById("pdp-add-cart");
    const pdpBuy = document.getElementById("pdp-buy-now");
    const pdpBrandSel = document.getElementById("pdp-brand-select");
    if (pdpBrandSel) pdpBrandSel.addEventListener("change", e => { ui.pdpBrand = e.target.value; ui.pdpModelSel = ""; ui.pdpModelOther = ""; render(); });
    bindModelPicker("pdp", (v, o) => { ui.pdpModelSel = v; ui.pdpModelOther = o; });
    function handlePdpCart(buy) {
      const pid = (pdpAdd || pdpBuy).dataset.pid;
      const p = allProducts().find(x => x.id === pid);
      if (!p) return;
      const pm = needsPhoneModel(p) ? phoneModelText() : "";
      if (needsPhoneModel(p) && !pm) {
        toast("Please choose your phone model first");
        const f = document.getElementById("pdp-model-select"); if (f) { if (f.scrollIntoView) f.scrollIntoView({ behavior: "smooth", block: "center" }); f.focus(); }
        return;
      }
      const fn = p.finishes[Math.min(ui.pdpFinishIdx, p.finishes.length - 1)];
      const st = p.storages[Math.min(ui.pdpStorageIdx, p.storages.length - 1)];
      (buy ? buyNow : addToCartItem)({
        key: `${p.id}|${fn.fullName}|${st.size}${pm ? "|" + pm : ""}`,
        productId: p.id,
        brand: p.brand.toUpperCase(),
        name: p.name,
        variant: pm ? `For ${pm}` : `${st.size} • ${fn.fullName}`,
        ...(pm ? { phoneModel: pm } : {}),
        price: st.price,
        image: p.imageHome
      });
    }
    if (pdpAdd) pdpAdd.addEventListener("click", () => handlePdpCart(false));
    if (pdpBuy) pdpBuy.addEventListener("click", () => handlePdpCart(true));

    // 5G & Deals tabs
    document.querySelectorAll("[data-5g-tab]").forEach(btn => {
      btn.addEventListener("click", () => { ui.filter5g = btn.dataset["5gTab"]; render(); });
    });
    document.querySelectorAll("[data-deal-tab]").forEach(btn => {
      btn.addEventListener("click", () => { ui.filterDeal = btn.dataset.dealTab; render(); });
    });
    document.querySelectorAll("[data-grab-deal]").forEach(btn => {
      btn.addEventListener("click", () => {
        const d = DATA.deals.find(x => x.id === btn.dataset.grabDeal);
        if (!d) return;
        addToCartItem({
          key: `deal|${d.id}`,
          productId: d.productId,
          brand: d.brand,
          name: d.title,
          variant: d.badge,
          price: d.dealPrice,
          image: d.image
        });
        navigate("cart");
      });
    });

    // Exchange
    const exSelect = document.getElementById("exchange-model-select");
    if (exSelect) {
      exSelect.addEventListener("change", e => {
        ui.exchangeModelIdx = Number(e.target.value);
        render();
      });
    }
    document.querySelectorAll("[data-ex-cond]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.exchangeCondition = btn.dataset.exCond;
        render();
      });
    });
    const applyExBtn = document.getElementById("apply-exchange-btn");
    if (applyExBtn) {
      applyExBtn.addEventListener("click", () => {
        state.exchangeCredit = getExchangeValue();
        saveState();
        toast(`Exchange credit ${formatINR(state.exchangeCredit)} applied to your cart!`);
        navigate("5g");
      });
    }

    // Service
    document.querySelectorAll("[data-srv-brand]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.serviceBrand = btn.dataset.srvBrand; ui.serviceModel = ""; ui.serviceModelOther = "";
        render();
      });
    });
    document.querySelectorAll("[data-select-srv]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.serviceId = btn.dataset.selectSrv;
        const modelName = chosenModel(ui.serviceModel, ui.serviceModelOther);
        if (!modelName) {
          toast("First choose your phone model, then tap Book");
          const box = document.getElementById("service-model-box"); if (box) { if (box.scrollIntoView) box.scrollIntoView({ behavior: "smooth", block: "center" }); const f = document.getElementById("srv-model-select"); if (f) f.focus(); }
          return;
        }
        if (state.user.loggedIn && state.user.name && state.user.phone) {
          btn.disabled = true; btn.textContent = "Booking...";
          bookTicket({ serviceId: ui.serviceId, variantId: getVariant(DATA.repairServices.find(s => s.id === ui.serviceId) || DATA.repairServices[0], ui.serviceVariants[ui.serviceId]).id, brand: ui.serviceBrand, model: modelName, quick: true }, t => `Slot booked! Ticket ${t.id} created.`)
            .then(() => { if (getRoute().route === "service") render(); });
        } else {
          render();
          toast("Please check your name and mobile number, then tap Confirm Repair Slot");
          const f = document.getElementById("quick-service-form"); if (f && f.scrollIntoView) f.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      });
    });
    async function bookTicket(payload, message) {
      try {
        const d = await api("/tickets", "POST", payload);
        state.repairTickets.unshift(d.ticket);
        saveState();
        toast(message(d.ticket));
        navigate("repair-tickets");
      } catch (e) { toast(e.message || "Could not book the repair"); }
    }
    const quickSrvForm = document.getElementById("quick-service-form");
    if (quickSrvForm) {
      quickSrvForm.addEventListener("submit", e => {
        e.preventDefault();
        const srv = DATA.repairServices.find(s => s.id === ui.serviceId) || DATA.repairServices[0];
        const modelName = chosenModel(ui.serviceModel, ui.serviceModelOther);
        if (!modelName) { toast("Please choose your phone model, or type it"); const f = document.getElementById("srv-model-select"); if (f) f.focus(); return; }
        bookTicket({ serviceId: srv.id, variantId: getVariant(srv, ui.serviceVariants[srv.id]).id, brand: ui.serviceBrand, model: modelName, quick: true }, t => `Slot booked! Ticket ${t.id} created.`);
      });
    }

    // Book Repair
    const rBrandSel = document.getElementById("repair-brand-select");
    if (rBrandSel) rBrandSel.addEventListener("change", e => { ui.repairBrand = e.target.value; ui.repairModelSel = ""; ui.repairModelOther = ""; render(); });
    bindModelPicker("rep", (v, o) => { ui.repairModelSel = v; ui.repairModelOther = o; });
    bindModelPicker("srv", (v, o) => { ui.serviceModel = v; ui.serviceModelOther = o; });
    const rSrvSel = document.getElementById("repair-service-select");
    if (rSrvSel) rSrvSel.addEventListener("change", e => { ui.repairServiceId = e.target.value; ui.repairVariant = ""; render(); });
    const rVarSel = document.getElementById("repair-variant-select");
    if (rVarSel) rVarSel.addEventListener("change", e => { ui.repairVariant = e.target.value; render(); });
    document.querySelectorAll("[data-srv-variant]").forEach(sel => sel.addEventListener("change", () => {
      const srv = DATA.repairServices.find(s => s.id === sel.dataset.srvVariant); if (!srv) return;
      ui.serviceVariants[srv.id] = sel.value;
      const pr = document.getElementById("srv-price-" + srv.id); if (pr) pr.textContent = formatINR(getVariant(srv, sel.value).price);
      if (ui.serviceId === srv.id) render();
    }));
    document.querySelectorAll("[data-repair-mode]").forEach(btn => {
      btn.addEventListener("click", () => { ui.repairMode = btn.dataset.repairMode; render(); });
    });
    const rDateInput = document.getElementById("repair-date-input");
    if (rDateInput) {
      rDateInput.addEventListener("change", e => {
        ui.repairDate = e.target.value;
        ui.repairQuickDateIdx = -1;
        render();
      });
    }
    document.querySelectorAll("[data-quick-date]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.repairQuickDateIdx = Number(btn.dataset.quickDate);
        ui.repairDate = btn.dataset.iso;
        render();
      });
    });
    document.querySelectorAll("[data-time-slot]").forEach(btn => {
      btn.addEventListener("click", () => {
        ui.repairTimeSlot = btn.dataset.timeSlot;
        render();
      });
    });
    const fullRepairForm = document.getElementById("full-repair-form");
    if (fullRepairForm) {
      fullRepairForm.addEventListener("submit", e => {
        e.preventDefault();
        const srv = DATA.repairServices.find(s => s.id === ui.repairServiceId) || DATA.repairServices[0];
        const brand = ui.repairBrand, model = chosenModel(ui.repairModelSel, ui.repairModelOther);
        if (!model) { toast("Please choose your phone model, or type it"); const f = document.getElementById("rep-model-select"); if (f) f.focus(); return; }
        bookTicket({ serviceId: srv.id, variantId: getVariant(srv, ui.repairVariant).id, brand, model, mode: ui.repairMode, date: ui.repairDate, slot: ui.repairTimeSlot },
          t => `Repair confirmed (${t.id}) for ${ui.repairTimeSlot}`);
      });
    }

    // Cart controls
    document.querySelectorAll("[data-qty-dec]").forEach(btn => {
      btn.addEventListener("click", () => {
        const list = screenItems(), idx = list.findIndex(c => c.key === btn.dataset.qtyDec);
        if (idx === -1) return;
        list[idx].qty -= 1;
        if (list[idx].qty <= 0) { if (isCheckout()) { ui.buyNow = null; navigate("home"); return; } list.splice(idx, 1); }
        saveState();
        render();
      });
    });
    document.querySelectorAll("[data-qty-inc]").forEach(btn => {
      btn.addEventListener("click", () => {
        const item = screenItems().find(c => c.key === btn.dataset.qtyInc);
        if (!item) return;
        item.qty += 1;
        saveState();
        render();
      });
    });
    const addAdapterBtn = document.getElementById("add-adapter-addon");
    if (addAdapterBtn) {
      addAdapterBtn.addEventListener("click", () => {
        addToCartItem({
          key: "apple-20w-charger|Matte White|20W USB-C",
          productId: "apple-20w-charger",
          brand: "APPLE",
          name: "20W USB-C Fast Charger",
          variant: "Original Apple",
          price: 1900,
          image: "assets/ccde93b395b313a2.png"
        });
      });
    }
    document.querySelectorAll("[data-delivery-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.deliveryMode = btn.dataset.deliveryMode;
        saveState();
        render();
      });
    });
    document.querySelectorAll("[data-pay-method]").forEach(btn => {
      btn.addEventListener("click", () => { ui.payMethod = btn.dataset.payMethod; render(); });
    });
    const placeOrderBtn = document.getElementById("place-order-btn");
    if (placeOrderBtn) {
      placeOrderBtn.addEventListener("click", async () => {
        const orderItems = screenItems(), co = isCheckout();
        if (!orderItems.length) return;
        placeOrderBtn.disabled = true;
        try {
          const defAddr = (state.addresses || []).find(a => a.isDefault);
          const data = await api("/orders", "POST", {
            items: orderItems,
            deliveryMode: state.deliveryMode,
            exchangeCredit: state.exchangeCredit || 0,
            paymentMethod: appConfig.razorpayKeyId ? ui.payMethod : "store",
            addressId: defAddr ? defAddr.id : undefined
          });
          upsertOrder(data.order);
          if (co) ui.buyNow = null; else state.cart = [];
          state.exchangeCredit = 0;
          saveState();
          if (data.razorpay) {
            try { await completePayment(data.razorpay); } catch (e) { toast(e.message); }
          } else {
            toast(`Order ${data.order.id} placed successfully!`);
          }
          navigate("orders");
        } catch (e) {
          toast(e.message || "Could not place the order");
          placeOrderBtn.disabled = false;
        }
      });
    }
    document.querySelectorAll("[data-pay-order]").forEach(btn => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const d = await api(`/orders/${btn.dataset.payOrder}/pay`, "POST");
          await completePayment(d.razorpay);
        } catch (e) { toast(e.message); }
        render();
      });
    });

    // Account, Orders, Addresses, Payments
    const changePwBtn = document.getElementById("change-pw-btn");
    if (changePwBtn) changePwBtn.addEventListener("click", () => openPasswordModal(false));
    const signoutBtn = document.getElementById("signout-btn");
    if (signoutBtn) {
      signoutBtn.addEventListener("click", () => {
        clearTimeout(syncTimer);
        localStorage.removeItem(TOKEN_KEY);
        state = { ...clone(DATA.initialState), customProducts: [] };
        state.user.loggedIn = false;
        saveState();
        toast("Signed out of HySpark account");
        navigate("login");
      });
    }
    document.querySelectorAll("[data-order-filter]").forEach(btn => {
      btn.addEventListener("click", () => { ui.orderFilter = btn.dataset.orderFilter; render(); });
    });
    document.querySelectorAll("[data-buy-again]").forEach(btn => {
      btn.addEventListener("click", () => {
        navigate(`product/${btn.dataset.buyAgain}`);
      });
    });
    document.querySelectorAll("[data-select-addr]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.selectAddr;
        state.addresses.forEach(a => { a.isDefault = a.id === id; });
        saveState();
        toast("Default delivery address updated");
        render();
      });
    });
    const addAddrForm = document.getElementById("add-address-form");
    if (addAddrForm) {
      addAddrForm.addEventListener("submit", e => {
        e.preventDefault();
        const fd = new FormData(addAddrForm);
        const label = String(fd.get("label") || "").trim();
        const street = String(fd.get("street") || "").trim();
        if (!label || !street) return;
        state.addresses.forEach(a => { a.isDefault = false; });
        state.addresses.push({
          id: "addr-" + Date.now(),
          label,
          isDefault: true,
          type: label.toLowerCase().includes("store") ? "store" : "home",
          street,
          phone: state.user.phone
        });
        saveState();
        toast(`Saved "${label}" as default address`);
        render();
      });
    }
    document.querySelectorAll("[data-select-pm]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.selectPm;
        state.paymentMethods.forEach(pm => { pm.isDefault = pm.id === id; });
        saveState();
        toast("Default payment method updated");
        render();
      });
    });
    document.querySelectorAll("[data-call-store], #support-call-link").forEach(el => {
      el.addEventListener("click", () => toast(`Calling HySpark Store: ${DATA.store.phone}`));
    });

    // Auth Login & Signup
    const toggleLoginPw = document.getElementById("toggle-login-pw");
    if (toggleLoginPw) {
      toggleLoginPw.addEventListener("click", () => {
        // flip the field in place so what the user already typed is kept
        ui.showLoginPassword = !ui.showLoginPassword;
        const inp = document.getElementById("login-password-input");
        if (inp) inp.type = ui.showLoginPassword ? "text" : "password";
      });
    }
    const toggleSignupPw = document.getElementById("toggle-signup-pw");
    if (toggleSignupPw) {
      toggleSignupPw.addEventListener("click", () => {
        ui.showSignupPassword = !ui.showSignupPassword;
        const inp = toggleSignupPw.parentElement.querySelector("input");
        if (inp) inp.type = ui.showSignupPassword ? "text" : "password";
      });
    }
    const forgotPwBtn = document.getElementById("forgot-pw-btn");
    if (forgotPwBtn) {
      forgotPwBtn.addEventListener("click", () => toast("Use Mobile OTP below or contact +91 75984 74375"));
    }
    const otpBtn = document.getElementById("otp-login-btn");
    if (otpBtn) otpBtn.addEventListener("click", openOtpModal);

    const loginForm = document.getElementById("login-form");
    if (loginForm) {
      loginForm.addEventListener("submit", e => {
        e.preventDefault();
        const fd = new FormData(loginForm);
        submitAuth(loginForm, "/auth/login", {
          identifier: String(fd.get("identifier") || ""),
          password: String(fd.get("password") || "")
        }, u => `Welcome back, ${u.name}!`);
      });
    }
    const signupForm = document.getElementById("signup-form");
    if (signupForm) {
      signupForm.addEventListener("submit", e => {
        e.preventDefault();
        const fd = new FormData(signupForm);
        submitAuth(signupForm, "/auth/signup", {
          name: String(fd.get("fullName") || "").trim(),
          phone: String(fd.get("phone") || "").trim(),
          email: String(fd.get("email") || "").trim(),
          password: String(fd.get("password") || "")
        }, u => `Account created for ${u.name}!`);
      });
    }
    // Redirect logged-in users away from auth pages
    if (state.user.loggedIn && (route === "login" || route === "signup")) {
      navigate("home");
      return;
    }

    // Redirect logged-out users to login from protected pages
    const protectedRoutes = ["account", "orders", "repair-tickets", "saved-addresses", "emi-payments", "cart", "checkout"];
    if (!state.user.loggedIn && protectedRoutes.includes(route)) {
      navigate("login");
      return;
    }

    // Modal handlers
    const backdrop = document.getElementById("modal-backdrop");
    const closeBtn = document.getElementById("close-modal-btn");
    if (closeBtn) closeBtn.addEventListener("click", closeModal);
    if (backdrop) {
      backdrop.addEventListener("click", e => {
        if (e.target === backdrop) closeModal();
      });
    }
    const addProductForm = document.getElementById("add-product-form");
    if (addProductForm) {
      addProductForm.addEventListener("submit", e => {
        e.preventDefault();
        const fd = new FormData(addProductForm);
        const name = String(fd.get("name") || "").trim();
        const brand = String(fd.get("brand") || "").trim();
        const category = String(fd.get("category") || "Mobiles");
        const price = Number(fd.get("price") || 0);
        const subtitle = String(fd.get("subtitle") || "").trim();
        if (!name || !brand || !price) return;
        const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Date.now();
        const newProd = {
          id,
          name,
          brand,
          category,
          eyebrow: `${category.toUpperCase()} • ${brand.toUpperCase()}`,
          detailEyebrow: `${brand.toUpperCase()} • SEALED BOX`,
          subtitle,
          price,
          badge: "New",
          badgeTone: "green",
          is5g: category === "Mobiles",
          rating: "5.0 (1)",
          emiText: "In stock at Ramanathapuram showroom",
          imageHome: category === "Mobiles" ? "assets/13b4f7daa3f577e7.png" : "assets/ccde93b395b313a2.png",
          imageCatalog: category === "Mobiles" ? "assets/13b4f7daa3f577e7.png" : "assets/ccde93b395b313a2.png",
          imageDetail: category === "Mobiles" ? "assets/13b4f7daa3f577e7.png" : "assets/ccde93b395b313a2.png",
          finishes: [{ label: "Standard", fullName: "Standard Edition", color: "#1a1b23" }],
          storages: [{ size: "Standard", price }],
          specs: DATA.products[0].specs
        };
        state.customProducts = [newProd, ...(state.customProducts || [])];
        saveState();
        closeModal();
        toast(`Added "${name}" to All Products`);
        render();
      });
    }
  }

  window.addEventListener("hashchange", () => {
    window.scrollTo(0, 0);
    render();
    if (["orders", "repair-tickets", "account"].includes(getRoute().route)) refreshRemote();
  });

  restoreSession().finally(() => {
    if (!window.location.hash) {
      window.location.hash = "#login";
    } else {
      render();
    }
    if (state.user.loggedIn && state.user.mustChange) openPasswordModal(true);
  });
})();
