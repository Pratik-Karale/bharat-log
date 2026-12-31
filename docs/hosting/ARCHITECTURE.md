# Hosting architecture

One Vercel project + one Supabase project. No servers to manage, no containers, no separate frontend hosting.

```
                              https://<project>.vercel.app
                                           │
                    ┌──────────────────────┴───────────────────────┐
                    │              Vercel (CDN + Functions)        │
                    │                                              │
   static files ────┤  public/            Vercel CDN (global)       │
   /, /verify/*,    │  index.html, verify/, monitor/, issuer/      │
   /monitor/*,      │                                              │
   /issuer/*        │  /healthz, /v1/*, /issuer-api/*, /           │
                    │        │ (FastAPI framework routing,          │
                    │        │  original path preserved)            │
                    │        ▼                                     │
                    │  api/index.py → FastAPI (Python 3.12 fn)     │
                    │  region bom1 (Mumbai) · maxDuration 30 s     │
                    └────────┬─────────────────────────────────────┘
                             │ psycopg 3, Supavisor transaction pooler :6543 (TLS)
                             ▼
                    Supabase Postgres · region ap-south-1 (Mumbai)
                    schemas: log (public hashes, append-only) · issuer (private) · witness
```

## Request routing

| Request | Served by | Notes |
|---|---|---|
| `GET /verify/*`, `/monitor/*`, `/issuer/*`, `/shared/*`, `/favicon.ico` | Vercel static (CDN) from `public/` | `outputDirectory: "public"` in `vercel.json`; nothing outside `public/` is web-served. Static files take precedence over the function catch-all. |
| `GET /healthz`, `/v1/*`, `POST /v1/*`, `POST /v1/entries`, `/issuer-api/*`, `/` | FastAPI function `api/index.py` | Vercel auto-detects the **FastAPI** framework preset and forwards all non-static paths to `api/index.py` with the **original path**. `vercel.json` intentionally has **no `rewrites`**: the framework builder routes internal rewrites by destination path, so rewrites to `/api/index` made every API route 404. |
| anything else | FastAPI 404 | unknown `/v1/...` → `{"error":{"code":"NOT_FOUND",...}}` JSON; `/` → `307` to `/monitor/` |

The browser always calls **the same origin**. There is no CORS configuration and no API base URL to configure in the frontends. `LOG_ORIGIN` (`bharat-log.vercel.app/log`) is a *log identity string*, not a URL that is fetched.

## Why the design looks like this (Vercel constraints → decisions)

| Constraint | Consequence in Bharat Log |
|---|---|
| Serverless functions have **no persistent disk** (only ephemeral `/tmp`) | No files, keys or SQLite in the function. All state is in Supabase Postgres; keys come from the `KEYS_JSON` env var. PDFs and QR receipts are stored as bytes in `issuer.records`. |
| Functions are **short-lived** (max 30 s configured) and scale to zero | Every request opens a short-lived DB connection through the pooler and closes it; no in-memory caches that must survive; cold start adds a few hundred ms to the first request. |
| **Cron** on Hobby runs at most once per day | Witnesses are **not** ticked by a Vercel cron. They are ticked in-process right after each checkpoint is created; `POST /v1/witness/{id}/tick` is public as an external/cron backstop. |
| Large work can't run in the function (time, payload) | The 1-lakh seed, benchmarks and schema setup run **locally** against `DIRECT_URL`, never through a Vercel function. Normal issue requests are small (< 100 KB in, ~60 KB PDF out). |
| Static files and functions deploy together from Git | One repo, one deployment: push to `main` = new static + new API atomically. Rollback = Vercel "Promote" an earlier deployment. |
| Functions run in one region per deployment (`regions: ["bom1"]`) | Functions and database are both in Mumbai (`bom1` ↔ `ap-south-1`), so DB round-trips stay in-region. Static assets are on the global CDN. The PWA is offline-first, so citizens far from Mumbai don't depend on the network. |
| Environment variables are snapshotted per deployment | Changing `KEYS_JSON` / `DATABASE_URL` / `CONSOLE_TOKEN` requires a redeploy. `LOG_ORIGIN` must **never** change after the first checkpoint (it is signed into every checkpoint). |

## Database access pattern

- `DATABASE_URL` = Supabase **transaction pooler** (Supavisor, port 6543). psycopg 3 connects with `prepare_threshold=None` (no server-side prepared statements in transaction pooling mode) and `sslmode=require`.
- One connection per request is opened lazily and closed at the end of the request (`try/finally` or FastAPI dependency). Do not keep a module-level pool inside the function: instances are frozen/thawed and the pooler multiplexes anyway.
- Appends take `pg_advisory_xact_lock(hashtext('bharatlog.log.entries'))` inside a single transaction; the same lock is taken by the `log.entries` insert trigger, so concurrent appends serialise cleanly (the second waits, then gets the next index).
- Witness ticks run after the append transaction commits; each tick is its own short transaction. If the client disconnects mid-request after commit, the entry/checkpoint still exists and the next tick (or the public tick endpoint) catches the witness up.
- `DIRECT_URL` (session mode, port 5432) is used **only** by local scripts (`init_registry.py`, `seed.py`, benchmarks). It is not needed in Vercel env vars.

## Security model at the hosting layer

| Asset | Where it lives | Who can read it |
|---|---|---|
| Issuer private keys, log/witness private keys, link keys | `KEYS_JSON` env var (Vercel, encrypted at rest) + password manager | Vercel function runtime only |
| `CONSOLE_TOKEN` | env var | issuer console users (enter it on `/issuer/`; kept in `sessionStorage`) |
| `DATABASE_URL`, `DIRECT_URL` | env vars / local `.env` (git-ignored) | operators |
| Private record fields, salts, PDFs | `issuer.*` tables | function only (RLS, no policies, no grants to `anon`/`authenticated`; schemas not exposed by the Data API) |
| Public hashes, keys, checkpoints, evidence | `log.*`, `witness.*` via `/v1/*` | everyone |

- Supabase's Data API (PostgREST), Auth, Storage, Realtime are **not used**. `public` schema stays empty. Disabling the Data API in Supabase settings is optional defence in depth.
- `/issuer-api/*` requires `X-Console-Token`. `/v1/*` is public by design.
- Static `/monitor/` and `/verify/` make no authenticated calls. `/issuer/` holds the token only in memory/session storage.
- No secrets in URLs, logs, error bodies or the repository. `INTERNAL` errors return a generic message; details go to Vercel runtime logs, which must not log `KEYS_JSON`.

## Capacity notes (prototype)

- 1 lakh leaves ≈ 200k `log.nodes` rows + 100k `log.entries` rows ≈ tens of MB in Postgres — comfortably inside Supabase Free (500 MB).
- Each issue = 1 append transaction (≈ log₂ n node inserts, 17 at 1 lakh) + 2 witness ticks (2 signature verifies, 1 consistency proof verify, 2 ML-DSA signs, a few inserts) + 2 PDF renders. Target < 2 s on warm function; cold start may add ~0.5–1 s.
- Free-tier caveats: Vercel Hobby has usage limits (function invocations/GB-hours) — fine for evaluation; Supabase Free pauses a project after ~1 week without activity — keep it warm or upgrade for the evaluation window.

## Known prototype limits (say these out loud)

- The witnesses run in the same function/database as the log; they detect DB-level tampering and implement the protocol, but they are not independent organisations yet.
- Issuer keys are held by the server (mock departments), not in department HSMs.
- Vercel Hobby is for non-commercial use; a production rollout would need a paid plan, backups and monitoring.
