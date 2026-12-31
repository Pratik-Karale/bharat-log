// Client-side reader for Bharat Log record PDFs (the files issued by the
// issuer console). It extracts the Verification Block text and the embedded QR
// image in the browser, so the record PDF never leaves the user's device.
//
// PURE module: no DOM, no network. Takes bytes + a QR decode callback, returns
// the receipt and the printed values ready for validateTyped / decideVerdict.

import { unzlibSync } from './vendor/fflate.js'
import { parseReceipt } from './verify.mjs'
import { schemas } from './schemas.mjs'

// Byte-preserving latin1 string: char codes 0..255 equal the input bytes, so
// string indexes are byte offsets and literal-string escapes stay intact.
function latin1(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return out
}
const win1252 = new TextDecoder('windows-1252')
const isWs = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32
const isDelimiter = (c) =>
  c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25

// --- PDF object scan ------------------------------------------------------

// Finds the end of a << ... >> dictionary starting at `start`, skipping
// literal strings, hex strings and comments.
function scanDict(text, start) {
  let depth = 0
  let i = start
  while (i < text.length) {
    const c = text[i]
    if (c === '(') {
      let parens = 0
      while (i < text.length) {
        const ch = text[i]
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === '(') parens++
        else if (ch === ')') {
          parens--
          if (parens === 0) {
            i++
            break
          }
        }
        i++
      }
      continue
    }
    if (c === '%') {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++
      continue
    }
    if (c === '<' && text[i + 1] === '<') {
      depth++
      i += 2
      continue
    }
    if (c === '>' && text[i + 1] === '>') {
      depth--
      i += 2
      if (depth === 0) return i
      continue
    }
    if (c === '<') {
      i++
      while (i < text.length && text[i] !== '>') i++
      i++
      continue
    }
    i++
  }
  return -1
}

const dictNumber = (dict, key) => {
  const m = new RegExp('/' + key + '\\s+(\\d+)').exec(dict)
  return m ? Number(m[1]) : null
}

function parseObjects(bytes, text) {
  const objects = new Map()
  const header = /(\d+)\s+(\d+)\s+obj\b/g
  let m
  while ((m = header.exec(text))) {
    const num = m[1]
    let i = header.lastIndex
    while (i < text.length && isWs(text.charCodeAt(i))) i++
    if (text[i] !== '<' || text[i + 1] !== '<') {
      const simple = /^\s*(\d+)\s+endobj/.exec(text.slice(i, i + 64))
      if (simple) objects.set(num, { num, dict: null, value: simple[1] })
      continue
    }
    const end = scanDict(text, i)
    if (end < 0) break
    const dict = text.slice(i, end)
    let j = end
    while (j < text.length && isWs(text.charCodeAt(j))) j++
    let streamStart = null
    let streamEnd = null
    let length = null
    let lengthRef = null
    if (text.startsWith('stream', j) && (j + 6 >= text.length || /[\r\n]/.test(text[j + 6]))) {
      let k = j + 6
      if (text[k] === '\r') k++
      if (text[k] === '\n') k++
      streamStart = k
      const lm = /\/Length\s+(\d+)(\s+\d+\s+R)?/.exec(dict)
      if (lm && lm[2]) lengthRef = lm[1]
      else if (lm) length = Number(lm[1])
      const endstream = text.indexOf('endstream', streamStart)
      if (length != null) streamEnd = streamStart + length
      else if (endstream >= 0) {
        streamEnd = endstream
        while (streamEnd > streamStart && isWs(text.charCodeAt(streamEnd - 1))) streamEnd--
      } else streamEnd = text.length
      const after = text.indexOf('endstream', Math.max(streamEnd, endstream >= 0 ? 0 : streamStart))
      header.lastIndex = after < 0 ? Math.max(streamEnd, header.lastIndex) : after + 9
    } else header.lastIndex = end

    const obj = { num, dict, streamStart, streamEnd, length, lengthRef }
    const filter = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dict)
    obj.filters = filter ? Array.from(filter[1].matchAll(/\/([A-Za-z0-9]+)/g), (x) => x[1]) : []
    const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(dict)
    obj.contents = contents
      ? Array.from(contents[1].matchAll(/(\d+)\s+\d+\s+R\b/g), (x) => x[1])
      : []
    obj.isPage = /\/Type\s*\/Page(?![A-Za-z])/.test(dict)
    obj.isImage = /\/Subtype\s*\/Image\b/.test(dict)
    obj.width = dictNumber(dict, 'Width')
    obj.height = dictNumber(dict, 'Height')
    obj.bits = dictNumber(dict, 'BitsPerComponent')
    const cs = /\/ColorSpace\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dict)
    obj.colorSpace = cs ? cs[1] : ''
    const smask = /\/SMask\s+(\d+)\s+\d+\s+R/.exec(dict)
    obj.smask = smask ? smask[1] : null
    objects.set(num, obj)
  }
  for (const obj of objects.values()) {
    if (obj.streamStart == null) continue
    if (obj.length == null && obj.lengthRef)
      obj.length = Number(objects.get(obj.lengthRef)?.value ?? 0) || null
    if (obj.length == null) obj.length = obj.streamEnd - obj.streamStart
  }
  return objects
}

