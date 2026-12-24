// Owner ERP API tests: products, stock, POS, settings, password change, service slots.
module.exports = async function run(BASE) {
  let pass = 0, fail = 0;
  const ok = (n, c, x = "") => { console.log((c ? "PASS " : "FAIL ") + "erp: " + n + (c ? "" : " — " + x)); c ? pass++ : fail++; };
  const call = async (m, p, body, tok) => {
    const r = await fetch(BASE + p, { method: m, headers: { "Content-Type": "application/json", ...(tok ? { Authorization: "Bearer " + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch { } return { s: r.status, j };
  };
  const A = (await call("POST", "/api/admin/login", { password: "adminpw12" })).j.token;
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

  ok("products need admin", (await call("GET", "/api/admin/products")).s === 401);
  const pub0 = await call("GET", "/api/products");
  ok("public catalogue served", pub0.s === 200 && pub0.j.products.length > 5);
  ok("add product validates", (await call("POST", "/api/admin/products", { name: "X" }, A)).s === 400);
  const np = await call("POST", "/api/admin/products", { name: "Test Charger 25W", brand: "Testco", category: "Charger", price: 799, stock: 2, subtitle: "Fast", image: "/assets/placeholder.svg" }, A);
  const id = np.j.product && np.j.product.id;
  ok("product created", np.s === 201 && !!id, JSON.stringify(np.j));
  ok("new product visible publicly", (await call("GET", "/api/products")).j.products.some(p => p.id === id));
  const up = await call("POST", `/api/admin/products/${id}/image`, { dataUrl: png }, A);
  ok("image upload", up.s === 200 && up.j.product.imageHome.startsWith("/api/product-image/"));
  const im = await fetch(BASE + up.j.product.imageHome); ok("image served", im.status === 200 && im.headers.get("content-type").includes("image/png"));
  ok("bad image rejected", (await call("POST", `/api/admin/products/${id}/image`, { dataUrl: "data:text/html;base64,AAAA" }, A)).s === 400);

  const su = await call("POST", "/api/auth/signup", { name: "Erp Buyer", phone: "9" + String(Date.now() + 91).slice(-9), password: "secret1" });
  const order = (qty) => call("POST", "/api/orders", { items: [{ key: `${id}|Standard|Standard`, qty }], paymentMethod: "store" }, su.j.token);
  const ed = await call("PUT", `/api/admin/products/${id}`, { price: 900 }, A);
  ok("price edit", ed.j.product.price === 900);
  const o1 = await order(1);
  const adminO = (await call("GET", "/api/admin/orders", null, A)).j.orders.find(o => o.id === o1.j.order.ref);
  ok("checkout uses DB price", o1.s === 201 && adminO && adminO.items[0].price === 900, JSON.stringify(o1.j));
  const o2 = await order(5);
  ok("oversell blocked (409)", o2.s === 409, JSON.stringify(o2.j));
  const sale = await call("POST", "/api/admin/sales", { items: [{ productId: id, qty: 1, unitPrice: 850 }], customerName: "Walk In", payMode: "UPI", discount: 50 }, A);
  ok("POS sale recorded", sale.s === 201 && sale.j.order.total === 800 && sale.j.order.status === "Delivered", JSON.stringify(sale.j));
  ok("stock now zero", (await call("GET", "/api/admin/products", null, A)).j.products.find(p => p.id === id).stock === 0);
  ok("POS blocked when out of stock", (await call("POST", "/api/admin/sales", { items: [{ productId: id, qty: 1 }] }, A)).s === 409);
  await call("PATCH", `/api/admin/orders/${o1.j.order.ref}`, { status: "Cancelled", notify: false }, A);
  ok("cancel returns stock", (await call("GET", "/api/admin/products", null, A)).j.products.find(p => p.id === id).stock === 1);
  const sm = (await call("GET", "/api/admin/summary", null, A)).j;
  ok("summary has sales & stock KPIs", sm.salesToday >= 800 && typeof sm.lowStock === "number");
  ok("delete product", (await call("DELETE", `/api/admin/products/${id}`, null, A)).s === 200 && !(await call("GET", "/api/products")).j.products.some(p => p.id === id));

  // deals
  ok("deals need admin", (await call("GET", "/api/admin/deals")).s === 401);
  const pubP = (await call("GET", "/api/products")).j.products[0];
  ok("deal validation", (await call("POST", "/api/admin/deals", { productId: pubP.id, dealPrice: 500, oldPrice: 100 }, A)).s === 400);
  const dl = await call("POST", "/api/admin/deals", { productId: pubP.id, dealPrice: 1234, oldPrice: pubP.price + 1000, type: "Bank Offer" }, A);
  const did = dl.j.deal && dl.j.deal.id;
  ok("deal created & public", dl.s === 201 && (await call("GET", "/api/deals")).j.deals.some(d => d.id === did));
  const dord = await call("POST", "/api/orders", { items: [{ key: "deal|" + did, qty: 1 }], paymentMethod: "store" }, su.j.token);
  const dadm = dord.j.order && (await call("GET", "/api/admin/orders", null, A)).j.orders.find(o => o.id === dord.j.order.ref);
  ok("deal price used at checkout", dord.s === 201 && dadm.items[0].price === 1234, JSON.stringify(dord.j));
  await call("PUT", "/api/admin/deals/" + did, { active: false }, A);
  ok("hidden deal not public / not orderable", !(await call("GET", "/api/deals")).j.deals.some(d => d.id === did) && (await call("POST", "/api/orders", { items: [{ key: "deal|" + did, qty: 1 }], paymentMethod: "store" }, su.j.token)).s === 400);
  ok("deal removed", (await call("DELETE", "/api/admin/deals/" + did, null, A)).s === 200);

  // parties / purchases / expenses
  ok("parties need admin", (await call("GET", "/api/admin/parties")).s === 401);
  ok("party name required", (await call("POST", "/api/admin/parties", { name: "" }, A)).s === 400);
  const pa = await call("POST", "/api/admin/parties", { name: "Test Supplier", phone: "9876501234", gstin: "33aaaaa0000a1z5" }, A);
  const paid0 = pa.j.party && pa.j.party.id; ok("party created", pa.s === 201 && pa.j.party.gstin === "33AAAAA0000A1Z5");
  const stockBefore = (await call("GET", "/api/admin/products", null, A)).j.products[0];
  const pu = await call("POST", "/api/admin/purchases", { partyId: paid0, invoiceNo: "INV-1", items: [{ productId: stockBefore.id, qty: 5, cost: 100 }], paid: 200, payMode: "Cash" }, A);
  ok("purchase saved, partial", pu.s === 201 && pu.j.purchase.total === 500 && pu.j.purchase.status === "Partial", JSON.stringify(pu.j));
  ok("purchase increases stock", (await call("GET", "/api/admin/products", null, A)).j.products[0].stock === stockBefore.stock + 5);
  ok("purchase bad product rejected", (await call("POST", "/api/admin/purchases", { partyId: paid0, items: [{ productId: "nope", qty: 1, cost: 5 }] }, A)).s === 400);
  ok("pay over due is capped", (await call("POST", `/api/admin/purchases/${pu.j.purchase.id}/pay`, { amount: 9999 }, A)).j.purchase.status === "Paid");
  const pl = (await call("GET", "/api/admin/parties", null, A)).j.parties.find(p => p.id === paid0);
  ok("party ledger", pl.billed === 500 && pl.paid === 500 && pl.due === 0);
  ok("party with bills cannot be removed", (await call("DELETE", "/api/admin/parties/" + paid0, null, A)).s === 409);
  await call("DELETE", "/api/admin/purchases/" + pu.j.purchase.id, null, A);
  ok("cancelled purchase removes stock", (await call("GET", "/api/admin/products", null, A)).j.products[0].stock === stockBefore.stock);
  ok("expense validation", (await call("POST", "/api/admin/expenses", { amount: 0, category: "Rent" }, A)).s === 400);
  const ex = await call("POST", "/api/admin/expenses", { amount: 1500, category: "Rent", note: "Shop rent" }, A);
  ok("expense added", ex.s === 201);
  const sm2 = (await call("GET", "/api/admin/summary", null, A)).j;
  ok("summary has expenses/payables", sm2.expensesTotal >= 1500 && sm2.payables === 0);
  const exS = async () => (await call("GET", "/api/admin/summary", null, A)).j;
  const exBase = await exS();
  const exP = await call("POST", "/api/admin/expenses", { amount: 700, category: "Transport", status: "Pending" }, A);
  ok("pending expense created unpaid", exP.j.expense.status === "Pending" && exP.j.expense.paid === false);
  const exS1 = await exS();
  ok("pending not counted", exS1.expensesTotal === exBase.expensesTotal && exS1.payables === exBase.payables);
  ok("cannot pay pending", (await call("PATCH", "/api/admin/expenses/" + exP.j.expense.id, { paid: true }, A)).s === 409);
  ok("bad status rejected", (await call("PATCH", "/api/admin/expenses/" + exP.j.expense.id, { status: "Zzz" }, A)).s === 400);
  ok("approve", (await call("PATCH", "/api/admin/expenses/" + exP.j.expense.id, { status: "Approved" }, A)).j.expense.status === "Approved");
  const exS2 = await exS();
  ok("approved counted + unpaid in payables", exS2.expensesTotal === exBase.expensesTotal + 700 && exS2.payables === exBase.payables + 700);
  const exD = await call("PATCH", "/api/admin/expenses/" + exP.j.expense.id, { paid: true, payMode: "UPI" }, A);
  ok("mark paid", exD.j.expense.paid === true && exD.j.expense.payMode === "UPI" && !!exD.j.expense.paidDate);
  ok("paid leaves payables", (await exS()).payables === exBase.payables);
  ok("reject clears paid", (await call("PATCH", "/api/admin/expenses/" + exP.j.expense.id, { status: "Rejected" }, A)).j.expense.paid === false && (await exS()).expensesTotal === exBase.expensesTotal);
  const exU = await call("POST", "/api/admin/expenses", { amount: 300, category: "Rent", paid: false }, A);
  ok("unpaid approved expense", exU.j.expense.status === "Approved" && exU.j.expense.paid === false && (await exS()).payables === exBase.payables + 300);
  await call("DELETE", "/api/admin/expenses/" + exU.j.expense.id, null, A); await call("DELETE", "/api/admin/expenses/" + exP.j.expense.id, null, A);
  ok("expense removed", (await call("DELETE", "/api/admin/expenses/" + ex.j.expense.id, null, A)).s === 200);

  // cost price survives edits that don't mention it
  const cp = (await call("POST", "/api/admin/products", { name: "Cost Test", brand: "T", category: "Cable", price: 300, cost: 120, image: "/assets/placeholder.svg" }, A)).j.product;
  ok("cost stored", cp.cost === 120);
  ok("cost kept on price edit", (await call("PUT", "/api/admin/products/" + cp.id, { price: 350 }, A)).j.product.cost === 120);
  await call("DELETE", "/api/admin/products/" + cp.id, null, A);

  // HR & payroll
  ok("hr needs admin", (await call("GET", "/api/admin/hr")).s === 401);
  ok("employee needs name+salary", (await call("POST", "/api/admin/employees", { name: "X" }, A)).s === 400);
  const em = await call("POST", "/api/admin/employees", { name: "Ravi", role: "Sales", salary: 30000, phone: "9876543210", joinDate: "2026-01-01" }, A);
  const eid = em.j.employee && em.j.employee.id; ok("employee created", em.s === 201 && !!eid);
  const mo = "2026-03";
  const mark = (date, v) => call("PUT", "/api/admin/attendance", { date, marks: { [eid]: v } }, A);
  ok("attendance bad status rejected", (await mark("2026-03-01", "Holiday")).s === 400);
  ok("future attendance rejected", (await mark("2099-01-01", "Present")).s === 400);
  for (let d = 1; d <= 20; d++) await mark(`${mo}-${String(d).padStart(2, "0")}`, "Present");
  await mark("2026-03-21", "Half"); await mark("2026-03-22", "Leave"); await mark("2026-03-23", "Absent");
  const hr = (await call("GET", "/api/admin/hr?month=" + mo, null, A)).j;
  const row = hr.payroll.find(r => r.empId === eid);
  ok("payroll maths (21.5 of 31 days)", row.payable === 21.5, JSON.stringify(row));
  ok("gross = salary/days x payable", row.gross === Math.round(30000 / 31 * 21.5), JSON.stringify(row));
  const av = await call("POST", "/api/admin/advances", { empId: eid, amount: 2000, date: "2026-03-10", payMode: "Cash" }, A);
  ok("advance saved", av.s === 201);
  const row2 = (await call("GET", "/api/admin/hr?month=" + mo, null, A)).j.payroll.find(r => r.empId === eid);
  ok("advance deducted from net", row2.advances === 2000 && row2.net === row2.gross - 2000);
  const pay = await call("POST", "/api/admin/payroll/pay", { empId: eid, month: mo, payMode: "UPI" }, A);
  ok("salary paid", pay.s === 201 && pay.j.payment.net === row2.net, JSON.stringify(pay.j));
  ok("double payment blocked", (await call("POST", "/api/admin/payroll/pay", { empId: eid, month: mo }, A)).s === 409);
  ok("advance blocked after payment", (await call("POST", "/api/admin/advances", { empId: eid, amount: 100, date: "2026-03-12" }, A)).s === 409);
  const exps = (await call("GET", "/api/admin/expenses", null, A)).j.expenses;
  ok("salary + advance appear in expenses", exps.some(x => x.category === "Salary" && x.amount === row2.net) && exps.some(x => x.note === "Advance - Ravi"));
  ok("employee with payments cannot be deleted", (await call("DELETE", "/api/admin/employees/" + eid, null, A)).s === 409);
  ok("undo payment", (await call("DELETE", "/api/admin/payroll/" + pay.j.payment.id, null, A)).s === 200);
  ok("undo removes expense", !(await call("GET", "/api/admin/expenses", null, A)).j.expenses.some(x => x.note === "Salary 2026-03 - Ravi"));
  const adv2 = (await call("GET", "/api/admin/hr?month=" + mo, null, A)).j.advances[0];
  ok("advance removable", (await call("DELETE", "/api/admin/advances/" + adv2.id, null, A)).s === 200);
  ok("employee deletable now", (await call("DELETE", "/api/admin/employees/" + eid, null, A)).s === 200);

  // attendance & leave management
  ok("leaves need admin", (await call("GET", "/api/admin/leaves")).s === 401);
  const le = (await call("POST", "/api/admin/employees", { name: "Leave Tester", salary: 20000 }, A)).j.employee;
  const lvBody = (o) => ({ empId: le.id, type: "Casual", from: "2026-05-04", to: "2026-05-06", reason: "Family function", ...o });
  ok("leave needs valid dates", (await call("POST", "/api/admin/leaves", lvBody({ to: "2026-05-01" }), A)).s === 400);
  ok("leave needs valid type", (await call("POST", "/api/admin/leaves", lvBody({ type: "Holiday" }), A)).s === 400);
  const l1 = await call("POST", "/api/admin/leaves", lvBody({}), A);
  ok("leave request created pending", l1.s === 201 && l1.j.leave.status === "Pending" && l1.j.leave.days === 3, JSON.stringify(l1.j));
  ok("overlapping leave blocked", (await call("POST", "/api/admin/leaves", lvBody({ from: "2026-05-06", to: "2026-05-08" }), A)).s === 409);
  const ap = await call("PATCH", "/api/admin/leaves/" + l1.j.leave.id, { status: "Approved" }, A);
  ok("leave approved", ap.s === 200 && ap.j.leave.status === "Approved");
  const att1 = (await call("GET", "/api/admin/hr?month=2026-05", null, A)).j.attendance;
  ok("approved leave marks attendance as Leave", ["2026-05-04", "2026-05-05", "2026-05-06"].every(d => (att1[d] || {})[le.id] === "Leave"));
  const bal = (await call("GET", "/api/admin/leaves?year=2026", null, A)).j.balances.find(b => b.empId === le.id);
  ok("balance reflects used days", bal.Casual.used === 3 && bal.Casual.left === 9, JSON.stringify(bal));
  await call("PUT", "/api/admin/leave-policy", { Casual: 4, Sick: 6 }, A);
  const big = await call("POST", "/api/admin/leaves", lvBody({ from: "2026-06-01", to: "2026-06-03", approve: true }), A);
  ok("cannot approve beyond balance", big.s === 409 && /Not enough/.test(big.j.error), JSON.stringify(big.j));
  const un = await call("POST", "/api/admin/leaves", lvBody({ type: "Unpaid", from: "2026-06-01", to: "2026-06-02", approve: true }), A);
  ok("unpaid leave marks absent", un.s === 201 && (await call("GET", "/api/admin/hr?month=2026-06", null, A)).j.attendance["2026-06-01"][le.id] === "Absent");
  ok("reject approved leave reverts attendance", (await call("PATCH", "/api/admin/leaves/" + l1.j.leave.id, { status: "Rejected" }, A)).s === 200 && !((await call("GET", "/api/admin/hr?month=2026-05", null, A)).j.attendance["2026-05-04"] || {})[le.id]);
  ok("delete leave", (await call("DELETE", "/api/admin/leaves/" + un.j.leave.id, null, A)).s === 200 && !((await call("GET", "/api/admin/hr?month=2026-06", null, A)).j.attendance["2026-06-01"] || {})[le.id]);
  await call("PUT", "/api/admin/leave-policy", { Casual: 12, Sick: 6 }, A);
  await call("DELETE", "/api/admin/leaves/" + l1.j.leave.id, null, A);
  await call("DELETE", "/api/admin/employees/" + le.id, null, A);

  // late status + shifts
  const le2 = (await call("POST", "/api/admin/employees", { name: "Shift Tester", salary: 31000 }, A)).j.employee;
  await call("PUT", "/api/admin/attendance", { date: "2026-02-02", marks: { [le2.id]: "Late" } }, A);
  await call("PUT", "/api/admin/attendance", { date: "2026-02-03", marks: { [le2.id]: "Present" } }, A);
  const lrow = (await call("GET", "/api/admin/hr?month=2026-02", null, A)).j.payroll.find(r => r.empId === le2.id);
  ok("late counts as a paid present day", lrow.present === 2 && lrow.late === 1 && lrow.payable === 2, JSON.stringify(lrow));
  const sh0 = (await call("GET", "/api/admin/shifts", null, A)).j;
  ok("default shifts provided", sh0.shifts.length >= 2);
  ok("shift needs valid times", (await call("PUT", "/api/admin/shifts", { shifts: [{ name: "X", start: "9am", end: "17:00" }], roster: {} }, A)).s === 400);
  ok("duplicate shift names rejected", (await call("PUT", "/api/admin/shifts", { shifts: [{ name: "A", start: "09:00", end: "17:00" }, { name: "a", start: "10:00", end: "18:00" }], roster: {} }, A)).s === 400);
  ok("roster unknown shift rejected", (await call("PUT", "/api/admin/shifts", { shifts: sh0.shifts, roster: { [le2.id]: { 1: "Nope" } } }, A)).s === 400);
  const shs = await call("PUT", "/api/admin/shifts", { shifts: sh0.shifts, roster: { [le2.id]: { 1: sh0.shifts[0].name, 0: "" } } }, A);
  ok("shifts and roster saved", shs.s === 200 && (await call("GET", "/api/admin/shifts", null, A)).j.roster[le2.id][1] === sh0.shifts[0].name);
  await call("DELETE", "/api/admin/employees/" + le2.id, null, A);

  // settings + service slots
  const st = await call("PUT", "/api/admin/settings", { slotCapacity: 1, gstin: "33abcde1234f1z5" }, A);
  ok("settings saved", st.s === 200 && st.j.settings.slotCapacity === 1 && st.j.settings.gstin === "33ABCDE1234F1Z5");
  const tm = new Date(Date.now() + 864e5 * 40).toISOString().slice(0, 10), slot = st.j.settings.slots[0];
  const book = b => call("POST", "/api/admin/tickets", { date: tm, slot, customerName: "Desk Cust", phone: "9876543210", brand: "Apple", serviceId: "screen", model: "iPhone 12", ...b }, A);
  const svc = (await call("GET", "/api/admin/tickets", null, A)).j;
  const sid = svc.services[0].id, br = svc.brands[0];
  const t1 = await book({ serviceId: sid, brand: br });
  ok("walk-in slot booked", t1.s === 201 && t1.j.ticket.slot === slot, JSON.stringify(t1.j));
  ok("slot full → 409", (await book({ serviceId: sid, brand: br })).s === 409);
  const board = (await call("GET", "/api/admin/slots?date=" + tm, null, A)).j;
  ok("slot board shows booking", board.slots.find(s => s.slot === slot).booked === 1);
  const ct = await call("POST", "/api/tickets", { serviceId: sid, brand: br, date: tm, slot }, su.j.token);
  ok("customer booking respects capacity", ct.s === 409, JSON.stringify(ct.j));
  await call("PUT", "/api/admin/settings", { slotCapacity: 4 }, A);
  // booking approval flow: Waiting -> Accepted -> In Progress -> Ready -> Completed, Rejected frees the slot
  ok("desk booking starts Accepted", t1.j.ticket.status === "Accepted");
  const wt = await call("POST", "/api/tickets", { serviceId: sid, brand: br, date: tm, slot }, su.j.token);
  ok("website booking starts Waiting", wt.s === 201 && wt.j.ticket.status === "Waiting", JSON.stringify(wt.j));
  const wref = wt.j.ticket.ref, tkt = async st => (await call("PATCH", "/api/admin/tickets/" + wref, { status: st }, A));
  ok("accept", (await tkt("Accepted")).j.ticket.status === "Accepted");
  ok("customer sees Accepted", (await call("GET", "/api/me", null, su.j.token)).j.tickets.some(t => t.ref === wref && t.status === "Accepted"));
  for (const st of ["In Progress", "Ready", "Completed"]) ok("status " + st, (await tkt(st)).s === 200);
  const wt2 = await call("POST", "/api/tickets", { serviceId: sid, brand: br }, su.j.token);
  // owner edits a booking: date, time, price, customer, job
  const tkTm2 = new Date(Date.now() + 864e5 * 41).toISOString().slice(0, 10), tkSlot2 = st.j.settings.slots[1];
  const tkEd = await call("PATCH", "/api/admin/tickets/" + wref, { date: tkTm2, slot: tkSlot2, price: 2222, customerName: "Edited Name", phone: "9123456780", title: "Redmi Note 7 — Screen", notes: "n1" }, A);
  ok("owner edits date/time/price/customer", tkEd.s === 200 && tkEd.j.ticket.date === tkTm2 && tkEd.j.ticket.slot === tkSlot2 && tkEd.j.ticket.price === 2222 && tkEd.j.ticket.customer.name === "Edited Name" && tkEd.j.ticket.customer.phone === "+91 91234 56780" && tkEd.j.ticket.title === "Redmi Note 7 — Screen" && tkEd.j.ticket.subtitle.includes(tkTm2), JSON.stringify(tkEd.j));
  ok("edit bad date rejected", (await call("PATCH", "/api/admin/tickets/" + wref, { date: "xx" }, A)).s === 400);
  ok("edit bad slot rejected", (await call("PATCH", "/api/admin/tickets/" + wref, { slot: "99:99 ZZ" }, A)).s === 400);
  ok("edit bad phone rejected", (await call("PATCH", "/api/admin/tickets/" + wref, { phone: "123" }, A)).s === 400);
  ok("customer sees new price", (await call("GET", "/api/me", null, su.j.token)).j.tickets.find(t => t.ref === wref).price === 2222);
  // temper / backcase need the customer's phone model
  const tk0 = { key: "9h-tempered-glass|Standard|Standard", qty: 1 };
  const tNo = await call("POST", "/api/orders", { items: [tk0], paymentMethod: "store" }, su.j.token);
  ok("temper without phone model rejected", tNo.s === 400 && /phone model/i.test(tNo.j.error || ""), JSON.stringify(tNo.j));
  const tYes = await call("POST", "/api/orders", { items: [{ ...tk0, key: tk0.key + "|Samsung Galaxy A14", phoneModel: "Samsung Galaxy A14" }], paymentMethod: "store" }, su.j.token);
  const tRec = tYes.s === 201 ? (await call("GET", "/api/admin/orders", null, A)).j.orders.find(o => o.id === tYes.j.order.ref) : null;
  ok("temper with phone model ordered", !!tRec && tRec.items[0].phoneModel === "Samsung Galaxy A14" && /Galaxy A14/.test(tRec.items[0].variant), JSON.stringify(tYes.j).slice(0, 300));
  // counter sale of a temper also needs the phone model
  ok("POS temper without model rejected", (await call("POST", "/api/admin/sales", { items: [{ productId: "9h-tempered-glass", qty: 1 }] }, A)).s === 400);
  const ps = await call("POST", "/api/admin/sales", { items: [{ productId: "9h-tempered-glass", qty: 1, phoneModel: "Redmi Note 7" }], customerName: "Walk In" }, A);
  ok("POS temper with model sold", ps.s === 201 && ps.j.order.items[0].phoneModel === "Redmi Note 7" && /Redmi Note 7/.test(ps.j.order.items[0].variant), JSON.stringify(ps.j).slice(0, 250));
  // owner-managed repair catalogue: services with types & prices, brands & models
  const rcg = (await call("GET", "/api/admin/repair-config", null, A)).j;
  const scr = rcg.repair.services.find(x => x.id === "screen");
  ok("repair config readable", rcg.repair.services.length >= 6 && scr.variants.length >= 3 && scr.variants.some(v => /AMOLED/i.test(v.name)) && rcg.repair.brands.Samsung.length > 10);
  ok("bad price rejected", (await call("PUT", "/api/admin/repair-config", { services: [{ name: "X", variants: [{ name: "a", price: -1 }] }], brands: { A: [] } }, A)).s === 400);
  ok("service without option rejected", (await call("PUT", "/api/admin/repair-config", { services: [{ name: "X", variants: [] }], brands: { A: [] } }, A)).s === 400);
  const cfgNew = { services: [...rcg.repair.services.map(x => x.id === "screen" ? { ...x, variants: x.variants.map(v => v.id === "amoled" ? { ...v, price: 3333 } : v) } : x), { name: "Speaker Repair", time: "1 hour", variants: [{ name: "Loud speaker", price: 450 }, { name: "Ear speaker", price: 350 }] }], brands: { ...rcg.repair.brands, Zebra: ["Zebra Z1"] } };
  const sv = await call("PUT", "/api/admin/repair-config", cfgNew, A);
  ok("repair config saved", sv.s === 200 && sv.j.repair.services.some(x => x.name === "Speaker Repair") && sv.j.repair.brands.Zebra.length === 1, JSON.stringify(sv.j).slice(0, 200));
  const pub = (await call("GET", "/api/config")).j.repair;
  const newSvc = pub.services.find(x => x.name === "Speaker Repair");
  ok("public config shows new service + brand", !!newSvc && !!pub.brands.Zebra);
  const qa = await call("POST", "/api/tickets", { serviceId: "screen", variantId: "amoled", brand: "Apple", model: "iPhone 12", quick: true }, su.j.token);
  const ql = await call("POST", "/api/tickets", { serviceId: "screen", variantId: "lcd", brand: "Samsung", model: "Galaxy A14", quick: true }, su.j.token);
  ok("AMOLED costs more (owner price)", qa.j.ticket.price === 3333 && ql.j.ticket.price < qa.j.ticket.price, JSON.stringify([qa.j, ql.j]));
  ok("ticket title has type + model", /Galaxy A14/.test(ql.j.ticket.title) && /LCD/i.test(ql.j.ticket.title), ql.j.ticket.title);
  const qn = await call("POST", "/api/tickets", { serviceId: newSvc.id, variantId: newSvc.variants[1].id, brand: "Zebra", model: "Z1 Max", quick: true }, su.j.token);
  ok("new service + brand bookable at owner price", qn.s === 201 && qn.j.ticket.price === 350, JSON.stringify(qn.j));
  await call("PUT", "/api/admin/repair-config", { reset: true }, A);
  ok("repair catalogue reset", !(await call("GET", "/api/config")).j.repair.services.some(x => x.name === "Speaker Repair"));
  ok("reject booking", (await call("PATCH", "/api/admin/tickets/" + wt2.j.ticket.ref, { status: "Rejected" }, A)).j.ticket.status === "Rejected");
  ok("rejected not active for customer", (await call("GET", "/api/me", null, su.j.token)).j.tickets.find(t => t.ref === wt2.j.ticket.ref).active === false);

  // owner password change
  const A2 = (await call("POST", "/api/admin/login", { password: "adminpw12" })).j.token;
  ok("wrong current pw rejected", (await call("POST", "/api/admin/password", { current: "nope", next: "ownerNew123" }, A)).s === 401);
  ok("short new pw rejected", (await call("POST", "/api/admin/password", { current: "adminpw12", next: "abc" }, A)).s === 400);
  const ch = await call("POST", "/api/admin/password", { current: "adminpw12", next: "ownerNew123" }, A);
  ok("owner password changed", ch.s === 200 && !!ch.j.token);
  ok("other owner session signed out", (await call("GET", "/api/admin/summary", null, A2)).s === 401);
  ok("new token works", (await call("GET", "/api/admin/summary", null, ch.j.token)).s === 200);
  ok("old password dead", (await call("POST", "/api/admin/login", { password: "adminpw12" })).s === 401);
  ok("new password logs in", (await call("POST", "/api/admin/login", { password: "ownerNew123" })).s === 200);
  // restore so later tests keep working
  const back = await call("POST", "/api/admin/password", { current: "ownerNew123", next: "adminpw12" }, ch.j.token);
  ok("password changed again", back.s === 200);
  console.log(`ERP tests: ${pass} passed, ${fail} failed`);
  return fail;
};
