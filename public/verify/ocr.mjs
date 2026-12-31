import { alphabet, samples } from './glyphs.mjs'
import { schemas } from './schemas.mjs'
import { parseReceipt, validateTyped } from './verify.mjs'
import { readRecordPdf } from './pdf.mjs'

// The Verification Block uses Courier 9 pt, with a 5.4 pt character advance.
// Match each cell against synthetic glyphs, allowing small scan offsets.
const columns = 16, rows = 30, area = columns * rows
const templates = Uint8Array.from(atob(samples), c => c.charCodeAt(0))
const digits = '0123456789'
const characters = {
  date: digits + '-', decimal: digits + '.', int: digits,
}
function recognizeCell(ink, width, x, baseline, scale, allowed) {
  const cell = new Uint8Array(area)
  let total = 0
  for (let row = 0; row < rows; row++) {
    const y = Math.floor(baseline + (row + 0.5) * scale / 3 - 8 * scale)
    for (let col = 0; col < columns; col++) {
      const px = Math.floor(x + (col + 0.5) * 5.4 * scale / columns)
      const v = ink[y * width + px] || 0
      cell[row * columns + col] = v
      total += v
    }
  }
  if (total < 800) return ' '
  let best = Infinity
  let result = ''
  for (const char of allowed) {
    for (const offset of [0, alphabet.length]) {
      const start = (offset + alphabet.indexOf(char)) * area
      let distance = 0
      for (let i = 0; i < area; i++) {
        const diff = cell[i] - templates[start + i]
        distance += diff * diff
      }
      if (distance < best) {
        best = distance
        result = char
      }
    }
  }
  return best / total < 155 ? result : '?'
}
function readLine(ink, width, scale, x, baseline, allowed) {
  let text = ''
  for (let i = 0; i < 50; i++) {
    const left = x + i * 5.4 * scale
    const char = recognizeCell(ink, width, left, baseline, scale, allowed)
    if (char === ' ' && text.endsWith(' ')) break
    text += char
  }
  return text.trim()
}
// Locate the long top border of the block to account for scanner margins.
function blockPosition(ink, width, height) {
  const scale = width / 595.2756
  const fallback = { x: 125 * scale, top: height - 350 * scale, scale }
  const first = Math.floor(height * 0.48)
  const last = Math.ceil(height * 0.68)
  for (let y = first; y < last; y++) {
    let start = 0
    for (let x = 0; x < width; x++) {
      if (ink[y * width + x] < 65) start = x + 1
      const length = x - start + 1
      if (length > width * 0.7 && (x === width - 1 || ink[y * width + x + 1] < 65)) {
        const measured = length / (595.2756 - 68)
        if (Math.abs(measured / scale - 1) < 0.025) return fallback
        return { x: start + 91 * measured, top: y, scale: measured }
      }
    }
  }
  return fallback
}
export function readPrintedValues({ data, width, height }, receipt) {
  const fields = {}
  const missing = []
  const ink = new Uint8Array(width * height)
  for (let i = 0; i < ink.length; i++) ink[i] = Math.max(0, 255 - data[i * 4 + 1])
  const { x, top, scale } = blockPosition(ink, width, height)
  const line = (y, allowed) => readLine(ink, width, scale, x, top + (350 - y) * scale, allowed)
  const issuer = line(294, alphabet.slice(10, 37))
  const record_type = Object.keys(schemas).find(name => schemas[name].issuer_key_id === issuer)
    ?? Object.keys(schemas).find(name => schemas[name].code === receipt.type_hint)
  const schema = schemas[record_type]
  const issued_at = line(281, characters.date)
  schema.fields.forEach((field, index) => {
    let allowed = characters[field.kind] ?? alphabet
    if (field.name === 'financial_year') allowed = characters.date
    if (field.pattern?.startsWith('^[A-Z][A-Z ')) allowed = alphabet.slice(10, 36)
    if (field.values) allowed = [...new Set(field.values.join(''))].join('')
    fields[field.name] = line(260 - index * 12, allowed)
  })
  const { errors } = validateTyped(record_type, issued_at, fields)
  for (const field of schema.fields) {
    if (errors[field.name]) {
      delete fields[field.name]
      missing.push(field.label)
    }
  }
  if (errors.issued_at) missing.push('Issued on')
  return { receipt, missing, typed: { record_type, issued_at: errors.issued_at ? '' : issued_at, fields } }
}

async function rasterize(page) {
  if (!page.jpeg) return page
  const image = await createImageBitmap(new Blob([page.jpeg], { type: 'image/jpeg' }))
  try {
    const { width, height } = image
    if (width * height > 22000000) throw Error('Scan too large')
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return context.getImageData(0, 0, width, height)
  } finally {
    image.close()
  }
}
export async function readUploadedPdf(bytes, decodeQr, decodePage = rasterize) {
  if (bytes.length > 20 * 1024 * 1024) throw Error('PDF too large')
  const page = {}
  const result = readRecordPdf(bytes, decodeQr, page)
  if (!page.load || result.receipt) return result
  const image = await decodePage(page.load())
  if (!image.data) return result
  const { data, width, height } = image
  const left = Math.floor(width * 0.72)
  const top = Math.floor(height * 0.54)
  const w = width - left
  const h = Math.ceil(height * 0.24)
  const crop = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    const start = ((top + y) * width + left) * 4
    crop.set(data.subarray(start, start + w * 4), y * w * 4)
  }
  const qr = decodeQr(crop, w, h) || decodeQr(data, width, height)
  if (!qr) return result
  let receipt
  try {
    receipt = parseReceipt(qr)
  } catch {
    return result
  }
  return readPrintedValues(image, receipt)
}
