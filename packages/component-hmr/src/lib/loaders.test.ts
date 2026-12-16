import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  createAssetsComponentHmrLoader,
  createServerComponentHmrModuleHooks,
  transformComponentsForBunHmr,
} from './loaders.ts'

describe('component-hmr module loading', () => {
  it('transforms browser modules with an asset loader', async (t) => {
    let fixture = await createFixture({
      'node_modules/remix/package.json': JSON.stringify({
        exports: {
          './component/dev/refresh': './component/dev/refresh.js',
          './component-hmr/runtime/browser': './component-hmr/runtime/browser.js',
        },
        name: 'remix',
        type: 'module',
      }),
      'node_modules/remix/component/dev/refresh.js': 'export {}',
      'node_modules/remix/component-hmr/runtime/browser.js': 'export {}',
    })
    t.after(fixture.close)

    let loader = createAssetsComponentHmrLoader()
    let existingMap = Buffer.from(
      JSON.stringify({ version: 3, sources: [], mappings: '' }),
    ).toString('base64')
    let result = loader(
      pathToFileURL(fixture.entryPath).href,
      {
        conditions: ['browser', 'import', 'module', 'default'],
        format: 'module',
        importAttributes: {},
        moduleUrl: '/assets/app/Counter.tsx',
      },
      () => ({
        format: 'module',
        source: new TextEncoder().encode(
          `${componentSource}\n//# sourceMappingURL=data:application/json;base64,${existingMap}`,
        ),
      }),
    )

    assert.equal(result.format, 'module')
    let source = getStringSource(result)
    assert.match(source, /from "remix\/component-hmr\/runtime\/browser"/)
    assert.match(source, /from "remix\/component\/dev\/refresh"/)
    let sourceMaps = [
      ...source.matchAll(/\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)/g),
    ]
    assert.equal(sourceMaps.length, 1)
    let decodedMap = JSON.parse(Buffer.from(sourceMaps[0][1], 'base64').toString('utf8'))
    assert.deepEqual(decodedMap.sources, ['/assets/app/Counter.tsx'])
  })

  it('falls back to lower-level browser imports during load', async (t) => {
    let fixture = await createFixture({
      'node_modules/remix/package.json': JSON.stringify({
        exports: {
          './package.json': './package.json',
        },
        name: 'remix',
        type: 'module',
      }),
      'node_modules/@remix-run/component/package.json': JSON.stringify({
        exports: {
          './dev/refresh': './dev/refresh.js',
        },
        name: '@remix-run/component',
        type: 'module',
      }),
      'node_modules/@remix-run/component/dev/refresh.js': 'export {}',
      'node_modules/@remix-run/component-hmr/package.json': JSON.stringify({
        exports: {
          './runtime/browser': './runtime/browser.js',
        },
        name: '@remix-run/component-hmr',
        type: 'module',
      }),
      'node_modules/@remix-run/component-hmr/runtime/browser.js': 'export {}',
    })
    t.after(fixture.close)

    let loader = createAssetsComponentHmrLoader()
    let result = loader(
      pathToFileURL(fixture.entryPath).href,
      {
        conditions: ['browser', 'import', 'module', 'default'],
        format: 'module',
        importAttributes: {},
        moduleUrl: '/assets/app/Counter.tsx',
      },
      () => ({
        format: 'module',
        source: componentSource,
      }),
    )

    let source = getStringSource(result)
    assert.match(source, /from "@remix-run\/component-hmr\/runtime\/browser"/)
    assert.match(source, /from "@remix-run\/component\/dev\/refresh"/)
  })

  it('transforms server modules and canonicalizes query-tagged URLs', async (t) => {
    let fixture = await createFixture({
      'node_modules/remix/package.json': JSON.stringify({
        exports: {
          './component-hmr/runtime/server': './component-hmr/runtime/server.js',
        },
        name: 'remix',
        type: 'module',
      }),
      'node_modules/remix/component-hmr/runtime/server.js': 'export {}',
    })
    t.after(fixture.close)

    let canonicalUrl = pathToFileURL(fixture.entryPath).href
    let hooks = createServerComponentHmrModuleHooks()
    let result = hooks.load(
      `${canonicalUrl}?t=123#hash`,
      {
        conditions: ['node', 'import', 'module', 'default'],
        format: 'module',
        importAttributes: {},
      },
      () => ({
        format: 'module',
        source: componentSource,
      }),
    )

    let source = getStringSource(result)
    assert.match(source, /from "remix\/component-hmr\/runtime\/server"/)
    assert.ok(source.includes(JSON.stringify(canonicalUrl)))
    assert.equal(source.includes('?t=123'), false)
  })

  it('detects a symlinked remix package during server loads', async (t) => {
    let fixture = await createFixture({})
    t.after(fixture.close)

    await writeSymlinkedPackage(fixture.rootDir, 'remix', {
      'package.json': JSON.stringify({
        exports: {
          './package.json': './package.json',
          './component-hmr/runtime/server': './component-hmr/runtime/server.js',
        },
        name: 'remix',
        type: 'module',
      }),
      'component-hmr/runtime/server.js': 'export {}',
    })

    let hooks = createServerComponentHmrModuleHooks()
    let result = hooks.load(
      pathToFileURL(fixture.entryPath).href,
      {
        conditions: ['node', 'import', 'module', 'default'],
        format: 'module',
        importAttributes: {},
      },
      () => ({
        format: 'module',
        source: componentSource,
      }),
    )

    let source = getStringSource(result)
    assert.match(source, /from "remix\/component-hmr\/runtime\/server"/)
  })

  it('skips non-file, node_modules, non-module, and unresolved modules', async (t) => {
    let fixture = await createFixture({
      'node_modules/remix/package.json': JSON.stringify({
        exports: {},
        name: 'remix',
        type: 'module',
      }),
      'node_modules/@remix-run/component-hmr/package.json': JSON.stringify({
        exports: {},
        name: '@remix-run/component-hmr',
        type: 'module',
      }),
    })
    t.after(fixture.close)

    let loader = createAssetsComponentHmrLoader()
    let baseContext = {
      conditions: ['browser', 'import', 'module', 'default'],
      format: 'module',
      importAttributes: {},
    }
    let nextResult = { format: 'module', source: componentSource }

    assert.equal(
      loader('node:fs', baseContext, () => nextResult),
      nextResult,
    )
    assert.equal(
      loader(
        pathToFileURL(path.join(fixture.rootDir, 'node_modules/pkg/Counter.tsx')).href,
        baseContext,
        () => nextResult,
      ),
      nextResult,
    )
    let cjsResult = { format: 'commonjs', source: componentSource }
    assert.equal(
      loader(pathToFileURL(fixture.entryPath).href, baseContext, () => cjsResult),
      cjsResult,
    )
    // Neither remix nor @remix-run/component-hmr exposes the browser runtime export here.
    assert.equal(
      loader(pathToFileURL(fixture.entryPath).href, baseContext, () => nextResult),
      nextResult,
    )
  })

  it('transforms server modules for bun-hmr and returns a source map', async (t) => {
    let fixture = await createFixture({
      'node_modules/remix/package.json': JSON.stringify({
        exports: {
          './component-hmr/runtime/server': './component-hmr/runtime/server.js',
        },
        name: 'remix',
        type: 'module',
      }),
      'node_modules/remix/component-hmr/runtime/server.js': 'export {}',
    })
    t.after(fixture.close)

    let moduleUrl = pathToFileURL(fixture.entryPath).href
    let result = transformComponentsForBunHmr(componentSource, { moduleUrl })
    assert.ok(result)
    assert.match(result.code, /from "remix\/component-hmr\/runtime\/server"/)
    assert.ok(result.map)
    let decodedMap = JSON.parse(result.map)
    assert.deepEqual(decodedMap.sources, [moduleUrl])

    // Non-component modules, node_modules, and non-file URLs pass through unchanged.
    assert.equal(transformComponentsForBunHmr('export const value = 1\n', { moduleUrl }), undefined)
    assert.equal(transformComponentsForBunHmr(componentSource, { moduleUrl: 'node:fs' }), undefined)
    assert.equal(
      transformComponentsForBunHmr(componentSource, {
        moduleUrl: pathToFileURL(path.join(fixture.rootDir, 'node_modules/pkg/Counter.tsx')).href,
      }),
      undefined,
    )
  })

  it('falls back to @remix-run imports for bun-hmr when remix is absent', async (t) => {
    let fixture = await createFixture({
      'node_modules/@remix-run/component-hmr/package.json': JSON.stringify({
        exports: {
          './runtime/server': './runtime/server.js',
        },
        name: '@remix-run/component-hmr',
        type: 'module',
      }),
      'node_modules/@remix-run/component-hmr/runtime/server.js': 'export {}',
    })
    t.after(fixture.close)

    let moduleUrl = pathToFileURL(fixture.entryPath).href
    let result = transformComponentsForBunHmr(componentSource, { moduleUrl })
    assert.ok(result)
    assert.match(result.code, /from "@remix-run\/component-hmr\/runtime\/server"/)
  })
})

