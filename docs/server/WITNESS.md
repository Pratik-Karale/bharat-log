# Witnesses

Two independent cosigning runtimes, `witness-a` and `witness-b`. Each has its own ML-DSA-44 key (in `KEYS_JSON`) and its own state (`witness.*`). A witness cosigns a checkpoint only if it grows consistently from the last checkpoint it cosigned; otherwise it **refuses** and writes permanent public evidence.

Why: the log operator holds the log signing key. If the operator rewrites history and re-signs it, the log's own signature is worthless as evidence. A witness remembers the last checkpoint it saw and refuses to sign a conflicting one. The verifier PWA requires at least `witness_threshold = 1` valid witness signature on any checkpoint it trusts (`CONTRACT.md` §6).

> **Honest scope:** in this prototype the witnesses run in the same deployment as the log and share the Supabase project. They catch database-level tampering and operator mistakes, and they demonstrate the protocol end to end. True split-view resistance needs witnesses run by independent organisations on separate infrastructure (`CONTRACT.md` §10).

## State

| Table | Role |
|---|---|
| `witness.state` | one row per witness: `last_tree_size`, `last_root`, `last_note_body` — the last checkpoint it cosigned |
| `witness.cosigs` | insert-only: every cosignature the witness ever made (`witness_id`, `tree_size`, `sig`, `signed_at`) |
| `witness.evidence` | insert-only: every refusal, with what it saw before and what was presented |
| `log.witness_cosigs` | the same cosignatures, published next to the checkpoint for `/v1/checkpoint` to assemble |

A cosignature is written to `witness.cosigs` and `log.witness_cosigs`, and `witness.state` is advanced, in **one transaction**. If any insert fails, nothing changes.

## Tick algorithm

`tick(witness_id)` reads the **latest** checkpoint row from `log.checkpoints` and the witness's state, then:

1. **No checkpoint yet** → `noop` (nothing to cosign).
2. **Verify the log signature** of the presented checkpoint under the log public key in `log.keys` (`log_key_id`), and check the note body: line 1 = `LOG_ORIGIN`, line 2 = `tree_size`, line 3 = base64(`root_hash`), exactly three lines. Any failure → **refuse `log_sig_invalid`**.
3. **No prior state** (first tick ever) → cosign.
4. **Same `tree_size` as state:**
   - same `root_hash` → already cosigned → `noop` (self-heal: make sure rows exist in `witness.cosigs` / `log.witness_cosigs`; never duplicate).
   - different `root_hash` → **refuse `root_mismatch_same_size`**.
5. **Smaller `tree_size` than state** → **refuse `tree_size_regressed`**.
6. **Larger `tree_size`:** compute `consistency(last_tree_size → presented.tree_size)` from `log.nodes` and verify it against `state.last_root` and `presented.root_hash` (`CONTRACT.md` §4.3). Fails → **refuse `consistency_failed`** (store the computed path in the evidence). Passes → cosign.

### Cosign

```
sig       = ML_DSA_44.sign(witness_secret_key, utf8(presented.note_body))
signed_at = now() UTC
```

- Insert `(tree_size, witness_id, key_id, sig, signed_at)` into `log.witness_cosigs`, `(witness_id, tree_size, key_id, sig, signed_at)` into `witness.cosigs`, and update `witness.state`.
- Return `{ "action": "cosigned", "tree_size", "root_hash", "evidence_id": null }`.

Both witnesses sign the **same bytes** as the log (`note_body`), independently. A witness does not sign a timestamp; `signed_at` is the witness's claimed clock ("seen no later than").

### Refuse

- Insert one row into `witness.evidence`:
  `witness_id`, `kind = 'FORK'`, `reason`, `message` (plain sentence naming both tree sizes), `prev_tree_size`, `prev_root`, `prev_note_body`, `presented_tree_size`, `presented_root`, `presented_note_body`, `presented_log_key_id`, `presented_log_sig`, `presented_log_signed_at`, `consistency_path` (JSON array of hex hashes for `consistency_failed`, else `null`), `detected_at = now()`.
