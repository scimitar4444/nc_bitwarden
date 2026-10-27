// No CSV content or credentials leave this module except to the in-memory importer.
export const CHROME_CSV_MAX_BYTES = 5 * 1024 * 1024
export const CHROME_CSV_MAX_ROWS = 5000
const MAX_CELL_LENGTH = 100000

export class ChromeImportError extends Error {
  constructor(code) {
    super(code)
    this.name = 'ChromeImportError'
    this.code = code
  }
}

function csvRecords(text) {
  const records = []
  let row = []
  let field = ''
  let quoted = false
  let closed = false

  function cell() {
    row.push(field)
    if (row.length > 32) throw new ChromeImportError('format')
    field = ''
    closed = false
  }

  function record() {
    cell()
    if (row.some(value => value.trim() !== '')) records.push(row)
    if (records.length > CHROME_CSV_MAX_ROWS + 1) throw new ChromeImportError('size')
    row = []
  }

  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index++
        } else {
          quoted = false
          closed = true
        }
      } else {
        field += char
      }
    } else if (char === ',') {
      cell()
    } else if (char === '\r' || char === '\n') {
      record()
      if (char === '\r' && text[index + 1] === '\n') index++
    } else if (closed) {
      if (char !== ' ' && char !== '\t') throw new ChromeImportError('format')
    } else if (char === '"') {
      if (field !== '') throw new ChromeImportError('format')
      quoted = true
    } else {
      field += char
    }
    if (field.length > MAX_CELL_LENGTH) throw new ChromeImportError('size')
  }
  if (quoted) throw new ChromeImportError('format')
  record()
  return records
}

function loginUri(value) {
  const uri = value.trim()
  if (uri.startsWith('android://')) {
    const at = uri.indexOf('@')
    const name = uri.slice(at + 1).replace(/\/$/u, '')
    if (at < 10 || !/^[a-zA-Z0-9_.]+$/u.test(name)) throw new Error('uri')
    return `androidapp://${name}`
  }
  const parsed = new URL(uri)
  if (!['http:', 'https:'].includes(parsed.protocol)
    || !parsed.hostname || parsed.username || parsed.password) throw new Error('uri')
  return uri
}

export function parseChromeCsv(text) {
  if (typeof text !== 'string' || text.length > CHROME_CSV_MAX_BYTES) {
    throw new ChromeImportError('size')
  }
  const records = csvRecords(text.replace(/^\uFEFF/u, ''))
  const header = records.shift()?.map(value => value.trim().toLowerCase()) ?? []
  if (new Set(header).size !== header.length
    || !['name', 'url', 'username', 'password'].every(key => header.includes(key))
    || (header.includes('note') && header.includes('notes'))) {
    throw new ChromeImportError('headers')
  }
  const entries = []
  const invalid = []
  for (const [index, cells] of records.entries()) {
    const row = index + 1
    if (cells.length !== header.length) {
      invalid.push({ row, reason: 'columns' })
      continue
    }
    const values = Object.fromEntries(header.map((key, column) => [key, cells[column]]))
    if (!values.password) {
      invalid.push({ row, reason: 'password' })
      continue
    }
    try {
      const url = loginUri(values.url)
      entries.push({
        row,
        name: values.name.trim() || new URL(url).hostname,
        url,
        username: values.username,
        password: values.password,
        notes: values.note ?? values.notes ?? '',
      })
    } catch {
      invalid.push({ row, reason: 'uri' })
    }
  }
  if (!entries.length && !invalid.length) throw new ChromeImportError('empty')
  return { entries, invalid, total: records.length }
}

export async function readChromeCsvFile(file) {
  if (!file || file.size > CHROME_CSV_MAX_BYTES) throw new ChromeImportError('size')
  let text
  try {
    const bytes = await file.arrayBuffer()
    if (bytes.byteLength > CHROME_CSV_MAX_BYTES) throw new ChromeImportError('size')
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (error) {
    throw new ChromeImportError(error?.code === 'size' ? 'size' : 'encoding')
  }
  return parseChromeCsv(text)
}
