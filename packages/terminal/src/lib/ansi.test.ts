import * as assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ansi, stripAnsi } from './ansi.ts'

describe('ansi', () => {
  it('exposes raw style and control sequences', () => {
    assert.equal(ansi.reset, '\x1b[0m')
    assert.equal(ansi.red, '\x1b[31m')
    assert.equal(ansi.greenBright, '\x1b[92m')
    assert.equal(ansi.bgBlue, '\x1b[44m')
    assert.equal(ansi.clearLine, '\x1b[2K')
    assert.equal(ansi.eraseDown, '\x1b[J')
    assert.equal(ansi.hideCursor, '\x1b[?25l')
    assert.equal(ansi.showCursor, '\x1b[?25h')
  })

  it('generates cursor position sequences', () => {
    assert.equal(ansi.cursorTo(0), '\x1b[1G')
    assert.equal(ansi.cursorTo(4, 2), '\x1b[3;5H')
    assert.equal(ansi.cursorTo(-1, Number.NaN), '\x1b[1;1H')
    assert.equal(ansi.cursorTo(Infinity, -Infinity), '\x1b[1;1H')
    assert.equal(ansi.cursorTo(2.8, 4.9), '\x1b[5;3H')
  })

  it('generates cursor movement sequences', () => {
    assert.equal(ansi.moveCursor(2, 3), '\x1b[2C\x1b[3B')
    assert.equal(ansi.moveCursor(-2, -3), '\x1b[2D\x1b[3A')
    assert.equal(ansi.moveCursor(2.8, -3.1), '\x1b[2C\x1b[3A')
    assert.equal(ansi.moveCursor(3, 0), '\x1b[3C')
    assert.equal(ansi.moveCursor(0, -2), '\x1b[2A')
    assert.equal(ansi.moveCursor(0, Number.NaN), '')
    assert.equal(ansi.moveCursor(Infinity, -Infinity), '')
  })
})

describe('stripAnsi', () => {
  it('strips CSI and OSC escape sequences and preserves plain text', () => {
    assert.equal(stripAnsi(''), '')
    assert.equal(stripAnsi('plain text'), 'plain text')
    assert.equal(stripAnsi('\x1b[31mError\x1b[0m'), 'Error')
    assert.equal(stripAnsi('\x1b[1;31mError\x1b[0m'), 'Error')
    assert.equal(stripAnsi('\x1b]8;;https://remix.run\x07Remix\x1b]8;;\x07'), 'Remix')
    assert.equal(stripAnsi('\x1b]8;;https://remix.run\x1b\\Remix\x1b]8;;\x1b\\'), 'Remix')
  })
})
