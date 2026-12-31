import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import * as v from '../public/verify/verify.mjs'
import { sync } from '../public/verify/sync.mjs'
import { readRecordPdf } from '../public/verify/pdf.mjs'
import { readUploadedPdf } from '../public/verify/ocr.mjs'
import { ml_dsa44 } from '../public/verify/vendor/noble-mldsa.js'
const require = createRequire(import.meta.url)
const jsQR = require('../public/verify/vendor/jsQR.js')
const pdfDir = new URL('./fixtures/', import.meta.url)
const pdfManifest = JSON.parse(readFileSync(new URL('manifest.json', pdfDir), 'utf8'))
const qrFromPixels = (rgba, width, height) => {
  const qr = jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' })
  return qr ? Uint8Array.from(qr.binaryData) : null
}
const readFixturePdf = (file, decoder = qrFromPixels) =>
  readRecordPdf(new Uint8Array(readFileSync(new URL(file, pdfDir))), decoder)
const pdfVerdict = (out) => {
  const validation = v.validateTyped(out.typed.record_type, out.typed.issued_at, out.typed.fields)
  assert(validation.ok, JSON.stringify(validation.errors))
  return offline(validation.inputs, out.receipt)
}
const fixture = (name) =>
  JSON.parse(readFileSync(new URL('../docs/fixtures/v1/' + name + '.json', import.meta.url)))
const f = fixture('fixtures'),
  secrets = fixture('TEST-KEYS-ONLY')
const {
  records,
  proofs,
  checkpoints: { A, B },
  tree: { roots },
} = f
const origin = A.origin,
  params = { origin, contract: 'bharatlog/v1', witness_threshold: 1 }
const pub = ({ secret_key, private_jwk, link_key, ...key }) => ({ ...key, status: 'active' })
const registry = {
  origin,
  log_keys: [pub(secrets.log)],
  witness_keys: secrets.witnesses.map(pub),
  issuer_keys: secrets.issuers.map(pub),
}
const keys = Object.entries(registry)
  .filter(([name]) => name.endsWith('_keys'))
  .flatMap(([name, items]) => items.map((key) => ({ ...key, role: name.split('_')[0] })))
const cache = {
  keys,
  meta: params,
  checkpoints: [A, B].map((checkpoint) => ({ tree_size: checkpoint.tree_size, checkpoint })),
}
const receiptBytes = Object.values(f.receipts).map((r) => v.decode(r.qr_b64))
const [raw, raw3] = receiptBytes,
  [r, r3] = receiptBytes.map(v.parseReceipt)
const record = records[1],
  path = f.consistency['3->4'].path
const flip = (x) => {
  const b = v.decode(x)
  b[0] ^= 1
  return v.b64(b)
}
const tamper = (items) => ['0'.repeat(64), ...items.slice(1)]
const badLog = { ...A, log_sig: flip(A.log_sig) }
const badWitness = {
  ...A,
  witnesses: [{ ...A.witnesses[0], sig: flip(A.witnesses[0].sig) }, A.witnesses[1]],
}
const noWitness = { ...A, witnesses: [] }
const one = { ...A, witnesses: A.witnesses.slice(0, 1) }
const sign = (size, root = roots[4], identity = origin) => {
  const note_body = identity + '\n' + size + '\n' + v.b64(v.bytes(root)) + '\n'
  const signWith = (key) => v.b64(ml_dsa44.sign(v.utf(note_body), v.decode(key.secret_key)))
  return {
    ...B,
    origin: identity,
    tree_size: size,
    root_hash: root,
    note_body,
    log_sig: signWith(secrets.log),
    witnesses: B.witnesses.map((w, i) => ({ ...w, sig: signWith(secrets.witnesses[i]) })),
  }
}
const offline = (typed = record, receipt = r, state = cache) => v.decideVerdict(receipt, typed, state)
const verdict = async (promise, expected, reason) => {
  const result = await promise
  assert.equal(result.verdict, expected)
  if (reason) assert.equal(result.reason, reason)
  return result
}
const withCheckpoint = (checkpoint, threshold = 1) =>
  offline(record, r, {
    ...cache,
    meta: { ...params, witness_threshold: threshold },
    checkpoints: [{ tree_size: 3, checkpoint }],
  })
