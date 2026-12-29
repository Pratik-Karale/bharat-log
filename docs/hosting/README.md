# Hosting & integration module (P3)

> **Owner:** P3 · **Config owned:** `vercel.json`, `.env.example`, `public/index.html` (landing) · **Runs:** Supabase + Vercel accounts, seed/benchmarks on production, final integration.

Bharat Log is hosted on **Vercel only** (static CDN + one Python serverless function) with **Supabase Postgres** as the database. There is no separate backend host, container, or cron.

## Read in this order

| # | File | What it settles |
|---|---|---|
| 1 | [`ARCHITECTURE.md`](ARCHITECTURE.md) | Topology, routing, why serverless constraints shape the design, security model, capacity |
| 2 | [`SUPABASE.md`](SUPABASE.md) | Create project → run `schema.sql` → connection strings → seed registry → what is unused |
| 3 | [`VERCEL.md`](VERCEL.md) | Import repo, env vars, deploy, post-deploy checks, troubleshooting |
| 4 | [`ENV.md`](ENV.md) | Every variable, `KEYS_JSON` shape, generating keys, key lifecycle, what never to change |
| 5 | [`RUNBOOK.md`](RUNBOOK.md) | First-time setup checklist, seeding, everyday ops, incidents, go-live checklist |
| 6 | [`INTEGRATION.md`](INTEGRATION.md) | 3-day sequence, P1/P2/P3 gates, ownership, end-to-end checklist on production |

## Quick path (what the user does first)

> **Implementation status:** the repo currently holds specs, fixtures, `vercel.json` and `.env.example` only — P1's scripts (`gen_keys.py`, `init_registry.py`, …) and FastAPI app land next. Steps 1–2 can be done now; steps 3–6 wait until P1's scripts exist (or are run by P1).

1. Supabase → New project `bharat-log`, region Mumbai, save DB password → SQL Editor → run `docs/server/schema.sql`.
2. Copy the two connection strings: **Transaction pooler :6543** → `DATABASE_URL`; **Session pooler :5432** → `DIRECT_URL` (local only).
3. Locally: `pip install -r requirements.txt`, `python scripts/gen_keys.py > /tmp/keys.json`, store it safely, `openssl rand -hex 24` for `CONSOLE_TOKEN`.
4. Vercel → Import `Pratik-Karale/bharat-log` → name `bharat-log`, framework Other, output dir `public`, add env vars `DATABASE_URL`, `KEYS_JSON`, `CONSOLE_TOKEN`, `LOG_ORIGIN=bharat-log.vercel.app/log` → Deploy.
5. Locally: `DIRECT_URL=… KEYS_JSON="$(cat /tmp/keys.json)" python scripts/init_registry.py`, then delete `/tmp/keys.json`.
6. `curl https://<host>/healthz` → `{"ok":true,…}`.

Full detail and checklists are in the files above.

## Files this module owns

| File | Purpose |
|---|---|
| `vercel.json` | Output dir `public`, region `bom1`, function config (`api/index.py`, `includeFiles: server/**`, `maxDuration: 30`), rewrites, security headers incl. PWA CSP |
| `.env.example` | Variable names with placeholder values |
| `public/index.html` | Landing page linking to `/verify/`, `/monitor/`, `/issuer/` (placeholder until P3 writes it) |

## Definition of done

- [ ] Supabase project (Mumbai) with `schema.sql` applied; RLS/policy/role checks from `SUPABASE.md` §2 pass.
- [ ] Vercel production deployment at a stable host; `LOG_ORIGIN` matches and is unchanged since the first checkpoint.
- [ ] Env vars set for Production (+ Preview); `init_registry.py` run; `/v1/keys` shows 9 public keys.
- [ ] 1-lakh seed run on a fresh log; benchmark numbers recorded (server + verifier `RESULTS.md`).
- [ ] `INTEGRATION.md` end-to-end checklist passes on production with a fresh phone.
- [ ] `RUNBOOK.md` §E go-live checklist complete; live link + repo link ready for the submission form.
