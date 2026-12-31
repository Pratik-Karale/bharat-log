# Verification algorithm (verifier PWA)

Normative for P2. Everything here happens **on the device**. The app never asks the server "is this valid?" — the server only supplies public keys, checkpoints and proofs, and every one of them is checked locally.

All constants and byte formats come from [`../CONTRACT.md`](../CONTRACT.md). Vectors: `docs/fixtures/v1/fixtures.json`.

## 1. Inputs

| Input | Source | Notes |
|---|---|---|
| Receipt bytes | decoded QR (camera, uploaded image, or the QR image embedded in an uploaded record PDF) | binary, 203 + 32·L bytes |
| `record_type` | **chosen by the user** on the field-entry screen (pre-selected from the QR hint, or from the PDF title) | decides `issuer_key_id` and the field schema |
| `issued_at` | typed from the printed Verification Block (`YYYY-MM-DD`), or prefilled from an uploaded record PDF | |
| `fields` | typed from the printed Verification Block, or prefilled from an uploaded record PDF | trim outer whitespace only; never rewrite, upper-case or reformat |
| Keys, checkpoints, threshold | device cache (IndexedDB) | written only by verified sync (§7) |
| Latest checkpoint, consistency proof, inclusion proof, entry | fetched online (optional) | each verified locally before use |

## 2. Parse the receipt — `parseReceipt(bytes)`

Read big-endian integers:

```
version    = u8[0]            must be 1
type_hint  = u8[1]            must be 1..6   (UI hint only — never hashed)
index      = u32[2..6]
tree_size  = u32[6..10]       must be >= 1
path_len   = u8[10]           must be <= 32
path       = path_len × 32 bytes   (leaf level first)
root       = 32 bytes
salt       = 32 bytes
h_doc      = 32 bytes
prev_leaf  = 32 bytes
issuer_sig = 64 bytes
```

- Total length must equal `203 + 32 × path_len` exactly. Otherwise → **unreadable** ("Not a Bharat Log receipt"), which is an input error, not a verdict.
- Return `{version, type_hint, index, tree_size, path[], root, salt, h_doc, prev_leaf, issuer_sig}` plus the raw length. Display index as `#index` and the root shortened.
- A well-formed receipt with `index >= tree_size` is *not* a parse error; it simply fails the fold step (§4) and becomes `ALTERED`.

## 3. Validate the typed values — `validateTyped(record_type, issued_at, fields)`

- `record_type` and `fields` come from the bundled schema table (`schemas.mjs`, identical to CONTRACT §2). `issuer_key_id` is `schema.issuer_key_id` — there is no separate issuer-code input. The UI shows the derived issuer code next to the record type so the user can compare it with the paper.
- Every field must be present, no extra keys, each string must match its rule after `trim()` (`kind: text` → `pattern`; `int`, `decimal`, `date` → pattern; `enum` → `values`; `date` must be a real calendar date). `issued_at` must be a real date `YYYY-MM-DD`.
- Failure → inline field errors on the entry screen. No verdict is computed and no "verification" is recorded.

## 4. Compute — pure functions in `verify.mjs`

```
jcs(obj)                    // CONTRACT §4.1: keys sorted, no spaces, ASCII
h_fields      = SHA256( utf8( jcs(fields) ) )
preimage      = jcs({ v:"bharatlog:v1", record_type, issuer_key_id, issued_at,
                      h_doc:hex, h_fields:hex, prev_leaf:hex, salt:hex })
commitment    = SHA256( utf8(preimage) )
leaf          = SHA256( 0x00 || commitment )
node(a,b)     = SHA256( 0x01 || a || b )
```

`foldInclusion(leaf, index, tree_size, path) -> {ok, root}` is `verify_inclusion` from CONTRACT §4.3 exactly. Return `root` even when `ok` is false (for evidence).

