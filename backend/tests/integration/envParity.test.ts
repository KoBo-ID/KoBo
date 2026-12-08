import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const BACKEND_DIR = fileURLToPath(new URL('../../', import.meta.url))
const SRC_DIR = join(BACKEND_DIR, 'src')

const ALLOWLIST: Record<string, string> = {
  NODE_ENV: 'set by the runtime / Dockerfile / test runner, never configured by hand',
  ALLOW_FAKE_STORAGE:
    'e2e only: lets a production-mode server use the in-memory storage; never on a real server',
  FRONTEND_DIST:
    'override of the built SPA directory; the image layout already sets the right default',
  KOBO_SEED_FILE: 'data-job only: alternative seed snapshot for npm run db:seed',
}

function walkTypeScriptFiles(directoryPath: string): string[] {
  return readdirSync(directoryPath).flatMap((name) => {
    const entryPath = join(directoryPath, name)
    if (statSync(entryPath).isDirectory()) {
      return name === 'generated' ? [] : walkTypeScriptFiles(entryPath)
    }

    return entryPath.endsWith('.ts') ? [entryPath] : []
  })
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

export function envNamesRead(source: string): Set<string> {
  const code = stripComments(source)
  const names = new Set<string>()
  const addMatches = (pattern: RegExp, group = 1) => {
    for (const match of code.matchAll(pattern)) {
      const captured = match[group]
      if (captured) {
        names.add(captured)
      }
    }
  }

  addMatches(/\b(?:process\.)?env\.([A-Z][A-Z0-9_]*)\b/g)
  addMatches(/\b(?:process\.)?env\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]/g)
  addMatches(/\b(?:requireEnv|requireTrimmedEnv|oneOf)\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g)

  for (const match of code.matchAll(/\{([^{}]*)\}\s*=\s*(?:process\.)?env\b/g)) {
    const destructured = match[1]
    if (!destructured) {
      continue
    }

    for (const part of destructured.split(',')) {
      const name = part.trim().split(/[\s:=]/)[0]
      if (name && /^[A-Z][A-Z0-9_]*$/.test(name)) {
        names.add(name)
      }
    }
  }

  return names
}

function readDocumentedEnvNames(): Set<string> {
  const text = readFileSync(join(BACKEND_DIR, '.env.example'), 'utf8')
  const names = new Set<string>()

  for (const match of text.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)) {
    const name = match[1]
    if (name) {
      names.add(name)
    }
  }

  return names
}

describe('env parity: backend/src vs backend/.env.example', () => {
  it('the scanner sees destructured and helper reads', () => {
    const sample =
      "const { R2_A, R2_B: b } = env\nrequireEnv('DATABASE_URL')\nprocess.env.X_Y\n// env.COMMENTED"

    const found = envNamesRead(sample)

    expect([...found].sort()).toEqual(['DATABASE_URL', 'R2_A', 'R2_B', 'X_Y'])
  })

  it('every variable read by the source is documented or allowlisted', () => {
    const readBy = new Map<string, string>()

    for (const filePath of walkTypeScriptFiles(SRC_DIR)) {
      for (const name of envNamesRead(readFileSync(filePath, 'utf8'))) {
        if (!readBy.has(name)) {
          readBy.set(name, relative(BACKEND_DIR, filePath))
        }
      }
    }

    expect(readBy.size).toBeGreaterThan(20)
    const documentedNames = readDocumentedEnvNames()
    const undocumentedEntries = [...readBy].filter(
      ([name]) => !documentedNames.has(name) && !(name in ALLOWLIST),
    )
    const missing = undocumentedEntries.map(([name, filePath]) => `${name} (${filePath})`)
    expect(missing, 'add these to backend/.env.example, or to ALLOWLIST with a reason').toEqual([])
  })

  it('the allowlist holds no stale or already-documented names', () => {
    const documentedNames = readDocumentedEnvNames()
    const allReadNames = new Set<string>()

    for (const filePath of walkTypeScriptFiles(SRC_DIR)) {
      for (const name of envNamesRead(readFileSync(filePath, 'utf8'))) {
        allReadNames.add(name)
      }
    }

    const stale = Object.keys(ALLOWLIST).filter(
      (name) => !allReadNames.has(name) || documentedNames.has(name),
    )
    expect(stale).toEqual([])
  })
})
