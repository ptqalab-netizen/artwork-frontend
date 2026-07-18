# Deploying to the cloud — step by step

This gets the whole system online: the **backend API** on Railway (with a
persistent disk so data survives), and the **React frontend** on Vercel. Both
have free tiers and give you HTTPS automatically. Budget ~30–45 minutes.

You'll need: a GitHub account (to hold the code), a Railway account, and a
Vercel account. All three can be created free.

---

## Overview

```
   Staff browser
        │  https
        ▼
  Frontend (Vercel)  ──API calls──►  Backend (Railway)  ──►  SQLite on a
  static React build                 Node + Express            persistent volume
```

---

## Part 1 — Put the code on GitHub

Railway and Vercel deploy from a Git repo.

1. Create two repositories on GitHub, e.g. `artwork-backend` and `artwork-frontend`.
2. Push the `backend/` folder to `artwork-backend`, and your React app
   (the `.jsx` plus its project files) to `artwork-frontend`.

If you've not used Git before, GitHub Desktop is the easy route: drag the folder
in, commit, publish.

---

## Part 2 — Deploy the backend (Railway)

1. Go to **railway.app** → **New Project** → **Deploy from GitHub repo** →
   pick `artwork-backend`. Railway auto-detects Node and builds it.

2. **Add a persistent volume** (this is what keeps your data):
   - In the service, open the **Variables / Settings** → **Volumes** →
     **New Volume**.
   - Mount path: `/data`

3. **Set environment variables** (service → **Variables**):
   ```
   JWT_SECRET           = <a long random string>
   ADMIN_SEED_PASSWORD  = <your chosen admin password>
   DB_PATH              = /data/data.sqlite
   ```
   Generate the secret locally with:
   `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

   (Leave `CORS_ORIGIN` for now — you'll set it in Part 4 once you know the
   frontend URL.)

4. Railway gives the service a public URL like
   `https://artwork-backend-production.up.railway.app`.
   Test it: open `<that-url>/api/health` — you should see `{"ok":true,...}`.

Your API is now live. The database seeds itself on first boot (sample items +
your admin account).

---

## Part 3 — Deploy the frontend (Vercel)

First, a small change in the React app so it calls the live API instead of
in-memory state. Add near the top of the app:

```js
const API = import.meta.env.VITE_API_URL;  // set in Vercel
```

Then wire the actions to `fetch` per the mapping table in the backend README
(login, board load, checkout, return, obsolete, add, import, history, obsolete
list). Keep the returned `token` in memory and send it as
`Authorization: Bearer <token>`.

Deploy:

1. Go to **vercel.com** → **Add New Project** → import `artwork-frontend`.
2. Vercel detects the framework (Vite/CRA/Next). Accept the defaults.
3. Under **Environment Variables**, add:
   ```
   VITE_API_URL = https://artwork-backend-production.up.railway.app
   ```
   (use your actual Railway URL; the `VITE_` prefix is for Vite — use
   `REACT_APP_` for Create React App, or `NEXT_PUBLIC_` for Next.js)
4. **Deploy.** Vercel gives you a URL like
   `https://artwork-frontend.vercel.app`.

---

## Part 4 — Connect them securely (CORS)

Right now the backend would accept requests from anywhere. Lock it to your
frontend:

1. Back in Railway → backend **Variables**, add:
   ```
   CORS_ORIGIN = https://artwork-frontend.vercel.app
   ```
2. Railway redeploys automatically. Done.

Open the Vercel URL, log in as staff (name + department) or as admin (your
password), and you're running in the cloud.

---

## Must-do security checklist (before real use)

- [ ] `JWT_SECRET` is a long random string, **not** the dev default.
- [ ] `ADMIN_SEED_PASSWORD` changed from `admin123`.
- [ ] `CORS_ORIGIN` set to only your frontend URL.
- [ ] HTTPS everywhere — automatic on Railway + Vercel, just don't use plain
      `http://` links.
- [ ] Persistent volume mounted and `DB_PATH` points into it (else data resets
      on redeploy).

---

## Costs

Both have free tiers that comfortably fit an internal factory tool. Railway
moves to usage-based (~US$5/mo credit on the free plan, small services often
stay within it); Vercel's Hobby tier is free for this. If usage grows, the paid
tiers are still modest (low tens of dollars/month).

---

## Backups

Your data is the single SQLite file on the Railway volume. Railway can snapshot
volumes; also worth a periodic manual download. If data becomes critical,
that's the point to migrate to a managed Postgres (the schema has inline notes
for the move) — but for a first cloud deployment, the volume + snapshots are
enough.

---

## Alternatives (same shape)

- **Render** instead of Railway: also supports Node + persistent disks; near-
  identical steps.
- **Fly.io**: more control, persistent volumes, a bit more CLI-driven.
- **Netlify / Cloudflare Pages** instead of Vercel for the frontend: equivalent.

The pattern is always: backend on a Node host **with a persistent disk**,
frontend as static files on a CDN host, connected by an API URL + CORS.

---

## A realistic heads-up

First cloud deploys almost always hit one or two small snags — a build command
that needs tweaking for your exact React setup, an env-var prefix, a CORS typo.
None are hard; they're just fiddly. If you get stuck on a specific error
message, that's the fastest thing to bring back and resolve.
