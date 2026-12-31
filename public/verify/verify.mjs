import { ml_dsa44 } from './vendor/noble-mldsa.js'
import { sha256 as softSha256, verifyP256 } from './softcrypto.mjs'
import { schemas } from './schemas.mjs'
export const utf = (x) => new TextEncoder().encode(x)
export const hex = (x) => Array.from(x, (b) => b.toString(16).padStart(2, '0')).join('')
export const bytes = (x) => Uint8Array.from(x.match(/../g), (b) => parseInt(b, 16))
export const b64 = (x) => btoa(String.fromCharCode(...x))
export const decode = (x) => Uint8Array.from(atob(x), (c) => c.charCodeAt(0))
export const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z')
export const jcs = (obj) => JSON.stringify(obj, Object.keys(obj).sort())
// WebCrypto is missing on plain-HTTP origins; fall back to pure JS there.
export const sha = async (x) => {
  const subtle = globalThis.crypto?.subtle
  return subtle ? new Uint8Array(await subtle.digest('SHA-256', x)) : softSha256(x)
}
const node = async (a, b) => hex(await sha(new Uint8Array([1, ...bytes(a), ...bytes(b)])))
const hash = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
export function parseReceipt(data) {
  const bad = () => {
    throw Error('Not a Bharat Log receipt')
  }
  if (!(data instanceof Uint8Array) || data.length < 203) bad()
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const [version, type_hint] = data,
    index = view.getUint32(2),
    tree_size = view.getUint32(6),
    path_len = data[10]
  if (
    version !== 1 ||
    type_hint < 1 ||
    type_hint > 6 ||
    !tree_size ||
    path_len > 32 ||
    data.length !== 203 + 32 * path_len
  )
    bad()
  let offset = 11
  const read = () => hex(data.slice(offset, (offset += 32)))
  const path = Array.from({ length: path_len }, read)
  return {
    version,
    type_hint,
    index,
    tree_size,
    path_len,
    path,
    root: read(),
    salt: read(),
    h_doc: read(),
    prev_leaf: read(),
    issuer_sig: b64(data.slice(offset)),
    length: data.length,
  }
}
const date = (x) =>
  /^\d{4}-\d\d-\d\d$/.test(x) &&
  !x.startsWith('0000') &&
  Number.isFinite(Date.parse(x)) &&
  new Date(x).toISOString().slice(0, 10) === x