// --- Stream filters -------------------------------------------------------

function ascii85Decode(data) {
  const out = []
  let i = 0
  while (i < data.length && isWs(data[i])) i++
  if (data[i] === 0x3c && data[i + 1] === 0x7e) i += 2
  let group = []
  for (; i < data.length; i++) {
    const b = data[i]
    if (b === 0x7e) break
    if (isWs(b)) continue
    if (b === 0x7a && !group.length) {
      out.push(0, 0, 0, 0)
      continue
    }
    if (b < 33 || b > 117) throw Error('Invalid ASCII85 stream')
    group.push(b - 33)
    if (group.length === 5) {
      let v = 0
      for (const d of group) v = v * 85 + d
      out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255)
      group = []
    }
  }
  if (group.length > 1) {
    const count = group.length - 1
    for (let k = group.length; k < 5; k++) group.push(84)
    let v = 0
    for (const d of group) v = v * 85 + d
    const tail = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]
    for (let k = 0; k < count; k++) out.push(tail[k])
  }
  return Uint8Array.from(out)
}

function asciiHexDecode(data) {
  let hex = ''
  for (let i = 0; i < data.length; i++) {
    const b = data[i]
    if (b === 0x3e) break
    if (isWs(b)) continue
    hex += String.fromCharCode(b)
  }
  if (hex.length % 2) hex += '0'
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

function decodeStream(bytes, obj, jpeg = false) {
  if (obj.streamStart == null) return new Uint8Array(0)
  let data = bytes.subarray(obj.streamStart, obj.streamStart + obj.length)
  for (const filter of obj.filters) {
    if (jpeg && filter === 'DCTDecode') return data
    if (filter === 'FlateDecode' || filter === 'Fl') data = unzlibSync(data)
    else if (filter === 'ASCII85Decode' || filter === 'A85') data = ascii85Decode(data)
    else if (filter === 'ASCIIHexDecode' || filter === 'AHx') data = asciiHexDecode(data)
    else throw Error('Unsupported PDF filter: ' + filter)
  }
  return data
}

// --- Text extraction ------------------------------------------------------

function readLiteral(s, start) {
  const out = []
  let i = start + 1
  let depth = 1
  while (i < s.length) {
    const c = s.charCodeAt(i)
    if (c === 0x5c) {
      i++
      const e = s[i]
      if (e === undefined) break
      if (e === 'n') {
        out.push(10)
        i++
      } else if (e === 'r') {
        out.push(13)
        i++
      } else if (e === 't') {
        out.push(9)
        i++
      } else if (e === 'b') {
        out.push(8)
        i++
      } else if (e === 'f') {
        out.push(12)
        i++
      } else if (e === '\r') {
        i++
        if (s[i] === '\n') i++
      } else if (e === '\n') i++
      else if (e >= '0' && e <= '7') {
        let oct = ''
        for (let k = 0; k < 3 && s[i] >= '0' && s[i] <= '7'; k++, i++) oct += s[i]
        out.push(parseInt(oct, 8) & 255)
      } else {
        out.push(e.charCodeAt(0) & 255)
        i++
      }
      continue
    }
    if (c === 0x28) {
      depth++
      out.push(c)
      i++
      continue
    }
    if (c === 0x29) {
      depth--
      i++
      if (depth === 0) break
      out.push(c)
      continue
    }
    out.push(c & 255)
    i++
  }
  return { bytes: out, next: i }
}

function tokenize(s) {
  const tokens = []
  const n = s.length
  let i = 0
  while (i < n) {
    const c = s.charCodeAt(i)
    if (isWs(c)) {
      i++
      continue
    }
    if (c === 0x25) {
      while (i < n && s[i] !== '\n' && s[i] !== '\r') i++
      continue
    }
    if (c === 0x28) {
      const lit = readLiteral(s, i)
      tokens.push({ t: 'str', v: lit.bytes })
      i = lit.next
      continue
    }
    if (c === 0x3c) {
      if (s[i + 1] === '<') {
        tokens.push({ t: 'dict' })
        i += 2
        continue
      }
      let j = i + 1
      let hex = ''
      while (j < n && s[j] !== '>') {
        if (!isWs(s.charCodeAt(j))) hex += s[j]
        j++
      }
      if (hex.length % 2) hex += '0'
      const arr = []
      for (let k = 0; k < hex.length; k += 2) arr.push(parseInt(hex.slice(k, k + 2), 16) & 255)
      tokens.push({ t: 'str', v: arr })
      i = j + 1
      continue
    }
    if (c === 0x3e && s[i + 1] === '>') {
      tokens.push({ t: 'dictEnd' })
      i += 2
      continue
    }
    if (c === 0x5b || c === 0x5d) {
      tokens.push({ t: c === 0x5b ? '[' : ']' })
      i++
      continue
    }
    if (c === 0x2f) {
      let j = i + 1
      while (j < n && !isWs(s.charCodeAt(j)) && !isDelimiter(s.charCodeAt(j))) j++
      tokens.push({ t: 'name', v: s.slice(i + 1, j) })
      i = j
      continue
    }
    if (isDelimiter(c)) {
      i++
      continue
    }
    let j = i
    while (j < n && !isWs(s.charCodeAt(j)) && !isDelimiter(s.charCodeAt(j))) j++
    const word = s.slice(i, j)
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) tokens.push({ t: 'num', v: parseFloat(word) })
    else tokens.push({ t: 'op', v: word })
    i = j
  }
  return tokens
}

