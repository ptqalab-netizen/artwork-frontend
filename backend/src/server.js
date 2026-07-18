// ============================================================================
// server.js — HTTP API
// ============================================================================
// Route map (mirrors what the React app does):
//
//   POST /api/auth/staff          { name, department }        -> { token, user }
//   POST /api/auth/admin          { name?, password }         -> { token, user }
//
//   GET  /api/items?type&status&q                             (auth) board data
//   GET  /api/items/:id                                       (auth) one item
//   POST /api/items/:id/checkout  { version, process }        (auth) borrow
//   POST /api/items/:id/return    { version }                 (auth) return
//
//   GET  /api/returns?type&q                                  (admin) history
//   GET  /api/obsolete?type&q                                 (admin) archive
//   POST /api/items/:id/obsolete  { version }                 (admin) retire
//   POST /api/items               { stock_code, product, type }(admin) add one
//   POST /api/items/import        { type, rows: [...] }       (admin) bulk add
//
//   GET  /api/departments                                     (auth) dept list
//   GET  /api/health                                          (open) liveness
// ============================================================================
const express = require("express");
const cors = require("cors");
const db = require("./db");
const auth = require("./auth");
const inv = require("./inventory");

const app = express();

// CORS: in production set CORS_ORIGIN to your frontend URL(s), comma-separated.
// If unset, allow all (fine for local dev only).
const allowed = (process.env.CORS_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean);
app.use(cors(allowed.length ? {
  origin: (origin, cb) => cb(null, !origin || allowed.includes(origin)),
} : {}));
app.use(express.json({ limit: "2mb" }));

// tiny request logger for basic observability
app.use((req, _res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.path}`);
  next();
});

// wraps async/throwing handlers so thrown httpErr(status,msg) becomes a clean JSON error
const h = (fn) => (req, res) => {
  try {
    const out = fn(req, res);
    if (out !== undefined) res.json(out);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || "Server error" });
  }
};

// --- Auth ------------------------------------------------------------------
app.post("/api/auth/staff", h((req) => auth.loginStaff(req.body)));
app.post("/api/auth/admin", h((req) => auth.loginAdmin(req.body)));

// --- Reference data --------------------------------------------------------
app.get("/api/departments", auth.requireAuth, h(() =>
  db.prepare("SELECT id, name FROM departments WHERE active = 1 ORDER BY id").all()
));

// --- Board (all authenticated users) ---------------------------------------
app.get("/api/items", auth.requireAuth, h((req) =>
  inv.listItems({ type: req.query.type, status: req.query.status, q: req.query.q })
));
app.get("/api/items/:id", auth.requireAuth, h((req) => inv.getItem(Number(req.params.id))));

app.post("/api/items/:id/checkout", auth.requireAuth, h((req) =>
  inv.checkout(Number(req.params.id), req.body.version, req.user, req.body.process)
));
app.post("/api/items/:id/return", auth.requireAuth, h((req) =>
  inv.returnItem(Number(req.params.id), req.body.version, req.user)
));

// --- Admin-only ------------------------------------------------------------
app.get("/api/returns", auth.requireAuth, auth.requireAdmin, h((req) =>
  inv.listReturns({ type: req.query.type, q: req.query.q })
));
app.get("/api/obsolete", auth.requireAuth, auth.requireAdmin, h((req) =>
  inv.listObsolete({ type: req.query.type, q: req.query.q })
));
app.post("/api/items/:id/obsolete", auth.requireAuth, auth.requireAdmin, h((req) =>
  inv.obsolete(Number(req.params.id), req.body.version, req.user)
));
app.post("/api/items", auth.requireAuth, auth.requireAdmin, h((req) =>
  inv.addItem(req.body, req.user)
));
app.post("/api/items/import", auth.requireAuth, auth.requireAdmin, h((req) =>
  inv.importItems(req.body.rows || [], req.body.type, req.user)
));

// --- Health ----------------------------------------------------------------
app.get("/api/health", (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));

const PORT = process.env.PORT || 4000;
if (require.main === module) {
  app.listen(PORT, () => console.log(`API listening on http://localhost:${PORT}`));
}

module.exports = app; // exported for tests
