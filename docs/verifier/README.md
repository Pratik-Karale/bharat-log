# Verifier PWA module (P2)

> **Owner:** P2 · **Implements in:** `public/verify/` (app) and `verifier-tests/` (tests, not deployed)
> **Contract:** [`../CONTRACT.md`](../CONTRACT.md) (frozen) · **Vectors:** [`../fixtures/v1/`](../fixtures/v1/)

The citizen's side. A static **offline-first Progressive Web App**: scan the QR printed on a record (or upload the record PDF, which fills the form on-device), check the values from its printed Verification Block, and get a verdict computed entirely on the device. It trusts a checkpoint only if the log signature and at least one witness signature verify under keys already saved on the device.

## Read in this order

| # | File | What it settles |
|---|---|---|
| 1 | [`VERIFY.md`](VERIFY.md) | The algorithm: receipt parsing, hashes, signature checks, verdict precedence, offline vs online, sync rules, evidence JSON |
| 2 | [`UI.md`](UI.md) | Every screen, state, button, copy, PWA mechanics, i18n, privacy rules |
| 3 | [`TESTS.md`](TESTS.md) | Fixture-driven tests, verdict matrix, security checks, performance, definition of done |

`docs/GLOSSARY.md` has the allowed user-facing vocabulary. Nothing in the app may use words outside it without a plain explanation.

## Tech stack and hard constraints

| Area | Choice |
|---|---|
| UI | Vanilla HTML + CSS + ES modules. **No build step, no framework, no runtime npm dependencies, no CDN.** |
| Crypto | WebCrypto (`crypto.subtle`) when available (secure contexts): SHA-256, ECDSA P-256 verify (raw `r‖s`), CSPRNG. Pure-JS fallback in `softcrypto.mjs` for plain-HTTP origins where `crypto.subtle` is undefined: SHA-256 everywhere, plus ECDSA P-256 verify in the verifier. ML-DSA-44 verify: vendored `@noble/post-quantum` 0.8.1 bundle (see below). |
| QR decode | Camera frames via `getUserMedia` + vendored `jsQR` (single file); image upload via the same decoder. |
| Record PDF | Uploaded PDFs are read entirely in the browser and never sent to the server: `pdf.mjs` extracts the Verification Block text and the embedded QR image (inflating PDF streams with vendored `fflate`), `jsQR` decodes the QR, and the form is prefilled for the user to review and verify. |
| Storage | IndexedDB `bharatlog-verify` (keys, checkpoints, history summaries, alerts, meta). **Never** typed fields, receipts or evidence. |
| Offline | Service worker precaches the app shell; all verification logic and data live in the app. |
| Network | Same-origin only (`/v1/*`), only when the user syncs or runs online checks. Zero analytics, zero external requests. |

### Vendored libraries (commit them under `public/verify/vendor/`)

1. **ML-DSA-44** — build one self-contained ES module from `@noble/post-quantum@0.8.1` (the version cross-checked against Python `dilithium-py` 1.5.1 on the fixtures) and commit it as `public/verify/vendor/noble-mldsa.js`:

   ```
   mkdir -p /tmp/noble-build && cd /tmp/noble-build && npm init -y
   npm install @noble/post-quantum@0.8.1
   echo "export { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';" > entry.js
   npx esbuild entry.js --bundle --format=esm --minify --legal-comments=inline --outfile=noble-mldsa.js
   ```

   Result: one minified ESM file (~26 KB), no bare imports, MIT licence notice kept inline, exporting `ml_dsa44`. API: `ml_dsa44.verify(signature, message, publicKey)` — **signature first** (Uint8Arrays); `ml_dsa44.sign(message, secretKey)` exists too (used only by tests). Sanity check before committing: in Node, `ml_dsa44.verify(...)` on fixture `checkpoints.A.log_sig` with the fixture log public key returns `true`, and on checkpoint B's signature against checkpoint A's note body returns `false`. Record version, source and command in `public/verify/vendor/README.md`; add the bundle to the service-worker precache list.
2. **QR decoder** — vendor `jsQR` (MIT) as `public/verify/vendor/jsQR.js` (its `dist/jsQR.js` UMD build; attach to `window.jsQR` by loading it with a classic `<script src="/verify/vendor/jsQR.js" defer>` before the module, or wrap the file into an ES module export). Record the version and source in `public/verify/vendor/README.md`.
3. **PDF inflate** — bundle `unzlibSync` from `fflate@0.8.2` (MIT) as `public/verify/vendor/fflate.js` (see `vendor/README.md` for the exact command). Used by `pdf.mjs` to inflate FlateDecode streams inside record PDFs. Record the version, source and command in `public/verify/vendor/README.md`; add the bundle to the service-worker precache list.
4. Icons/fonts: system fonts only; icons are inline SVG or PNGs you generate. No icon fonts.

### Content Security Policy (already set by hosting in `vercel.json` for `/verify/*`)

```
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:;
media-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self';
frame-ancestors 'none'; base-uri 'none'; form-action 'none'
```

