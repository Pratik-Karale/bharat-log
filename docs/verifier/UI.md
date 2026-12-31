# Verifier PWA — screens, states and copy

Complete UI spec for `public/verify/`. Mobile-first (360–430 px), centred column max 480 px on larger screens. Hash routes so the Android back button and refresh behave: `#/` (scan/home), `#/enter`, `#/result`, `#/checkpoints`, `#/witnesses`, `#/settings`, `#/about`. Receipt bytes, typed fields and the current result live **in memory only**; a refresh on `#/enter` or `#/result` returns to Home with a toast "Verification cleared."

Words: see `docs/GLOSSARY.md`. Buttons are verbs. Never say "tamper-proof", "immutable", "100% secure" or "blockchain".

## 0. App shell

- Top bar: title **Bharat Log Verifier** (short: **Bharat Log** on < 380 px) + connection pill right: green dot **Online** or grey **Offline** (`navigator.onLine` + `online`/`offline` events; treat as a hint — network calls decide).
- Bottom tab bar (fixed, 4 items, icon + label, `aria-current="page"`): **Verify** (`#/`), **Checkpoints** (`#/checkpoints`), **Witnesses** (`#/witnesses`), **Settings** (`#/settings`). Hidden on `#/enter` and `#/result` (focused flow; back arrow top-left returns to Home).
- "Update ready" toast when a new service worker is waiting: "A new version is ready." [Reload] (sends `SKIP_WAITING`, reloads on `controllerchange`).
- Global toast component (bottom above tab bar, 4 s, `role="status"`).
- Visual tokens: same palette as `public/shared/tokens.css` (ink `#0f172a`, muted `#64748b`, line `#e2e8f0`, surface `#fff`, page `#f8fafc`, brand `#3730a3`); verdict colours: green `#15803d` (VERIFIED), amber `#b45309` (STALE_CHECKPOINT, banners), red `#b91c1c` (ALTERED, NOT_IN_LOG, FORK_DETECTED, ISSUER_KEY_REVOKED). Verdicts always show icon + word + colour. Minimum tap target 44 px. System fonts; text ≥ 16 px on inputs (prevents iOS zoom); body 15–16 px; hashes in monospace with a copy button (tap = copy, toast "Copied").
- All strings through `t("key")` in `strings.mjs`; English complete. Hindi (`hi`) and Marathi (`mr`) are stretch.

## 1. Verify / Home — `#/`

Top to bottom:

1. **Intro**: "Check a government record" / "Scan the QR or upload the record PDF to fill in the printed values, then verify against the log."
2. **Offline strip** (only when offline): grey-blue info card "Offline — you can still verify records whose checkpoint is saved on this device."
3. **Snapshot card** (from IndexedDB `meta` + cached keys/checkpoints):
   - Synced state: "**Ready offline** · Checkpoints to size **1,042** · 2 witnesses · Synced 2 min ago" + full-width secondary button **Sync now** (spinner + "Syncing…" while running; disabled offline with helper "Connect to the internet to sync.").
   - Never synced: amber card "**Not synced yet** — sync once while online so you can verify offline later." + primary **Sync now**.
   - Stale (last sync > 24 h, or an online check saw a newer tree than cached): amber dot + "Last synced 2 days ago".
   - Sync outcome toast: "Synced — N new checkpoints (to size X)" / "Already up to date" / error text from §7 (e.g. "Couldn't reach the log. Try again."). A sync alert (§5) shows in the card as a red line "Sync stopped: conflicting history detected" with **View** → Witnesses.
4. **Primary actions**: big primary button **Upload record PDF** (file input `accept="application/pdf,.pdf"`, read on-device); secondary buttons **Scan QR code** and **Upload QR image** (file input `accept="image/*"` — no `capture` so the gallery is offered). Small helper under the buttons: "The PDF is read on this device and never uploaded." All disabled while a previous file/scan is being processed.
5. **How this works** (link → `#/about`).
6. **Recent verifications** (if any): heading + note "Saved on this device: verdict and receipt code only — never the values you typed." Up to 5 rows: verdict badge (word + colour), document type title, `#index · Receipt code XXXX-XXXX`, relative time ("5 min ago"). Tap a row → small sheet with verdict meaning, mode, when, and [OK]. No re-run. **Clear history** text-button with confirm.

### 1.1 Scanner overlay (from Scan QR code)

