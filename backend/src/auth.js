// ============================================================================
// auth.js — authentication (login) and authorization (middleware)
// ============================================================================
// Two login modes, matching the app:
//   * Staff: name + department, NO password. Issues a non-admin token.
//   * Admin: password required, verified with bcrypt. Issues an admin token.
//
// Sessions are stateless JWTs. Authorization is enforced HERE, on the server —
// the front end hiding a button is UX only; requireAdmin is the real gate.
// ============================================================================
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const db = require("./db");

const JWT_SECRET = process.env.JWT_SECRET || "dev-only-secret-change-me";
const TOKEN_TTL = "12h";

// --- Login handlers --------------------------------------------------------

// Staff: pick name + department, no password.
function loginStaff({ name, department }) {
  if (!name || !name.trim()) throw httpErr(400, "Name is required");
  if (!department) throw httpErr(400, "Department is required");
  const dept = db.prepare("SELECT id FROM departments WHERE name = ? AND active = 1").get(department);
  if (!dept) throw httpErr(400, "Unknown department");
  const payload = { name: name.trim(), dept: department, isAdmin: false };
  return { token: sign(payload), user: payload };
}

// Admin: password checked against the stored bcrypt hash.
function loginAdmin({ name, password }) {
  if (!password) throw httpErr(400, "Password is required");
  const admin = db.prepare("SELECT * FROM users WHERE is_admin = 1 LIMIT 1").get();
  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
    throw httpErr(401, "Incorrect password");
  }
  const payload = { name: (name && name.trim()) || admin.name, dept: "QA", isAdmin: true };
  return { token: sign(payload), user: payload };
}

function sign(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: TOKEN_TTL });
}

// --- Middleware ------------------------------------------------------------

// Attaches req.user from the Bearer token; 401 if missing/invalid.
function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Not authenticated" });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: "Session expired or invalid" });
  }
}

// 403 unless the token is an admin token. THIS is the real permission check.
function requireAdmin(req, res, next) {
  if (!req.user?.isAdmin) return res.status(403).json({ error: "Administrator access required" });
  next();
}

function httpErr(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

module.exports = { loginStaff, loginAdmin, requireAuth, requireAdmin, httpErr };
