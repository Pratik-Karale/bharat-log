import { t, helper } from './strings.mjs'
import { schemas } from './schemas.mjs'
import { openStore } from './store.mjs'
import { sync } from './sync.mjs'
import { validateTyped, decideVerdict, runOnlineChecks, verifyCheckpoint, now } from './verify.mjs'
import { scan, upload, stop, decodeQr } from './scanner.js'
import { readUploadedPdf } from './ocr.mjs'
const $ = (selector) => document.querySelector(selector)
const main = $('main'),
  sheet = $('#sheet'),
  nav = $('nav'),
  toast = $('#toast')
const tabs = {
  '': ['Verify', '▣'],
  checkpoints: ['Checkpoints', '▤'],
  witnesses: ['Witnesses', '♧'],
  settings: ['Settings', '⚙'],
}
const route = () => location.hash.slice(2)
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const short = (x) => x.slice(0, 6) + '…' + x.slice(-4)
const date = (x) => new Date(x).toLocaleString()
function age(time) {
  if (!time) return 'Never'
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(time)) / 60000))
  return mins < 1
    ? 'Just now'
    : mins < 60
      ? mins + ' min ago'
      : mins < 1440
        ? Math.floor(mins / 60) + ' h ago'
        : Math.floor(mins / 1440) + ' days ago'
}
const btn = (id, label, style = '', disabled = false) =>
  `<button type="button" data-action="${id}" class="${style}" ${disabled ? 'disabled' : ''}>${t(label)}</button>`
const card = (text, style = '') => `<section class="card ${style}">${text}</section>`
const details = (title, body, open = false) =>
  `<details ${open ? 'open' : ''}><summary>${title}</summary>${body}</details>`
const copy = (label, value, compact = false) =>
  `<div class="row"><div><small>${t(label)}</small><code>${escape(compact ? short(value) : value)}</code></div><button type="button" class="copy" data-copy="${escape(value)}" aria-label="Copy ${label}">Copy</button></div>`
const status = (verdict) =>
  verdict === 'VERIFIED' ? 'success' : verdict === 'STALE_CHECKPOINT' ? 'warn' : 'bad'
let state,
  receipt,
  typed,
  result,
  offline,
  checking = false,
  syncing = false,
  failed = false,
  install,
  waiting,
  timer,
  processing = false
addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault()
  install = event
  if (state && route() === 'settings') render()
})
const db = await openStore()
state = await db.read()
const latest = () => state.checkpoints.at(-1)?.tree_size ?? 0
const refresh = async () => {
  state = await db.read()
  render()
}
const lock = (fn) => (navigator.locks ? navigator.locks.request('bharatlog-verify', fn) : fn())
function notify(message) {
  clearTimeout(timer)
  toast.hidden = false
  toast.textContent = message
  if (waiting) toast.insertAdjacentHTML('beforeend', btn('reload', 'Reload'))
  else timer = setTimeout(() => (toast.hidden = true), 4000)
}
function connection() {
  const online = navigator.onLine && !failed
  $('#connection').classList.toggle('online', online)
  $('#connection').textContent = '● ' + (online ? 'Online' : navigator.onLine ? 'Offline?' : 'Offline')
}
async function fetchJson(path) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(path, {
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) throw Object.assign(Error('Request failed'), { status: response.status })
    const json = await response.json()
    failed = false
    return json
  } catch (error) {
    failed = !error.status
    throw error
  } finally {
    clearTimeout(timeout)
    connection()
  }
}
async function syncNow() {
  if (syncing || !navigator.onLine) return
  syncing = true
  render()
  try {
    const outcome = await lock(() => sync(fetchJson, db))
    notify(outcome.message)
    state = await db.read()
  } catch {
    notify('Unable to save checkpoints. Try again.')
  } finally {
    syncing = false
    render()
  }
}
function syncButton() {
  return (
    btn(
      'sync',
      syncing ? 'syncing' : 'sync',
      state.meta.last_sync_at ? '' : 'primary',
      syncing || !navigator.onLine,
    ) + (!navigator.onLine ? '<small>Connect to the internet to sync.</small>' : '')
  )
}
function home() {
  const { meta, alerts, history, keys } = state
  const stale =
    Date.now() - Date.parse(meta.last_sync_at) > 86400000 || meta.latest_known_size > latest()
  const ready = latest() > 0
  const snapshot = ready
    ? `<strong>${stale ? 'Last synced ' + age(meta.last_sync_at) : 'Ready offline'}</strong>Checkpoints to size ${latest().toLocaleString()} · ${keys.filter((k) => k.role === 'witness').length} witnesses${stale ? '' : ' · Synced ' + age(meta.last_sync_at)}`
    : meta.last_sync_at
      ? 'Waiting for a signed checkpoint. Sync again later.'
      : '<strong>Not synced yet</strong>Sync once while online so you can verify offline later.'
  return `<h1>Check a government record</h1><p>${t('intro')}</p>
 ${navigator.onLine ? '' : card(t('offline'), 'info')}
 ${window.isSecureContext ? '' : card('Opened without HTTPS. Verification and sync work, but offline installation and camera scanning need HTTPS.', 'info')}
 ${card(snapshot + syncButton() + (alerts.length ? '<p class="danger">Sync stopped. <a href="#/witnesses">View alerts</a></p>' : ''), ready && !stale ? '' : 'warn')}
 ${btn('pdf', 'pdf', 'primary', processing)}${btn('scan', 'scan', '', processing)}${btn('upload', 'upload', '', processing)}
 <small>${t('pdfPrivacy')}</small>
 <input type="file" accept="image/*" id="image" hidden>
 <input type="file" accept="application/pdf,.pdf" id="pdf" hidden>
 <p><a href="#/about">How this works</a></p>
 ${
   history.length
     ? `<h2>Recent verifications</h2><small>Saved on this device. Verdict and receipt code only, never the values you typed.</small>
 ${history
   .slice(-5)
   .reverse()
   .map((row, i) =>
     btn(
       'recent-' + i,
       `<span class="row"><span>${schemas[row.record_type].title}</span><span class="${status(row.verdict)}">${t(row.verdict)[0]}</span></span><small>#${row.index} · Receipt code ${row.receipt_code} · ${age(row.at)}</small>`,
     ),
   )
   .join('')}
 ${btn('clearHistory', 'Clear history', 'link')}`
     : ' '
 }`
}
function receiptDetails() {
  return ['root', 'salt', 'h_doc', 'prev_leaf', 'issuer_sig']
    .map((name, i) =>
      copy(['Root', 'Salt', 'Document hash', 'Previous leaf', 'Issuer signature'][i], receipt[name]),
    )
    .join('')
}
function fields() {
  const schema = schemas[typed.record_type]
  return schema.fields
    .map((field) => {
      const { name, label, kind, values } = field
      const input = values
        ? `<select name="${name}"><option value="">Select…</option>${values.map((x) => `<option>${x}</option>`).join('')}</select>`
        : `<input type="${kind === 'date' ? 'date' : 'text'}" name="${name}" inputmode="${kind === 'int' ? 'numeric' : kind === 'decimal' ? 'decimal' : 'text'}" autocomplete="off" autocapitalize="characters" spellcheck="false">`
      return `<label class="field">${label}${input}<small>${helper(field)}</small><span class="error" role="alert"></span></label>`
    })
    .join('')
}
function modeText() {
  return navigator.onLine && state.meta.auto_online !== false
    ? 'Online — the app will also check the log’s latest history.'
    : 'Offline — the app will check against checkpoints saved on this device.'
}
function enter() {
  const hint = Object.values(schemas).find((s) => s.code === receipt.type_hint)
  return `<h1>Enter printed values</h1>
 ${card(
   `Receipt · entry <b>#${receipt.index}</b> · tree size <b>${receipt.tree_size}</b><br>Root <code>${short(receipt.root)}</code> · issuer signature included
 ${details('Receipt details', `Version ${receipt.version} · Type hint ${receipt.type_hint} · Index ${receipt.index} · Size ${receipt.tree_size} · Path length ${receipt.path_len}` + receiptDetails())}`,
   'info',
 )}
 <form autocomplete="off" novalidate>
 <h2>Document title printed on the record</h2>
 ${Object.entries(schemas)
   .map(
     ([name, s]) =>
       `<label class="choice"><input type="radio" name="type" value="${name}" ${name === typed.record_type ? 'checked' : ''}><span>${s.title}<small>${s.issuer_key_id}</small></span></label>`,
   )
   .join('')}
 <p>${hint.code === schemas[typed.record_type].code ? 'The receipt suggests ' + hint.title + '. Check it matches the title printed on the record.' : 'The receipt suggested a different type. The title you choose is what gets checked.'}</p>
 <label class="field">Issued on<input type="date" name="issued_at"><small>From the Verification Block line “Issued on” (YYYY-MM-DD).</small><span role="alert" class="error"></span></label>
 ${card('Type the values exactly as printed in the <b>Verification Block</b>. Use the formatting in that block.', 'info')}
 ${fields()}
 <p class="mode">${modeText()}</p>
 <div id="noKeys" ${state.keys.length ? 'hidden' : ''}>${card('No keys saved yet — sync once to be able to verify.', 'warn')}</div>
 <button class="primary">Verify record</button>${btn('again', 'Scan again')}
 </form>`
}
function banners() {
  const life = result.lifecycle
  if (!life) return ''
  const { status, logged_date, superseded_by_index, successor_date } = life
  const successor = '#' + superseded_by_index + (successor_date ? ' on ' + successor_date : '')
  const revoked = state.keys.find((k) => k.key_id === result.inputs.issuer_key_id)?.status === 'revoked'
  return (
    (status === 'revoked'
      ? card(
          '<strong>Revoked</strong>Revocation entry ' +
            successor +
            '. This document is no longer current.',
          'bad',
        )
      : status === 'superseded'
        ? card(
            '<strong>Superseded</strong>Correction entry ' +
              successor +
              '. This copy is genuine but out of date.',
            'warn',
          )
        : '') +
    (life.backfilled
      ? card(
          '<strong>Backfilled</strong>Issued on ' +
            result.inputs.issued_at +
            ', logged on ' +
            logged_date +
            '. Unchanged since it was logged.',
          'warn',
        )
      : '') +
    (revoked
      ? card('The issuer’s key has since been revoked. This record was issued before that date.', 'info')
      : '')
  )
}
function resultScreen() {
  const {
    verdict,
    reason,
    derived,
    checkpoint: cp,
    checks,
    inputs,
    online,
    online_skipped_reason: skip,
  } = result
  const [title, body, icon] = t(verdict)
  const verified = verdict === 'VERIFIED',
    stale = verdict === 'STALE_CHECKPOINT'
  const explanation =
    reason === 'CHECKPOINT_NOT_CACHED'
      ? 'The checkpoint for tree size ' + receipt.tree_size + ' is not saved on this device.'
      : stale && reason !== 'NO_KEYS'
        ? 'The saved checkpoint’s signatures could not be verified.'
        : body
  const incomplete = skip && skip !== 'offline'
  const proof = verified
    ? `<p><b>What this proves</b><br>The record was in the log at checkpoint size ${receipt.tree_size}, signed by ${inputs.issuer_key_id}. ${online.ok ? 'The log proved its history only grew since then.' : 'The receipt matches the saved checkpoint.'}</p><p>Witness signatures · ${checks.find((c) => c.id === 'checkpoint_witness_signatures').detail}</p>`
    : ''
  const icons = { pass: '✓', fail: '✗', skipped: '–', info: 'i' }
  const list = checks
    .map(
      (c) =>
        `<p><b class="${c.status === 'fail' ? 'danger' : c.status === 'pass' ? 'good' : ''}">${icons[c.status]}</b> ${c.label}<small>${escape(c.status === 'skipped' && verified ? 'Not run — offline' : c.detail)}</small></p>`,
    )
    .join('')
  return `<div aria-live="polite">${card(
    `<h1 tabindex="-1">${icon} ${title}</h1><p>${explanation}</p>
 ${verdict === 'ISSUER_KEY_REVOKED' ? '<p>Issued ' + inputs.issued_at + ' · Revoked ' + escape(checks.find((c) => c.id === 'issuer_key_not_revoked_before_issue').detail) + '</p>' : ''}
 <span class="chip">${online.ran ? 'Online' : 'Offline'} check</span>
 ${checking ? '<p>' + t('checking') + '</p>' : ''}`,
    status(verdict),
  )}
 ${banners()}
 ${incomplete ? card('Online check not completed — this is the offline result. ' + (skip === 'network' ? 'Check your connection.' : 'The log’s latest checkpoint could not be verified.'), 'warn') : ''}</div>
 ${verified && !checking && !online.ran ? '<p>When you’re online, verify again to check the log’s history has only grown.</p>' : ''}
 ${verified && !checking && !online.ran && navigator.onLine ? btn('online', incomplete ? 'retry' : 'online') : ''}
 ${stale ? syncButton() + btn('retry', 'Try again') + (navigator.onLine ? btn('verifyOnline', 'Verify online', '', syncing) : '') : ''}
 ${details('What this does not prove', proof + '<p>' + t('limits') + '</p>', verified)}
 ${details('Checks', list, !verified)}
 ${details(
   'Details',
   `<p>${reason} · Entry #${receipt.index} · Issued ${inputs.issued_at}</p><p>Issuer ${inputs.issuer_key_id} · ES256<br>Checked ${date(result.generated_at)}<br>Synced ${age(result.snapshot.last_sync_at)}</p>
 ${copy('Leaf', derived.leaf)}${copy('Folded root', derived.folded_root)}${cp ? checkpointDetail(cp) : ''}${receiptDetails()}`,
 )}
 ${card('<strong>Receipt code <code>' + result.receipt.receipt_code + '</code></strong><small>Compare with the code printed on the record.</small>')}
 ${btn('home', 'Verify another', 'primary')}${btn('edit', 'Edit values')}${btn('export', 'Export evidence')}
 ${verdict === 'FORK_DETECTED' ? '<a href="#/checkpoints">View saved checkpoints</a>' : ''}`
}
function checkpointDetail(cp) {
  const v = verifyCheckpoint(cp, state.keys, state.meta.witness_threshold)
  return `<p>Size ${cp.tree_size} · ${escape(cp.log_key_id)} · ${v.logSigOk ? 'Verified on this device' : 'Invalid signature'}<br>${date(cp.log_signed_at)}</p>
 ${copy('Checkpoint root', cp.root_hash)}${copy('Signed note', cp.note_body)}
 ${v.witnesses.map((w, i) => `<p>${escape(w.witness_id)} · ${escape(w.key_id)} · ${w.ok ? '✓ Valid' : '✗ Invalid'}<small>${date(cp.witnesses[i].signed_at)}</small></p>`).join('')}`
}
function checkpoints() {
  const { keys, checkpoints, meta } = state
  return `<h1>Checkpoints</h1><code>${escape(meta.origin)}</code><p>Synced ${age(meta.last_sync_at)}</p>
 ${syncButton()}<p>${checkpoints.length} checkpoints · ${keys.length} keys · ~${Math.ceil(JSON.stringify([keys, checkpoints]).length / 1024)} KB</p>
 <p>A checkpoint is a signed statement of the log’s size and root. Saved checkpoints are never overwritten.</p>
 ${checkpoints.length ? '' : 'No checkpoints saved yet. Sync while online.'}
 ${checkpoints
   .map(({ checkpoint: cp, received_at }, i) => {
     const v = verifyCheckpoint(cp, keys, meta.witness_threshold)
     const label =
       '#' +
       cp.tree_size.toLocaleString() +
       ' · ' +
       short(cp.root_hash) +
       ' · ' +
       (v.valid
         ? '✓ Log signature · ' + v.witnessValid + '/' + v.witnesses.length + ' witnesses'
         : 'Saved checkpoint failed verification')
     return details(
       label,
       checkpointDetail(cp) +
         '<p>' +
         (i ? 'Consistency with previous checkpoint verified when synced' : 'First saved checkpoint') +
         '<br>Received ' +
         date(received_at) +
         '</p>',
     )
   })
   .reverse()
   .join('')}`
}
function witnesses() {
  const { keys, alerts, meta } = state
  return `<h1>Witnesses</h1>
 ${alerts.map((a) => card('<strong>' + escape(a.title) + '</strong>' + escape(a.message) + '<small>' + date(a.at) + '</small>' + details('Technical details', '<pre>' + escape(JSON.stringify(a.detail, null, 2)) + '</pre>'), 'bad')).join('')}
 <p>Witnesses check that the log only grew before signing a checkpoint. This app requires at least one witness signature. Witnesses publish evidence when they refuse to sign conflicting histories.</p>
 <h2>Saved witness keys</h2>
 ${
   keys
     .filter((k) => k.role === 'witness')
     .map((k) =>
       card(
         '<strong>' +
           escape(k.witness_id) +
           '</strong>' +
           escape(k.key_id) +
           ' · ' +
           escape(k.status) +
           copy('Public key', k.public_key, true) +
           '<small>Saved ' +
           date(k.first_seen_at) +
           '</small>',
       ),
     )
     .join('') || 'Sync to save witness keys.'
 }
 <h2>Last syncs</h2>
 ${(meta.last_syncs ?? []).map((row) => card(escape(row.message) + '<small>' + date(row.at) + ' · ' + row.duration + ' ms</small>')).join('') || 'No syncs yet.'}
 <a href="/monitor/" target="_blank" rel="noopener">Open public monitor</a><small>Requires a connection.</small>`
}
function settings() {
  const { meta, keys, history, alerts } = state
  return `<h1>Settings</h1><label class="choice"><input type="checkbox" id="auto" ${meta.auto_online === false ? '' : 'checked'}>Check online automatically</label>
 <p>Language · English</p>
 <h2>Log identity</h2><code>${escape(meta.origin ?? 'Not synced yet')}</code><p>bharatlog/v1 · App 1.0.4 · Witness threshold ${meta.witness_threshold ?? 1}</p>
 <h2>Local data</h2><p>${keys.length} keys · ${state.checkpoints.length} checkpoints · ${history.length} history items · ${alerts.length} alerts</p>
 ${btn('clearHistory', 'Clear verification history')}${btn('clear', 'Clear all local data', 'danger')}
 <h2>Install</h2>${install ? btn('install', 'Install app') : '<p>On iOS, use Share → Add to Home Screen. On Android, use the browser menu → Install app.</p>'}
 <h2>Privacy</h2><p>${t('privacy')}</p><a href="#/about">How verification works</a>`
}
function about() {
  return `<h1>How verification works</h1><ol><li>Scan the record’s QR code.</li><li>Type the printed Verification Block.</li><li>The app recomputes a fingerprint and checks it against a signed checkpoint.</li><li>Read the verdict and compare the receipt code.</li></ol>
 <h2>What is a checkpoint?</h2><p>A signed summary of the log’s size and fingerprint. You can use saved checkpoints offline.</p>
 <h2>What are witnesses?</h2><p>Witnesses check the log’s history before adding their signatures.</p>
 <h2>What verification does not prove</h2><p>${t('limits')}</p>
 <h2>Who runs this?</h2><p>Bharat Log is a hackathon prototype for synthetic records. The log and both witnesses run in the same deployment.</p>
 <small>Version 1.0.4 · bharatlog/v1</small><a href="#/">Back to Verify</a>`
}
const screens = { '': home, enter, result: resultScreen, settings, about, checkpoints, witnesses }
function render() {
  connection()
  const page = route()
  const focus = page === 'enter' || page === 'result'
  nav.hidden = focus
  $('#back').hidden = !focus
  nav.innerHTML = Object.entries(tabs)
    .map(
      ([name, [title, icon]]) =>
        `<a href="#/${name}" ${page === name ? 'aria-current="page"' : ''}><span aria-hidden="true">${icon}</span>${title}</a>`,
    )
    .join('')
  if (page === 'enter' && $('form')) {
    const message = main.querySelector('.mode')
    if (message) message.textContent = modeText()
    $('#noKeys').hidden = state.keys.length > 0
    return
  }
  main.innerHTML = (Object.hasOwn(screens, page) ? screens[page] : home)()
  if (page === 'enter') {
    const form = $('form')
    for (const [name, value] of Object.entries({ ...typed.fields, issued_at: typed.issued_at }))
      form.elements.namedItem(name).value = value
    form.oninput = (event) => {
      const { name, value } = event.target
      if (name === 'type') {
        typed.record_type = value
        typed.fields = {}
        main.replaceChildren()
        render()
        $('input:checked').focus()
        return
      }
      if (name === 'issued_at') typed.issued_at = value
      else typed.fields[name] = value
      const field = event.target.closest('.field')
      if (field && event.target.getAttribute('aria-invalid') === 'true') {
        event.target.setAttribute('aria-invalid', 'false')
        const error = field.querySelector('.error')
        if (error) error.textContent = ''
      }
    }
    form.onsubmit = (event) => {
      event.preventDefault()
      verify().catch(() => notify('Verification failed. Try again.'))
    }
  }
  if (page === 'settings')
    $('#auto').onchange = async (event) => {
      await db.save({ meta: { auto_online: event.target.checked } })
      await refresh()
    }
  if (page === '')
    $('#image').onchange = async (event) => {
      const file = event.target.files[0]
      if (!file) return
      processing = true
      render()
      try {
        const scanned = await upload(file)
        if (scanned && route() === '') accept(scanned)
        else notify(t('invalid'))
      } catch {
        notify(t('invalid'))
      } finally {
        processing = false
        if (route() === '') render()
      }
    }
  if (page === '')
    $('#pdf').onchange = async (event) => {
      const file = event.target.files[0]
      if (!file) return
      processing = true
      render()
      try {
        // The PDF stays in this tab: bytes are parsed and its QR image is
        // decoded locally, then the form is filled for the user to verify.
        const parsed = await readUploadedPdf(new Uint8Array(await file.arrayBuffer()), decodeQr)
        if (route() !== '') return
        if (!parsed.receipt) {
          notify(t('invalidPdf'))
          return
        }
        accept(parsed.receipt, parsed.typed)
        notify(parsed.missing.length ? t('pdfPartial') : t('pdfFilled'))
      } catch (error) {
        notify(error?.message === 'Not a PDF file' ? t('notPdf') : t('badPdf'))
      } finally {
        processing = false
        if (route() === '') render()
      }
    }
}
function reset() {
  receipt = typed = result = offline = null
  checking = false
}
function navigate() {
  stop()
  sheet.close()
  const page = route()
  if ((page === 'enter' && !receipt) || (page === 'result' && !result)) {
    notify('Verification cleared.')
    location.replace('#/')
    return
  }
  if (page !== 'enter' && page !== 'result') reset()
  main.replaceChildren()
  render()
  scrollTo(0, 0)
  if (page === 'result' || page === 'enter') {
    const heading = $('h1')
    heading.tabIndex = -1
    heading.focus()
  }
  if (page === 'checkpoints') checkSaved()
}
async function checkSaved() {
  const failed = state.checkpoints.filter(
    (row) => !verifyCheckpoint(row.checkpoint, state.keys, state.meta.witness_threshold).valid,
  )
  const alerts = failed
    .filter(
      (row) => !state.alerts.some((a) => a.kind === 'BAD_CHECKPOINT' && a.detail.size === row.tree_size),
    )
    .map((row) => ({
      at: now(),
      kind: 'BAD_CHECKPOINT',
      title: 'Saved checkpoint failed verification',
      message: 'Check the saved signatures at size ' + row.tree_size,
      detail: { size: row.tree_size },
    }))
  if (alerts.length) {
    await db.save({ alerts })
    await refresh()
  }
}
function accept(value, prefilled) {
  reset()
  receipt = value
  const fromReceipt = Object.keys(schemas).find((name) => schemas[name].code === value.type_hint)
  typed = prefilled
    ? {
        record_type: Object.hasOwn(schemas, prefilled.record_type) ? prefilled.record_type : fromReceipt,
        issued_at: prefilled.issued_at ?? '',
        fields: { ...prefilled.fields },
      }
    : { record_type: fromReceipt, issued_at: '', fields: {} }
  navigator.vibrate?.(50)
  location.hash = '/enter'
}
function modal(title, content, action = '', label = '') {
  sheet.innerHTML =
    '<h2>' +
    title +
    '</h2>' +
    content +
    (action ? btn(action, label, 'primary') : '') +
    btn('close', action ? 'Cancel' : 'OK')
  sheet.setAttribute('aria-label', title)
  sheet.showModal()
}
async function verify(force = false) {
  const validation = validateTyped(typed.record_type, typed.issued_at, typed.fields)
  if (!validation.ok) {
    for (const field of main.querySelectorAll('.field')) {
      const input = field.querySelector('input,select')
      const error = validation.errors[input.name]
      field.querySelector('.error').textContent = error ?? ''
      input.setAttribute('aria-invalid', !!error)
    }
    $('[aria-invalid=true]')?.focus()
    notify('Check the highlighted fields.')
    return
  }
  const currentReceipt = receipt
  const checked = await decideVerdict(currentReceipt, validation.inputs, state)
  if (receipt !== currentReceipt) return
  result = offline = checked
  location.hash = '/result'
  if (checked.verdict === 'VERIFIED' && navigator.onLine && (force || state.meta.auto_online !== false))
    await onlineCheck()
  else await saveHistory(checked)
}
async function onlineCheck() {
  if (checking) return
  const current = offline
  checking = true
  if (route() === 'result') render()
  const updated = await runOnlineChecks(current, state, fetchJson)
  if (current !== offline) return
  checking = false
  result = updated
  if (updated.online.latest_size > state.meta.latest_known_size)
    await lock(async () => {
      const { meta } = await db.read()
      if (meta.origin === updated.snapshot.origin && updated.online.latest_size > meta.latest_known_size)
        await db.save({ meta: { latest_known_size: updated.online.latest_size } })
    })
  await saveHistory(updated)
}
async function saveHistory(value) {
  const { verdict, mode, inputs, receipt } = value
  await db.history({
    at: now(),
    verdict,
    mode,
    record_type: inputs.record_type,
    index: receipt.index,
    tree_size: receipt.tree_size,
    receipt_code: receipt.receipt_code,
  })
  await refresh()
}
function download() {
  const link = document.createElement('a')
  const timestamp = now().replace(/[-:Z]/g, '').replace('T', '-')
  link.download = 'bharatlog-evidence-' + receipt.index + '-' + timestamp + '.json'
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify({ ...result, generated_at: now() }, null, 2)], {
      type: 'application/json',
    }),
  )
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  notify('Evidence saved.')
}
const actions = {
  sync: syncNow,
  scan: () =>
    scan(accept, (reason) => modal(t('camera'), '<p>' + reason + '</p>', 'upload', t('upload'))),
  upload: () => $('#image').click(),
  pdf: () => $('#pdf').click(),
  close: () => sheet.close(),
  online: onlineCheck,
  retry: () => verify(),
  verifyOnline: async () => {
    await syncNow()
    if (typed) await verify(true)
  },
  export: download,
  home: () => (location.hash = '/'),
  edit: () => {
    offline = null
    checking = false
    location.hash = '/enter'
  },
  again: () => {
    location.hash = '/'
    addEventListener('hashchange', actions.scan, { once: true })
  },
  clearHistory: () =>
    modal(
      'Clear verification history?',
      '<p>This removes recent results from this device.</p>',
      'removeHistory',
      'Clear history',
    ),
  clear: () =>
    modal(
      'Clear all local data?',
      '<p>This removes all saved keys and checkpoints. You will need to sync again before you can verify. Your typed values were never saved.</p>',
      'removeAll',
      'Clear everything',
    ),
  removeHistory: async () => {
    await db.clear(false)
    await refresh()
  },
  removeAll: async () => {
    await lock(() => db.clear(true))
    reset()
    await refresh()
  },
  install: async () => {
    await install.prompt()
    install = null
    render()
  },
  reload: () => waiting.postMessage('SKIP_WAITING'),
}
document.addEventListener('click', async (event) => {
  const button = event.target.closest('button')
  if (!button) return
  if (button.dataset.copy) {
    try {
      await navigator.clipboard.writeText(button.dataset.copy)
      notify('Copied')
    } catch {
      notify('Copy unavailable. Select the text manually.')
    }
    return
  }
  const action = button.dataset.action
  if (!action) return
  if (sheet.open) sheet.close()
  if (action.startsWith('recent-')) {
    const row = state.history.at(-1 - Number(action.slice(7)))
    const [title, body] = t(row.verdict)
    modal(title, '<p>' + body + '</p>' + row.mode + ' · ' + date(row.at))
  } else await actions[action]()
})
$('#back').onclick = () => {
  if (route() === 'enter' && (typed.issued_at || Object.values(typed.fields).some(Boolean)))
    modal('Discard this scan?', '', 'home', 'Discard')
  else actions.home()
}
addEventListener('hashchange', navigate)
for (const event of ['online', 'offline'])
  addEventListener(event, () => {
    failed = false
    render()
  })
if (isSecureContext && navigator.serviceWorker) {
  navigator.serviceWorker
    .register('/verify/sw.js', { scope: '/verify/' })
    .then((reg) => {
      const update = () => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          waiting = reg.waiting
          notify('A new version is ready.')
        }
      }
      update()
      reg.onupdatefound = () => reg.installing?.addEventListener('statechange', update)
      navigator.serviceWorker.oncontrollerchange = () => {
        if (waiting) location.reload()
      }
    })
    .catch(() => notify('Offline app installation failed.'))
}
navigate()
if (
  navigator.onLine &&
  (!state.meta.last_sync_at || Date.now() - Date.parse(state.meta.last_sync_at) > 900000)
)
  syncNow()
