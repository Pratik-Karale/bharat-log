# scripts/

Operator and development scripts. Run from the repo root with `python scripts/<name>.py`.

**Status: none of these scripts exist yet.** This table is the specification P1 implements (`gen_keys.py`, `init_registry.py`, `revoke_key.py` first, since P3 needs them for hosting setup; `seed.py`, `smoke.py`, `bench.py` after the server works).

| Script | Owner | What it does | Needs |
|---|---|---|---|
| `gen_keys.py` | P1 | Generates the full key set (1 log + 2 witness ML-DSA-44 keys, 6 issuer P-256 keys + link keys) and prints the one-line `KEYS_JSON` value to stdout; diagnostics to stderr. Exact shape: `docs/hosting/ENV.md` §"`KEYS_JSON` shape". | `cryptography`, `dilithium-py` |
| `init_registry.py` | P1 | Inserts the **public** halves from `KEYS_JSON` into `log.keys`; idempotent; refuses to mix key sets under the same `key_id`. | `psycopg`, `DIRECT_URL`, `KEYS_JSON`, schema applied |
| `revoke_key.py <key_id>` | P1 | Revokes an issuer key in `log.keys` (`status='revoked'`, `revoked_at=now()`); refuses log/witness keys. | `psycopg`, `DIRECT_URL` |
| `seed.py` | P1 | Bulk-inserts N hash-only synthetic leaves + tree nodes and one checkpoint at size N, then ticks both witnesses. Target: 100,000 in a few minutes on a fresh log. Uses `DIRECT_URL`. Spec: `docs/server/TESTS.md` §5. | `psycopg`, app crypto module |
| `smoke.py` | P1 | `python scripts/smoke.py --base https://host` — read-only end-to-end check: `/healthz`, `/v1/params`, `/v1/keys`, latest checkpoint assembled + signatures verified in the script, an entry's proof folded to the root. Exit 0/1. | `cryptography`, `dilithium-py` (or app crypto) |
| `bench.py` | P1 | Runs the B1–B8 measurements against `--base` and prints a markdown table for `RESULTS.md`. | stdlib + crypto |

Rules:

- `gen_keys.py` output is secret. Redirect it, move it to a password manager, delete the file. Never commit it.
- `seed.py` is only for a fresh, empty log and runs locally against `DIRECT_URL` — never through the Vercel function.
- Scripts never print private key material or connection strings.
