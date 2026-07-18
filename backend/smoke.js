// Spins the real Express app on an ephemeral port and exercises the HTTP layer:
// login, authorized read, and a server-side authorization denial.
const http = require("http");
const fs = require("fs");
const path = require("path");

const TDB = path.join(__dirname, "smoke.sqlite");
for (const f of [TDB, TDB + "-wal", TDB + "-shm"]) if (fs.existsSync(f)) fs.unlinkSync(f);
process.env.DB_PATH = TDB;
process.env.ADMIN_SEED_PASSWORD = "admin123";

const app = require("./src/server");
const server = app.listen(0, async () => {
  const port = server.address().port;
  const call = (method, p, body, token) => new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: "localhost", port, path: p, method, headers: {
      "Content-Type": "application/json",
      ...(data ? { "Content-Length": Buffer.byteLength(data) } : {}),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    }}, (res) => {
      let b = ""; res.on("data", (c) => b += c);
      res.on("end", () => resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null }));
    });
    if (data) req.write(data);
    req.end();
  });

  const line = (ok, msg) => console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`);

  const health = await call("GET", "/api/health");
  line(health.body.ok === true, "health check");

  const staff = await call("POST", "/api/auth/staff", { name: "Lim", department: "Printing" });
  line(staff.status === 200 && staff.body.token && staff.body.user.isAdmin === false, "staff login (no password)");

  const board = await call("GET", "/api/items?type=artwork", null, staff.body.token);
  line(board.status === 200 && Array.isArray(board.body) && board.body.length > 0, `board load (${board.body.length} artwork items)`);

  const denied = await call("GET", "/api/obsolete", null, staff.body.token);
  line(denied.status === 403, "staff BLOCKED from admin-only endpoint (403)");

  const noauth = await call("GET", "/api/items");
  line(noauth.status === 401, "unauthenticated request rejected (401)");

  const admin = await call("POST", "/api/auth/admin", { password: "admin123" });
  line(admin.status === 200 && admin.body.user.isAdmin === true, "admin login (correct password)");

  const badAdmin = await call("POST", "/api/auth/admin", { password: "nope" });
  line(badAdmin.status === 401, "admin login rejected (wrong password)");

  // full lifecycle: checkout -> return -> obsolete
  const avail = board.body.find((i) => i.status === "available");
  const co = await call("POST", `/api/items/${avail.id}/checkout`, { version: avail.version, process: "Printing" }, staff.body.token);
  line(co.status === 200 && co.body.status === "on_loan", "checkout via API");

  const stale = await call("POST", `/api/items/${avail.id}/return`, { version: avail.version }, staff.body.token);
  line(stale.status === 409, "stale version rejected (409 optimistic concurrency)");

  const ret = await call("POST", `/api/items/${avail.id}/return`, { version: co.body.version }, staff.body.token);
  line(ret.status === 200 && ret.body.status === "available", "return via API");

  const obs = await call("POST", `/api/items/${avail.id}/obsolete`, { version: ret.body.version }, admin.body.token);
  line(obs.status === 200 && obs.body.status === "obsolete", "admin obsolete via API");

  const returns = await call("GET", "/api/returns?type=artwork", null, admin.body.token);
  line(returns.status === 200 && returns.body.length >= 1, `returns history populated (${returns.body.length})`);

  server.close();
  for (const f of [TDB, TDB + "-wal", TDB + "-shm"]) if (fs.existsSync(f)) fs.unlinkSync(f);
});
