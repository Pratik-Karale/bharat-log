# Integration plan (P1 → P2 → P3)

Three people, three days (29–31 Dec), one contract. The contract and fixtures are already frozen, so nobody waits on anyone else's code.

| Role | Owns (folders) | Spec | Deliverable by end of day |
|---|---|---|---|
| **P1 — Server** (day 1) | `server/`, `api/`, `public/issuer/`, `public/monitor/`, `scripts/` (gen_keys, init_registry, seed, smoke, revoke_key), `tests/`, `requirements*.txt` | `docs/server/` | All `/v1/*` + `/issuer-api/*` endpoints, schema applied, witnesses, PDF + QR, console + monitor pages, test + attack suite results |
| **P2 — Verifier** (day 2) | `public/verify/`, `verifier-tests/` | `docs/verifier/` | PWA (scan → enter → result, sync, checkpoints, witnesses, settings), `verifier-tests/run.mjs` green, phone test |
| **P3 — Hosting & integration** (day 3, setup can start day 1) | `vercel.json`, `.env.example`, `public/index.html` (landing, optional), `docs/hosting/RESULTS.md` | `docs/hosting/` | Supabase + Vercel live, registry seeded, seed/benchmark run, end-to-end pass on production, runbook verified |

## Shared surfaces — who may edit what

| File / folder | Owner | Others |
|---|---|---|
| `docs/CONTRACT.md`, `docs/fixtures/**`, `docs/GLOSSARY.md` | frozen | changes only via a `contract:` commit (see `AGENTS.md`); announce in the group |
| `docs/server/**` | P1 | read |
| `docs/verifier/**` | P2 | read |
| `docs/hosting/**` | P3 | read |
| `vercel.json` | P3 | request header/rewrite changes instead of editing |
| `public/index.html`, `public/verify/`, `public/issuer/`, `public/monitor/` | P3 landing / P2 / P1 / P1 | — |
| `scripts/*.py` (`gen_keys`, `init_registry`, `revoke_key`, `seed`, `smoke`, `bench`) | P1 writes, P3 runs | see `scripts/README.md` |
| `public/*/vendor/noble-mldsa.js` | each UI owner builds/vendors it | build command in `docs/verifier/README.md` |

## Day-by-day gates

### Day 1 — server
- P1 starts from `docs/server/README.md`; runs `pytest tests/` against a test Postgres; pushes frequently (small commits).
- P3 (in parallel): Supabase project + schema + keys + Vercel project with env vars; runs `gen_keys.py`, `init_registry.py`; first deploy can be a skeleton — `/healthz` green once P1's `api/index.py` is pushed.
- **Gate D1 (evening):** `POST /issuer-api/issue` produces a PDF + QR on local; `/v1/proof`, `/v1/checkpoint`, `/v1/consistency` match fixtures; monitor + console usable; attack suite A1–A14 results recorded.

### Day 2 — verifier
- P2 builds `verify.mjs` against fixtures first (T01–T31 pass without any network), then sync (T32–T40), then UI, then PWA bits, then phone test against the deployed server (P3 provides the URL and a console token).
- P1 fixes issues found on real devices, finishes PDF polish, benchmarks, `smoke.py`, `revoke_key.py`.
- P3 writes landing page (`public/index.html`: what it is, links to `/verify/`, `/monitor/`, `/issuer/`, honest limits), prepares seed + benchmark scripts run.
- **Gate D2 (evening):** a printed record issued on production verifies `VERIFIED` on a phone offline; `verifier-tests/run.mjs` green; production `/monitor/` shows 2/2 cosigners.

### Day 3 — hosting, integration, evidence
- P3: run `seed.py --count 100000` on a fresh project (or after saving the small interactive dataset — decide one dataset for the live demo: seeded log first, then interactive issues on top); run benchmarks against the seeded log; collect `docs/server/RESULTS.md` + `verifier-tests/RESULTS.md`; final end-to-end (§ below).
- P1/P2: only bug fixes; no contract changes.
- **Gate D3 (31 Dec, before 11:59 PM IST):** live URL, public repo, README accurate, all tests recorded, submission form filled. Video produced by the user separately; **nothing about the video goes in the repo**.

## End-to-end checklist on the deployed host (P3 runs it, last pass before submission)

Run on the final production URL with a phone that has never opened the app (fresh browser profile).

1. `/issuer/`: unlock with `CONSOLE_TOKEN`; wrong token rejected first.
2. Issue one record of each of the six types (Fill sample → Issue). For each: result shows index, receipt code, cosigner chips; PDF opens and prints; Verification Block shows canonical values.
3. Duplicate: submit the same income sample again → 409 banner + "Open existing record".
4. `/monitor/`: tree size equals number of issues (+ seed size); latest checkpoint: log signature **valid**, 2/2 witness signatures **valid** in the browser; no alerts.
5. Consistency checker: pick two saved checkpoint sizes (e.g. size 1 and latest) → green, verified in the browser.
6. Phone `/verify/`: first load online → Home → Sync (snapshot "Ready offline", checkpoints + keys counted). Checkpoints tab lists them; open a checkpoint detail → signatures valid.
7. Turn on **airplane mode** (or DevTools offline). Verify the land extract (initial version) typed from its printed block → `VERIFIED`, "Offline check". Turn airplane mode off → "Check online now" → `VERIFIED`, "Online check".
8. Issue a correction for the land extract (holder `SUNITA RAJESH PATIL`, mutation `M-43`, date `2026-12-20`). Verify the old PDF online → still `VERIFIED` with **Superseded by entry #N** banner. Verify the new PDF → `VERIFIED`, current. Verify with one field typed differently → `ALTERED`.
9. Revoke a record (confirm modal). Verify the original PDF → `VERIFIED` + red **REVOKED** banner.
10. Backfilled: issue with `issued_at` 10 days ago → result shows Backfilled callout; verify online → **Backfilled** banner.
11. Monitor again: entries pager and index lookup work; lifecycle pills match; witnesses lag 0; export evidence JSON from the phone for one record and confirm `verdict`, `checks`, `not_proven`, no private keys.
12. Fresh install → verify before syncing → `STALE_CHECKPOINT` with "Sync now" (never `ALTERED` on a valid receipt).
13. Performance: measure the 1-lakh claim on the seeded project (or on the seeded stage before interactive issues) and record numbers.
14. Repo hygiene: `git grep -nE "KEYS_JSON|CONSOLE_TOKEN" -- ':!docs' ':!.env.example'` shows no real secrets; no `tmp/`, `.env`, `keys.json`; README links resolve.

## If something disagrees with the contract

1. Stop and note the exact discrepancy (fixture key, expected bytes, what your code produced).
2. The contract wins. Fix the code, not the fixtures.
3. If the contract itself is wrong or insufficient: make a `contract: <change>` commit (contract + regenerated fixtures + both modules' code in one PR/commit series), tell P1 and P2 immediately because the wire bytes may change. Never leave `docs/fixtures/v1` and the code disagreeing on `main`.