Issuer signature: import `issuerKey.public_jwk` with WebCrypto (`{name:"ECDSA", namedCurve:"P-256"}`, `extractable:false`, `key_ops:["verify"]`) and call `crypto.subtle.verify({name:"ECDSA", hash:"SHA-256"}, key, issuer_sig, commitment)`. `issuer_sig` is raw `r‖s` (64 bytes), which is exactly what WebCrypto expects. False or an import/verify exception → signature invalid. On plain-HTTP origins, where `crypto.subtle` is undefined, the verifier uses the pure-JS SHA-256 and P-256 verification in `softcrypto.mjs` instead (same checks, same raw `r‖s` format).

## 5. Checkpoints — `verifyCheckpoint(cp, keys, threshold)`

```
noteBodyOk = cp.note_body === `${cp.origin}\n${cp.tree_size}\n${b64(cp.root_hash)}\n`
logKey     = keys.log[cp.log_key_id]
logSigOk   = noteBodyOk && !!logKey &&
             ML_DSA_44.verify(b64d(cp.log_sig), utf8(cp.note_body), b64d(logKey.public_key))
witnesses  = []
for w in cp.witnesses:
    k = keys.witness.find(k => k.key_id === w.key_id && k.witness_id === w.witness_id)
    ok = !!k && ML_DSA_44.verify(b64d(w.sig), utf8(cp.note_body), b64d(k.public_key))
    witnesses.push({ witness_id: w.witness_id, key_id: w.key_id, ok })
witnessValid = count of distinct w.witness_id where ok   (a witness counts once)
valid = logSigOk && witnessValid >= threshold
```

- `ml_dsa44.verify(signature, message, publicKey)` from `./vendor/noble-mldsa.js` (Uint8Arrays; **signature first**).
- `threshold` is `meta.witness_threshold` cached at sync (contract default 1).
- Key status plays no part in `verifyCheckpoint`: a log or witness key that was later revoked may still have validly signed an old checkpoint, and old signatures stay valid. Status only matters for issuer keys (row 3 and sync display).
- `keys` lookups use exact `key_id` equality (constant-shape string compare is unnecessary; these are public values).

## 6. Verdict — `decideVerdict(input)`

Evaluated top to bottom, first match wins (CONTRACT §8). `mode` is `"offline"` or `"online"`; online fetches happen in `runOnlineChecks()` after the offline rows pass, and are described separately below because network failures are not accusations.

| # | Test | Verdict | `reason` code |
|---|---|---|---|
| 1 | No cached log keys at all (never synced) | `STALE_CHECKPOINT` | `NO_KEYS` |
| 2a | `issuer_key_id` not in cached issuer keys | `ALTERED` | `UNKNOWN_ISSUER_KEY` |
| 2b | Issuer signature invalid over `commitment` | `ALTERED` | `ISSUER_SIG_INVALID` |
| 2c | `foldInclusion(...).ok === false` or folded root ≠ `receipt.root` | `ALTERED` | `ROOT_MISMATCH` |
| 3 | Issuer key `status === "revoked"` and `issued_at > revoked_at.slice(0,10)` (UTC date) | `ISSUER_KEY_REVOKED` | `ISSUED_AFTER_KEY_REVOKED` |
| 4a | No cached checkpoint with `tree_size === receipt.tree_size` | `STALE_CHECKPOINT` | `CHECKPOINT_NOT_CACHED` |
| 4b | Cached checkpoint fails `logSigOk` | `STALE_CHECKPOINT` | `CHECKPOINT_LOG_SIG_INVALID` |
| 4c | Cached checkpoint has fewer than `threshold` valid witness signatures | `STALE_CHECKPOINT` | `CHECKPOINT_NOT_COSIGNED` |
| 5a | Cached checkpoint `root_hash` ≠ folded root (receipt root) | `FORK_DETECTED` | `CHECKPOINT_ROOT_MISMATCH` |
| 6 | **online only** — any of the online checks below fails with a conflict/absence | `NOT_IN_LOG` / `FORK_DETECTED` | see below |
| 7 | Otherwise | `VERIFIED` | `OK` |

Notes:

