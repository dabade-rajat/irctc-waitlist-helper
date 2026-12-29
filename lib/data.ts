// Reads the sample data in data/.
import { readFileSync } from 'node:fs'
import path from 'node:path'

// Parses CSV text into one record per row, keyed by the header.
// Handles quoted fields (commas, "" escapes, line breaks inside quotes) and CRLF line endings.
export function parseCsv(text: string): Record<string, string>[] {
  const table: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field); field = ''
      table.push(row); row = []
    } else field += c
  }
  if (field !== '' || row.length) { row.push(field); table.push(row) }

  const [header, ...lines] = table.filter((r) => r.some((f) => f.trim() !== ''))
  return lines.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
}

// The path is a literal (not built from `file`) so the build traces exactly this one file.
export function readCsv(_file: 'irctc-sample-waitlist-history.csv'): Record<string, string>[] {
  return parseCsv(readFileSync(path.join(process.cwd(), 'data', 'irctc-sample-waitlist-history.csv'), 'utf8'))
}
