import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { renderDemoSource } from './demos.tsx'

describe('renderDemoSource()', () => {
  it('highlights demo source with light-dark() Shiki colors', async () => {
    let html = await renderDemoSource('let count = 1\n')

    assert.match(html, /<pre class="shiki shiki-themes github-light github-dark"/)
    assert.match(html, /style="color:light-dark\(/)
    assert.doesNotMatch(html, /style="color:#/)
  })
})
