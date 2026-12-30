# scripts/

Operator and development scripts. Run from the repo root with `python scripts/<name>.py`.

**Status:** All six listed scripts have implementation code. `seed.py` requires
an explicit disposable-database confirmation and refuses to seed non-empty
schemas. The database-backed seed, smoke, and performance runs still need a
dedicated disposable Postgres instance.

| Script | Owner | What it does | Needs |
|---|---|---|---|
| `gen_keys.py` | P1 | Generates the full key set (1 log + 2 witness ML-DSA-44 keys, 6 issuer P-256 keys + link keys) and prints the one-line `KEYS_JSON` value to stdout; diagnostics to stderr. Exact shape: `docs/hosting/ENV.md` §"`KEYS_JSON` shape". | `cryptography`, `dilithium-py` |
| `init_registry.py` | P1 | Inserts the **public** halves from `KEYS_JSON` into `log.keys`; idempotent; refuses to mix key sets under the same `key_id`. | `psycopg`, `DIRECT_URL`, `KEYS_JSON`, schema applied |
| `revoke_key.py <key_id>` | P1 | Revokes an issuer key in `log.keys` (`status='revoked'`, `revoked_at=now()`); refuses log/witness keys. | `psycopg`, `DIRECT_URL` |
| `seed.py` | P1 | Bulk-inserts N hash-only synthetic leaves + nodes and one checkpoint at size N, then ticks both witnesses through `DIRECT_URL`. Requires `--allow-disposable-db` and `--confirm-db-name <exact-name>`; refuses a non-empty log. Target: 100,000 on a fresh disposable log. Spec: `docs/server/TESTS.md` §5. | `psycopg`, `DIRECT_URL`, `KEYS_JSON`, schema and public keys registered |
| `smoke.py` | P1 | `python scripts/smoke.py --base https://host` — read-only check of health, params, keys, latest checkpoint signatures, and the first-entry inclusion proof. Exit 0/1. | `cryptography`, `dilithium-py` (or app crypto) |
| `bench.py` | P1 | Measures B1, B3, B4, B5; measures B2 only when both required checkpoint sizes exist; B6 is optional and restricted to localhost/`.test`; reports B8 as not measured until P2 exists. Prints a markdown table. | stdlib + app crypto |

Rules:

- `gen_keys.py` output is secret. Redirect it, move it to a password manager, delete the file. Never commit it.
- `seed.py` is only for a fresh, empty log and runs locally against `DIRECT_URL` — never through the Vercel function.
- Example safe seed invocation for a disposable database named `bharatlog_test`: `python scripts/seed.py --count 100000 --confirm-db-name bharatlog_test --allow-disposable-db`.
- `bench.py --include-write-test` writes one synthetic issue and is intentionally limited to localhost or a `.test` host. Read-only benchmarks can target any permitted API host.
- Scripts never print private key material or connection strings.
