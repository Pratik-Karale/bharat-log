# Bharat Log implementation notes

This file tracks implementation and local developer setup separately from the
normative specifications in `docs/`. The frozen contract and module specs remain
the source of truth; this README records what is implemented and how to work on
it safely.

## Database safety

Never paste database URLs, `KEYS_JSON`, or `CONSOLE_TOKEN` into chat, source
files, screenshots, or commits. For local development, create a root `.env`
file (already ignored by Git) and add the environment values there. Keep
`.env.example` as names/placeholders only.

**Do not use the live database for tests.** The test fixture will drop and
recreate the `log`, `issuer`, and `witness` schemas. Configure
`TEST_DATABASE_URL` with a disposable Postgres database before running tests.
The live `DATABASE_URL` is only for a server environment after the code and
schema have been reviewed. Do not run `schema.sql` or registry/seed scripts
against production during development.

Example local `.env` entries (replace values locally; never commit them):

```dotenv
DATABASE_URL=postgresql://...:6543/postgres?sslmode=require
DIRECT_URL=postgresql://...:5432/postgres?sslmode=require
TEST_DATABASE_URL=postgresql://...test-database...:5432/postgres
KEYS_JSON={"log":...,"witnesses":[...],"issuers":[...]}
CONSOLE_TOKEN=use-a-random-local-value
LOG_ORIGIN=localhost:8000/log
```

Do not run destructive tests unless `TEST_DATABASE_URL` points to a dedicated
throwaway database. Keep `DIRECT_URL` out of deployed server settings.
For local key-registry and key-revocation scripts, `DIRECT_URL` is preferred;
if it is not set, they use `DATABASE_URL`. Bulk seed/test operations must use
their documented dedicated database settings and must never target production.

## Current implementation status

- [x] Flat Python modules directly under `server/`, plus dependency manifests.
- [x] Contract v1 record-type metadata.
- [x] Pure crypto, Merkle, signature, QR receipt primitives.
- [x] Fixture-vector tests for hashing, proofs, signatures, and receipt bytes.
- [x] Initial FastAPI discovery endpoints (`/healthz`, `/v1/params`, `/v1/keys`).
- [x] Postgres-backed Merkle node algorithms and public checkpoint/proof/entry/status reads.
- [x] Programmatic entry validation, issuer signature verification, append/checkpoint transaction.
- [x] Witness cosigning/refusal logic and public status/latest/evidence routes.
- [x] Key generation, registry initialization, and issuer key revocation scripts.
- [x] Issuer-side signing, natural-key HMAC linking, issue/correction/revocation API, and atomic private-record/log append.
- [x] Deterministic PDF body/final rendering, QR receipt panel, and authenticated PDF reads.
- [x] Issuer Console and Public Monitor static page sources, including browser checkpoint signature and consistency verification.
- [x] Seed, read-only smoke, and benchmark script implementations with safety gates for writes.
- [x] Disposable-Postgres issuer lifecycle integration: issue, duplicate rejection, correction/revocation, private PDF storage/download, witness cosigning, and public privacy.
- [x] Verifier PWA: QR scan/upload, typed Verification Block, pure-JS crypto fallback for plain-HTTP origins, offline checkpoint cache + sync, verdicts, evidence export, on-device PDF upload that prefills the form from a printed record PDF (no upload), service worker 1.0.3 (`public/verify/`, `verifier-tests/`).
- [x] Vercel production deployment with Supabase Postgres: `/healthz`, `/v1/*`, `/issuer-api/*` and the three static sites live at <https://bharat-log.vercel.app> (FastAPI framework preset, no `rewrites`; see [`docs/hosting/VERCEL.md`](docs/hosting/VERCEL.md)).
- [ ] Complete API acceptance and attack cases against a disposable Postgres, performance targets at 1 lakh entries, and physical-phone camera/PWA-install checks.

## Local checks

```bash
python -m pip install -r requirements-dev.txt
python -m pytest tests -q                      # 181 passed, 1 skipped (needs TEST_DATABASE_URL)
node verifier-tests/run.mjs                    # 46/46 cases
.venv/bin/python scripts/smoke.py --base http://localhost:8000
uvicorn server.main:app --host 0.0.0.0 --port 8000
```

The pytest suite passes 181 tests with 1 skipped unless a disposable
`TEST_DATABASE_URL` is configured; with the guarded temporary-Postgres
environment it passes 182 (includes issuer lifecycle and PDF persistence). The
Node harness passes all 46 verifier cases including the PDF-reader fixtures
(T44–T46). The read-only smoke script passes 4 checks against both localhost and
<https://bharat-log.vercel.app>. Physical-phone camera scanning, PWA install and
the full 1-lakh benchmark remain outstanding. See
[`docs/server/RESULTS.md`](docs/server/RESULTS.md) and
[`verifier-tests/RESULTS.md`](verifier-tests/RESULTS.md) for verified checks and
limitations.