Consequences: **no inline `<script>` or `<style>`, no `style="…"` attributes, no `onclick="…"`, no `eval`/`new Function`, no external fonts or images.** Toggle classes via `classList` / `hidden`; set dynamic sizes with CSS variables through `element.style.setProperty` only if strictly needed (or avoid). If the CSP blocks something legitimate, ask P3 to change `vercel.json` — do not work around it.

### File layout

```
public/verify/
  index.html                 single page shell; <script type="module" src="/verify/app.js"> + <script src="/verify/vendor/jsQR.js" defer>
  manifest.webmanifest
  sw.js                      service worker (scope /verify/)
  style.css
  app.js                     DOM, router (hash routes), rendering
  scanner.js                 camera + image upload + jsQR wrapper (DOM)
  pdf.mjs                    PURE: client-side record PDF reader — Verification Block text + embedded QR image (no DOM, no network)
  verify.mjs                 PURE: parseReceipt, computeCommitment, foldPath, verifyIssuerSig, verifyCheckpoint, verifyConsistency, decideVerdict — no DOM
  softcrypto.mjs             PURE: pure-JS SHA-256 + ES256 (P-256) verify fallback when crypto.subtle is missing (plain HTTP)
  sync.mjs                   PURE-ish sync algorithm; takes a fetch function + store so tests can drive it
  store.mjs                  IndexedDB wrapper (keys, checkpoints, history, alerts, meta)
  schemas.mjs                the six record types copied from CONTRACT §2 (static, bundled for offline)
  strings.mjs                UI strings (en; hi/mr optional) + t(key, vars)
  icons/                     icon-192.png, icon-512.png, icon-maskable-512.png, favicon.svg
  vendor/noble-mldsa.js      built bundle (do not edit) + vendor/README.md (version + build command)
  vendor/jsQR.js             vendored decoder (do not edit)
  vendor/fflate.js           vendored unzlibSync bundle for PDF streams (do not edit)
  vendor/README.md           sources, versions, licences
verifier-tests/
  run.mjs                    Node 20+ runner: imports ../public/verify/verify.mjs, sync.mjs, schemas.mjs and ../docs/fixtures/v1/fixtures.json
  cases.mjs                  case definitions (T01–T46)
  fixtures/                  record PDFs used by the PDF-reader tests + manifest.json
  make_pdf_fixtures.py       regenerates fixtures/ from docs/fixtures/v1 + server/pdf.py
  RESULTS.md                 test + benchmark numbers (P2 fills in)
```

**Why `.mjs`:** pure modules must run unchanged in the browser and in `node verifier-tests/run.mjs`. Node treats `.mjs` as ESM always; Vercel serves `.mjs` as JavaScript, and browsers don't care about the extension. DOM-only files stay `.js`. `verify.mjs` uses only `globalThis.crypto?.subtle` (falling back to pure-JS `softcrypto.mjs` when absent), `TextEncoder`, `Uint8Array` and `import { ml_dsa44 } from "./vendor/noble-mldsa.js"` (the bundle is a single self-contained ESM file with no bare imports, so it loads in both Node and browsers).

### Local development and manual testing

- Once P1's FastAPI app runs locally it serves `public/` at `/` (see `docs/server/README.md`), so `http://localhost:8000/verify/` is a full same-origin environment: `http://localhost:8000` is the API origin and the service worker works on `localhost`.
- Static-only fallback for UI work: `python3 -m http.server 5500 --directory public` → `http://localhost:5500/verify/` (no `/v1` there; sync will fail, which is itself a useful offline-state test).
- Chrome DevTools → Application → Service Workers: test "Offline" after one sync; Application → Storage → IndexedDB to confirm no fields are stored; Network tab to confirm zero third-party requests.
- Camera needs a secure context (`https://` or `localhost`). On a phone, use the deployed URL. Image-upload path must work in every environment.
- Reset state during development: Settings → Clear all local data, or DevTools → Application → Clear site data.

## Definition of done

- [ ] `node verifier-tests/run.mjs` passes T01–T40 (all verdicts, offline and online logic, sync/merge rules, vector signatures, tamper cases) with zero network.
- [ ] PWA installable (manifest + icons + service worker) and fully usable offline after one sync; app shell precached; `/v1/*` never cached by the service worker.
- [ ] Every screen/state in `UI.md` implemented; no inline script/style; CSP violations zero in the console.
- [ ] Typed fields, receipts and evidence are never written to IndexedDB, localStorage, Cache Storage or logs; history stores verdict + metadata only.
- [ ] A cached key or checkpoint is never overwritten; conflicts raise FORK / KEY_SUBSTITUTION alerts.
- [ ] Sync verifies every checkpoint signature, witness threshold, and the consistency chain in the browser.
- [ ] Performance: full verify from parsed QR + typed fields to verdict (including 3 ML-DSA verifies, ECDSA verify, ~17-hash fold) under 300 ms on a laptop and under 2 s on a mid-range phone; numbers recorded in `verifier-tests/RESULTS.md`.
- [ ] Manual phone test done: scan a real printed PDF's QR from the screen/paper, offline airplane-mode verify with a synced cache, online verify, superseded + revoked + backfilled banners, export evidence JSON.
- [ ] Hindi/Marathi UI is a **stretch goal**; English must be complete first. Strings go through `t()` from day 1.