function extractTextRuns(content, page) {
  const runs = []
  let stack = []
  let array = null
  let font = ''
  let size = 0
  let leading = 0
  let x = 0
  let y = 0
  let lineX = 0
  let lineY = 0
  const show = (bytes) => {
    const text = win1252.decode(Uint8Array.from(bytes))
    if (text.trim()) runs.push({ page, x, y, font, size, text })
  }
  for (const tok of tokenize(content)) {
    if (tok.t === '[') {
      array = []
      continue
    }
    if (tok.t === ']') {
      stack.push({ t: 'array', v: array ?? [] })
      array = null
      continue
    }
    if (array) {
      array.push(tok)
      continue
    }
    if (tok.t !== 'op') {
      stack.push(tok)
      continue
    }
    const operands = stack
    stack = []
    const numbers = operands.filter((o) => o.t === 'num')
    if (tok.v === 'BT') {
      x = y = lineX = lineY = 0
    } else if (tok.v === 'Tf') {
      const name = operands.find((o) => o.t === 'name')
      if (name) font = name.v
      if (numbers.length) size = numbers[numbers.length - 1].v
    } else if (tok.v === 'TL') {
      if (numbers.length) leading = numbers[numbers.length - 1].v
    } else if (tok.v === 'Tm') {
      if (numbers.length >= 6) {
        x = lineX = numbers[4].v
        y = lineY = numbers[5].v
      }
    } else if (tok.v === 'Td' || tok.v === 'TD') {
      if (numbers.length >= 2) {
        lineX += numbers[0].v
        lineY += numbers[1].v
        x = lineX
        y = lineY
        if (tok.v === 'TD') leading = -numbers[1].v
      }
    } else if (tok.v === 'T*') {
      lineY -= leading
      x = lineX
      y = lineY
    } else if (tok.v === 'Tj' || tok.v === "'" || tok.v === '"') {
      if (tok.v !== 'Tj') {
        lineY -= leading
        x = lineX
        y = lineY
      }
      const s = operands[operands.length - 1]
      if (s && s.t === 'str') show(s.v)
    } else if (tok.v === 'TJ') {
      const arr = operands.find((o) => o.t === 'array')
      if (arr) {
        const bytes = []
        for (const item of arr.v) if (item.t === 'str') bytes.push(...item.v)
        if (bytes.length) show(bytes)
      }
    }
  }
  return runs
}

