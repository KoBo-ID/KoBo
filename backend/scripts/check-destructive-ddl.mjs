import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const RULES = [
  { name: 'DROP', pattern: /\bDROP\b/i },
  { name: 'RENAME', pattern: /\bRENAME\b/i },
  { name: 'SET NOT NULL', pattern: /\bSET\s+NOT\s+NULL\b/i },
  { name: 'ALTER TYPE', pattern: /\bALTER\s+TYPE\b/i },
  { name: 'ALTER COLUMN TYPE', pattern: /\bALTER\s+COLUMN\s+\S+\s+(?:SET\s+DATA\s+)?TYPE\b/i },
]
const MIGRATIONS_GLOB = 'backend/prisma/migrations/*/migration.sql'

function stripComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/--[^\n]*/g, '')
}

export function findDestructive(sql) {
  const findings = []
  const lines = stripComments(sql).split('\n')
  lines.forEach((text, index) => {
    const rule = RULES.find((candidate) => candidate.pattern.test(text))
    if (rule) {
      findings.push({ line: index + 1, rule: rule.name, text: text.trim() })
    }
  })
  return findings
}

const git = (...args) => {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function resolveBase() {
  const given = process.env.BASE_REF
  if (given && !/^0+$/.test(given)) {
    try {
      git('rev-parse', '--verify', '--quiet', `${given}^{commit}`)
      return given
    } catch {}
  }
  try {
    return git('merge-base', 'HEAD', 'origin/main')
  } catch {
    return 'HEAD~1'
  }
}

function headMessages() {
  if (process.env.COMMIT_MESSAGE) {
    return process.env.COMMIT_MESSAGE
  }

  let message = git('log', '-1', '--format=%B', 'HEAD')
  try {
    message += '\n' + git('log', '-1', '--format=%B', 'HEAD^2')
  } catch {}
  return message
}

function listAddedMigrations(base) {
  const output = git(
    'diff',
    '--name-only',
    '--diff-filter=A',
    `${base}...HEAD`,
    '--',
    MIGRATIONS_GLOB,
  )
  return output.split('\n').filter(Boolean)
}

function main() {
  const base = resolveBase()
  const added = listAddedMigrations(base)
  console.log(`destructive-ddl: base ${base}, ${added.length} added migration(s)`)

  const findings = added.flatMap((file) => {
    const fileFindings = findDestructive(readFileSync(file, 'utf8'))
    return fileFindings.map((finding) => ({ file, ...finding }))
  })
  if (findings.length === 0) {
    return 0
  }

  if (/allow-destructive/.test(headMessages())) {
    console.log(
      `destructive-ddl: ${findings.length} destructive statement(s) allowed by "allow-destructive" in the commit message`,
    )
    return 0
  }

  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line}: ${finding.rule}: ${finding.text}`)
  }
  console.error(
    'destructive-ddl: destructive migration. Ship it one tag after the code stops using the column/table,',
  )
  console.error('and put "allow-destructive" in the head commit message.')
  return 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main())
}