const proof = (index) => ({ index, root_hash: roots[4], path: proofs[index + '@4'] })
const entry = (index) => ({
  index,
  leaf: records[index].leaf,
  logged_at: records[index].logged_at,
  status: index === 1 ? 'superseded' : 'current',
  superseded_by_index: index === 1 ? 3 : null,
})
const routes = {
  '/v1/keys': registry,
  '/v1/params': params,
  '/v1/checkpoint': B,
  '/v1/consistency?from=3&to=4': { path },
  '/v1/proof/1?tree_size=4': proof(1),
  '/v1/proof/3?tree_size=4': proof(3),
  '/v1/entry/1': entry(1),
  '/v1/entry/3': entry(3),
}
const fake =
  (overrides = {}) =>
  async (url) => {
    const data = { ...routes, ...overrides }[url]
    if (data instanceof Error) throw data
    if (data) return structuredClone(data)
    if (url.startsWith('/v1/checkpoints?since_size=')) {
      const cursor = Number(url.split('=')[1].split('&')[0])
      return page([A, B].filter((cp) => cp.tree_size > cursor))
    }
    throw Error(url)
  }
const page = (checkpoints) => ({ checkpoints, latest_size: 4, has_more: false })
const feed = (checkpoints) =>
  fake({
    '/v1/checkpoints?since_size=3&limit=50': page(checkpoints),
    '/v1/checkpoints?since_size=4&limit=50': page(checkpoints),
  })
function store(initial = {}) {
  const state = structuredClone({ keys: [], meta: {}, checkpoints: [], alerts: [], ...initial })
  return {
    state,
    read: async () => structuredClone(state),
    save: async (changes) => {
      Object.assign(state.meta, changes.meta)
      for (const key of changes.keys)
        state.keys = [...state.keys.filter((k) => k.key_id !== key.key_id), key]
      for (const row of changes.checkpoints)
        assert(!state.checkpoints.some((c) => c.tree_size === row.tree_size))
      state.checkpoints.push(...changes.checkpoints)
      state.alerts.push(...changes.alerts)
    },
  }
}
const online = async (override, typed = record, receipt = r) =>
  v.runOnlineChecks(await offline(typed, receipt), cache, fake(override))
