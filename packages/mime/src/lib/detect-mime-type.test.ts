import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { detectMimeType } from './detect-mime-type.ts'

describe('detectMimeType()', () => {
  it('detects MIME types from extensions, filenames, multi-dot names, and paths', () => {
    assert.equal(detectMimeType('txt'), 'text/plain')
    assert.equal(detectMimeType('.html'), 'text/html')
    assert.equal(detectMimeType('data.json'), 'application/json')
    assert.equal(detectMimeType('app.min.js'), 'text/javascript')
    assert.equal(detectMimeType('path/to/style.css'), 'text/css')
    assert.equal(detectMimeType('/absolute/path/file.html'), 'text/html')
    assert.equal(detectMimeType('../relative/file.json'), 'application/json')
    assert.equal(detectMimeType('C:\\path\\to\\file.txt'), 'text/plain')
  })

  it('normalizes case and trims whitespace', () => {
    assert.equal(detectMimeType('TXT'), 'text/plain')
    assert.equal(detectMimeType('.HtMl'), 'text/html')
    assert.equal(detectMimeType('  file.JsOn  '), 'application/json')
  })

  it('detects representative built-in media and document formats', () => {
    assert.equal(detectMimeType('png'), 'image/png')
    assert.equal(detectMimeType('svg'), 'image/svg+xml')
    assert.equal(detectMimeType('webp'), 'image/webp')
    assert.equal(detectMimeType('mp4'), 'video/mp4')
    assert.equal(detectMimeType('mp3'), 'audio/mpeg')
    assert.equal(detectMimeType('zip'), 'application/zip')
    assert.equal(detectMimeType('pdf'), 'application/pdf')
  })

  it('returns undefined for unknown, empty, or extensionless inputs', () => {
    assert.equal(detectMimeType(''), undefined)
    assert.equal(detectMimeType('   '), undefined)
    assert.equal(detectMimeType('.'), undefined)
    assert.equal(detectMimeType('file.'), undefined)
    assert.equal(detectMimeType('notarealextension'), undefined)
    assert.equal(detectMimeType('file.notarealextension'), undefined)
    assert.equal(detectMimeType('path.with.dot/README'), undefined)
    assert.equal(detectMimeType('path/to/txt'), undefined)
  })

  it('returns undefined for inherited Object.prototype property names', () => {
    assert.equal(detectMimeType('constructor'), undefined)
    assert.equal(detectMimeType('file.constructor'), undefined)
    assert.equal(detectMimeType('file.__proto__'), undefined)
  })
})
