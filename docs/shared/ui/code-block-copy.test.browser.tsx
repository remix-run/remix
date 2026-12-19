import * as assert from 'remix/assert'
import { createRoot } from 'remix/component'
import { describe, it } from 'remix/test'

import { CodeBlockCopyButtons } from './public/code-block-copy.tsx'

describe('CodeBlockCopyButtons', () => {
  it('restarts after navigation and cancels stale clipboard work', async (t) => {
    let attemptedCopies: string[] = []
    let firstCopy = Promise.withResolvers<void>()
    let lastCopy = Promise.resolve()
    t.mock.method(navigator.clipboard, 'writeText', (text: string) => {
      attemptedCopies.push(text)
      lastCopy = attemptedCopies.length === 1 ? firstCopy.promise : Promise.resolve()
      return lastCopy
    })

    let content = document.createElement('div')
    content.innerHTML = `
      <div id="test-code-blocks">
        <div data-code-block>
          <pre>let count = 1</pre>
          <button type="button" data-code-block-copy>Copy</button>
        </div>
      </div>
    `
    document.body.append(content)

    let behaviorContainer = document.createElement('div')
    let root = createRoot(behaviorContainer)
    let codeBlocks = document.getElementById('test-code-blocks')
    let copyButton = codeBlocks?.querySelector<HTMLButtonElement>('[data-code-block-copy]')
    if (!codeBlocks || !copyButton) throw new Error('Missing code block fixture elements')

    t.after(() => {
      root.dispose()
      content.remove()
    })

    root.render(<CodeBlockCopyButtons rootId="test-code-blocks" />)
    root.flush()
    copyButton.click()
    assert.deepEqual(attemptedCopies, ['let count = 1'])

    codeBlocks.id = 'next-code-blocks'
    root.render(<CodeBlockCopyButtons rootId="next-code-blocks" />)
    root.flush()

    // The click handler awaited each write before this test did, so it has finished.
    firstCopy.resolve()
    await firstCopy.promise
    assert.equal(copyButton.hasAttribute('data-copied'), false)

    copyButton.click()
    await lastCopy
    assert.deepEqual(attemptedCopies, ['let count = 1', 'let count = 1'])
    assert.equal(copyButton.getAttribute('data-copied'), 'true')

    root.render(<CodeBlockCopyButtons rootId="next-code-blocks" />)
    root.flush()
    assert.equal(copyButton.hasAttribute('data-copied'), false)
  })
})
