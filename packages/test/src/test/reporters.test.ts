import * as assert from '@remix-run/assert'
import type { TestContext } from '../lib/context.ts'
import { DotReporter } from '../lib/reporters/dot.ts'
import { FilesReporter } from '../lib/reporters/files.ts'
import { SpecReporter } from '../lib/reporters/spec.ts'
import { TapReporter } from '../lib/reporters/tap.ts'
import type { TestResults } from '../lib/reporters/results.ts'
import { describe, it } from '../lib/framework.ts'

describe('reporters combined failure stacks', () => {
  it('prints every failure source in spec results and summaries', (t) => {
    let results = createFailureResults()
    let reporter = new SpecReporter()
    let resultOutput = captureOutput(t, () => reporter.onResult(results))
    let summaryOutput = captureOutput(t, () => reporter.onSummary(results, 1))

    assertFailureSources(resultOutput)
    assertFailureSources(summaryOutput)
  })

  it('prints every failure source in files results and summaries', (t) => {
    let results = createFailureResults()
    let reporter = new FilesReporter()
    let resultOutput = captureOutput(t, () => reporter.onResult(results))
    let summaryOutput = captureOutput(t, () => reporter.onSummary(results, 1))

    assertFailureSources(resultOutput)
    assertFailureSources(summaryOutput)
  })

  it('prints every failure source in dot summaries', (t) => {
    let results = createFailureResults()
    let output = captureOutput(t, () => {
      let reporter = new DotReporter()
      reporter.onResult(results)
      reporter.onSummary(results, 1)
    })

    assertFailureSources(output)
  })

  it('prints every failure source in TAP results', (t) => {
    let results = createFailureResults()
    let output = captureOutput(t, () => new TapReporter().onResult(results))

    assertFailureSources(output)
  })
})

describe('reporters skip and todo reasons', () => {
  it('prints reasons in the spec reporter', (t) => {
    let output = captureOutput(t, () => new SpecReporter().onResult(createPendingResults()))

    assert.match(output, /skipped test # skipped: needs credentials/)
    assert.match(output, /todo test # todo: needs design/)
  })

  it('prints reasons in the files reporter', (t) => {
    let output = captureOutput(t, () => new FilesReporter().onResult(createPendingResults()))

    assert.match(output, /suite > skipped test # skipped: needs credentials/)
    assert.match(output, /suite > todo test # todo: needs design/)
  })

  it('prints reasons as TAP directives', (t) => {
    let output = captureOutput(t, () => new TapReporter().onResult(createPendingResults()))

    assert.match(output, /ok 1 - suite > skipped test # SKIP needs credentials/)
    assert.match(output, /ok 2 - suite > todo test # TODO needs design/)
  })
})

describe('reporters quiet mode', () => {
  it('omits skipped tests from the spec reporter', (t) => {
    let output = captureOutput(t, () =>
      new SpecReporter({ quiet: true }).onResult(createPendingResults()),
    )

    assert.doesNotMatch(output, /skipped test/)
    assert.doesNotMatch(output, /needs credentials/)
    assert.match(output, /todo test # todo: needs design/)
  })

  it('omits skipped tests from the files reporter', (t) => {
    let output = captureOutput(t, () =>
      new FilesReporter({ quiet: true }).onResult(createPendingResults()),
    )

    assert.doesNotMatch(output, /skipped test/)
    assert.doesNotMatch(output, /needs credentials/)
    assert.match(output, /suite > todo test # todo: needs design/)
  })

  it('omits skipped tests from the TAP reporter', (t) => {
    let output = captureOutput(t, () =>
      new TapReporter({ quiet: true }).onResult(createPendingResults()),
    )

    assert.doesNotMatch(output, /skipped test/)
    assert.doesNotMatch(output, /SKIP needs credentials/)
    assert.match(output, /ok 1 - suite > todo test # TODO needs design/)
  })

  it('omits skipped tests from the dot reporter', (t) => {
    let output = captureOutput(t, () => {
      let reporter = new DotReporter({ quiet: true })
      reporter.onResult(createPendingResults())
      reporter.onSummary({ passed: 0, failed: 0, skipped: 1, todo: 1 }, 1)
    })

    assert.doesNotMatch(output, /skipped test/)
    assert.doesNotMatch(output, /needs credentials/)
    assert.match(output, /suite > todo test # todo: needs design/)
    assert.match(output, /skipped 1/)
  })
})

function createFailureResults(): TestResults {
  return {
    passed: 0,
    failed: 1,
    skipped: 0,
    todo: 0,
    tests: [
      {
        name: 'test',
        suiteName: 'failures',
        status: 'failed',
        duration: 0,
        error: {
          message: 'body failed\nfirst cleanup failed\nsecond cleanup failed\nafterEach failed',
          stack: [
            'Error: body failed\n    at testBodySource (test.ts:1:1)',
            'Error: first cleanup failed\n    at firstCleanupSource (test.ts:2:1)',
            'Error: second cleanup failed\n    at secondCleanupSource (test.ts:3:1)',
            'Error: afterEach failed\n    at afterEachSource (test.ts:4:1)',
          ].join('\n\n'),
        },
      },
    ],
  }
}

function assertFailureSources(output: string): void {
  assert.match(output, /at (?:Object\.)?testBodySource/)
  assert.match(output, /at firstCleanupSource/)
  assert.match(output, /at secondCleanupSource/)
  assert.match(output, /at (?:Object\.)?afterEachSource/)
}

function createPendingResults(): TestResults {
  return {
    passed: 0,
    failed: 0,
    skipped: 1,
    todo: 1,
    tests: [
      {
        name: 'skipped test',
        suiteName: 'suite',
        status: 'skipped',
        reason: 'needs credentials',
        duration: 0,
      },
      {
        name: 'todo test',
        suiteName: 'suite',
        status: 'todo',
        reason: 'needs design',
        duration: 0,
      },
    ],
  }
}

function captureOutput(t: TestContext, fn: () => void): string {
  let chunks: string[] = []
  let log = t.mock.method(console, 'log', (...args: unknown[]) => {
    chunks.push(`${args.map(String).join(' ')}\n`)
  })
  let write = t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    chunks.push(String(chunk))
    return true
  })
  try {
    fn()
  } finally {
    log.mock.restore()
    write.mock.restore()
  }
  return stripAnsi(chunks.join(''))
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
}
