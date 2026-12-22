// Local stand-ins for Razorpay (orders API) and Twilio Verify, used only by tests.
const http = require("http");
module.exports = function startMocks(port) {
  let n = 0; const codes = {};
  const server = http.createServer((q, r) => {
    let b = ""; q.on("data", c => b += c); q.on("end", () => {
      r.setHeader("content-type", "application/json");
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
