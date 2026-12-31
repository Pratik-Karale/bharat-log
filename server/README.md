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

The P1 source now includes issuer workflows, deterministic synthetic PDFs,
receipt QR generation, an authenticated Issuer Console, and a public Monitor.
This is implementation progress, **not a claim that P1 is signed off**: no
production database was used. A focused issuer lifecycle was verified against
a temporary local Postgres database; the full attack and benchmark acceptance
suites remain incomplete.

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
| [`record_validation.py`](record_validation.py) | Shared issuer and programmatic record validation; trims outer field whitespace and enforces the six canonical schemas. |
| [`issuer.py`](issuer.py) | Mock-issuer key selection, HMAC natural-key linking, deterministic body hashing, and ES256 signature generation. |
| [`pdf.py`](pdf.py) | A4 body/final PDF rendering for all six record types; body metadata is fixed and QR appears only in the final PDF. |
| [`console_api.py`](console_api.py) | Constant-time console-token authentication; issue/correct/revoke, private record listing/detail, and authenticated PDF delivery. Private row and log append share a transaction. |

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
- `POST /issuer-api/issue`
- `GET /issuer-api/records`, `GET /issuer-api/records/{record_id}`
- `GET /issuer-api/records/{record_id}/pdf`
- `POST /issuer-api/records/{record_id}/correct`

The static pages are under [`../public/issuer/`](../public/issuer/) and
[`../public/monitor/`](../public/monitor/). They use same-origin APIs, dynamic
record schemas, a session-only console token, browser ML-DSA checkpoint
verification, witness controls, and public entry browsing.

These routes have code, and the focused issuer lifecycle integration has
verified issuing, record reads, PDF persistence, duplicate rejection,
correction, revocation, and witness cosigning against local Postgres. The full
API acceptance checklist and attack coverage are still outstanding.

### Scripts implemented

- `scripts/gen_keys.py` — creates a fresh log, witness, and issuer key set.
  Its output contains private keys; handle it as a secret.
- `scripts/init_registry.py` — inserts/verifies configured public keys in
  `log.keys`.
- `scripts/revoke_key.py` — revokes a registered issuer key.
- `scripts/seed.py` — disposable-empty-log-only benchmark seed; requires explicit target confirmation.
- `scripts/smoke.py` — read-only public API, checkpoint signature, and first-proof check.
- `scripts/bench.py` — read benchmarks, local optional write test, and explicit B8 not-measured result.

## What remains

- Expand the disposable-Postgres integration coverage to include direct
  endpoint idempotency, witness refusal/evidence lifecycle, and remaining
  database-backed error cases.
- Complete API acceptance and attack coverage from
  [`docs/server/TESTS.md`](../docs/server/TESTS.md); record actual results in
  `docs/server/RESULTS.md`.
- Finish the security/attack cases A1–A14 and run the complete API acceptance
  cases T01–T17, including correction/revocation lifecycle and privacy scans.
- Compare all six PDF layouts and QR print dimensions against
  [`docs/server/RECORDS.md`](../docs/server/RECORDS.md) using rendered output.
- Complete the remaining Monitor/Console manual states in
  [`docs/server/FRONTEND.md`](../docs/server/FRONTEND.md), especially witness
  refusal inspection, checkpoint consistency, mobile interaction, and
  deployed-origin verification.
- Run the seed, smoke, and benchmark scripts against a disposable environment;
  document measured timings rather than inferred performance.
- Verify hosting and integration after P1 and P2 are ready.

The verifier PWA (`public/verify/`) is P2 and is outside this server module.
Hosting/deployment integration is P3.

## Local setup and tests

From the repository root in PowerShell:

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest tests -q
```

`requirements-dev.txt` includes Uvicorn for local serving. Run the app from the
repository root (not from `server\`) so `api.index:app` can be imported:

```powershell
python -m uvicorn api.index:app --reload --port 8000
```

The current 182 pytest cases pass with the guarded temporary-Postgres
integration environment. They cover contract vectors, pure Merkle algorithms,
input validation, PDF determinism for all six types, issuer-token and signing
helpers, static-page routing, connection selection using mocks, and an issuer
lifecycle integration against local Postgres (including PDF persistence and
witness cosigning). Browser ML-DSA/consistency checks were additionally run
against fixture signatures and roots; the complete spec acceptance/attack
suite and full browser interaction tests remain outstanding. See
[`docs/server/RESULTS.md`](../docs/server/RESULTS.md).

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
