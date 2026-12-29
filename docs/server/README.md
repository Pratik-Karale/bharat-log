# Server module (P1)

> **Owner:** P1 · **Implements in:** `server/bharatlog/`, `api/index.py`, `public/issuer/`, `public/monitor/`, `scripts/`, `tests/`
> **Contract:** [`../CONTRACT.md`](../CONTRACT.md) (frozen) · **Vectors:** [`../fixtures/v1/`](../fixtures/v1/)

The server is four things in one FastAPI app:

1. **Log core** — append-only Merkle tree, checkpoints, proofs, keys (`log.*`).
2. **Witnesses** — two independent cosigning runtimes with their own keys and state (`witness.*`).
3. **Issuer side** — six mock departments: keys, PDF rendering, QR receipts, corrections/revocations, private records (`issuer.*`).
4. **Two static frontends** — Issuer Console (`/issuer/`) and public Log Monitor (`/monitor/`), both calling the API from the browser. No server-side templates.

## Read in this order

| # | File | What it settles |
|---|---|---|
| 1 | [`API.md`](API.md) | Every endpoint: request, response, error codes, validation order |
| 2 | [`DATA-MODEL.md`](DATA-MODEL.md) + [`schema.sql`](schema.sql) | Schemas, tables, triggers, roles — runnable DDL |
| 3 | [`RECORDS.md`](RECORDS.md) | The six documents: layout, Verification Block, `h_doc`, sample data, corrections |
| 4 | [`WITNESS.md`](WITNESS.md) | Witness tick logic, refusal reasons, evidence, checkpoint lifecycle |
| 5 | [`FRONTEND.md`](FRONTEND.md) | Issuer Console and Monitor screens, states, copy |
| 6 | [`TESTS.md`](TESTS.md) | Attack suite, API acceptance tests, benchmarks, definition of done |

## Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Python 3.12 on Vercel Functions | `api/index.py` is the only function; `includeFiles: server/**` |
| Web | FastAPI + Pydantic v2 | ASGI `app` exported from `api/index.py`; no ORM |
| DB | Supabase Postgres via `psycopg` 3 (`psycopg[binary]`) | `DATABASE_URL` pooled (port 6543); `prepare_threshold=None` |
| Crypto | `cryptography` (ECDSA P-256), `dilithium-py` (ML-DSA-44), `hashlib`, `hmac` | matches fixtures |
| PDF | `reportlab` | deterministic output, A4, built-in Helvetica |
| QR | `segno` | byte mode, error level M, version auto |
| Frontends | static HTML + CSS + vanilla ES modules | `public/issuer/`, `public/monitor/`; shared helpers in `public/shared/` are optional |
| Tests | `pytest` + `httpx` | `tests/` |

P1 creates `requirements.txt` (repo root) for the Vercel function with the runtime packages only: `fastapi`, `pydantic`, `psycopg[binary]`, `cryptography`, `dilithium-py`, `reportlab`, `segno` (pin versions on first install). Test-only packages (`pytest`, `httpx`) go in `requirements-dev.txt`, which starts with `-r requirements.txt`; Vercel installs only `requirements.txt`.

## Code layout (suggested; keep module names stable for imports)

```
api/index.py                 sys.path + include server/; exposes `app` for Vercel
server/bharatlog/
  main.py                    FastAPI app, routers, error handlers (same origin, no CORS needed);
                             if ../../public exists (local dev) mounts it at / for /monitor/ and /issuer/
  config.py                  env loading: DATABASE_URL, KEYS_JSON, CONSOLE_TOKEN, LOG_ORIGIN
  crypto.py                  jcs, h_fields, commitment, leaf, node, MTH, PATH, PROOF, note_body, sig helpers
  record_types.py            the six schemas from CONTRACT §2 (+ served by /v1/params)
  db.py                      psycopg connection helper (per-request), transactions, advisory lock
  tree_store.py              nodes storage, proof/consistency computation, append
  checkpoints.py             create/sign checkpoint, fetch, verify
  witnesses.py               tick, refuse, evidence, latest
  entries.py                 POST /v1/entries validation + append
  issuer.py                  key/link derivation, h_doc, issuer_sig, issue/correct flows
  pdf.py                     body PDF + final PDF with QR overlay (RECORDS.md)
  qr.py                      binary receipt encode/decode, receipt_code
  console_api.py             /issuer-api/* routes + token check
  public_api.py              /v1/* + /healthz routes
scripts/gen_keys.py          random keys → KEYS_JSON on stdout
scripts/init_registry.py     insert public keys from KEYS_JSON into log.keys (idempotent)
scripts/revoke_key.py        revoke an issuer key in log.keys (key lifecycle)
scripts/seed.py              bulk synthetic entries + nodes + one checkpoint (for 1 lakh benchmark)
scripts/smoke.py             curl-like end-to-end check against any base URL
scripts/bench.py             runs the B1–B8 measurements against --base (see TESTS.md)
public/shared/tokens.css     design tokens (optional shared CSS)
public/issuer/vendor/        noble-mldsa.js bundle for the browser (build command: docs/verifier/README.md)
public/issuer/               console static UI (index.html, app.js, style.css)
public/monitor/vendor/       noble-mldsa.js bundle for the browser (build command: docs/verifier/README.md)
public/monitor/              monitor static UI
tests/                       pytest suite (see TESTS.md)
```

## Environment (see `docs/hosting/ENV.md`)

`DATABASE_URL`, `KEYS_JSON`, `CONSOLE_TOKEN`, `LOG_ORIGIN`, plus `DIRECT_URL` for local scripts only. Never commit values.

## Local run

```
pip install -r requirements.txt
export DATABASE_URL=... KEYS_JSON="$(cat /tmp/keys.json)" CONSOLE_TOKEN=dev LOG_ORIGIN=localhost:8000/log
python scripts/init_registry.py
uvicorn api.index:app --reload --port 8000
# open http://localhost:8000/monitor/  and  http://localhost:8000/issuer/
```

## Definition of done

- [ ] Fixtures: all generator outputs in `docs/fixtures/v1/fixtures.json` reproduced byte-for-byte; fixture signatures verify.
- [ ] All endpoints in `API.md` implemented with the exact shapes and error codes; `/healthz` green.
- [ ] Append-only rules enforced by Postgres triggers (`schema.sql`), proven by tests.
- [ ] Six record types render (PDF) with Verification Block + QR; `h_doc` is the body-PDF hash; 1 lakh scale proven.
- [ ] `POST /issuer-api/issue` issues end-to-end and returns cosigned checkpoint; correction + revocation chains work; duplicate live record rejected.
- [ ] Two witnesses: cosign on growth, refuse on rollback / same-size fork / failed consistency, evidence published via `/v1/witness/{id}/evidence` and `/v1/status`.
- [ ] Issuer Console and Monitor implement `FRONTEND.md` (all states); both work on the hosted origin.
- [ ] `TESTS.md` attack suite (A1–A14) and benchmarks pass; results recorded in `docs/server/RESULTS.md`.
