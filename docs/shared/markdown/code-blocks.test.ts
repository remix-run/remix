import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import {
  addLineNumbers,
  looksLikeMeta,
  readCodeBlockInfo,
  readCodeBlockMetaParameter,
  readHighlightedLines,
} from './code-blocks.ts'

describe('looksLikeMeta', () => {
  it('distinguishes bracket and key=value meta strings from language names', () => {
    assert.equal(looksLikeMeta('[1-3]'), true)
    assert.equal(looksLikeMeta('{1,2}'), true)
    assert.equal(looksLikeMeta('filename=app.ts'), true)
    assert.equal(looksLikeMeta('highlight=2-4'), true)
    assert.equal(looksLikeMeta('ts'), false)
    assert.equal(looksLikeMeta('tsx'), false)
    assert.equal(looksLikeMeta('js'), false)
  })
})

describe('readCodeBlockMetaParameter', () => {
  it('reads bare, double-quoted, and single-quoted values', () => {
    assert.equal(readCodeBlockMetaParameter('filename=app.ts', 'filename'), 'app.ts')
    assert.equal(
      readCodeBlockMetaParameter('filename=app/router.ts title=other', 'filename'),
      'app/router.ts',
    )
    assert.equal(
      readCodeBlockMetaParameter('filename="app/router.ts" lines=[1-3]', 'filename'),
      'app/router.ts',
    )
    assert.equal(
      readCodeBlockMetaParameter("filename='app/router.ts'", 'filename'),
      'app/router.ts',
    )
  })

  it('returns undefined when absent or only a partial key name matches', () => {
    assert.equal(readCodeBlockMetaParameter('lines=[1-3]', 'filename'), undefined)
    assert.equal(readCodeBlockMetaParameter('myfilename=app.ts', 'filename'), undefined)
    assert.equal(readCodeBlockMetaParameter('filename_extra=app.ts', 'filename'), undefined)
  })
})

describe('readHighlightedLines', () => {
  it('collects bare groups, highlight=, lines=, and combined forms', () => {
    assert.deepEqual(readHighlightedLines('{1,3,5}'), new Set([1, 3, 5]))
    assert.deepEqual(readHighlightedLines('[1-3]'), new Set([1, 2, 3]))
    assert.deepEqual(readHighlightedLines('highlight=2-4'), new Set([2, 3, 4]))
    assert.deepEqual(readHighlightedLines('lines=1,2,5'), new Set([1, 2, 5]))
    assert.deepEqual(
      readHighlightedLines('{1} [2-3] highlight=4 lines=6,7'),
      new Set([1, 2, 3, 4, 6, 7]),
    )
  })

  it('ignores empty meta, zero, negative numbers, and inverted ranges', () => {
    assert.deepEqual(readHighlightedLines(''), new Set())
    assert.deepEqual(readHighlightedLines('[0,1,-2]'), new Set([1]))
    assert.deepEqual(readHighlightedLines('[5-2]'), new Set())
  })
})

describe('addLineNumbers', () => {
  it('strips wrappers, parses singles and ranges, and ignores blank or missing specs', () => {
    let lines = new Set<number>()
    addLineNumbers(lines, '[1-2]')
    addLineNumbers(lines, '{4,,6-7}')
    addLineNumbers(lines, undefined)
    addLineNumbers(lines, '   ')

    assert.deepEqual(lines, new Set([1, 2, 4, 6, 7]))
  })
})

describe('readCodeBlockInfo', () => {
  it('defaults missing or meta-like language strings to TypeScript', () => {
    assert.equal(readCodeBlockInfo(undefined, undefined).language, 'typescript')
    assert.equal(readCodeBlockInfo('', '').language, 'typescript')
    assert.equal(readCodeBlockInfo('ts', 'filename=app.ts').language, 'ts')

    // remark assigns the info string to `language` when there is no meta.
    let reclaimed = readCodeBlockInfo('[1-3]', undefined)
    assert.equal(reclaimed.language, 'typescript')
    assert.deepEqual(reclaimed.highlightedLines, new Set([1, 2, 3]))
  })

  it('reads filename with title fallback alongside highlighted lines', () => {
    let withFilename = readCodeBlockInfo('tsx', 'filename=app/router.ts lines=[2-4]')
    assert.equal(withFilename.filename, 'app/router.ts')
    assert.deepEqual(withFilename.highlightedLines, new Set([2, 3, 4]))

    assert.equal(readCodeBlockInfo('tsx', 'title=router.ts').filename, 'router.ts')
    assert.equal('filename' in readCodeBlockInfo('ts', 'lines=[1-3]'), false)
  })
})
