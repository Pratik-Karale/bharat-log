# Environment variables and keys

Names and shapes only — **values never go in the repository**. Local values live in a git-ignored `.env` or your shell; deployed values live in Vercel Project Settings → Environment Variables.

## Variables

| Variable | Needed by | Where to set | Description |
|---|---|---|---|
| `DATABASE_URL` | FastAPI app | Vercel (Production + Preview); local shell for running the server | Supabase **transaction pooler** URL, port 6543, `sslmode=require`. psycopg uses `prepare_threshold=None`. |
| `DIRECT_URL` | local scripts (`init_registry.py`, `seed.py`, benchmarks, test helper) | local shell / `.env` only — **not** Vercel | Supabase **session pooler** URL, port 5432. Same password as `DATABASE_URL`. `init_registry.py` and `revoke_key.py` prefer this URL and fall back to `DATABASE_URL` if it is omitted. Bulk seed/test operations must use their separate, safe database target. |
| `KEYS_JSON` | FastAPI app; `init_registry.py`; `gen_keys` consumers | Vercel (Production + Preview); local shell | Single-line JSON with all private keys (shape below). Treat as the crown jewels. |
| `CONSOLE_TOKEN` | `/issuer-api/*` gate | Vercel; local shell | Shared secret the issuer console sends as `X-Console-Token`. ≥ 24 random hex chars: `openssl rand -hex 24`. |
| `LOG_ORIGIN` | FastAPI app (checkpoint note bodies) and `/v1/params` | Vercel; local shell | Log identity, `host/path` without scheme: production `bharat-log.vercel.app/log` (use your real host if different). **Never change it after the first checkpoint.** Local dev: `localhost:8000/log`. |
| `TEST_DATABASE_URL` | pytest only | local shell | Throwaway Postgres database tests may drop and recreate. Never the live project. |

Tests also use `CONSOLE_TOKEN=test-token`, `LOG_ORIGIN=test.bharat-log.local/log`, and a test-only `KEYS_JSON` (generate with `scripts/gen_keys.py`; never reuse those keys anywhere real).

`.env.example` at the repo root lists the same names with placeholders. Load it with `set -a; . ./.env; set +a`.

## `KEYS_JSON` shape

Identical to [`docs/fixtures/v1/TEST-KEYS-ONLY.json`](../fixtures/v1/TEST-KEYS-ONLY.json) (minus the `warning` field):

```json
{
  "log": {
    "key_id": "bharatlog-log-2026",
    "alg": "ML-DSA-44",
    "public_key": "<base64 1312 bytes>",
    "secret_key": "<base64 2560 bytes>"
  },
  "witnesses": [
    { "witness_id": "witness-a", "key_id": "witness-a-2026", "alg": "ML-DSA-44", "public_key": "<b64>", "secret_key": "<b64>" },
    { "witness_id": "witness-b", "key_id": "witness-b-2026", "alg": "ML-DSA-44", "public_key": "<b64>", "secret_key": "<b64>" }
  ],
  "issuers": [
    {
      "key_id": "TEH-HAVELI",
      "display_name": "Tehsildar, Haveli",
      "record_type": "income_certificate",
      "alg": "ES256",
      "public_jwk":  { "kty": "EC", "crv": "P-256", "x": "<b64url>", "y": "<b64url>" },
      "private_jwk": { "kty": "EC", "crv": "P-256", "x": "<b64url>", "y": "<b64url>", "d": "<b64url>" },
      "link_key": "<base64 32 bytes>"
    }
  ]
}
```

The six issuers, in contract order, with the exact `key_id` and `display_name` values:

| `record_type` | `key_id` | `display_name` |
|---|---|---|
| `income_certificate` | `TEH-HAVELI` | Tehsildar, Haveli |
| `caste_certificate` | `SDO-HAVELI` | SDO, Haveli |
| `birth_certificate` | `PMC-BIRTH` | PMC Birth & Death Registrar |
| `land_extract_7_12` | `REV-HAVELI` | Talathi / Revenue, Haveli |
| `rti_reply` | `PWD-CPIO` | CPIO, PWD Pune |
| `tender_award` | `IRD-TENDER` | Irrigation Department, Pune |

- Only `public_key` / `public_jwk` are ever published (via `init_registry.py` → `log.keys` → `/v1/keys`). `secret_key`, `private_jwk` and `link_key` stay in `KEYS_JSON`.
- `link_key` is a random 32-byte HMAC key per issuer used only to compute `link_token` ([`../CONTRACT.md`](../CONTRACT.md) §3).

## Generating keys

```
pip install -r requirements.txt
python scripts/gen_keys.py > /tmp/keys.json        # single line, ~19 KB, fresh randomness each run
cat /tmp/keys.json                                  # copy into Vercel env KEYS_JSON (or a password manager)
```

- `gen_keys.py` prints **only** the JSON to stdout (diagnostics to stderr). It uses `dilithium-py` for ML-DSA-44 and `cryptography` for P-256.
- The JSON is ~19 KB (three ML-DSA-44 keys are most of it). Vercel allows 64 KB of environment variables in total per deployment for the Python runtime, so `KEYS_JSON` + `CONSOLE_TOKEN` + `LOG_ORIGIN` fit comfortably; keep the total in mind if you add more variables. Add it as a **Sensitive** variable so it is redacted in logs and not readable back after saving.
- Generate **once** for the real deployment. Put the JSON in your password manager (and Vercel). Every extra copy is risk; do not paste it into chats, issues, commits or screenshots. `/tmp/keys.json` should be deleted (`shred -u`) after storing it.
- Regenerating creates new keys. `init_registry.py` will then refuse because the same `key_id`s already exist in `log.keys` with different public keys — that is intentional protection against silently mixing key sets. To really start over, use a fresh Supabase project and a fresh verifier cache.

## Key lifecycle (prototype capabilities)

| Action | How | Effect |
|---|---|---|
| Revoke an issuer key | `python scripts/revoke_key.py <key_id>` with `DIRECT_URL` (or the SQL from `SUPABASE.md` §7) | `log.keys.status = 'revoked'`, `revoked_at = now()`. New issues with that key fail (`422 ISSUER_KEY_REVOKED`); `/v1/keys` shows it; verifier returns `ISSUER_KEY_REVOKED` only when `issued_at` is after `revoked_at`; older records keep verifying. |
| Retire an issuer key | SQL `update log.keys set status='retired' where key_id=…` | No new signatures; old ones valid. |
| Rotate log / witness keys | Not covered by scripts in the prototype. The schema supports multiple `key_id`s per role; new checkpoints would use a new log key id. Requires code/config change and a coordinated witness key update; out of scope. |
| Rotate `CONSOLE_TOKEN` | Change in Vercel → redeploy; give the new token to console users | Old token immediately invalid (`401`), all consoles must re-enter. |
| Change `LOG_ORIGIN` | **Do not.** It is signed into every checkpoint; changing it makes old and new checkpoints incompatible and the verifier raises `ORIGIN_MISMATCH`/`FORK_DETECTED`. | Only change it before the very first checkpoint (or use a fresh Supabase project + fresh key set). |

## Rules

- Never commit `.env`, `keys.json`, `*.pem`, or env values; `.gitignore` already excludes them.
- Never log `KEYS_JSON`, `DATABASE_URL`, `CONSOLE_TOKEN` or request headers. Error responses never echo them.
- Vercel environment variables are per-environment: add to Production and Preview; changes require a redeploy.
- Preview deployments should share the same `LOG_ORIGIN` as production; they are the same log.
