// `npm test`: starts mock Razorpay/Twilio + the real server (fresh temp DB), runs API and browser-flow tests.
const { spawn } = require("child_process");
const path = require("path");
const os = require("os");
const fs = require("fs");
const startMocks = require("./mock-apis");

const PORT = 3470, MOCK = 3471, RZP_SECRET = "test_secret";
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
      ADMIN_PASSWORD: "adminpw"
    },
    stdio: ["ignore", "inherit", "inherit"]
  });
  await new Promise(r => setTimeout(r, 1500));
  let failures = 0;
  try {
    failures += await require("./api.test")(`http://localhost:${PORT}`);
    failures += await require("./e2e.test")(`http://localhost:${PORT}`, RZP_SECRET);
    failures += await require("./admin.test")(`http://localhost:${PORT}`);
  } catch (e) { console.error(e); failures++; }
  server.kill(); mock.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(failures ? `\nFAILED (${failures})` : "\nALL TESTS PASSED");
  process.exit(failures ? 1 : 0);
})();
