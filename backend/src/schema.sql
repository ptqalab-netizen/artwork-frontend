-- ============================================================================
-- Artwork & Mock-up Sample Tracking System — Database Schema
-- ============================================================================
-- Written for SQLite (better-sqlite3) but deliberately close to portable SQL so
-- it can move to PostgreSQL with minimal change. Notes on the Postgres delta are
-- inline where they matter.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ----------------------------------------------------------------------------
-- departments — the process areas (Printing, Die Cut, Gluing, ...).
-- Kept as a table rather than a hardcoded list so admins can add areas
-- (e.g. "Rigidbox") without a code change.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS departments (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,     -- Postgres: SERIAL / GENERATED
  name  TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1            -- Postgres: BOOLEAN
);

-- ----------------------------------------------------------------------------
-- users — staff and administrators.
-- Staff log in with just name + department (no password).
-- Admins have a password_hash (bcrypt). Never store plaintext.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  department_id  INTEGER REFERENCES departments(id),
  is_admin       INTEGER NOT NULL DEFAULT 0,    -- Postgres: BOOLEAN
  password_hash  TEXT,                          -- only set for admins
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))  -- Postgres: TIMESTAMPTZ DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- items — the artwork references and mock-up samples themselves.
--
--   type      'artwork' | 'mockup'      (mock-ups can never be obsoleted)
--   status    'available' | 'on_loan' | 'obsolete'
--   version   optimistic-concurrency counter, bumped on every write. A client
--             must send the version it last saw; if it doesn't match, the write
--             is rejected (409) so two people can't clobber each other.
--
-- Lifecycle dates live here as the item's current snapshot; the full history of
-- who-did-what is in the transactions table below.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS items (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  stock_code        TEXT NOT NULL UNIQUE,
  product           TEXT NOT NULL DEFAULT '',
  type              TEXT NOT NULL CHECK (type IN ('artwork','mockup')),
  status            TEXT NOT NULL DEFAULT 'available'
                      CHECK (status IN ('available','on_loan','obsolete')),

  -- current-loan snapshot (null when available/obsolete)
  borrower_name     TEXT,
  borrower_dept     TEXT,
  location          TEXT NOT NULL DEFAULT 'QA Office Rack A',
  checked_out_at    TEXT,                        -- current/last check-out timestamp

  -- lifecycle dates
  registered_at     TEXT NOT NULL DEFAULT (datetime('now')),  -- "registration date"
  obsoleted_at      TEXT,                        -- set when retired

  version           INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
CREATE INDEX IF NOT EXISTS idx_items_type   ON items(type);

-- ----------------------------------------------------------------------------
-- transactions — the immutable event log / audit trail.
-- Every check-out, return, obsoletion, add, and import writes a row here.
-- This is the source of truth for "who did what when" and powers the
-- Returns History timeline. Rows are never updated or deleted (append-only).
--
--   action   'checkout' | 'return' | 'obsolete' | 'create' | 'import'
--   Snapshots (code, product, actor...) are denormalised on purpose so the
--   history stays accurate even if the item is later renamed or removed.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS transactions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id        INTEGER REFERENCES items(id),
  stock_code     TEXT NOT NULL,
  product        TEXT NOT NULL DEFAULT '',
  item_type      TEXT NOT NULL,
  action         TEXT NOT NULL
                   CHECK (action IN ('checkout','return','obsolete','create','import')),
  actor_name     TEXT NOT NULL,                  -- who performed it
  actor_dept     TEXT,
  -- for returns: link back to when it went out, so we can show "held N days"
  checked_out_at TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tx_item    ON transactions(item_id);
CREATE INDEX IF NOT EXISTS idx_tx_action  ON transactions(action);
CREATE INDEX IF NOT EXISTS idx_tx_created ON transactions(created_at);

-- ----------------------------------------------------------------------------
-- Notes on soft-delete / audit philosophy:
--   * Items are never hard-deleted. "Obsolete" is a status, not a DELETE, so
--     the record and its whole transaction history survive for audits.
--   * transactions is append-only — corrections are new rows, not edits.
-- ----------------------------------------------------------------------------