export function validateTyped(record_type, issued_at, fields) {
  const schema = schemas[record_type],
    errors = {},
    clean = {}
  const trim = (x) => (typeof x === 'string' ? x.trim() : '')
  issued_at = trim(issued_at)
  if (!date(issued_at)) errors.issued_at = 'Enter a real date in YYYY-MM-DD format.'
  if (!Object.hasOwn(schemas, record_type)) errors.record_type = 'Choose a document title.'
  else {
    for (const { name, kind, pattern, values } of schema.fields) {
      const value = (clean[name] = trim(fields[name]))
      if (
        !Object.hasOwn(fields, name) ||
        !(values ? values.includes(value) : new RegExp(pattern).test(value)) ||
        (kind === 'date' && !date(value)) ||
        (pattern?.startsWith('^[A-Z][A-Z ') && value.includes('  '))
      )
        errors[name] = 'Check the printed value and format.'
    }
    for (const name of Object.keys(fields))
      if (!Object.hasOwn(clean, name)) errors[name] = 'Unexpected field.'
  }
  return {
    ok: !Object.keys(errors).length,
    errors,
    inputs: { record_type, issuer_key_id: schema?.issuer_key_id, issued_at, fields: clean },
  }
}
export async function computeCommitment(
  { record_type, issuer_key_id, issued_at, fields },
  { h_doc, prev_leaf, salt },
) {
  const h_fields = hex(await sha(utf(jcs(fields))))
  const commitment_preimage = jcs({
    v: 'bharatlog:v1',
    record_type,
    issuer_key_id,
    issued_at,
    h_doc,
    h_fields,
    prev_leaf,
    salt,
  })
  const value = await sha(utf(commitment_preimage))
  return {
    h_fields,
    commitment_preimage,
    commitment: hex(value),
    leaf: hex(await sha(new Uint8Array([0, ...value]))),
  }
}
export async function foldInclusion(leaf, index, size, path, expected) {
  let root = leaf,
    f = index,
    s = size - 1
  if (
    !Number.isSafeInteger(f) ||
    !Number.isSafeInteger(s) ||
    f < 0 ||
    f > s ||
    !hash(root) ||
    !Array.isArray(path) ||
    path.length > 53
  )
    return { root, ok: false }
  for (const sibling of path) {
    if (!hash(sibling) || !s) return { root, ok: false }
    if (f % 2 || f === s) {
      root = await node(sibling, root)
      while (f && !(f % 2)) {
        f /= 2
        s = Math.floor(s / 2)
      }
    } else root = await node(root, sibling)
    f = Math.floor(f / 2)
    s = Math.floor(s / 2)
  }
  return { root, ok: s === 0 && (!expected || root === expected) }
}
export async function verifyConsistency(first, second, path, root1, root2) {
  if (
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(second) ||
    first < 1 ||
    first > second ||
    !hash(root1) ||
    !hash(root2) ||
    !Array.isArray(path) ||
    path.length > 106 ||
    !path.every(hash)
  )
    return false
  if (first === second) return !path.length && root1 === root2
  let f = first - 1,
    s = second - 1
  while (f % 2) {
    f = Math.floor(f / 2)
    s = Math.floor(s / 2)
  }
  let a = f ? path[0] : root1,
    b = a
  for (const sibling of path.slice(f ? 1 : 0)) {
    if (!s) return false
    if (f % 2 || f === s) {
      a = await node(sibling, a)
      b = await node(sibling, b)
      while (f && !(f % 2)) {
        f /= 2
        s = Math.floor(s / 2)
      }
    } else b = await node(b, sibling)
    f = Math.floor(f / 2)
    s = Math.floor(s / 2)
  }
  return !s && a === root1 && b === root2
}
export async function verifyIssuerSig(key, signature, commitment) {
  try {
    const subtle = globalThis.crypto?.subtle
    if (!subtle) return verifyP256(key.public_jwk, decode(signature), bytes(commitment))
    const publicKey = await subtle.importKey(
      'jwk',
      key.public_jwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    return await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      decode(signature),
      bytes(commitment),
    )
  } catch {
    return false
  }
}
export function verifyCheckpoint(cp, keys, threshold = 1) {
  const { origin, tree_size, root_hash, note_body } = cp
  const noteBodyOk =
    hash(root_hash) &&
    Number.isSafeInteger(tree_size) &&
    tree_size > 0 &&
    typeof origin === 'string' &&
    !origin.includes('\n') &&
    note_body === origin + '\n' + tree_size + '\n' + b64(bytes(root_hash)) + '\n'
  const verify = (key, sig) => {
    try {
      return !!key && ml_dsa44.verify(decode(sig), utf(note_body), decode(key.public_key))
    } catch {
      return false
    }
  }
  const logSigOk =
    noteBodyOk &&
    verify(
      keys.find((k) => k.role === 'log' && k.key_id === cp.log_key_id),
      cp.log_sig,
    )
  const witnesses = (Array.isArray(cp.witnesses) ? cp.witnesses : []).map(
    ({ witness_id, key_id, sig }) => ({
      witness_id,
      key_id,
      ok: verify(
        keys.find((k) => k.role === 'witness' && k.key_id === key_id && k.witness_id === witness_id),
        sig,
      ),
    }),
  )
  const witnessValid = new Set(witnesses.filter((w) => w.ok).map((w) => w.witness_id)).size
  return {
    noteBodyOk,
    logSigOk,
    witnesses,
    witnessValid,
    valid: logSigOk && threshold >= 1 && witnessValid >= threshold,
  }
}
export function receiptCode(leaf) {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  let number = parseInt(leaf.slice(0, 10), 16),
    code = ''
  for (let i = 0; i < 8; i++) {
    code = alphabet[number % 32] + code
    number = Math.floor(number / 32)
  }
  return code.slice(0, 4) + '-' + code.slice(4)
}
export const labels = {
  receipt_read: 'Receipt read',
  format: 'Printed values match the required format',
  issuer_key_known: 'Issuer key is saved',
  issuer_signature: 'Issuer signature is valid',
  fields_match_receipt: 'Values match the receipt',
  issuer_key_not_revoked_before_issue: 'Issuer key was active on issue date',
  checkpoint_cached: 'Checkpoint saved on this device',
  checkpoint_log_signature: 'Log signature is valid',
  checkpoint_witness_signatures: 'Witness signatures',
  checkpoint_matches_receipt: 'Checkpoint matches the receipt',
  log_grew_consistently: 'Log history only grew',
  entry_present_at_head: 'Entry is still in the log',
  lifecycle: 'Entry status',
  backfill: 'Time between issue and logging',
}
export function check(result, id, ok, detail = '') {
  const row = result.checks.find((item) => item.id === id)
  row.status = ok === null ? 'info' : ok ? 'pass' : 'fail'
  row.detail = detail
  return ok
}
export async function decideVerdict(receipt, typed, { keys, checkpoints, meta }) {
  const { ok, inputs } = validateTyped(typed.record_type, typed.issued_at, typed.fields)
  if (!ok) throw Error('Invalid printed values')
  const { issuer_key_id, issued_at } = inputs
  const issuer = keys.find((k) => k.role === 'issuer' && k.key_id === issuer_key_id)
  const checkpoint = checkpoints.find((c) => c.tree_size === receipt.tree_size)?.checkpoint ?? null
  const derived = await computeCommitment(inputs, receipt)
  const folded = await foldInclusion(
    derived.leaf,
    receipt.index,
    receipt.tree_size,
    receipt.path,
    receipt.root,
  )
  const result = {
    evidence_version: 1,
    contract: 'bharatlog/v1',
    generated_at: now(),
    app: { name: 'Bharat Log Verifier', version: '1.0.4' },
    mode: 'offline',
    inputs,
    receipt: {
      ...receipt,
      record_type_code: receipt.type_hint,
      root_hash: receipt.root,
      receipt_code: receiptCode(derived.leaf),
    },
    derived: { ...derived, folded_root: folded.root },
    checkpoint,
    online: { ran: false },
    online_skipped_reason: 'offline',
    lifecycle: null,
    snapshot: { origin: meta.origin ?? null, last_sync_at: meta.last_sync_at ?? null },
    checks: Object.entries(labels).map(([id, label]) => ({
      id,
      label,
      status: 'skipped',
      detail: 'Not run',
    })),
    not_proven: [
      'The contents of the record are true.',
      'The record is legally valid.',
      'The department logged every record it issued.',
    ],
  }
  const finish = (verdict, reason) => Object.assign(result, { verdict, reason })
  const test = (id, pass, detail) => check(result, id, pass, detail)
  test('receipt_read', true)
  test('format', true)
  if (!keys.some((k) => k.role === 'log')) return finish('STALE_CHECKPOINT', 'NO_KEYS')
  if (!test('issuer_key_known', !!issuer, issuer_key_id)) return finish('ALTERED', 'UNKNOWN_ISSUER_KEY')
  const signed = await verifyIssuerSig(issuer, receipt.issuer_sig, derived.commitment)
  test('fields_match_receipt', folded.ok, folded.root)
  if (!test('issuer_signature', signed, issuer_key_id)) return finish('ALTERED', 'ISSUER_SIG_INVALID')
  if (!folded.ok) return finish('ALTERED', 'ROOT_MISMATCH')
  const revoked = issuer.status === 'revoked' && issuer.revoked_at?.slice(0, 10)
  if (!test('issuer_key_not_revoked_before_issue', !revoked || issued_at <= revoked, revoked || ''))
    return finish('ISSUER_KEY_REVOKED', 'ISSUED_AFTER_KEY_REVOKED')
  if (!test('checkpoint_cached', !!checkpoint, 'Size ' + receipt.tree_size))
    return finish('STALE_CHECKPOINT', 'CHECKPOINT_NOT_CACHED')
  const threshold = meta.witness_threshold ?? 1
  const v = verifyCheckpoint(checkpoint, keys, threshold)
  if (!test('checkpoint_log_signature', v.logSigOk, checkpoint.log_key_id))
    return finish('STALE_CHECKPOINT', 'CHECKPOINT_LOG_SIG_INVALID')
  if (
    !test(
      'checkpoint_witness_signatures',
      v.valid,
      v.witnessValid + ' of ' + v.witnesses.length + ' verified (at least ' + threshold + ' required)',
    )
  )
    return finish('STALE_CHECKPOINT', 'CHECKPOINT_NOT_COSIGNED')
  if (!test('checkpoint_matches_receipt', checkpoint.root_hash === folded.root))
    return finish('FORK_DETECTED', 'CHECKPOINT_ROOT_MISMATCH')
  return finish('VERIFIED', 'OK')
}
export async function runOnlineChecks(offline, { keys, meta }, fetchJson) {
  if (offline.verdict !== 'VERIFIED') return offline
  const result = structuredClone(offline),
    { receipt, derived } = result
  const { index, tree_size: from } = receipt
  const incomplete = (reason) => ({ ...offline, online_skipped_reason: reason })
  try {
    const cp = await fetchJson('/v1/checkpoint')
    if (!verifyCheckpoint(cp, keys, meta.witness_threshold).valid)
      return incomplete('untrusted_checkpoint')
    const to = cp.tree_size
    delete result.online_skipped_reason
    result.mode = 'online'
    result.online = {
      ran: true,
      ok: false,
      latest_size: to,
      latest_root: cp.root_hash,
      checked_at: now(),
    }
    const fail = (reason, id = 'log_grew_consistently') => {
      check(result, id, false, reason)
      return Object.assign(result, {
        reason,
        verdict:
          id === 'log_grew_consistently' || reason === 'PROOF_ROOT_MISMATCH'
            ? 'FORK_DETECTED'
            : 'NOT_IN_LOG',
      })
    }
    if (cp.origin !== meta.origin) return fail('ORIGIN_MISMATCH')
    if (to < from) return fail('LOG_ROLLBACK')
    let path = []
    if (to > from) {
      result.online.consistency_from = from
      result.online.consistency_to = to
      try {
        path = (await fetchJson('/v1/consistency?from=' + from + '&to=' + to)).path
      } catch (e) {
        if ([400, 404].includes(e.status)) return fail('CONSISTENCY_FAILED')
        throw e
      }
    }
    if (!(await verifyConsistency(from, to, path, receipt.root, cp.root_hash)))
      return fail('CONSISTENCY_FAILED')
    check(result, 'log_grew_consistently', true, 'Size ' + from + ' → ' + to)
    const missing = (reason) => fail(reason, 'entry_present_at_head')
    if (index >= to) return missing('INDEX_OUT_OF_RANGE')
    let proof, entry
    try {
      proof = await fetchJson('/v1/proof/' + index + '?tree_size=' + to)
      entry = await fetchJson('/v1/entry/' + index)
    } catch (e) {
      if (e.status === 404) return missing('ENTRY_MISSING')
      throw e
    }
    if (entry.index !== index || proof.index !== index) return missing('INDEX_OUT_OF_RANGE')
    if (proof.root_hash !== cp.root_hash) return missing('PROOF_ROOT_MISMATCH')
    if (!(await foldInclusion(derived.leaf, index, to, proof.path, cp.root_hash)).ok)
      return missing('PROOF_INVALID')
    if (entry.leaf !== derived.leaf) return missing('LEAF_MISMATCH')
    check(result, 'entry_present_at_head', true, 'Size ' + to)
    const { status, superseded_by_index = null, superseded_by_kind = null } = entry
    if (
      !['current', 'superseded', 'revoked'].includes(status) ||
      (status !== 'current' && !Number.isSafeInteger(superseded_by_index))
    )
      return incomplete('network')
    const logged_date = new Date(Date.parse(entry.logged_at) + 19800000).toISOString().slice(0, 10)
    const days = (Date.parse(logged_date) - Date.parse(result.inputs.issued_at)) / 86400000
    result.lifecycle = {
      status,
      superseded_by_index,
      superseded_by_kind,
      logged_date,
      backfilled: days > 1,
    }
    if (
      Number.isSafeInteger(superseded_by_index) &&
      superseded_by_index > index &&
      superseded_by_index < to
    ) {
      try {
        const successor = await fetchJson('/v1/entry/' + superseded_by_index)
        if (successor.index === superseded_by_index && successor.prev_index === index) {
          result.lifecycle.successor_date = new Date(Date.parse(successor.logged_at) + 19800000)
            .toISOString()
            .slice(0, 10)
        }
      } catch {
        /* The verified entry still supplies its lifecycle status. */
      }
    }
    check(
      result,
      'lifecycle',
      null,
      status + (superseded_by_index === null ? '' : ' by #' + superseded_by_index),
    )
    check(result, 'backfill', null, days + ' days')
    result.online.ok = true
    return result
  } catch {
    return incomplete('network')
  }
}
