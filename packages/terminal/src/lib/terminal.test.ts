import * as assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createTerminal, type TerminalOutputStream } from './terminal.ts'

describe('createTerminal', () => {
  it('writes output, errors, and control sequences to injected streams', () => {
    let env = { TERM: 'xterm-256color' }
    let stdin = { isTTY: true }
    let stdout = createMemoryStream({ isTTY: true })
    let stderr = createMemoryStream()
    let terminal = createTerminal({ colors: true, env, stdin, stdout, stderr })

    assert.equal(terminal.env, env)
    assert.equal(terminal.stdin, stdin)
    assert.equal(terminal.stdout, stdout)
    assert.equal(terminal.stderr, stderr)

    terminal.write('step: ')
    terminal.writeLine(terminal.styles.green('ok'))
    terminal.writeLine()
    terminal.error('warn: ')
    terminal.errorLine(terminal.styles.red('fail'))
    terminal.errorLine()
    terminal.clearLine()
    terminal.eraseDown()
    terminal.cursorTo(0)
    terminal.cursorTo(2, 1)
    terminal.moveCursor(3, -1)
    terminal.hideCursor()
    terminal.showCursor()

    assert.equal(
      stdout.output,
      'step: \x1b[32mok\x1b[39m\n\n\x1b[2K\x1b[J\x1b[1G\x1b[2;3H\x1b[3C\x1b[1A\x1b[?25l\x1b[?25h',
    )
    assert.equal(stderr.output, 'warn: \x1b[31mfail\x1b[39m\n\n')
  })

  it('uses explicit colors option or configured color-detection stream', () => {
    let stdout = createMemoryStream({ isTTY: false })
    let detected = createTerminal({ env: {}, stdout, stream: { isTTY: true } })
    assert.equal(detected.styles.enabled, true)
    detected.writeLine(detected.styles.green('ok'))
    assert.equal(stdout.output, '\x1b[32mok\x1b[39m\n')

    let disabled = createTerminal({
      colors: false,
      env: {},
      stdout: createMemoryStream({ isTTY: true }),
    })
    assert.equal(disabled.styles.enabled, false)
  })

  it('reports TTY and interactivity from injected streams', () => {
    let interactive = createTerminal({
      env: {},
      stdin: { isTTY: true },
      stdout: createMemoryStream({ isTTY: true }),
    })
    assert.equal(interactive.isTTY, true)
    assert.equal(interactive.isInteractive, true)

    let nonInteractiveInput = createTerminal({
      env: {},
      stdin: { isTTY: false },
      stdout: createMemoryStream({ isTTY: true }),
    })
    assert.equal(nonInteractiveInput.isTTY, true)
    assert.equal(nonInteractiveInput.isInteractive, false)

    let nonTtyOutput = createTerminal({
      env: {},
      stdin: { isTTY: true },
      stdout: createMemoryStream({ isTTY: false }),
    })
    assert.equal(nonTtyOutput.isTTY, false)
    assert.equal(nonTtyOutput.isInteractive, false)
  })
})

interface MemoryStream extends TerminalOutputStream {
  output: string
}

function createMemoryStream(options: { isTTY?: boolean } = {}): MemoryStream {
  return {
    isTTY: options.isTTY,
    output: '',
    write(chunk) {
      this.output += chunk
    },
  }
}
