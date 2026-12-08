import fs from 'node:fs'
import path from 'node:path'

const EVIDENCE_RELATIVE_DIR = 'notes/analysis/2026-11-23-flow-audit/evidence'

function parseCsvLine(line, header) {
  const columns = []
  let current = ''
  let isInQuotes = false

  for (let i = 0; i < line.length; i++) {
    const char = line[i]

    if (char === '"') {
      if (isInQuotes && line[i + 1] === '"') {
        current += '"'
        i++
      } else {
        isInQuotes = !isInQuotes
      }

      continue
    }

    if (char === ',' && !isInQuotes) {
      columns.push(current)
      current = ''
      continue
    }

    current += char
  }

  columns.push(current)

  return Object.fromEntries(header.map((columnName, index) => [columnName, columns[index] ?? '']))
}

function percentile(values, fraction) {
  const sorted = [...values].sort((left, right) => left - right)

  if (sorted.length === 0) {
    return null
  }

  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
}

const evidenceDir = path.resolve(EVIDENCE_RELATIVE_DIR)
const csvContent = fs.readFileSync(path.join(evidenceDir, 'flow-telemetry.csv'), 'utf8').trim()
const csvLines = csvContent.split(/\r?\n/)
const header = csvLines[0].split(',')
const dataLines = csvLines.slice(1)
const rows = dataLines.map((line) => parseCsvLine(line, header))

const byStatus = {}
const lcpValues = []
const clsValues = []
const durationValues = []

for (const row of rows) {
  byStatus[row.status] = (byStatus[row.status] || 0) + 1

  if (row.lcp_ms) {
    lcpValues.push(Number(row.lcp_ms))
  }

  if (row.cls_score) {
    clsValues.push(Number(row.cls_score))
  }

  if (row.duration_ms) {
    durationValues.push(Number(row.duration_ms))
  }
}

const overflowValues = rows.map((row) => Number(row.horizontal_overflow_px || 0))
const summary = {
  total_cases_recorded: rows.length,
  by_status: byStatus,
  duration_ms: { median: percentile(durationValues, 0.5), p95: percentile(durationValues, 0.95) },
  lcp_ms: {
    median: percentile(lcpValues, 0.5),
    p95: percentile(lcpValues, 0.95),
    max: Math.max(...lcpValues),
  },
  cls_score: { median: percentile(clsValues, 0.5), max: Math.max(...clsValues) },
  total_console_errors: rows.reduce((sum, row) => sum + Number(row.console_error_count || 0), 0),
  total_page_errors: rows.reduce((sum, row) => sum + Number(row.page_error_count || 0), 0),
  total_unexpected_http_errors: rows.reduce(
    (sum, row) => sum + Number(row.unexpected_http_4xx_5xx_count || 0),
    0,
  ),
  max_overflow_px: Math.max(...overflowValues),
  total_nested_interactive: rows.reduce(
    (sum, row) => sum + Number(row.nested_interactive_count || 0),
    0,
  ),
}

fs.writeFileSync(
  path.join(evidenceDir, 'playwright-results.json'),
  JSON.stringify({ summary, rows }, null, 2),
)
console.log(JSON.stringify(summary, null, 2))
