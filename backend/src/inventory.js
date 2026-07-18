// ============================================================================
// inventory.js — the single source of truth for state transitions.
// ============================================================================
// Every rule that was previously scattered across the React client lives here,
// enforced once, on the server:
//   * check-out only from 'available'
//   * return only from 'on_loan'
//   * obsolete only from 'available', and never for mock-ups
//   * optimistic concurrency: writes carry the version the client last saw;
//     a mismatch means someone else changed it first -> 409 Conflict.
// ============================================================================
const db = require("./db");
const { httpErr } = require("./auth");

const now = () => new Date().toISOString();

// --- Reads -----------------------------------------------------------------

function listItems({ type, status, q } = {}) {
  let sql = "SELECT * FROM items WHERE status != 'obsolete'";
  const args = [];
  if (type) { sql += " AND type = ?"; args.push(type); }
  if (status) { sql += " AND status = ?"; args.push(status); }
  if (q) {
    sql += " AND (LOWER(stock_code) LIKE ? OR LOWER(product) LIKE ? OR LOWER(IFNULL(borrower_name,'')) LIKE ?)";
    const like = `%${q.toLowerCase()}%`;
    args.push(like, like, like);
  }
  sql += " ORDER BY stock_code";
  return db.prepare(sql).all(...args);
}

function getItem(id) {
  const item = db.prepare("SELECT * FROM items WHERE id = ?").get(id);
  if (!item) throw httpErr(404, "Item not found");
  return item;
}

function listObsolete({ type, q } = {}) {
  let sql = "SELECT * FROM items WHERE status = 'obsolete'";
  const args = [];
  if (type) { sql += " AND type = ?"; args.push(type); }
  if (q) {
    sql += " AND (LOWER(stock_code) LIKE ? OR LOWER(product) LIKE ?)";
    const like = `%${q.toLowerCase()}%`;
    args.push(like, like);
  }
  sql += " ORDER BY obsoleted_at DESC";
  return db.prepare(sql).all(...args);
}

// Returns History = the 'return' transactions, newest first.
function listReturns({ type, q } = {}) {
  let sql = "SELECT * FROM transactions WHERE action = 'return'";
  const args = [];
  if (type) { sql += " AND item_type = ?"; args.push(type); }
  if (q) {
    sql += " AND (LOWER(stock_code) LIKE ? OR LOWER(product) LIKE ? OR LOWER(actor_name) LIKE ?)";
    const like = `%${q.toLowerCase()}%`;
    args.push(like, like, like);
  }
  sql += " ORDER BY created_at DESC";
  return db.prepare(sql).all(...args);
}

// --- Helpers ---------------------------------------------------------------

// Guard optimistic concurrency: caller must pass the version it last saw.
function assertVersion(item, expectedVersion) {
  if (expectedVersion !== undefined && Number(expectedVersion) !== item.version) {
    throw httpErr(409, "This item was changed by someone else. Refresh and try again.");
  }
}

