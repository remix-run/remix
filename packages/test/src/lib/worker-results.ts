import { inspect } from 'node:util'
import type { TestResults } from './reporters/results.ts'

export function formatAssertion(error: unknown) {
  if (
    !(error instanceof Error) ||
    !('code' in error) ||
    error.code !== 'ERR_ASSERTION' ||
    !('operator' in error) ||
    error.operator !== 'deepStrictEqual' ||
    !('actual' in error) ||
    !('expected' in error)
  ) {
    return undefined
  }

  // Inspect before sending the result so circular and non-serializable values stay printable.
  let options = { breakLength: Infinity, compact: true, customInspect: false }
  return {
    actual: inspect(error.actual, options),
    expected: inspect(error.expected, options),
  }
}

export function createFailedResults(error: unknown): TestResults {
  return {
    passed: 0,
    failed: 1,
    skipped: 0,
    todo: 0,
    tests: [
      {
        name: '',
        suiteName: '',
        status: 'failed',
        duration: 0,
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      },
    ],
  }
}
