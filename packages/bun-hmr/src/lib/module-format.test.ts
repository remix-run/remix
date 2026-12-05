import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { getModuleFormat } from './module-format.ts'

describe('getModuleFormat', () => {
  it('recognizes CommonJS inside a module package', async () => {
    assert.deepEqual(await compareFormat('module.exports = { answer: 42 }', { type: 'module' }), {
      detected: 'cjs',
      built: 'cjs',
    })
  })

  it('recognizes CommonJS in an mjs file', async () => {
    assert.deepEqual(await compareFormat('exports.answer = 42', { extension: 'mjs' }), {
      detected: 'cjs',
      built: 'cjs',
    })
  })

  it('recognizes CommonJS after a type-only import', async () => {
    assert.deepEqual(
      await compareFormat("import type { Stats } from 'node:fs'; module.exports = 42"),
      {
        detected: 'cjs',
        built: 'cjs',
      },
    )
  })

  it('recognizes TypeScript export assignments', async () => {
    assert.deepEqual(await compareFormat('export = { answer: 42 }'), {
      detected: 'cjs',
      built: 'cjs',
    })
  })

  it('recognizes TypeScript require aliases', async () => {
    assert.deepEqual(await compareFormat("import fs = require('node:fs'); console.log(fs)"), {
      detected: 'cjs',
      built: 'cjs',
    })
  })

  it('recognizes ESM exports in a cjs file', async () => {
    assert.deepEqual(await compareFormat('export const answer = 42', { extension: 'cjs' }), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('recognizes ESM imports inside a CommonJS package', async () => {
    assert.deepEqual(await compareFormat("import 'node:fs'", { type: 'commonjs' }), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('recognizes import.meta inside a CommonJS package', async () => {
    assert.deepEqual(await compareFormat('console.log(import.meta.url)', { type: 'commonjs' }), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('recognizes top-level await inside a CommonJS package', async () => {
    assert.deepEqual(await compareFormat('await Promise.resolve()', { type: 'commonjs' }), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('does not treat await in an async function as top-level await', async () => {
    assert.deepEqual(
      await compareFormat('async function run() { await Promise.resolve() }; run()', {
        type: 'commonjs',
      }),
      {
        detected: 'cjs',
        built: 'cjs',
      },
    )
  })

  it('keeps type exports as an ESM marker', async () => {
    assert.deepEqual(await compareFormat('export type Value = number', { type: 'commonjs' }), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('recognizes exported TypeScript require aliases as ESM', async () => {
    assert.deepEqual(await compareFormat("export import fs = require('node:fs')"), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('uses CommonJS for free module references even with import.meta', async () => {
    assert.deepEqual(await compareFormat('module.exports = import.meta.url'), {
      detected: 'cjs',
      built: 'cjs',
    })
  })

  it('does not mistake object property names for CommonJS references', async () => {
    assert.deepEqual(
      await compareFormat(
        'const value = { module: { exports: 42 } }; console.log(value.module.exports)',
      ),
      {
        detected: 'esm',
        built: 'esm',
      },
    )
  })

  it('does not mistake shadowed function parameters for CommonJS bindings', async () => {
    assert.deepEqual(
      await compareFormat(
        'function read(module) { return module.exports }; console.log(read({ exports: 42 }))',
      ),
      {
        detected: 'esm',
        built: 'esm',
      },
    )
  })

  it('does not mistake block-scoped variables for CommonJS bindings', async () => {
    assert.deepEqual(
      await compareFormat('{ console.log(module.exports); const module = { exports: 42 } }'),
      {
        detected: 'esm',
        built: 'esm',
      },
    )
  })

  it('ignores type-only declarations when resolving CommonJS bindings', async () => {
    assert.deepEqual(
      await compareFormat('declare const module: { exports: unknown }; module.exports = 42'),
      {
        detected: 'cjs',
        built: 'cjs',
      },
    )
  })

  it('recognizes free CommonJS references in nested functions', async () => {
    assert.deepEqual(await compareFormat('function write() { module.exports = 42 }; write()'), {
      detected: 'cjs',
      built: 'cjs',
    })
  })

  it('ignores CommonJS references in statically unreachable branches', async () => {
    assert.deepEqual(await compareFormat('if (false) module.exports = 42'), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('ignores CommonJS references in unreachable logical operands', async () => {
    assert.deepEqual(await compareFormat('false && (module.exports = 42)'), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('ignores CommonJS references in unreachable conditional branches', async () => {
    assert.deepEqual(await compareFormat('true ? 42 : (module.exports = 42)'), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('recognizes escaped CommonJS identifiers', async () => {
    assert.deepEqual(await compareFormat(String.raw`m\u006fdule.exports = 42`), {
      detected: 'cjs',
      built: 'cjs',
    })
  })

  it('uses exports before CommonJS references when both appear', async () => {
    assert.deepEqual(await compareFormat('export const value = 42; module.exports = 43'), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('uses ESM for scripts without CommonJS features or package metadata', async () => {
    assert.deepEqual(await compareFormat("console.log('side effect')"), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('uses package metadata for scripts without module syntax', async () => {
    assert.deepEqual(await compareFormat("console.log('side effect')", { type: 'commonjs' }), {
      detected: 'cjs',
      built: 'cjs',
    })
  })

  it('permits require in an explicit ES module', async () => {
    assert.deepEqual(await compareFormat("const fs = require('node:fs')", { type: 'module' }), {
      detected: 'esm',
      built: 'esm',
    })
  })

  it('uses CommonJS for require without package metadata', async () => {
    assert.deepEqual(await compareFormat("const fs = require('node:fs')"), {
      detected: 'cjs',
      built: 'cjs',
    })
  })

  it('does not mistake method this for top-level this', async () => {
    assert.deepEqual(
      await compareFormat('const value = { read() { return this } }; console.log(value.read())'),
      {
        detected: 'esm',
        built: 'esm',
      },
    )
  })

  it('does not mistake class field this for top-level this', async () => {
    assert.deepEqual(
      await compareFormat('class Value { static self = this }; console.log(Value.self)'),
      {
        detected: 'esm',
        built: 'esm',
      },
    )
  })

  it('recognizes lexical top-level this in arrow functions', async () => {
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