// --- Verification Block ---------------------------------------------------

function findBlock(runs) {
  for (const heading of runs) {
    if (heading.text.trim() !== 'VERIFICATION BLOCK') continue
    const block = runs.filter(
      (r) => r.page === heading.page && r.y < heading.y - 0.5 && r.y > heading.y - 320,
    )
    const valueFor = (label) => {
      const wanted = label + ':'
      for (const r of block) {
        const t = r.text.trim()
        if (t === wanted) {
          const candidates = block
            .filter((v) => v !== r && Math.abs(v.y - r.y) <= 1.5 && v.x > r.x + 1)
            .sort((a, b) => Math.abs(a.y - r.y) - Math.abs(b.y - r.y) || a.x - b.x)
          return candidates.length ? candidates[0].text.trim() : ''
        }
        if (t.startsWith(wanted)) return t.slice(wanted.length).trim()
      }
      return null
    }
    const fields = {}
    for (const r of block) {
      const t = r.text.trim()
      if (!t.endsWith(':') || t.length < 2) continue
      const label = t.slice(0, -1)
      if (['Record type', 'Issuer code', 'Issued on'].includes(label)) continue
      if (Object.hasOwn(fields, label)) continue
      const v = valueFor(label)
      if (v != null) fields[label] = v
    }
    let receiptCode = null
    for (const r of runs) {
      const m = /Receipt code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(r.text)
      if (m) receiptCode = m[1]
    }
    return {
      record_type_title: valueFor('Record type'),
      issuer_code: valueFor('Issuer code'),
      issued_at: valueFor('Issued on'),
      fields,
      receipt_code: receiptCode,
    }
  }
  return null
}

// --- QR image -------------------------------------------------------------

