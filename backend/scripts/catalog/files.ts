import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let isQuoted = false

  for (let i = 0; i < text.length; i++) {
    const character = text.charAt(i)
    if (isQuoted) {
      if (character !== '"') {
        field += character
      } else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else {
        isQuoted = false
      }
    } else if (character === '"') {
      isQuoted = true
    } else if (character === ',') {
      row.push(field)
      field = ''
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[i + 1] === '\n') {
        i++
      }
      row.push(field)
      field = ''
      if (row.length > 1 || row[0] !== '') {
        rows.push(row)
      }
      row = []
    } else {
      field += character
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  return rows
}

export interface CatalogFile {
  path: string
  sha256: string
  columns: string[]
  rows: Record<string, string>[]
}

export function readCatalogFile(filePath: string): CatalogFile {
  const bytes = readFileSync(filePath)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const text = (filePath.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8')

  const [head, ...body] = parseCsv(text)
  const columns = head ?? []
  const rows = body.map((cells) => {
    return Object.fromEntries(columns.map((column, index) => [column, cells[index] ?? '']))
  })

  return { path: filePath, sha256, columns, rows }
}
