// Password change + admin reset tests (API + admin UI + customer UI).
const { JSDOM, VirtualConsole } = require("jsdom");
module.exports = async function run(BASE) {
  let pass = 0, fail = 0;
  const ok = (n, c, x = "") => { console.log((c ? "PASS " : "FAIL ") + "reset: " + n + (c ? "" : " — " + x)); c ? pass++ : fail++; };
  const call = async (m, p, body, tok) => {
    const r = await fetch(BASE + p, { method: m, headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch { } return { s: r.status, j };
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const ph = "9" + String(Date.now() + 71).slice(-9);
  const su = await call("POST", "/api/auth/signup", { name: "Forgot Pw", phone: ph, password: "oldpass1" });
  const oldTok = su.j.token, uid = su.j.user.id;
  const A = (await call("POST", "/api/admin/login", { password: "adminpw" })).j.token;

  ok("reset needs admin", (await call("POST", `/api/admin/customers/${uid}/reset-password`, null, oldTok)).s === 401);
  ok("reset unknown customer 404", (await call("POST", "/api/admin/customers/nope/reset-password", null, A)).s === 404);
  const rs = await call("POST", `/api/admin/customers/${uid}/reset-password`, null, A);
  const temp = rs.j.tempPassword; ok("temp password issued (8 chars)", rs.s === 200 && /^[A-Za-z0-9]{8}$/.test(temp), JSON.stringify(rs.j));
  ok("old password no longer works", (await call("POST", "/api/auth/login", { identifier: ph, password: "oldpass1" })).s === 401);
  ok("old session signed out", (await call("GET", "/api/me", null, oldTok)).s === 401);
  const lg = await call("POST", "/api/auth/login", { identifier: ph, password: temp });
  ok("temp password logs in & flags mustChange", lg.s === 200 && lg.j.user.mustChange === true);
  ok("change: wrong current rejected", (await call("POST", "/api/auth/change-password", { current: "wrong", next: "newpass1" }, lg.j.token)).s === 401);
  ok("change: too short rejected", (await call("POST", "/api/auth/change-password", { current: temp, next: "abc" }, lg.j.token)).s === 400);
  ok("change: same password rejected", (await call("POST", "/api/auth/change-password", { current: temp, next: temp }, lg.j.token)).s === 400);
  const ch = await call("POST", "/api/auth/change-password", { current: temp, next: "newpass1" }, lg.j.token);
  ok("change succeeds, flag cleared, new token", ch.s === 200 && ch.j.user.mustChange === false && !!ch.j.token);
  ok("temp session replaced", (await call("GET", "/api/me", null, lg.j.token)).s === 401);
  ok("new token works", (await call("GET", "/api/me", null, ch.j.token)).s === 200);
  ok("login with new password", (await call("POST", "/api/auth/login", { identifier: ph, password: "newpass1" })).s === 200);
  ok("temp password dead after change", (await call("POST", "/api/auth/login", { identifier: ph, password: temp })).s === 401);

  // ---- UI: admin resets, customer is forced to set a new password ----
  const mk = url => JSDOM.fromURL(BASE + url, { runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: new VirtualConsole(),
    beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, BASE), o); w.scrollTo = () => { }; w.confirm = () => true; } });
  const adm = await mk("/admin"); const ad = adm.window.document; await sleep(1000);
  const lf = ad.getElementById("login-form"); lf.querySelector("[name=password]").value = "adminpw";
  lf.dispatchEvent(new adm.window.Event("submit", { bubbles: true, cancelable: true })); await sleep(1500);
  ad.querySelector("[data-tab=customers]").click(); await sleep(300);
  const btn = [...ad.querySelectorAll("[data-reset]")].find(b => b.dataset.name === "Forgot Pw");
  ok("admin sees Reset password button", !!btn);
  btn.click(); await sleep(1000);
  const shown = ad.getElementById("reset-result").textContent;
  const code = ad.querySelector("#reset-result code"); const t2 = code && code.textContent;
  ok("admin UI shows temporary password once", /^[A-Za-z0-9]{8}$/.test(t2 || "") && ad.getElementById("reset-result").style.display === "block", shown);
  adm.window.close();

  const cu = await mk("/"); const w = cu.window, d = w.document; await sleep(1200);
  w.location.hash = "login"; await sleep(300);
  const f = d.getElementById("login-form"); f.querySelector("[name=identifier]").value = ph; f.querySelector("[name=password]").value = t2;
  f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await sleep(1500);
  const pf = d.getElementById("pw-form");
  ok("customer is forced to set a new password", !!pf && !d.getElementById("close-modal-btn"));
  pf.querySelector("[name=current]").value = t2; pf.querySelector("[name=next]").value = "brandnew1"; pf.querySelector("[name=confirm]").value = "different";
  pf.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await sleep(500);
  ok("mismatched confirmation blocked", !!d.getElementById("pw-form"));
  pf.querySelector("[name=confirm]").value = "brandnew1";
  pf.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await sleep(1200);
  ok("password saved, dialog closed", !d.getElementById("pw-form"));
  w.location.hash = "account"; await sleep(500);
  ok("Account page has Change Password button", !!d.getElementById("change-pw-btn"));
  w.close();
  ok("new password works after UI flow", (await call("POST", "/api/auth/login", { identifier: ph, password: "brandnew1" })).s === 200);

  console.log(`Reset tests: ${pass} passed, ${fail} failed`);
  return fail;
};
