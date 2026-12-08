import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const TIMEOUT_MS = 20 * 60_000
const MAX_BUFFER_BYTES = 64 * 1024 * 1024
const MAX_TITLE_LENGTH = 60
const MAX_NOTE_LENGTH = 80
const BACKEND_TESTS = { B07: 'tests/integration/studentGate', B08: 'tests/integration/studentGate' }
const VITEST_MARKER = '{"numTotalTestSuites"'
const PLAYWRIGHT_MARKER = '{\n  "config"'
const E2E_FAULT_PATTERN = /^ {2}(F\d\d): \{\s*what: '([^']*)'/gm
const BACKEND_FAULT_PATTERN = /^ {2}(B\d\d): \{\s*what: '([^']*)'/gm
const E2E_SPECS = ['gap-states', 'gap-owner', 'gap-a11y', 'gap-security']

function jsonFrom(stdout, marker) {
  const markerIndex = stdout.indexOf(marker)
  const startIndex = markerIndex >= 0 ? markerIndex : stdout.indexOf('{')
  return JSON.parse(stdout.slice(startIndex))
}

function crashReason(result) {
  if (result.error) {
    return `spawn: ${result.error.code ?? result.error.message}`
  }
  if (result.signal) {
    return `killed by ${result.signal}`
  }
  return null
}

function errorVerdict(note) {
  return { state: 'ERROR', failing: [], note }
}

function parseJson(stdout, marker) {
  try {
    return { json: jsonFrom(stdout ?? '', marker) }
  } catch (error) {
    return { failure: errorVerdict('no JSON: ' + String(error).slice(0, MAX_NOTE_LENGTH)) }
  }
}

function collectVitestFailures(json) {
  const failing = []
  for (const file of json.testResults) {
    for (const assertion of file.assertionResults) {
      if (assertion.status === 'failed') {
        failing.push(assertion.title.slice(0, MAX_TITLE_LENGTH))
      }
    }
  }
  return failing
}

export function classifyVitest(result) {
  const crash = crashReason(result)
  if (crash) {
    return errorVerdict(crash)
  }

  const { json, failure } = parseJson(result.stdout, VITEST_MARKER)
  if (failure) {
    return failure
  }
  if (!Array.isArray(json.testResults) || !(json.numTotalTests > 0)) {
    return errorVerdict('no tests ran')
  }

  const loadFailed = json.testResults.filter(
    (file) => file.status === 'failed' && (file.assertionResults ?? []).length === 0,
  )
  if (loadFailed.length) {
    const detail = String(loadFailed[0].message ?? loadFailed[0].name).slice(0, MAX_NOTE_LENGTH)
    return errorVerdict('test file failed to load: ' + detail)
  }

  const failing = collectVitestFailures(json)
  if (result.status !== 0 && failing.length === 0) {
    return errorVerdict(`exit ${result.status} without a failed test`)
  }
  return { state: failing.length ? 'KILLED' : 'SURVIVED', failing, note: '' }
}

function hasNonPassingResult(spec) {
  const tests = spec.tests ?? []
  return tests.some((testCase) =>
    testCase.results?.some(
      (outcome) => outcome.status !== 'passed' && outcome.status !== 'skipped',
    ),
  )
}

function collectPlaywrightFailures(suite, failing) {
  for (const spec of suite.specs ?? []) {
    if (hasNonPassingResult(spec)) {
      failing.push(spec.title.slice(0, MAX_TITLE_LENGTH))
    }
  }
  for (const child of suite.suites ?? []) {
    collectPlaywrightFailures(child, failing)
  }
}

export function classifyPlaywright(result) {
  const crash = crashReason(result)
  if (crash) {
    return errorVerdict(crash)
  }

  const { json, failure } = parseJson(result.stdout, PLAYWRIGHT_MARKER)
  if (failure) {
    return failure
  }
  if (!Array.isArray(json.suites)) {
    return errorVerdict('no suites in report')
  }
  if ((json.errors ?? []).length) {
    return errorVerdict(
      'runner errors: ' + String(json.errors[0].message ?? '').slice(0, MAX_NOTE_LENGTH),
    )
  }

  const stats = json.stats ?? {}
  const totalRan = (stats.expected ?? 0) + (stats.unexpected ?? 0) + (stats.flaky ?? 0)
  if (!(totalRan > 0)) {
    return errorVerdict('no tests ran')
  }

  const failing = []
  for (const suite of json.suites) {
    collectPlaywrightFailures(suite, failing)
  }
  return { state: failing.length ? 'KILLED' : 'SURVIVED', failing, note: '' }
}

function vitestOutput(payload) {
  return {
    status: 0,
    stdout: '{"numTotalTestSuites":1,' + JSON.stringify(payload).slice(1),
    ...payload.__r,
  }
}

function playwrightReport(suites, stats, errors) {
  return JSON.stringify({ config: {}, suites, stats, errors }, null, 2)
}