- **Never** cosign, **never** change `witness.state`. Evidence is append-only.
- **Deduplicate:** if the newest evidence row for this witness has the same `reason`, `presented_tree_size`, `presented_root` (and same `prev_*`), return that existing `evidence_id` instead of inserting an identical row on every tick.
- Return `{ "action": "refused", "tree_size": presented.tree_size, "root_hash": presented.root_hash, "reason", "evidence_id" }` — HTTP 200.

### Messages (use these, fill the numbers)

| reason | message |
|---|---|
| `root_mismatch_same_size` | `Presented checkpoint at size {n} has root {A}, but this witness already cosigned root {B} at size {n}.` |
| `tree_size_regressed` | `Presented checkpoint has size {m}, smaller than the size {n} this witness already cosigned.` |
| `consistency_failed` | `Presented checkpoint (size {n}) is not an extension of the cosigned checkpoint (size {m}).` |
| `log_sig_invalid` | `Presented checkpoint at size {n} does not carry a valid log signature over its note body.` |

## Checkpoint lifecycle

1. `POST /v1/entries` (or `/issuer-api/issue`, `/correct`) appends a leaf **and** inserts a new `log.checkpoints` row at `tree_size = new size`, signed by the log key. One checkpoint per tree size; no checkpoint is created for `?defer_checkpoint=1`.
2. **Right after commit**, the request handler calls `tick("witness-a")` and `tick("witness-b")` in-process. Each tick is wrapped in `try/except`: a witness bug or refusal must **never** fail the submission. The success response is assembled from whatever cosignatures now exist.
3. If a witness has not cosigned yet, the checkpoint still exists; the console shows "awaiting witness" and the monitor shows the missing cosigner. Anyone can call `POST /v1/witness/{id}/tick` (public) — the monitor's **Tick now** button does. A cron backstop is optional and **not** relied on (Vercel Hobby cron runs once a day at most).
4. A refusal is permanent evidence: `/v1/status` → `alerts[]`, `/v1/witness/{id}/evidence`, monitor alert banner. Later ticks with a corrected (consistent) log will cosign again, but the evidence row stays.

There is no "un-cosign" and no state rollback. A witness that has cosigned size 10 can never cosign a different root at size 10.

## Assembly

`assemble_checkpoint(tree_size)` = `log.checkpoints` row + all `log.witness_cosigs` rows for that `tree_size` ordered by `witness_id`:

```json
{
  "origin": "...", "tree_size": 10, "root_hash": "<hex>", "note_body": "...",
  "log_signed_at": "2027-01-14T06:15:00Z", "log_key_id": "bharatlog-log-2026", "log_sig": "<b64>",
  "witnesses": [
    { "witness_id": "witness-a", "key_id": "witness-a-2026", "signed_at": "2027-01-14T06:15:01Z", "sig": "<b64>" }
  ]
}
```

`GET /v1/status` derives from the same rows: witness `last_cosigned_*`, `lag = tree_size − last_cosigned_size`, `evidence_count`, `alerts[]`.

## Recovery / operations

- **Witness missing after an issue** (e.g. transient error): call tick for it; it computes consistency from its stored state to the latest checkpoint and cosigns. No manual repair.
- **Witness refused because the latest checkpoint is bad:** do not delete evidence. Fix forward only if the bad checkpoint was never cosigned and the original history is intact — e.g. the log must publish a checkpoint that extends the witness's stored state. In the tamper tests (`TESTS.md` A5–A7) the database is restored/rewritten by the test fixture; evidence rows created during the test are discarded with the test schema.
- **Reset for development:** drop schemas and re-run `schema.sql` (this is the only way to clear witness state; there is no truncate).

## Test hooks (P1)

- `consistency(from_size, to_size)` is the same pure function the server uses for `/v1/consistency`; the witness calls it directly on `log.nodes`, not over HTTP.
- To simulate database-owner tampering in tests, run `ALTER TABLE ... DISABLE TRIGGER USER`, modify rows, re-enable. Tests must restore or drop the schema afterwards.
