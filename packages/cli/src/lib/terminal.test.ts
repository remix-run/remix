import * as process from 'node:process'
import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { withCapturedWrites, withTTY } from '../../test/capture-output.ts'
import { withEnv } from '../../test/with-env.ts'
import {
  bold,
  clearCurrentLine,
  configureColors,
  lightBlue,
  lightGreen,
  lightMagenta,
  lightRed,
  remixWordmark,
  reset,
  restoreTerminalFormatting,
} from './terminal.ts'

describe('terminal', () => {
  it('styles stdout, stderr, and the Remix wordmark when ansi is enabled', () => {
    withEnv({ FORCE_COLOR: '1', NO_COLOR: undefined, TERM: 'xterm-256color' }, () =>
      withTTY(process.stdout, true, () =>
        withTTY(process.stderr, true, () => {
          configureColors({ disabled: false })

          assert.equal(bold('ok'), '\u001B[1mok\u001B[0m')
          assert.equal(lightBlue('hi'), '\u001B[94mhi\u001B[0m')
          assert.equal(lightGreen('yes'), '\u001B[92myes\u001B[0m')
          assert.equal(lightMagenta('wow'), '\u001B[95mwow\u001B[0m')
          assert.equal(reset(process.stdout), '\u001B[0m')
          assert.equal(lightRed('nope', process.stderr), '\u001B[91mnope\u001B[0m')
          assert.equal(reset(process.stderr), '\u001B[0m')
          assert.equal(
            remixWordmark(),
            '\u001B[94mR\u001B[0m\u001B[92mE\u001B[0m\u001B[93mM\u001B[0m\u001B[95mI\u001B[0m\u001B[91mX\u001B[0m',
          )
          assert.equal(clearCurrentLine(), '\r\u001B[2K')
        }),
      ),
    )
  })

  it('disables color when not a tty, NO_COLOR is set, TERM is dumb, or disabled by flag', () => {
    withEnv({ FORCE_COLOR: undefined, NO_COLOR: undefined, TERM: 'xterm-256color' }, () => {
      withTTY(process.stdout, false, () => {
        configureColors({ disabled: false })
        assert.equal(bold('ok'), 'ok')
        assert.equal(reset(process.stdout), '')
      })

      withTTY(process.stderr, false, () => {
        configureColors({ disabled: false })
        assert.equal(lightRed('nope', process.stderr), 'nope')
        assert.equal(reset(process.stderr), '')
      })

      withTTY(process.stdout, true, () => {
        configureColors({ disabled: true })
        assert.equal(bold('ok'), 'ok')
        assert.equal(reset(process.stdout), '')
      })
    })

    withEnv({ FORCE_COLOR: undefined, NO_COLOR: '1', TERM: 'xterm-256color' }, () =>
      withTTY(process.stdout, true, () => {
        configureColors({ disabled: false })
        assert.equal(bold('ok'), 'ok')
        assert.equal(remixWordmark(), 'REMIX')
        assert.equal(reset(process.stdout), '')
      }),
    )

    withEnv({ FORCE_COLOR: undefined, NO_COLOR: undefined, TERM: 'dumb' }, () =>
      withTTY(process.stdout, true, () => {
        configureColors({ disabled: false })
        assert.equal(bold('ok'), 'ok')
        assert.equal(remixWordmark(), 'REMIX')
        assert.equal(reset(process.stdout), '')
      }),
    )
  })

  it('restores terminal formatting on stdout when stdout supports ansi', () => {
    withEnv({ TERM: 'xterm-256color' }, () =>
      withTTY(process.stdout, true, () =>
        withCapturedWrites(process.stdout, (writes) => {
          configureColors({ disabled: true })

          restoreTerminalFormatting()

          assert.deepEqual(writes, ['\u001B[0m'])
        }),
      ),
    )
  })

  it('restores terminal formatting on stderr when only stderr supports ansi', () => {
    withEnv({ TERM: 'xterm-256color' }, () =>
      withTTY(process.stdout, false, () =>
        withTTY(process.stderr, true, () =>
          withCapturedWrites(process.stderr, (writes) => {
            configureColors({ disabled: false })

            restoreTerminalFormatting()

            assert.deepEqual(writes, ['\u001B[0m'])
          }),
        ),
      ),
    )
  })

  it('does not restore terminal formatting when ansi is unavailable', () => {
    withEnv({ TERM: 'dumb' }, () =>
      withTTY(process.stdout, true, () =>
        withCapturedWrites(process.stdout, (writes) => {
          restoreTerminalFormatting()

          assert.deepEqual(writes, [])
        }),
      ),
    )
  })
})