Full-screen overlay (`role="dialog"`, `aria-modal="true"`): dark background, live `<video playsinline muted>` in a centred square viewfinder (min(90vw, 360px)) with corner brackets, instruction "Point the camera at the QR code on the record.", hint "It can be at the top-right or bottom of the Verification Block." Buttons: **Cancel** (closes, stops tracks). If `BarcodeDetector` is unavailable or fails, decode frames with jsQR (`requestAnimationFrame` loop throttled to ~8 fps, canvas downscaled to ≤ 800 px on the long edge, `inversionAttempts: "attemptBoth"`). Torch button only if `track.getCapabilities().torch`.

- Permission denied / no camera / insecure context → close overlay and show a sheet: "Camera not available" + reason in plain words + buttons **Upload QR image** and **Close**.
- Decoded bytes: pass through `parseReceipt`. Unreadable → keep scanning and show a non-blocking red strip at the bottom "That QR code is not a Bharat Log receipt." (do not reopen the sheet for every failed frame; throttle the message to once per 3 s).
- Valid → vibrate 50 ms if supported, stop camera, navigate to `#/enter`.
- Image upload: draw the file into a canvas (downscale if > 1600 px), run jsQR. Failure: toast "No Bharat Log QR code found in that image." Success: same as camera.
- PDF upload: read the file's bytes in the page (`File.arrayBuffer`), extract the Verification Block text and embedded QR image with `pdf.mjs` (no network request; the PDF is never uploaded), decode the QR with jsQR. Success: fill the receipt and all printed values, then go to `#/enter` with toast "Details filled from the PDF. Review and verify." (some fields missing → "Filled from the PDF. Some details were missing — fill them in."). Not a PDF → "That file is not a PDF."; no Bharat Log receipt → "No Bharat Log receipt found in that PDF."; other parse errors → "Could not read that PDF. Try the QR code instead."; stay on home, re-enable the buttons.

## 2. Field entry — `#/enter`

Header: back arrow → Home (confirm: "Discard this scan?" only if fields are non-empty), title **Enter printed values**. Fields arrive empty (QR scan) or prefilled from an uploaded record PDF; every value stays editable and is validated/submitted exactly the same way.

1. **Receipt summary card** (grey, monospace values): "Receipt · entry **#1** · tree size **3** · root `823c77…0b5f` · issuer signature included". Link `<details>` "Receipt details" listing: version, record type hint, index, tree size, path length, root, salt, h_doc, prev_leaf, issuer signature (all hex/base64, copyable). (Transparency; not required to use.)
2. **Record type**: label "Document title printed on the record". Six radio cards in contract order with title + issuer code (e.g. **7/12 Land Extract** · `REV-HAVELI`). The QR's `type_hint` is pre-selected with helper: "The receipt suggests **7/12 Land Extract**. Check it matches the title printed on the record." If the user picks a different type: neutral note "The receipt suggested a different type. That's okay — the typed title is what gets checked." (No error.)
3. **Issued on**: date input, helper "From the Verification Block line **Issued on** (YYYY-MM-DD on the paper)." Native picker allowed; the stored value is always `YYYY-MM-DD`.
4. **Fields**: generated from `schemas.mjs` in schema order, labelled with the printed label.
   - `enum` → `<select>` placeholder "Select…" + values.
   - `date` → `<input type="date">`.
   - `int` / `decimal` → `<input type="text" inputmode="numeric" autocomplete="off" spellcheck="false">` (monospace).
   - `text` → `<input type="text" autocomplete="off" autocapitalize="characters" spellcheck="false">` (monospace).
   - Each has helper text: the rule in words (e.g. "Uppercase letters and spaces only", "Exactly like `M-42`", "Two decimals, e.g. `0.40`"). Never auto-correct, auto-uppercase or strip characters; only trim outer whitespace on submit. Do not store values anywhere.
   - Helper banner above the fields: "Type the values exactly as printed in the **Verification Block**. Formatting elsewhere on the document (DD/MM/YYYY dates, ₹ amounts) is not what gets checked."
5. Mode line: online → "Online — the app will also check the log's latest history." offline → "Offline — the app will check against checkpoints saved on this device." If not synced at all, amber note "No keys saved yet — sync once to be able to verify."
6. Buttons: primary **Verify record**; secondary **Scan again**. On submit: validate (`validateTyped`) → scroll/focus first invalid field with inline message; valid → run offline verdict synchronously → go to `#/result`; if online (and not "offline only" setting), show result immediately as "Offline result ready — checking the log's latest history…" and run online checks, updating the card in place.

## 3. Result — `#/result`

