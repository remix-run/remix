import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { isCompressibleMimeType } from './is-compressible-mime-type.ts'

describe('isCompressibleMimeType()', () => {
  it('returns true for mime-db compressible types and generic text/+json/+text/+xml patterns', () => {
    assert.equal(isCompressibleMimeType('application/json'), true)
    assert.equal(isCompressibleMimeType('application/javascript'), true)
    assert.equal(isCompressibleMimeType('text/custom'), true)
    assert.equal(isCompressibleMimeType('TEXT/CUSTOM'), true)
    assert.equal(isCompressibleMimeType('application/vnd.api+json'), true)
    assert.equal(isCompressibleMimeType('application/custom+xml'), true)
    assert.equal(isCompressibleMimeType('application/something+text'), true)
  })

  it('returns false for non-compressible types and empty input', () => {
    assert.equal(isCompressibleMimeType(''), false)
    assert.equal(isCompressibleMimeType('image/png'), false)
    assert.equal(isCompressibleMimeType('video/mp4'), false)
    assert.equal(isCompressibleMimeType('audio/mpeg'), false)
  })

  it('strips Content-Type parameters and surrounding whitespace', () => {
    assert.equal(isCompressibleMimeType('text/html; charset=utf-8'), true)
    assert.equal(isCompressibleMimeType('  application/json  ;  charset=utf-8'), true)
    assert.equal(
      isCompressibleMimeType('multipart/form-data; boundary=----WebKitFormBoundary'),
      false,
    )
    assert.equal(isCompressibleMimeType('image/png; name="photo.png"'), false)
  })
})
