import { plugin } from 'bun'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createBunModuleLoader } from './bun-loader.ts'

describe('createBunModuleLoader', () => {
  it('loads CommonJS dependencies inside module packages without transforming them', async () => {
    assert.deepEqual(await loadFixture('module.exports = { answer: 42 }', 'js'), {
      answer: 42,
      transformed: false,
    })
  })

  it('loads CommonJS dependencies with mjs extensions without transforming them', async () => {
    assert.deepEqual(await loadFixture('module.exports = { answer: 42 }', 'mjs'), {
      answer: 42,
      transformed: false,
    })
  })

  it('loads CommonJS dependencies with type-only imports without transforming them', async () => {
    assert.deepEqual(
      await loadFixture(
        "import type { Stats } from 'node:fs'; module.exports = { answer: 42 }",
        'ts',
      ),
      { answer: 42, transformed: false },
    )
  })

  it('loads TypeScript export assignments without transforming them', async () => {
    assert.deepEqual(await loadFixture('export = { answer: 42 }', 'ts'), {
      answer: 42,
      transformed: false,
    })
  })

  it('transforms ES modules even with CommonJS extensions', async () => {
    assert.deepEqual(await loadFixture('export const answer = 42', 'cjs'), {
      answer: 42,
      transformed: true,
    })
  })

  it('loads CommonJS entry points without transforming them', async () => {
    assert.deepEqual(await loadFixture('module.exports = { answer: 42 }', 'ts', true), {
      answer: 42,
      transformed: false,
    })
  })

  it('preserves cached module formats until those files are invalidated', async () => {
    let directory = await realpath(await mkdtemp(join(tmpdir(), 'bun-hmr-loader-test-')))
    let originalLoader = Reflect.get(globalThis, '__remixBunHmrLoader')
    let originalSend = process.send
    process.send = undefined
    try {
      let entry = join(directory, 'entry.mjs')
      let positive = join(directory, 'positive.js')
      let negative = join(directory, 'negative.js')
      await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'commonjs' }))
      await writeFile(positive, `export const value = 'esm-one'`)
      await writeFile(negative, `module.exports = { value: 'commonjs-one' }`)
      await writeFile(
        entry,
        `export async function loadPositive() {
          let module = await import('./positive.js')
          return module.value
        }
        export async function loadNegative() {
          let module = await import('./negative.js')
          return module.value
        }`,
      )
      let loader = createBunModuleLoader({ entry })
      await plugin(loader.plugin)
      let module = await loader.importModule(pathToFileURL(entry).href)
      let { loadPositive, loadNegative } = module
      assert.ok(typeof loadPositive === 'function')
      assert.ok(typeof loadNegative === 'function')
      assert.equal(await loadPositive(), 'esm-one')
      assert.equal(await loadNegative(), 'commonjs-one')

      await writeFile(positive, `module.exports = { value: 'commonjs-two' }`)
      await writeFile(negative, `export const value = 'esm-two'`)
      await loader.invalidate({ [pathToFileURL(entry).href]: 1 })

      assert.equal(await loadPositive(), 'esm-one')
      assert.equal(await loadNegative(), 'commonjs-one')

      await loader.invalidate({
        [pathToFileURL(positive).href]: 2,
        [pathToFileURL(negative).href]: 2,
      })

      assert.equal(await loadPositive(), 'commonjs-two')
      assert.equal(await loadNegative(), 'esm-two')
    } finally {
      process.send = originalSend
      plugin.clearAll()
      if (originalLoader === undefined) Reflect.deleteProperty(globalThis, '__remixBunHmrLoader')
      else Reflect.set(globalThis, '__remixBunHmrLoader', originalLoader)
      await rm(directory, { recursive: true, force: true })
    }
  })
})

async function loadFixture(source: string, extension: string, isEntry = false) {
  let directory = await realpath(await mkdtemp(join(tmpdir(), 'bun-hmr-loader-test-')))
  let originalLoader = Reflect.get(globalThis, '__remixBunHmrLoader')
  let originalSend = process.send
  process.send = undefined
  try {
    let file = join(directory, `dependency.${extension}`)
    let entry = isEntry ? file : join(directory, 'entry.mjs')
    await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'module' }))
    await writeFile(file, source)
    if (!isEntry) await writeFile(entry, `export { answer } from './dependency.${extension}'`)
    let transformed = false
    let loader = createBunModuleLoader({
      entry,
      transform(code, context) {
        if (context.moduleUrl === pathToFileURL(file).href) transformed = true
        return { code }
      },
    })
    await plugin(loader.plugin)
    let module = await loader.importModule(pathToFileURL(entry).href)
    return { answer: module.answer, transformed }
  } finally {
    process.send = originalSend
    plugin.clearAll()
    if (originalLoader === undefined) Reflect.deleteProperty(globalThis, '__remixBunHmrLoader')
    else Reflect.set(globalThis, '__remixBunHmrLoader', originalLoader)
    await rm(directory, { recursive: true, force: true })
  }
}
