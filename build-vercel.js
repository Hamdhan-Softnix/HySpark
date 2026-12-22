// Builds .vercel/output (Vercel Build Output API v3): static frontend + one Node function for /api.
const fs = require("fs"), path = require("path");
const out = path.join(__dirname, ".vercel", "output");
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(__dirname, "frontend"), path.join(out, "static"), { recursive: true });
fs.cpSync(path.join(__dirname, "owner"), path.join(out, "static", "owner"), { recursive: true });
fs.rmSync(path.join(out, "static", "admin.html"), { force: true });
fs.rmSync(path.join(out, "static", "admin.js"), { force: true });
const fn = path.join(out, "functions", "api", "index.func");
fs.mkdirSync(path.join(fn, "backend"), { recursive: true });
for (const f of ["server.js", "store.js", "catalog.js", "sms.js", "messages.js", "products.js"]) fs.copyFileSync(path.join(__dirname, "backend", f), path.join(fn, "backend", f));
fs.copyFileSync(path.join(__dirname, "frontend", "js", "data.js"), path.join(fn, "backend", "data.js")); // catalogue for server-side pricing
fs.writeFileSync(path.join(fn, "index.js"), 'module.exports = require("./backend/server.js");\n');
fs.writeFileSync(path.join(fn, ".vc-config.json"), JSON.stringify({ runtime: "nodejs22.x", handler: "index.js", launcherType: "Nodejs" }));
fs.writeFileSync(path.join(out, "config.json"), JSON.stringify({
  version: 3,
  routes: [
    { src: "/api/(.*)", dest: "/api/index" },
    { src: "/admin", status: 302, headers: { Location: "/owner/" } },
    { src: "/owner", status: 302, headers: { Location: "/owner/" } },
    { src: "/owner/", dest: "/owner/index.html" }
  ]
}));
console.log("built", out);
