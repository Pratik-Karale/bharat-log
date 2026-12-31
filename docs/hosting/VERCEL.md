# Vercel setup and deployment

Everything Vercel needs is in `vercel.json` + `requirements.txt` + `api/index.py` + `.python-version` + the repo itself. No build command, no custom framework config, no CLI required (CLI optional).

Vercel auto-detects the repo as a **FastAPI** project and builds the function from `api/index.py` (bundling `server/**`). In that mode Vercel's own framework routing forwards every non-static path to the FastAPI app **with its original path**, so `vercel.json` must **not** contain `rewrites` to `/api/index`: backend frameworks route internal rewrites using the rewritten destination path, so `/healthz` and `/v1/*` would arrive at FastAPI as `/api/index` and return 404 (`{"error":{"code":"NOT_FOUND",...}}`). Static files under `public/` are served by the CDN and take precedence over the function catch-all. This was verified on the production deployment (2026-12-31): `/healthz`, `/v1/params`, `/v1/keys`, `/v1/status`, `/monitor/`, `/issuer/`, `/verify/` all 200.

## One-time setup (dashboard, ~10 minutes)

Prerequisites: Supabase project created and `schema.sql` run ([`SUPABASE.md`](SUPABASE.md)); `KEYS_JSON` and `CONSOLE_TOKEN` generated ([`ENV.md`](ENV.md)).

1. Go to <https://vercel.com/new> → **Import Git Repository** → `Pratik-Karale/bharat-log`. If it is not listed, click **Adjust GitHub App Permissions** and grant Vercel access to this private repo.
2. Configure Project:
   - **Project Name**: `bharat-log` (the deployment URL becomes `https://bharat-log.vercel.app` if the name is free; if Vercel assigns another name/domain, use the real host for `LOG_ORIGIN` below — and decide it **before** the first checkpoint).
   - **Framework Preset**: leave the detected **`FastAPI`** (it is correct; do not switch to `Other` — the `Other` preset has no framework routing and would need explicit rewrites). **Root Directory**: `./`. **Build Command**: leave empty. **Output Directory**: leave default (`vercel.json` sets `public`). **Install Command**: default.
   - **Environment Variables** (add for *Production* and *Preview*; leave *Development* empty unless you use `vercel dev`):

     | Name | Value |
     |---|---|
     | `DATABASE_URL` | Supabase transaction pooler string (port 6543, `sslmode=require`) |
     | `KEYS_JSON` | single-line JSON printed by `scripts/gen_keys.py` |
     | `CONSOLE_TOKEN` | random hex (e.g. `openssl rand -hex 24`) |
     | `LOG_ORIGIN` | `bharat-log.vercel.app/log` (or `<real-host>/log`) — **fixed forever** |

     Do **not** add `DIRECT_URL` to Vercel; it is only for local scripts. (If it is present it is unused by the function — `server/config.py` only reads `DATABASE_URL` at request time.)
