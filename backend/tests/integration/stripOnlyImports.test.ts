import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const BACKEND_DIR = fileURLToPath(new URL('../..', import.meta.url))
const SRC_DIR = join(BACKEND_DIR, 'src')
const SCRIPTS_DIR = join(BACKEND_DIR, 'scripts')
const EXEC_TIMEOUT_MS = 60_000

function collectSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = join(directory, entry.name)

    if (entry.isDirectory()) {
      return entry.name === 'generated' ? [] : collectSourceFiles(entryPath)
    }

    const isTypeScriptSource = entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')
    return isTypeScriptSource ? [entryPath] : []
  })
}

describe('strip-only TypeScript', () => {
  it('every hand-written backend/src and backend/scripts file uses only erasable syntax', () => {
    const failures: string[] = []
    const files = [...collectSourceFiles(SRC_DIR), ...collectSourceFiles(SCRIPTS_DIR)]

    for (const file of files) {
      try {
        stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip' })
      } catch (error) {
        const firstLine = (error as Error).message.split('\n')[0]
        failures.push(`${relative(BACKEND_DIR, file)}: ${firstLine}`)
      }
    }

    expect(failures).toEqual([])
  })

  it('src/app.ts imports under plain node (whole module graph)', () => {
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', "await import('./src/app.ts'); console.log('ok')"],
      {
        cwd: BACKEND_DIR,
        env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL },
        encoding: 'utf8',
        timeout: EXEC_TIMEOUT_MS,
      },
    )
    expect(output.trim().split('\n').at(-1)).toBe('ok')
  })
})
