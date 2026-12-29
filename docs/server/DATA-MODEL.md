# Data model (Supabase Postgres)

Runnable DDL: [`schema.sql`](schema.sql). Run it once on a fresh Supabase project (`docs/hosting/SUPABASE.md`).

## Access model

| Rule | How |
|---|---|
| The public never queries the database directly | All tables live in schemas `log`, `issuer`, `witness` — none is exposed through PostgREST. Supabase's `public` schema stays empty. |
| The API role is the only reader/writer | FastAPI connects with `DATABASE_URL` as the project owner (`postgres`), which bypasses RLS. |
| `anon` / `authenticated` get nothing | RLS enabled with **no policies** on every table; all schema/table/sequence privileges revoked from `anon`, `authenticated`, `public`. |
| Private data stays private | `fields` (PII), `salt`, `final_pdf`, `qr` and `link_token` live only in `issuer.records` (or `log.heads` as an opaque HMAC). `/v1/*` never reads `issuer.*`. |

Connection note: through Supavisor transaction mode (port 6543) use `psycopg.connect(..., prepare_threshold=None)` (no server-side prepared statements). Scripts and seeds may use `DIRECT_URL` (session mode, port 5432).

## Tables

### `log` — public, hash-only, append-only

| Table | Columns (beyond obvious) | Mutability |
|---|---|---|
| `log.keys` | `key_id` PK, `role` (`log`/`witness`/`issuer`), `alg`, `public_key` (ML-DSA b64 or JWK JSON), `display_name`, `record_type`, `witness_id`, `status` (`active`/`retired`/`revoked`), `not_before`, `revoked_at` | Mutable status; no deletes. Seeded by `scripts/init_registry.py`. |
| `log.entries` | `idx` PK, `leaf_hash` UNIQUE, `record_type`, `issuer_key_id`, `kind` (`issue`/`correction`/`revocation`), `prev_index`, `logged_at` | **Insert-only.** `idx = max+1` enforced by trigger under advisory lock. `(kind='issue') = (prev_index is null)`. One successor per entry (unique partial index). |
| `log.heads` | `link_token` PK, `record_type`, `current_idx`, `current_leaf`, `version`, `updated_at` | Mutable pointer. The only place a live chain head is tracked. |
| `log.checkpoints` | `tree_size` PK, `root_hash`, `note_body`, `log_key_id`, `log_sig`, `log_signed_at` | **Insert-only.** One checkpoint per tree size. |
| `log.witness_cosigs` | `(tree_size, witness_id)` PK, `key_id`, `sig`, `signed_at` | **Insert-only.** Assembled into checkpoints on read. |
| `log.nodes` | `(level, pos)` PK, `hash` | **Insert-only.** Perfect-subtree hashes for O(log n) proofs. |

### `issuer` — private

| Table | Columns | Notes |
|---|---|---|
| `issuer.records` | `record_id` PK (uuid), `record_type`, `issuer_key_id`, `fields` jsonb, `issued_at`, `salt`, `h_doc`, `prev_leaf`, `prev_index`, `link_token`, `kind`, `idx` UNIQUE → `log.entries`, `tree_size`, `leaf`, `issuer_sig`, `qr`, `receipt_code`, `backfilled`, `final_pdf` bytea, `superseded_by` → self, `created_at` | Holds everything private. `final_pdf` is the printed document (with QR). `superseded_by` is set when a successor is created. |

### `witness` — separate state per witness

| Table | Columns | Notes |
|---|---|---|
| `witness.state` | `witness_id` PK, `key_id`, `last_tree_size`, `last_root`, `last_note_body`, `updated_at` | The witness's memory: the last checkpoint it cosigned. |
| `witness.cosigs` | `(witness_id, tree_size)` PK, `key_id`, `sig`, `signed_at` | Insert-only; source of truth for that witness's cosignatures. |
| `witness.evidence` | `evidence_id` bigserial PK, `witness_id`, `kind` (`FORK`), `reason`, `message`, `prev_*`, `presented_*`, `consistency_path` jsonb, `detected_at` | Insert-only. Refusals are permanent public evidence. |

## Append-only enforcement (and its limits)

- Triggers `log.reject_mutation()` block `UPDATE`, `DELETE` and `TRUNCATE` on `log.entries`, `log.checkpoints`, `log.witness_cosigs`, `log.nodes`, `witness.cosigs`, `witness.evidence`.
- `log.enforce_next_idx()` rejects any insert whose `idx` is not `max(idx)+1` (and takes the same advisory lock the app takes: `pg_advisory_xact_lock(hashtext('bharatlog.log.entries'))`).
- **These triggers stop accidents and casual tampering through SQL.** They do **not** stop the database owner (who can disable triggers and rewrite rows). That is what checkpoints + witnesses are for: a rewritten history produces a root that contradicts previously signed, cosigned checkpoints → refusal + evidence (`WITNESS.md`), and the verifier reports `FORK_DETECTED` / `NOT_IN_LOG`.

## Tree storage and proofs (suggested, must meet the stated complexity)

- `log.nodes(level, pos)` stores the hash of every **complete** aligned subtree: `level=0,pos=i` is `leaf[i]`; `level=L,pos=P` covers leaves `[P·2^L, (P+1)·2^L)`.
- On append of leaf `i`, insert level-0 node and fold left siblings while `i` has trailing 1-bits at that level (binary-counter style: ≤ log₂ n inserts per append). The frontier of complete subtrees in the current tree is `{nodes(L, P)}` for the set bits of `tree_size`.
- `root(tree_size)`: fold the frontier right-to-left with `node(left, right)`.
- Inclusion proof for `index` at `tree_size`: RFC 6962 `PATH` computed from the frontier and `nodes` — O(log n) node lookups, no leaf scans.
- Consistency proof: RFC 6962 `SUBPROOF` over `nodes` — O(log n).
- Bulk seed: compute all nodes for the final size in memory and `COPY`/batch-insert (≈ 2N − popcount(N) rows; ~200k rows at 1 lakh leaves). One checkpoint at the end; interactive appends after seeding add ~log₂ n nodes each.
- Requirement: `GET /v1/proof` p95 < 100 ms at 1 lakh entries; `POST /v1/entries` (single issue) < 2 s end-to-end including PDF and both witness ticks.

## Derived values (not stored)

- `entry.status`: `revoked` / `superseded` if a row exists with `prev_index = entry.idx` of that kind; else `current`. A partial unique index guarantees at most one successor.
- Checkpoint cosigners: rows in `log.witness_cosigs` for that `tree_size`, verified against `log.keys`.
- `duplicate live record`: `log.heads` has the `link_token` with `current_leaf` ≠ submitted `prev_leaf`, or `kind=issue` and the token already exists.

## Key seeding

`scripts/init_registry.py` (reads `KEYS_JSON`):

1. For each of `log`, `witnesses[]`, `issuers[]`: insert the public half into `log.keys` if absent; fail if a different public key is already registered under the same `key_id` (prevents silently mixing key sets). Idempotent. Never writes private keys.
2. `log.heads` and all other tables start empty.
