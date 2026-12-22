// SMS sender. Providers (first configured wins, or force with SMS_PROVIDER=fast2sms|twilio):
//   Fast2SMS : FAST2SMS_API_KEY            (optional FAST2SMS_ROUTE, default "q" = Quick SMS, no DLT needed)
//   Twilio   : TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + (TWILIO_FROM | TWILIO_MESSAGING_SID)
// send() never throws: it resolves {ok:boolean} so a failed SMS can never break an order.
const env = process.env;
const F2S_KEY = env.FAST2SMS_API_KEY || "";
const F2S_ROUTE = env.FAST2SMS_ROUTE || "q";
const F2S_BASE = env.FAST2SMS_BASE || "https://www.fast2sms.com";
const TW_SID = env.TWILIO_ACCOUNT_SID || "";
const TW_TOKEN = env.TWILIO_AUTH_TOKEN || "";
const TW_FROM = env.TWILIO_FROM || "";
const TW_SERVICE = env.TWILIO_MESSAGING_SID || "";
const TW_BASE = env.TWILIO_API_BASE || "https://api.twilio.com";

const twilioReady = !!(TW_SID && TW_TOKEN && (TW_FROM || TW_SERVICE));
const provider = env.SMS_PROVIDER === "twilio" && twilioReady ? "twilio"
  : env.SMS_PROVIDER === "fast2sms" && F2S_KEY ? "fast2sms"
    : F2S_KEY ? "fast2sms" : twilioReady ? "twilio" : null;

function withTimeout(ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, done: () => clearTimeout(t) };
}

async function send(phone10, text) {
  if (!provider) return { ok: false, skipped: true };
  const to = String(phone10 || "").replace(/\D/g, "").slice(-10);
  if (to.length !== 10) return { ok: false, error: "bad number" };
  const t = withTimeout(5000);
  try {
    if (provider === "fast2sms") {
      const res = await fetch(F2S_BASE + "/dev/bulkV2", {
        method: "POST", signal: t.signal,
        headers: { authorization: F2S_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ route: F2S_ROUTE, message: text, numbers: to, flash: 0 })
      });
      const data = await res.json().catch(() => ({}));
      const ok = res.ok && data.return === true;
      if (!ok) console.error("Fast2SMS failed:", data.message || res.status);
      return { ok };
    }
    const form = new URLSearchParams({ To: "+91" + to, Body: text });
    if (TW_SERVICE) form.set("MessagingServiceSid", TW_SERVICE); else form.set("From", TW_FROM);
    const res = await fetch(`${TW_BASE}/2010-04-01/Accounts/${TW_SID}/Messages.json`, {
      method: "POST", signal: t.signal,
      headers: { Authorization: "Basic " + Buffer.from(TW_SID + ":" + TW_TOKEN).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString()
    });
    if (!res.ok) console.error("Twilio SMS failed:", res.status);
    return { ok: res.ok };
  } catch (e) {
    console.error("SMS error:", e.name === "AbortError" ? "timeout" : e.message);
    return { ok: false };
  } finally { t.done(); }
}

module.exports = { enabled: !!provider, provider, send };
