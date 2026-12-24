/* HySpark Owner — business manager (ERP). Vanilla SPA talking to /api/admin/*. */
(function () {
  "use strict";
  const TK = "hyspark_owner_token";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const inr = n => "₹" + Math.round(Number(n) || 0).toLocaleString("en-IN");
  const pad = n => String(n).padStart(2, "0");
  const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fmtDT = s => { const d = new Date(s); return isNaN(d) ? "" : d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }); };
  const dayOf = s => isoDate(new Date(s));

  const abs = u => (u && !/^(\/|https?:|data:)/.test(u) ? "/" + u : u || "");
  const setTheme = t => { document.documentElement.dataset.theme = t; try { localStorage.setItem("hyspark_owner_theme", t); } catch (_) { } };
  try { const t = localStorage.getItem("hyspark_owner_theme"); if (t) document.documentElement.dataset.theme = t; else if (matchMedia("(prefers-color-scheme: dark)").matches) document.documentElement.dataset.theme = "dark"; } catch (_) { }
  let token = localStorage.getItem(TK) || "";
  const S = { settings: null, products: [], categories: [], orders: [], tickets: [], customers: [], summary: null, meta: {} };
  const pos = { cart: [], q: "", payMode: "Cash", discount: 0, name: "", phone: "", note: "" };

  async function api(path, method = "GET", body) {
    const res = await fetch("/api/admin" + path, {
      method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    let d = {}; try { d = await res.json(); } catch (_) { }
    if (res.status === 401 && token) { logout(true); throw new Error("Session expired — sign in again"); }
    if (!res.ok) throw new Error(d.error || "Request failed");
    return d;
  }
  let tt;
  function toast(msg, err) { const t = $("#toast"); t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false; clearTimeout(tt); tt = setTimeout(() => t.hidden = true, 3200); }
  const where = e => { const m = String((e && e.stack) || "").match(/app\.js:(\d+):(\d+)/); return m ? "line " + m[1] : ""; };
  const failMsg = e => (e instanceof TypeError ? e.message + " (" + where(e) + ")" : (e && e.message) || "Something went wrong");
  const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); toast(failMsg(e), true); } };
  window.addEventListener("unhandledrejection", ev => { console.error(ev.reason); toast(failMsg(ev.reason), true); });
  function modal(html) { const m = $("#modal"); m.innerHTML = `<div class="modal">${html}</div>`; m.hidden = false; m.onclick = e => { if (e.target === m) closeModal(); }; return m; }
  function closeModal() { const m = $("#modal"); m.hidden = true; m.innerHTML = ""; }
  const pill = (t, k) => `<span class="pill ${k || ""}">${esc(t)}</span>`;
  const stKind = s => ({ Delivered: "ok", Completed: "ok", Cancelled: "bad", "Awaiting Payment": "warn" }[s] || "pri");

  // ---------- auth ----------
  function logout(silent) { token = ""; localStorage.removeItem(TK); renderLogin(); if (!silent) toast("Signed out"); }
  function renderLogin() {
    $("#app").innerHTML = `<div class="login"><form class="box" id="lf"><h1>HySpark Owner</h1><p>Sign in to manage your store</p>
      <label>Owner password</label><input type="password" id="lp" autocomplete="current-password" autofocus required>
      <button class="btn" style="width:100%;margin-top:16px">Sign in</button></form></div>`;
    $("#lf").onsubmit = async e => {
      e.preventDefault();
      try {
        const res = await fetch("/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: $("#lp").value }) });
        const d = await res.json();
        if (!res.ok) throw new Error(d.error || "Login failed");
        token = d.token; localStorage.setItem(TK, token); boot();
      } catch (err) { toast(err.message, true); }
    };
  }

  // ---------- data ----------
  async function loadAll() {
    const [sum, prod, ord, tk, cu, st, pa, pu, ex] = await Promise.all([api("/summary"), api("/products"), api("/orders"), api("/tickets"), api("/customers"), api("/settings"), api("/parties"), api("/purchases"), api("/expenses")]);
    S.parties = pa.parties; S.purchases = pu.purchases; S.expenses = ex.expenses; S.expCats = ex.categories;
    S.summary = sum; S.products = prod.products; S.products.forEach(p => { p.imageHome = abs(p.imageHome); }); S.categories = prod.categories; S.orders = ord.orders; S.orderStatuses = ord.statuses;
    S.tickets = tk.tickets; S.ticketStatuses = tk.statuses; S.services = tk.services; S.brands = tk.brands;
    S.customers = cu.customers; S.settings = st.settings;
  }
  async function boot() {
    if (!token) return renderLogin();
    try { await loadAll(); } catch (e) { if (token) toast(e.message, true); return; }
    renderShell();
  }

  // ---------- shell / routing ----------
  const ICONS = {
    home: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/></svg>',
    bill: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/></svg>',
    cart: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M3 4h2l2.4 11h10.4L20 7H6.2"/></svg>',
    wrench: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3z"/><path d="M14.7 6.3l-2.6-2.6 3-1 1.7 1.7z"/></svg>',
    box: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/></svg>',
    tag: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.2"/></svg>',
    users: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><path d="M16 5a3 3 0 0 1 0 6M18 14.8c1.8.7 3 2.4 3 5.2"/></svg>',
    inbox: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 13l3-8h12l3 8v6H3z"/><path d="M3 13h5l1 3h6l1-3h5"/></svg>',
    wallet: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 7l2-3h12v3M16 14h2"/></svg>',
    chart: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16h16"/><path d="M8 16V11M12 16V7M16 16v-3"/></svg>',
    team: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    gear: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>'
  };
  // [first route, icon, label, all routes that light it up]
  const NAV = [
    [null, [["dashboard", "home", "Home", ["dashboard"]], ["pos", "bill", "New Sale", ["pos"]], ["orders", "cart", "Orders", ["orders"]], ["service", "wrench", "Service Bookings", ["service"]]]],
    ["SHOP", [["products", "box", "Products & Stock", ["products", "deals", "serviceprices"]], ["customers", "users", "Customers", ["customers"]]]],
    ["BUYING", [["purchase", "inbox", "Purchases & Suppliers", ["purchase", "parties"]]]],
    ["TEAM", [["hr", "team", "HR & Payroll", ["hr", "attendance", "payroll"]], ["attreport", "calendar", "Attendance & Leave", ["attreport", "leave", "balance", "shifts"]]]],
    ["MONEY", [["expenses", "wallet", "Expenses", ["expenses"]], ["accounting", "chart", "Profit & Reports", ["accounting", "transaction", "reports"]]]],
    [null, [["settings", "gear", "Settings", ["settings"]]]]
  ];
  const PAGES = {
    dashboard: ["Home", "Your shop at a glance."],
    pos: ["New Sale", "Bill a customer at the counter. Tap products to add them."],
    orders: ["Orders", "Orders from the website and the counter. Change the status as you work on them."],
    service: ["Service Bookings", "Book repair time slots and track repair jobs."],
    products: ["Products & Stock", "Add products, change price and stock. The website updates instantly."],
    deals: ["Offers", "Special offers shown on the website's Deals page."],
    serviceprices: ["Repair Services", "Add or change repair services, their types (like AMOLED or LED display) with prices, and the phone brands & models customers can pick."],
    customers: ["Customers", "People who signed up on your website."],
    purchase: ["Purchases", "Record stock you buy. Stock goes up automatically."],
    parties: ["Suppliers", "The people you buy stock from, and what you owe them."],
    expenses: ["Expenses", "Shop costs like rent, salary and electricity."],
    accounting: ["Profit & Dues", "Your profit, money to receive and money to pay."],
    transaction: ["Money Book", "Every rupee that came in or went out."],
    reports: ["Sales Report", "Sales by day, product and category. Download as CSV."],
    hr: ["Employees", "Your staff list and monthly salaries."],
    attendance: ["Attendance", "Mark who came to work each day."],
    payroll: ["Payroll", "Monthly salary calculated from attendance. Pay salary and give advances here."],
    attreport: ["Attendance & Leave", "Who is in today, monthly attendance report and leave overview."],
    leave: ["Leave Requests", "Approve or reject leave. Approved leave is marked in attendance automatically."],
    shifts: ["Shift Scheduling", "Set shift timings and each employee's weekly roster."],
    balance: ["Leave Balance", "Yearly leave allowed and used by each employee."],
    settings: ["Settings", "Your password, shop details and service time slots."]
  };
  const HRTABS = [["hr", "Employees"], ["attendance", "Attendance"], ["payroll", "Payroll"]];
  const LVTABS = [["attreport", "Overview"], ["leave", "Leave Requests"], ["balance", "Leave Balance"], ["shifts", "Shifts"]];
  const TABS = {
    attreport: LVTABS, leave: LVTABS, balance: LVTABS, shifts: LVTABS,
    hr: HRTABS, attendance: HRTABS, payroll: HRTABS,
    products: [["products", "Products"], ["deals", "Offers"], ["serviceprices", "Repair Services"]], deals: [["products", "Products"], ["deals", "Offers"], ["serviceprices", "Repair Services"]], serviceprices: [["products", "Products"], ["deals", "Offers"], ["serviceprices", "Repair Services"]],
    purchase: [["purchase", "Purchases"], ["parties", "Suppliers"]], parties: [["purchase", "Purchases"], ["parties", "Suppliers"]],
    accounting: [["accounting", "Profit & Dues"], ["transaction", "Money Book"], ["reports", "Sales Report"]], transaction: [["accounting", "Profit & Dues"], ["transaction", "Money Book"], ["reports", "Sales Report"]], reports: [["accounting", "Profit & Dues"], ["transaction", "Money Book"], ["reports", "Sales Report"]]
  };
  const route = () => (location.hash.replace("#", "") || "dashboard").split("?")[0];
  function renderShell() {
    $("#app").innerHTML = `<div class="shell"><aside class="side" id="side"><div class="brand">HySpark<small>Owner • Business Manager</small></div>
      ${NAV.map(([h, items]) => (h ? `<div class="navsep"></div>` : "") + items.map(([k, i, l, rs]) => `<a data-r="${k}" data-rs="${rs.join(",")}" href="#${k}"><span class="ic">${ICONS[i]}</span>${l}</a>`).join("")).join("")}<div class="grow"></div>
      <a href="/" target="_blank" rel="noopener"><span class="ic"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5H5V6h5"/></svg></span>View website</a><button class="out" id="lo">Sign out</button></aside>
      <div class="mainwrap"><header class="top"><button class="menu-btn" id="mb" aria-label="Menu">☰</button><input id="gs" class="gsearch" placeholder="Search products…"><span class="sp"></span><button class="themebtn" id="tb" title="Dark / light mode" aria-label="Toggle dark mode"></button><span class="who" title="Signed in as owner">Owner</span></header><main><div id="view"></div></main></div></div>`;
    $("#gs").onkeydown = e => { if (e.key !== "Enter") return; const q = e.target.value.trim(); if (!q) return; pf.q = q; of.q = ""; location.hash = "products"; if (route() === "products") show(); };
    $("#lo").onclick = () => logout();
    const tb = $("#tb"), paint = () => { tb.textContent = document.documentElement.dataset.theme === "dark" ? "Light mode" : "Dark mode"; };
    tb.onclick = () => { setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"); paint(); }; paint();
    $("#mb").onclick = () => $("#side").classList.toggle("open");
    $$("#side a[data-r]").forEach(a => a.onclick = () => $("#side").classList.remove("open"));
    show();
  }
  const views = {};
  function show() {
    if (!S.settings) return;
    const r = route();
    $$("#side a[data-r]").forEach(a => a.classList.toggle("on", a.dataset.rs.split(",").includes(r)));
    const root = $("#view"); if (!root) return;
    const pg = PAGES[r] || PAGES.dashboard, tabs = TABS[r];
    root.innerHTML = `${tabs ? `<div class="tabs">${tabs.map(([k, l]) => `<a href="#${k}" class="${k === r ? "on" : ""}">${l}</a>`).join("")}</div>` : ""}${r === "dashboard" ? "" : `<h1 class="ptitle">${pg[0]}</h1><p class="help">${pg[1]}</p>`}<div id="vbody"></div>`;
    const v = $("#vbody");
    const showErr = err => { console.error(err); v.innerHTML = `<div class="card"><h3>This page could not load</h3><p class="mut">${esc(failMsg(err))}</p><p class="small mut">Please send this message to your developer.</p><button class="btn" id="rl">Reload page</button></div>`; const b = $("#rl"); if (b) b.onclick = () => location.reload(); };
    try { const res = (views[r] || views.dashboard)(v); if (res && res.catch) res.catch(showErr); } catch (err) { showErr(err); }
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", show);
  async function refresh() { await loadAll(); show(); }

  // ---------- dashboard ----------
  views.dashboard = v => {
    const sm = S.summary, today = isoDate(new Date());
    const live = S.orders.filter(o => o.status !== "Cancelled" && o.paymentStatus === "paid");
    const days = [...Array(14)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - (13 - i)); return isoDate(d); });
    const val = Object.fromEntries(days.map(d => [d, 0]));
    live.forEach(o => { const d = dayOf(o.createdAt); if (d in val) val[d] += o.total; });
    const mx = Math.max(1, ...Object.values(val));
    const toReceive = S.orders.filter(o => o.status !== "Cancelled" && !["paid", "refunded"].includes(o.paymentStatus)).reduce((t, o) => t + o.total, 0);
    const tracked = S.products.filter(p => p.active !== false && p.stock !== null && p.stock !== undefined);
    const low = tracked.filter(p => p.stock > 0 && p.stock <= (p.lowStockAt || S.settings.lowStock)), out = tracked.filter(p => p.stock <= 0);
    const newOrders = S.orders.filter(o => ["Confirmed", "Awaiting Payment"].includes(o.status)).length;
    const todayJobs = S.tickets.filter(t => t.date === today && !["Completed", "Cancelled"].includes(t.status)).length;
    const todo = [
      [newOrders, "new order(s) to process", "orders", "warn"], [todayJobs, "service job(s) booked for today", "service", "warn"],
      [out.length, "product(s) out of stock", "products", "bad"], [low.length, "product(s) running low", "products", "warn"], [sm.payables > 0 ? 1 : 0, "supplier payment due: " + inr(sm.payables), "purchase", "warn"]
    ].filter(x => x[0]);
    const upcoming = S.tickets.filter(t => t.date >= today && !["Completed", "Cancelled"].includes(t.status)).sort((a, b) => (a.date + a.slot).localeCompare(b.date + b.slot)).slice(0, 4);
    const hr = new Date().getHours(), hi = hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening";
    v.innerHTML = `<div class="hello"><div><div class="hi">${hi}</div><div class="hsub">${esc(S.settings.storeName)} &middot; ${new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</div></div>
      <div class="bar" style="margin:0"><a class="btn" href="#pos">New sale</a><a class="btn sec" href="#service">Book service</a><a class="btn sec" href="#products">Add product</a></div></div>
      <div class="grid g4">
        <div class="gk gk-green"><span class="gki">${ICONS.chart}</span><div class="l">TODAY'S SALES</div><div class="v">${inr(sm.salesToday)}</div><div class="s">${sm.ordersToday} order(s) today</div></div>
        <div class="gk gk-purple"><span class="gki">${ICONS.bill}</span><div class="l">THIS MONTH</div><div class="v">${inr(sm.salesMonth)}</div><div class="s">Expenses ${inr(sm.expensesMonth)}</div></div>
        <div class="gk gk-orange"><span class="gki">${ICONS.inbox}</span><div class="l">TO RECEIVE</div><div class="v">${inr(toReceive)}</div><div class="s">unpaid customer orders</div></div>
        <div class="gk gk-red"><span class="gki">${ICONS.wallet}</span><div class="l">TO PAY</div><div class="v">${inr(sm.payables)}</div><div class="s">owed to suppliers</div></div>
      </div>
      <div class="grid g2" style="margin-top:16px">
        <div class="card"><h3>Needs your attention</h3>${todo.length ? todo.map(([n, t, h, k]) => `<a class="todo" href="#${h}">${pill(String(n > 1 || k === "bad" ? n : "!"), k)} <span>${esc(t)}</span><span class="go">›</span></a>`).join("") : '<p class="mut" style="padding:14px 0;text-align:center">✓ All clear. Nothing needs attention.</p>'}</div>
        <div class="card"><h3>Sales — last 14 days</h3><div class="bars">${days.map(d => `<div title="${d}: ${inr(val[d])}"><i style="height:${Math.round(val[d] / mx * 100)}%"></i>${d.slice(8)}</div>`).join("")}</div></div>
        <div class="card"><h3>Latest orders</h3>${S.orders.length ? `<table>${S.orders.slice(0, 5).map(o => `<tr><td class="b">#${esc(o.id)}</td><td>${esc(o.customer?.name)}</td><td>${pill(o.status, stKind(o.status))}</td><td class="r b">${inr(o.total)}</td></tr>`).join("")}</table>` : '<p class="mut">No orders yet.</p>'}<a class="more" href="#orders">See all orders →</a></div>
        <div class="card"><h3>Coming service bookings</h3>${upcoming.length ? upcoming.map(t => `<div class="srow"><div class="grow"><div class="b">${esc(t.title)}</div><div class="small mut">${esc(t.customer?.name)} • ${esc(t.customer?.phone)}</div></div><div class="r small"><b>${esc(t.date)}</b><br>${esc(t.slot || "")}</div></div>`).join("") : '<p class="mut" style="padding:14px 0;text-align:center">No upcoming bookings</p>'}<a class="more" href="#service">Open service bookings →</a></div>
      </div>`;
  };

  // ---------- POS ----------
  // asks which phone a temper / back cover is for (list of brands & models, or type one)
  function askPhoneModel(title) {
    return new Promise(async resolve => {
      if (!S.repairModels) { try { S.repairModels = (await api("/repair-config")).repair.brands; } catch (e) { S.repairModels = {}; } }
      const brands = Object.keys(S.repairModels);
      const fill = () => { const l = S.repairModels[$("#pm_b").value] || []; $("#pm_m").innerHTML = '<option value="">— choose model —</option>' + l.map(x => `<option>${esc(x)}</option>`).join("") + '<option value="__other">Other (type below)</option>'; };
      modal(`<h3>Phone model for ${esc(title)}</h3><label>Brand</label><select id="pm_b">${brands.map(b => `<option>${esc(b)}</option>`).join("")}</select>
        <label>Model</label><select id="pm_m"></select><input id="pm_o" placeholder="Type the phone model" maxlength="60" style="margin-top:8px;display:none">
        <div style="display:flex;gap:10px;margin-top:14px"><button class="btn" id="pm_ok">Add to bill</button><button class="btn sec" id="pm_x">Cancel</button></div>`);
      fill();
      $("#pm_b").onchange = fill;
      $("#pm_m").onchange = () => { $("#pm_o").style.display = $("#pm_m").value === "__other" ? "" : "none"; };
      $("#pm_x").onclick = () => { closeModal(); resolve(""); };
      $("#pm_ok").onclick = () => {
        const br = $("#pm_b").value, sel = $("#pm_m").value, m = sel === "__other" ? $("#pm_o").value.trim() : sel;
        if (!m) return toast("Choose or type the phone model", true);
        closeModal(); resolve(m.toLowerCase().startsWith(br.toLowerCase()) ? m : (br + " " + m));
      };    });
  }

  views.pos = v => {
    const q = pos.q.toLowerCase();
    const plist = S.products.filter(p => p.active !== false && (!q || (p.name + " " + p.brand + " " + p.category).toLowerCase().includes(q))).slice(0, 60);
    const sub = pos.cart.reduce((s, l) => s + l.price * l.qty, 0);
    const disc = Math.max(0, Math.min(sub, Number(pos.discount) || 0));
    v.innerHTML = `<h2>New Sale (Counter billing)</h2><div class="pos">
      <div class="card"><div class="bar"><input id="pq" placeholder="Search product / brand…" value="${esc(pos.q)}" style="flex:1"></div>
        <div class="plist">${plist.map(p => { const out = p.stock !== null && p.stock !== undefined && p.stock <= 0; return `<button class="pc ${out ? "out" : ""}" data-add="${esc(p.id)}"><img src="${esc(p.imageHome)}" alt="" loading="lazy"><div class="n">${esc(p.name)}</div><div class="small mut">${inr(p.price)} • ${p.stock === null || p.stock === undefined ? "∞" : p.stock + " in stock"}</div></button>`; }).join("") || `<p class="mut">No products found.</p>`}</div></div>
      <div class="card"><h3>Bill</h3>
        ${pos.cart.length ? `<table>${pos.cart.map((l, i) => `<tr><td>${esc(l.name)}</td><td style="width:70px"><input type="number" min="1" value="${l.qty}" data-q="${i}"></td><td style="width:100px"><input type="number" min="0" value="${l.price}" data-p="${i}"></td><td><button class="btn bad sm" data-rm="${i}">✕</button></td></tr>`).join("")}</table>` : `<p class="mut">Tap a product to add it.</p>`}
        <div class="row2"><div><label>Customer phone</label><input id="pph" value="${esc(pos.phone)}" inputmode="numeric" maxlength="10" placeholder="optional"></div><div><label>Customer name</label><input id="pnm" value="${esc(pos.name)}" placeholder="Walk-in customer"></div></div>
        <div class="row2"><div><label>Discount (₹)</label><input id="pdi" type="number" min="0" value="${pos.discount || ""}"></div><div><label>Payment</label><select id="ppm">${["Cash", "UPI", "Card"].map(m => `<option ${pos.payMode === m ? "selected" : ""}>${m}</option>`).join("")}</select></div></div>
        <label>Note</label><input id="pno" value="${esc(pos.note)}" maxlength="200">
        <div style="display:flex;justify-content:space-between;margin:14px 0 4px"><span class="mut">Subtotal</span><span>${inr(sub)}</span></div>
        <div style="display:flex;justify-content:space-between;font-size:20px;font-weight:800"><span>Total</span><span>${inr(sub - disc)}</span></div>
        <button class="btn" id="pdone" style="width:100%;margin-top:12px" ${pos.cart.length ? "" : "disabled"}>Complete sale</button></div></div>`;
    $("#pq").oninput = e => { pos.q = e.target.value; const pos2 = e.target.selectionStart; views.pos(v); const i = $("#pq"); i.focus(); i.setSelectionRange(pos2, pos2); };
    const keep = () => { pos.phone = $("#pph").value.replace(/\D/g, ""); pos.name = $("#pnm").value; pos.discount = $("#pdi").value; pos.payMode = $("#ppm").value; pos.note = $("#pno").value; };
    $$("[data-add]").forEach(b => b.onclick = () => {
      keep(); const p = S.products.find(x => x.id === b.dataset.add);
      if (p.stock !== null && p.stock !== undefined && p.stock <= 0) return toast("Out of stock", true);
      const addLine = pm => {
        const ex = pos.cart.find(l => l.productId === p.id && (l.phoneModel || "") === (pm || ""));
        if (ex) ex.qty++; else pos.cart.push({ productId: p.id, name: p.name + (pm ? " — " + pm : ""), price: p.price, qty: 1, ...(pm ? { phoneModel: pm } : {}) });
        views.pos(v);
      };
      if (["Temper", "Backcase"].includes(p.category)) askPhoneModel(p.name).then(pm => { if (pm) addLine(pm); }); else addLine("");
    });
    $$("[data-q]").forEach(i => i.onchange = () => { keep(); pos.cart[+i.dataset.q].qty = Math.max(1, parseInt(i.value, 10) || 1); views.pos(v); });
    $$("[data-p]").forEach(i => i.onchange = () => { keep(); pos.cart[+i.dataset.p].price = Math.max(0, Number(i.value) || 0); views.pos(v); });
    $$("[data-rm]").forEach(b => b.onclick = () => { keep(); pos.cart.splice(+b.dataset.rm, 1); views.pos(v); });
    $("#pph").onchange = guard(async () => { keep(); if (pos.phone.length === 10) { const d = await api("/lookup?phone=" + pos.phone); if (d.customer && !pos.name) { pos.name = d.customer?.name; $("#pnm").value = pos.name; toast("Customer found: " + d.customer?.name); } } });
    $("#pdone").onclick = guard(async () => {
      keep();
      const d = await api("/sales", "POST", { items: pos.cart.map(l => ({ productId: l.productId, qty: l.qty, unitPrice: l.price, phoneModel: l.phoneModel })), customerName: pos.name, phone: pos.phone, payMode: pos.payMode, discount: pos.discount, note: pos.note });
      Object.assign(pos, { cart: [], discount: 0, name: "", phone: "", note: "" });
      toast("Sale recorded "); await refresh(); invoice(d.order);
    });
  };

  // ---------- invoice ----------
  function invoice(o) {
    const st = S.settings, rate = Number(st.gstRate) || 0;
    const taxable = rate ? o.total / (1 + rate / 100) : o.total, gst = o.total - taxable;
    modal(`<div id="inv"><h3 style="margin:0">${esc(st.storeName)}</h3><div class="small mut">${esc(st.address)}${st.phone ? " • " + esc(st.phone) : ""}${st.gstin ? "<br>GSTIN: " + esc(st.gstin) : ""}</div><hr>
      <div class="small"><b>Invoice #${esc(o.id)}</b> • ${esc(fmtDT(o.createdAt))}<br>Customer: ${esc(o.customer?.name)} ${esc(o.customer?.phone || "")}<br>Payment: ${esc(o.payMode || o.paymentMethod)} • ${esc(o.paymentStatus)}</div>
      <table style="margin-top:10px"><tr><th>Item</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr>
      ${(o.items || []).map(l => `<tr><td>${esc(l.name)}<div class="small mut">${esc(l.variant || "")}</div></td><td class="r">${l.qty}</td><td class="r">${inr(l.price)}</td><td class="r">${inr(l.price * l.qty)}</td></tr>`).join("")}</table>
      <div class="r" style="margin-top:10px">${o.discount ? `<div>Discount: −${inr(o.discount)}</div>` : ""}${(o.bankOffer || o.exchangeCredit) ? `<div>Offers/exchange: −${inr((o.bankOffer || 0) + (o.exchangeCredit || 0))}</div>` : ""}${rate ? `<div class="small mut">Taxable ${inr(taxable)} + GST ${rate}% ${inr(gst)} (incl.)</div>` : ""}<div style="font-size:20px;font-weight:800">Total ${inr(o.total)}</div></div>
      <p class="small mut" style="text-align:center">Thank you for shopping at ${esc(st.storeName)}!</p></div>
      <div class="bar noprint" style="margin:14px 0 0"><button class="btn" id="ip">Print</button><button class="btn ghost" id="ic">Close</button></div>`);
    $("#ip").onclick = () => window.print(); $("#ic").onclick = closeModal;
  }

  // ---------- products ----------
  const pf = { q: "", cat: "", st: "" };
  views.products = v => {
    const low = S.settings.lowStock;
    let list = S.products.filter(p => (!pf.cat || p.category === pf.cat) && (!pf.q || (p.name + " " + p.brand).toLowerCase().includes(pf.q.toLowerCase())));
    if (pf.st === "low") list = list.filter(p => p.stock !== null && p.stock !== undefined && p.stock > 0 && p.stock <= (p.lowStockAt || low));
    if (pf.st === "out") list = list.filter(p => p.stock !== null && p.stock !== undefined && p.stock <= 0);
    if (pf.st === "hidden") list = list.filter(p => p.active === false);
    v.innerHTML = `<h2>Products & Stock</h2><div class="bar"><input id="fq" placeholder="Search…" value="${esc(pf.q)}">
      <select id="fc"><option value="">All categories</option>${S.categories.map(c => `<option ${pf.cat === c ? "selected" : ""}>${c}</option>`).join("")}</select>
      <select id="fs">${[["", "All stock"], ["low", "Low stock"], ["out", "Out of stock"], ["hidden", "Hidden"]].map(([k, l]) => `<option value="${k}" ${pf.st === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      <span class="sp"></span><button class="btn" id="np">＋ Add product</button></div>
      <div class="card tw"><table><tr><th></th><th>Product</th><th>Category</th><th class="r">Price</th><th class="r">Stock</th><th>Status</th><th></th></tr>
      ${list.map(p => { const unl = p.stock === null || p.stock === undefined; return `<tr><td><img class="thumb" src="${esc(p.imageHome)}" alt="" loading="lazy"></td><td><div class="b">${esc(p.name)}</div><div class="small mut">${esc(p.brand)}</div></td><td>${esc(p.category)}</td>
        <td class="r" style="width:110px"><input type="number" min="1" value="${p.price}" data-price="${esc(p.id)}" ${p.storages && p.storages.length > 1 ? "disabled title='Edit variants in the full editor'" : ""}></td>
        <td class="r" style="width:100px"><input type="number" min="0" value="${unl ? "" : p.stock}" placeholder="∞" data-stock="${esc(p.id)}"></td>
        <td>${p.active === false ? pill("Hidden") : unl ? pill("Untracked") : p.stock <= 0 ? pill("Out of stock", "bad") : p.stock <= (p.lowStockAt || low) ? pill("Low", "warn") : pill("In stock", "ok")}</td>
        <td class="r" style="white-space:nowrap"><button class="btn sec sm" data-edit="${esc(p.id)}">Edit</button> <button class="btn bad sm" data-del="${esc(p.id)}">Delete</button></td></tr>`; }).join("") || `<tr><td colspan="7" class="mut">No products match.</td></tr>`}</table></div>
      <p class="small mut">Tip: change price or stock directly in the table — it saves when you leave the box.</p>`;
    $("#fq").oninput = e => { pf.q = e.target.value; const p2 = e.target.selectionStart; views.products(v); const i = $("#fq"); i.focus(); i.setSelectionRange(p2, p2); };
    $("#fc").onchange = e => { pf.cat = e.target.value; views.products(v); };
    $("#fs").onchange = e => { pf.st = e.target.value; views.products(v); };
    $("#np").onclick = () => productForm();
    $$("[data-edit]").forEach(b => b.onclick = () => productForm(S.products.find(p => p.id === b.dataset.edit)));
    $$("[data-del]").forEach(b => b.onclick = guard(async () => { const p = S.products.find(x => x.id === b.dataset.del); if (!confirm(`Delete "${p.name}"? This cannot be undone (past orders keep their record). Tip: use Edit → untick "Show on website" to just hide it.`)) return; await api("/products/" + p.id, "DELETE"); toast("Deleted"); await refresh(); }));
    $$("[data-price]").forEach(i => i.onchange = guard(async () => { await api("/products/" + i.dataset.price, "PUT", { price: i.value }); toast("Price saved"); await loadAll(); }));
    $$("[data-stock]").forEach(i => i.onchange = guard(async () => { await api("/products/" + i.dataset.stock, "PUT", { stock: i.value === "" ? null : i.value }); toast("Stock saved"); await loadAll(); show(); }));
  };
  function productForm(p) {
    const e = p || {}, isNew = !p;
    let imgData = null;
    const fin = (e.finishes || []).map(f => f.label).join(", ");
    const sto = (e.storages || []).filter(s => s.size !== "Standard" || e.storages.length > 1).map(s => `${s.size}=${s.price}`).join(", ");
    modal(`<h3>${isNew ? "Add product" : "Edit product"}</h3>
      <div class="row2"><div><label>Name</label><input id="f_name" value="${esc(e.name)}" maxlength="80"></div><div><label>Brand</label><input id="f_brand" value="${esc(e.brand)}" maxlength="40"></div></div>
      <div class="row3"><div><label>Category</label><select id="f_cat">${S.categories.map(c => `<option ${e.category === c ? "selected" : ""}>${c}</option>`).join("")}</select></div>
        <div><label>Price (₹)</label><input id="f_price" type="number" min="1" value="${e.price || ""}"></div><div><label>Stock (blank = untracked)</label><input id="f_stock" type="number" min="0" value="${e.stock === null || e.stock === undefined ? (isNew ? 10 : "") : e.stock}"></div></div>
      <label>Short description</label><input id="f_sub" value="${esc(e.subtitle)}" maxlength="100">
      <div class="row2"><div><label>Variants (e.g. 128GB=15999, 256GB=17999)</label><input id="f_sto" value="${esc(sto)}"></div><div><label>Colours (comma separated)</label><input id="f_fin" value="${esc(fin)}"></div></div>
      <div class="row3"><div><label>Badge</label><input id="f_badge" value="${esc(e.badge || "New")}" maxlength="24"></div><div><label>Low-stock alert at</label><input id="f_low" type="number" min="0" value="${e.lowStockAt || ""}" placeholder="${S.settings.lowStock}"></div><div><label>Rating text</label><input id="f_rate" value="${esc(e.rating || "New")}" maxlength="20"></div></div>
      <div class="row3"><div><label>Cost price (₹, for profit)</label><input id="f_cost" type="number" min="0" value="${e.cost || ""}" placeholder="auto from purchases"></div><div></div><div></div></div>
      <label>Product image (PNG/JPG/WebP)</label><div style="display:flex;gap:12px;align-items:center"><img id="f_prev" class="thumb" style="width:70px;height:70px" src="${esc(e.imageHome || "")}" ${e.imageHome ? "" : "hidden"} alt=""><input type="file" id="f_img" accept="image/png,image/jpeg,image/webp"></div>
      <div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:12px"><label style="margin:0"><input type="checkbox" id="f_act" style="width:auto" ${e.active !== false ? "checked" : ""}> Show on website</label><label style="margin:0"><input type="checkbox" id="f_5g" style="width:auto" ${e.is5g ? "checked" : ""}> 5G (mobiles)</label><label style="margin:0"><input type="checkbox" id="f_tr" style="width:auto" ${e.trending ? "checked" : ""}> Trending</label></div>
      <div class="bar" style="margin:18px 0 0"><button class="btn" id="f_save">Save</button><button class="btn ghost" id="f_cancel">Cancel</button></div>`);
    $("#f_cancel").onclick = closeModal;
    $("#f_img").onchange = guard(async ev => { const f = ev.target.files[0]; if (!f) return; imgData = await compress(f); $("#f_prev").src = imgData; $("#f_prev").hidden = false; });
    $("#f_save").onclick = guard(async () => {
      const storages = $("#f_sto").value.split(",").map(x => x.trim()).filter(Boolean).map(x => { const [size, pr] = x.split("="); return { size: (size || "").trim(), price: Number(pr) }; });
      if (storages.some(s => !s.size || !(s.price > 0))) throw new Error("Variants must look like 128GB=15999");
      const finishes = $("#f_fin").value.split(",").map(x => x.trim()).filter(Boolean).map((l, i) => ({ label: l, fullName: l, color: ["#1a1b23", "#c9cbd6", "#4f46e5", "#0f9d58", "#e69500", "#d93025"][i % 6] }));
      const body = { name: $("#f_name").value, brand: $("#f_brand").value, category: $("#f_cat").value, price: $("#f_price").value, stock: $("#f_stock").value === "" ? null : $("#f_stock").value,
        subtitle: $("#f_sub").value, badge: $("#f_badge").value, lowStockAt: $("#f_low").value, rating: $("#f_rate").value, active: $("#f_act").checked, is5g: $("#f_5g").checked, trending: $("#f_tr").checked };
      if ($("#f_cost").value !== "") body.cost = $("#f_cost").value;
      if (storages.length) body.storages = storages; else body.storages = [];
      if (finishes.length) body.finishes = finishes; else body.finishes = [];
      if (isNew && !imgData) body.image = "/assets/placeholder.svg";
      let saved;
      if (isNew) saved = (await api("/products", "POST", body)).product; else saved = (await api("/products/" + e.id, "PUT", body)).product;
      if (imgData) await api(`/products/${saved.id}/image`, "POST", { dataUrl: imgData });
      closeModal(); toast("Saved "); await refresh();
    });
  }
  async function compress(file) {
    const url = URL.createObjectURL(file);
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("Could not read that image")); i.src = url; });
    let w = img.width, h = img.height; const max = 700; if (Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
    const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").drawImage(img, 0, 0, w, h); URL.revokeObjectURL(url);
    for (const q of [0.85, 0.7, 0.55, 0.4]) { const d = c.toDataURL("image/webp", q); if (d.length < 600000) return d; }
    throw new Error("Image too large — try a smaller picture");
  }

  // ---------- parties ----------
  views.parties = v => {
    v.innerHTML = `<h2>Parties (Suppliers)</h2><div class="bar"><input id="paq" placeholder="Search…"><span class="sp"></span><button class="btn" id="npa">＋ Add supplier</button></div><div class="card tw" id="pat"></div>`;
    const draw = () => {
      const q = $("#paq").value.toLowerCase();
      const list = S.parties.filter(p => !q || (p.name + p.phone).toLowerCase().includes(q));
      $("#pat").innerHTML = `<table><tr><th>Name</th><th>Phone</th><th>GSTIN</th><th class="r">Bills</th><th class="r">Purchased</th><th class="r">Paid</th><th class="r">Due</th><th></th></tr>${list.map(p => `<tr><td class="b">${esc(p.name)}<div class="small mut">${esc(p.address)}</div></td><td>${esc(p.phone)}</td><td class="small">${esc(p.gstin)}</td><td class="r">${p.bills}</td><td class="r">${inr(p.billed)}</td><td class="r">${inr(p.paid)}</td><td class="r b">${p.due > 0 ? pill(inr(p.due), "warn") : inr(0)}</td><td class="r" style="white-space:nowrap"><button class="btn sec sm" data-pe="${esc(p.id)}">Edit</button> <button class="btn bad sm" data-pd="${esc(p.id)}">Remove</button></td></tr>`).join("") || '<tr><td colspan="8" class="mut">No suppliers yet. Click "Add supplier" to add your first one.</td></tr>'}</table>`;
      $$("[data-pe]").forEach(b => b.onclick = () => partyForm(S.parties.find(x => x.id === b.dataset.pe), () => { draw(); }));
      $$("[data-pd]").forEach(b => b.onclick = guard(async () => { if (!confirm("Remove this party?")) return; await api("/parties/" + b.dataset.pd, "DELETE"); toast("Removed"); await refresh(); }));
    };
    $("#paq").oninput = draw; draw();
    $("#npa").onclick = () => partyForm(null, () => {});
  };
  function partyForm(p, done) {
    const e = p || {};
    modal(`<h3>${p ? "Edit supplier" : "Add supplier"}</h3><label>Name</label><input id="pt_n" value="${esc(e.name)}" maxlength="80"><div class="row2"><div><label>Phone</label><input id="pt_p" value="${esc(e.phone)}" maxlength="10" inputmode="numeric"></div><div><label>GSTIN</label><input id="pt_g" value="${esc(e.gstin)}" maxlength="20"></div></div><label>Address</label><input id="pt_a" value="${esc(e.address)}" maxlength="200">
      <div class="bar" style="margin:16px 0 0"><button class="btn" id="pt_s">Save</button><button class="btn ghost" id="pt_x">Cancel</button></div>`);
    $("#pt_x").onclick = closeModal;
    $("#pt_s").onclick = guard(async () => {
      const b = { name: $("#pt_n").value, phone: $("#pt_p").value, gstin: $("#pt_g").value, address: $("#pt_a").value };
      const r = p ? await api("/parties/" + p.id, "PUT", b) : await api("/parties", "POST", b);
      closeModal(); toast("Saved "); await refresh(); if (done) done(r.party);
    });
  }

  // ---------- purchase ----------
  views.purchase = v => {
    const live = S.purchases.filter(x => !x.cancelled), due = live.reduce((t, x) => t + x.total - x.paid, 0);
    v.innerHTML = `<h2>Purchase</h2><div class="grid g4" style="margin-bottom:16px"><div class="gk gk-green"><div class="l">TOTAL PURCHASED</div><div class="v">${inr(live.reduce((t, x) => t + x.total, 0))}</div><div class="s">${live.length} bills</div></div><div class="gk gk-purple"><div class="l">PAYABLES (DUE)</div><div class="v">${inr(due)}</div><div class="s">to suppliers</div></div></div>
      <div class="bar"><span class="mut">Stock increases automatically when a purchase bill is saved.</span><span class="sp"></span><button class="btn ghost" id="pcsv">Export CSV</button><button class="btn" id="npu">＋ New purchase</button></div>
      <div class="card tw"><table><tr><th>Date</th><th>Supplier</th><th>Invoice</th><th>Items</th><th class="r">Total</th><th class="r">Paid</th><th>Status</th><th></th></tr>${S.purchases.map(b => `<tr><td class="small">${esc(b.date)}</td><td class="b">${esc(b.partyName)}</td><td class="small">${esc(b.invoiceNo)}</td><td class="small">${b.items.map(i => esc(i.name) + " ×" + i.qty).join("<br>")}</td><td class="r b">${inr(b.total)}</td><td class="r">${inr(b.paid)}</td><td>${pill(b.status, b.status === "Paid" ? "ok" : b.status === "Cancelled" ? "bad" : "warn")}</td><td style="white-space:nowrap">${!b.cancelled && b.paid < b.total ? `<button class="btn sm" data-pp="${esc(b.id)}">Pay</button> ` : ""}${!b.cancelled ? `<button class="btn bad sm" data-pc="${esc(b.id)}">Cancel</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="8" class="mut">No purchases yet. Click "New purchase" to record stock you bought.</td></tr>'}</table></div>`;
    $("#npu").onclick = () => purchaseForm();
    $("#pcsv").onclick = () => csv("purchases.csv", [["Date", "Supplier", "Invoice", "Items", "Total", "Paid", "Status"], ...S.purchases.map(b => [b.date, b.partyName, b.invoiceNo, b.items.map(i => i.name + " x" + i.qty + " @" + i.cost).join("; "), b.total, b.paid, b.status])]);
    $$("[data-pp]").forEach(b => b.onclick = () => {
      const x = S.purchases.find(y => y.id === b.dataset.pp);
      modal(`<h3>Pay supplier — ${esc(x.partyName)}</h3><p class="mut">Due: ${inr(x.total - x.paid)}</p><div class="row2"><div><label>Amount</label><input id="pa_a" type="number" min="1" value="${x.total - x.paid}"></div><div><label>Mode</label><select id="pa_m"><option>Cash</option><option>UPI</option><option>Card</option><option>Bank</option></select></div></div><div class="bar" style="margin:16px 0 0"><button class="btn" id="pa_s">Record payment</button><button class="btn ghost" id="pa_x">Cancel</button></div>`);
      $("#pa_x").onclick = closeModal;
      $("#pa_s").onclick = guard(async () => { await api(`/purchases/${x.id}/pay`, "POST", { amount: $("#pa_a").value, payMode: $("#pa_m").value }); closeModal(); toast("Payment recorded "); await refresh(); });
    });
    $$("[data-pc]").forEach(b => b.onclick = guard(async () => { if (!confirm("Cancel this bill? Stock added by it will be removed.")) return; await api("/purchases/" + b.dataset.pc, "DELETE"); toast("Cancelled"); await refresh(); }));
  };
  function purchaseForm() {
    if (!S.parties.length) { toast("Add a supplier in Parties first", true); location.hash = "parties"; return; }
    let rows = [{ productId: S.products[0] && S.products[0].id, qty: 1, cost: "" }];
    const draw = () => {
      const total = rows.reduce((t, r) => t + (Number(r.qty) || 0) * (Number(r.cost) || 0), 0);
      modal(`<h3>New purchase bill</h3><div class="row3"><div><label>Supplier</label><select id="pu_p">${S.parties.map(p => `<option value="${esc(p.id)}" ${pu.partyId === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></div><div><label>Date</label><input type="date" id="pu_d" value="${esc(pu.date)}"></div><div><label>Supplier invoice no.</label><input id="pu_i" value="${esc(pu.invoiceNo)}" maxlength="40"></div></div>
        <label>Items</label>${rows.map((r, i) => `<div class="row3" style="grid-template-columns:2fr 80px 110px 36px;margin-bottom:6px"><select data-rp="${i}">${S.products.map(p => `<option value="${esc(p.id)}" ${r.productId === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select><input type="number" min="1" data-rq="${i}" value="${r.qty}" placeholder="Qty"><input type="number" min="1" data-rc="${i}" value="${r.cost}" placeholder="Cost ₹"><button class="btn bad sm" data-rx="${i}">✕</button></div>`).join("")}
        <button class="btn sec sm" id="pu_add">＋ Add item</button>
        <div class="row3" style="margin-top:12px"><div><label>Paid now (₹)</label><input id="pu_paid" type="number" min="0" value="${esc(pu.paid)}"></div><div><label>Mode</label><select id="pu_m">${["Cash", "UPI", "Card", "Bank"].map(m => `<option ${pu.payMode === m ? "selected" : ""}>${m}</option>`).join("")}</select></div><div><label>Bill total</label><div class="b" style="font-size:22px;padding-top:6px">${inr(total)}</div></div></div>
        <div class="bar" style="margin:16px 0 0"><button class="btn" id="pu_s">Save purchase</button><button class="btn ghost" id="pu_x">Cancel</button></div>`);
      const keep = () => { pu.partyId = $("#pu_p").value; pu.date = $("#pu_d").value; pu.invoiceNo = $("#pu_i").value; pu.paid = $("#pu_paid").value; pu.payMode = $("#pu_m").value; };
      $$("[data-rp]").forEach(e => e.onchange = () => { keep(); rows[+e.dataset.rp].productId = e.value; draw(); });
      $$("[data-rq]").forEach(e => e.onchange = () => { keep(); rows[+e.dataset.rq].qty = e.value; draw(); });
      $$("[data-rc]").forEach(e => e.onchange = () => { keep(); rows[+e.dataset.rc].cost = e.value; draw(); });
      $$("[data-rx]").forEach(e => e.onclick = () => { keep(); if (rows.length > 1) rows.splice(+e.dataset.rx, 1); draw(); });
      $("#pu_add").onclick = () => { keep(); rows.push({ productId: S.products[0].id, qty: 1, cost: "" }); draw(); };
      $("#pu_x").onclick = closeModal;
      $("#pu_s").onclick = guard(async () => { keep(); await api("/purchases", "POST", { partyId: pu.partyId, date: pu.date, invoiceNo: pu.invoiceNo, paid: pu.paid, payMode: pu.payMode, items: rows.map(r => ({ productId: r.productId, qty: r.qty, cost: r.cost })) }); closeModal(); toast("Purchase saved, stock updated "); await refresh(); });
    };
    const pu = { partyId: S.parties[0].id, date: isoDate(new Date()), invoiceNo: "", paid: "", payMode: "Cash" };
    draw();
  }

  // ---------- expenses ----------
  const exSt = x => x.status || "Approved", exPaid = x => x.paid !== false;
  const exf = { f: "all" };
  views.expenses = v => {
    const month = isoDate(new Date()).slice(0, 7), E = S.expenses;
    const ap = E.filter(x => exSt(x) === "Approved"), pe = E.filter(x => exSt(x) === "Pending"), rj = E.filter(x => exSt(x) === "Rejected"), up = ap.filter(x => !exPaid(x));
    const sum = l => l.reduce((t, x) => t + x.amount, 0);
    const monL = ap.filter(x => x.date.slice(0, 7) === month);
    const byCat = {}; monL.forEach(x => { byCat[x.category] = (byCat[x.category] || 0) + x.amount; });
    const tiles = [["all", "Total Expenses", inr(sum(ap)), "approved, all time"], ["month", "Monthly Expenses", inr(sum(monL)), "this month"], ["Pending", "Pending Approval", pe.length, inr(sum(pe))], ["Approved", "Approved Expenses", ap.length, inr(sum(ap))], ["unpaid", "Unpaid Expenses", inr(sum(up)), up.length + " to pay"], ["Rejected", "Rejected Requests", rj.length, inr(sum(rj))]];
    const rows = E.filter(x => exf.f === "all" || (exf.f === "month" ? exSt(x) === "Approved" && x.date.slice(0, 7) === month : exf.f === "unpaid" ? exSt(x) === "Approved" && !exPaid(x) : exSt(x) === exf.f));
    const stPill = x => { const t = exSt(x); return t === "Pending" ? '<span class="pill warn">Pending</span>' : t === "Rejected" ? '<span class="pill bad">Rejected</span>' : (exPaid(x) ? '<span class="pill ok">Paid</span>' : '<span class="pill warn">Unpaid</span>'); };
    const acts = x => { const t = exSt(x); let h = ""; if (t === "Pending") h = `<button class="btn sm" data-exa="${esc(x.id)}">Approve</button> <button class="btn ghost sm" data-exr="${esc(x.id)}">Reject</button> `; else if (t === "Rejected") h = `<button class="btn ghost sm" data-exo="${esc(x.id)}">Reopen</button> `; else if (!exPaid(x)) h = `<button class="btn sm" data-exp="${esc(x.id)}">Mark paid</button> `; return h + `<button class="btn bad sm" data-ex="${esc(x.id)}">Remove</button>`; };
    v.innerHTML = `<h2>Expenses</h2><div class="stats" style="margin-bottom:16px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">${tiles.map((t, i) => `<div class="stat ${["pri", "pri", "warn", "ok", "warn", "bad"][i]}" data-ef="${t[0]}" style="cursor:pointer;${exf.f === t[0] ? "outline:2px solid #16a34a;" : ""}"><div class="n">${t[2]}</div><div class="t">${t[1]}</div><div class="t">${t[3]}</div></div>`).join("")}</div>
      <div class="grid g2"><div class="card"><h3>Add expense</h3><form id="ef"><div class="row2"><div><label>Date</label><input type="date" id="e_d" value="${isoDate(new Date())}"></div><div><label>Amount (₹)</label><input type="number" id="e_a" min="1" required></div></div><div class="row2"><div><label>Category</label><select id="e_c">${S.expCats.map(c => `<option>${esc(c)}</option>`).join("")}</select></div><div><label>Mode</label><select id="e_m"><option>Cash</option><option>UPI</option><option>Card</option><option>Bank</option></select></div></div><div class="row2"><div><label>Type</label><select id="e_s"><option value="Approved">Approved (owner's own expense)</option><option value="Pending">Request for approval</option></select></div><div><label>Payment</label><select id="e_p"><option value="1">Already paid</option><option value="0">Not paid yet</option></select></div></div><label>Note</label><input id="e_n" maxlength="200"><button class="btn" style="margin-top:16px;width:100%">Add expense</button></form></div>
      <div class="card"><h3>This month by category</h3>${Object.keys(byCat).length ? `<table>${Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([k, a]) => `<tr><td>${esc(k)}</td><td class="r b">${inr(a)}</td></tr>`).join("")}</table>` : '<p class="mut">No approved expenses this month.</p>'}</div></div>
      <div class="card tw" style="margin-top:16px"><table><tr><th>Date</th><th>Category</th><th>Note</th><th>Mode</th><th>Status</th><th class="r">Amount</th><th></th></tr>${rows.map(x => `<tr><td class="small">${esc(x.date)}</td><td>${esc(x.category)}</td><td class="small">${esc(x.note)}</td><td class="small">${esc(x.payMode)}</td><td>${stPill(x)}</td><td class="r b">${inr(x.amount)}</td><td class="r">${acts(x)}</td></tr>`).join("") || '<tr><td colspan="7" class="mut">Nothing here. Add an expense using the form above.</td></tr>'}</table></div>`;
    $("#ef").onsubmit = guard(async e => { e.preventDefault(); await api("/expenses", "POST", { date: $("#e_d").value, amount: $("#e_a").value, category: $("#e_c").value, payMode: $("#e_m").value, note: $("#e_n").value, status: $("#e_s").value, paid: $("#e_p").value === "1" }); toast("Expense added "); await refresh(); });
    $$("[data-ef]").forEach(t => t.onclick = () => { exf.f = exf.f === t.dataset.ef ? "all" : t.dataset.ef; views.expenses(v); });
    const setSt = (attr, key, status, msg) => $$("[" + attr + "]").forEach(b => b.onclick = guard(async () => { await api("/expenses/" + b.getAttribute(attr), "PATCH", { status }); toast(msg); await refresh(); }));
    setSt("data-exa", 0, "Approved", "Approved");
    setSt("data-exr", 0, "Rejected", "Rejected");
    setSt("data-exo", 0, "Pending", "Moved back to pending");
    $$("[data-exp]").forEach(b => b.onclick = guard(async () => { const x = S.expenses.find(y => y.id === b.dataset.exp); await api("/expenses/" + x.id, "PATCH", { paid: true, payMode: x.payMode }); toast("Marked as paid"); await refresh(); }));
    $$("[data-ex]").forEach(b => b.onclick = guard(async () => { if (!confirm("Remove this expense?")) return; await api("/expenses/" + b.dataset.ex, "DELETE"); toast("Removed"); await refresh(); }));
  };

  // ---------- ledger (Transaction + Accounting) ----------
  const modeOf = o => o.payMode || (o.paymentMethod === "online" ? "Online" : "Pay at store");
  function ledger() {
    const rows = [];
    S.orders.filter(o => o.status !== "Cancelled" && o.paymentStatus === "paid").forEach(o => rows.push({ at: o.paymentMethod === "store" && o.deliveredAt ? o.deliveredAt : o.createdAt, type: "Sale", ref: "#" + o.id, who: o.customer?.name, mode: modeOf(o), inn: o.total, out: 0 }));
    S.purchases.filter(p => !p.cancelled).forEach(p => (p.payments || []).forEach(x => rows.push({ at: x.at, type: "Purchase payment", ref: p.invoiceNo || "Bill " + p.id.slice(0, 4), who: p.partyName, mode: x.payMode, inn: 0, out: x.amount })));
    S.expenses.filter(e => (e.status || "Approved") === "Approved" && e.paid !== false).forEach(e => rows.push({ at: (e.paidDate || e.date) + "T12:00:00", type: "Expense", ref: e.category, who: e.note || "", mode: e.payMode, inn: 0, out: e.amount }));
    rows.forEach(r => { r.date = dayOf(r.at); });
    return rows.sort((a, b) => (b.at < a.at ? -1 : 1));
  }
  const lg = { from: isoDate(new Date(Date.now() - 29 * 864e5)), to: isoDate(new Date()), type: "", mode: "" };
  views.transaction = v => {
    v.innerHTML = `<h2>Transactions</h2><div class="bar"><label style="margin:0">From</label><input type="date" id="tf" value="${lg.from}"><label style="margin:0">To</label><input type="date" id="tt" value="${lg.to}">
      <select id="ty"><option value="">All types</option>${["Sale", "Purchase payment", "Expense"].map(t => `<option ${lg.type === t ? "selected" : ""}>${t}</option>`).join("")}</select>
      <select id="tm"><option value="">All modes</option>${["Cash", "UPI", "Card", "Bank", "Online", "Pay at store"].map(t => `<option ${lg.mode === t ? "selected" : ""}>${t}</option>`).join("")}</select><span class="sp"></span><button class="btn ghost" id="tc">Export CSV</button></div><div id="tb2"></div>`;
    const draw = () => {
      const list = ledger().filter(r => r.date >= lg.from && r.date <= lg.to && (!lg.type || r.type === lg.type) && (!lg.mode || r.mode === lg.mode));
      const inn = list.reduce((t, r) => t + r.inn, 0), out = list.reduce((t, r) => t + r.out, 0);
      $("#tb2").innerHTML = `<div class="grid g4" style="margin-bottom:16px"><div class="gk gk-green"><div class="l">MONEY IN</div><div class="v">${inr(inn)}</div><div class="s">${list.filter(r => r.inn).length} receipts</div></div><div class="gk gk-red"><div class="l">MONEY OUT</div><div class="v">${inr(out)}</div><div class="s">${list.filter(r => r.out).length} payments</div></div><div class="gk ${inn - out >= 0 ? "gk-purple" : "gk-orange"}"><div class="l">NET</div><div class="v">${inr(inn - out)}</div><div class="s">in − out</div></div></div>
        <div class="card tw"><table><tr><th>Date</th><th>Type</th><th>Reference</th><th>Party / note</th><th>Mode</th><th class="r">In</th><th class="r">Out</th></tr>${list.map(r => `<tr><td class="small">${esc(r.date)}</td><td>${pill(r.type, r.type === "Sale" ? "ok" : r.type === "Expense" ? "bad" : "warn")}</td><td class="b">${esc(r.ref)}</td><td class="small">${esc(r.who)}</td><td class="small">${esc(r.mode)}</td><td class="r" style="color:var(--ok)">${r.inn ? "+" + inr(r.inn) : ""}</td><td class="r" style="color:var(--bad)">${r.out ? "−" + inr(r.out) : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="mut">No transactions in this range.</td></tr>'}</table></div>`;
      $("#tc").onclick = () => csv("transactions.csv", [["Date", "Type", "Reference", "Party/Note", "Mode", "In", "Out"], ...list.map(r => [r.date, r.type, r.ref, r.who, r.mode, r.inn, r.out])]);
    };
    $("#tf").onchange = e => { lg.from = e.target.value; draw(); }; $("#tt").onchange = e => { lg.to = e.target.value; draw(); };
    $("#ty").onchange = e => { lg.type = e.target.value; draw(); }; $("#tm").onchange = e => { lg.mode = e.target.value; draw(); };
    draw();
  };

  views.accounting = v => {
    v.innerHTML = `<h2>Accounting</h2><div class="bar"><label style="margin:0">From</label><input type="date" id="af" value="${lg.from}"><label style="margin:0">To</label><input type="date" id="at" value="${lg.to}"></div><div id="ab"></div>`;
    const draw = () => {
      const rows = ledger().filter(r => r.date >= lg.from && r.date <= lg.to);
      const inn = rows.reduce((t, r) => t + r.inn, 0), out = rows.reduce((t, r) => t + r.out, 0);
      const sales = rows.filter(r => r.type === "Sale").reduce((t, r) => t + r.inn, 0), exp = rows.filter(r => r.type === "Expense").reduce((t, r) => t + r.out, 0);
      const bills = S.purchases.filter(p => !p.cancelled && p.date >= lg.from && p.date <= lg.to).reduce((t, p) => t + p.total, 0);
      const modes = {}; rows.forEach(r => { const m = modes[r.mode] = modes[r.mode] || { i: 0, o: 0 }; m.i += r.inn; m.o += r.out; });
      const recv = S.orders.filter(o => o.status !== "Cancelled" && !["paid", "refunded"].includes(o.paymentStatus));
      const pay = S.purchases.filter(p => !p.cancelled && p.total > p.paid), unpExp = S.expenses.filter(e => (e.status || "Approved") === "Approved" && e.paid === false);
      const cats = {}; S.expenses.filter(e => (e.status || "Approved") === "Approved" && e.date >= lg.from && e.date <= lg.to).forEach(e => { cats[e.category] = (cats[e.category] || 0) + e.amount; });
      const cost = {}; S.products.forEach(p => { cost[p.id] = p.cost || 0; });
      let cogs = 0; S.orders.filter(o => o.status !== "Cancelled" && o.paymentStatus === "paid" && dayOf(o.createdAt) >= lg.from && dayOf(o.createdAt) <= lg.to).forEach(o => (o.items || []).forEach(l => { cogs += (cost[l.productId] || 0) * l.qty; }));
      const gross = sales - cogs, net = gross - exp;
      $("#ab").innerHTML = `<div class="grid g4"><div class="gk gk-green"><div class="l">CASH IN</div><div class="v">${inr(inn)}</div><div class="s">sales received</div></div><div class="gk gk-red"><div class="l">CASH OUT</div><div class="v">${inr(out)}</div><div class="s">suppliers + expenses</div></div>
        <div class="gk gk-orange"><div class="l">RECEIVABLES</div><div class="v">${inr(recv.reduce((t, o) => t + o.total, 0))}</div><div class="s">${recv.length} unpaid orders</div></div><div class="gk gk-purple"><div class="l">PAYABLES</div><div class="v">${inr(pay.reduce((t, p) => t + p.total - p.paid, 0) + unpExp.reduce((t, e) => t + e.amount, 0))}</div><div class="s">${pay.length} unpaid bills${unpExp.length ? " + " + unpExp.length + " unpaid expenses" : ""}</div></div></div>
        <div class="grid g2" style="margin-top:16px">
        <div class="card"><h3>Profit & loss</h3><table><tr><td>Sales</td><td class="r">${inr(sales)}</td></tr><tr><td>Cost of goods sold</td><td class="r">− ${inr(cogs)}</td></tr><tr><td class="b">Gross profit</td><td class="r b">${inr(gross)}</td></tr><tr><td>Expenses</td><td class="r">− ${inr(exp)}</td></tr><tr><td class="b">${net >= 0 ? "Net profit" : "Net loss"}</td><td class="r b" style="color:${net >= 0 ? "var(--ok)" : "var(--bad)"}">${inr(net)}</td></tr><tr><td class="mut small">Stock bought in period (not deducted)</td><td class="r mut small">${inr(bills)}</td></tr></table></div>
        <div class="card"><h3>Money by payment mode</h3><table><tr><th>Mode</th><th class="r">In</th><th class="r">Out</th><th class="r">Net</th></tr>${Object.entries(modes).map(([k, m]) => `<tr><td>${esc(k)}</td><td class="r">${inr(m.i)}</td><td class="r">${inr(m.o)}</td><td class="r b">${inr(m.i - m.o)}</td></tr>`).join("") || '<tr><td colspan="4" class="mut">No transactions.</td></tr>'}</table></div>
        <div class="card"><h3>Receivables — customers who owe</h3>${recv.length ? `<table>${recv.slice(0, 10).map(o => `<tr><td class="b">#${esc(o.id)}</td><td>${esc(o.customer?.name)}<div class="small mut">${esc(o.status)}</div></td><td class="r b">${inr(o.total)}</td></tr>`).join("")}</table>` : '<p class="mut">Nothing pending </p>'}</div>
        <div class="card"><h3>Payables — suppliers you owe</h3>${pay.length ? `<table>${pay.slice(0, 10).map(p => `<tr><td class="b">${esc(p.partyName)}<div class="small mut">${esc(p.invoiceNo || p.date)}</div></td><td class="r b">${inr(p.total - p.paid)}</td></tr>`).join("")}</table>` : '<p class="mut">All suppliers paid </p>'}</div>
        <div class="card"><h3>Expenses by category</h3>${Object.keys(cats).length ? `<table>${Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([k, a]) => `<tr><td>${esc(k)}</td><td class="r b">${inr(a)}</td></tr>`).join("")}</table>` : '<p class="mut">No expenses in this range.</p>'}</div></div>`;
    };
    $("#af").onchange = e => { lg.from = e.target.value; draw(); }; $("#at").onchange = e => { lg.to = e.target.value; draw(); };
    draw();
  };

  // ---------- HR & payroll ----------
  const hrq = month => api("/hr?month=" + month);
  const hs = { date: isoDate(new Date()), month: isoDate(new Date()).slice(0, 7) };
  const monthName = m => { const [y, mo] = m.split("-"); return new Date(+y, +mo - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" }); };
  const num = n => (Math.round(n * 10) / 10).toString();

  views.hr = async v => {
    let d; try { d = await hrq(hs.month); } catch (e) { return toast(e.message, true); }
    const emps = d.employees, active = emps.filter(e => e.active !== false);
    v.innerHTML = `<div class="grid g4" style="margin-bottom:16px"><div class="gk gk-green"><span class="gki">${ICONS.users}</span><div class="l">ACTIVE STAFF</div><div class="v">${active.length}</div><div class="s">${emps.length - active.length} inactive</div></div>
      <div class="gk gk-purple"><span class="gki">${ICONS.wallet}</span><div class="l">MONTHLY SALARY BILL</div><div class="v">${inr(active.reduce((t, e) => t + e.salary, 0))}</div><div class="s">if everyone works full month</div></div></div>
      <div class="bar"><span class="sp"></span><button class="btn" id="ne">+ Add employee</button></div>
      <div class="card tw"><table><tr><th>Name</th><th>Role</th><th>Phone</th><th>Joined</th><th class="r">Monthly salary</th><th>Status</th><th></th></tr>
      ${emps.map(e => `<tr><td class="b">${esc(e.name)}</td><td>${esc(e.role)}</td><td>${esc(e.phone)}</td><td class="small">${esc(e.joinDate)}</td><td class="r b">${inr(e.salary)}</td><td>${e.active === false ? pill("Inactive") : pill("Active", "ok")}</td><td class="r" style="white-space:nowrap"><button class="btn sec sm" data-ee="${esc(e.id)}">Edit</button> <button class="btn bad sm" data-ed="${esc(e.id)}">Remove</button></td></tr>`).join("") || '<tr><td colspan="7" class="mut">No employees yet. Click "Add employee" to add your first staff member.</td></tr>'}</table></div>`;
    const form = e0 => {
      const e = e0 || {};
      modal(`<h3>${e0 ? "Edit employee" : "Add employee"}</h3><div class="row2"><div><label>Name</label><input id="em_n" value="${esc(e.name)}" maxlength="80"></div><div><label>Role</label><input id="em_r" value="${esc(e.role)}" maxlength="40" placeholder="e.g. Sales, Technician"></div></div>
        <div class="row3"><div><label>Monthly salary (₹)</label><input id="em_s" type="number" min="1" value="${e.salary || ""}"></div><div><label>Phone</label><input id="em_p" value="${esc(e.phone)}" maxlength="10" inputmode="numeric"></div><div><label>Joining date</label><input id="em_j" type="date" value="${esc(e.joinDate || isoDate(new Date()))}"></div></div>
        <label style="margin-top:12px"><input type="checkbox" id="em_a" style="width:auto" ${e.active !== false ? "checked" : ""}> Currently working here</label>
        <div class="bar" style="margin:16px 0 0"><button class="btn" id="em_save">Save</button><button class="btn ghost" id="em_x">Cancel</button></div>`);
      $("#em_x").onclick = closeModal;
      $("#em_save").onclick = guard(async () => {
        const b = { name: $("#em_n").value, role: $("#em_r").value, salary: $("#em_s").value, phone: $("#em_p").value, joinDate: $("#em_j").value, active: $("#em_a").checked };
        if (e0) await api("/employees/" + e0.id, "PUT", b); else await api("/employees", "POST", b);
        closeModal(); toast("Saved"); views.hr(v);
      });
    };
    $("#ne").onclick = () => form();
    $$("[data-ee]").forEach(b => b.onclick = () => form(emps.find(x => x.id === b.dataset.ee)));
    $$("[data-ed]").forEach(b => b.onclick = guard(async () => { if (!confirm("Remove this employee?")) return; await api("/employees/" + b.dataset.ed, "DELETE"); toast("Removed"); views.hr(v); }));
  };

  views.attendance = async v => {
    const month = hs.date.slice(0, 7);
    let d; try { d = await hrq(month); } catch (e) { return toast(e.message, true); }
    const act = d.employees.filter(e => e.active !== false);
    const day = d.attendance[hs.date] || {};
    const [y, mo] = month.split("-").map(Number), nd = new Date(y, mo, 0).getDate();
    const L = { Present: "P", Late: "T", Half: "H", Leave: "L", Absent: "A" };
    v.innerHTML = `<div class="bar"><label style="margin:0">Date</label><input type="date" id="ad" value="${esc(hs.date)}" max="${isoDate(new Date())}"><span class="sp"></span><button class="btn sec" id="allp">Mark all present</button></div>
      ${act.length ? `<div class="card"><table><tr><th>Employee</th><th>Attendance for ${esc(hs.date)}</th></tr>${act.map(e => `<tr><td class="b">${esc(e.name)}<div class="small mut">${esc(e.role)}</div></td><td><div class="seg">${["Present", "Late", "Half", "Leave", "Absent"].map(s => `<button class="segb ${day[e.id] === s ? "on " + s : ""}" data-a="${esc(e.id)}" data-s="${s}">${s === "Half" ? "Half day" : s === "Leave" ? "Paid leave" : s === "Late" ? "Came late" : s}</button>`).join("")}</div></td></tr>`).join("")}</table>
      <p class="small mut" style="margin:12px 0 0">Present = full pay, Came late = full pay (shown as late), Half day = half pay, Paid leave = full pay, Absent = no pay. Tap again to clear.</p></div>
      <div class="card" style="margin-top:18px"><h3>${esc(monthName(month))} — attendance sheet</h3><div class="tw"><table class="sheet"><tr><th>Employee</th>${[...Array(nd)].map((_, i) => `<th class="r">${i + 1}</th>`).join("")}</tr>
      ${act.map(e => `<tr><td class="b" style="white-space:nowrap">${esc(e.name)}</td>${[...Array(nd)].map((_, i) => { const k = `${month}-${String(i + 1).padStart(2, "0")}`, s = (d.attendance[k] || {})[e.id]; return `<td class="r"><span class="dayc ${s || ""}">${s ? L[s] : ""}</span></td>`; }).join("")}</tr>`).join("")}</table></div></div>` : '<div class="card"><p class="mut">No active employees. Add staff in the Employees tab first.</p></div>'}`;
    $("#ad").onchange = e => { if (e.target.value) { hs.date = e.target.value; views.attendance(v); } };
    const mark = guard(async marks => { await api("/attendance", "PUT", { date: hs.date, marks }); views.attendance(v); });
    $$("[data-a]").forEach(b => b.onclick = () => mark({ [b.dataset.a]: day[b.dataset.a] === b.dataset.s ? "" : b.dataset.s }));
    const ap = $("#allp"); if (ap) ap.onclick = () => mark(Object.fromEntries(act.filter(e => !day[e.id]).map(e => [e.id, "Present"])));
  };

  views.payroll = async v => {
    let d; try { d = await hrq(hs.month); } catch (e) { return toast(e.message, true); }
    const emp = id => d.employees.find(e => e.id === id) || {};
    const totalNet = d.payroll.reduce((t, r) => t + (r.payment ? r.payment.net : r.net), 0), paid = d.payments.reduce((t, p) => t + p.net, 0);
    v.innerHTML = `<div class="bar"><label style="margin:0">Month</label><input type="month" id="pm" value="${esc(hs.month)}"><span class="sp"></span><button class="btn sec" id="adv">Give advance</button></div>
      <div class="grid g4" style="margin-bottom:16px"><div class="gk gk-purple"><span class="gki">${ICONS.wallet}</span><div class="l">TOTAL PAYROLL</div><div class="v">${inr(totalNet)}</div><div class="s">${esc(monthName(hs.month))}</div></div>
      <div class="gk gk-green"><span class="gki">${ICONS.bill}</span><div class="l">PAID</div><div class="v">${inr(paid)}</div><div class="s">${d.payments.length} salaries</div></div>
      <div class="gk gk-orange"><span class="gki">${ICONS.inbox}</span><div class="l">PENDING</div><div class="v">${inr(totalNet - paid)}</div><div class="s">${d.payroll.filter(r => !r.payment).length} to pay</div></div></div>
      <div class="card tw"><table><tr><th>Employee</th><th class="r">Salary</th><th class="r">Days worked</th><th class="r">Earned</th><th class="r">Advances</th><th class="r">Net pay</th><th>Status</th><th></th></tr>
      ${d.payroll.map(r => { const e = emp(r.empId), p = r.payment; return `<tr><td class="b">${esc(e.name)}<div class="small mut">${esc(e.role)}</div></td><td class="r">${inr(p ? p.salary : e.salary)}</td><td class="r">${num(p ? p.payable : r.payable)} / ${r.days}<div class="small mut">${r.absent} absent</div></td><td class="r">${inr(p ? p.gross : r.gross)}</td><td class="r">${p ? inr(p.advances) : inr(r.advances)}</td><td class="r b">${inr(p ? p.net : r.net)}</td><td>${p ? pill("Paid " + p.payMode, "ok") : pill("Pending", "warn")}</td>
      <td class="r" style="white-space:nowrap">${p ? `<button class="btn sec sm" data-slip="${esc(p.id)}">Payslip</button> <button class="btn bad sm" data-undo="${esc(p.id)}">Undo</button>` : `<button class="btn sm" data-pay="${esc(r.empId)}">Pay salary</button>`}</td></tr>`; }).join("") || '<tr><td colspan="8" class="mut">No employees yet. Add staff in the Employees tab.</td></tr>'}</table></div>
      <div class="card" style="margin-top:18px"><h3>Advances given in ${esc(monthName(hs.month))}</h3>${d.advances.length ? `<table>${d.advances.map(a => `<tr><td class="small">${esc(a.date)}</td><td class="b">${esc(a.empName)}</td><td class="small">${esc(a.note)}</td><td class="r b">${inr(a.amount)}</td><td class="r"><button class="btn bad sm" data-radv="${esc(a.id)}">Remove</button></td></tr>`).join("")}</table>` : '<p class="mut">No advances this month. Advances are deducted from salary automatically.</p>'}</div>`;
    $("#pm").onchange = e => { if (e.target.value) { hs.month = e.target.value; views.payroll(v); } };
    $("#adv").onclick = () => {
      const act = d.employees.filter(e => e.active !== false);
      if (!act.length) return toast("Add an employee first", true);
      modal(`<h3>Give advance</h3><label>Employee</label><select id="av_e">${act.map(e => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join("")}</select><div class="row3"><div><label>Amount (₹)</label><input id="av_a" type="number" min="1"></div><div><label>Date</label><input id="av_d" type="date" value="${isoDate(new Date())}"></div><div><label>Mode</label><select id="av_m"><option>Cash</option><option>UPI</option><option>Card</option><option>Bank</option></select></div></div><label>Note</label><input id="av_n" maxlength="120">
        <p class="small mut">The advance is recorded as a Salary expense and deducted from this month's salary.</p><div class="bar" style="margin:14px 0 0"><button class="btn" id="av_s">Save advance</button><button class="btn ghost" id="av_x">Cancel</button></div>`);
      $("#av_x").onclick = closeModal;
      $("#av_s").onclick = guard(async () => { await api("/advances", "POST", { empId: $("#av_e").value, amount: $("#av_a").value, date: $("#av_d").value, payMode: $("#av_m").value, note: $("#av_n").value }); closeModal(); toast("Advance saved"); hs.month = $("#av_d").value.slice(0, 7) || hs.month; views.payroll(v); });
    };
    $$("[data-radv]").forEach(b => b.onclick = guard(async () => { if (!confirm("Remove this advance?")) return; await api("/advances/" + b.dataset.radv, "DELETE"); toast("Removed"); views.payroll(v); }));
    $$("[data-pay]").forEach(b => b.onclick = () => {
      const r = d.payroll.find(x => x.empId === b.dataset.pay), e = emp(r.empId);
      const unm = r.days - (r.present + r.half + r.leave + r.absent);
      modal(`<h3>Pay salary — ${esc(e.name)}</h3><table><tr><td>Monthly salary</td><td class="r">${inr(e.salary)}</td></tr><tr><td>Days counted</td><td class="r">${num(r.payable)} of ${r.days}</td></tr><tr><td>Earned</td><td class="r">${inr(r.gross)}</td></tr><tr><td>Less advances</td><td class="r">− ${inr(r.advances)}</td></tr><tr><td class="b">Net to pay</td><td class="r b" style="font-size:18px">${inr(r.net)}</td></tr></table>
        ${unm > 0 ? `<p class="hint" style="margin-top:10px">${unm} day(s) have no attendance marked and are not paid. Mark attendance first if needed.</p>` : ""}
        <label>Paid by</label><select id="py_m"><option>Cash</option><option>UPI</option><option>Card</option><option>Bank</option></select>
        <div class="bar" style="margin:16px 0 0"><button class="btn" id="py_s" ${r.net < 1 ? "disabled" : ""}>Confirm payment</button><button class="btn ghost" id="py_x">Cancel</button></div>`);
      $("#py_x").onclick = closeModal;
      $("#py_s").onclick = guard(async () => { await api("/payroll/pay", "POST", { empId: r.empId, month: hs.month, payMode: $("#py_m").value }); closeModal(); toast("Salary paid and recorded in expenses"); views.payroll(v); });
    });
    $$("[data-undo]").forEach(b => b.onclick = guard(async () => { if (!confirm("Undo this salary payment? It will also be removed from Expenses.")) return; await api("/payroll/" + b.dataset.undo, "DELETE"); toast("Payment undone"); views.payroll(v); }));
    $$("[data-slip]").forEach(b => b.onclick = () => {
      const p = d.payments.find(x => x.id === b.dataset.slip), st = S.settings;
      modal(`<div id="inv"><h3 style="margin:0">${esc(st.storeName)}</h3><div class="small mut">${esc(st.address)}</div><hr><div class="b" style="font-size:16px">Payslip — ${esc(monthName(p.month))}</div>
        <div class="small" style="margin:6px 0 10px">Employee: <b>${esc(p.empName)}</b> ${p.role ? "(" + esc(p.role) + ")" : ""}<br>Paid on ${esc(fmtDT(p.paidAt))} by ${esc(p.payMode)}</div>
        <table><tr><td>Monthly salary</td><td class="r">${inr(p.salary)}</td></tr><tr><td>Days: present ${p.present}, half ${p.half}, paid leave ${p.leave}, absent ${p.absent}</td><td class="r">${num(p.payable)} / ${p.days}</td></tr><tr><td>Earned</td><td class="r">${inr(p.gross)}</td></tr><tr><td>Advances deducted</td><td class="r">− ${inr(p.advances)}</td></tr><tr><td class="b">Net paid</td><td class="r b" style="font-size:18px">${inr(p.net)}</td></tr></table></div>
        <div class="bar noprint" style="margin:14px 0 0"><button class="btn" id="sp">Print</button><button class="btn ghost" id="sc">Close</button></div>`);
      $("#sp").onclick = () => window.print(); $("#sc").onclick = closeModal;
    });
  };

  // ---------- attendance & leave management ----------
  const lvq = year => api("/leaves?year=" + year);
  const lstat = s => (s === "Approved" ? "ok" : s === "Rejected" ? "bad" : "warn");
  const lf = { status: "" };

  views.attreport = async v => {
    const today = isoDate(new Date()), month = hs.month || today.slice(0, 7);
    let d, lv, sh;
    try { [d, lv, sh] = await Promise.all([hrq(month), lvq(month.slice(0, 4)), api("/shifts")]); } catch (e) { return toast(e.message, true); }
    const act = d.employees.filter(e => e.active !== false);
    let td = d.attendance[today];
    if (month !== today.slice(0, 7)) { try { td = (await hrq(today.slice(0, 7))).attendance[today]; } catch (_) { } }
    td = td || {};
    const cnt = k => act.filter(e => td[e.id] === k).length, unmarked = act.filter(e => !td[e.id]).length;
    const pending = lv.leaves.filter(l => l.status === "Pending");
    const upcoming = lv.leaves.filter(l => l.status === "Approved" && l.to >= today).sort((a, b) => a.from.localeCompare(b.from)).slice(0, 5);
    const wd = new Date().getDay(), fullDay = (sh.shifts.find(q => q.name === "Full day") || sh.shifts[0]).name;
    const shiftOf = e => { const saved = (sh.roster[e.id] || {})[wd], sn = saved !== undefined ? saved : (wd === 0 ? "" : fullDay); return sh.shifts.find(q => q.name === sn); };
    const [y, mo] = month.split("-").map(Number), nd = new Date(y, mo, 0).getDate();
    const elapsed = month === today.slice(0, 7) ? +today.slice(8) : month < today.slice(0, 7) ? nd : 0;
    const rows = act.map(e => {
      const r = { present: 0, late: 0, half: 0, leave: 0, absent: 0 };
      Object.entries(d.attendance).forEach(([day, marks]) => { if (day > today) return; const m = marks[e.id]; if (m === "Present") r.present++; else if (m === "Late") { r.present++; r.late++; } else if (m === "Half") r.half++; else if (m === "Leave") r.leave++; else if (m === "Absent") r.absent++; });
      const worked = r.present + r.half * 0.5 + r.leave, marked = r.present + r.half + r.leave + r.absent;
      return { name: e.name, role: e.role, present: r.present, late: r.late, half: r.half, leave: r.leave, absent: r.absent, unmarked: Math.max(0, elapsed - marked), pct: elapsed ? Math.min(100, Math.round(worked / elapsed * 100)) : 0 };
    });
    const SL = { Present: ["Present", "ok"], Late: ["Came late", "warn"], Half: ["Half day", "pri"], Leave: ["Paid leave", "pri"], Absent: ["Absent", "bad"] };
    const stat = (n, t, cls, href) => `<${href ? 'a href="' + href + '"' : "div"} class="stat ${cls || ""}"><div class="n">${n}</div><div class="t">${t}</div></${href ? "a" : "div"}>`;
    v.innerHTML = `<div class="stats">${stat(act.length, "Employees", "")}${stat(cnt("Present") + cnt("Late"), "Present today", "ok")}${stat(cnt("Absent"), "Absent", "bad")}${stat(cnt("Late"), "Late", "warn")}${stat(cnt("Leave"), "On leave", "pri")}${stat(cnt("Half"), "Half day", "pri")}${stat(unmarked, "Not marked", unmarked ? "warn" : "", "#attendance")}${stat(pending.length, "Leave requests", pending.length ? "bad" : "", "#leave")}</div>
      <div class="grid g2x" style="margin-top:16px">
        <div class="card"><div class="bar" style="margin-bottom:6px"><h3 style="margin:0">Today &middot; ${esc(new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" }))}</h3><span class="sp"></span><a class="btn sm" href="#attendance">Mark attendance</a></div>
          ${act.length ? `<table><tr><th>Employee</th><th>Shift</th><th>Status</th></tr>${act.map(e => { const x = shiftOf(e), st = td[e.id]; return `<tr><td class="b">${esc(e.name)}</td><td class="small">${x ? esc(x.name) + " <span class='mut'>" + esc(x.start) + "-" + esc(x.end) + "</span>" : '<span class="mut">Off</span>'}</td><td>${st ? pill(SL[st][0], SL[st][1]) : `<button class="btn sec sm" data-q="${esc(e.id)}" data-s="Present">Present</button> <button class="btn sec sm" data-q="${esc(e.id)}" data-s="Absent">Absent</button>`}</td></tr>`; }).join("")}</table>` : '<p class="mut" style="padding:16px 0">No employees yet. Add staff in HR &amp; Payroll.</p>'}</div>
        <div class="card"><h3>Leave</h3>${pending.length ? `<div class="notice">${pending.length} request(s) waiting <a class="btn sm" href="#leave" style="margin-left:8px">Review</a></div>` : ""}
          ${upcoming.length ? upcoming.map(l => `<div class="srow"><div class="grow"><div class="b">${esc(l.empName)}</div><div class="small mut">${esc(l.type)} &middot; ${l.days} day(s)</div></div><div class="r small">${esc(l.from)}${l.to !== l.from ? "<br>to " + esc(l.to) : ""}</div></div>`).join("") : '<p class="mut" style="padding:10px 0">No approved leave coming up.</p>'}
          <a class="more" href="#leave">All leave requests →</a></div></div>
      <div class="card" style="margin-top:16px"><div class="bar" style="margin-bottom:10px"><h3 style="margin:0">Monthly report</h3><span class="sp"></span><input type="month" id="rm" value="${esc(month)}"><button class="btn ghost" id="rc">Export CSV</button></div>
      <div class="tw"><table><tr><th>Employee</th><th class="r">Present</th><th class="r">Late</th><th class="r">Half day</th><th class="r">Paid leave</th><th class="r">Absent</th><th class="r">Not marked</th><th class="r">Attendance</th></tr>
      ${rows.map(r => `<tr><td class="b">${esc(r.name)}</td><td class="r">${r.present}</td><td class="r">${r.late}</td><td class="r">${r.half}</td><td class="r">${r.leave}</td><td class="r">${r.absent}</td><td class="r">${r.unmarked ? pill(String(r.unmarked), "warn") : 0}</td><td class="r b">${r.pct}%</td></tr>`).join("") || '<tr><td colspan="8" class="mut">No active employees yet.</td></tr>'}</table></div>
      <p class="small mut" style="margin:10px 0 0">Attendance % = (present + half days x 0.5 + paid leave) out of days passed this month.</p></div>`;
    $("#rm").onchange = e => { if (e.target.value) { hs.month = e.target.value; views.attreport(v); } };
    $("#rc").onclick = () => csv(`attendance-${month}.csv`, [["Employee", "Role", "Present", "Late", "Half day", "Paid leave", "Absent", "Not marked", "Attendance %"], ...rows.map(r => [r.name, r.role, r.present, r.late, r.half, r.leave, r.absent, r.unmarked, r.pct])]);
    $$("[data-q]").forEach(b => b.onclick = guard(async () => { await api("/attendance", "PUT", { date: today, marks: { [b.dataset.q]: b.dataset.s } }); views.attreport(v); }));
  };

  views.shifts = async v => {
    let d, hd; try { [d, hd] = await Promise.all([api("/shifts"), hrq(isoDate(new Date()).slice(0, 7))]); } catch (e) { return toast(e.message, true); }
    const act = hd.employees.filter(e => e.active !== false);
    const DAYS = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]];
    let shifts = d.shifts.map(x => ({ ...x }));
    const roster = {};
    act.forEach(e => { roster[e.id] = {}; DAYS.forEach(([, k]) => { const saved = (d.roster[e.id] || {})[k]; roster[e.id][k] = saved !== undefined ? saved : (k === 0 ? "" : (shifts.find(s => s.name === "Full day") || shifts[0]).name); }); });
    const draw = () => {
      v.innerHTML = `<div class="grid g2"><div class="card"><h3>Shift timings</h3><table>${shifts.map((s, i) => `<tr><td><input data-sn="${i}" value="${esc(s.name)}" maxlength="30" placeholder="Shift name"></td><td style="width:120px"><input type="time" data-ss="${i}" value="${esc(s.start)}"></td><td style="width:120px"><input type="time" data-se="${i}" value="${esc(s.end)}"></td><td class="r"><button class="btn bad sm" data-sx="${i}">Remove</button></td></tr>`).join("")}</table>
        <button class="btn sec sm" id="sa" style="margin-top:10px">+ Add shift</button><p class="small mut" style="margin:10px 0 0">Example: Morning 09:00 to 17:00. Leave a day as "Off" in the roster for weekly off.</p></div>
        <div class="card"><h3>Today's roster</h3>${(() => { const wd = new Date().getDay(); return act.length ? act.map(e => { const sn = roster[e.id][wd], sh = shifts.find(x => x.name === sn); return `<div class="srow"><div class="grow"><div class="b">${esc(e.name)}</div><div class="small mut">${esc(e.role)}</div></div><div class="r small">${sh ? `<b>${esc(sh.name)}</b><br>${esc(sh.start)} - ${esc(sh.end)}` : pill("Off")}</div></div>`; }).join("") : '<p class="mut">No active employees.</p>'; })()}</div></div>
        <div class="card tw" style="margin-top:18px"><h3>Weekly roster</h3>${act.length ? `<table><tr><th>Employee</th>${DAYS.map(([n]) => `<th>${n}</th>`).join("")}</tr>${act.map(e => `<tr><td class="b" style="white-space:nowrap">${esc(e.name)}</td>${DAYS.map(([, k]) => `<td><select data-r="${esc(e.id)}" data-k="${k}"><option value="">Off</option>${shifts.filter(s => s.name).map(s => `<option ${roster[e.id][k] === s.name ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></td>`).join("")}</tr>`).join("")}</table>` : '<p class="mut">Add employees in HR &amp; Payroll first.</p>'}
        <div class="bar" style="margin:16px 0 0"><button class="btn" id="ssv">Save shifts &amp; roster</button></div></div>`;
      $$("[data-sn]").forEach(i => i.oninput = () => { shifts[+i.dataset.sn].name = i.value; });
      $$("[data-ss]").forEach(i => i.onchange = () => { shifts[+i.dataset.ss].start = i.value; });
      $$("[data-se]").forEach(i => i.onchange = () => { shifts[+i.dataset.se].end = i.value; });
      $$("[data-r]").forEach(s => s.onchange = () => { roster[s.dataset.r][s.dataset.k] = s.value; });
      $$("[data-sx]").forEach(b => b.onclick = () => { if (shifts.length > 1) { shifts.splice(+b.dataset.sx, 1); draw(); } else toast("Keep at least one shift", true); });
      $("#sa").onclick = () => { shifts.push({ name: "", start: "09:00", end: "18:00" }); draw(); };
      $("#ssv").onclick = guard(async () => {
        const names = new Set(shifts.map(s => s.name));
        const clean = {}; act.forEach(e => { clean[e.id] = {}; DAYS.forEach(([, k]) => { clean[e.id][k] = names.has(roster[e.id][k]) ? roster[e.id][k] : ""; }); });
        await api("/shifts", "PUT", { shifts, roster: clean }); toast("Shifts and roster saved"); views.shifts(v);
      });
    };
    draw();
  };

  views.leave = async v => {
    let d; try { d = await lvq(isoDate(new Date()).slice(0, 4)); } catch (e) { return toast(e.message, true); }
    const list = d.leaves.filter(l => !lf.status || l.status === lf.status);
    v.innerHTML = `<div class="bar"><select id="lfs"><option value="">All requests</option>${["Pending", "Approved", "Rejected"].map(s => `<option ${lf.status === s ? "selected" : ""}>${s}</option>`).join("")}</select><span class="sp"></span><button class="btn" id="nl">+ New leave</button></div>
      <div class="card tw"><table><tr><th>Employee</th><th>Type</th><th>Dates</th><th class="r">Days</th><th>Reason</th><th>Status</th><th></th></tr>
      ${list.map(l => `<tr><td class="b">${esc(l.empName)}</td><td>${esc(l.type)}</td><td class="small">${esc(l.from)}${l.to !== l.from ? " → " + esc(l.to) : ""}</td><td class="r">${l.days}</td><td class="small">${esc(l.reason)}</td><td>${pill(l.status, lstat(l.status))}</td>
      <td class="r" style="white-space:nowrap">${l.status === "Pending" ? `<button class="btn sm" data-lv="${esc(l.id)}" data-to="Approved">Approve</button> <button class="btn bad sm" data-lv="${esc(l.id)}" data-to="Rejected">Reject</button>` : `<button class="btn sec sm" data-lv="${esc(l.id)}" data-to="Pending">Undo</button>`} <button class="btn bad sm" data-ld="${esc(l.id)}">Delete</button></td></tr>`).join("") || '<tr><td colspan="7" class="mut">No leave requests. Click "New leave" when a staff member asks for leave.</td></tr>'}</table></div>`;
    $("#lfs").onchange = e => { lf.status = e.target.value; views.leave(v); };
    $$("[data-lv]").forEach(b => b.onclick = guard(async () => { await api("/leaves/" + b.dataset.lv, "PATCH", { status: b.dataset.to }); toast("Updated"); views.leave(v); }));
    $$("[data-ld]").forEach(b => b.onclick = guard(async () => { if (!confirm("Delete this leave? Attendance marks it made will be removed.")) return; await api("/leaves/" + b.dataset.ld, "DELETE"); toast("Deleted"); views.leave(v); }));
    $("#nl").onclick = async () => {
      let hd; try { hd = await hrq(isoDate(new Date()).slice(0, 7)); } catch (e) { return toast(e.message, true); }
      const act = hd.employees.filter(e => e.active !== false);
      if (!act.length) return toast("Add an employee first", true);
      modal(`<h3>New leave</h3><label>Employee</label><select id="lv_e">${act.map(e => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join("")}</select>
        <div class="row3"><div><label>Type</label><select id="lv_t"><option value="Casual">Casual (paid)</option><option value="Sick">Sick (paid)</option><option value="Unpaid">Unpaid</option></select></div><div><label>From</label><input id="lv_f" type="date" value="${isoDate(new Date())}"></div><div><label>To</label><input id="lv_to" type="date" value="${isoDate(new Date())}"></div></div>
        <label>Reason</label><input id="lv_r" maxlength="200" placeholder="Optional">
        <label style="margin-top:12px"><input type="checkbox" id="lv_a" style="width:auto" checked> Approve now (marks attendance automatically)</label>
        <div class="bar" style="margin:16px 0 0"><button class="btn" id="lv_s">Save</button><button class="btn ghost" id="lv_x">Cancel</button></div>`);
      $("#lv_x").onclick = closeModal;
      $("#lv_f").onchange = () => { if ($("#lv_to").value < $("#lv_f").value) $("#lv_to").value = $("#lv_f").value; };
      $("#lv_s").onclick = guard(async () => { await api("/leaves", "POST", { empId: $("#lv_e").value, type: $("#lv_t").value, from: $("#lv_f").value, to: $("#lv_to").value, reason: $("#lv_r").value, approve: $("#lv_a").checked }); closeModal(); toast("Leave saved"); views.leave(v); });
    };
  };

  views.balance = async v => {
    const year = isoDate(new Date()).slice(0, 4);
    let d; try { d = await lvq(year); } catch (e) { return toast(e.message, true); }
    v.innerHTML = `<div class="grid g2"><div class="card"><h3>Yearly leave policy (${esc(year)})</h3><div class="row2"><div><label>Casual leave days / year</label><input id="pc" type="number" min="0" value="${d.policy.Casual}"></div><div><label>Sick leave days / year</label><input id="ps" type="number" min="0" value="${d.policy.Sick}"></div></div>
      <button class="btn" id="pp" style="margin-top:16px">Save policy</button><p class="small mut" style="margin-top:10px">Casual and Sick leave are paid. Unpaid leave has no limit and is not paid. Leave cannot be approved beyond the balance.</p></div></div>
      <div class="card tw" style="margin-top:18px"><h3>Leave balance — ${esc(year)}</h3><table><tr><th>Employee</th><th class="r">Casual (used / total)</th><th class="r">Casual left</th><th class="r">Sick (used / total)</th><th class="r">Sick left</th><th class="r">Unpaid taken</th></tr>
      ${d.balances.map(b => `<tr><td class="b">${esc(b.name)}<div class="small mut">${esc(b.role)}</div></td><td class="r">${b.Casual.used} / ${b.Casual.quota}</td><td class="r b">${b.Casual.left}</td><td class="r">${b.Sick.used} / ${b.Sick.quota}</td><td class="r b">${b.Sick.left}</td><td class="r">${b.unpaid}</td></tr>`).join("") || '<tr><td colspan="6" class="mut">No active employees yet.</td></tr>'}</table></div>`;
    $("#pp").onclick = guard(async () => { await api("/leave-policy", "PUT", { Casual: $("#pc").value, Sick: $("#ps").value }); toast("Policy saved"); views.balance(v); });
  };

  // ---------- deals ----------
  // ---------- repair services: services, options with prices, brands & models ----------
  const rc = { data: null, brand: "" };
  views.serviceprices = async v => {
    if (!rc.data) { const d = await api("/repair-config"); rc.data = JSON.parse(JSON.stringify(d.repair)); rc.defaults = d.defaults; }
    const D = rc.data, brandNames = Object.keys(D.brands);
    if (!rc.brand || !D.brands[rc.brand]) rc.brand = brandNames[0] || "";
    const draw = () => {
      v.innerHTML = `<p class="help" style="margin-top:-8px">Each service can have several types with their own price, for example Display: LED / LCD, AMOLED, OLED. The customer picks the type and sees that price. One price for all brands.</p>
        ${D.services.map((sv, i) => `<div class="card" style="margin-bottom:16px" data-svc="${i}">
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
            <div style="flex:2;min-width:180px"><label>Service name</label><input data-f="name" value="${esc(sv.name)}" maxlength="60"></div>
            <div style="flex:1;min-width:120px"><label>Time needed</label><input data-f="time" value="${esc(sv.time)}" maxlength="30"></div>
            <label style="display:flex;gap:6px;align-items:center;margin:0 6px 10px"><input type="checkbox" data-f="active" ${sv.active !== false ? "checked" : ""} style="width:auto"> Show on website</label>
            <button class="btn bad sm" data-delsvc="${i}" style="margin-bottom:8px">Delete service</button></div>
          <table style="margin-top:10px"><tr><th>Type / option (customer sees this)</th><th class="r" style="width:150px">Price (₹)</th><th style="width:80px"></th></tr>
            ${sv.variants.map((vr, j) => `<tr data-var="${j}"><td><input data-vf="name" value="${esc(vr.name)}" maxlength="60"></td><td class="r"><input type="number" min="0" data-vf="price" value="${vr.price}" style="text-align:right"></td><td class="r"><button class="btn bad sm" data-delvar="${i}:${j}" ${sv.variants.length < 2 ? "disabled" : ""}>Remove</button></td></tr>`).join("")}</table>
          <button class="btn sec sm" data-addvar="${i}" style="margin-top:10px">+ Add type / option</button></div>`).join("")}
        <button class="btn sec" id="addsvc">+ Add new service</button>
        <div class="card" style="margin-top:20px"><h3>Phone brands & models</h3>
          <p class="small mut">Customers pick their brand and model from these lists, or type their own if it is not listed. One model per line.</p>
          <div class="row2"><div><label>Brand</label><select id="bsel">${Object.keys(D.brands).map(b2 => `<option ${b2 === rc.brand ? "selected" : ""}>${esc(b2)}</option>`).join("")}</select></div>
            <div style="display:flex;gap:8px;align-items:flex-end"><input id="newbrand" placeholder="New brand name" maxlength="30"><button class="btn sec sm" id="addbrand" style="margin-bottom:10px">Add brand</button><button class="btn bad sm" id="delbrand" style="margin-bottom:10px">Delete brand</button></div></div>
          <label>${esc(rc.brand)} models (${(D.brands[rc.brand] || []).length})</label>
          <textarea id="models" rows="10" style="width:100%">${esc((D.brands[rc.brand] || []).join("\n"))}</textarea></div>
        <div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap"><button class="btn" id="spsave">Save everything</button><button class="btn sec" id="spreset">Reset to original list</button></div>`;
      bind();
    };
    const sync = () => { // copy what is typed in the page back into the data
      $$("[data-svc]").forEach(card => {
        const sv = D.services[+card.dataset.svc]; if (!sv) return;
        sv.name = card.querySelector("[data-f=name]").value; sv.time = card.querySelector("[data-f=time]").value; sv.active = card.querySelector("[data-f=active]").checked;
        card.querySelectorAll("[data-var]").forEach(tr => { const vr = sv.variants[+tr.dataset.var]; if (vr) { vr.name = tr.querySelector("[data-vf=name]").value; vr.price = Number(tr.querySelector("[data-vf=price]").value) || 0; } });
      });
      const ta = $("#models"); if (ta && rc.brand && D.brands[rc.brand]) D.brands[rc.brand] = ta.value.split("\n").map(x => x.trim()).filter(Boolean);
    };
    const bind = () => {
      $$("[data-delsvc]").forEach(b2 => b2.onclick = () => { sync(); if (!confirm("Delete this service?")) return; D.services.splice(+b2.dataset.delsvc, 1); draw(); });
      $$("[data-addvar]").forEach(b2 => b2.onclick = () => { sync(); D.services[+b2.dataset.addvar].variants.push({ id: "", name: "", price: 0 }); draw(); });
      $$("[data-delvar]").forEach(b2 => b2.onclick = () => { sync(); const [i, j] = b2.dataset.delvar.split(":").map(Number); D.services[i].variants.splice(j, 1); draw(); });
      $("#addsvc").onclick = () => { sync(); D.services.push({ id: "", name: "New service", time: "Same day", active: true, variants: [{ id: "", name: "Standard", price: 0 }] }); draw(); };
      $("#bsel").onchange = e => { sync(); rc.brand = e.target.value; draw(); };
      $("#addbrand").onclick = () => { sync(); const n = $("#newbrand").value.trim(); if (!n) return toast("Type the brand name first", true); if (!D.brands[n]) D.brands[n] = []; rc.brand = n; draw(); };
      $("#delbrand").onclick = () => { if (Object.keys(D.brands).length < 2) return toast("Keep at least one brand", true); if (!confirm("Delete brand " + rc.brand + " and its models?")) return; delete D.brands[rc.brand]; rc.brand = ""; draw(); };
      $("#spsave").onclick = guard(async () => { sync(); const res = await api("/repair-config", "PUT", D); rc.data = JSON.parse(JSON.stringify(res.repair)); toast("Saved. The website now shows these services and prices."); await loadAll(); draw(); });
      $("#spreset").onclick = guard(async () => { if (!confirm("Go back to the original services, types, prices and models? Your changes will be lost.")) return; const res = await api("/repair-config", "PUT", { reset: true }); rc.data = JSON.parse(JSON.stringify(res.repair)); rc.brand = ""; toast("Reset to the original list"); await loadAll(); draw(); });
    };
    draw();
  };

  views.deals = async v => {
    let d; try { d = await api("/deals"); } catch (e) { return toast(e.message, true); }
    d.deals.forEach(x => { x.image = abs(x.image); });
    v.innerHTML = `<h2>Deals & Offers</h2><div class="bar"><span class="mut">These appear on the website's Deals page.</span><span class="sp"></span><button class="btn" id="nd">＋ Add deal</button></div>
      <div class="card tw"><table><tr><th></th><th>Deal</th><th>Type</th><th class="r">Deal price</th><th class="r">Old price</th><th>Status</th><th></th></tr>
      ${d.deals.map(x => `<tr><td><img class="thumb" src="${esc(x.image)}" alt="" loading="lazy"></td><td><div class="b">${esc(x.title)}</div><div class="small mut">${esc(x.badge)}</div></td><td>${esc(x.type)}</td><td class="r b">${inr(x.dealPrice)}</td><td class="r mut">${inr(x.oldPrice)}</td><td>${x.active === false ? pill("Hidden") : pill("Live", "ok")}</td>
      <td class="r" style="white-space:nowrap"><button class="btn sec sm" data-de="${esc(x.id)}">Edit</button> <button class="btn bad sm" data-dd="${esc(x.id)}">Remove</button></td></tr>`).join("") || '<tr><td colspan="7" class="mut">No deals yet.</td></tr>'}</table></div>`;
    const form = x => {
      const e = x || {};
      modal(`<h3>${x ? "Edit deal" : "Add deal"}</h3><label>Product</label><select id="d_p">${S.products.map(p => `<option value="${esc(p.id)}" data-price="${p.price}" data-name="${esc(p.name)}" ${e.productId === p.id ? "selected" : ""}>${esc(p.name)} (${inr(p.price)})</option>`).join("")}</select>
        <label>Title</label><input id="d_t" value="${esc(e.title)}" maxlength="80">
        <div class="row3"><div><label>Deal price (₹)</label><input id="d_dp" type="number" min="1" value="${e.dealPrice || ""}"></div><div><label>Old price (₹)</label><input id="d_op" type="number" min="1" value="${e.oldPrice || ""}"></div><div><label>Type</label><select id="d_ty">${d.types.map(t => `<option ${e.type === t ? "selected" : ""}>${t}</option>`).join("")}</select></div></div>
        <div class="row2"><div><label>Badge text (blank = auto)</label><input id="d_b" value="${esc(e.badge)}" maxlength="30" placeholder="Save ₹5,000"></div><div><label>Badge colour</label><select id="d_c"><option value="green" ${e.badgeTone !== "red" ? "selected" : ""}>Green</option><option value="red" ${e.badgeTone === "red" ? "selected" : ""}>Red</option></select></div></div>
        <label style="margin-top:12px"><input type="checkbox" id="d_a" style="width:auto" ${e.active !== false ? "checked" : ""}> Show on website</label>
        <div class="bar" style="margin:16px 0 0"><button class="btn" id="d_s">Save</button><button class="btn ghost" id="d_x">Cancel</button></div>`);
      $("#d_x").onclick = closeModal;
      $("#d_p").onchange = () => { const o = $("#d_p").selectedOptions[0]; if (!$("#d_t").value) $("#d_t").value = o.dataset.name; if (!$("#d_op").value) $("#d_op").value = o.dataset.price; };
      if (!x) $("#d_p").onchange();
      $("#d_s").onclick = guard(async () => {
        const body = { productId: $("#d_p").value, title: $("#d_t").value, dealPrice: $("#d_dp").value, oldPrice: $("#d_op").value, type: $("#d_ty").value, badge: $("#d_b").value || undefined, badgeTone: $("#d_c").value, active: $("#d_a").checked };
        if (x) await api("/deals/" + x.id, "PUT", body); else await api("/deals", "POST", body);
        closeModal(); toast("Deal saved "); views.deals(v);
      });
    };
    $("#nd").onclick = () => form();
    $$("[data-de]").forEach(b => b.onclick = () => form(d.deals.find(x => x.id === b.dataset.de)));
    $$("[data-dd]").forEach(b => b.onclick = guard(async () => { if (!confirm("Remove this deal?")) return; await api("/deals/" + b.dataset.dd, "DELETE"); toast("Removed"); views.deals(v); }));
  };

  // ---------- orders ----------
  const of = { q: "", st: "", src: "" };
  views.orders = v => {
    const q = of.q.toLowerCase();
    const list = S.orders.filter(o => (!of.st || o.status === of.st) && (!of.src || (o.source || "online") === of.src) && (!q || (o.id + o.customer?.name + (o.customer?.phone || "")).toLowerCase().includes(q)));
    v.innerHTML = `<h2>Orders & Sales</h2><div class="bar"><input id="oq" placeholder="Search id / name / phone" value="${esc(of.q)}">
      <select id="os"><option value="">All statuses</option>${S.orderStatuses.map(s => `<option ${of.st === s ? "selected" : ""}>${s}</option>`).join("")}</select>
      <select id="osr">${[["", "All sources"], ["online", "Website"], ["pos", "Counter (POS)"]].map(([k, l]) => `<option value="${k}" ${of.src === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      <span class="sp"></span><button class="btn ghost" id="oc">Export CSV</button></div>
      <div class="card tw"><table><tr><th>Order</th><th>Date</th><th>Customer</th><th>Items</th><th class="r">Total</th><th>Payment</th><th>Status</th><th></th></tr>
      ${list.map(o => `<tr><td class="b">#${esc(o.id)}<div class="small mut">${o.source === "pos" ? "Counter" : "Website"}</div></td><td class="small">${esc(fmtDT(o.createdAt))}</td><td>${esc(o.customer?.name)}<div class="small mut">${esc(o.customer?.phone || "")}</div></td>
        <td class="small">${(o.items || []).map(l => esc(l.name) + " ×" + l.qty).join("<br>")}</td><td class="r b">${inr(o.total)}</td>
        <td>${pill(o.paymentStatus, o.paymentStatus === "paid" ? "ok" : "warn")}</td>
        <td><select data-os="${esc(o.id)}">${S.orderStatuses.map(s => `<option ${o.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></td>
        <td style="white-space:nowrap"><button class="btn sec sm" data-inv="${esc(o.id)}">Invoice</button>${o.paymentStatus !== "paid" && o.status !== "Cancelled" ? ` <button class="btn sm" data-paid="${esc(o.id)}">Mark paid</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="8" class="mut">No orders yet. Orders from your website and counter sales will appear here.</td></tr>`}</table></div>`;
    $("#oq").oninput = e => { of.q = e.target.value; const p2 = e.target.selectionStart; views.orders(v); const i = $("#oq"); i.focus(); i.setSelectionRange(p2, p2); };
    $("#os").onchange = e => { of.st = e.target.value; views.orders(v); };
    $("#osr").onchange = e => { of.src = e.target.value; views.orders(v); };
    $("#oc").onclick = () => csv("orders.csv", [["Order", "Date", "Source", "Customer", "Phone", "Items", "Total", "Payment", "Status"], ...list.map(o => [o.id, dayOf(o.createdAt), o.source || "online", o.customer?.name, o.customer?.phone, (o.items || []).map(l => l.name + " x" + l.qty).join("; "), o.total, o.paymentStatus, o.status])]);
    $$("[data-os]").forEach(s => s.onchange = guard(async () => { await api("/orders/" + s.dataset.os, "PATCH", { status: s.value }); toast("Status updated"); await refresh(); }));
    $$("[data-paid]").forEach(b => b.onclick = guard(async () => { await api("/orders/" + b.dataset.paid, "PATCH", { paymentStatus: "paid" }); toast("Marked paid"); await refresh(); }));
    $$("[data-inv]").forEach(b => b.onclick = () => invoice(S.orders.find(o => o.id === b.dataset.inv)));
  };
  function csv(name, rows) {
    const t = rows.map(r => r.map(c => { let s = String(c ?? ""); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }).join(",")).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + t], { type: "text/csv" })); a.download = name; a.click();
  }

  // ---------- service desk ----------
  const sd = { date: isoDate(new Date()), slot: "", board: null };
  views.service = async v => {
    try { sd.board = await api("/slots?date=" + sd.date); } catch (e) { return toast(e.message, true); }
    const b = sd.board, day = S.tickets.filter(t => t.date === sd.date && t.status !== "Cancelled");
    const open = S.tickets.filter(t => !["Completed", "Cancelled", "Rejected"].includes(t.status));
    const cnt = st => S.tickets.filter(t => st.includes(t.status)).length, waiting = S.tickets.filter(t => t.status === "Waiting");
    v.innerHTML = `<div class="stats">
        <div class="stat warn" data-jump="wait"><div class="n">${cnt(["Waiting"])}</div><div class="t">Waiting for you</div></div>
        <div class="stat ok"><div class="n">${cnt(["Accepted", "Checked In"])}</div><div class="t">Accepted</div></div>
        <div class="stat pri"><div class="n">${cnt(["In Progress"])}</div><div class="t">In service</div></div>
        <div class="stat"><div class="n">${cnt(["Ready"])}</div><div class="t">Ready</div></div>
        <div class="stat"><div class="n">${cnt(["Completed"])}</div><div class="t">Completed</div></div>
        <div class="stat bad"><div class="n">${cnt(["Rejected", "Cancelled"])}</div><div class="t">Rejected</div></div></div>
      ${waiting.length ? `<div class="card" id="waitbox" style="border-left:4px solid #d97706"><h3>New bookings waiting for your answer (${waiting.length})</h3>${tickTable(waiting)}</div>` : ""}
      <h2>Service Desk — book a service slot</h2>
      <div class="grid g2"><div class="card"><h3>1. Pick date & time</h3><label>Date</label><input type="date" id="sdd" value="${esc(sd.date)}" min="${isoDate(new Date())}">
        <label>Time slot</label><div class="slots">${b.slots.map(s => { const full = s.booked >= b.capacity; return `<button type="button" class="slot ${full ? "full" : ""} ${sd.slot === s.slot ? "on" : ""}" data-slot="${esc(s.slot)}" ${full ? "disabled" : ""}><div class="t">${esc(s.slot)}</div><div class="small mut">${s.booked}/${b.capacity} booked ${full ? "• FULL" : ""}</div><div class="meter"><i style="width:${Math.min(100, s.booked / b.capacity * 100)}%;${full ? "background:var(--bad)" : ""}"></i></div></button>`; }).join("")}</div></div>
        <div class="card"><h3>2. Customer & device</h3><form id="sdf">
          <div class="row2"><div><label>Customer name</label><input id="s_n" required maxlength="80"></div><div><label>Phone</label><input id="s_p" required inputmode="numeric" maxlength="10" placeholder="10 digits"></div></div>
          <div class="row2"><div><label>Brand</label><select id="s_b">${S.brands.map(x => `<option>${esc(x)}</option>`).join("")}</select></div><div><label>Model</label><input id="s_m" maxlength="60" placeholder="e.g. Galaxy A34"></div></div>
          <div class="row2"><div><label>Service</label><select id="s_s">${S.services.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join("")}</select></div><div><label>Type / option</label><select id="s_v"></select></div><div><label>Price (₹, leave empty = automatic)</label><input id="s_pr" type="number" min="0" placeholder="auto"></div></div>
          <label>Notes</label><input id="s_no" maxlength="300" placeholder="Problem details, accessories left…">
          <button class="btn" style="margin-top:16px;width:100%">Book slot</button></form></div></div>
      <div class="card" style="margin-top:16px"><h3>Bookings on ${esc(sd.date)} (${day.length})</h3>${tickTable(day)}</div>
      <div class="card" style="margin-top:16px"><h3>All open service jobs (${open.length})</h3>${tickTable(open)}</div>
      <div class="card" style="margin-top:16px"><h3>Finished & rejected</h3>${tickTable(S.tickets.filter(t => ["Completed", "Cancelled", "Rejected"].includes(t.status)).slice(0, 30))}</div>`;
    const fillVar = () => { const sv = S.services.find(x => x.id === $("#s_s").value); $("#s_v").innerHTML = ((sv && sv.variants) || []).map(x => `<option value="${esc(x.id)}">${esc(x.name)} — ${inr(x.price)}</option>`).join(""); };
    $("#s_s").onchange = fillVar; fillVar();
    $("#sdd").onchange = e => { sd.date = e.target.value || sd.date; sd.slot = ""; views.service(v); };
    $$("[data-slot]").forEach(b2 => b2.onclick = () => { sd.slot = b2.dataset.slot; $$("[data-slot]").forEach(x => x.classList.toggle("on", x === b2)); });
    $("#sdf").onsubmit = guard(async e => {
      e.preventDefault(); if (!sd.slot) throw new Error("Pick a time slot first");
      await api("/tickets", "POST", { date: sd.date, slot: sd.slot, customerName: $("#s_n").value, phone: $("#s_p").value, brand: $("#s_b").value, model: $("#s_m").value, serviceId: $("#s_s").value, variantId: $("#s_v").value, price: $("#s_pr").value, notes: $("#s_no").value });
      sd.slot = ""; toast("Slot booked "); await loadAll(); views.service(v);
    });
    $$("[data-ts]").forEach(s => s.onchange = guard(async () => { await api("/tickets/" + s.dataset.ts, "PATCH", { status: s.value }); toast("Status updated"); await loadAll(); views.service(v); }));
    $$("[data-tn]").forEach(b3 => b3.onclick = guard(async () => { await api("/tickets/" + b3.dataset.tn, "PATCH", { status: b3.dataset.to }); toast(b3.dataset.to === "Rejected" ? "Booking rejected" : "Updated to " + b3.dataset.to); await loadAll(); views.service(v); }));
    $$("[data-te]").forEach(b4 => b4.onclick = () => {
      const t = S.tickets.find(x => x.id === b4.dataset.te); if (!t) return;
      const slots = S.settings.slots.slice(); if (t.slot && !slots.includes(t.slot)) slots.unshift(t.slot);
      const ph = String((t.customer && t.customer.phone) || "").replace(/\D/g, "").slice(-10);
      modal(`<h3>Edit booking #${esc(t.id)}</h3><form id="tef">
        <div class="row2"><div><label>Date</label><input type="date" id="te_d" value="${esc(t.date || "")}"></div>
        <div><label>Time slot</label><select id="te_s"><option value="">— none —</option>${slots.map(x => `<option ${t.slot === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></div></div>
        <div class="row2"><div><label>Price (₹)</label><input type="number" id="te_p" min="0" value="${t.price}"></div>
        <div><label>Phone (10 digits)</label><input id="te_ph" inputmode="numeric" maxlength="10" value="${esc(ph)}"></div></div>
        <label>Customer name</label><input id="te_n" maxlength="80" value="${esc((t.customer && t.customer.name) || "")}">
        <label>Job (phone model & service)</label><input id="te_t" maxlength="120" value="${esc(t.title)}">
        <label>Notes</label><input id="te_no" maxlength="300" value="${esc(t.notes || "")}">
        <p class="small mut">If you change the date or time, the customer gets an SMS (when SMS is on).</p>
        <div style="display:flex;gap:10px;margin-top:14px"><button class="btn">Save changes</button><button type="button" class="btn sec" id="te_x">Cancel</button></div></form>`);
      $("#te_x").onclick = closeModal;
      $("#tef").onsubmit = guard(async e => {
        e.preventDefault();
        await api("/tickets/" + t.id, "PATCH", { date: $("#te_d").value, slot: $("#te_s").value, price: $("#te_p").value, phone: $("#te_ph").value, customerName: $("#te_n").value, title: $("#te_t").value, notes: $("#te_no").value });
        closeModal(); toast("Booking updated"); await loadAll(); views.service(v);
      });
    });
    const jw = document.querySelector("[data-jump=wait]"); if (jw) jw.style.cursor = "pointer", jw.onclick = () => { const w = $("#waitbox"); if (w) w.scrollIntoView({ behavior: "smooth" }); };
  };
  const TSTAT = { "Waiting": ["warn", "Waiting"], "Accepted": ["ok", "Accepted"], "Checked In": ["ok", "Accepted"], "In Progress": ["pri", "In service"], "Ready": ["ok", "Ready"], "Completed": ["", "Completed"], "Rejected": ["bad", "Rejected"], "Cancelled": ["bad", "Cancelled"] };
  const TNEXT = { "Waiting": [["Accepted", "Accept", ""], ["Rejected", "Reject", "bad"]], "Accepted": [["In Progress", "Start service", ""]], "Checked In": [["In Progress", "Start service", ""]], "In Progress": [["Ready", "Mark ready", ""]], "Ready": [["Completed", "Complete", ""]] };
  function tickTable(list) {
    if (!list.length) return `<p class="mut">Nothing here.</p>`;
    return `<div class="tw"><table><tr><th>Job</th><th>Customer</th><th>Slot</th><th class="r">Price</th><th>Status</th><th>Action</th></tr>${list.map(t => `<tr><td class="b">${esc(t.title)}<div class="small mut">#${esc(t.id)} • ${t.source === "walkin" ? "Service desk" : "Website"}</div></td><td>${esc(t.customer?.name)}<div class="small mut">${esc(t.customer?.phone)}</div></td><td class="small">${esc(t.date || "—")}<br>${esc(t.slot || "")}</td><td class="r">${inr(t.price)}</td>
      <td><span class="pill ${(TSTAT[t.status] || [""])[0]}">${esc((TSTAT[t.status] || [0, t.status])[1])}</span></td>
      <td><button class="btn sec sm" data-te="${esc(t.id)}">Edit</button> ${(TNEXT[t.status] || []).map(([to, lb, cl]) => `<button class="btn ${cl === "bad" ? "bad" : ""} sm" data-tn="${esc(t.id)}" data-to="${to}">${lb}</button>`).join(" ")}
        <select data-ts="${esc(t.id)}" title="Change status" style="width:auto;margin-left:4px">${S.ticketStatuses.filter(s => s !== "Checked In").map(s => `<option ${(t.status === s || (t.status === "Checked In" && s === "Accepted")) ? "selected" : ""} value="${s}">${(TSTAT[s] || [0, s])[1]}</option>`).join("")}</select></td></tr>`).join("")}</table></div>`;
  }

  // ---------- customers ----------
  views.customers = v => {
    v.innerHTML = `<h2>Customers</h2><div class="bar"><input id="cq" placeholder="Search name / phone"><span class="sp"></span><button class="btn ghost" id="cc">Export CSV</button></div><div class="card tw" id="ct"></div>`;
    const draw = () => {
      const q = $("#cq").value.toLowerCase();
      const list = S.customers.filter(c => !q || (c.name + c.phone + (c.email || "")).toLowerCase().includes(q));
      $("#ct").innerHTML = `<table><tr><th>Name</th><th>Phone</th><th>Joined</th><th class="r">Orders</th><th class="r">Spent</th><th></th></tr>${list.map(c => `<tr><td class="b">${esc(c.name)}<div class="small mut">${esc(c.email || "")}</div></td><td>${esc(c.phone)}</td><td class="small">${esc(dayOf(c.createdAt))}</td><td class="r">${c.orders}</td><td class="r b">${inr(c.spent)}</td><td class="r"><button class="btn sec sm" data-rs="${esc(c.id)}">Reset password</button></td></tr>`).join("") || `<tr><td colspan="6" class="mut">No customers yet. They appear here when someone signs up on your website.</td></tr>`}</table>`;
      $$("[data-rs]").forEach(b => b.onclick = guard(async () => {
        const c = S.customers.find(x => x.id === b.dataset.rs);
        if (!confirm(`Reset password for ${c.name}? They will be signed out and must set a new password.`)) return;
        const d = await api(`/customers/${c.id}/reset-password`, "POST");
        modal(`<h3>Temporary password</h3><p>Tell <b>${esc(c.name)}</b> (${esc(c.phone)}) this temporary password. They must change it at next login.</p><p><span class="code">${esc(d.tempPassword)}</span></p><button class="btn" id="rc">Done</button>`);
        $("#rc").onclick = closeModal;
      }));
    };
    $("#cq").oninput = draw; draw();
    $("#cc").onclick = () => csv("customers.csv", [["Name", "Phone", "Email", "Joined", "Orders", "Spent"], ...S.customers.map(c => [c.name, c.phone, c.email, dayOf(c.createdAt), c.orders, c.spent])]);
  };

  // ---------- reports ----------
  const rp = { from: isoDate(new Date(Date.now() - 29 * 864e5)), to: isoDate(new Date()) };
  views.reports = v => {
    v.innerHTML = `<h2>Reports</h2><div class="bar"><label style="margin:0">From</label><input type="date" id="rf" value="${rp.from}"><label style="margin:0">To</label><input type="date" id="rt" value="${rp.to}"></div><div id="rb"></div>`;
    const draw = () => {
      const list = S.orders.filter(o => o.status !== "Cancelled" && o.paymentStatus === "paid" && dayOf(o.createdAt) >= rp.from && dayOf(o.createdAt) <= rp.to);
      const total = list.reduce((s, o) => s + o.total, 0), disc = list.reduce((s, o) => s + (o.discount || 0), 0);
      const grp = (keyFn, valFn) => { const m = {}; list.forEach(o => (o.items || []).forEach(l => { const k = keyFn(o, l); const t = m[k] = m[k] || { q: 0, a: 0 }; t.q += l.qty; t.a += valFn(l); })); return Object.entries(m).sort((a, b) => b[1].a - a[1].a); };
      const byCat = grp((o, l) => (S.products.find(p => p.id === l.productId) || {}).category || "Other", l => l.price * l.qty);
      const byProd = grp((o, l) => l.name, l => l.price * l.qty);
      const pay = {}; list.forEach(o => { const k = o.payMode || (o.paymentMethod === "online" ? "Online" : "Pay at store"); pay[k] = (pay[k] || 0) + o.total; });
      const byDay = {}; list.forEach(o => { const d = dayOf(o.createdAt); byDay[d] = (byDay[d] || 0) + o.total; });
      const cost = {}; S.products.forEach(p => { cost[p.id] = p.cost || 0; });
      let cogs = 0, noCost = 0;
      list.forEach(o => (o.items || []).forEach(l => { const c = cost[l.productId]; if (c) cogs += c * l.qty; else noCost++; }));
      const expR = S.expenses.filter(x => (x.status || "Approved") === "Approved" && x.date >= rp.from && x.date <= rp.to).reduce((t, x) => t + x.amount, 0);
      const purR = S.purchases.filter(x => !x.cancelled && x.date >= rp.from && x.date <= rp.to).reduce((t, x) => t + x.total, 0);
      const gross = total - cogs, net = gross - expR;
      const t2 = rows => rows.length ? `<table>${rows.map(([k, t]) => `<tr><td>${esc(k)}</td><td class="r mut">${t.q} pcs</td><td class="r b">${inr(t.a)}</td></tr>`).join("")}</table>` : `<p class="mut">No data.</p>`;
      $("#rb").innerHTML = `<div class="grid g4"><div class="gk"><div class="l">Revenue</div><div class="v">${inr(total)}</div></div><div class="gk"><div class="l">Orders</div><div class="v">${list.length}</div></div><div class="gk"><div class="l">Avg. bill</div><div class="v">${inr(list.length ? total / list.length : 0)}</div></div><div class="gk"><div class="l">Discounts given</div><div class="v">${inr(disc)}</div></div></div>
        <h3 style="margin:18px 0 10px">Profit & loss</h3>
        <div class="grid g4"><div class="gk gk-green"><div class="l">GROSS PROFIT</div><div class="v">${inr(gross)}</div><div class="s">Revenue ${inr(total)} − cost of goods ${inr(cogs)}</div></div>
        <div class="gk gk-red"><div class="l">EXPENSES</div><div class="v">${inr(expR)}</div><div class="s">in selected dates</div></div>
        <div class="gk ${net >= 0 ? "gk-purple" : "gk-orange"}"><div class="l">NET ${net >= 0 ? "PROFIT" : "LOSS"}</div><div class="v">${inr(Math.abs(net))}</div><div class="s">Gross profit − expenses</div></div>
        <div class="gk"><div class="l">Purchases (stock bought)</div><div class="v">${inr(purR)}</div><div class="s">not deducted above</div></div></div>
        ${noCost ? `<p class="hint" style="margin-top:10px">${noCost} sold item line(s) have no cost price, so their cost is counted as ₹0 and profit looks higher. Add a purchase bill or set "Cost price" in the product to fix it.</p>` : ""}
        <div class="grid g2" style="margin-top:16px"><div class="card"><h3>By category</h3>${t2(byCat)}</div><div class="card"><h3>By product</h3>${t2(byProd.slice(0, 15))}</div>
        <div class="card"><h3>By payment mode</h3><table>${Object.entries(pay).map(([k, a]) => `<tr><td>${esc(k)}</td><td class="r b">${inr(a)}</td></tr>`).join("") || "<tr><td class='mut'>No data</td></tr>"}</table></div>
        <div class="card"><h3>By day</h3><table>${Object.entries(byDay).sort().reverse().map(([k, a]) => `<tr><td>${esc(k)}</td><td class="r b">${inr(a)}</td></tr>`).join("") || "<tr><td class='mut'>No data</td></tr>"}</table></div></div>
        <div class="bar" style="margin-top:16px"><button class="btn ghost" id="re">Export sales CSV</button></div>`;
      $("#re").onclick = () => csv("sales.csv", [["Order", "Date", "Customer", "Item", "Qty", "Rate", "Amount", "Mode"], ...list.flatMap(o => (o.items || []).map(l => [o.id, dayOf(o.createdAt), o.customer?.name, l.name, l.qty, l.price, l.price * l.qty, o.payMode || o.paymentMethod]))]);
    };
    $("#rf").onchange = e => { rp.from = e.target.value; draw(); }; $("#rt").onchange = e => { rp.to = e.target.value; draw(); }; draw();
  };

  // ---------- settings ----------
  views.settings = v => {
    const s = S.settings;
    v.innerHTML = `<h2>Settings</h2><div class="grid g2">
      <div class="card"><h3>Change owner password</h3><form id="pw"><label>Current password</label><input type="password" id="pw0" autocomplete="current-password" required>
        <label>New password (min 8 characters)</label><input type="password" id="pw1" autocomplete="new-password" minlength="8" required><label>Repeat new password</label><input type="password" id="pw2" autocomplete="new-password" required>
        <button class="btn" style="margin-top:16px">Change password</button><p class="small mut">All other signed-in owner sessions will be signed out.</p></form></div>
      <div class="card"><h3>Store details (shown on invoices)</h3><form id="sf"><label>Store name</label><input id="st_n" value="${esc(s.storeName)}"><label>Address</label><input id="st_a" value="${esc(s.address)}">
        <div class="row3"><div><label>Phone</label><input id="st_p" value="${esc(s.phone)}"></div><div><label>GSTIN</label><input id="st_g" value="${esc(s.gstin)}"></div><div><label>GST % (incl.)</label><input id="st_r" type="number" min="0" max="40" value="${esc(s.gstRate)}"></div></div>
        <div class="row3"><div><label>Low-stock alert</label><input id="st_l" type="number" min="0" value="${esc(s.lowStock)}"></div><div><label>Bookings per slot</label><input id="st_c" type="number" min="1" value="${esc(s.slotCapacity)}"></div><div></div></div>
        <label>Service time slots (comma separated)</label><input id="st_s" value="${esc(s.slots.join(", "))}">
        <button class="btn" style="margin-top:16px">Save settings</button></form></div></div>`;
    $("#pw").onsubmit = guard(async e => {
      e.preventDefault();
      if ($("#pw1").value !== $("#pw2").value) throw new Error("New passwords do not match");
      const d = await api("/password", "POST", { current: $("#pw0").value, next: $("#pw1").value });
      token = d.token; localStorage.setItem(TK, token); e.target.reset(); toast("Password changed ");
    });
    $("#sf").onsubmit = guard(async e => {
      e.preventDefault();
      const d = await api("/settings", "PUT", { storeName: $("#st_n").value, address: $("#st_a").value, phone: $("#st_p").value, gstin: $("#st_g").value, gstRate: $("#st_r").value, lowStock: $("#st_l").value, slotCapacity: $("#st_c").value, slots: $("#st_s").value.split(",").map(x => x.trim()).filter(Boolean) });
      S.settings = d.settings; toast("Settings saved ");
    });
  };

  boot();
})();
