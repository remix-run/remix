import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { parseMarkdownRoot } from 'remix-docs-shared/markdown/parser'

import { readMarkdownFrameReferences, replaceMarkdownFrames, splitMarkdownRoot } from './frames.ts'

describe('readMarkdownFrameReferences', () => {
  it('collects every ::frame directive with its trimmed source and line number', () => {
    let source = [
      '# Title',
      '',
      'Intro paragraph.',
      '',
      '::frame{src="/examples/04-rendering-ui/button-basic/"}',
      '',
      'Between frames.',
      '',
      '::frame{src=" /examples/05-interactivity/basic-counter/ "}',
      '',
    ].join('\n')

    assert.deepEqual(readMarkdownFrameReferences(source), [
      { src: '/examples/04-rendering-ui/button-basic/', lineNumber: 5 },
      { src: '/examples/05-interactivity/basic-counter/', lineNumber: 9 },
    ])
  })

  it('parses the raw source so line numbers stay aligned with the file', () => {
    // Frontmatter is included in the raw source, so the directive on line 4
    // (after a 3-line frontmatter block) reports line 4, not line 1.
    let source = ['---', 'title: Chapter', '---', '::frame{src="/x/y"}', ''].join('\n')
    assert.deepEqual(readMarkdownFrameReferences(source), [{ src: '/x/y', lineNumber: 4 }])
  })

  it('ignores non-frame directives and frames without a non-blank src', () => {
    let source = [
      '# Title',
      '',
      '::callout{src=/x}',
      '',
      '::frame{}',
      '',
      '::frame{src=" "}',
      '',
      '::frame{src="/x/y"}',
      '',
    ].join('\n')

    assert.deepEqual(readMarkdownFrameReferences(source), [{ src: '/x/y', lineNumber: 9 }])
    assert.deepEqual(readMarkdownFrameReferences('# Title\n\nNo frames here.\n'), [])
  })
})

describe('splitMarkdownRoot', () => {
  it('emits markdown and frame segments with their starting line numbers', () => {
    let source = ['Line one.', '', '::frame{src="/x/y"}', '', 'After frame.'].join('\n')
    let segments = splitMarkdownRoot(parseMarkdownRoot(source))

    assert.deepEqual(
      segments.map((segment) =>
        segment.type === 'frame'
          ? { type: 'frame', src: segment.src, lineNumber: segment.lineNumber }
          : {
              type: 'markdown',
              childCount: segment.children.length,
              lineNumber: segment.lineNumber,
            },
      ),
      [
        { type: 'markdown', childCount: 1, lineNumber: 1 },
        { type: 'frame', src: '/x/y', lineNumber: 3 },
        { type: 'markdown', childCount: 1, lineNumber: 5 },
      ],
    )
  })

  it('does not emit empty markdown segments between adjacent frames or definition-only blocks', () => {
    let source = [
      '::frame{src="/a"}',
      '',
      '[ref]: https://example.com',
      '',
      '::frame{src="/b"}',
      '',
    ].join('\n')
    assert.deepEqual(splitMarkdownRoot(parseMarkdownRoot(source)), [
      { type: 'frame', src: '/a', lineNumber: 1 },
      { type: 'frame', src: '/b', lineNumber: 5 },
    ])
  })

  it('emits a single markdown segment when there are no frames', () => {
    let segments = splitMarkdownRoot(parseMarkdownRoot('# Title\n\nBody.\n'))
    assert.equal(segments.length, 1)
    assert.equal(segments[0].type, 'markdown')
  })
})

describe('replaceMarkdownFrames', () => {
  it('replaces multiple ::frame directives across CRLF input and leaves other markdown untouched', async () => {
    let source = [
      '---',
      'title: Chapter',
      '---',
      '',
      'Intro with `::frame{src="/not/a/frame/"}` in code.',
      '',
      '::frame{src="/examples/a/first/"}',
      '',
      '::note{src="/x/"}',
      '',
      '::frame{src="/examples/b/second/"}',
      '',
    ].join('\r\n')

    let result = await replaceMarkdownFrames(source, async (src) => `<${src}>`)

    assert.equal(
      result,
      [
        '---',
        'title: Chapter',
        '---',
        '',
        'Intro with `::frame{src="/not/a/frame/"}` in code.',
        '',
        '</examples/a/first/>',
        '',
        '::note{src="/x/"}',
        '',
        '</examples/b/second/>',
        '',
      ].join('\n'),
    )
  })

  it('removes frames that resolve to an empty string', async () => {
    let source = ['Before.', '', '::frame{src="/examples/a/b/"}', '', 'After.', ''].join('\n')

    let result = await replaceMarkdownFrames(source, async () => '')

    assert.equal(result, ['Before.', '', 'After.', ''].join('\n'))
  })
})
