# Runbook

Step-by-step operations for P3 (and anyone helping). Commands assume the repo root and a local Python 3.12 with `pip install -r requirements.txt -r requirements-dev.txt`.

> **Implementation status:** right now the repo contains specs, fixtures, `vercel.json` and `.env.example` only. Steps in the tables below that call `scripts/*.py`, `/v1/*` or open `/monitor/`, `/issuer/`, `/verify/` start working once P1/P2 deliver their code. Steps 1–4 and creating the Vercel project can be done immediately.

## A. First-time setup (one time, ~30–45 min, can be done on day 1)

| # | Step | Where | Done when |
|---|---|---|---|
| 1 | Make sure you can push to `Pratik-Karale/bharat-log` and that both collaborators accepted their GitHub invites | GitHub | `git push` works |
| 2 | Create the Supabase project `bharat-log`, region Mumbai `ap-south-1`, save the DB password | Supabase dashboard (`SUPABASE.md` §1) | Project healthy |
| 3 | Run `docs/server/schema.sql` in the SQL editor; run the sanity queries | Supabase SQL editor (`SUPABASE.md` §2) | 10 tables exist, RLS on, 0 policies |
| 4 | Copy `DATABASE_URL` (pooler, 6543) and `DIRECT_URL` (session, 5432); URL-encode the password | Supabase Connect (`SUPABASE.md` §3) | `python -c "import psycopg,os; ..."` connects with `DIRECT_URL` |
| 5 | Generate keys: `python scripts/gen_keys.py > /tmp/keys.json`; store the JSON in a password manager and in Vercel; delete `/tmp/keys.json` | local (`ENV.md`) | `KEYS_JSON` available to paste into Vercel |
| 6 | Create Vercel project from the repo (`bharat-log`), set env vars `DATABASE_URL`, `KEYS_JSON`, `CONSOLE_TOKEN`, `LOG_ORIGIN`; deploy; confirm region `bom1` | Vercel dashboard (`VERCEL.md`) | Deployment "Ready"; note the real host |
| 7 | `export DIRECT_URL=... KEYS_JSON="$(pbpaste or cat from password manager)"`; run `python scripts/init_registry.py` | local terminal | Prints 9 keys registered (1 log + 2 witness + 6 issuer) |
| 8 | `curl https://<host>/healthz` → `ok:true`; `/v1/keys` lists 9 keys; `/monitor/`, `/issuer/`, `/verify/` load | browser / curl | Monitor shows key tables and "log is empty" |
| 9 | (After P1/P2 code is pushed) issue the first record in `/issuer/`; check `/monitor/` shows tree size 1 with 2/2 cosigners | browser | End-to-end path works on production |

If Vercel assigns a host other than `bharat-log.vercel.app`, set `LOG_ORIGIN=<that-host>/log` and redeploy **before step 9**.

## B. Data seeding (for the 1-lakh benchmark)

Run locally against `DIRECT_URL`, never through the Vercel function, and only on a **fresh, empty log**:

```
export DIRECT_URL='...' KEYS_JSON="$(cat ~/secure/keys.json)"
python scripts/seed.py --count 100000
# expect: 100000 leaves + nodes inserted, checkpoint at 100000 created, both witnesses cosigned
curl https://<host>/v1/checkpoint?size=100000 | head -c 400
python scripts/bench.py --base https://<host>          # or pytest -m benchmark locally; writes RESULTS.md numbers
```

- Seed inserts **hash-only** synthetic leaves (random commitments, no fields, no PDFs, no `issuer.records`). Nothing about them is private; they exist to measure proof size/speed at 1 lakh.
- After seeding, tree size 100,000. New console issues append at 100,001 and so on; verifier receipts at 100k+ carry ~17–19 sibling hashes (QR 747–843 bytes). The monitor pager shows the seeded entries as metadata only.
- To re-seed: fresh Supabase project + fresh schema + fresh keys (a fresh verifier cache too). Deleting rows is not possible by design.