Order: verdict card → banners → "what this does not prove" → checks → details → actions. The verdict heading gets focus (`tabindex="-1"`) on entry, and is in an `aria-live="polite"` region when online checks later change the status line.

### 3.1 Verdict card

Colour-coded card (background tint + 4 px left border + icon):

| Verdict | Headline (VERIFIED) / explanation | Icon | Next-step hints shown under the headline |
|---|---|---|---|
| `VERIFIED` | **Verified** — "Genuine and unchanged since it was logged." | shield-check | none |
| `ALTERED` | **Altered** — "This paper does not match its log receipt. Values, or the receipt itself, were changed after it was printed." | warning | "Check that every value matches the Verification Block exactly, then edit and try again. If they do match, do not rely on this record." |
| `ISSUER_KEY_REVOKED` | **Issuer key revoked** — "The issuer's key was already revoked before this record's issue date." + dates from key (`revoked_at` UTC date) and `issued_at` | key-off | "Contact the issuing office." |
| `STALE_CHECKPOINT` | **Cannot check offline** — one of: "Sync once to load the log's keys." / "The checkpoint for tree size N is not saved on this device." / "The saved checkpoint's signatures could not be verified." | hourglass | [Sync now] primary; [Verify online] if online; [Try again] after sync. Heading is not an accusation. |
| `FORK_DETECTED` | **Conflicting history detected** — "The saved checkpoint for this receipt does not match the log (or the log could not prove it only grew). Do not rely on this record until the conflict is resolved." | split | [Export evidence] [View saved checkpoints] |
| `NOT_IN_LOG` | **Not in the log** — "The log's current history does not contain this receipt at this position." | search-x | "The receipt may be fabricated, or the log was rewritten. Export the evidence and do not rely on this record." |

Sub-line under the headline: mode chip — **Offline check** ("checked only against checkpoints saved on this device") or **Online check** ("also checked against the log's latest history") — plus `reason` in small text only inside the expandable technical details, not in the headline. Special modes:

- Online checks in flight: status line "Checking the log's latest history…" with small spinner; if they conclude, verdict card animates to the final verdict and the mode chip flips to **Online check**.
- Online requested but not completed: note card (amber) "Online check not completed — this is the offline result. Reason: no connection / the log's latest checkpoint could not be verified." + [Retry online check].
- VERIFIED offline: always show the line "When you're online, verify again to check the log's history has only grown." (with [Check online now] button when online).

### 3.2 Banners (only when online data includes the entry; each is separate from the verdict)

| Banner | Colour | Text |
|---|---|---|
| Revoked by successor | red | **Revoked** — "A revocation was logged as entry #N on <date>. This document is no longer current." |
| Superseded by correction | amber | **Superseded** — "A correction was logged as entry #N on <date>. This copy is genuine but out of date." |
| Backfilled | amber | **Backfilled** — "Issued on <issued_at>, logged on <logged_at date>. Unchanged since it was logged, not since it was issued." |
| Issuer key since revoked (key status revoked but issued before revocation) | grey | "The issuer's key has since been revoked. This record was issued before that date." |
| Log empty/offline | — | no banners offline |

### 3.3 "What this does not prove" (always present; shown open for `VERIFIED`, kept in a closed `<details>` for other verdicts)

For VERIFIED, a light grey box: "**What this proves:** this record, exactly as printed, was in the log at checkpoint size N, signed by the issuer's key [issuer key id], and the log's history has not been rewritten since. **What this does not prove:** that the contents are true, that the record is legally valid, or that the department logged every record it issued." Plus witness line: "Checkpoint cosigned by 2 of 2 witnesses (at least 1 required)."

### 3.4 Checks list (expandable `<details open>` on failure, closed on VERIFIED)

Each row: status icon (✓ green pass, ✗ red fail, – grey skipped, i info) + label + optional one-line detail.

1. Receipt read (QR format)
2. Typed values match the document's format
3. Values match the receipt → "Recomputed fingerprint reaches the receipt's root" (detail: folded root short)
4. Issuer signature is valid (`issuer_key_id`)
5. Issuer key was not revoked before the issue date
6. Checkpoint for tree size N is saved on this device
7. Checkpoint log signature is valid (`log_key_id`)
8. Checkpoint has witness cosignatures → "2 of 2 verified (at least 1 required)"
9. Saved checkpoint matches the receipt's root
10. *(online)* Log history only grew → "Consistency from size N to size M verified"
11. *(online)* Entry is still in the log at the head → "Inclusion proof at tree size M verified"
12. *(online)* Entry lifecycle → current / superseded by #N / revoked by #N
13. *(online)* Backfill check → "issued and logged on the same day" or "logged 12 days after issue"