- Row 2 runs before row 3 and without needing a checkpoint, so a synced app can detect a mangled paper even when it has no checkpoint for this size.
- Rows 1–5 are the **offline verdict**. A successful offline verdict carries `online: {ran:false}` (or `{ran:true, ok:true}` when online checks ran and passed).
- `ISSUER_KEY_REVOKED` is only about the key being revoked *before* the printed issue date. Records issued before revocation stay `VERIFIED` (banner: key since revoked).
- A `VERIFIED` record is about integrity and inclusion, never about truth or legal validity.

### Online checks (`runOnlineChecks(receipt, offlineResult)`) — run when `navigator.onLine` and the user is on the result screen / tapped "Verify online"

Everything is fetched from the same origin with `cache: "no-store"`. Each fetched object is verified locally **before** it is used; if a fetched checkpoint is not trustworthy (bad log signature, too few witness signatures) the check is reported as *not completed*, not as a fork. Network failure at any point → stop, keep the offline verdict, show "Online check not completed — offline result shown."

1. **Latest checkpoint**: `GET /v1/checkpoint`. Verify with `verifyCheckpoint(latest, keys, threshold)` and check `latest.origin === meta.origin` (the origin cached at first sync).
   - Not trustworthy or wrong origin → online check incomplete (if origin differs, that is a different log identity → `FORK_DETECTED`, reason `ORIGIN_MISMATCH`).
