// Owner dashboard UI test (jsdom): login, orders listed, status change, XSS-safety, all pages render.
const { JSDOM, VirtualConsole } = require("jsdom");
module.exports = async function run(BASE) {
  const errors = [], results = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const check = (n, ok, x = "") => { results.push(ok); console.log((ok ? "PASS " : "FAIL ") + "owner-ui: " + n + (ok ? "" : " — " + x)); };
  const vc = new VirtualConsole(); vc.on("jsdomError", e => errors.push(String(e.detail || e.message)));
  const su = await (await fetch(BASE + "/api/auth/signup", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "<img src=x onerror=alert(1)>", phone: "9" + String(Date.now() + 3).slice(-9), password: "secret1" }) })).json();
  await fetch(BASE + "/api/orders", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + su.token },
    body: JSON.stringify({ items: [{ key: "iphone-16-pro|Desert Titanium|128 GB", qty: 1 }], paymentMethod: "store" }) });

  const dom = await JSDOM.fromURL(BASE + "/owner/", { runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, BASE), o); w.scrollTo = () => { }; w.confirm = () => true; } });
  const w = dom.window, d = w.document; await sleep(1000);
  const lp = () => d.getElementById("lp"), lf = () => d.getElementById("lf");
  check("login form shown", !!lf());
  lp().value = "wrong"; lf().dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await sleep(600);
  check("wrong password rejected", d.getElementById("toast").textContent.includes("Incorrect"));
  lp().value = "adminpw12"; lf().dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await sleep(2000);
  check("dashboard KPI cards", d.querySelectorAll(".gk").length >= 4);
  for (const r of ["pos", "hr", "attendance", "payroll", "attreport", "leave", "balance", "shifts", "parties", "purchase", "expenses", "transaction", "accounting", "deals", "serviceprices", "products", "orders", "service", "customers", "reports", "settings"]) {
    w.location.hash = r; await sleep(700);
    check("page renders: " + r, !!d.querySelector("#view .ptitle, #view .hello") && d.querySelector("#view").textContent.length > 40);
  }
  w.location.hash = "orders"; await sleep(500);
  check("customer name escaped (no injected <img> in view)", !d.querySelector("#view img[src=x]") && d.body.textContent.includes("<img src=x"));
  const sel = d.querySelector("[data-os]"); check("order status control", !!sel);
  sel.value = "Ready for Pickup"; sel.dispatchEvent(new w.Event("change", { bubbles: true })); await sleep(1200);
  check("status change saved", [...d.querySelectorAll("[data-os]")].some(x => x.value === "Ready for Pickup"));
  console.log("Owner JS errors:", errors.length ? errors : "none");
  const failed = results.filter(x => !x).length;
  w.close(); return failed + errors.length;
};
