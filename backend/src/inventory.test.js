// ============================================================================
// inventory.test.js — guards the business rules that used to live in the client.
// Run with: npm test   (uses Node's built-in test runner, no extra deps)
// ============================================================================
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

// Use a throwaway DB file so tests never touch real data.
const TEST_DB = path.join(__dirname, "test.sqlite");
process.env.DB_PATH = TEST_DB;
process.env.ADMIN_SEED_PASSWORD = "test-pw";

// clean slate
for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

const inv = require("./inventory");
const auth = require("./auth");
const db = require("./db");

const staff = { name: "Tester", dept: "Printing", isAdmin: false };
const admin = { name: "Admin", dept: "QA", isAdmin: true };
const availableArtwork = () => db.prepare("SELECT * FROM items WHERE type='artwork' AND status='available'").get();
const onLoanArtwork = () => db.prepare("SELECT * FROM items WHERE type='artwork' AND status='on_loan'").get();
const availableMockup = () => db.prepare("SELECT * FROM items WHERE type='mockup' AND status='available'").get();

after(() => {
  for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
});

test("checkout: available -> on_loan, records borrower and timestamp", () => {
  const item = availableArtwork();
  const out = inv.checkout(item.id, item.version, staff, "Printing");
  assert.equal(out.status, "on_loan");
  assert.equal(out.borrower_name, "Tester");
  assert.ok(out.checked_out_at);
  assert.equal(out.version, item.version + 1); // version bumped
});

test("checkout: cannot check out something already on loan", () => {
  const item = onLoanArtwork();
  assert.throws(() => inv.checkout(item.id, item.version, staff), /not available/i);
});

test("optimistic concurrency: stale version is rejected with 409", () => {
  const item = availableArtwork();
  const staleVersion = item.version - 1; // pretend someone else already wrote
  assert.throws(
    () => inv.checkout(item.id, staleVersion, staff),
    (e) => e.status === 409
  );
});

test("return: on_loan -> available and writes a return transaction", () => {
  const item = onLoanArtwork();
  const before = db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE action='return'").get().n;
  const out = inv.returnItem(item.id, item.version, staff);
  assert.equal(out.status, "available");
  assert.equal(out.borrower_name, null);
  const afterN = db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE action='return'").get().n;
  assert.equal(afterN, before + 1);
});

test("obsolete: only allowed from 'available'", () => {
  // put an item on loan, then try to obsolete it
  const item = availableArtwork();
  const loaned = inv.checkout(item.id, item.version, staff);
  assert.throws(() => inv.obsolete(loaned.id, loaned.version, admin), /only available/i);
  // return, then obsolete succeeds
  const returned = inv.returnItem(loaned.id, loaned.version, staff);
  const done = inv.obsolete(returned.id, returned.version, admin);
  assert.equal(done.status, "obsolete");
  assert.ok(done.obsoleted_at);
});

test("obsolete: mock-ups can never be obsoleted", () => {
  const m = availableMockup();
  assert.throws(() => inv.obsolete(m.id, m.version, admin), /mock-up/i);
});

test("addItem: rejects duplicate stock codes", () => {
  inv.addItem({ stock_code: "SC-NEW-1", product: "x", type: "artwork" }, admin);
  assert.throws(() => inv.addItem({ stock_code: "sc-new-1", product: "y", type: "artwork" }, admin), /already exists/i);
});

test("import: dedupes within file and against existing", () => {
  const res = inv.importItems([
    { stock_code: "IMP-1", product: "a" },
    { stock_code: "IMP-1", product: "dupe in file" },
    { stock_code: "SC-NEW-1", product: "already exists" },
    { stock_code: "", product: "no code" },
    { stock_code: "IMP-2", product: "b" },
  ], "artwork", admin);
  assert.deepEqual(res.added.sort(), ["IMP-1", "IMP-2"]);
  assert.equal(res.skipped.length, 3);
});

test("auth: staff login needs name + department, no password", () => {
  const { token, user } = auth.loginStaff({ name: "Lim", department: "Printing" });
  assert.ok(token);
  assert.equal(user.isAdmin, false);
  assert.throws(() => auth.loginStaff({ name: "", department: "Printing" }), /name/i);
});

test("auth: admin login requires the correct password", () => {
  assert.throws(() => auth.loginAdmin({ password: "wrong" }), (e) => e.status === 401);
  const { user } = auth.loginAdmin({ password: "test-pw" });
  assert.equal(user.isAdmin, true);
});