2. **No rollback**: if `latest.tree_size < receipt.tree_size` → `FORK_DETECTED` (`LOG_ROLLBACK`).
3. **Consistency**: if `latest.tree_size > receipt.tree_size`: `GET /v1/consistency?from=<receipt.tree_size>&to=<latest.tree_size>` → verify with `verifyConsistency(from, to, path, receipt.root, latest.root_hash)` (use the cached checkpoint's root, which already equals the folded root). Failure, or 404/400 → `FORK_DETECTED` (`CONSISTENCY_FAILED`).
4. **Still present at the head**: `GET /v1/proof/{index}?tree_size=<latest.tree_size>` and `GET /v1/entry/{index}`.
   - 404 → `NOT_IN_LOG` (`ENTRY_MISSING`). `index >= latest.tree_size` → `NOT_IN_LOG` (`INDEX_OUT_OF_RANGE`).
   - Proof's `root_hash` ≠ `latest.root_hash` → `FORK_DETECTED` (`PROOF_ROOT_MISMATCH`).
   - `foldInclusion(leaf, index, latest.tree_size, proof.path)` must be `ok` **and** equal `latest.root_hash`, otherwise `NOT_IN_LOG` (`PROOF_INVALID`).
   - `entry.leaf !== hex(leaf)` → `NOT_IN_LOG` (`LEAF_MISMATCH`).
   - `entry.index !== index` or `proof.index !== index` → treat as `NOT_IN_LOG`.
5. All pass → keep `VERIFIED`, `online: {ran:true, ok:true, latest_size, checked_at}`. Attach lifecycle from the same `entry` response: `status` (`current` / `superseded` / `revoked`), `superseded_by_index`, `superseded_by_kind` → banners only, never a verdict change.

`verifyConsistency(first, second, path, root1, root2)` is CONTRACT §4.3 verbatim; `first === second` requires `path.length === 0 && root1 === root2`.

### Backfill banner (never changes the verdict)

When online, `entry.logged_at` is available. Compare the **IST calendar date** of `logged_at` with `issued_at`: if `logged_at` is more than 1 day after `issued_at` → amber banner "Backfilled: issued on X, logged on Y — unchanged since Y, not since X." (Offline: no banner; the app does not know `logged_at`.)

### Receipt code

`receiptCode(leaf)`: take `leaf[0..4]` as a 40-bit big-endian integer, emit 8 characters of Crockford base32 (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`), most significant first, formatted `XXXX-XXXX`. Display it on the result screen as "Receipt code — compare with the code printed on the record." It is a human convenience, never an input to any check.

## 7. Sync — how keys and checkpoints enter the cache (`sync.mjs`)

Sync is the only writer of keys/checkpoints. It runs on an explicit **Sync now** tap, and automatically once at app start if online and the last sync is older than 15 minutes. One sync at a time. All verification uses cached keys **after** merging new keys, except key substitution (below).

```
sync(fetchJson, store):
  keys = fetchJson("/v1/keys")                       // 1. keys
  for each key in keys.log_keys, keys.witness_keys, keys.issuer_keys:
      existing = store.keys[key_id]
      if existing && publicMaterial(existing) !== publicMaterial(key):   // same id, different key
          store.addAlert({kind:"KEY_SUBSTITUTION", key_id, at:now}); continue   // never overwrite
      store.upsertKey(merge(existing, key))          // new key, or status/revoked_at/not_before update only
  params = fetchJson("/v1/params")                    // origin + witness_threshold
  if meta.origin is null: meta.origin = params.origin; meta.witness_threshold = params.witness_threshold
  else if params.origin !== meta.origin: store.addAlert({kind:"ORIGIN_CHANGED", ...}); stop
  loaded = store.checkpoints in ascending tree_size
  cursor = size of last cached checkpoint, or 0          // 2. new checkpoints only
  pages  = 0
  loop:
      page = fetchJson(`/v1/checkpoints?since_size=${cursor}&limit=50`)
      for cp in page.checkpoints (ascending):
          if cp.tree_size <= cursor: fail "server returned unsorted checkpoints"; stop
          if store.hasCheckpoint(cp.tree_size):
              if store.get(cp.tree_size).root_hash !== cp.root_hash: addAlert FORK (same size, different root); stop
              cursor = cp.tree_size; continue                       // never overwrite cached checkpoint
          v = verifyCheckpoint(cp, mergedKeys, threshold)
          if !v.logSigOk: addAlert BAD_LOG_SIGNATURE; stop
          if v.witnessValid < threshold: syncNote "checkpoint N has no valid witness cosignature yet"; stop
          prev = store.latestCheckpoint()                         // largest cached size < cp.tree_size
          if prev:
              if cp.tree_size <= prev.tree_size: stop
              proof = fetchJson(`/v1/consistency?from=${prev.tree_size}&to=${cp.tree_size}`)
              if !verifyConsistency(prev.tree_size, cp.tree_size, proof.path, prev.root_hash, cp.root_hash):
                  addAlert FORK (consistency failed prev→cp); stop
          store.putCheckpoint(cp, {received_at: now, witness_valid: v.witnesses})
          cursor = cp.tree_size
      if !page.has_more: break
      if ++pages >= 20: break        // continue on next sync; UI shows partial progress
  meta.last_sync_at = now; meta.latest_known_size = page.latest_size
```

- **Add-only.** Existing checkpoints are never replaced, re-signed or deleted (except Settings → Clear all local data). A conflicting checkpoint at a cached size, a failed consistency proof, a bad log signature or a changed key for an existing `key_id` raises a permanent alert (shown on Witnesses and Home) and stops the sync. Stored checkpoints remain trusted; new ones from the bad sync are not added.
- **Witness cosignature arriving later.** A checkpoint that had no witness cosignature at the time of a sync is *skipped* and will be picked up by the next sync only if it is still the next checkpoint after `cursor`… which it is not once later checkpoints were cached. Handle it: when a page contains a checkpoint with invalid/insufficient witness signatures, stop the sync there (do not skip ahead), so the next sync retries the same size after the witness has cosigned. In practice the log auto-ticks witnesses before responding, so this is rare.
- `GET /v1/params`, `/v1/keys`, `/v1/checkpoints` are the only endpoints sync needs; `/v1/status` may be fetched for display on the Witnesses screen (alerts are not trusted, just shown).
- Sync result for the UI: `{ok, added, total, keys, latest_size, note?, alert?}`.

## 8. Evidence JSON (exported only when the user taps Export)

One JSON file, no secrets (everything in it is public or was typed in from the user's own paper). Fields:

```json
{
  "evidence_version": 1,
  "contract": "bharatlog/v1",
  "generated_at": "2027-01-20T09:12:44Z",
  "app": { "name": "Bharat Log Verifier", "version": "1.0.0" },
  "mode": "online",
  "verdict": "VERIFIED",
  "reason": "OK",
  "inputs": {
    "record_type": "land_extract_7_12",
    "issuer_key_id": "REV-HAVELI",
    "issued_at": "2027-01-14",
    "fields": { "extract_no": "DEMO-712-2027-000117", "…": "…" }
  },
  "receipt": {
    "version": 1, "record_type_code": 4, "index": 1, "tree_size": 3, "path_len": 2,
    "root_hash": "823c77…0b5f", "salt": "…", "h_doc": "…", "prev_leaf": "00…00",
    "issuer_sig": "…", "receipt_code": "WQAC-SE31"
  },
  "derived": { "h_fields": "…", "commitment_preimage": "…", "commitment": "…", "leaf": "…", "folded_root": "…" },
  "checks": [
    { "id": "issuer_key_known", "label": "Issuer key is in the saved key registry", "status": "pass", "detail": "TEH-…" },
    { "id": "issuer_signature", "status": "pass" },
    { "id": "fields_match_receipt", "label": "Typed values match the receipt", "status": "pass" },
    { "id": "issuer_key_not_revoked_before_issue", "status": "pass" },
    { "id": "checkpoint_cached", "status": "pass", "detail": "tree_size 3" },
    { "id": "checkpoint_log_signature", "status": "pass" },
    { "id": "checkpoint_witness_signatures", "status": "pass", "detail": "2 of 2 valid, threshold 1" },
    { "id": "checkpoint_matches_receipt", "status": "pass" },
    { "id": "log_grew_consistently", "status": "pass", "detail": "size 3 → 4" },
    { "id": "entry_present_at_head", "status": "pass", "detail": "size 4" },
    { "id": "lifecycle", "status": "info", "detail": "current" }
  ],
  "checkpoint": { "…assembled checkpoint used for the offline rows…" },
  "online": { "ran": true, "latest_size": 4, "latest_root": "…", "consistency_from": 3, "consistency_to": 4 },
  "lifecycle": { "status": "current", "superseded_by_index": null, "superseded_by_kind": null, "backfilled": false },
  "snapshot": { "last_sync_at": "2027-01-20T09:00:00Z", "origin": "bharat-log.vercel.app/log" },
  "not_proven": ["The contents of the record are true.", "The record is legally valid.", "The department logged every record it issued."]
}
```

- Check `status` ∈ `pass` | `fail` | `skipped` | `info`. A check that was not run is explicit (`skipped` with a reason), never silently passed.
- When `online.ran` is false (offline verdict or online check incomplete), add `"online_skipped_reason": "offline" | "network" | "untrusted_checkpoint"`.

## 9. Worked example — fixture `R1_idx1_at_3` (index 1, checkpoint A, size 3)

1. Parse QR: `qr_b64` in `fixtures.json.receipts.R1_idx1_at_3` → `{version:1, type_hint:4, index:1, tree_size:3, path_len:2, root:823c77…0b5f, …}` (267 bytes).
2. Keys from `TEST-KEYS-ONLY.json` (public halves), checkpoint A, threshold 1.
3. Type: `7/12 Land Extract`; `issued_at 2027-01-14`; fields = `records[1].fields`.
4. `h_fields`, `preimage`, `commitment`, `leaf = e5d4cc…570b`, fold with `proofs["1@3"]` → `823c77…0b5f` = receipt root = checkpoint A root.
5. Issuer signature verifies under `REV-HAVELI`'s JWK; checkpoint A log signature + witness-a + witness-b verify → 2 valid cosignatures ≥ 1.
6. Verdict `VERIFIED`, receipt code `WQAC-SE31`. Flip `annual_income_inr`-style field (any field) → folded root differs → `ALTERED`. Remove all checkpoints → `STALE_CHECKPOINT`. Replace checkpoint A with fixture B (size 4) at key 3 with its root → root mismatch → `FORK_DETECTED`. Empty key cache → `STALE_CHECKPOINT` (`NO_KEYS`).