function imageToRgba(bytes, obj, objects) {
  if (!obj.width || !obj.height || obj.width * obj.height > 12000000) return null
  if (obj.bits !== 8) return null
  const cs = obj.colorSpace
  const channels = /DeviceRGB/.test(cs) ? 3 : /DeviceGray/.test(cs) ? 1 : /DeviceCMYK/.test(cs) ? 4 : 0
  if (!channels) return null
  const raw = decodeStream(bytes, obj)
  const pixels = obj.width * obj.height
  if (raw.length < pixels * channels) return null
  let alpha = null
  if (obj.smask) {
    const mask = objects.get(obj.smask)
    if (mask) {
      const maskRaw = decodeStream(bytes, mask)
      if (maskRaw.length >= pixels) alpha = maskRaw
    }
  }
  const out = new Uint8ClampedArray(pixels * 4)
  for (let i = 0, o = 0; i < pixels; i++) {
    let r
    let g
    let b
    if (channels === 3) {
      r = raw[i * 3]
      g = raw[i * 3 + 1]
      b = raw[i * 3 + 2]
    } else if (channels === 1) r = g = b = raw[i]
    else {
      const c = raw[i * 4]
      const m = raw[i * 4 + 1]
      const y = raw[i * 4 + 2]
      const k = raw[i * 4 + 3]
      r = 255 - Math.min(255, c + k)
      g = 255 - Math.min(255, m + k)
      b = 255 - Math.min(255, y + k)
    }
    if (alpha) {
      const a = alpha[i]
      if (a !== 255) {
        r = Math.round((r * a + 255 * (255 - a)) / 255)
        g = Math.round((g * a + 255 * (255 - a)) / 255)
        b = Math.round((b * a + 255 * (255 - a)) / 255)
      }
    }
    out[o++] = r
    out[o++] = g
    out[o++] = b
    out[o++] = 255
  }
  return out
}

// --- Public API -----------------------------------------------------------

export function readRecordPdf(bytes, qrDecoder, scannedPage) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8 || latin1(bytes.subarray(0, 5)) !== '%PDF-')
    throw Error('Not a PDF file')
  const text = latin1(bytes)
  const objects = parseObjects(bytes, text)
  const runs = []
  let page = 0
  for (const obj of objects.values()) {
    if (!obj.isPage) continue
    page++
    for (const ref of obj.contents) {
      const target = objects.get(ref)
      if (!target || target.streamStart == null) continue
      try {
        runs.push(...extractTextRuns(latin1(decodeStream(bytes, target)), page))
      } catch {}
    }
  }
  const block = findBlock(runs)
  let receipt = null
  let receiptBytes = null
  if (qrDecoder) {
    for (const obj of objects.values()) {
      if (!obj.isImage) continue
      if (scannedPage && !block && obj.width >= 700 && obj.height >= 900 &&
          obj.width * obj.height <= 22000000 && obj.width * obj.height > (scannedPage.pixels ?? 0)) {
        scannedPage.pixels = obj.width * obj.height
        scannedPage.load = () => obj.filters.includes('DCTDecode')
          ? { jpeg: decodeStream(bytes, obj, true) }
          : { data: imageToRgba(bytes, obj, objects), width: obj.width, height: obj.height }
        continue
      }
      try {
        const rgba = imageToRgba(bytes, obj, objects)
        if (!rgba) continue
        const data = qrDecoder(rgba, obj.width, obj.height)
        if (!data) continue
        try {
          receipt = parseReceipt(data)
          receiptBytes = data
          break
        } catch {}
      } catch {}
    }
  }
  const typeList = Object.entries(schemas)
  let recordType = null
  if (block?.record_type_title) {
    const hit = typeList.find(([, s]) => s.title.toLowerCase() === block.record_type_title.toLowerCase())
    if (hit) recordType = hit[0]
  }
  if (!recordType && receipt)
    recordType = typeList.find(([, s]) => s.code === receipt.type_hint)?.[0] ?? null
  const fields = {}
  const missing = []
  if (recordType) {
    for (const field of schemas[recordType].fields) {
      const value = block?.fields?.[field.label]
      if (typeof value === 'string' && value !== '') fields[field.name] = value
      else missing.push(field.label)
    }
  }
  const issuedAt = block?.issued_at ?? ''
  if (!issuedAt) missing.push('Issued on')
  return {
    receipt,
    receiptBytes,
    receipt_code: block?.receipt_code ?? null,
    typed: { record_type: recordType ?? '', issued_at: issuedAt, fields },
    missing,
    block,
  }
}
