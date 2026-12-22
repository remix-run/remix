import assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  getPackageExportSideEffects,
  getSideEffectPatternPairingIssues,
} from './package-side-effects.ts'

describe('getPackageExportSideEffects', () => {
  it('treats missing sideEffects, missing exports, and invalid sideEffects arrays as side-effectful', () => {
    assert.deepEqual(
      getPackageExportSideEffects(
        {
          exports: { '.': './src/index.ts' },
          publishConfig: { exports: { '.': './dist/index.js' } },
        },
        '.',
      ),
      { published: true, source: true },
    )
    assert.deepEqual(getPackageExportSideEffects({ exports: {} }, './missing'), {
      published: true,
      source: true,
    })
    assert.deepEqual(
      getPackageExportSideEffects(
        {
          exports: { '.': './src/index.ts' },
          sideEffects: [false],
        },
        '.',
      ),
      { published: true, source: true },
    )
  })

  it('treats sideEffects false as side-effect-free', () => {
    assert.deepEqual(
      getPackageExportSideEffects(
        {
          exports: { '.': './src/index.ts' },
          publishConfig: { exports: { '.': './dist/index.js' } },
          sideEffects: false,
        },
        '.',
      ),
      { published: false, source: false },
    )
  })

  it('matches source and published targets independently', () => {
    assert.deepEqual(
      getPackageExportSideEffects(
        {
          exports: { '.': './src/index.ts' },
          publishConfig: { exports: { '.': './dist/index.js' } },
          sideEffects: ['./src/index.ts'],
        },
        '.',
      ),
      { published: false, source: true },
    )
  })

  it('matches basename-only globs at any depth and treats leading ./ patterns as package-root-relative', () => {
    let manifest = {
      exports: { './register': './src/runtime/register.ts' },
      publishConfig: { exports: { './register': './dist/runtime/register.js' } },
    }
    assert.deepEqual(
      getPackageExportSideEffects({ ...manifest, sideEffects: ['register.*'] }, './register'),
      { published: true, source: true },
    )
    assert.deepEqual(
      getPackageExportSideEffects({ ...manifest, sideEffects: ['./register.ts'] }, './register'),
      { published: false, source: false },
    )
  })

  it('is side-effectful when any conditional runtime target matches and ignores type-only targets', () => {
    assert.deepEqual(
      getPackageExportSideEffects(
        {
          exports: {
            './runtime': {
              types: './src/runtime.d.ts',
              browser: './src/runtime.browser.ts',
              default: './src/runtime.node.ts',
            },
          },
          publishConfig: {
            exports: {
              './runtime': {
                types: './dist/runtime.d.ts',
                browser: './dist/runtime.browser.js',
                default: './dist/runtime.node.js',
              },
            },
          },
          sideEffects: ['**/*.node.*'],
        },
        './runtime',
      ),
      { published: true, source: true },
    )
    assert.deepEqual(
      getPackageExportSideEffects(
        {
          exports: { './types': { types: './src/types.d.ts' } },
          publishConfig: { exports: { './types': { types: './dist/types.d.ts' } } },
          sideEffects: true,
        },
        './types',
      ),
      { published: false, source: false },
    )
  })
})

describe('getSideEffectPatternPairingIssues', () => {
  it('accepts paired source and published file patterns, normalizing relative prefixes and ignoring outside trees', () => {
    assert.deepEqual(
      getSideEffectPatternPairingIssues([
        './src/register.ts',
        './dist/register.js',
        'src/normalized.ts',
        './dist/normalized.js',
        './src/loader.mts',
        './dist/loader.mjs',
        './src/hook.cts',
        './dist/hook.cjs',
        './src/styles/global.css',
        './dist/styles/global.css',
        '*.css',
        './vendor/runtime.js',
      ]),
      { missingPublished: [], unsupportedPatterns: [], unmatchedPublished: [] },
    )
  })

  it('reports unpaired source and published patterns', () => {
    assert.deepEqual(getSideEffectPatternPairingIssues(['./src/register.ts', './dist/orphan.js']), {
      missingPublished: [{ source: './src/register.ts', expectedPublished: './dist/register.js' }],
      unsupportedPatterns: [],
      unmatchedPublished: ['./dist/orphan.js'],
    })
  })

  it('reports glob patterns under source and published trees as unsupported', () => {
    assert.deepEqual(
      getSideEffectPatternPairingIssues(['./src/runtime/**/*.tsx', './dist/runtime/**/*.js']),
      {
        missingPublished: [],
        unsupportedPatterns: ['./src/runtime/**/*.tsx', './dist/runtime/**/*.js'],
        unmatchedPublished: [],
      },
    )
  })
})
