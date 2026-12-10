import { SourceMap } from 'node:module'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  createAssetsComponentCompilerLoader,
  createServerComponentCompilerModuleHooks,
} from './loaders.ts'

const pillUrl = pathToFileURL(path.resolve('pill.tsx')).href
const mathUrl = pathToFileURL(path.resolve('math.ts')).href

const transpiledJs = [
  "import { jsx as _jsx } from 'remix/component/jsx-runtime'",
  "import { css } from 'remix/component'",
  "const pillStyle = css({ padding: '4px 8px' })",
  'export function Pill(handle) {',
  "  return () => _jsx('span', { mix: pillStyle, children: handle.props.label })",
  '}',
].join('\n')

const baseContext = {
  conditions: ['default'],
  format: 'module' as const,
  importAttributes: {},
}

describe('component-compiler loaders', () => {
  it('compiles transpiled browser modules in remix/assets loader and emits inline source maps when input has one', () => {
    let loader = createAssetsComponentCompilerLoader()
    let fakeMap = Buffer.from(
      JSON.stringify({
        version: 3,
        file: 'pill.js',
        sources: ['pill.tsx'],
        names: [],
        mappings: '',
      }),
    ).toString('base64')
    let result = loader(pillUrl, baseContext, () => ({
      format: 'module',
      source: `${transpiledJs}\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${fakeMap}`,
    }))

    assert.equal(typeof result.source, 'string')
    let code = result.source as string
    assert.ok(code.includes('from "remix/component/block-runtime"'))
    assert.ok(code.includes('_def('))
    assert.ok(!code.includes('const pillStyle'))

    let mapMatch = code.match(
      /\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)$/,
    )
    assert.ok(mapMatch)
    let decoded = JSON.parse(Buffer.from(mapMatch[1], 'base64').toString('utf8'))
    let sm = new SourceMap(decoded)
    assert.equal(sm.payload.version, 3)
  })

  it('compiles transpiled server modules via Node registerHooks loader for SSR', () => {
    let hooks = createServerComponentCompilerModuleHooks()
    let result = hooks.load(pillUrl, baseContext, () => ({
      format: 'module',
      source: transpiledJs,
    }))

    assert.equal(typeof result.source, 'string')
    let code = result.source as string
    assert.ok(code.includes('from "remix/component/ssr-runtime"'))
    assert.ok(code.includes('_ssrCompiled('))
    assert.ok(!code.includes('sourceMappingURL='))
  })

  it('passes non-Remix modules through unchanged', () => {
    let loader = createAssetsComponentCompilerLoader()
    let original = 'export const answer = 42\n'
    let result = loader(mathUrl, baseContext, () => ({
      format: 'module',
      source: original,
    }))
    assert.equal(result.source, original)
  })
})
