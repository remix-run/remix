import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { mimeTypeToContentType } from './mime-type-to-content-type.ts'

describe('mimeTypeToContentType()', () => {
  it('adds utf-8 charset for text/*, +json, application/json, and application/javascript', () => {
    assert.equal(mimeTypeToContentType('text/plain'), 'text/plain; charset=utf-8')
    assert.equal(mimeTypeToContentType('text/html'), 'text/html; charset=utf-8')
    assert.equal(mimeTypeToContentType('text/javascript'), 'text/javascript; charset=utf-8')
    assert.equal(mimeTypeToContentType('application/json'), 'application/json; charset=utf-8')
    assert.equal(
      mimeTypeToContentType('application/manifest+json'),
      'application/manifest+json; charset=utf-8',
    )
    assert.equal(
      mimeTypeToContentType('application/javascript'),
      'application/javascript; charset=utf-8',
    )
  })

  it('omits charset for text/xml, binary, and unknown non-text types', () => {
    assert.equal(mimeTypeToContentType('text/xml'), 'text/xml')
    assert.equal(mimeTypeToContentType('image/png'), 'image/png')
    assert.equal(mimeTypeToContentType('video/mp4'), 'video/mp4')
    assert.equal(mimeTypeToContentType('application/octet-stream'), 'application/octet-stream')
    assert.equal(mimeTypeToContentType('font/woff2'), 'font/woff2')
    assert.equal(mimeTypeToContentType('application/x-custom'), 'application/x-custom')
  })

  it('does not duplicate charset when already present', () => {
    assert.equal(mimeTypeToContentType('text/plain; charset=utf-8'), 'text/plain; charset=utf-8')
    assert.equal(
      mimeTypeToContentType('text/html;charset=iso-8859-1'),
      'text/html;charset=iso-8859-1',
    )
  })
})
