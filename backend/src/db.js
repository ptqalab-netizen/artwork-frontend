// ============================================================================
// db.js — database connection, schema init, and first-run seed
// ============================================================================
const Database = require("better-sqlite3");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "..", "data.sqlite");
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL"); // better concurrency for multiple readers

// --- Apply schema ----------------------------------------------------------
const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
db.exec(schema);

// --- Seed on first run -----------------------------------------------------
function seed() {
  const userCount = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
  if (userCount > 0) return; // already seeded

  const insertDept = db.prepare("INSERT INTO departments (name) VALUES (?)");
  const depts = ["Printing", "Die Cut", "Gluing", "Packing", "KIP", "Rigidbox", "QA"];
  const deptIds = {};
  for (const d of depts) deptIds[d] = insertDept.run(d).lastInsertRowid;

  // One admin account. Password is hashed — never stored in plaintext.
  // Default demo password: "admin123" (override via ADMIN_SEED_PASSWORD env).
  const adminPw = process.env.ADMIN_SEED_PASSWORD || "admin123";
  db.prepare(
    "INSERT INTO users (name, department_id, is_admin, password_hash) VALUES (?, ?, 1, ?)"
  ).run("Administrator", deptIds["QA"], bcrypt.hashSync(adminPw, 10));

  // A few sample items so the app isn't empty on first boot.
  const insItem = db.prepare(`
    INSERT INTO items (stock_code, product, type, status, borrower_name, borrower_dept,
                       location, checked_out_at, registered_at)
    VALUES (@stock_code, @product, @type, @status, @borrower_name, @borrower_dept,
            @location, @checked_out_at, @registered_at)
  `);
  const daysAgo = (n) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return d.toISOString();
  };
  const samples = [
    { stock_code: "SC-CRL-500", product: "BX-Cereal-500g", type: "artwork", status: "on_loan", borrower_name: "Lim", borrower_dept: "Printing", location: "Printing area", checked_out_at: daysAgo(0), registered_at: daysAgo(40) },
    { stock_code: "SC-DET-1KG", product: "BX-Detergent-1kg", type: "artwork", status: "available", borrower_name: null, borrower_dept: null, location: "QA Office Rack A", checked_out_at: null, registered_at: daysAgo(55) },
    { stock_code: "SC-SNK-200", product: "CT-Snack-200g", type: "artwork", status: "on_loan", borrower_name: "Raj", borrower_dept: "Gluing", location: "Gluing area", checked_out_at: daysAgo(1), registered_at: daysAgo(30) },
    { stock_code: "SC-TEA-100", product: "BX-Tea-100s", type: "artwork", status: "available", borrower_name: null, borrower_dept: null, location: "QA Office Rack A", checked_out_at: null, registered_at: daysAgo(120) },
    { stock_code: "MU-CRL-500", product: "BX-Cereal-500g mock-up", type: "mockup", status: "available", borrower_name: null, borrower_dept: null, location: "Mock-up Shelf M-1", checked_out_at: null, registered_at: daysAgo(60) },
    { stock_code: "MU-DET-1KG", product: "BX-Detergent-1kg mock-up", type: "mockup", status: "on_loan", borrower_name: "Farid", borrower_dept: "KIP", location: "KIP area", checked_out_at: daysAgo(4), registered_at: daysAgo(75) },
  ];
  const seedTx = db.prepare(`
    INSERT INTO transactions (item_id, stock_code, product, item_type, action, actor_name, actor_dept, created_at)
    VALUES (?, ?, ?, ?, 'create', 'Administrator', 'QA', ?)
  `);
  const insertAll = db.transaction(() => {
    for (const s of samples) {
      const id = insItem.run(s).lastInsertRowid;
      seedTx.run(id, s.stock_code, s.product, s.type, s.registered_at);
    }
  });
  insertAll();

  console.log("Database seeded (admin password:", adminPw + ")");
}
seed();

module.exports = db;
