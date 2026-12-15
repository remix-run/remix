import * as assert from '@remix-run/assert'
import { afterEach, beforeEach, describe, it } from '@remix-run/test'

import { defineMimeType, resetMimeTypes } from './define-mime-type.ts'
import { detectContentType } from './detect-content-type.ts'
import { detectMimeType } from './detect-mime-type.ts'
import { isCompressibleMimeType } from './is-compressible-mime-type.ts'
import { mimeTypeToContentType } from './mime-type-to-content-type.ts'

describe('defineMimeType()', () => {
  beforeEach(() => {
    resetMimeTypes()
  })

  afterEach(() => {
    resetMimeTypes()
  })

  describe('custom mime types', () => {
    it('registers custom extensions and normalizes case, leading dots, and whitespace', () => {
      defineMimeType({
        extensions: '  .MDX  ',
        mimeType: 'text/mdx',
      })
      defineMimeType({
        extensions: ['xfoo', '.XBAR', '  xbaz  '],
        mimeType: 'application/x-foobar',
      })

      assert.equal(detectMimeType('mdx'), 'text/mdx')
      assert.equal(detectMimeType('.MDX'), 'text/mdx')
      assert.equal(detectMimeType('post.mdx'), 'text/mdx')
      assert.equal(detectMimeType('xfoo'), 'application/x-foobar')
      assert.equal(detectMimeType('xbar'), 'application/x-foobar')
      assert.equal(detectMimeType('xbaz'), 'application/x-foobar')
    })

    it('overrides builtin extensions and prefers the last registration', () => {
      assert.equal(detectMimeType('ts'), 'video/mp2t')

      defineMimeType({
        extensions: 'ts',
        mimeType: 'text/typescript',
      })
      assert.equal(detectMimeType('ts'), 'text/typescript')

      defineMimeType({
        extensions: 'ts',
        mimeType: 'application/typescript',
      })
      assert.equal(detectMimeType('ts'), 'application/typescript')
    })

    it('detects multi-part extensions across POSIX and Windows paths', () => {
      defineMimeType({
        extensions: 'pit',
        mimeType: 'application/x-pit-document',
      })
      defineMimeType({
        extensions: 'be.pit',
        mimeType: 'application/x-be-pit-document',
      })
      defineMimeType({
        extensions: 'fr.pit',
        mimeType: 'application/x-fr-pit-document',
      })

      assert.equal(detectMimeType('filename.pit'), 'application/x-pit-document')
      assert.equal(detectMimeType('filename.other.pit'), 'application/x-pit-document')
      assert.equal(detectMimeType('filename.be.pit'), 'application/x-be-pit-document')
      assert.equal(detectMimeType('filename.fr.pit'), 'application/x-fr-pit-document')
      assert.equal(detectMimeType('be.pit'), 'application/x-be-pit-document')
      assert.equal(detectMimeType('.fr.pit'), 'application/x-fr-pit-document')
      assert.equal(detectMimeType('path/to/be.pit'), 'application/x-be-pit-document')
      assert.equal(detectMimeType('path\\to\\be.pit'), 'application/x-be-pit-document')
      assert.equal(detectMimeType('path/to/.fr.pit'), 'application/x-fr-pit-document')
      assert.equal(detectMimeType('path/to/pit'), undefined)
      assert.equal(detectMimeType('PATH/TO/FILENAME.BE.PIT'), 'application/x-be-pit-document')
    })
  })

  describe('custom compressibility', () => {
    it('overrides default compressibility in both directions and handles parameters', () => {
      assert.equal(isCompressibleMimeType('application/x-myformat'), false)
      assert.equal(isCompressibleMimeType('text/html'), true)

      defineMimeType({
        extensions: 'myext',
        mimeType: 'application/x-myformat',
        compressible: true,
      })
      defineMimeType({
        extensions: 'html',
        mimeType: 'text/html',
        compressible: false,
      })

      assert.equal(isCompressibleMimeType('application/x-myformat'), true)
      assert.equal(isCompressibleMimeType('application/x-myformat; charset=utf-8'), true)
      assert.equal(isCompressibleMimeType('text/html'), false)
    })

    it('falls back to default heuristics when compressible is omitted', () => {
      defineMimeType({ extensions: 'mdx', mimeType: 'text/mdx' })
      defineMimeType({ extensions: 'mybin', mimeType: 'application/x-mybin' })

      assert.equal(isCompressibleMimeType('text/mdx'), true)
      assert.equal(isCompressibleMimeType('application/x-mybin'), false)
    })
  })

  describe('custom charset', () => {
    it('applies custom charset and overrides default charset rules', () => {
      defineMimeType({
        extensions: 'myext',
        mimeType: 'application/x-myformat',
        charset: 'iso-8859-1',
      })
      defineMimeType({
        extensions: 'txt',
        mimeType: 'text/plain',
        charset: 'iso-8859-1',
      })

      assert.equal(
        mimeTypeToContentType('application/x-myformat'),
        'application/x-myformat; charset=iso-8859-1',
      )
      assert.equal(mimeTypeToContentType('text/plain'), 'text/plain; charset=iso-8859-1')
    })

    it('falls back to default heuristics when charset is omitted', () => {
      defineMimeType({ extensions: 'mdx', mimeType: 'text/mdx' })
      defineMimeType({ extensions: 'mybin', mimeType: 'application/x-mybin' })

      assert.equal(mimeTypeToContentType('text/mdx'), 'text/mdx; charset=utf-8')
      assert.equal(mimeTypeToContentType('application/x-mybin'), 'application/x-mybin')
    })

    it('preserves existing charset parameters and the text/xml exception', () => {
      defineMimeType({
        extensions: 'myext',
        mimeType: 'application/x-myformat',
        charset: 'utf-8',
      })
      defineMimeType({
        extensions: 'xml',
        mimeType: 'text/xml',
        charset: 'utf-8',
      })

      assert.equal(
        mimeTypeToContentType('application/x-myformat; charset=iso-8859-1'),
        'application/x-myformat; charset=iso-8859-1',
      )
      assert.equal(mimeTypeToContentType('text/xml'), 'text/xml')
    })
  })

  it('applies combined options across all lookup functions and clears them on resetMimeTypes()', () => {
    defineMimeType({
      extensions: 'myext',
      mimeType: 'application/x-myformat',
      compressible: true,
      charset: 'utf-8',
    })
    defineMimeType({
      extensions: 'txt',
      mimeType: 'text/custom',
    })

    assert.equal(detectMimeType('file.myext'), 'application/x-myformat')
    assert.equal(detectContentType('file.myext'), 'application/x-myformat; charset=utf-8')
    assert.equal(isCompressibleMimeType('application/x-myformat'), true)
    assert.equal(detectMimeType('txt'), 'text/custom')

    resetMimeTypes()

    assert.equal(detectMimeType('file.myext'), undefined)
    assert.equal(isCompressibleMimeType('application/x-myformat'), false)
    assert.equal(mimeTypeToContentType('application/x-myformat'), 'application/x-myformat')
    assert.equal(detectMimeType('txt'), 'text/plain')
  })
})
