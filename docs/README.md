# Documentation index

This folder is the **source of truth** for Bharat Log, contract **v1** (frozen 2026-12-29). Code follows these documents. If code and docs disagree, the docs win; if a document is wrong, fix it through the contract change rule below.

**Status:** spec complete · implementation starts 29 Dec 2026 · deadline 31 Dec 2026 · order: server → verifier → hosting.

## Read this first, by role

| You are | Read in this order | You write code in |
|---|---|---|
| **Anyone / AI agent starting fresh** | `AGENTS.md` → this file → `CONTRACT.md` §0 (plain-language overview) and §1–§9 → `GLOSSARY.md` (vocabulary + tech-term decoder) → your module README | — |
| **P1 — Server** | `CONTRACT.md` → `server/README.md` → `server/API.md` → `server/DATA-MODEL.md` + `server/schema.sql` → `server/RECORDS.md` → `server/WITNESS.md` → `server/FRONTEND.md` → `server/TESTS.md` | `server/`, `api/`, `public/issuer/`, `public/monitor/`, `scripts/` (except existing), `tests/` |
| **P2 — Verifier PWA** | `CONTRACT.md` §1–§8 → `verifier/README.md` → `verifier/VERIFY.md` → `verifier/UI.md` → `verifier/TESTS.md` → `fixtures/v1/fixtures.json` | `public/verify/`, `verifier-tests/` |
| **P3 — Hosting & integration** | `hosting/README.md` → `hosting/ARCHITECTURE.md` → `hosting/SUPABASE.md` → `hosting/VERCEL.md` → `hosting/ENV.md` → `hosting/RUNBOOK.md` → `hosting/INTEGRATION.md` | `vercel.json`, `.env.example`, `public/index.html` |

P2 does not wait for P1: `docs/fixtures/v1/` contains everything needed to build and test the verifier.

## Map

```
docs/
├── README.md              ← you are here
├── CONTRACT.md            FROZEN: field schemas, hashes, tree, QR bytes, signatures, checkpoints, verdicts, API surface, trust roles
├── GLOSSARY.md            plain-language vocabulary (use these words everywhere)
├── fixtures/
│   ├── README.md          how to use the golden vectors
│   └── v1/
│       ├── fixtures.json         public vectors (4 leaves, 2 checkpoints, proofs, 2 receipts, 4 records)
│       ├── TEST-KEYS-ONLY.json   fixture keypairs — TEST ONLY, never deploy
│       └── generate_fixtures.py  reference generator
├── server/                P1
│   ├── README.md          scope, stack, code layout, local run, definition of done
│   ├── API.md             every endpoint, shapes, validation order, error codes
│   ├── DATA-MODEL.md      tables, access model, tree storage, derived values
│   ├── schema.sql         runnable Postgres DDL (schemas, tables, triggers, RLS)
│   ├── RECORDS.md         six PDFs: layout, Verification Block, h_doc, corrections
│   ├── WITNESS.md         tick algorithm, cosign, refusal reasons, evidence
│   ├── FRONTEND.md        Issuer Console + Public Monitor screens and states
│   └── TESTS.md           vectors V1–V10, API T01–T17, attacks A1–A14, benchmarks, manual UI checks
├── verifier/              P2
│   ├── README.md          scope, hard constraints, vendored libs, layout, definition of done
│   ├── VERIFY.md          algorithm, verdict precedence, online checks, sync rules, evidence JSON
│   ├── UI.md              every screen, state, copy, PWA/service worker/IndexedDB design
│   └── TESTS.md           T01–T40 harness, browser/security S01–S13, performance P01–P05
└── hosting/               P3
    ├── README.md          quick path, ownership, definition of done
    ├── ARCHITECTURE.md    topology, routing, Vercel constraints → design decisions, security, capacity
    ├── SUPABASE.md        create project, run schema, connection strings, role checks, free-plan notes
    ├── VERCEL.md          import, env vars, deploy, post-deploy checks, troubleshooting
    ├── ENV.md             variables, KEYS_JSON shape, generating keys, key lifecycle
    ├── RUNBOOK.md         first-time setup, seeding, everyday ops, incidents, go-live checklist
    └── INTEGRATION.md     3-day gates, ownership, end-to-end checklist on production
```

Outside `docs/` right now: `AGENTS.md` (agent entry), `README.md` (project overview), `vercel.json`, `.env.example`, and placeholder `README.md` files in `api/`, `server/`, `scripts/`, `tests/`, `verifier-tests/` that point back here. **No implementation code exists yet** — `api/index.py`, `server/bharatlog/`, `requirements.txt`, `requirements-dev.txt`, the scripts, tests, and everything under `public/` are created by P1/P2/P3 following the specs below.

## Canonical source for each fact

When two files seem to disagree, the one listed here is right (and the other file has a bug to fix).