const checks = async (field) => {
  for (const item of records) assert.equal((await v.computeCommitment(item, item))[field], item[field])
}
const patch = (offset, value) => {
  const copy = raw.slice()
  copy[offset] = value
  return copy
}
export const cases = [
  () => checks('h_fields'),
  async () => {
    await checks('commitment_preimage')
    await checks('commitment')
  },
  async () => {
    await checks('leaf')
    assert.equal(records[3].prev_leaf, record.leaf)
  },
  async () => {
    for (const [label, proof] of Object.entries(proofs)) {
      const [i, size] = label.split('@').map(Number)
      assert((await v.foldInclusion(records[i].leaf, i, size, proof, roots[size])).ok)
    }
  },
  async () => {
    for (const p of [tamper(r.path), proofs['2@3']])
      assert(!(await v.foldInclusion(record.leaf, 1, 3, p, r.root)).ok)
  },
  async () => assert(!(await v.foldInclusion(record.leaf, 3, 3, r.path)).ok),
  () => {
    for (const cp of [A, B]) {
      const result = v.verifyCheckpoint(cp, keys)
      assert(result.valid && result.logSigOk)
      assert.equal(result.witnessValid, 2)
    }
  },
  () => assert(!v.verifyCheckpoint(A, keys, 3).valid),
  () => {
    assert(!v.verifyCheckpoint(badLog, keys).logSigOk)
    assert.equal(v.verifyCheckpoint(badWitness, keys).witnessValid, 1)
    assert.equal(
      v.verifyCheckpoint(
        A,
        keys.filter((k) => k.key_id !== A.witnesses[0].key_id),
      ).witnessValid,
      1,
    )
  },
  () => assert(!v.verifyCheckpoint({ ...A, note_body: B.note_body }, keys).logSigOk),
  async () => {
    for (const [a, b, p, expected] of [
      [3, 4, path, true],
      [3, 4, tamper(path), false],
      [3, 3, [], true],
      [3, 3, [], false],
      [4, 3, path, false],
      [0, 3, path, false],
    ])
      assert.equal(
        await v.verifyConsistency(a, b, p, roots[3], a === b && expected ? roots[3] : roots[4]),
        expected,
      )
  },
  async () => {
    for (const item of records) {
      const key = keys.find((k) => k.key_id === item.issuer_key_id)
      assert(await v.verifyIssuerSig(key, item.issuer_sig, item.commitment))
      assert(!(await v.verifyIssuerSig(key, flip(item.issuer_sig), item.commitment)))
    }
    assert(
      !(await v.verifyIssuerSig(
        keys.find((k) => k.key_id === records[0].issuer_key_id),
        records[0].issuer_sig,
        record.commitment,
      )),
    )
  },
  () => {
    for (const [i, item] of Object.values(f.receipts).entries()) {
      const parsed = v.parseReceipt(receiptBytes[i]),
        rec = records[item.index]
      for (const field of ['index', 'tree_size']) assert.equal(parsed[field], item[field])
      for (const field of ['salt', 'prev_leaf', 'h_doc', 'issuer_sig'])
        assert.equal(parsed[field], rec[field])
      assert.deepEqual(parsed.path, proofs[item.proof_label])
      assert.equal(parsed.root, roots[item.tree_size])
      assert.equal(v.receiptCode(rec.leaf), item.receipt_code)
    }
  },
  () => {
    for (const data of [raw.slice(1), new Uint8Array([...raw, 0]), new Uint8Array()])
      assert.throws(() => v.parseReceipt(data))
  },
  () => {
    for (const data of [patch(0, 0), patch(0, 2), patch(1, 0), patch(1, 7), patch(9, 0), patch(10, 1)])
      assert.throws(() => v.parseReceipt(data))
  },
  () => {
    for (const n of [33, 255]) {
      const data = new Uint8Array(203 + 32 * n)
      data.set(raw)
      data[10] = n
      assert.throws(() => v.parseReceipt(data))
    }
  },
  () => verdict(offline(record, v.parseReceipt(patch(5, 3))), 'ALTERED', 'ROOT_MISMATCH'),
  async () => {
    const result = await verdict(offline(), 'VERIFIED', 'OK')
    assert(!result.online.ran)
    assert.equal(result.not_proven.length, 3)
    assert(!/secret_key|private_jwk|"d":/.test(JSON.stringify(result)))
    assert.equal(result.receipt.receipt_code, 'WQAC-SE31')
  },
  () => verdict(offline(records[3], r3), 'VERIFIED'),
  async () => {
    for (const change of [
      { area_hectare: '0.41' },
      { holder_name: 'SUNITA PATIL' },
      { mutation_no: 'M-44' },
    ]) {
      const result = await verdict(
        offline({ ...record, fields: { ...record.fields, ...change } }),
        'ALTERED',
        'ISSUER_SIG_INVALID',
      )
      assert.equal(result.checks.find((c) => c.id === 'fields_match_receipt').status, 'fail')
    }
  },
  () => verdict(offline({ ...record, issued_at: '2027-01-15' }), 'ALTERED', 'ISSUER_SIG_INVALID'),
  () =>
    verdict(offline(record, { ...r, issuer_sig: flip(r.issuer_sig) }), 'ALTERED', 'ISSUER_SIG_INVALID'),
  () => verdict(offline(records[0]), 'ALTERED', 'ISSUER_SIG_INVALID'),
  () =>
    verdict(
      offline({ ...record, issued_at: '2027-01-15' }, r, { ...cache, keys: [] }),
      'STALE_CHECKPOINT',
      'NO_KEYS',
    ),
  async () => {
    const empty = { ...cache, checkpoints: [] }
    await verdict(offline(record, r, empty), 'STALE_CHECKPOINT', 'CHECKPOINT_NOT_CACHED')
    await verdict(offline({ ...record, issued_at: '2027-01-15' }, r, empty), 'ALTERED')
  },
  () =>
    verdict(
      offline(record, r, { ...cache, keys: keys.filter((k) => k.key_id !== record.issuer_key_id) }),
      'ALTERED',
      'UNKNOWN_ISSUER_KEY',
    ),
  async () => {
    for (const [revoked_at, expected] of [
      ['2027-01-13T10:00:00Z', 'ISSUER_KEY_REVOKED'],
      ['2027-01-14T23:59:00Z', 'VERIFIED'],
      ['2027-01-20T00:00:00Z', 'VERIFIED'],
      [null, 'VERIFIED'],
    ]) {
      await verdict(
        offline(record, r, {
          ...cache,
          keys: keys.map((k) =>
            k.key_id === record.issuer_key_id ? { ...k, status: 'revoked', revoked_at } : k,
          ),
        }),
        expected,
      )
    }
  },
  () => verdict(withCheckpoint(badLog), 'STALE_CHECKPOINT', 'CHECKPOINT_LOG_SIG_INVALID'),
  async () => {
    for (const [cp, t] of [
      [noWitness, 1],
      [one, 2],
      [{ ...one, witnesses: [...one.witnesses, ...one.witnesses] }, 2],
    ])
      await verdict(withCheckpoint(cp, t), 'STALE_CHECKPOINT', 'CHECKPOINT_NOT_COSIGNED')
    await verdict(withCheckpoint(one), 'VERIFIED')
  },
  () => verdict(withCheckpoint(sign(3)), 'FORK_DETECTED', 'CHECKPOINT_ROOT_MISMATCH'),
  () => {
    const validate = (change, date = record.issued_at) =>
      v.validateTyped(record.record_type, date, { ...record.fields, ...change })
    for (const change of [
      { holder_name: 'Sunita R Patil' },
      { area_hectare: '0.4' },
      { mutation_date: '2026-02-30' },
      { extra: 'a' },
      { hissa: undefined },
    ])
      assert(!validate(change).ok)
    assert(!validate({}, '14/01/2027').ok)
    assert(validate({ hissa: ' 2 ' }).ok)
    assert(
      !v.validateTyped(records[0].record_type, record.issued_at, {
        ...records[0].fields,
        purpose: 'scholarship',
      }).ok,
    )
  },
  async () => {
    const db = store()
    assert((await sync(fake(), db)).ok)
    assert.equal(db.state.keys.length, 9)
    assert.equal(db.state.checkpoints.length, 2)
    assert.equal(db.state.meta.origin, origin)
    assert(db.state.meta.last_sync_at)
    assert(!db.state.alerts.length)
    for (const i of [1, 3]) {
      const result = await verdict(
        v.runOnlineChecks(await offline(records[i], i === 1 ? r : r3, db.state), db.state, fake()),
        'VERIFIED',
      )
      assert(result.online.ok)
      assert.equal(result.lifecycle.status, entry(i).status)
      assert(!result.lifecycle.backfilled)
    }
  },
  async () => {
    const db = store()
    await sync(fake(), db)
    const original = structuredClone(db.state)
    assert.equal((await sync(fake(), db)).added, 0)
    assert.deepEqual(db.state.keys, original.keys)
    assert.deepEqual(db.state.checkpoints, original.checkpoints)
    assert(!db.state.alerts.length)
  },
  async () => {
    const db = store(cache)
    assert.equal((await sync(feed([sign(4, roots[3])]), db)).alert.kind, 'FORK')
    assert.deepEqual(db.state.checkpoints, cache.checkpoints)
  },
  async () => {
    const db = store({ ...cache, checkpoints: cache.checkpoints.slice(0, 1) })
    assert.equal((await sync(feed([sign(4, roots[3])]), db)).alert.kind, 'FORK')
    assert.equal(db.state.checkpoints.length, 1)
  },
  async () => {
    const db = store({ ...cache, checkpoints: cache.checkpoints.slice(0, 1) })
    assert((await sync(feed([{ ...B, witnesses: [] }]), db)).note)
    assert(!db.state.alerts.length)
    assert.equal(db.state.checkpoints.length, 1)
    assert.equal((await sync(fake(), db)).added, 1)
  },
  async () => {
    const db = store(cache),
      changed = structuredClone(registry)
    changed.issuer_keys.find((k) => k.key_id === record.issuer_key_id).public_jwk =
      registry.issuer_keys[0].public_jwk
    assert.equal((await sync(fake({ '/v1/keys': changed }), db)).alert.kind, 'KEY_SUBSTITUTION')
    assert.deepEqual(db.state.keys, keys)
    assert.deepEqual(db.state.checkpoints, cache.checkpoints)
  },
  async () => {
    const missing = Object.assign(Error(), { status: 404 })
    for (const [url, data, reason] of [
      ['proof/1?tree_size=4', { ...proof(1), path: tamper(proof(1).path) }, 'PROOF_INVALID'],
      ['entry/1', { ...entry(1), leaf: record.h_doc }, 'LEAF_MISMATCH'],
      ['proof/1?tree_size=4', missing, 'ENTRY_MISSING'],
      ['entry/1', missing, 'ENTRY_MISSING'],
    ])
      await verdict(online({ ['/v1/' + url]: data }), 'NOT_IN_LOG', reason)
  },
  async () => {
    for (const [cp, reason] of [
      [sign(5), 'CONSISTENCY_FAILED'],
      [sign(2), 'LOG_ROLLBACK'],
      [sign(4, roots[4], 'other.test/log'), 'ORIGIN_MISMATCH'],
    ])
      await verdict(
        online({ '/v1/checkpoint': cp, '/v1/consistency?from=3&to=5': { path } }),
        'FORK_DETECTED',
        reason,
      )
  },
  async () => {
    for (const [cp, reason] of [
      [Error(), 'network'],
      [noWitness, 'untrusted_checkpoint'],
    ]) {
      const result = await verdict(online({ '/v1/checkpoint': cp }), 'VERIFIED')
      assert(!result.online.ran)
      assert.equal(result.online_skipped_reason, reason)
    }
    for (const [day, backfilled] of [
      [24, true],
      [15, false],
      [14, false],
    ]) {
      const result = await online({
        '/v1/entry/1': { ...entry(1), status: 'revoked', logged_at: '2027-01-' + day + 'T00:00:00Z' },
      })
      assert.equal(result.lifecycle.status, 'revoked')
      assert.equal(result.lifecycle.backfilled, backfilled)
    }
  },
  async () => {
    const { sha256 } = await import('../public/verify/softcrypto.mjs')
    for (const len of [0, 1, 3, 55, 56, 63, 64, 65, 119, 120, 128, 1000]) {
      const data = crypto.getRandomValues(new Uint8Array(len))
      const expected = v.hex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)))
      assert.equal(v.hex(sha256(data)), expected)
    }
    for (const item of records)
      assert.equal(v.hex(sha256(v.utf(item.commitment_preimage))), item.commitment)
  },
  async () => {
    const { verifyP256 } = await import('../public/verify/softcrypto.mjs')
    for (const item of records) {
      const key = keys.find((k) => k.key_id === item.issuer_key_id)
      assert(verifyP256(key.public_jwk, v.decode(item.issuer_sig), v.bytes(item.commitment)))
      assert(!verifyP256(key.public_jwk, v.decode(flip(item.issuer_sig)), v.bytes(item.commitment)))
      assert(!verifyP256(key.public_jwk, v.decode(item.issuer_sig), v.bytes(item.h_doc)))
    }
    for (let i = 0; i < 8; i++) {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ])
      const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
      const msg = crypto.getRandomValues(new Uint8Array(1 + i * 13))
      const sig = new Uint8Array(
        await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, msg),
      )
      assert(verifyP256(jwk, sig, msg))
      sig[(i * 2) % 64] ^= 0x40
      assert(!verifyP256(jwk, sig, msg))
    }
  },
  async () => {
    // Plain-HTTP origins have crypto.getRandomValues but no crypto.subtle.
    const real = globalThis.crypto
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { getRandomValues: real.getRandomValues.bind(real) },
    })
    try {
      assert.equal(globalThis.crypto.subtle, undefined)
      await verdict(offline(), 'VERIFIED', 'OK')
      await verdict(
        online({ '/v1/entry/3': { ...entry(3), status: 'revoked' } }),
        'VERIFIED',
      )
      const saved = store()
      const result = await sync(fake(), saved)
      assert(result.ok)
      assert.equal(result.keys, keys.length)
      assert.equal(saved.state.checkpoints.length, 2)
      assert.equal(saved.state.alerts.length, 0)
    } finally {
      Object.defineProperty(globalThis, 'crypto', descriptor)
    }
  },
  async () => {
    // PDF reader: printed Verification Block values + QR receipt from every
    // fixture PDF, including all six record types and the body-only PDF.
    for (const entry of pdfManifest) {
      const out = readFixturePdf(entry.file)
      assert.deepEqual(out.typed, entry.expected, entry.file)
      assert.deepEqual(out.missing, [], entry.file)
      if (entry.kind === 'body') {
        assert.equal(out.receipt, null, entry.file)
        assert.equal(out.receipt_code, null, entry.file)
      } else {
        assert.equal(out.receipt_code, f.receipts[entry.receipt].receipt_code, entry.file)
        assert.equal(out.receipt.index, f.receipts[entry.receipt].index, entry.file)
        assert.equal(out.receipt.tree_size, f.receipts[entry.receipt].tree_size, entry.file)
      }
    }
  },
  async () => {
    // Auto-filled PDF data verifies unattended against the fixture cache.
    await verdict(pdfVerdict(readFixturePdf('land-r1.pdf')), 'VERIFIED', 'OK')
    await verdict(pdfVerdict(readFixturePdf('land-r3.pdf')), 'VERIFIED', 'OK')
    const tampered = await pdfVerdict(readFixturePdf('tampered-income.pdf'))
    await verdict(tampered, 'ALTERED', 'ISSUER_SIG_INVALID')
    assert.notEqual(
      tampered.receipt.receipt_code,
      readFixturePdf('tampered-income.pdf').receipt_code,
    )
  },
  async () => {
    assert.throws(() => readFixturePdf('../cases.mjs'), /Not a PDF file/)
    const withQr = new Uint8Array(readFileSync(new URL('land-r1.pdf', pdfDir)))
    const noQr = readFixturePdf('land-r1.pdf', () => null)
    assert.equal(noQr.receipt, null)
    assert.equal(noQr.typed.record_type, 'land_extract_7_12')
    for (const cut of [20, 200, withQr.length >> 1, withQr.length - 20]) {
      try {
        const out = readRecordPdf(withQr.subarray(0, cut), qrFromPixels)
        assert(out && typeof out.typed === 'object')
      } catch (error) {
        assert.match(String(error.message), /PDF|filter|stream|offset|invalid/i)
      }
    }
  },
  async () => {
    // Image-only grayscale scan of the signed land fixture, rendered at 216 dpi.
    const bytes = new Uint8Array(readFileSync(new URL('land-r1-scan.pdf', pdfDir)))
    assert.equal(readRecordPdf(bytes, qrFromPixels).block, null)
    const out = await readUploadedPdf(bytes, qrFromPixels)
    assert.deepEqual(out.typed, pdfManifest.find(item => item.file === 'land-r1.pdf').expected)
    assert.deepEqual(out.missing, [])
    await verdict(pdfVerdict(out), 'VERIFIED', 'OK')
  },
  async () => {
    const bytes = new Uint8Array(readFileSync(new URL('land-r1-scan.pdf', pdfDir)))
    const out = await readUploadedPdf(bytes, qrFromPixels, image => {
      // Obscure just the holder name in the Verification Block.
      const { data, width, height } = image
      for (let y = height - 209 * 3; y < height - 198 * 3; y++) {
        data.fill(255, (y * width + 125 * 3) * 4, (y * width + 370 * 3) * 4)
      }
      return image
    })
    assert.deepEqual(out.missing, ['Holder name'])
    assert.equal(out.typed.fields.holder_name, undefined)
    assert.equal(out.typed.fields.area_hectare, '0.40')
  },
]
export async function benchmark() {
  const data = new Uint8Array(747)
  data.set(raw.slice(0, 11))
  data[10] = 17
  data[6] = 0
  data[7] = 2
  data[8] = data[9] = 0
  data.set(raw.slice(75), 555)
  const parsed = v.parseReceipt(data)
  const root = (await v.foldInclusion(record.leaf, 1, 131072, parsed.path)).root
  data.set(v.bytes(root), 555)
  const state = { ...cache, checkpoints: [{ tree_size: 131072, checkpoint: sign(131072, root) }] }
  const times = []
  for (let i = 0; i < 200; i++) {
    const start = performance.now()
    await verdict(offline(record, v.parseReceipt(data), state), 'VERIFIED')
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  console.log('P01 (ms) p50', times[99].toFixed(2), 'p95', times[189].toFixed(2))
}
export { fake, raw, record }
