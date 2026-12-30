# Bharat Log server — implementation handoff

This README describes the **current code state** for a teammate reviewing or
continuing P1. The normative requirements remain in
[`docs/server/README.md`](../docs/server/README.md), its linked server documents,
and the frozen cross-module
[`docs/CONTRACT.md`](../docs/CONTRACT.md). If this handoff and a spec disagree,
follow the spec. Track implementation status here and in the root
[`IMPLEMENTATION_README.md`](../IMPLEMENTATION_README.md).

## What this server is for

The server accepts synthetic records, commits their fingerprints to a
Merkle-tree log, and publishes signed checkpoints and proofs. Witnesses
independently check that the log only grew consistently; they cosign valid
growth or publish refusal evidence. The log API exposes hashes and metadata,
not the private fields of issued records.

The eventual P1 scope also includes server-rendered synthetic PDFs, QR
receipts, an authenticated Issuer Console, and a public Monitor. Those pieces
are **not complete yet**.

## Current implementation

Python modules live directly in `server/`; there is no nested `bharatlog/`
package directory.

| File | Current responsibility |
|---|---|
| [`main.py`](main.py) | FastAPI app, route registration, no-store headers, and structured HTTP/validation errors. Implements `/healthz`, `/v1/params`, and `/v1/keys`. |
| [`config.py`](config.py) | Loads `DATABASE_URL`, optional `DIRECT_URL`, `KEYS_JSON`, `CONSOLE_TOKEN`, and `LOG_ORIGIN` from environment / root `.env`. |
| [`db.py`](db.py) | Opens psycopg connections with prepared statements disabled; normal requests use `DATABASE_URL`. Local registry/revocation scripts prefer `DIRECT_URL`, falling back to `DATABASE_URL`. Malformed-URL errors are sanitized. |
| [`record_types.py`](record_types.py) | Contract v1 schemas for the six synthetic record types. |
| [`crypto.py`](crypto.py) | JCS, SHA-256 commitments and leaves, Merkle roots/proofs, ECDSA raw signatures, ML-DSA-44 helpers, checkpoint note bodies, and receipt codes. |
| [`qr.py`](qr.py) | Contract v1 binary receipt encode/decode and base64 helpers. |
| [`tree_store.py`](tree_store.py) | Postgres complete-subtree node insertion, roots, inclusion proofs, and consistency proofs. |
| [`public_api.py`](public_api.py) | Public checkpoint, proof, consistency, entry-list/detail, status, and witness-read routes. |
| [`entries.py`](entries.py) | `/v1/entries` payload validation, issuer-signature verification, duplicate/chain checks, append + checkpoint transaction, receipt construction, and best-effort witness ticks. |
| [`witnesses.py`](witnesses.py) | Witness checkpoint verification, cosigning, refusal/evidence recording, and tick/latest/evidence routes. |

`api/index.py` exports `server.main:app` for Vercel. Runtime dependencies are
in root `requirements.txt`; test dependencies are in `requirements-dev.txt`.

### Routes with implementation code

- `GET /healthz`, `GET /v1/params`, `GET /v1/keys`
- `GET /v1/checkpoint`, `GET /v1/checkpoints`
- `GET /v1/proof/{index}`, `GET /v1/consistency`
- `GET /v1/entry/{index}`, `GET /v1/entries`, `GET /v1/status`
- `POST /v1/entries`
- `POST /v1/witness/{witness_id}/tick`
- `GET /v1/witness/{witness_id}/latest`
- `GET /v1/witness/{witness_id}/evidence`

These routes have code, but the database-backed behavior has **not** yet been
verified end-to-end against Postgres. Do not treat this list as proof that the
API acceptance checklist is complete.

### Scripts implemented

- `scripts/gen_keys.py` — creates a fresh log, witness, and issuer key set.
  Its output contains private keys; handle it as a secret.
- `scripts/init_registry.py` — inserts/verifies configured public keys in
  `log.keys`.
- `scripts/revoke_key.py` — revokes a registered issuer key.

`seed.py`, `smoke.py`, and `bench.py` are still pending.

## What remains

- Connect and test the schema, append transaction, reads, witness lifecycle,
  idempotency, and error cases against a **disposable Postgres database**.
- Complete API acceptance and attack coverage from
  [`docs/server/TESTS.md`](../docs/server/TESTS.md); record actual results in
  `docs/server/RESULTS.md`.
- Implement the issuer console API: token gate, issue/correction/revocation,
  private record storage, and PDF retrieval.
- Implement deterministic body/final PDF rendering and QR image overlay from
  [`docs/server/RECORDS.md`](../docs/server/RECORDS.md).
- Build `public/issuer/` and `public/monitor/` according to
  [`docs/server/FRONTEND.md`](../docs/server/FRONTEND.md), including browser
  signature verification.
- Add the remaining seed, smoke, and benchmark scripts; run the documented
  performance and manual UI checks.
- Verify hosting and integration after P1 and P2 are ready.

The verifier PWA (`public/verify/`) is P2 and is outside this server module.
Hosting/deployment integration is P3.

## Local setup and tests

From the repository root in PowerShell:

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest tests -q
```

The current tests cover fixture vectors, pure Merkle-node algorithms, input
validation, route/error behavior that does not require a database, and
connection selection using mocks. They do not connect to Postgres. The full
spec integration suite has not been implemented yet.

To run the ASGI app locally, install Uvicorn if it is not already available,
then run:

```powershell
python -m uvicorn api.index:app --reload --port 8000
```

The root `.env` is Git-ignored and loaded locally. Never paste or commit
`DATABASE_URL`, `DIRECT_URL`, `KEYS_JSON`, or `CONSOLE_TOKEN`. Use the Supabase
transaction-pooler URL for `DATABASE_URL`; see
[`docs/hosting/ENV.md`](../docs/hosting/ENV.md).

`/healthz` queries `log.entries` and `log.checkpoints`; it will report the
database unavailable if the schema has not been applied. The schema is
[`docs/server/schema.sql`](../docs/server/schema.sql), not an automatic
migration. Apply it only to a new/confirmed-empty database after review.
**Never point tests at a live database**: the planned integration fixture
drops and recreates the `log`, `issuer`, and `witness` schemas. Those tests
must use a dedicated `TEST_DATABASE_URL`.

For database provisioning and connection-string guidance, see
[`docs/hosting/SUPABASE.md`](../docs/hosting/SUPABASE.md). For exact endpoint
shapes, validation order, and error codes, see
[`docs/server/API.md`](../docs/server/API.md).