| Topic | Canonical file |
|---|---|
| Canonical fields, patterns, record-type codes, issuer key ids | `CONTRACT.md` §2 |
| Natural keys and `link_token` | `CONTRACT.md` §3 |
| JCS, hashes, Merkle tree, proofs, receipt code | `CONTRACT.md` §4 (+ `fixtures/v1/fixtures.json`) |
| Signatures, key encodings, `KEYS_JSON` shape | `CONTRACT.md` §5, `hosting/ENV.md` |
| Checkpoint / note body / validity rule | `CONTRACT.md` §6 |
| QR byte layout | `CONTRACT.md` §7 |
| Verdicts and precedence | `CONTRACT.md` §8 |
| Endpoint list and request/response shapes | `CONTRACT.md` §9 (surface) + `server/API.md` (detail) |
| Database tables and triggers | `server/schema.sql` (runnable) + `server/DATA-MODEL.md` (explanation) |
| Witness behaviour | `server/WITNESS.md` |
| PDF layout and Verification Block | `server/RECORDS.md` |
| Console & monitor UI | `server/FRONTEND.md` |
| Verifier algorithm | `verifier/VERIFY.md` |
| Verifier UI / PWA | `verifier/UI.md` |
| Routing, env, deployment | `vercel.json`, `hosting/*.md` |
| Test vectors | `fixtures/v1/fixtures.json` |
| Allowed vocabulary | `GLOSSARY.md` |

## Contract change rule

1. Contract is **frozen** while implementation runs.
2. If something is genuinely wrong: one commit titled `contract: <short change>` that updates `CONTRACT.md`, regenerates `docs/fixtures/v1/` (`generate_fixtures.py`), and updates every affected doc in the same commit. Say in the commit body which modules are affected. Bump `bharatlog/v1` → `v2` if any byte on the wire changes.
3. Both P1 and P2 must be told before the change lands; never leave `fixtures.json` and code disagreeing on `main`.

## Implementation folders (what lives where)

| Folder | Owner | Content |
|---|---|---|
| `api/index.py` | P1 | Vercel Python entry point exposing FastAPI `app` |
| `server/bharatlog/` | P1 | FastAPI package (crypto, store, entries, witnesses, issuer, PDF, QR, routes) |
| `public/issuer/`, `public/monitor/` | P1 | static UIs |
| `public/verify/` | P2 | verifier PWA (`app.js`, `*.mjs` pure modules, `sw.js`, `vendor/`, icons) |
| `public/shared/` | shared | optional design tokens; no vendored library is committed — each frontend bundles `noble-mldsa.js` itself (`verifier/README.md` §"Vendored libraries") |
| `public/index.html` | P3 | landing page |
| `scripts/` | P1 writes, P3 runs | `gen_keys.py`, `init_registry.py`, `revoke_key.py`, `seed.py`, `smoke.py`, `bench.py` — specs in `scripts/README.md` |
| `tests/` | P1 | pytest suite from `server/TESTS.md` |
| `verifier-tests/` | P2 | Node harness `run.mjs` + `RESULTS.md` from `verifier/TESTS.md` |

**Nothing in this table is implemented yet** (the fixture generator `docs/fixtures/v1/generate_fixtures.py` is the only runnable code in the repo). Each folder has a placeholder README describing what its owner must build.

## Commands cheat-sheet (for after implementation — these scripts do not exist yet)

```
# tests
pytest tests/ -q                                   # P1 (needs TEST_DATABASE_URL + test env)
node verifier-tests/run.mjs                         # P2 (no network, Node 20+)

# local run (P1)
pip install -r requirements.txt
export DATABASE_URL=... DIRECT_URL=... KEYS_JSON="$(cat ...)" CONSOLE_TOKEN=dev LOG_ORIGIN=localhost:8000/log
python scripts/init_registry.py
uvicorn api.index:app --reload --port 8000          # then /monitor/, /issuer/, /verify/

# keys
python scripts/gen_keys.py > /tmp/keys.json         # → KEYS_JSON (store securely, delete file)
python scripts/init_registry.py                     # with DIRECT_URL + KEYS_JSON → fills log.keys
python scripts/revoke_key.py SDO-HAVELI             # with DIRECT_URL → revokes an issuer key
```

## Definition of done for the whole repo

- [ ] `docs/` frozen at v1 (only `contract:` commits touch the contract/fixtures).
- [ ] P1: `server/TESTS.md` §7 checked; `docs/server/RESULTS.md` has real numbers.
- [ ] P2: `verifier/TESTS.md` DoD checked; `verifier-tests/RESULTS.md` has real numbers.
- [ ] P3: `hosting/README.md` DoD + `hosting/INTEGRATION.md` end-to-end pass on production; `hosting/RUNBOOK.md` §E complete.
- [ ] README setup steps reproduce a working deployment from scratch; repo contains no secrets and no demo/video material.