Skipped rows say why ("not run — offline").

### 3.5 Details (closed `<details>`)

Entry #, receipt code (computed leaf-based, "compare with the code printed on the record"), leaf, folded root, checkpoint size/root/log key id, issuer key id and alg, issued_at, checked at, snapshot age ("checkpoints synced 2 h ago"); salt/h_doc/prev_leaf/issuer_sig full values with copy buttons; note body for the checkpoint.

### 3.6 Actions

- **Verify another** (primary → Home, clears memory)
- **Edit values** (secondary → `#/enter` with scanned receipt and typed values kept in memory)
- **Export evidence** (secondary → downloads `bharatlog-evidence-<index>-<YYYYMMDD-HHMMSS>.json`; also copies JSON on desktop? Just download; toast "Evidence saved.") Disabled with "Finish online check first" while checks are in flight? Allow export anytime after a verdict; if checks are in flight, export the current state with `online.ran=false`.
- **Share** (optional, `navigator.share` with verdict text only — no fields).

## 4. Checkpoints — `#/checkpoints`

- Header block: origin (monospace), "Synced <relative time>" + **Sync now** button (same states as Home), counts: "N checkpoints · M keys · storage ~X KB".
- Explainer one-liner: "A checkpoint is a signed statement of the log's size and root. Saved checkpoints are never overwritten."
- List, newest first: each row shows size (large, `#1,042`), root short + copy, "log sig ✓ · witnesses 2/2", signed time (local). Tap → detail sheet:
  - note body (3 lines, monospace, copy),
  - log signature: key id, status, "Verified on this device" ✓ + `log_signed_at`,
  - each witness cosignature: witness id, key id, signed time, ✓ valid / ✗ invalid,
  - "Consistency with previous saved checkpoint: ✓ verified when synced" (for the oldest: "First saved checkpoint"),
  - received_at.
- If any cached checkpoint fails re-verification when the screen loads (should be impossible without storage corruption): red row "Saved checkpoint failed verification" → alert.
- Empty state: "No checkpoints saved yet. Sync while online." + Sync button.

## 5. Witnesses — `#/witnesses`

- If `alerts` is non-empty: red alert cards at top (permanent until Clear all local data), each with kind title, time, plain description, technical detail in `<details>`:
  - `FORK` — "Conflicting history at size N" — cached root vs presented root; or "Consistency check failed from size A to B".
  - `KEY_SUBSTITUTION` — "A key with the same id changed" — key id, old vs new fingerprint; "The saved key was kept and the new one was ignored."
  - `BAD_LOG_SIGNATURE` — "A checkpoint from the log had an invalid signature (size N)."
  - `ORIGIN_CHANGED` — "The log identifies itself differently than before" — old vs new origin.
  - `BAD_CONSISTENCY`/`FORK` covers checkpoints.
- **Witness keys saved on this device**: list from cache: witness id, key id, status, public key short (copy), "saved <time>".
- **Last syncs** (keep last 5 in `meta` or history store): time, result (added N checkpoints / already up to date / stopped: reason), duration.
- Explainers: "Witnesses are independent cosigners. This app accepts a checkpoint only if at least 1 witness cosigned it. Witnesses refuse to sign conflicting histories and publish the proof of refusal." Button **Open public monitor** → opens `${origin}/monitor/` in a new tab (absolute URL built from cached origin: `https://<origin>`; if origin is `localhost:8000/log`, use `http://localhost:8000/monitor/`). Note: opening the monitor needs network.
- Optional: show server-reported witness list from `/v1/status` in a "Reported by the log (not verified here)" box during online sessions only.

## 6. Settings — `#/settings`

- **Verification**: toggle "Check online automatically" (default on; when off, online checks only run from the [Check online now] button).
- **Language**: English (default) / हिन्दी (stretch) / मराठी (stretch). Switching re-renders strings; data untouched.
- **Log identity** (read-only): origin, contract `bharatlog/v1`, app version, witness threshold.
- **Local data**: counts (keys, checkpoints, history items, alerts), approximate storage (if `navigator.storage.estimate`), buttons **Clear verification history** and **Clear all local data** (red; modal: "This removes all saved keys and checkpoints. You will need to sync again before you can verify. Your typed values were never saved." [Cancel] [Clear everything]). Clearing wipes IndexedDB stores and leaves the app shell cache intact; history/alerts empty; Home shows "Not synced yet".
- **Install**: on `beforeinstallprompt`, show **Install app** button; otherwise a one-line hint for iOS (Share → Add to Home Screen) and Android (menu → Install app).
- **Privacy**: "No accounts, no analytics, no third-party requests. Typed values and receipts stay in memory. Network requests go only to this site."
- **About / How verification works** → `#/about`.