function logTx(item, action, actor, extra = {}) {
  db.prepare(`
    INSERT INTO transactions (item_id, stock_code, product, item_type, action, actor_name, actor_dept, checked_out_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(item.id, item.stock_code, item.product, item.type, action,
         actor.name, actor.dept || null, extra.checkedOutAt || null, now());
}

// --- Writes (each is a single transaction) ---------------------------------

// Check out: available -> on_loan. Borrower comes from the authenticated user.
const checkout = db.transaction((id, expectedVersion, actor, process) => {
  const item = getItem(id);
  assertVersion(item, expectedVersion);
  if (item.status !== "available") throw httpErr(409, "Item is not available for check-out");
  const ts = now();
  db.prepare(`
    UPDATE items SET status='on_loan', borrower_name=?, borrower_dept=?, location=?,
           checked_out_at=?, version=version+1, updated_at=? WHERE id=?
  `).run(actor.name, process || actor.dept, `${process || actor.dept} area`, ts, ts, id);
  logTx({ ...item, product: item.product }, "checkout", actor);
  return getItem(id);
});

// Return: on_loan -> available. No approval step. Logs the return event.
const returnItem = db.transaction((id, expectedVersion, actor) => {
  const item = getItem(id);
  assertVersion(item, expectedVersion);
  if (item.status !== "on_loan") throw httpErr(409, "Item is not on loan");
  const home = item.type === "mockup" ? "Mock-up Shelf M-1" : "QA Office Rack A";
  const ts = now();
  logTx(item, "return", actor, { checkedOutAt: item.checked_out_at });
  db.prepare(`
    UPDATE items SET status='available', borrower_name=NULL, borrower_dept=NULL,
           location=?, checked_out_at=NULL, version=version+1, updated_at=? WHERE id=?
  `).run(home, ts, id);
  return getItem(id);
});

// Obsolete: available -> obsolete. Admin only (enforced at the route), never mock-ups.
const obsolete = db.transaction((id, expectedVersion, actor) => {
  const item = getItem(id);
  assertVersion(item, expectedVersion);
  if (item.type === "mockup") throw httpErr(422, "Mock-up samples cannot be obsoleted");
  if (item.status !== "available") throw httpErr(409, "Only available items can be retired");
  const ts = now();
  db.prepare(`
    UPDATE items SET status='obsolete', obsoleted_at=?, borrower_name=NULL, borrower_dept=NULL,
           location='—', version=version+1, updated_at=? WHERE id=?
  `).run(ts, ts, id);
  logTx(item, "obsolete", actor);
  return getItem(id);
});

// Add a single item (admin).
const addItem = db.transaction(({ stock_code, product, type }, actor) => {
  if (!stock_code || !stock_code.trim()) throw httpErr(400, "Stock code is required");
  if (!["artwork", "mockup"].includes(type)) throw httpErr(400, "Invalid type");
  const exists = db.prepare("SELECT 1 FROM items WHERE LOWER(stock_code)=LOWER(?)").get(stock_code.trim());
  if (exists) throw httpErr(409, "That stock code already exists");
  const location = type === "mockup" ? "Mock-up Shelf M-1" : "QA Office Rack A";
  const id = db.prepare(`
    INSERT INTO items (stock_code, product, type, status, location, registered_at)
    VALUES (?, ?, ?, 'available', ?, ?)
  `).run(stock_code.trim(), (product || "").trim() || "—", type, location, now()).lastInsertRowid;
  const item = getItem(id);
  logTx(item, "create", actor);
  return item;
});

// Bulk import (admin). Returns { added, skipped } with reasons.
const importItems = db.transaction((rows, type, actor) => {
  const added = [], skipped = [];
  const seen = new Set();
  for (let i = 0; i < rows.length; i++) {
    const code = (rows[i].stock_code || "").trim();
    const product = (rows[i].product || "").trim() || "—";
    if (!code) { skipped.push({ line: i + 2, reason: "missing stock code" }); continue; }
    const lc = code.toLowerCase();
    if (seen.has(lc)) { skipped.push({ line: i + 2, code, reason: "duplicate in file" }); continue; }
    if (db.prepare("SELECT 1 FROM items WHERE LOWER(stock_code)=?").get(lc)) {
      skipped.push({ line: i + 2, code, reason: "already in system" }); continue;
    }
    seen.add(lc);
    const location = type === "mockup" ? "Mock-up Shelf M-1" : "QA Office Rack A";
    const id = db.prepare(`
      INSERT INTO items (stock_code, product, type, status, location, registered_at)
      VALUES (?, ?, ?, 'available', ?, ?)
    `).run(code, product, type, location, now()).lastInsertRowid;
    logTx(getItem(id), "import", actor);
    added.push(code);
  }
  return { added, skipped };
});

module.exports = {
  listItems, getItem, listObsolete, listReturns,
  checkout, returnItem, obsolete, addItem, importItems,
};
