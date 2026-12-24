// End-to-end browser-flow test (jsdom). Razorpay's popup is replaced by a stub that
// returns a correctly signed payment (or dismisses), so the real server verification runs.
const { JSDOM, VirtualConsole } = require("jsdom");
const crypto = require("crypto");

module.exports = async function run(BASE, RZP_SECRET) {
  const errors = [];
  const results = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const check = (name, ok, extra = "") => { results.push(ok); console.log((ok ? "PASS " : "FAIL ") + name + (ok || !extra ? "" : " — " + extra)); };

  const vc = new VirtualConsole();
  vc.on("jsdomError", e => errors.push("jsdomError: " + (e.detail || e.message)));
  vc.on("error", e => errors.push("console.error: " + e));
  const dom = await JSDOM.fromURL(BASE + "/", {
    runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.fetch = (u, o) => fetch(new URL(u, BASE), o);
      w.scrollTo = () => { };
      w.__rzp = "pay";
      w.Razorpay = function (opts) {
        this.on = () => { };
        this.open = () => {
          if (w.__rzp === "dismiss") return opts.modal.ondismiss();
          const id = "pay_" + Date.now();
          const sig = crypto.createHmac("sha256", RZP_SECRET).update(opts.order_id + "|" + id).digest("hex");
          opts.handler({ razorpay_payment_id: id, razorpay_order_id: opts.order_id, razorpay_signature: sig });
        };
      };
    }
  });
  const w = dom.window, d = w.document;
  for (let i = 0; i < 80 && !d.getElementById("login-form"); i++) await sleep(100); // wait for the app to boot (slow on a busy machine)
  await sleep(300);
  const go = async h => { w.location.hash = h; await sleep(300); };
  const text = () => d.body.textContent.replace(/\s+/g, " ");
  const submit = f => f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  const set = (f, name, v) => { f.querySelector(`[name=${name}]`).value = v; };
  const addIphone = async () => { await go("product/iphone-16-pro"); d.getElementById("pdp-add-cart").click(); await sleep(500); await go("cart"); };

  check("starts on login", w.location.hash === "#login" && !!d.getElementById("login-form"));
  { const pi = d.getElementById("login-password-input"); pi.value = "typed-secret"; d.getElementById("toggle-login-pw").click(); await sleep(100);
    const pj = d.getElementById("login-password-input");
    check("eye icon shows password and keeps typed text", pj.type === "text" && pj.value === "typed-secret");
    d.getElementById("toggle-login-pw").click(); await sleep(100);
    check("eye icon hides again", d.getElementById("login-password-input").type === "password" && d.getElementById("login-password-input").value === "typed-secret"); }
  await go("cart");
  check("cart protected when logged out", w.location.hash === "#login");

  await go("signup");
  const phone = "9" + String(Date.now()).slice(-9);
  const sf = d.getElementById("signup-form");
  set(sf, "fullName", "Test Customer"); set(sf, "phone", phone); set(sf, "email", ""); set(sf, "password", "secret1");
  submit(sf); await sleep(1200);
  check("signup → home", w.location.hash === "#home", w.location.hash);

  for (const r of ["home", "products", "5g", "deals", "exchange", "service", "book-repair", "cart", "account", "orders", "repair-tickets", "saved-addresses", "emi-payments", "product/iphone-16-pro"]) {
    await go(r);
    check("page /" + r + " renders", d.getElementById("app").innerHTML.length > 500 && w.location.hash === "#" + r);
  }
  await go("account");
  check("new account has no demo data", !text().includes("Mohamed") && !text().includes("okhdfcbank"));

  // --- Online payment (Razorpay) ---
  await addIphone();
  check("cart offers online payment", !!d.querySelector("[data-pay-method=online]"));
  d.getElementById("place-order-btn").click(); await sleep(1500);
  check("online order paid → orders page", w.location.hash === "#orders");
  check("order shows confirmed & paid online", text().includes("Confirmed") && text().includes("Paid online"), text().slice(0, 400));

  // --- Pay at store ---
  await addIphone();
  d.querySelector("[data-pay-method=store]").click(); await sleep(200);
  d.getElementById("place-order-btn").click(); await sleep(1500);
  check("store order placed", w.location.hash === "#orders" && text().includes("Pay at store"));

  // --- Abandoned payment then "Pay Now" ---
  await addIphone();
  d.querySelector("[data-pay-method=online]").click(); await sleep(200);
  w.__rzp = "dismiss";
  d.getElementById("place-order-btn").click(); await sleep(1500);
  check("dismissed payment leaves order awaiting", text().includes("Awaiting Payment") && !!d.querySelector("[data-pay-order]"), w.location.hash + " :: " + text().slice(0, 600));
  w.__rzp = "pay";
  d.querySelector("[data-pay-order]").click(); await sleep(1500);
  check("Pay Now completes payment", !d.querySelector("[data-pay-order]") && (text().match(/Paid online/g) || []).length === 2);

  // --- Buy button = direct purchase (cart untouched) ---
  await go("cart"); const cartBefore = d.querySelectorAll(".cart-item-card").length;
  await go("product/iphone-16-pro"); d.getElementById("pdp-buy-now").click(); await sleep(500);
  check("Buy goes to checkout, not cart", w.location.hash === "#checkout" && text().includes("Buy Now"));
  check("checkout has only the bought item", d.querySelectorAll(".cart-item-card").length === 1);
  d.querySelector("[data-pay-method=store]").click(); await sleep(200);
  d.getElementById("place-order-btn").click(); await sleep(1500);
  check("Buy places the order directly", w.location.hash === "#orders" && text().includes("Pay at store"));
  await go("cart");
  check("Buy did not touch the cart", d.querySelectorAll(".cart-item-card").length === cartBefore);

  // --- Temper needs a phone model ---
  await go("product/9h-tempered-glass");
  check("temper page asks for phone model", !!d.getElementById("pdp-model-select"));
  d.getElementById("pdp-add-cart").click(); await sleep(300);
  check("temper not added without model", !text().includes("Added 9H"));
  { const ms = d.getElementById("pdp-model-select"); ms.value = "__other"; ms.dispatchEvent(new w.Event("change")); const oi = d.getElementById("pdp-model-other"); oi.value = "Redmi Note 7"; oi.dispatchEvent(new w.Event("input")); }
  d.getElementById("pdp-add-cart").click(); await sleep(400);
  await go("cart");
  check("cart shows the phone model", text().includes("Redmi Note 7"), text().slice(0, 300));
  await go("product/9h-tempered-glass");

  // --- Service card "Book" books the slot directly ---
  await go("service");
  d.querySelector("[data-select-srv]").click(); await sleep(400);
  check("service Book asks for the model first", w.location.hash === "#service");
  { const ms = d.getElementById("srv-model-select"); check("model list has many models + Other", ms.options.length > 20 && [...ms.options].some(o => o.value === "__other"));
    ms.value = "__other"; ms.dispatchEvent(new w.Event("change")); const oi = d.getElementById("srv-model-other");
    check("Other shows a text box", oi.style.display !== "none"); oi.value = "Redmi Note 7"; oi.dispatchEvent(new w.Event("input")); }
  d.querySelector("[data-select-srv]").click(); await sleep(1500);
  check("service Book books directly", w.location.hash === "#repair-tickets");
  check("typed model saved in ticket", text().includes("Redmi Note 7"), text().slice(0, 300));

  // --- Repair booking goes through server ---
  await go("book-repair");
  submit(d.getElementById("full-repair-form")); await sleep(300);
  check("book-repair needs a model", w.location.hash === "#book-repair");
  { const ms = d.getElementById("rep-model-select"); ms.value = ms.options[1].value; ms.dispatchEvent(new w.Event("change")); }
  submit(d.getElementById("full-repair-form")); await sleep(1200);
  check("repair ticket booked", w.location.hash === "#repair-tickets" && /#HS-[0-9A-F]{6}/.test(text()));

  // --- Sign out, wrong password, OTP login ---
  await go("account"); await sleep(600);
  d.getElementById("signout-btn").click(); await sleep(500);
  check("signout → login", w.location.hash === "#login");
  const lf = d.getElementById("login-form");
  set(lf, "identifier", phone); set(lf, "password", "wrong"); submit(lf); await sleep(900);
  check("wrong password rejected", w.location.hash === "#login");

  d.getElementById("otp-login-btn").click(); await sleep(200);
  const pf = d.getElementById("otp-phone-form");
  set(pf, "phone", phone); submit(pf); await sleep(900);
  const vf = d.getElementById("otp-verify-form");
  check("OTP step 2 shown", vf && vf.style.display === "flex");
  set(vf, "otp", "000000"); submit(vf); await sleep(900);
  check("wrong OTP rejected", w.location.hash === "#login");
  set(d.getElementById("otp-verify-form"), "otp", "123456"); submit(d.getElementById("otp-verify-form")); await sleep(1200);
  check("OTP login → home", w.location.hash === "#home", w.location.hash);
  await go("orders");
  check("orders & tickets restored from server", (text().match(/#HS-[0-9A-F]{6}/g) || []).length >= 3);

  console.log("JS errors:", errors.length ? errors : "none");
  const failed = results.filter(x => !x).length;
  console.log(`E2E tests: ${results.length - failed}/${results.length} passed`);
  w.close();
  return failed + errors.length;
};
