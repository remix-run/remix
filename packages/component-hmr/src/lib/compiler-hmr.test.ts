import * as assert from '@remix-run/assert'
import { createElement } from '@remix-run/component'
import * as jsxRuntime from '@remix-run/component/jsx-runtime'
import { renderToString } from '@remix-run/component/server'
import * as ssrRuntime from '@remix-run/component/ssr-runtime'
import { compileRemixBlocks } from '@remix-run/component-compiler'
import { describe, it } from '@remix-run/test'

import { __componentHmrServerRuntime__ } from '../runtime/server.ts'
import { transformComponentsForBrowser, transformComponentsForServer } from './transform.ts'

describe('component-hmr + component-compiler interoperability', () => {
  let source = `
    import { jsx as _jsx } from '@remix-run/component/jsx-runtime'
    export function Counter(handle) {
      let label = handle.props.label
      return () => _jsx('button', { class: 'btn', children: label })
    }
  `

  it('composes browser transforms in both orders', () => {
    let compilerFirst = transformComponentsForBrowser(
      compileRemixBlocks(source, { filename: 'counter.js', target: 'client' }).code,
      { importSource: '@remix-run', moduleUrl: 'file:///app/counter.js' },
    )
    assert.equal(compilerFirst.transformed, true)
    assert.ok(compilerFirst.code.includes('_compiled('))
    assert.ok(compilerFirst.code.includes('registerComponentRenderForHmr('))

    let hmrFirst = compileRemixBlocks(
      transformComponentsForBrowser(source, {
        importSource: '@remix-run',
        moduleUrl: 'file:///app/counter.js',
      }).code,
      { filename: 'counter.js', target: 'client' },
    )
    assert.equal(hmrFirst.changed, true)
    assert.ok(hmrFirst.code.includes('_compiled('))
    assert.ok(hmrFirst.code.includes('registerComponentRenderForHmr('))
  })

  it('composes server SSR transforms in both orders and renders identical HTML', async () => {
    let runCompiledSsr = async (code: string) => {
      let executable = code
        .replace(/^\s*import\s+.*$/gm, '')
        .replace(/export\s+function\s+Counter/, 'function Counter')
        .replace(/export\s+\{\s*Counter\s*\};?/g, '')
        .replace(/import\.meta\.hot/g, 'undefined')
      let ssrKeys = Object.keys(ssrRuntime)
      let Counter = new Function(
        '_jsx',
        '__remixComponentHmr__',
        ...ssrKeys,
        `${executable}\nreturn Counter`,
      )(
        jsxRuntime.jsx,
        __componentHmrServerRuntime__,
        ...ssrKeys.map((k) => ssrRuntime[k as keyof typeof ssrRuntime]),
      )
      return renderToString(createElement(Counter, { label: 'Hello SSR' }))
    }

    let compilerFirst = transformComponentsForServer(
      compileRemixBlocks(source, { filename: 'counter.js', target: 'server' }).code,
      { importSource: '@remix-run', moduleUrl: 'file:///app/counter-ssr-1.js' },
    )
    assert.equal(compilerFirst.transformed, true)
    assert.ok(compilerFirst.code.includes('_ssrCompiled('))
    assert.equal(await runCompiledSsr(compilerFirst.code), '<button class="btn">Hello SSR</button>')

    let hmrFirst = compileRemixBlocks(
      transformComponentsForServer(source, {
        importSource: '@remix-run',
        moduleUrl: 'file:///app/counter-ssr-2.js',
      }).code,
      { filename: 'counter.js', target: 'server' },
    )
    assert.equal(hmrFirst.changed, true)
    assert.ok(hmrFirst.code.includes('_ssrCompiled('))
    assert.equal(await runCompiledSsr(hmrFirst.code), '<button class="btn">Hello SSR</button>')
  })
})
