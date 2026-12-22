// SMS notification + own-OTP tests. Server A (main) sends notifications through Fast2SMS (mock);
// server B has only Fast2SMS configured, so OTP login uses the server-generated code path.
const crypto = require("crypto");
module.exports = async function run(A, B, MOCK) {
  let pass = 0, fail = 0;
  const ok = (n, c, x = "") => { console.log((c ? "PASS " : "FAIL ") + "sms: " + n + (c ? "" : " — " + x)); c ? pass++ : fail++; };
  const call = async (base, m, p, body, tok) => {
    const r = await fetch(base + p, { method: m, headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch { } return { s: r.status, j };
  };
  const log = async () => (await fetch(MOCK + "/_log")).json();
  const reset = () => fetch(MOCK + "/_reset");
  const OWNER = "9000011111";
  const ph = "9" + String(Date.now() + 11).slice(-9);

  ok("config reports sms enabled", (await call(A, "GET", "/api/config")).j.sms === true);
  const su = await call(A, "POST", "/api/auth/signup", { name: "Sms Tester", phone: ph, password: "secret1" }); const T = su.j.token;
  await reset();
  const items = [{ key: "iphone-16-pro|Desert Titanium|128 GB", qty: 1 }];
  const o = await call(A, "POST", "/api/orders", { items, paymentMethod: "store", deliveryMode: "Pickup" }, T);
  let l = await log();
  ok("order placed → customer SMS", l.some(m => m.to === ph && m.text.includes("#" + o.j.order.ref) && m.text.includes("116900")), JSON.stringify(l));
  ok("order placed → owner SMS", l.some(m => m.to === OWNER && m.text.includes("New order")), JSON.stringify(l));

  const A_TOKEN = (await call(A, "POST", "/api/admin/login", { password: "adminpw12" })).j.token;
  await reset();
  await call(A, "PATCH", "/api/admin/orders/" + o.j.order.ref, { status: "Ready for Pickup" }, A_TOKEN);
  l = await log(); ok("status change → customer SMS", l.length === 1 && l[0].to === ph && l[0].text.includes("ready for pickup"), JSON.stringify(l));
  await reset();
  await call(A, "PATCH", "/api/admin/orders/" + o.j.order.ref, { status: "Delivered", notify: false }, A_TOKEN);
  ok("notify:false sends nothing", (await log()).length === 0);
  await reset();
  await call(A, "PATCH", "/api/admin/orders/" + o.j.order.ref, { status: "Delivered" }, A_TOKEN);
  ok("same status again sends nothing", (await log()).length === 0);

  await reset();
  const tk = await call(A, "POST", "/api/tickets", { serviceId: "screen", brand: "Apple", quick: true }, T);
  l = await log(); ok("ticket booked → customer + owner SMS", l.some(m => m.to === ph && m.text.includes("#" + tk.j.ticket.ref)) && l.some(m => m.to === OWNER), JSON.stringify(l));
  await reset();
  await call(A, "PATCH", "/api/admin/tickets/" + tk.j.ticket.ref, { status: "Ready" }, A_TOKEN);
  l = await log(); ok("ticket ready → customer SMS", l.length === 1 && l[0].text.includes("READY"), JSON.stringify(l));
  const hist = (await call(A, "GET", "/api/admin/orders", null, A_TOKEN)).j.orders.find(x => x.id === o.j.order.ref).history.map(h => h.event);
  ok("SMS outcome recorded in order history", hist.includes("SMS sent to customer"), hist.join(","));
  ok("summary exposes smsEnabled", (await call(A, "GET", "/api/admin/summary", null, A_TOKEN)).j.smsEnabled === true);

  // ---- own OTP (server B: Fast2SMS only) ----
  const cfgB = (await call(B, "GET", "/api/config")).j; ok("server B uses sms-own OTP", cfgB.otp === "sms-own", JSON.stringify(cfgB));
  const phB = "9" + String(Date.now() + 29).slice(-9);
  await call(B, "POST", "/api/auth/signup", { name: "Otp Tester", phone: phB, password: "secret1" });
  await reset();
  ok("otp send ok", (await call(B, "POST", "/api/auth/otp/send", { phone: phB })).s === 200);
  l = await log(); const code = (l[0] && l[0].text.match(/(\d{6}) is your login OTP/) || [])[1];
  ok("OTP delivered by SMS (6 digits)", !!code && l[0].to === phB, JSON.stringify(l));
  ok("wrong OTP rejected", (await call(B, "POST", "/api/auth/otp/verify", { phone: phB, otp: code === "111111" ? "222222" : "111111" })).s === 401);
  const good = await call(B, "POST", "/api/auth/otp/verify", { phone: phB, otp: code }); ok("correct OTP logs in", good.s === 200 && !!good.j.token);
  ok("OTP is single-use", (await call(B, "POST", "/api/auth/otp/verify", { phone: phB, otp: code })).s === 401);
  // lockout after 5 wrong tries
  const ph2 = "9" + String(Date.now() + 47).slice(-9);
  await call(B, "POST", "/api/auth/signup", { name: "Lock Tester", phone: ph2, password: "secret1" });
  await reset(); await call(B, "POST", "/api/auth/otp/send", { phone: ph2 });
  const c2 = ((await log())[0].text.match(/(\d{6}) is/) || [])[1];
  for (let i = 0; i < 5; i++) await call(B, "POST", "/api/auth/otp/verify", { phone: ph2, otp: "000000" });
  ok("OTP locked after 5 wrong attempts", (await call(B, "POST", "/api/auth/otp/verify", { phone: ph2, otp: c2 })).s === 401);

  // ---- rate limit (server B uses the default 20/min) ----
  let limited = false;
  for (let i = 0; i < 30 && !limited; i++) limited = (await call(B, "POST", "/api/auth/login", { identifier: "9111111111", password: "x" })).s === 429;
  ok("auth endpoints are rate limited", limited);

  console.log(`SMS tests: ${pass} passed, ${fail} failed`);
  return fail;
};
