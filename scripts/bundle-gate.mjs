import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gzipSync, constants } from 'node:zlib'

const BYTES_PER_KB = 1000
const HASH_SUFFIX_PATTERN = /^[A-Za-z0-9_-]{8}\.js$/

const dir = fileURLToPath(new URL('../frontend/dist/assets/', import.meta.url))
const budgets = [
  { prefix: 'index-', limitKB: 125 },
  { prefix: 'building-', limitKB: 140 },
]

let files
try {
  files = readdirSync(dir).filter((name) => name.endsWith('.js'))
} catch {
  console.error(`bundle-gate: ${dir} not found. Run "npm run build -w frontend" first.`)
  process.exit(1)
}

let hasFailed = false
for (const { prefix, limitKB } of budgets) {
  const matches = files.filter((name) => {
    return name.startsWith(prefix) && HASH_SUFFIX_PATTERN.test(name.slice(prefix.length))
  })
  if (matches.length !== 1) {
    console.error(`FAIL ${prefix}*.js: expected exactly 1 chunk, found ${matches.length}`)
    hasFailed = true
    continue
  }

  const compressed = gzipSync(
    readFileSync(dir + matches[0]),
    { level: constants.Z_BEST_COMPRESSION },
  )
  const sizeKB = compressed.length / BYTES_PER_KB
  const isWithinBudget = sizeKB <= limitKB
  const label = isWithinBudget ? 'ok  ' : 'FAIL'
  console.log(`${label} ${matches[0]}: ${sizeKB.toFixed(2)} KB gzip (budget ${limitKB} KB)`)
  if (!isWithinBudget) {
    hasFailed = true
  }
}
if (hasFailed) {
  console.error('bundle-gate: budget exceeded. Trim the initial bundle before merging.')
  process.exit(1)
}
