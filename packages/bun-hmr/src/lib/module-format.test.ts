import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { getModuleFormat } from './module-format.ts'

describe('getModuleFormat', () => {
  it('recognizes CommonJS syntax and package metadata defaults', async () => {
    let cases: Array<[string, { type?: 'module' | 'commonjs'; extension?: string }?]> = [
      ['module.exports = { answer: 42 }', { type: 'module' }],
      ['exports.answer = 42', { extension: 'mjs' }],
      ["import type { Stats } from 'node:fs'; module.exports = 42"],
      ['export = { answer: 42 }'],
      ["import fs = require('node:fs'); console.log(fs)"],
      ['module.exports = import.meta.url'],
      [String.raw`m\u006fdule.exports = 42`],
      ["const fs = require('node:fs')"],
      ["console.log('side effect')", { type: 'commonjs' }],
    ]

    for (let [source, options] of cases) {
      assert.deepEqual(
        await compareFormat(source, options),
        { detected: 'cjs', built: 'cjs' },
        source,
      )
    }
  })

  it('recognizes ESM syntax overrides across package types and extensions', async () => {
    let cases: Array<[string, { type?: 'module' | 'commonjs'; extension?: string }?]> = [
      ['export const answer = 42', { extension: 'cjs' }],
      ["import 'node:fs'", { type: 'commonjs' }],
      ['console.log(import.meta.url)', { type: 'commonjs' }],
      ['await Promise.resolve()', { type: 'commonjs' }],
      ['export type Value = number', { type: 'commonjs' }],
      ["export import fs = require('node:fs')"],
      ['export const value = 42; module.exports = 43'],
      ["console.log('side effect')"],
      ["const fs = require('node:fs')", { type: 'module' }],
    ]

    for (let [source, options] of cases) {
      assert.deepEqual(
        await compareFormat(source, options),
        { detected: 'esm', built: 'esm' },
        source,
      )
    }
  })

  it('resolves lexical scope for CommonJS identifiers and async await', async () => {
    let esmCases: Array<[string, { type?: 'module' | 'commonjs' }?]> = [
      ['const value = { module: { exports: 42 } }; console.log(value.module.exports)'],
      ['function read(module) { return module.exports }; console.log(read({ exports: 42 }))'],
      ['{ console.log(module.exports); const module = { exports: 42 } }'],
    ]
    let cjsCases: Array<[string, { type?: 'module' | 'commonjs' }?]> = [
      ['declare const module: { exports: unknown }; module.exports = 42'],
      ['function write() { module.exports = 42 }; write()'],
      ['async function run() { await Promise.resolve() }; run()', { type: 'commonjs' }],
    ]

    for (let [source, options] of esmCases) {
      assert.deepEqual(
        await compareFormat(source, options),
        { detected: 'esm', built: 'esm' },
        source,
      )
    }
    for (let [source, options] of cjsCases) {
      assert.deepEqual(
        await compareFormat(source, options),
        { detected: 'cjs', built: 'cjs' },
        source,
      )
    }
  })

  it('ignores CommonJS references in statically unreachable branches', async () => {
    let cases = [
      'if (false) module.exports = 42',
      'false && (module.exports = 42)',
      'true ? 42 : (module.exports = 42)',
    ]

    for (let source of cases) {
      assert.deepEqual(await compareFormat(source), { detected: 'esm', built: 'esm' }, source)
    }
  })

  it('distinguishes top-level this from method and class field this', async () => {
    assert.deepEqual(
      await compareFormat('const value = { read() { return this } }; console.log(value.read())'),
      { detected: 'esm', built: 'esm' },
    )
    assert.deepEqual(
      await compareFormat('class Value { static self = this }; console.log(Value.self)'),
      { detected: 'esm', built: 'esm' },
    )
    assert.deepEqual(await compareFormat('const read = () => this; console.log(read())'), {
      detected: 'cjs',
      built: 'cjs',
    })
  })
})

async function compareFormat(
  source: string,
  options: { type?: 'module' | 'commonjs'; extension?: string } = {},
) {
  let directory = await mkdtemp(join(tmpdir(), 'bun-hmr-format-test-'))
  try {
    let file = join(directory, `module.${options.extension ?? 'ts'}`)
    await writeFile(join(directory, 'package.json'), JSON.stringify({ type: options.type }))
    await writeFile(file, source)
    let output = await Bun.build({
      entrypoints: [file],
      target: 'bun',
      external: ['*'],
      metafile: true,
    })
    let input = Object.values(output.metafile?.inputs ?? {})[0]
    return { detected: getModuleFormat(file, source, options.type), built: input?.format }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
