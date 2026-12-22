// HySpark admin dashboard (vanilla JS). All dynamic text is escaped before rendering.
(function () {
  const TOKEN_KEY = "hyspark_admin_token";
  const root = document.getElementById("root");
  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let tab = "orders";
  let orders = [], tickets = [], customers = [], summary = null, statuses = { order: [], ticket: [] };
  let filter = "All", query = "", openId = null, timer = null;
  const notifyOn = () => { const c = document.getElementById("notify"); return c ? c.checked : true; };

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const inr = n => "₹" + Number(n || 0).toLocaleString("en-IN");
  const when = iso => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.style.display = "block";
    clearTimeout(toast.t); toast.t = setTimeout(() => { t.style.display = "none"; }, 2600);
  }

  async function api(path, method = "GET", body) {
    const res = await fetch("/api/admin" + path, {
      method,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { logout(true); throw new Error(data.error || "Session expired"); }
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  function logout(expired) {
    token = ""; sessionStorage.removeItem(TOKEN_KEY); clearInterval(timer);
    renderLogin(expired ? "Session expired. Please sign in again." : "");
  }

  function renderLogin(msg) {
    root.innerHTML = `
      <form class="login" id="login-form">
        <div class="brand"><b>HS</b> HySpark Admin</div>
        <p class="mut" style="margin:0">Sign in to manage orders and repair tickets.</p>
        <input type="password" name="password" placeholder="Admin password" autocomplete="current-password" required autofocus />
        <div style="color:var(--red)" id="login-err">${esc(msg || "")}</div>
        <button class="primary" type="submit">Sign in</button>
      </form>`;
    document.getElementById("login-form").addEventListener("submit", async e => {
      e.preventDefault();
      const password = new FormData(e.target).get("password");
      try {
        const res = await fetch("/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Login failed");
        token = data.token; sessionStorage.setItem(TOKEN_KEY, token);
        start();
      } catch (err) { document.getElementById("login-err").textContent = err.message; }
    });
  }

  async function load() {
    const [s, o, t, c] = await Promise.all([api("/summary"), api("/orders"), api("/tickets"), api("/customers")]);
    summary = s; orders = o.orders; tickets = t.tickets; customers = c.customers;
    statuses = { order: o.statuses, ticket: t.statuses };
  }

  function tone(status) {
    if (["Delivered", "Completed", "paid"].includes(status)) return "green";
    if (["Cancelled", "failed", "refunded"].includes(status)) return "red";
    return "amber";
  }
  const select = (list, cur, attrs) => `<select ${attrs}>${list.map(s => `<option ${s === cur ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>`;

  function ordersView() {
    const list = orders.filter(o => (filter === "All" || o.status === filter) &&
      (!query || (o.id + " " + o.customer.name + " " + o.customer.phone).toLowerCase().includes(query.toLowerCase())));
    return `
      <div class="toolbar">
        <input type="search" id="q" placeholder="Search order, name, phone" value="${esc(query)}" />
        ${select(["All", ...statuses.order], filter, 'id="f"')}
      </div>
      ${list.length ? `<table><thead><tr><th>Order</th><th>Customer</th><th>Total</th><th>Payment</th><th>Status</th></tr></thead><tbody>
        ${list.map(o => `
          <tr class="row" data-open="${esc(o.id)}">
            <td><b>#${esc(o.id)}</b><div class="mut">${when(o.createdAt)}</div></td>
            <td>${esc(o.customer.name)}<div class="mut">${esc(o.customer.phone)}</div></td>
            <td><b>${inr(o.total)}</b><div class="mut">${esc(o.deliveryMode)}</div></td>
            <td><span class="pill ${tone(o.paymentStatus)}">${esc(o.paymentMethod === "online" ? "Online" : "Store")} · ${esc(o.paymentStatus)}</span></td>
            <td><span class="pill ${tone(o.status)}">${esc(o.status)}</span></td>
          </tr>
          ${openId === o.id ? `<tr class="detail"><td colspan="5">
            <div class="grid2">
              <div>
                <b>Items</b>
                ${o.items.map(i => `<div>${esc(i.name)} <span class="mut">(${esc(i.variant)})</span> × ${i.qty} — ${inr(i.price * i.qty)}</div>`).join("")}
                <div class="mut" style="margin-top:6px">Subtotal ${inr(o.subtotal)} · Bank offer −${inr(o.bankOffer)}${o.exchangeCredit ? ` · Exchange −${inr(o.exchangeCredit)}` : ""} · <b>Total ${inr(o.total)}</b></div>
                ${o.address ? `<div style="margin-top:6px"><b>${esc(o.deliveryMode === "Delivery" ? "Deliver to" : "Pickup at")}:</b> ${esc(o.address.label)} — ${esc(o.address.street)}</div>` : ""}
                <div class="mut">${esc(o.customer.email || "")} ${o.rzpPaymentId ? "· Razorpay " + esc(o.rzpPaymentId) : ""}</div>
              </div>
              <div>
                <label>Status<br>${select(statuses.order, o.status, `data-order-status="${esc(o.id)}"`)}</label>
                <label style="margin-left:10px">Payment<br>${select(["pending", "paid", "pay_at_store", "failed", "refunded"], o.paymentStatus, `data-order-pay="${esc(o.id)}"`)}</label>
                ${o.status === "Cancelled" && o.paymentMethod === "online" && o.paymentStatus === "paid" ? `<div class="warn">Paid online & cancelled — refund this payment from the Razorpay dashboard, then set Payment to “refunded”.</div>` : ""}
                <div class="mut" style="margin-top:8px"><b>History</b>${(o.history || []).slice().reverse().map(h => `<div>${when(h.at)} — ${esc(h.event)}</div>`).join("")}</div>
              </div>
            </div></td></tr>` : ""}`).join("")}
      </tbody></table>` : `<div class="empty">No orders found.</div>`}`;
  }

  function ticketsView() {
    return tickets.length ? `<table><thead><tr><th>Ticket</th><th>Customer</th><th>Service</th><th>Price</th><th>Status</th></tr></thead><tbody>
      ${tickets.map(t => `<tr>
        <td><b>#${esc(t.id)}</b><div class="mut">${when(t.createdAt)}</div></td>
        <td>${esc(t.customer.name)}<div class="mut">${esc(t.customer.phone)}</div></td>
        <td>${esc(t.title)}<div class="mut">${esc(t.subtitle)}</div></td>
        <td>${inr(t.price)}</td>
        <td>${select(statuses.ticket, t.status, `data-ticket-status="${esc(t.id)}"`)}</td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No repair tickets yet.</div>`;
  }

  function customersView() {
    return customers.length ? `<table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Joined</th><th></th></tr></thead><tbody>
      ${customers.map(c => `<tr><td>${esc(c.name)}</td><td>${esc(c.phone)}</td><td>${esc(c.email || "—")}</td><td>${c.createdAt ? when(c.createdAt) : "—"}</td><td><button data-reset="${esc(c.id)}" data-name="${esc(c.name)}">Reset password</button></td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No customers yet.</div>`;
  }

  function render() {
    const s = summary;
    root.innerHTML = `
      <header>
        <div class="brand"><b>HS</b> HySpark Admin</div>
        <div style="display:flex;gap:10px;align-items:center">${s.smsEnabled ? `<label title="Send an SMS to the customer when you change a status"><input type="checkbox" id="notify" ${localStorage.getItem("hyspark_notify") === "0" ? "" : "checked"} /> SMS customer</label>` : `<span class="mut" title="Add FAST2SMS_API_KEY in Vercel to enable">SMS off</span>`}${s.ownerAlerts ? "" : ""}<button id="refresh">Refresh</button> <button id="logout">Sign out</button></div>
      </header>
      <main>
        <div class="cards">
          <div class="card"><div class="n">${s.ordersToday}</div><div class="l">Orders today</div></div>
          <div class="card"><div class="n">${s.activeOrders}</div><div class="l">Active orders</div></div>
          <div class="card"><div class="n">${s.pendingPayment}</div><div class="l">Awaiting payment</div></div>
          <div class="card"><div class="n">${inr(s.revenue)}</div><div class="l">Revenue (paid)</div></div>
          <div class="card"><div class="n">${s.activeTickets}</div><div class="l">Open repairs</div></div>
          <div class="card"><div class="n">${s.customers}</div><div class="l">Customers</div></div>
        </div>
        <div class="tabs">
          ${[["orders", "Orders"], ["tickets", "Repair tickets"], ["customers", "Customers"]].map(([k, l]) => `<button class="tab ${tab === k ? "on" : ""}" data-tab="${k}">${l}</button>`).join("")}
        </div>
        <div id="reset-result" class="warn" style="display:none;margin-bottom:12px;background:#e3f6ec;color:#0b6b36"></div>
        <div id="view">${tab === "orders" ? ordersView() : tab === "tickets" ? ticketsView() : customersView()}</div>
      </main>`;
    wire();
  }

  async function patch(path, body, ok) {
    try { await api(path, "PATCH", body); toast(ok); await load(); } catch (e) { toast(e.message); }
    render();
  }

  function wire() {
    document.getElementById("logout").onclick = () => logout(false);
    const nt = document.getElementById("notify"); if (nt) nt.onchange = () => localStorage.setItem("hyspark_notify", nt.checked ? "1" : "0");
    document.getElementById("refresh").onclick = async () => { try { await load(); render(); toast("Refreshed"); } catch (e) { toast(e.message); } };
    document.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => { tab = b.dataset.tab; render(); });
    const q = document.getElementById("q");
    if (q) q.oninput = () => {
      query = q.value; const pos = q.selectionStart;
      document.getElementById("view").innerHTML = ordersView(); wire2(); const nq = document.getElementById("q"); nq.focus(); nq.setSelectionRange(pos, pos);
    };
    wire2();
  }
  function wire2() {
    const f = document.getElementById("f");
    if (f) f.onchange = () => { filter = f.value; render(); };
    const q = document.getElementById("q");
    if (q) q.oninput = () => {
      query = q.value; const pos = q.selectionStart;
      document.getElementById("view").innerHTML = ordersView(); wire2(); const nq = document.getElementById("q"); nq.focus(); nq.setSelectionRange(pos, pos);
    };
    document.querySelectorAll("[data-open]").forEach(r => r.onclick = () => { openId = openId === r.dataset.open ? null : r.dataset.open; render(); });
    document.querySelectorAll("[data-reset]").forEach(b => b.onclick = async () => {
      if (!confirm("Reset password for " + b.dataset.name + "?\nThey will be signed out everywhere and must set a new password after logging in with the temporary one.")) return;
      try {
        const r = await api("/customers/" + b.dataset.reset + "/reset-password", "POST");
        const box = document.getElementById("reset-result");
        box.style.display = "block";
        box.innerHTML = `Temporary password for <b>${esc(r.customer.name)}</b> (${esc(r.customer.phone)}): <code style="font-size:18px;background:#fff;padding:2px 8px;border-radius:6px">${esc(r.tempPassword)}</code><div class="mut">Tell the customer this password. It is shown only once.</div>`;
        box.scrollIntoView({ block: "center" });
      } catch (e) { toast(e.message); }
    });
    document.querySelectorAll("[data-order-status]").forEach(s => s.onchange = () => patch("/orders/" + s.dataset.orderStatus, { status: s.value, notify: notifyOn() }, "Order updated"));
    document.querySelectorAll("[data-order-pay]").forEach(s => s.onchange = () => patch("/orders/" + s.dataset.orderPay, { paymentStatus: s.value }, "Payment updated"));
    document.querySelectorAll("[data-ticket-status]").forEach(s => s.onchange = () => patch("/tickets/" + s.dataset.ticketStatus, { status: s.value, notify: notifyOn() }, "Ticket updated"));
  }

  async function start() {
    try {
      await load(); render();
      clearInterval(timer);
      timer = setInterval(async () => {
        if (document.activeElement && ["SELECT", "INPUT"].includes(document.activeElement.tagName)) return;
        try { await load(); render(); } catch (_) { }
      }, 30000);
    } catch (e) { if (token) renderLogin(e.message); }
  }

  if (token) start(); else renderLogin("");
})();