## 7. About — `#/about`

Short static explainer (4 steps with tiny icons): scan → type printed block → the app recomputes the fingerprint and finds it in a signed checkpoint saved on the device → verdict. Sections: "What is a checkpoint?", "What are witnesses?", "What verification does not prove", "Who runs this?" (prototype, synthetic records), version + contract id. No external links except the monitor.

## 8. PWA mechanics

### 8.1 `manifest.webmanifest`

```json
{
  "name": "Bharat Log Verifier",
  "short_name": "Bharat Log",
  "description": "Verify the integrity of Indian government records offline.",
  "start_url": "/verify/",
  "scope": "/verify/",
  "display": "standalone",
  "background_color": "#f8fafc",
  "theme_color": "#3730a3",
  "icons": [
    { "src": "/verify/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/verify/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/verify/icons/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
```

`index.html` head: `<link rel="manifest" href="/verify/manifest.webmanifest">`, `<meta name="theme-color" content="#3730a3">`, `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`, `<link rel="icon" href="/verify/icons/favicon.svg">`, apple-touch-icon (180 px PNG, optional).

### 8.2 Service worker `sw.js` (scope `/verify/`)

- `CACHE = "bharatlog-verify-v<APP_VERSION>"`. `install`: `cache.addAll(PRECACHE)` — the app shell (index.html, style.css, app.js, every `.mjs` module, vendor files, icons, manifest) then `skipWaiting()` **only** when the page messages it (a waiting worker lets the page show "A new version is ready"). `activate`: delete other `bharatlog-verify-*` caches, `clients.claim()`.
- `fetch`: only same-origin `GET` under `/verify/` (ignore everything else — in particular never touch `/v1/`). Cache-first for precached URLs; for navigations, serve cached `/verify/index.html` on network failure. No runtime caching of API responses.
- Bump `APP_VERSION` when shipping; never cache `/v1/*`.
- Register in `app.js`: `navigator.serviceWorker.register("/verify/sw.js", { scope: "/verify/" })` only in secure contexts; tolerate absence (tests, file://).

### 8.3 IndexedDB `bharatlog-verify` (version 1)

| Store | Key | Value |
|---|---|---|
| `meta` | string (`origin`, `witness_threshold`, `last_sync_at`, `latest_known_size`, `schema_version`, `language`, `auto_online`, `last_syncs`) | plain value |
| `keys` | `key_id` | `{ key_id, role: "log"|"witness"|"issuer", alg, public_key? , public_jwk?, witness_id?, record_type?, display_name?, status, not_before, revoked_at, first_seen_at, updated_at }` |
| `checkpoints` | `tree_size` | `{ checkpoint, received_at, log_sig_ok: true, witness_valid: [{witness_id, key_id, ok}] }` |
| `history` | auto id | `{ at, verdict, record_type, index, tree_size, receipt_code, mode }` — keep last 20 |
| `alerts` | auto id | `{ at, kind, title, message, detail }` |

Never create stores or records for typed fields, receipts, evidence, screenshots. History `record_type` is stored only after the user chose it (it is a document category, not personal data).

### 8.4 Online/offline detection

`navigator.onLine` drives the pill, but every fetch is wrapped in a 8 s `AbortController` timeout; a failed fetch sets the pill to "Offline?" state until the next successful call or `online` event. Never block offline verification on connectivity checks.

## 9. Copy rules and accessibility

- Sentence case; short sentences; no acronyms without expansion on first use (QR, PWA not needed in UI; "ML-DSA-44" only inside technical details).
- Error messages say what happened and what to do next; never blame the user ("That QR code is not a Bharat Log receipt." not "Invalid input").
- Contrast ≥ 4.5:1 for text; verdict conveyed by icon + word + colour; all controls reachable by keyboard; focus visible; dialogs trap focus and close on Esc; live regions for verdict change, sync result and toasts.
- `prefers-reduced-motion`: disable card transitions; spinners become static "Working…" text.
- Test at 320 px width, 200% zoom, and landscape phone.
