// Admin dashboard UI test (jsdom): login, view orders, change status, XSS-safety.
const { JSDOM, VirtualConsole } = require("jsdom");
module.exports = async function run(BASE) {
  const errors = [], results = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const check = (n, ok, x = "") => { results.push(ok); console.log((ok ? "PASS " : "FAIL ") + "admin: " + n + (ok ? "" : " — " + x)); };
  const vc = new VirtualConsole(); vc.on("jsdomError", e => errors.push(String(e.detail || e.message)));
  // seed an order whose customer name contains HTML to prove output is escaped
  const su = await (await fetch(BASE + "/api/auth/signup", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "<img src=x onerror=alert(1)>", phone: "9" + String(Date.now() + 3).slice(-9), password: "secret1" }) })).json();
  await fetch(BASE + "/api/orders", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + su.token },
    body: JSON.stringify({ items: [{ key: "iphone-16-pro|Desert Titanium|128 GB", qty: 1 }], paymentMethod: "store" }) });

  const dom = await JSDOM.fromURL(BASE + "/admin", { runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, BASE), o); } });
  const w = dom.window, d = w.document; await sleep(1200);
  check("login form shown", !!d.getElementById("login-form"));
  const f = d.getElementById("login-form"); f.querySelector("[name=password]").value = "wrong";
  f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await sleep(600);
  check("wrong password rejected", d.getElementById("login-err").textContent.includes("Incorrect"));
  d.getElementById("login-form").querySelector("[name=password]").value = "adminpw";
  d.getElementById("login-form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await sleep(1500);
  check("dashboard shows summary cards", d.querySelectorAll(".card").length === 6);
  check("orders listed", d.querySelectorAll("tr.row").length >= 1);
  check("customer name is escaped (no injected <img>)", !d.querySelector("#view img") && d.body.textContent.includes("<img src=x"));
  d.querySelector("tr.row").click(); await sleep(200);
  const sel = d.querySelector("[data-order-status]"); check("order detail opens with status control", !!sel);
  sel.value = "Ready for Pickup"; sel.dispatchEvent(new w.Event("change", { bubbles: true })); await sleep(1200);
  check("status change saved", d.body.textContent.includes("Ready for Pickup"));
  d.querySelector("[data-tab=tickets]").click(); await sleep(200);
  check("tickets tab renders", !!d.querySelector("#view"));
  d.querySelector("[data-tab=customers]").click(); await sleep(200);
  check("customers tab lists users", d.querySelectorAll("#view tbody tr").length >= 1);
  console.log("Admin JS errors:", errors.length ? errors : "none");
  const failed = results.filter(x => !x).length;
  w.close(); return failed + errors.length;
};
