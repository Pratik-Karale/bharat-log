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
- [ ] Direct endpoint/idempotency and witness database integration tests.
- [ ] Issuer console issue/correction flows, deterministic PDFs, remaining scripts, and frontends.

## Local checks

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest tests\ -q
```
