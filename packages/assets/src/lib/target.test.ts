import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { transformSync } from 'oxc-transform'

import { resolveScriptTarget, resolveStyleTarget } from './target.ts'
import type { AssetTarget } from './target.ts'

describe('resolveScriptTarget', () => {
  it('accepts top-level browser and numeric ECMAScript targets', () => {
    assert.deepEqual(resolveScriptTarget({ chrome: '109', safari: '16.4', es: '2020' }), [
      'es2020',
      'chrome109',
      'safari16.4',
    ])
    assert.deepEqual(resolveScriptTarget({ es: '2020' }), ['es2020'])
  })

  it('returns supported script targets that can be passed to transforms', () => {
    let result = transformSync(
      'entry.ts',
      'const data: { nested?: number } | null = { nested: 1 }\nexport let value = data?.nested ?? 0\n',
      {
        lang: 'ts',
        sourceType: 'module',
        target: resolveScriptTarget({
          chrome: '79',
        }),
      },
    )

    assert.deepEqual(result.errors, [])
    assert.doesNotMatch(result.code, /\?\?|\?\./)
  })

  it('rejects unsupported target keys and version ranges', () => {
    assert.throws(
      () => resolveScriptTarget({ android: '120' } as unknown as AssetTarget),
      /target\.android is not a supported target/,
    )
    assert.throws(
      () => resolveScriptTarget({ ios: '18.5-18.7' } as unknown as AssetTarget),
      /target\.ios must use "X", "X\.Y", or "X\.Y\.Z" version format/,
    )
  })

  it('rejects invalid es target values', () => {
    assert.throws(() => resolveScriptTarget({ es: '   ' }), /target\.es must be a non-empty string/)
    assert.throws(
      () => resolveScriptTarget({ es: 'es2020' }),
      /target\.es must use a single numeric year like "2020"/,
    )
    assert.throws(
      () => resolveScriptTarget({ es: '2014' }),
      /target\.es must use a four-digit year of 2015 or higher/,
    )
    assert.throws(
      () => resolveScriptTarget({ es: '6' }),
      /target\.es must use a four-digit year of 2015 or higher/,
    )
  })
})

describe('resolveStyleTarget', () => {
  it('maps ios to ios_saf and ignores target.es', () => {
    let target = resolveStyleTarget({
      es: '2020',
      ios: '15.6',
      safari: '16.4',
    })

    assert.deepEqual(target, {
      ios_saf: (15 << 16) | (6 << 8),
      safari: (16 << 16) | (4 << 8),
    })
  })
})