3. Click **Deploy**. First build installs `requirements.txt` (Python 3.12 via `.python-version`), bundles `api/index.py` with `includeFiles: server/**`, uploads `public/` as static files.
4. Open the project → **Settings → Functions → Function Region**: `Mumbai (bom1)` (keeps `vercel.json`'s `regions`). Leave **Fluid Compute** at its default.
5. After the deployment is ready, run the post-deploy checks (§ below).

### CLI alternative (optional)

```
npm i -g vercel
vercel login
vercel link                      # choose the bharat-log project
vercel env add DATABASE_URL production
vercel env add KEYS_JSON production
vercel env add CONSOLE_TOKEN production
vercel env add LOG_ORIGIN production
vercel --prod
vercel logs <deployment-url>     # runtime logs
```

Add the same variables for the `preview` environment if preview deployments should work.

## What `vercel.json` does

| Key | Effect |
|---|---|
| `outputDirectory: "public"` | Only `public/` is served as static files. `docs/`, `server/`, `scripts/`, `tests/` are never served. |
| `functions["api/index.py"]` | `includeFiles: "server/**"` ships the FastAPI package with the function; `maxDuration: 30` (if the plan rejects 30, lower to `10` — issue requests normally finish in 1–3 s and never need 30). |
| `regions: ["bom1"]` | Function runs in Mumbai, next to Supabase `ap-south-1`. |
| `rewrites` | **None — on purpose.** The FastAPI framework preset forwards all non-static paths to the app unchanged. Adding `/healthz` / `/v1/*` / `/issuer-api/*` → `/api/index` rewrites makes FastAPI see `/api/index` and every API route 404s (this was the 2026-12-31 production crash). |
| `headers` | `nosniff` + referrer policy globally; strict CSP + `X-Frame-Options: DENY` + camera-only `Permissions-Policy` on `/verify/*` (the PWA is written to run under it — no inline scripts/styles). |

`api/index.py` must expose the FastAPI object as `app` (Vercel's Python runtime looks for `app`/`handler`). It adds the repository root to `sys.path` and imports the app from `server/main.py`.

`requirements.txt` (repo root) is installed automatically for the function. Keep test-only packages (`pytest`, `httpx`) in `requirements-dev.txt` so the function stays small. `.python-version` pins Python 3.12 (Vercel's build log warns when no version is pinned).

Static files in `public/` are served directly by the CDN. `/` is a FastAPI route that 307-redirects to `/monitor/`; other unknown paths fall through to FastAPI (JSON 404 for `/v1/*`, plain 404 otherwise).

## Post-deploy checks

Replace `<host>` with the real deployment host.

```
curl -s https://<host>/healthz
curl -s https://<host>/v1/params | head -c 300
curl -s https://<host>/v1/keys | head -c 300          # should be non-empty once init_registry ran
curl -s -o /dev/null -w "%{http_code}\n" https://<host>/monitor/
curl -s -o /dev/null -w "%{http_code}\n" https://<host>/verify/
curl -s -o /dev/null -w "%{http_code}\n" https://<host>/issuer/
curl -s https://<host>/v1/checkpoint                  # 404 CHECKPOINT_NOT_FOUND on an empty log is correct
.venv/bin/python scripts/smoke.py --base https://<host>   # needs the local venv (dilithium-py)
```

First-time data checks (in order): Supabase schema applied → `init_registry.py` run locally with `DIRECT_URL` → `/v1/keys` non-empty → open `/monitor/` (empty log state, key tables populated) → issue the first record from `/issuer/` → monitor shows tree size 1 with 2/2 witness cosigners.

## Deploying changes

- Push to `main` → Vercel builds a production deployment automatically. Open a PR/branch → preview deployment.
- **Preview deployments share the production env** if you added the variables to Preview. They write to the same DB, which is fine (same `LOG_ORIGIN`), but never run seeds/tests from a preview.
- Environment variable changes take effect only on the **next deployment** (Deployments → ⋯ → Redeploy).
- Rollback: Deployments → pick a previous one → **Promote to Production**. The database is unaffected (append-only log keeps growing regardless of which app version serves it).

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `404` **JSON** (`{"error":{"code":"NOT_FOUND",...}}`) on every `/healthz`, `/v1/*`, `/issuer-api/*` while static pages load (the 2026-12-31 crash) | `rewrites` in `vercel.json` point `/healthz` / `/v1/*` / `/issuer-api/*` at `/api/index`; the FastAPI framework builder routes internal rewrites using the destination path, so FastAPI only sees `/api/index` | Remove the `rewrites` block; the framework preset already forwards all non-static paths unchanged. Static pages like `/monitor/` hide the problem because the CDN serves them without the function. |
| `404` on `/v1/params` or `/healthz` rendered by the function on an older project setup | Framework preset forced to `Other` (no framework routing) or project Root Directory wrong | Keep the detected `FastAPI` preset, Root Directory `./`; check the build log shows `λ fastapi` built from `api/index.py` |
| `FUNCTION_INVOCATION_FAILED` (500) | Python exception at import: missing package in `requirements.txt`, wrong import path, missing/invalid `KEYS_JSON` | Read runtime logs (Deployment → Logs); run `python -c "import json,os; json.loads(os.environ['KEYS_JSON'])"` logic locally; confirm `api/index.py` adds `server/` to `sys.path` |
| `/healthz` 503 `DB_UNAVAILABLE` | Wrong `DATABASE_URL` (port, host, un-encoded password), DB paused, schema missing | Re-copy the **transaction pooler** string; URL-encode special characters in password; wake the Supabase project; run `schema.sql` |
| `prepared statement "…" already exists` / pooler errors | Using session-level features on port 6543 | psycopg: `prepare_threshold=None`; no `SET`/temp tables outside transactions; use `DIRECT_URL` for scripts |
| Function too large / slow cold start | Heavy imports or `includeFiles` too broad | Keep `includeFiles` to `server/**`; import `reportlab` lazily if needed; keep test/dev files out of `requirements.txt` |
| Issue request > 30 s / `504` | Cold start + DB latency or witness bug | Check logs; maxDuration up to 60 allowed on paid plans; witnesses must never block the response on failure (wrap ticks) |
| `/verify/` blank with console CSP errors | Inline script/style or external resource in the PWA | Follow `docs/verifier/UI.md` (no inline code/styles); adjust CSP only via `vercel.json` PR |
| `bharat-log.vercel.app` already taken | Name collision on Vercel | Keep the assigned domain and set `LOG_ORIGIN=<assigned-host>/log` **before** the first checkpoint (afterwards it is permanent) |
| Vercel asks for a different `maxDuration` | Plan limit | Set `maxDuration` to the largest allowed (≥10) |

## Plan notes

Hobby is fine for the prototype and evaluation (non-commercial). Hobby has a daily cron limit (not used) and function duration/usage limits. Regional function placement (`bom1`) is available on Hobby; if the dashboard refuses the region, remove `regions` from `vercel.json` and set it in Project Settings only.