const componentSource = `export function Counter() {
  return () => "Count"
}
`

async function createFixture(files: Record<string, string>): Promise<{
  close(): Promise<void>
  entryPath: string
  rootDir: string
}> {
  let rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'component-hmr-loaders-'))
  let entryPath = path.join(rootDir, 'app/Counter.tsx')
  await write(path.dirname(entryPath), path.basename(entryPath), componentSource)

  for (let [filePath, contents] of Object.entries(files)) {
    await write(rootDir, filePath, contents)
  }

  return {
    async close() {
      await fs.rm(rootDir, { force: true, recursive: true })
    },
    entryPath,
    rootDir,
  }
}

async function writeSymlinkedPackage(
  rootDir: string,
  packageName: string,
  files: Record<string, string>,
): Promise<void> {
  let packagePath = path.join(rootDir, 'linked', packageName)
  for (let [filePath, contents] of Object.entries(files)) {
    await write(packagePath, filePath, contents)
  }

  let linkPath = path.join(rootDir, 'node_modules', packageName)
  await fs.mkdir(path.dirname(linkPath), { recursive: true })
  await fs.symlink(packagePath, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
}

async function write(rootDir: string, relativePath: string, contents: string): Promise<void> {
  let filePath = path.join(rootDir, relativePath)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, contents)
}

function getStringSource(result: { source?: unknown } | undefined): string {
  if (typeof result?.source !== 'string') {
    throw new TypeError('Expected transformed source')
  }

  return result.source
}
