const { JSDOM, VirtualConsole } = require("jsdom");
const BASE = process.env.BASE || "http://localhost:3000";
const errors = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log((ok ? "PASS " : "FAIL ") + name + (extra ? " — " + extra : "")); };

(async () => {
  const vc = new VirtualConsole();
  vc.on("jsdomError", e => errors.push("jsdomError: " + (e.detail || e.message)));
  vc.on("error", e => errors.push("console.error: " + e));
  const dom = await JSDOM.fromURL(BASE + "/", {
    runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.fetch = (u, o) => fetch(new URL(u, BASE), o);
      w.scrollTo = () => { };
    }
  });
  const w = dom.window, d = w.document;
  await sleep(1500);
  const go = async h => { w.location.hash = h; await sleep(250); };
  const text = () => d.body.textContent.replace(/\s+/g, " ");
  const submit = f => f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  const set = (f, name, v) => { f.querySelector(`[name=${name}]`).value = v; };

  check("starts on login", w.location.hash === "#login" && !!d.getElementById("login-form"));
  await go("cart");
  check("cart protected when logged out", w.location.hash === "#login");

  // signup
  await go("signup");
  const phone = "9" + String(Date.now()).slice(-9);
  const sf = d.getElementById("signup-form");
  set(sf, "fullName", "Test Customer"); set(sf, "phone", phone); set(sf, "email", ""); set(sf, "password", "secret1");
  submit(sf); await sleep(1200);
  check("signup → home", w.location.hash === "#home", w.location.hash);
  check("header shows user name", text().includes("Test Customer"));

  // browse pages
  for (const r of ["home", "products", "5g", "deals", "exchange", "service", "book-repair", "cart", "account", "orders", "repair-tickets", "saved-addresses", "emi-payments", "product/iphone-16-pro"]) {
    await go(r);
    check("page /" + r + " renders", d.getElementById("app").innerHTML.length > 500 && w.location.hash === "#" + r);
  }
  await go("account");
  check("new account has no demo orders/name", !text().includes("Mohamed") && !text().includes("hamdhan@"));
  await go("emi-payments");
  check("new account has no personal UPI", !text().includes("okhdfcbank"));
  await go("book-repair");
  const today = new Date().getDate() + " " + ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][new Date().getMonth()];
  check("repair dates are dynamic", text().includes(today));

  // add to cart + place order
  await go("product/iphone-16-pro");
  const add = d.getElementById("pdp-add-cart");
  console.log("  add-to-cart button:", add ? add.id || add.className : "not found");
  if (add) { add.click(); await sleep(600); }
  await go("cart");
  const place = d.getElementById("place-order-btn");
  check("cart has items & place-order button", !!place);
  if (place) { place.click(); await sleep(1500); check("order placed → orders page", w.location.hash === "#orders"); check("order listed", /#HS-\d+/.test(text())); }

  // persisted on server: new session (logout/login)
  await go("account"); await sleep(800);
  d.getElementById("signout-btn").click(); await sleep(500);
  check("signout → login", w.location.hash === "#login");
  const lf = d.getElementById("login-form");
  set(lf, "identifier", phone); set(lf, "password", "wrong");
  submit(lf); await sleep(900);
  check("wrong password rejected", w.location.hash === "#login");
  set(d.getElementById("login-form"), "identifier", phone); set(d.getElementById("login-form"), "password", "secret1");
  submit(d.getElementById("login-form")); await sleep(1200);
  check("login → home", w.location.hash === "#home", w.location.hash);
  await go("orders");
  check("orders restored from server after re-login", /#HS-\d+/.test(text()));

  console.log("\nJS errors:", errors.length ? errors : "none");
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  w.close(); process.exit(failed || errors.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
