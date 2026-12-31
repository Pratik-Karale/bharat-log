export const strings = {
  VERIFIED: ['Verified', 'Genuine and unchanged since it was logged.', '✓'],
  ALTERED: [
    'Altered',
    'This paper does not match its log receipt. Check every value against the Verification Block and try again. If they match, do not rely on this record.',
    '⚠',
  ],
  STALE_CHECKPOINT: ['Cannot check offline', 'Sync once to load the log’s keys.', '⌛'],
  ISSUER_KEY_REVOKED: [
    'Issuer key revoked',
    'The issuer’s key was already revoked before this record’s issue date. Contact the issuing office.',
    '⚠',
  ],
  FORK_DETECTED: [
    'Conflicting history detected',
    'The saved checkpoint conflicts with the log, or the log could not prove it only grew. Do not rely on this record until the conflict is resolved.',
    '⚠',
  ],
  NOT_IN_LOG: [
    'Not in the log',
    'The current log does not contain this receipt at this position. Export the evidence and do not rely on this record.',
    '⚠',
  ],
  intro:
    'Scan the QR or upload the record PDF to fill in the printed values, then verify against the log.',
  offline: 'Offline — you can still verify records whose checkpoint is saved on this device.',
  privacy:
    'No accounts, no analytics, no third-party requests. Typed values and receipts stay in memory. Network requests go only to this site.',
  limits:
    'Verification cannot establish that the contents are true, that the record is legally valid, or that the department logged every record it issued.',
  pdf: 'Upload record PDF',
  pdfPrivacy: 'Searchable PDFs and clear, upright scans are read on this device. Review the filled values before verifying.',
  scan: 'Scan QR code',
  upload: 'Upload QR image',
  sync: 'Sync now',
  syncing: 'Syncing…',
  invalid: 'No Bharat Log QR code found in that image.',
  invalidPdf: 'No Bharat Log receipt found in that PDF.',
  notPdf: 'That file is not a PDF.',
  badPdf: 'Could not read that PDF. Try the QR code instead.',
  pdfFilled: 'Details filled from the PDF. Review and verify.',
  pdfPartial: 'Filled from the PDF. Some details were missing — fill them in.',
  camera: 'Camera not available',
  retry: 'Retry online check',
  online: 'Check online now',
  checking: 'Checking the log’s latest history…',
}
export function t(key, vars = {}) {
  const value = strings[key] ?? key
  return typeof value === 'string' ? value.replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '') : value
}
export function helper(field) {
  if (field.kind === 'date') return 'YYYY-MM-DD'
  if (field.kind === 'int') return 'Up to 12 digits'
  if (field.kind === 'decimal') return 'Two decimal places, e.g. 0.40'
  if (field.kind === 'enum') return 'Choose the printed value'
  if (field.pattern.startsWith('^[A-Z][A-Z ')) return 'Uppercase letters and single spaces only'
  if (field.name === 'mutation_no') return 'Exactly like M-42'
  if (field.name === 'financial_year') return 'YYYY-YY'
  return field.pattern.includes(' .')
    ? 'Uppercase letters, digits, spaces, dots and hyphens'
    : '6–32 uppercase letters, digits or hyphens'
}
