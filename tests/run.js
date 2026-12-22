// `npm test`: starts mock Razorpay/Twilio + the real server (fresh temp DB), runs API and browser-flow tests.
const { spawn } = require("child_process");
const path = require("path");
const os = require("os");
const fs = require("fs");
const startMocks = require("./mock-apis");

const PORT = 3470, PORT_B = 3472, MOCK = 3471, RZP_SECRET = "test_secret";
(async () => {
  const mock = await startMocks(MOCK);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hyspark-test-"));
  const server = spawn(process.execPath, [path.join(__dirname, "..", "backend", "server.js")], {
    env: {
      ...process.env, PORT, DATA_DIR: dataDir,
      UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "", KV_REST_API_URL: "", KV_REST_API_TOKEN: "",
      RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: RZP_SECRET, RAZORPAY_WEBHOOK_SECRET: "whsec",
      RAZORPAY_API_BASE: `http://localhost:${MOCK}`,
      TWILIO_ACCOUNT_SID: "ACx", TWILIO_AUTH_TOKEN: "tok", TWILIO_VERIFY_SID: "VAx", TWILIO_VERIFY_BASE: `http://localhost:${MOCK}`,
      ADMIN_PASSWORD: "adminpw12", RATE_LIMIT: "1000",
      FAST2SMS_API_KEY: "f2s_key", FAST2SMS_BASE: `http://localhost:${MOCK}`, OWNER_PHONE: "9000011111"
    },
    stdio: ["ignore", "inherit", "inherit"]
  });
  // server B: Fast2SMS only (no Twilio Verify) => server-generated OTP path
  const dataDirB = fs.mkdtempSync(path.join(os.tmpdir(), "hyspark-test-b-"));
  const serverB = spawn(process.execPath, [path.join(__dirname, "..", "backend", "server.js")], {
    env: { ...process.env, PORT: PORT_B, DATA_DIR: dataDirB, UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "", KV_REST_API_URL: "", KV_REST_API_TOKEN: "",
      TWILIO_ACCOUNT_SID: "", TWILIO_AUTH_TOKEN: "", TWILIO_VERIFY_SID: "", FAST2SMS_API_KEY: "f2s_key", FAST2SMS_BASE: `http://localhost:${MOCK}` },
    stdio: ["ignore", "inherit", "inherit"]
  });
  await new Promise(r => setTimeout(r, 1800));
  let failures = 0;
  try {
    failures += await require("./api.test")(`http://localhost:${PORT}`);
    failures += await require("./e2e.test")(`http://localhost:${PORT}`, RZP_SECRET);
    failures += await require("./admin.test")(`http://localhost:${PORT}`);
    failures += await require("./erp.test")(`http://localhost:${PORT}`);
    failures += await require("./reset.test")(`http://localhost:${PORT}`);
    failures += await require("./sms.test")(`http://localhost:${PORT}`, `http://localhost:${PORT_B}`, `http://localhost:${MOCK}`);
  } catch (e) { console.error(e); failures++; }
  server.kill(); serverB.kill(); mock.close();
  fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(dataDirB, { recursive: true, force: true });
  console.log(failures ? `\nFAILED (${failures})` : "\nALL TESTS PASSED");
  process.exit(failures ? 1 : 0);
})();
