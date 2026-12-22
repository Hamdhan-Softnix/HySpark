// Local stand-ins for Razorpay (orders API) and Twilio Verify, used only by tests.
const http = require("http");
module.exports = function startMocks(port) {
  let n = 0; const codes = {}; const log = [];
  const server = http.createServer((q, r) => {
    let b = ""; q.on("data", c => b += c); q.on("end", () => {
      r.setHeader("content-type", "application/json");
      if (q.url === "/_log") return r.end(JSON.stringify(log));
      if (q.url === "/_reset") { log.length = 0; return r.end("{}"); }
      if (q.url === "/dev/bulkV2") {
        if (q.headers.authorization !== "f2s_key") { r.statusCode = 401; return r.end(JSON.stringify({ return: false, message: "bad key" })); }
        const j = JSON.parse(b); log.push({ to: j.numbers, text: j.message }); return r.end(JSON.stringify({ return: true }));
      }
      if (q.url === "/v1/orders") {
        if (!(q.headers.authorization || "").startsWith("Basic ")) { r.statusCode = 401; return r.end("{}"); }
        const j = JSON.parse(b); return r.end(JSON.stringify({ id: "order_mock" + (++n), amount: j.amount, receipt: j.receipt }));
      }
      if (q.url.endsWith("/Verifications")) { codes[new URLSearchParams(b).get("To")] = "123456"; return r.end(JSON.stringify({ status: "pending" })); }
      if (q.url.endsWith("/VerificationCheck")) {
        const p = new URLSearchParams(b);
        return r.end(JSON.stringify({ status: codes[p.get("To")] === p.get("Code") ? "approved" : "pending" }));
      }
      r.statusCode = 404; r.end("{}");
    });
  });
  return new Promise(res => server.listen(port, () => res(server)));
};
