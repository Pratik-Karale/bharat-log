import { verifyCheckpoint, verifyConsistency, now, jcs, hex, utf } from './verify.mjs'
const material = (k) => k.public_key ?? jcs(k.public_jwk)
const fingerprint = async (k) =>
  hex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf(material(k)))))
const titles = {
  FORK: 'Conflicting history',
  KEY_SUBSTITUTION: 'A key with the same id changed',
  BAD_LOG_SIGNATURE: 'Invalid log signature',
  ORIGIN_CHANGED: 'The log identity changed',
}
export async function sync(fetchJson, store) {
  const start = Date.now(),
    state = await store.read()
  const { meta, keys, checkpoints } = state
  const originalCount = keys.length
  const changes = { keys: [], checkpoints: [], meta: {}, alerts: [] }
  let latest_size = meta.latest_known_size,
    note = '',
    alert
  const warn = (kind, message, detail) => {
    alert = { at: now(), kind, title: titles[kind], message, detail }
    changes.alerts.push(alert)
  }
  async function load() {
    const registry = await fetchJson('/v1/keys')
    const params = await fetchJson('/v1/params')
    const origin = params.origin
    if ((meta.origin && meta.origin !== origin) || registry.origin !== origin) {
      return warn('ORIGIN_CHANGED', 'The log identifies itself differently than before.', {
        saved: meta.origin ?? registry.origin,
        presented: origin,
      })
    }
    if (
      params.contract !== 'bharatlog/v1' ||
      params.witness_threshold !== 1 ||
      typeof origin !== 'string' ||
      !origin
    )
      throw Error('Invalid log parameters')
    for (const role of ['log', 'witness', 'issuer']) {
      for (const item of registry[role + '_keys']) {
        const { key_id, alg, status, not_before, revoked_at } = item
        if (typeof key_id !== 'string' || !key_id || alg !== (role === 'issuer' ? 'ES256' : 'ML-DSA-44'))
          throw Error('Invalid key')
        const key = { key_id, role, alg, status, not_before, revoked_at }
        if (role === 'issuer') {
          const { kty, crv, x, y } = item.public_jwk
          key.public_jwk = { kty, crv, x, y }
          key.record_type = item.record_type
          key.display_name = item.display_name
        } else {
          key.public_key = item.public_key
          if (role === 'witness') key.witness_id = item.witness_id
        }
        const old = keys.find((k) => k.key_id === key_id)
        if (
          old &&
          (old.role !== role || old.witness_id !== key.witness_id || material(old) !== material(key))
        ) {
          return warn('KEY_SUBSTITUTION', 'The saved key was kept and the new one was ignored.', {
            key_id,
            saved: await fingerprint(old),
            presented: await fingerprint(key),
          })
        }
        if (old) {
          if (old.status === 'revoked' && old.revoked_at) continue
          if (['status', 'revoked_at', 'not_before'].every((field) => old[field] === key[field]))
            continue
          Object.assign(old, { status, revoked_at, not_before, updated_at: now() })
          changes.keys.push(old)
        } else {
          key.first_seen_at = key.updated_at = now()
          keys.push(key)
          changes.keys.push(key)
        }
      }
    }
    changes.meta = { origin, witness_threshold: 1, language: meta.language ?? 'en', schema_version: 1 }
    let previous = checkpoints.at(-1)?.checkpoint
    let cursor = previous?.tree_size ?? 0
    for (let pageNumber = 0; pageNumber < 20; pageNumber++) {
      const page = await fetchJson('/v1/checkpoints?since_size=' + cursor + '&limit=50')
      latest_size = page.latest_size ?? 0
      if (latest_size < cursor)
        return warn('FORK', 'The log returned an older history.', { cursor, latest_size })
      for (const cp of page.checkpoints) {
        const size = cp.tree_size
        const saved = checkpoints.find((row) => row.tree_size === size)
        if (saved && saved.checkpoint.root_hash !== cp.root_hash)
          return warn('FORK', 'Conflicting history at size ' + size, {
            saved: saved.checkpoint.root_hash,
            presented: cp.root_hash,
          })
        if (size <= cursor || size > latest_size) throw Error('Invalid checkpoint order')
        if (cp.origin !== origin)
          return warn('ORIGIN_CHANGED', 'Checkpoint origin changed.', { origin, presented: cp.origin })
        const v = verifyCheckpoint(cp, keys, 1)
        if (!v.logSigOk) return warn('BAD_LOG_SIGNATURE', 'Invalid signature at size ' + size, { size })
        if (!v.valid) {
          note = 'Checkpoint ' + size + ' is waiting for a valid witness signature.'
          return
        }
        if (previous) {
          let proof
          try {
            proof = await fetchJson('/v1/consistency?from=' + cursor + '&to=' + size)
          } catch (e) {
            if (![400, 404].includes(e.status)) throw e
          }
          if (!(await verifyConsistency(cursor, size, proof?.path, previous.root_hash, cp.root_hash)))
            return warn('FORK', 'Consistency check failed from size ' + cursor + ' to ' + size, {
              from: cursor,
              to: size,
            })
        }
        changes.checkpoints.push({
          tree_size: size,
          checkpoint: cp,
          received_at: now(),
          log_sig_ok: true,
          witness_valid: v.witnesses,
        })
        cursor = size
        previous = cp
      }
      if (!page.has_more) return
      if (!page.checkpoints.length) throw Error('Empty page')
    }
    note = 'Partial sync. Sync again to continue.'
  }
  let failed = false
  try {
    await load()
  } catch (error) {
    failed = true
    if (error.status === 404) {
      note = 'Log endpoint missing (404). Open the verifier on the same server as the /v1 API.'
    } else if (error.status === 503) {
      note = 'The log is unavailable (503). Check the server’s database connection.'
    } else {
      note = "Couldn't reach the log or read its response. Try again."
    }
  }
  if (alert || failed) {
    changes.keys = []
    changes.checkpoints = []
    changes.meta = {}
  } else Object.assign(changes.meta, { last_sync_at: now(), latest_known_size: latest_size })
  const added = changes.checkpoints.length,
    total = checkpoints.length + added
  const message =
    alert?.message ||
    note ||
    (added
      ? 'Synced — ' + added + ' new checkpoints (to size ' + latest_size + ')'
      : 'Already up to date')
  changes.meta.last_syncs = [
    { at: now(), message, duration: Date.now() - start },
    ...(meta.last_syncs ?? []),
  ].slice(0, 5)
  await store.save(changes)
  return {
    ok: !alert && !failed,
    added,
    total,
    keys: alert || failed ? originalCount : keys.length,
    latest_size,
    note,
    alert,
    message,
  }
}
