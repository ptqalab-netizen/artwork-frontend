# Artwork & Mock-up Sample Tracking System — Backend

The persistence + auth layer that turns the React prototype into a real,
multi-user product. It addresses the developer-review priorities: a real data
layer, server-enforced authentication/authorization, validated state
transitions, optimistic concurrency, an append-only audit trail, and tests.

## What's here

```
backend/
├─ src/
│  ├─ schema.sql        # database schema (SQLite; portable toward Postgres)
│  ├─ db.js             # connection, schema init, first-run seed
│  ├─ auth.js           # staff/admin login + requireAuth / requireAdmin
│  ├─ inventory.js      # ALL business rules & state transitions (one place)
│  ├─ server.js         # Express routes wiring it together
│  └─ inventory.test.js # unit tests for the business rules
├─ smoke.js             # end-to-end HTTP test of the running API
└─ package.json
```

## Run it

```bash
cd backend
npm install
npm start        # API on http://localhost:4000
npm test         # run the rule tests (Node built-in runner)
node smoke.js    # end-to-end HTTP check
```

First boot seeds a few sample items, the department list (including Rigidbox),
and one admin account. **Demo admin password: `admin123`** — override at seed
time with `ADMIN_SEED_PASSWORD`, and always set a real `JWT_SECRET` in
production.

## Why it's built this way (the review, addressed)

**Real data layer.** SQLite via `better-sqlite3` — zero-config, file-based,
synchronous, perfect for a factory tool on one server. The schema is written
close to portable SQL with inline notes on the Postgres deltas, so moving to
Postgres later is a small change, not a rewrite. Four tables: `departments`,
`users`, `items`, `transactions`.

**Auth is real and enforced on the server.** Staff log in with name +
department (no password) and get a non-admin JWT; admins authenticate with a
bcrypt-hashed password and get an admin JWT. Crucially, `requireAdmin` guards
every admin route — hiding a button in the UI is UX, this is the actual
security boundary. The smoke test proves a staff token gets `403` on
`/api/obsolete`.

**One source of truth for the rules.** Every state-transition rule that was
scattered across the React client (check-out only when available, return only
when on-loan, obsolete only when available, mock-ups never obsoletable) lives
once in `inventory.js` and is enforced regardless of what any client sends.

**Optimistic concurrency.** Each item has a `version`. Writes must send the
version they last saw; a mismatch returns `409 Conflict` instead of silently
clobbering. This is what stops two QCs from both checking out the same
reference. The smoke test demonstrates the 409.

**Append-only audit trail.** The `transactions` table records every checkout,
return, obsolete, add, and import with actor and timestamp. Nothing is ever
hard-deleted — "obsolete" is a status, not a row deletion — so the full history
survives for audits. This table also powers the Returns History timeline.

## API reference

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/api/auth/staff` | open | `{name, department}` → token |
| POST | `/api/auth/admin` | open | `{name?, password}` → token |
| GET  | `/api/departments` | auth | department list |
| GET  | `/api/items?type&status&q` | auth | loan board |
| GET  | `/api/items/:id` | auth | one item |
| POST | `/api/items/:id/checkout` | auth | `{version, process}` |
| POST | `/api/items/:id/return` | auth | `{version}` |
| GET  | `/api/returns?type&q` | admin | returns history |
| GET  | `/api/obsolete?type&q` | admin | obsolete archive |
| POST | `/api/items/:id/obsolete` | admin | `{version}` |
| POST | `/api/items` | admin | `{stock_code, product, type}` |
| POST | `/api/items/import` | admin | `{type, rows:[{stock_code,product}]}` |
| GET  | `/api/health` | open | liveness |

All errors return `{ "error": "message" }` with an appropriate status
(400 validation, 401 unauthenticated, 403 not admin, 404 missing, 409 conflict,
422 rule violation).

## Wiring the React front end to it

Today the app holds everything in `useState` and mutates it locally. To connect
it, replace those local mutations with `fetch` calls and keep the token in
memory (or `sessionStorage`).

**1. Login** — on the cover page, call the auth endpoints and keep the token:

```js
async function loginStaff(name, department) {
  const r = await fetch(`${API}/api/auth/staff`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, department }),
  });
  if (!r.ok) throw new Error((await r.json()).error);
  const { token, user } = await r.json();
  setToken(token); setCurrentUser(user);
}
```

**2. A small fetch helper** that attaches the token and surfaces errors:

```js
async function api(path, { method = "GET", body } = {}) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error || "Request failed");
  return data;
}
```

**3. Replace local state ops** — the mapping is direct:

| App action (current) | Replace with |
|---|---|
| load board | `const items = await api(`/api/items?type=${boardType}`)` |
| `openCheckout` confirm | `await api(`/api/items/${id}/checkout`, {method:"POST", body:{version, process}})` |
| `returnItem` | `await api(`/api/items/${id}/return`, {method:"POST", body:{version}})` |
| `obsolete` (via confirm) | `await api(`/api/items/${id}/obsolete`, {method:"POST", body:{version}})` |
| `submitAdd` | `await api("/api/items", {method:"POST", body:{stock_code, product, type:naType}})` |
| `commitImport` | `await api("/api/items/import", {method:"POST", body:{type:boardType, rows}})` |
| Returns History | `await api(`/api/returns?type=${boardType}`)` |
| Obsolete archive | `await api(`/api/obsolete?type=${boardType}`)` |

**4. Pass `version`.** Each item from the API carries `version`; send it back on
writes. On a `409`, tell the user "changed by someone else — refreshing" and
re-fetch the board. This is the whole concurrency story on the client side.

**5. Field names.** The API uses snake_case (`stock_code`, `borrower_name`,
`checked_out_at`, `registered_at`, `obsoleted_at`). Either adapt the components
or map in the fetch helper — a one-line transform keeps the UI code unchanged.

The Excel export/import already parse to `{stock_code, product}` rows, so the
import endpoint takes them almost as-is.

## Recommended next steps (beyond this layer)

- Move `JWT_SECRET` and admin credentials to environment/secrets management.
- Swap SQLite → Postgres for multi-server deploys (schema notes inline).
- Add nightly DB backups.
- Add per-user staff accounts if you later want per-person audit beyond name.
- An "undo / admin-correct" endpoint (a compensating transaction) for mistakes.