function selftestCases() {
  const passingReport = {
    numTotalTests: 2,
    testResults: [
      {
        status: 'passed',
        assertionResults: [
          { status: 'passed', title: 'a' },
          { status: 'passed', title: 'b' },
        ],
      },
    ],
  }
  const failingReport = {
    numTotalTests: 2,
    testResults: [
      {
        status: 'failed',
        assertionResults: [
          { status: 'failed', title: 'a' },
          { status: 'passed', title: 'b' },
        ],
      },
    ],
  }
  const loadFailureReport = {
    numTotalTests: 1,
    testResults: [{ status: 'failed', assertionResults: [], message: 'unknown FAULT' }],
  }
  const failedSuite = [{ specs: [{ title: 't', tests: [{ results: [{ status: 'failed' }] }] }] }]
  const passedSuite = [{ specs: [{ title: 't', tests: [{ results: [{ status: 'passed' }] }] }] }]
  return [
    ['vitest survived', classifyVitest(vitestOutput(passingReport)), 'SURVIVED'],
    ['vitest killed', classifyVitest({ ...vitestOutput(failingReport), status: 1 }), 'KILLED'],
    [
      'vitest crash signal',
      classifyVitest({ status: null, signal: 'SIGTERM', stdout: '' }),
      'ERROR',
    ],
    [
      'vitest timeout',
      classifyVitest({ status: null, error: { code: 'ETIMEDOUT' }, stdout: '' }),
      'ERROR',
    ],
    ['vitest no output', classifyVitest({ status: 1, stdout: 'boom' }), 'ERROR'],
    [
      'vitest zero tests',
      classifyVitest(vitestOutput({ numTotalTests: 0, testResults: [] })),
      'ERROR',
    ],
    [
      'vitest load failure',
      classifyVitest({ ...vitestOutput(loadFailureReport), status: 1 }),
      'ERROR',
    ],
    [
      'vitest nonzero without failure',
      classifyVitest({ ...vitestOutput(passingReport), status: 1 }),
      'ERROR',
    ],
    [
      'pw killed',
      classifyPlaywright({
        status: 1,
        stdout: playwrightReport(failedSuite, { expected: 0, unexpected: 1 }, []),
      }),
      'KILLED',
    ],
    [
      'pw survived',
      classifyPlaywright({
        status: 0,
        stdout: playwrightReport(passedSuite, { expected: 1, unexpected: 0 }, []),
      }),
      'SURVIVED',
    ],
    [
      'pw server never started',
      classifyPlaywright({
        status: 1,
        stdout: '',
        stderr: 'Error: Timed out waiting 120000ms from config.webServer',
      }),
      'ERROR',
    ],
    [
      'pw global errors',
      classifyPlaywright({
        status: 1,
        stdout: playwrightReport([], { expected: 0, unexpected: 0 }, [{ message: 'x' }]),
      }),
      'ERROR',
    ],
  ]
}

function selftest() {
  let failureCount = 0
  for (const [name, got, want] of selftestCases()) {
    const isPassing = got.state === want
    if (!isPassing) {
      failureCount++
    }
    console.log(isPassing ? 'ok  ' : 'FAIL', name, got.state, got.note)
  }
  process.exit(failureCount ? 1 : 0)
}

function runCommand(command, args, env, cwd) {
  return spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER_BYTES,
    timeout: TIMEOUT_MS,
    shell: process.platform === 'win32',
  })
}

function createRecorder(rows, counts) {
  return (id, kind, what, verdict) => {
    counts[verdict.state]++
    const isError = verdict.state === 'ERROR'
    const failing = isError ? ['(runner error: ' + verdict.note + ')'] : verdict.failing
    const row = [
      id,
      kind,
      JSON.stringify(what),
      verdict.state === 'KILLED',
      JSON.stringify(failing.join(' | ')),
      verdict.state,
    ]
    rows.push(row.join(','))
    console.log(id, verdict.state, isError ? verdict.note : verdict.failing.length)
  }
}

function runE2eFaults(record) {
  const source = fs.readFileSync('e2e/gap/mutations/faults.ts', 'utf8')
  for (const [, id, what] of source.matchAll(E2E_FAULT_PATTERN)) {
    const args = [
      'playwright',
      'test',
      '-c',
      'e2e/playwright.config.ts',
      ...E2E_SPECS,
      '--retries=0',
      '--reporter=json',
    ]
    const result = runCommand('npx', args, { FAULT: id }, '.')
    record(id, 'e2e', what, classifyPlaywright(result))
  }
}

function runBackendFaults(record) {
  const source = fs.readFileSync('e2e/gap/mutations/backend-faults.setup.ts', 'utf8')
  for (const [, id, what] of source.matchAll(BACKEND_FAULT_PATTERN)) {
    const args = [
      '../node_modules/vitest/vitest.mjs',
      'run',
      '--config',
      '../e2e/gap/vitest.fault.config.ts',
      BACKEND_TESTS[id] ?? 'tests/integration/gap-',
      '--reporter=json',
    ]
    const result = runCommand('node', args, { FAULT: id }, 'backend')
    record(id, 'backend', what, classifyVitest(result))
  }
}

function main() {
  const which = process.argv[2] ?? 'all'
  if (which === 'selftest') {
    return selftest()
  }

  const outputPath = 'notes/gap-tests/mutation-results.csv'
  const rows = ['probe,kind,what,killed,failing new tests,status']
  const counts = { KILLED: 0, SURVIVED: 0, ERROR: 0 }
  const record = createRecorder(rows, counts)

  if (which === 'all' || which === 'e2e') {
    runE2eFaults(record)
  }
  if (which === 'all' || which === 'backend') {
    runBackendFaults(record)
  }

  fs.writeFileSync(outputPath.replace('.csv', `.${which}.csv`), rows.join('\n') + '\n')
  console.log(`killed ${counts.KILLED}, survived ${counts.SURVIVED}, error ${counts.ERROR}`)
  if (counts.ERROR > 0) {
    console.error(
      `${counts.ERROR} probe(s) ended in ERROR (runner crash, timeout or setup failure); these are not kills`,
    )
    process.exitCode = 1
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
