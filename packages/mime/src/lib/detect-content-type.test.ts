import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { detectContentType } from './detect-content-type.ts'

describe('detectContentType()', () => {
  it('combines MIME type detection with Content-Type charset formatting', () => {
    assert.equal(detectContentType('style.css'), 'text/css; charset=utf-8')
    assert.equal(detectContentType('mjs'), 'text/javascript; charset=utf-8')
    assert.equal(detectContentType('path/to/data.json'), 'application/json; charset=utf-8')
    assert.equal(detectContentType('image.png'), 'image/png')
    assert.equal(detectContentType('xml'), 'text/xml')
    assert.equal(detectContentType('svg'), 'image/svg+xml')
  })

  it('returns undefined for unknown extensions', () => {
    assert.equal(detectContentType('unknown'), undefined)
    assert.equal(detectContentType('file.xxyyzz'), undefined)
  })
})
