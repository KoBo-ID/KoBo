import fs from 'node:fs'

const HTTP_MULTIPLE_CHOICES = 300
const TRPC_PATH_PATTERN = /^\/api\/trpc\/([\w.]+)$/

const rawProcedureLines = fs
  .readFileSync('notes/gap-tests/inventory/procedures.csv', 'utf8')
  .split('\n')
  .slice(1)
const procedureLines = rawProcedureLines.filter(Boolean)
const procedures = procedureLines.map((line) => line.split(',')[0])
const stats = Object.fromEntries(
  procedures.map((procedure) => [procedure, { ok: 0, denied: 0, invalid: 0, other: 0 }]),
)

function statusBucket(status) {
  if (status < HTTP_MULTIPLE_CHOICES) {
    return 'ok'
  }
  if (status === 401 || status === 403) {
    return 'denied'
  }
  if (status === 400) {
    return 'invalid'
  }
  return 'other'
}

function codeBucket(code) {
  if (code === 'OK') {
    return 'ok'
  }
  if (code === 'UNAUTHORIZED' || code === 'FORBIDDEN') {
    return 'denied'
  }
  if (code === 'BAD_REQUEST') {
    return 'invalid'
  }
  return 'other'
}

function readEntries(path) {
  if (!path || !fs.existsSync(path)) {
    return []
  }
  const rawLines = fs.readFileSync(path, 'utf8').split('\n').filter(Boolean)
  return rawLines.map((line) => JSON.parse(line))
}

for (const entry of readEntries(process.argv[2])) {
  const match = entry.path.match(TRPC_PATH_PATTERN)
  if (match && stats[match[1]]) {
    stats[match[1]][statusBucket(entry.status)]++
  }
}

for (const entry of readEntries(process.argv[3])) {
  if (stats[entry.proc]) {
    stats[entry.proc][codeBucket(entry.code)]++
  }
}

console.log('procedure,success,denied (401/403),invalid-input (400),other errors')
for (const procedure of procedures) {
  const row = stats[procedure]
  console.log([procedure, row.ok, row.denied, row.invalid, row.other].join(','))
}
