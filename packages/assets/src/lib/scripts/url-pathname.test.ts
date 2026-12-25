import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { compileRoutes } from '../routes.ts'
import {
  getScriptStableUrlPathname,
  rewriteRelativeScriptImportSpecifier,
  resolveScriptFilePathFromUrlPathname,
  toCompiledScriptUrlPathname,
} from './url-pathname.ts'

describe('script url pathnames', () => {
  let routes = compileRoutes('/assets', [
    {
      mounts: { '/app': 'app' },
      rootDir: '/repo/project',
    },
  ])

  let files = new Set([
    '/repo/project/app/entry.ts',
    '/repo/project/app/prompt-button.tsx',
    '/repo/project/app/dep.js',
  ])

  let resolveActualPath = (filePath: string) => (files.has(filePath) ? filePath : null)

  it('serves compiled TypeScript modules at .js URLs', () => {
    assert.equal(
      getScriptStableUrlPathname(routes, '/repo/project/app/entry.ts'),
      '/assets/app/entry.js',
    )
    assert.equal(
      getScriptStableUrlPathname(routes, '/repo/project/app/prompt-button.tsx'),
      '/assets/app/prompt-button.js',
    )
    assert.equal(
      toCompiledScriptUrlPathname('/assets/npm/lodash.ts'),
      '/assets/npm/lodash.js',
    )
  })

  it('resolves .js URLs back to TypeScript source files', () => {
    assert.equal(
      resolveScriptFilePathFromUrlPathname(routes, '/assets/app/entry.js', resolveActualPath),
      '/repo/project/app/entry.ts',
    )
    assert.equal(
      resolveScriptFilePathFromUrlPathname(routes, '/assets/app/prompt-button.js', resolveActualPath),
      '/repo/project/app/prompt-button.tsx',
    )
    assert.equal(
      resolveScriptFilePathFromUrlPathname(routes, '/assets/app/dep.js', resolveActualPath),
      '/repo/project/app/dep.js',
    )
  })

  it('rewrites relative TypeScript import specifiers to .js', () => {
    assert.equal(rewriteRelativeScriptImportSpecifier('./dep.ts'), './dep.js')
    assert.equal(rewriteRelativeScriptImportSpecifier('./widget.tsx'), './widget.js')
    assert.equal(rewriteRelativeScriptImportSpecifier('../shared/format.mts'), '../shared/format.js')
    assert.equal(rewriteRelativeScriptImportSpecifier('./dep.js'), './dep.js')
    assert.equal(rewriteRelativeScriptImportSpecifier('react'), 'react')
  })
})