## C. Everyday operations

| Task | How |
|---|---|
| Deploy | `git push origin main` → Vercel builds automatically. Watch Deployments → Logs. |
| Runtime logs | Vercel → Project → Logs (filter `/api/index`), or `vercel logs <url>` |
| Change env var | Vercel → Settings → Environment Variables → edit → Deployments → Redeploy. Rotating `CONSOLE_TOKEN` locks out consoles immediately after redeploy. |
| Witness behind after an issue | Open `/monitor/` → **Tick now** on the lagging witness, or `curl -X POST https://<host>/v1/witness/witness-a/tick`. It catches up from its stored state. |
| Witness refused | Red alert on `/monitor/`; evidence via `/v1/witness/{id}/evidence`. Do not delete evidence. If the log DB was tampered, restore from known-good state / fresh project; the log cannot "undo" a signed conflicting checkpoint. |
| Revoke an issuer key | `python scripts/revoke_key.py SDO-HAVELI` (uses `DIRECT_URL`), then confirm `/v1/keys`. |
| Verify deployment health | `python scripts/smoke.py --base https://<host>` (read-only checks + signature verification of the latest checkpoint against `/v1/keys`). |
| Roll back code | Vercel → Deployments → earlier deployment → Promote to Production. Never roll back the database schema by hand. |
| Supabase paused | Open the Supabase dashboard and restore the project; if data is intact, nothing else is needed. Keep the monitor open or ping `/healthz` daily during evaluation. |

## D. Incident quick reference

| Symptom | First check | Action |
|---|---|---|
| `/healthz` 503 | Supabase project status; `DATABASE_URL` env in Vercel | Restore project / fix env + redeploy |
| `/v1/*` 404 HTML | Rewrites not active | Check `vercel.json` valid, Root Directory `./`, deployment has function `api/index` |
| 500 on `/issuer-api/issue` | Runtime logs | If PDF render error: bad field passed validation; if DB error: constraint message tells which rule; fix code, redeploy |
| Console says 401 after token change | Expected | Enter new token |
| Verifier shows `STALE_CHECKPOINT` on a fresh install | Expected before first sync | Home → **Sync now**, then verify again |
| Verifier shows `FORK_DETECTED` after DB reset | The log was reset with new data/keys → a new log | Use a new browser profile / Clear all local data; for real users this is the correct alarm |
| `payload too large` on PDF response | Unlikely (PDFs ~30–80 KB) | Check template for repeated content |

## E. Go-live checklist (before submitting / sharing the live link)

- [ ] `main` deployed to production at the final host; `LOG_ORIGIN` matches and has not changed since the first checkpoint.
- [ ] `smoke.py` passes against production; `/healthz` ok; `/v1/keys` shows 1 log + 2 witnesses + 6 issuer keys.
- [ ] End-to-end flow on production: issue all six sample records from `/issuer/` → `/monitor/` shows 2/2 cosigners, consistency checks pass → `/verify/` on a phone syncs, verifies each printed PDF **offline** (airplane mode) and online.
- [ ] Correction, revocation, duplicate rejection, and (if in scope) key revocation behave as specified; a backfilled sample shows its banner.
- [ ] `/verify/` is installable, CSP clean, service-worker update works; `verifier-tests/run.mjs` + `pytest tests/` green.
- [ ] 1-lakh benchmark numbers recorded in `docs/server/RESULTS.md` and `verifier-tests/RESULTS.md`; no unverified claims in the README.
- [ ] Repo has no secrets, no `.env`, no `keys.json`, no demo/video material. README setup steps work from scratch.
- [ ] **Before the submission form**: flip the GitHub repo to public (Round 2 requires a public repo) or grant judges access as the rules require; confirm the live link opens in a private window; hand the user the live link, repo link and test credentials (console token shared privately, not in the repo).
