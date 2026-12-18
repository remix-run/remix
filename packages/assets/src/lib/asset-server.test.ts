import * as assert from '@remix-run/assert'
import { after, before, describe, it } from '@remix-run/test'
import { createFsFileStorage } from '@remix-run/file-storage/fs'
import { createMemoryFileStorage } from '@remix-run/file-storage/memory'
import * as nodeFs from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { init as esModuleLexerInit, parse as esModuleLexer } from 'es-module-lexer'
import MagicString from 'magic-string'
import { createFsFileCache } from '../assets.ts'
import type { FileCache } from '../assets.ts'
import type { RawSourceMap } from 'source-map-js'
import { SourceMapConsumer } from 'source-map-js'
import { isAssetServerCompilationError } from './compilation-error.ts'
import { normalizeWindowsPath } from './paths.ts'
import {
  createAssetServer,
  getInternalChokidarWatcher,
  getInternalWatchTargets,
} from './asset-server.ts'
import type {
  AssetServer,
  AssetServerOptions,
  BrowserHmrChannel,
  BrowserHmrData,
  BrowserHmrFileEventHandler,
} from './asset-server.ts'
import type { AssetRequestTransformMap } from './files/config.ts'
import { defineFileTransform } from './files/config.ts'
import { hashContent } from './fingerprint.ts'
import type { ModuleLoader } from './loaders.ts'
import { isNoEntityError } from './fs-errors.ts'

type FingerprintOptions = NonNullable<AssetServerOptions['fingerprint']>

const packageRoot = path.resolve(import.meta.dirname, '../..')
const virtualStorePackageDir =
  '@remix-run+__allowed-package@1.0.0/node_modules/@remix-run/__allowed-package'
const virtualStorePackageUrlPath =
  '%40remix-run%2B__allowed-package%401.0.0/node_modules/%40remix-run/__allowed-package/index.ts'

function createAssetServerForTest(
  options: Omit<AssetServerOptions<AssetRequestTransformMap>, 'basePath'> & {
    basePath?: string
  },
): AssetServer<AssetRequestTransformMap> {
  return createAssetServer({
    basePath: options.basePath ?? '/assets',
    ...options,
    watch: options.watch ?? false,
  } as any) as AssetServer<AssetRequestTransformMap>
}

async function makeTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'asset-server-test-'))
}

async function write(dir: string, rel: string, content: string): Promise<string> {
  let fullPath = path.join(dir, rel)
  await fs.mkdir(path.dirname(fullPath), { recursive: true })
  await fs.writeFile(fullPath, content, 'utf-8')
  return fullPath
}

function writeJson(dir: string, rel: string, value: unknown): Promise<string> {
  return write(dir, rel, JSON.stringify(value, null, 2))
}

async function symlinkDirectory(target: string, link: string): Promise<void> {
  await fs.mkdir(path.dirname(link), { recursive: true })
  await fs.rm(link, { recursive: true, force: true })
  await fs.symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

function getLineAndColumn(source: string, search: string): { line: number; column: number } {
  let index = source.indexOf(search)
  assert.notEqual(index, -1, `Expected to find "${search}" in:\n${source}`)
  let before = source.slice(0, index)
  let lines = before.split('\n')
  return {
    line: lines.length,
    column: lines[lines.length - 1].length,
  }
}

function createTestServer(rootDir: string, overrides: Partial<AssetServerOptions<any>> = {}) {
  return createAssetServerForTest({
    allowFiles: ['app/**', 'app/node_modules/**'],
    basePath: '/assets',
    rootDir,
    watch: overrides.watch ?? false,
    ...overrides,
  })
}

function createWatchedTestServer(
  rootDir: string,
  overrides: Partial<AssetServerOptions<any>> = {},
) {
  return createTestServer(rootDir, {
    ...overrides,
    watch: overrides.watch ?? true,
  })
}

function get(
  assetServer: AssetServer<AssetRequestTransformMap>,
  pathname: string,
  headers?: Record<string, string>,
) {
  return assetServer.fetch(new Request(`http://localhost${pathname}`, { headers }))
}

function head(assetServer: AssetServer<AssetRequestTransformMap>, pathname: string) {
  return assetServer.fetch(new Request(`http://localhost${pathname}`, { method: 'HEAD' }))
}

async function getByFile(
  assetServer: AssetServer<AssetRequestTransformMap>,
  filePath: string,
  headers?: Record<string, string>,
) {
  return get(assetServer, await assetServer.getHref(filePath), headers)
}

function post(assetServer: AssetServer<AssetRequestTransformMap>, pathname: string) {
  return assetServer.fetch(new Request(`http://localhost${pathname}`, { method: 'POST' }))
}

async function emitWatchEvent(
  assetServer: AssetServer<AssetRequestTransformMap>,
  filePath: string,
  event: 'add' | 'change' | 'unlink',
): Promise<void> {
  let chokidarWatcher = getInternalChokidarWatcher(assetServer)
  assert.ok(chokidarWatcher)
  chokidarWatcher.emit(event, getWatchEventFilePath(filePath))
}

function createTestBrowserHmrChannel(): BrowserHmrChannel {
  return {
    close() {},
    onFileEvents() {
      return () => {}
    },
    updateWatchedFiles() {},
    url: 'http://127.0.0.1:1234/hmr',
  }
}

function getWatchEventFilePath(filePath: string): string {
  try {
    return nodeFs.realpathSync(filePath)
  } catch (error) {
    if (!isNoEntityError(error)) throw error
    return path.join(nodeFs.realpathSync(path.dirname(filePath)), path.basename(filePath))
  }
}

function getBrowserHmrWatchedFilePath(filePath: string): string {
  return normalizeWindowsPath(getWatchEventFilePath(filePath))
}

async function getCompiledCodeAndSourceMap(
  assetServer: AssetServer<AssetRequestTransformMap>,
  filePath: string,
): Promise<{ compiledCode: string; sourceMap: RawSourceMap }> {
  let entryResponse = await getByFile(assetServer, filePath)
  assert.ok(entryResponse)
  let compiledCode = await entryResponse.text()

  let sourceMapHref = compiledCode.match(/sourceMappingURL=([^\s*]+)/)?.[1]
  assert.ok(sourceMapHref)
  let sourceMapResponse = await get(assetServer, sourceMapHref)
  assert.ok(sourceMapResponse)

  return {
    compiledCode,
    sourceMap: JSON.parse(await sourceMapResponse.text()) as RawSourceMap,
  }
}

async function getAbsoluteImportSpecifiers(source: string): Promise<string[]> {
  await esModuleLexerInit
  let [imports] = esModuleLexer(source)

  return imports
    .map((imported) => imported.n)
    .filter((specifier): specifier is string => specifier?.startsWith('/') === true)
}

async function assertRecursivelyServedImports(
  assetServer: ReturnType<typeof createAssetServer>,
  startingUrls: readonly string[],
): Promise<Set<string>> {
  let seen = new Set<string>()
  let queue = [...startingUrls]

  while (queue.length > 0) {
    let url = queue.shift()!
    if (seen.has(url)) continue
    seen.add(url)

    let response = await get(assetServer, url)
    assert.ok(response)
    assert.equal(response.status, 200, `Expected ${url} to be served`)

    let body = await response.text()
    let importSpecifiers = await getAbsoluteImportSpecifiers(body)
    for (let specifier of importSpecifiers) {
      if (!seen.has(specifier)) {
        queue.push(specifier)
      }
    }
  }

  return seen
}

async function assertImportMapImport(
  assetServer: ReturnType<typeof createAssetServer>,
  filePath: string,
  specifier: string,
  pattern: RegExp,
): Promise<void> {
  let importMap = await assetServer.getImportMap(filePath)
  let mappedUrl = importMap.imports[specifier]
  assert.ok(mappedUrl, `Expected import map entry for ${specifier}`)
  assert.match(mappedUrl, pattern)
}

async function assertImportMapScopeImport(
  assetServer: ReturnType<typeof createAssetServer>,
  filePath: string | readonly string[],
  scope: string,
  specifier: string,
  pattern: RegExp,
): Promise<string> {
  let importMap = await assetServer.getImportMap(filePath)
  let mappedUrl = importMap.scopes?.[scope]?.[specifier]
  assert.ok(mappedUrl, `Expected import map entry for ${specifier} in scope ${scope}`)
  assert.match(mappedUrl, pattern)
  return mappedUrl
}

async function assertNoImportMapImport(
  assetServer: ReturnType<typeof createAssetServer>,
  filePath: string,
  specifier: string,
): Promise<void> {
  let importMap = await assetServer.getImportMap(filePath)
  assert.equal(importMap.imports[specifier], undefined)
}

async function assertCharacterAccurateImportRewriteSourceMap(
  rootDir: string,
  sourceText = 'import { dep } from "./dep.ts"\nexport function value() {\n  return dep + 1\n}\n',
) {
  await write(rootDir, 'app/dep.ts', 'export const dep = 1')
  await write(rootDir, 'app/entry.ts', sourceText)

  let assetServer = createTestServer(rootDir, {
    fingerprint: true,
    minify: true,
    sourceMaps: 'external',
  })
  try {
    let { compiledCode, sourceMap } = await getCompiledCodeAndSourceMap(assetServer, 'app/entry.ts')
    let consumer = new SourceMapConsumer(sourceMap)

    let generatedImport = getLineAndColumn(compiledCode, './dep.ts')
    let originalImport = consumer.originalPositionFor(generatedImport)
    let expectedImport = getLineAndColumn(sourceText, '"./dep.ts"')
    assert.equal(originalImport.line, expectedImport.line)
    assert.equal(originalImport.column, expectedImport.column)

    let generatedReturn = getLineAndColumn(compiledCode, 'return')
    let originalReturn = consumer.originalPositionFor(generatedReturn)
    let expectedReturn = getLineAndColumn(sourceText, 'return')
    assert.equal(originalReturn.line, expectedReturn.line)
    assert.equal(originalReturn.column, expectedReturn.column)
  } finally {
    await assetServer.close()
  }
}

async function assertInternalServerError(response: Response): Promise<void> {
  assert.equal(response.status, 500)
  assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8')
  assert.equal(await response.text(), 'Internal Server Error')
}

function decodeInlineSourceMap(source: string): { sources?: string[] } {
  let match = source.match(/sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)/)
  assert.ok(match)

  let decoded = Buffer.from(match[1]!, 'base64').toString('utf8')
  return JSON.parse(decoded) as { sources?: string[] }
}

function createPrependModuleLoader(prefix: string): ModuleLoader {
  return (_url, _context, nextLoad) => {
    let result = nextLoad(_url, _context)
    if (typeof result.source !== 'string') {
      throw new TypeError('Expected module loader source to be a string')
    }
    let source = stripInlineSourceMap(result.source)
    let rewritten = new MagicString(source)
    rewritten.prepend(prefix)
    let map = rewritten.generateMap({ hires: true }).toString()
    return {
      ...result,
      source: `${rewritten.toString()}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}`,
    }
  }
}

function stripInlineSourceMap(source: string): string {
  return source.replace(
    /(?:\/\/# sourceMappingURL=data:application\/json;base64,[A-Za-z0-9+/=]+|\/\*# sourceMappingURL=data:application\/json;base64,[A-Za-z0-9+/=]+ \*\/)\s*$/g,
    '',
  )
}

async function withTsconfigTransformCase(
  files: Record<string, unknown>,
  callback: (context: {
    caseDir: string
    assetServer: AssetServer<AssetRequestTransformMap>
  }) => Promise<void>,
  serverOverrides: Partial<AssetServerOptions<any>> = {},
): Promise<void> {
  let caseDir = await makeTmpDir()
  let assetServer: AssetServer<AssetRequestTransformMap> | null = null

  try {
    for (let [rel, value] of Object.entries(files)) {
      if (typeof value === 'string') {
        await write(caseDir, rel, value)
      } else {
        await writeJson(caseDir, rel, value)
      }
    }

    let createdAssetServer = createTestServer(caseDir, serverOverrides)
    assetServer = createdAssetServer
    await callback({ caseDir, assetServer: createdAssetServer })
  } finally {
    if (assetServer) {
      await assetServer.close()
    }

    await fs.rm(caseDir, { recursive: true, force: true })
  }
}

// Links the only copy of a package into `projectDir` from a store directory, the way a package
// manager's virtual store does.
async function writeVirtualStorePackage(projectDir: string, storeDir: string): Promise<void> {
  await writeJson(storeDir, `${virtualStorePackageDir}/package.json`, {
    name: '@remix-run/__allowed-package',
    type: 'module',
    exports: {
      '.': './index.ts',
    },
  })
  await write(storeDir, `${virtualStorePackageDir}/index.ts`, 'export const value = true')
  await symlinkDirectory(
    path.join(storeDir, virtualStorePackageDir),
    path.join(projectDir, 'node_modules/@remix-run/__allowed-package'),
  )
  await write(
    projectDir,
    'app/entry.ts',
    'import { value } from "@remix-run/__allowed-package"\nexport { value }',
  )
}

describe('asset-server', () => {
  let dir: string

  before(async () => {
    dir = await makeTmpDir()
  })

  after(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('lists browser-reachable assets using the configured mapping and access policy', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/public/entry.ts', 'export const value = 1')
      await write(caseDir, 'app/public/styles.css', 'body { color: red }')
      await write(caseDir, 'app/public/logo.svg', '<svg />')
      await write(caseDir, 'app/public/entry.test.ts', 'export const test = true')
      await write(caseDir, 'app/private/secret.ts', 'export const secret = true')

      let assetServer = createAssetServerForTest({
        allowFiles: ['app/public/**'],
        denyFiles: ['app/**/*.test.*'],
        files: { extensions: ['.svg'] },
        rootDir: caseDir,
      })

      try {
        let assets = await assetServer.getAssets()
        let appAssets = assets.filter((asset) => asset.url?.startsWith('/assets/app/'))
        let realCaseDir = nodeFs.realpathSync(caseDir)

        let actual = appAssets.map((asset) => [
          asset.url,
          normalizeWindowsPath(path.relative(realCaseDir, asset.filePath ?? '')),
          asset.type,
        ])
        assert.deepEqual(actual, [
          ['/assets/app/public/entry.ts', 'app/public/entry.ts', 'script'],
          ['/assets/app/public/logo.svg', 'app/public/logo.svg', 'file'],
          ['/assets/app/public/styles.css', 'app/public/styles.css', 'style'],
        ])
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('explains reachable, denied, unsupported, missing, and unmapped assets', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/public/entry.ts', 'export const value = 1')
      await write(caseDir, 'app/public/entry.test.ts', 'export const test = true')
      await write(caseDir, 'app/public/readme.txt', 'hello')

      let assetServer = createAssetServerForTest({
        allowFiles: ['app/public/**'],
        denyFiles: ['app/**/*.test.*'],
        rootDir: caseDir,
      })

      try {
        let reachable = await assetServer.getAssetDetails('/assets/app/public/entry.ts')
        assert.equal(reachable.status, 'reachable')
        assert.equal(reachable.type, 'script')
        assert.equal(reachable.fileRoot, 'app')
        assert.equal(reachable.urlRoot, '/assets/app')
        assert.deepEqual(reachable.access?.allowedBy, {
          kind: 'file',
          value: 'app/public/**',
        })

        let byFile = await assetServer.getAssetDetails('app/public/entry.ts')
        assert.equal(byFile.url, '/assets/app/public/entry.ts')
        assert.equal(byFile.status, 'reachable')

        let denied = await assetServer.getAssetDetails('/assets/app/public/entry.test.ts')
        assert.equal(denied.status, 'denied')
        assert.equal(denied.access?.deniedBy, 'app/**/*.test.*')

        let unsupported = await assetServer.getAssetDetails('/assets/app/public/readme.txt')
        assert.equal(unsupported.status, 'unsupported')

        let missing = await assetServer.getAssetDetails('/assets/app/public/missing.ts')
        assert.equal(missing.status, 'missing')

        let unmapped = await assetServer.getAssetDetails('/other/entry.ts')
        assert.equal(unmapped.status, 'unmapped')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('handles GET and HEAD requests but ignores POST', async () => {
    await write(dir, 'app/entry.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    let getResponse = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(getResponse)
    assert.equal(getResponse.status, 200)

    let headResponse = await head(assetServer, '/assets/app/entry.ts')
    assert.ok(headResponse)
    assert.equal(headResponse.status, 200)
    assert.equal(await headResponse.text(), '')

    let postResponse = await post(assetServer, '/assets/app/entry.ts')
    assert.equal(postResponse, null)
  })

  it('serves entry points with no-cache and ETags', async () => {
    await write(dir, 'app/entry.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    assert.equal(response.headers.get('Cache-Control'), 'no-cache')
    assert.equal(response.headers.get('Vary'), null)
    assert.ok(response.headers.get('ETag'))

    let notModified = await get(assetServer, '/assets/app/entry.ts', {
      'If-None-Match': response.headers.get('ETag')!,
    })
    assert.ok(notModified)
    assert.equal(notModified.status, 304)
  })

  it('matches a stripped weak ETag prefix in If-None-Match', async () => {
    await write(dir, 'app/entry.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)

    let notModified = await get(assetServer, '/assets/app/entry.ts', {
      'If-None-Match': response.headers.get('ETag')!.replace(/^W\//, ''),
    })
    assert.ok(notModified)
    assert.equal(notModified.status, 304)
  })

  it('serves allow-listed internal modules directly by default with ETags', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.ts"\nexport const entry = true')
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    let assetServer = createTestServer(dir)

    let response = await get(assetServer, '/assets/app/dep.ts')
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-cache')
    assert.ok(response.headers.get('ETag'))
  })

  it('supports .mts modules', async () => {
    await write(dir, 'app/entry.mts', 'export const value = 1')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let response = await getByFile(assetServer, 'app/entry.mts')
    assert.ok(response)
    assert.equal(response.status, 200)
  })

  it('resolves explicit .js, .jsx, and .mjs imports to TypeScript files when needed', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.js"\nexport const entry = true')
    await write(dir, 'app/dep.ts', 'export const dep = "ts"')
    await write(dir, 'app/entry.tsx', 'import "./dep.jsx"\nexport const entry = <div />')
    await write(dir, 'app/dep.tsx', 'export const dep = <div />')
    await write(dir, 'app/entry.mts', 'import "./dep.mjs"\nexport const entry = true')
    await write(dir, 'app/dep.mts', 'export const dep = "mts"')
    let assetServer = createTestServer(dir)

    for (let [entryFile, authored, target] of [
      ['app/entry.ts', './dep.js', /\/assets\/app\/dep\.ts/],
      ['app/entry.tsx', './dep.jsx', /\/assets\/app\/dep\.tsx/],
      ['app/entry.mts', './dep.mjs', /\/assets\/app\/dep\.mts/],
    ] as const) {
      let response = await get(assetServer, `/assets/${entryFile}`)
      assert.ok(response)
      assert.ok((await response.text()).includes(`"${authored}"`))
      await assertImportMapImport(
        assetServer,
        entryFile,
        `/assets/app/${authored.slice(2)}`,
        target,
      )
    }
  })

  it('resolves explicit .js imports to directory indexes when needed', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'import "./dep.js"\nexport const entry = true')
      await write(caseDir, 'app/dep.js/index.js', 'export const dep = "dir"')
      let assetServer = createTestServer(caseDir)

      let response = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(response)
      assert.match(await response.text(), /"\.\/dep\.js"/)
      await assertImportMapImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/dep.js',
        /\/assets\/app\/dep\.js\/index\.js/,
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('serves CSS assets directly and ignores unsupported direct requests for other non-compiled files', async () => {
    await write(dir, 'app/data.json', '{"ok":true}')
    await write(dir, 'app/styles.css', 'body { color: red; }')
    await write(dir, 'app/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    await write(dir, 'app/.env', 'SECRET=123')
    let assetServer = createTestServer(dir)

    let styleResponse = await get(assetServer, '/assets/app/styles.css')
    assert.ok(styleResponse)
    assert.equal(styleResponse.status, 200)
    assert.equal(styleResponse.headers.get('Content-Type'), 'text/css; charset=utf-8')
    assert.match(await styleResponse.text(), /color: red/)

    assert.equal(await get(assetServer, '/assets/app/data.json'), null)
    assert.equal(await get(assetServer, '/assets/app/logo.svg'), null)
    assert.equal(await get(assetServer, '/assets/app/.env'), null)
  })

  it('serves direct CSS assets with no-cache, ETags, and HEAD support', async () => {
    await write(dir, 'app/styles.css', 'body { color: red; }\n')
    let assetServer = createTestServer(dir)

    let response = await get(assetServer, '/assets/app/styles.css')
    assert.ok(response)
    assert.equal(response.headers.get('Cache-Control'), 'no-cache')
    assert.equal(response.headers.get('Content-Type'), 'text/css; charset=utf-8')
    assert.ok(response.headers.get('ETag'))

    let headResponse = await head(assetServer, '/assets/app/styles.css')
    assert.ok(headResponse)
    assert.equal(headResponse.status, 200)
    assert.equal(headResponse.headers.get('Content-Type'), 'text/css; charset=utf-8')
    assert.equal(await headResponse.text(), '')

    let notModified = await get(assetServer, '/assets/app/styles.css', {
      'If-None-Match': response.headers.get('ETag')!,
    })
    assert.ok(notModified)
    assert.equal(notModified.status, 304)
  })

  it('serves configured file assets with no-cache, ETags, and HEAD support', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
      },
    })

    let response = await get(assetServer, '/assets/app/images/logo.svg')
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'image/svg+xml')
    assert.equal(response.headers.get('Cache-Control'), 'no-cache')
    assert.ok(response.headers.get('ETag'))
    assert.match(await response.text(), /<svg/)

    let headResponse = await head(assetServer, '/assets/app/images/logo.svg')
    assert.ok(headResponse)
    assert.equal(headResponse.status, 200)
    assert.equal(headResponse.headers.get('Content-Type'), 'image/svg+xml')
    assert.equal(await headResponse.text(), '')

    let notModified = await get(assetServer, '/assets/app/images/logo.svg', {
      'If-None-Match': response.headers.get('ETag')!,
    })
    assert.ok(notModified)
    assert.equal(notModified.status, 304)
  })

  it('picks up source file changes without watch mode', async () => {
    let filePath = await write(dir, 'app/content/value.txt', 'hello\n')
    // Same-size writes can share an mtime on filesystems with coarse timestamp resolution.
    await fs.utimes(filePath, 1, 1)
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
      },
    })

    let firstResponse = await get(assetServer, '/assets/app/content/value.txt')
    assert.ok(firstResponse)
    let firstEtag = firstResponse.headers.get('ETag')
    assert.ok(firstEtag)
    assert.equal(await firstResponse.text(), 'hello\n')

    await write(dir, 'app/content/value.txt', 'world\n')
    await fs.utimes(filePath, 2, 2)

    let secondResponse = await get(assetServer, '/assets/app/content/value.txt')
    assert.ok(secondResponse)
    let secondEtag = secondResponse.headers.get('ETag')
    assert.ok(secondEtag)
    assert.equal(await secondResponse.text(), 'world\n')
    assert.notEqual(secondEtag, firstEtag)
  })

  it('serves request-transformed file assets', async () => {
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" color="#0EA5E9"><title>Demo image</title><rect fill="currentColor" /></svg>\n',
    )
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes, { extension, param }) {
              assert.equal(extension, '.svg')
              return new TextDecoder().decode(bytes).replace('currentColor', param)
            },
          }),
          retitle: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder()
                .decode(bytes)
                .replace('<title>Demo image</title>', `<title>${param}</title>`)
            },
          }),
        },
      },
    })

    let href = await assetServer.getHref('app/images/logo.svg', {
      transform: [
        ['recolor', '#8B5CF6'],
        ['retitle', 'Purple demo image'],
      ],
    })
    let response = await get(assetServer, href)
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'image/svg+xml')

    let body = await response.text()
    assert.match(body, /#8B5CF6/i)
    assert.match(body, /Purple demo image/)
  })

  it('serializes typed transform arguments and no-arg shorthand in hrefs', async () => {
    await write(dir, 'app/content/value.txt', 'base\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
        transforms: {
          upper: defineFileTransform({
            async transform(bytes) {
              return new TextDecoder().decode(bytes).toUpperCase()
            },
          }),
          repeat: defineFileTransform<`${number}`>({
            param: true,
            async transform(bytes, { param }) {
              let count = Number(param)
              if (!Number.isInteger(count)) {
                throw new TypeError('Expected an integer repeat count')
              }

              let text = new TextDecoder().decode(bytes).trim()
              return Array.from({ length: count }, () => text).join('|')
            },
          }),
        },
      },
    })

    let href = await assetServer.getHref('app/content/value.txt', {
      transform: [['repeat', '3'], 'upper'],
    })
    assert.equal(href, '/assets/app/content/value.txt?transform=repeat%3A3&transform=upper')

    let response = await get(assetServer, href)
    assert.ok(response)
    assert.equal(await response.text(), 'BASE|BASE|BASE')
  })

  it('supports transform params with delimiter-like characters', async () => {
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg"><title>Demo image</title></svg>\n',
    )
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          retitle: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder()
                .decode(bytes)
                .replace('<title>Demo image</title>', `<title>${param}</title>`)
            },
          }),
        },
      },
    })

    let href = await assetServer.getHref('app/images/logo.svg', {
      transform: [['retitle', 'Purple | demo (v2)']],
    })
    assert.equal(href, '/assets/app/images/logo.svg?transform=retitle%3APurple+%7C+demo+%28v2%29')

    let response = await get(assetServer, href)
    assert.ok(response)
    assert.match(await response.text(), /Purple \| demo \(v2\)/)
  })

  it('treats an empty transform array in getHref as no transform', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          optimize: defineFileTransform({
            async transform(bytes) {
              return bytes
            },
          }),
        },
      },
    })

    let directHref = await assetServer.getHref('app/images/logo.svg')
    let emptyTransformHref = await assetServer.getHref('app/images/logo.svg', {
      transform: [],
    })

    assert.equal(emptyTransformHref, directHref)
    assert.equal(emptyTransformHref, '/assets/app/images/logo.svg')
  })

  it('returns 400 for malformed file transform queries without calling onError', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let onErrorCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          optimize: defineFileTransform({
            async transform(bytes) {
              return bytes
            },
          }),
        },
      },
      onError() {
        onErrorCalls += 1
      },
    })

    let response = await get(assetServer, '/assets/app/images/logo.svg?transform=:wat')
    assert.ok(response)
    assert.equal(response.status, 400)
    assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8')
    assert.match(
      await response.text(),
      /Expected each transform name to use "transform-name" format/,
    )
    assert.equal(onErrorCalls, 0)
  })

  it('returns 400 for invalid file transform requests without calling onError', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let onErrorCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes) {
              return bytes
            },
          }),
        },
      },
      onError() {
        onErrorCalls += 1
      },
    })

    let response = await get(assetServer, '/assets/app/images/logo.svg?transform=recolor')
    assert.ok(response)
    assert.equal(response.status, 400)
    assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8')
    assert.match(await response.text(), /File transform "recolor" requires a param/)
    assert.equal(onErrorCalls, 0)
  })

  it('returns 400 for transform queries on served script and style assets', async () => {
    await write(dir, 'app/entry.ts', 'export const entry = true')
    await write(dir, 'app/styles.css', 'body { color: red; }\n')
    let assetServer = createTestServer(dir)

    for (let pathname of ['/assets/app/entry.ts', '/assets/app/styles.css']) {
      let directResponse = await get(assetServer, pathname)
      assert.ok(directResponse)
      assert.equal(directResponse.status, 200)

      let transformedResponse = await get(assetServer, `${pathname}?transform=resize`)
      assert.ok(transformedResponse)
      assert.equal(transformedResponse.status, 400)
      assert.equal(transformedResponse.headers.get('Content-Type'), 'text/plain; charset=utf-8')
      assert.match(
        await transformedResponse.text(),
        /Asset request transforms are only supported for configured file assets/,
      )
    }
  })

  it('validates transform params when generating hrefs', async () => {
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" color="#0EA5E9"><rect fill="currentColor" /></svg>\n',
    )
    let assetServer = createAssetServer({
      allowFiles: ['app/**'],
      basePath: '/assets',
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder().decode(bytes).replace('currentColor', param)
            },
          }),
        },
      },
      rootDir: dir,
      watch: false,
    })

    await assert.rejects(
      () =>
        assetServer.getHref('app/images/logo.svg', {
          transform: [
            [
              'recolor',
              // @ts-expect-error - recolor expects a string param
              123,
            ],
          ],
        }),
      /Invalid param for file transform "recolor": expected a string/,
    )
  })

  it('allows global file transforms to skip by returning null', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    await write(dir, 'app/content/info.txt', 'plain text file\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg', '.txt'],
        globalTransforms: [
          async (bytes, { extension }) => {
            if (extension !== '.svg') return null
            return new TextDecoder().decode(bytes).replace('</svg>', '<!-- transformed --></svg>')
          },
        ],
      },
    })

    let svgResponse = await get(assetServer, '/assets/app/images/logo.svg')
    assert.ok(svgResponse)
    assert.match(await svgResponse.text(), /transformed/)

    let textResponse = await get(assetServer, '/assets/app/content/info.txt')
    assert.ok(textResponse)
    assert.equal(await textResponse.text(), 'plain text file\n')
  })

  it('skips global file transforms when configured extensions do not match', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    await write(dir, 'app/content/info.txt', 'plain text file\n')
    let transformCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg', '.txt'],
        globalTransforms: [
          {
            extensions: ['.svg'],
            async transform(bytes) {
              transformCalls += 1
              return new TextDecoder().decode(bytes).replace('</svg>', '<!-- transformed --></svg>')
            },
          },
        ],
      },
    })

    let svgResponse = await get(assetServer, '/assets/app/images/logo.svg')
    assert.ok(svgResponse)
    assert.match(await svgResponse.text(), /transformed/)

    let textResponse = await get(assetServer, '/assets/app/content/info.txt')
    assert.ok(textResponse)
    assert.equal(await textResponse.text(), 'plain text file\n')
    assert.equal(transformCalls, 1)
  })

  it('reports named global file transform result errors with the function name', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let receivedError: unknown

    async function annotateFile() {
      return undefined
    }

    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
        // @ts-expect-error - exercise runtime validation for invalid global transform returns
        globalTransforms: [annotateFile],
      },
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/content/value.txt')

    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'FILE_TRANSFORM_RESULT_INVALID')
    assert.match(
      normalizeWindowsPath(receivedError.message),
      /Global file transform "annotateFile" must return a string, Uint8Array, or object for .*app\/content\/value\.txt/,
    )
  })

  it('reports anonymous global file transform result errors with the transform index', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let receivedError: unknown
    let anonymousTransform = async function () {
      return undefined
    }
    // Force the function name to be empty to simulate truly anonymous function
    Object.defineProperty(anonymousTransform, 'name', { value: '' })

    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
        globalTransforms: [
          {
            async transform() {
              return 'hello\n'
            },
          },
          {
            // @ts-expect-error - exercise runtime validation for invalid global transform returns
            transform: anonymousTransform,
          },
        ],
      },
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/content/value.txt')

    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'FILE_TRANSFORM_RESULT_INVALID')
    assert.match(
      normalizeWindowsPath(receivedError.message),
      /Global file transform at index 1 must return a string, Uint8Array, or object for .*app\/content\/value\.txt/,
    )
  })

  it('allows request file transforms to return string content directly', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
        transforms: {
          upper: defineFileTransform({
            async transform(bytes) {
              return new TextDecoder().decode(bytes).toUpperCase()
            },
          }),
        },
      },
    })

    let response = await get(
      assetServer,
      await assetServer.getHref('app/content/value.txt', {
        transform: ['upper'],
      }),
    )

    assert.ok(response)
    assert.equal(await response.text(), 'HELLO\n')
  })

  it('rejects request file transforms when configured extensions do not match', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
        transforms: {
          annotate: defineFileTransform({
            extensions: ['.svg'],
            async transform(bytes) {
              return `${new TextDecoder().decode(bytes)}!`
            },
          }),
        },
      },
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(
      assetServer,
      await assetServer.getHref('app/content/value.txt', {
        transform: ['annotate'],
      }),
    )

    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'FILE_TRANSFORM_NOT_SUPPORTED')
    assert.match(
      normalizeWindowsPath(receivedError.message),
      /File transform "annotate" does not support \.txt inputs for .*app\/content\/value\.txt/,
    )
  })

  it('reports invalid request file transform results with a specific error code', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
        transforms: {
          broken: defineFileTransform({
            // @ts-expect-error - exercise runtime validation for invalid user transform returns
            async transform() {
              return undefined
            },
          }),
        },
      },
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/content/value.txt?transform=broken')

    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'FILE_TRANSFORM_RESULT_INVALID')
    assert.match(
      normalizeWindowsPath(receivedError.message),
      /File transform "broken" must return a string, Uint8Array, or object for .*app\/content\/value\.txt/,
    )
  })

  it('reports thrown request file transform errors as transform failures', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
        transforms: {
          broken: defineFileTransform({
            async transform() {
              throw new Error('boom')
            },
          }),
        },
      },
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/content/value.txt?transform=broken')

    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'FILE_TRANSFORM_FAILED')
    assert.match(
      normalizeWindowsPath(receivedError.message),
      /File transform "broken" failed for .*app\/content\/value\.txt\. boom/,
    )
    assert.ok(receivedError.cause instanceof Error)
    assert.equal(receivedError.cause.message, 'boom')
  })

  it('matches transform extension filters against the current extension in the pipeline', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
        globalTransforms: [
          {
            extensions: ['.done'],
            async transform(bytes, { extension }) {
              return {
                content: `${new TextDecoder().decode(bytes)}|global:${extension}`,
              }
            },
          },
        ],
        transforms: {
          finalize: defineFileTransform({
            extensions: ['.txt'],
            async transform(bytes, { extension }) {
              return {
                content: `${new TextDecoder().decode(bytes)}|finalize:${extension}`,
                extension: '.done',
              }
            },
          }),
          publish: defineFileTransform({
            extensions: ['.done'],
            async transform(bytes, { extension }) {
              return `${new TextDecoder().decode(bytes)}|publish:${extension}`
            },
          }),
        },
      },
    })

    let response = await get(
      assetServer,
      await assetServer.getHref('app/content/value.txt', {
        transform: ['finalize', 'publish'],
      }),
    )

    assert.ok(response)
    assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8')
    assert.equal(await response.text(), 'hello\n|finalize:.txt|publish:.done|global:.done')
  })

  it('allows request file transforms to return string content in object form', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.txt'],
        transforms: {
          upper: defineFileTransform({
            async transform(bytes) {
              return new TextDecoder().decode(bytes).toUpperCase()
            },
          }),
        },
      },
    })

    let response = await get(
      assetServer,
      await assetServer.getHref('app/content/value.txt', {
        transform: ['upper'],
      }),
    )

    assert.ok(response)
    assert.equal(await response.text(), 'HELLO\n')
  })

  it('recomputes without writing a disk cache when cache is omitted or undefined', async () => {
    let rootDir = path.join(dir, 'uncached-assets')
    await write(rootDir, 'app/content/value.txt', 'hello')
    for (let filesOverride of [{}, { cache: undefined }]) {
      let calls = 0
      let assetServer = createTestServer(rootDir, {
        files: {
          ...filesOverride,
          extensions: ['.txt'],
          transforms: {
            upper: defineFileTransform({
              transform(bytes) {
                calls += 1
                return new TextDecoder().decode(bytes).toUpperCase()
              },
            }),
          },
        },
      })
      for (let index = 0; index < 2; index++) {
        let response = await get(assetServer, '/assets/app/content/value.txt?transform=upper')
        assert.ok(response)
        assert.equal(await response.text(), 'HELLO')
      }
      assert.equal(calls, 2)
    }
    assert.equal(nodeFs.existsSync(path.join(rootDir, 'node_modules')), false)
  })

  it('uses a get and put only cache for transformed assets', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let transformCalls = 0
    let files = new Map<string, File>()
    let cache = {
      async get(key: string) {
        return files.get(key) ?? null
      },
      async put(key: string, file: File) {
        files.set(key, file)
      },
    } satisfies FileCache
    let assetServer = createTestServer(dir, {
      files: {
        cache,
        extensions: ['.svg'],
        transforms: {
          optimize: defineFileTransform({
            async transform(bytes) {
              transformCalls += 1
              return bytes
            },
          }),
        },
      },
    })

    let href = await assetServer.getHref('app/images/logo.svg', {
      transform: ['optimize'],
    })
    let firstResponse = await get(assetServer, href)
    assert.ok(firstResponse)
    assert.equal(firstResponse.status, 200)

    let secondResponse = await get(assetServer, href)
    assert.ok(secondResponse)
    assert.equal(secondResponse.status, 200)
    assert.equal(transformCalls, 1)
  })

  it('isolates in-place mutations between concurrent transform pipelines', async (t) => {
    let source = 'hello from shared source'
    await write(dir, 'app/content/value.txt', source)
    let sourceStarted = Promise.withResolvers<void>()
    let resumeSource = Promise.withResolvers<void>()
    let mutated = Promise.withResolvers<void>()
    let observed = Promise.withResolvers<void>()
    let sourceDigestCalls = 0
    let digest = crypto.subtle.digest.bind(crypto.subtle)
    t.mock.method(
      crypto.subtle,
      'digest',
      async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
        if (new TextDecoder().decode(data) === source) {
          sourceDigestCalls += 1
          if (sourceDigestCalls === 1) {
            sourceStarted.resolve()
            await resumeSource.promise
          }
        }
        return digest(algorithm, data)
      },
    )
    let cache = createMemoryFileCache()
    let cacheReads = 0
    let wrappedCache: FileCache = {
      get(key) {
        cacheReads += 1
        // Resuming before the async digest lets the second pipeline join the in-flight source read.
        if (cacheReads === 2) resumeSource.resolve()
        return cache.get(key)
      },
      put(key, file) {
        return cache.put(key, file)
      },
    }
    let transformCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        cache: wrappedCache,
        extensions: ['.txt'],
        transforms: {
          edit: defineFileTransform({
            param: true,
            async transform(bytes, { param }) {
              transformCalls += 1
              if (param === 'mutate') {
                bytes[0] = 88
                mutated.resolve()
                await observed.promise
              } else {
                await mutated.promise
                observed.resolve()
              }
              return bytes
            },
          }),
        },
      },
    })
    let mutatingHref = '/assets/app/content/value.txt?transform=edit:mutate'
    let observingHref = '/assets/app/content/value.txt?transform=edit:observe'
    try {
      let mutating = get(assetServer, mutatingHref)
      await sourceStarted.promise
      let observing = get(assetServer, observingHref)
      let [mutatedResponse, observedResponse] = await Promise.all([mutating, observing])
      assert.ok(mutatedResponse)
      assert.ok(observedResponse)
      assert.equal(await mutatedResponse.text(), 'Xello from shared source')
      assert.equal(await observedResponse.text(), source)

      let cachedMutated = await get(assetServer, mutatingHref)
      let cachedObserved = await get(assetServer, observingHref)
      assert.ok(cachedMutated)
      assert.ok(cachedObserved)
      assert.equal(await cachedMutated.text(), 'Xello from shared source')
      assert.equal(await cachedObserved.text(), source)
      assert.equal(sourceDigestCalls, 2)
      assert.equal(transformCalls, 2)
    } finally {
      resumeSource.resolve()
      mutated.resolve()
      observed.resolve()
      await assetServer.close()
    }
  })

  it('snapshots sliced transform outputs in cached files and responses', async () => {
    await write(dir, 'app/content/value.txt', 'hello')
    for (let buffer of [new ArrayBuffer(5), new SharedArrayBuffer(5)]) {
      let bytes = new Uint8Array(buffer)
      bytes.set([0, 1, 2, 3, 4])
      let cache = createMemoryFileCache()
      let assetServer = createTestServer(dir, {
        files: {
          cache,
          extensions: ['.txt'],
          transforms: {
            slice: defineFileTransform({
              transform() {
                return bytes.subarray(1, 4)
              },
            }),
          },
        },
      })

      let response = await get(assetServer, '/assets/app/content/value.txt?transform=slice')
      assert.ok(response)
      assert.equal(response.status, 200)
      bytes.fill(9)
      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3]))

      let [file] = cache.files.values()
      assert.ok(file)
      assert.equal(file.size, 3)
      assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array([1, 2, 3]))
    }
  })

  it('reuses a filesystem cache in a custom directory across server restarts', async () => {
    let rootDir = path.join(dir, 'custom-cached-assets')
    let cacheDir = path.join(dir, 'custom-asset-cache')
    await write(rootDir, 'app/content/value.txt', 'hello')
    let calls = 0
    for (let index = 0; index < 2; index++) {
      let assetServer = createTestServer(rootDir, {
        files: {
          cache: createFsFileCache({ directory: path.relative(process.cwd(), cacheDir) }),
          cacheKey: 'custom-build',
          extensions: ['.txt'],
          transforms: {
            upper: defineFileTransform({
              transform(bytes) {
                calls += 1
                return new TextDecoder().decode(bytes).toUpperCase()
              },
            }),
          },
        },
      })
      let response = await get(assetServer, '/assets/app/content/value.txt?transform=upper')
      assert.ok(response)
      assert.equal(await response.text(), 'HELLO')
    }
    assert.equal(calls, 1)
    assert.ok(nodeFs.existsSync(cacheDir))
    assert.equal(nodeFs.existsSync(path.join(rootDir, 'node_modules')), false)
  })

  it('accepts FileStorage backends as FileCache implementations', async () => {
    await write(dir, 'app/content/value.txt', 'hello')
    let caches: FileCache[] = [
      createMemoryFileStorage(),
      createFsFileStorage(path.join(dir, 'custom-file-storage-cache')),
    ]
    for (let cache of caches) {
      let calls = 0
      let assetServer = createTestServer(dir, {
        files: {
          cache,
          extensions: ['.txt'],
          transforms: {
            upper: defineFileTransform({
              transform(bytes) {
                calls += 1
                return new TextDecoder().decode(bytes).toUpperCase()
              },
            }),
          },
        },
      })
      for (let index = 0; index < 2; index++) {
        let response = await get(assetServer, '/assets/app/content/value.txt?transform=upper')
        assert.ok(response)
        assert.equal(await response.text(), 'HELLO')
      }
      assert.equal(calls, 1)
    }
  })

  it('deduplicates equivalent transform URLs and preserves distinct pipeline inputs', async () => {
    await write(dir, 'app/content/value.txt', 'hello')
    let cache = createMemoryFileCache()
    let calls: (string | undefined)[] = []
    let assetServer = createTestServer(dir, {
      files: {
        cache,
        extensions: ['.txt'],
        transforms: {
          append: defineFileTransform({
            param: 'optional',
            async transform(bytes, { param }) {
              calls.push(param)
              return new TextDecoder().decode(bytes) + (param ?? 'default')
            },
          }),
        },
      },
    })
    let responses = await Promise.all([
      get(assetServer, '/assets/app/content/value.txt?transform=append:a+b'),
      get(assetServer, '/assets/app/content/value.txt?transform=append%3Aa%20b&v=2'),
    ])
    for (let response of responses) {
      assert.ok(response)
      assert.equal(await response.text(), 'helloa b')
    }
    assert.deepEqual(calls, ['a b'])
    assert.equal(cache.files.size, 1)

    let noParam = await get(assetServer, '/assets/app/content/value.txt?transform=append')
    assert.ok(noParam)
    assert.equal(await noParam.text(), 'hellodefault')
    let emptyParam = await get(assetServer, '/assets/app/content/value.txt?transform=append:')
    assert.ok(emptyParam)
    assert.equal(await emptyParam.text(), 'hello')
    let ordered = await get(
      assetServer,
      '/assets/app/content/value.txt?transform=append:a&transform=append:b',
    )
    assert.ok(ordered)
    assert.equal(await ordered.text(), 'helloab')
    let reversed = await get(
      assetServer,
      '/assets/app/content/value.txt?transform=append:b&transform=append:a',
    )
    assert.ok(reversed)
    assert.equal(await reversed.text(), 'helloba')
  })

  it('lets custom caches retain files larger than the filesystem cache limit', async () => {
    await write(dir, 'app/content/value.txt', 'hello')
    let cache = createMemoryFileCache()
    let calls = 0
    let content = new Uint8Array(4 * 1024 * 1024 + 1).fill(65)
    let assetServer = createTestServer(dir, {
      files: {
        cache,
        extensions: ['.txt'],
        transforms: {
          expand: defineFileTransform({
            transform() {
              calls += 1
              return { content, extension: '.svg' }
            },
          }),
        },
      },
    })
    for (let index = 0; index < 2; index++) {
      let response = await get(assetServer, '/assets/app/content/value.txt?transform=expand')
      assert.ok(response)
      assert.match(response.headers.get('Content-Type') ?? '', /image\/svg\+xml/)
      assert.equal(Buffer.from(await response.arrayBuffer()).equals(content), true)
    }
    assert.equal(calls, 1)
    assert.equal(cache.files.size, 1)
    let [file] = cache.files.values()
    assert.ok(file)
    assert.equal(file.name, 'value.svg')
    assert.match(file.type, /image\/svg\+xml/)
    assert.equal(Buffer.from(await file.arrayBuffer()).equals(content), true)
  })

  it('consults custom cache eviction before answering conditional requests', async () => {
    await write(dir, 'app/content/value.txt', 'hello')
    let cache = createMemoryFileCache()
    let calls = 0
    let assetServer = createTestServer(dir, {
      files: {
        cache,
        extensions: ['.txt'],
        transforms: {
          append: defineFileTransform({
            transform() {
              calls += 1
              return `output-${calls}`
            },
          }),
        },
      },
    })
    let href = '/assets/app/content/value.txt?transform=append'
    let first = await get(assetServer, href)
    assert.ok(first)
    let etag = first.headers.get('ETag')
    assert.ok(etag)
    cache.files.clear()
    let second = await get(assetServer, href, { 'If-None-Match': etag })
    assert.ok(second)
    assert.equal(second.status, 200)
    assert.equal(await second.text(), 'output-2')
    assert.equal(calls, 2)
  })

  it('recomputes evicted filesystem cache entries for conditional requests', async () => {
    await write(dir, 'app/content/value.txt', 'hello')
    let transformCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        cache: createFsFileCache({ directory: path.join(dir, 'conditional-cache'), maxEntries: 3 }),
        extensions: ['.txt'],
        transforms: {
          append: defineFileTransform({
            param: true,
            transform(bytes, { param }) {
              transformCalls += 1
              return new TextDecoder().decode(bytes) + param
            },
          }),
        },
      },
    })
    let etags: string[] = []
    for (let index = 0; index < 4; index++) {
      let response = await get(
        assetServer,
        `/assets/app/content/value.txt?transform=append:${index}`,
      )
      assert.ok(response)
      assert.equal(await response.text(), `hello${index}`)
      let etag = response.headers.get('ETag')
      assert.ok(etag)
      etags.push(etag)
    }
    assert.equal(transformCalls, 4)

    for (let [index, etag] of etags.entries()) {
      let response = await get(
        assetServer,
        `/assets/app/content/value.txt?transform=append:${index}`,
        {
          'If-None-Match': etag,
        },
      )
      assert.ok(response)
      assert.equal(response.status, 304)
      assert.equal(response.headers.get('ETag'), etag)
    }
    assert.ok(transformCalls > 4)
  })

  it('bounds the filesystem cache with configured limits across server restarts and namespaces', async () => {
    await write(dir, 'app/content/value.txt', 'hello')
    let createServer = () =>
      createTestServer(dir, {
        files: {
          cache: createFsFileCache({ directory: path.join(dir, 'cache'), maxEntries: 5 }),
          extensions: ['.txt'],
          transforms: {
            append: defineFileTransform({
              param: true,
              transform(bytes, { param }) {
                return new TextDecoder().decode(bytes) + param
              },
            }),
          },
        },
      })
    for (let round = 0; round < 2; round++) {
      let assetServer = createServer()
      for (let index = 0; index < 6; index++) {
        let param = `${round}:${index}`
        let response = await get(
          assetServer,
          `/assets/app/content/value.txt?transform=append:${param}`,
        )
        assert.ok(response)
        assert.equal(await response.text(), `hello${param}`)
      }
      let entries = await fs.readdir(path.join(dir, 'cache'), {
        recursive: true,
      })
      let bodies = entries.filter((entry) => entry.endsWith('.dat'))
      assert.equal(bodies.length, 5)
    }
  })

  it('serves oversized outputs without admitting them to the filesystem cache', async () => {
    await write(dir, 'app/content/value.txt', 'hello')
    let calls = 0
    let content = new Uint8Array(4 * 1024 * 1024 + 1).fill(65)
    let assetServer = createTestServer(dir, {
      files: {
        cache: createFsFileCache({ directory: path.join(dir, 'cache') }),
        extensions: ['.txt'],
        transforms: {
          expand: defineFileTransform({
            transform() {
              calls += 1
              return content
            },
          }),
        },
      },
    })
    for (let index = 0; index < 2; index++) {
      let response = await get(assetServer, '/assets/app/content/value.txt?transform=expand')
      assert.ok(response)
      assert.equal(response.status, 200)
      assert.equal(Buffer.from(await response.arrayBuffer()).equals(content), true)
    }
    assert.equal(calls, 2)
  })

  it('reuses the filesystem cache with a stable namespace and isolates new namespaces', async () => {
    await write(dir, 'app/content/value.txt', 'hello')
    let calls = 0
    let createServer = (cacheKey: string) =>
      createTestServer(dir, {
        files: {
          cache: createFsFileCache({ directory: path.join(dir, 'cache') }),
          cacheKey,
          extensions: ['.txt'],
          transforms: {
            append: defineFileTransform({
              transform(bytes) {
                calls += 1
                return bytes
              },
            }),
          },
        },
      })
    for (let cacheKey of ['default-build-a', 'default-build-a', 'default-build-b']) {
      let response = await get(
        createServer(cacheKey),
        '/assets/app/content/value.txt?transform=append',
      )
      assert.ok(response)
      assert.equal(await response.text(), 'hello')
    }
    assert.equal(calls, 2)
  })

  it('reuses or isolates transformed file cache entries across servers based on files.cacheKey', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let cache = createMemoryFileCache()
    let transformCalls = 0
    let createServer = (cacheKey: string) =>
      createTestServer(dir, {
        files: {
          cache,
          cacheKey,
          extensions: ['.txt'],
          transforms: {
            upper: defineFileTransform({
              async transform(bytes) {
                transformCalls += 1
                return new TextDecoder().decode(bytes).toUpperCase()
              },
            }),
          },
        },
      })

    let firstServer = createServer('commit-a')
    let firstResponse = await get(
      firstServer,
      await firstServer.getHref('app/content/value.txt', { transform: ['upper'] }),
    )
    assert.ok(firstResponse)
    assert.equal(await firstResponse.text(), 'HELLO\n')
    assert.equal(transformCalls, 1)

    await write(dir, 'app/content/value.txt', 'world\n')

    // Same cacheKey reuses the cached entry across server restarts even after source changes.
    let sameKeyServer = createServer('commit-a')
    let sameKeyResponse = await get(
      sameKeyServer,
      await sameKeyServer.getHref('app/content/value.txt', { transform: ['upper'] }),
    )
    assert.ok(sameKeyResponse)
    assert.equal(await sameKeyResponse.text(), 'HELLO\n')
    assert.equal(transformCalls, 1)

    // Different cacheKey isolates entries and recomputes from the updated source.
    let nextKeyServer = createServer('commit-b')
    let nextKeyResponse = await get(
      nextKeyServer,
      await nextKeyServer.getHref('app/content/value.txt', { transform: ['upper'] }),
    )
    assert.ok(nextKeyResponse)
    assert.equal(await nextKeyResponse.text(), 'WORLD\n')
    assert.equal(transformCalls, 2)
  })

  it('invalidates transformed file cache entries when source files change without watch mode', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let transformCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        cache: createMemoryFileCache(),
        extensions: ['.txt'],
        transforms: {
          upper: defineFileTransform({
            async transform(bytes) {
              transformCalls += 1
              return new TextDecoder().decode(bytes).toUpperCase()
            },
          }),
        },
      },
    })

    let href = await assetServer.getHref('app/content/value.txt', {
      transform: ['upper'],
    })
    let firstResponse = await get(assetServer, href)
    assert.ok(firstResponse)
    assert.equal(await firstResponse.text(), 'HELLO\n')
    assert.equal(transformCalls, 1)

    await write(dir, 'app/content/value.txt', 'world!\n')

    let secondResponse = await get(assetServer, href)
    assert.ok(secondResponse)
    assert.equal(await secondResponse.text(), 'WORLD!\n')
    assert.equal(transformCalls, 2)
  })

  it('does not reuse stale transformed cache entries after delete and recreate in watch mode', async () => {
    await write(dir, 'app/content/value.txt', 'hello\n')
    let transformCalls = 0
    let assetServer = createWatchedTestServer(dir, {
      files: {
        cache: createMemoryFileCache(),
        extensions: ['.txt'],
        transforms: {
          upper: defineFileTransform({
            async transform(bytes) {
              transformCalls += 1
              return new TextDecoder().decode(bytes).toUpperCase()
            },
          }),
        },
      },
    })

    try {
      let href = await assetServer.getHref('app/content/value.txt', {
        transform: ['upper'],
      })

      let firstResponse = await get(assetServer, href)
      assert.ok(firstResponse)
      assert.equal(await firstResponse.text(), 'HELLO\n')
      assert.equal(transformCalls, 1)

      let filePath = path.join(dir, 'app/content/value.txt')
      await fs.unlink(filePath)
      await emitWatchEvent(assetServer, filePath, 'unlink')
      await write(dir, 'app/content/value.txt', 'world\n')
      await emitWatchEvent(assetServer, filePath, 'add')

      let secondResponse = await get(assetServer, href)
      assert.ok(secondResponse)
      assert.equal(await secondResponse.text(), 'WORLD\n')
      assert.equal(transformCalls, 2)
    } finally {
      await assetServer.close()
    }
  })

  it('accepts one-item tuples for no-arg transforms and serializes them as strings', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          optimize: defineFileTransform({
            async transform(bytes) {
              return bytes
            },
          }),
        },
      },
    })

    let href = await assetServer.getHref('app/images/logo.svg', {
      transform: [['optimize']],
    })

    assert.equal(href, '/assets/app/images/logo.svg?transform=optimize')
  })

  it('limits request transforms to 5 by default and supports overriding files.maxRequestTransforms', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let sixTransforms = [
      'optimize',
      'optimize',
      'optimize',
      'optimize',
      'optimize',
      'optimize',
    ] as const
    let onErrorCalls = 0
    let transforms = {
      optimize: defineFileTransform({
        async transform(bytes) {
          return bytes
        },
      }),
    }
    let defaultServer = createTestServer(dir, {
      files: { extensions: ['.svg'], transforms },
      onError() {
        onErrorCalls += 1
      },
    })

    await assert.rejects(
      () => defaultServer.getHref('app/images/logo.svg', { transform: [...sixTransforms] }),
      /Expected at most 5 request transforms/,
    )
    let overLimitResponse = await get(
      defaultServer,
      '/assets/app/images/logo.svg?transform=optimize&transform=optimize&transform=optimize&transform=optimize&transform=optimize&transform=optimize',
    )
    assert.ok(overLimitResponse)
    assert.equal(overLimitResponse.status, 400)
    assert.match(await overLimitResponse.text(), /Expected at most 5 request transforms/)
    assert.equal(onErrorCalls, 0)

    let expandedServer = createTestServer(dir, {
      files: { extensions: ['.svg'], maxRequestTransforms: 6, transforms },
    })
    let href = await expandedServer.getHref('app/images/logo.svg', {
      transform: [...sixTransforms],
    })
    let okResponse = await get(expandedServer, href)
    assert.ok(okResponse)
    assert.equal(okResponse.status, 200)
  })

  it('rewrites CSS imports and relative file URLs to served URLs', async () => {
    await write(
      dir,
      'app/styles/app.css',
      '@import "./reset.css";\n.hero { background: url("../images/logo.svg"); }\n',
    )
    await write(dir, 'app/styles/reset.css', 'body { color: red; }\n')
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
      },
    })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'text/css; charset=utf-8')

    let css = await response.text()
    assert.match(css, /@import "\/assets\/app\/styles\/reset\.css";/)
    assert.match(css, /url\("\/assets\/app\/images\/logo\.svg"\)/)

    let preloads = await assetServer.getPreloads('app/styles/app.css')
    assert.deepEqual(preloads, ['/assets/app/styles/app.css', '/assets/app/styles/reset.css'])

    let fileResponse = await get(assetServer, '/assets/app/images/logo.svg')
    assert.ok(fileResponse)
    assert.equal(fileResponse.status, 200)
  })

  it('rewrites all occurrences when the same url() appears multiple times in a stylesheet', async () => {
    await write(
      dir,
      'app/styles/app.css',
      [
        '@font-face { font-family: One; src: url("../fonts/a.woff2") format("woff2"); }',
        '@font-face { font-family: Two; src: url("../fonts/a.woff2") format("woff2"); }',
        '.hero { background-image: url("../fonts/a.woff2"); }',
      ].join('\n'),
    )
    await write(dir, 'app/fonts/a.woff2', 'fake-font')

    for (let minify of [false, true]) {
      let assetServer = createTestServer(dir, {
        minify,
        files: {
          extensions: ['.woff2'],
        },
      })

      let response = await getByFile(assetServer, 'app/styles/app.css')
      assert.ok(response)
      assert.equal(response.status, 200)

      let css = await response.text()
      let matches = css.match(/\/assets\/app\/fonts\/a\.woff2/g) ?? []
      assert.equal(
        matches.length,
        3,
        `Expected 3 rewritten URLs for minify=${minify}, got:\n${css}`,
      )
    }
  })

  it('encodes handwritten query syntax when rewriting CSS file URLs', async () => {
    await write(
      dir,
      'app/styles/app.css',
      ".hero { background-image: url('../images/logo.svg?transform=recolor:red'); }\n",
    )
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" color="#0EA5E9"><rect fill="currentColor" /></svg>\n',
    )
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder().decode(bytes).replace('currentColor', param)
            },
          }),
        },
      },
    })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    assert.equal(response.status, 200)

    let css = await response.text()
    assert.match(css, /url\("\/assets\/app\/images\/logo\.svg\?transform=recolor%3Ared"\)/)

    let fileResponse = await get(assetServer, '/assets/app/images/logo.svg?transform=recolor:red')
    assert.ok(fileResponse)
    assert.match(await fileResponse.text(), /red/i)
  })

  it('rewrites fingerprinted CSS file URLs through the file href pipeline', async () => {
    await write(
      dir,
      'app/styles/app.css',
      ".hero { background-image: url('../images/logo.svg?transform=recolor:red#icon'); }\n",
    )
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" color="#0EA5E9"><rect fill="currentColor" /></svg>\n',
    )
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder().decode(bytes).replace('currentColor', param)
            },
          }),
        },
      },
      fingerprint: true,
    })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    let css = await response.text()

    let rewrittenUrl = css.match(
      /url\("(?<url>\/assets\/app\/images\/logo\.@[A-Za-z0-9_-]+\.svg\?transform=[^"]+#icon)"\)/,
    )?.groups?.url
    assert.ok(rewrittenUrl)

    let fileResponse = await get(assetServer, rewrittenUrl)
    assert.ok(fileResponse)
    assert.equal(fileResponse.status, 200)
    assert.equal(fileResponse.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
    assert.match(await fileResponse.text(), /red/i)
  })

  it('preserves non-transform CSS file query params when rewriting transformed URLs', async () => {
    await write(
      dir,
      'app/styles/app.css',
      ".hero { background-image: url('../images/logo.svg?transform=recolor:red&v=1&mode=dark'); }\n",
    )
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" color="#0EA5E9"><rect fill="currentColor" /></svg>\n',
    )
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder().decode(bytes).replace('currentColor', param)
            },
          }),
        },
      },
    })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    let css = await response.text()
    assert.match(
      css,
      /url\("\/assets\/app\/images\/logo\.svg\?transform=recolor%3Ared&v=1&mode=dark"\)/,
    )

    let fileResponse = await get(
      assetServer,
      '/assets/app/images/logo.svg?transform=recolor:red&v=1&mode=dark',
    )
    assert.ok(fileResponse)
    assert.equal(fileResponse.status, 200)
    assert.match(await fileResponse.text(), /red/i)
  })

  it('preserves non-transform CSS file query params and hashes for fingerprinted rewritten URLs', async () => {
    await write(
      dir,
      'app/styles/app.css',
      ".hero { background-image: url('../images/logo.svg?transform=recolor:red&v=1#icon'); }\n",
    )
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" color="#0EA5E9"><rect fill="currentColor" /></svg>\n',
    )
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder().decode(bytes).replace('currentColor', param)
            },
          }),
        },
      },
      fingerprint: true,
    })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    let css = await response.text()

    let rewrittenUrl = css.match(
      /url\("(?<url>\/assets\/app\/images\/logo\.@[A-Za-z0-9_-]+\.svg\?transform=[^"]+&v=1#icon)"\)/,
    )?.groups?.url
    assert.ok(rewrittenUrl)

    let fileResponse = await get(assetServer, rewrittenUrl)
    assert.ok(fileResponse)
    assert.equal(fileResponse.status, 200)
    assert.equal(fileResponse.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
    assert.match(await fileResponse.text(), /red/i)
  })

  it('leaves external CSS imports and url dependencies unchanged', async () => {
    await write(
      dir,
      'app/styles/app.css',
      [
        '@import "data:text/css,body{color:red}";',
        '@import "//cdn.example.com/theme.css";',
        '@import "http://example.com/theme.css";',
        '@import "https://example.com/theme.css";',
        '@import "/themes/dark.css";',
        '@import "#theme";',
        '.data { background-image: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\'%3E%3C/svg%3E"); }',
        '.protocol-relative { background-image: url("//cdn.example.com/bg.png"); }',
        '.http { background-image: url("http://example.com/bg.png"); }',
        '.https { background-image: url("https://example.com/bg.png"); }',
        '.root { background-image: url("/images/bg.png"); }',
        '.fragment { filter: url("#my-filter"); }',
      ].join('\n') + '\n',
    )
    let assetServer = createTestServer(dir, { fingerprint: true })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    let css = await response.text()

    assert.match(css, /@import "data:text\/css,body\{color:red\}";/)
    assert.match(css, /@import "\/\/cdn\.example\.com\/theme\.css";/)
    assert.match(css, /@import "http:\/\/example\.com\/theme\.css";/)
    assert.match(css, /@import "https:\/\/example\.com\/theme\.css";/)
    assert.match(css, /@import "\/themes\/dark\.css";/)
    assert.match(css, /@import "#theme";/)
    assert.match(
      css,
      /url\("data:image\/svg\+xml,%3Csvg xmlns='http:\/\/www\.w3\.org\/2000\/svg'%3E%3C\/svg%3E"\)/,
    )
    assert.match(css, /url\("\/\/cdn\.example\.com\/bg\.png"\)/)
    assert.match(css, /url\("http:\/\/example\.com\/bg\.png"\)/)
    assert.match(css, /url\("https:\/\/example\.com\/bg\.png"\)/)
    assert.match(css, /url\("\/images\/bg\.png"\)/)
    assert.match(css, /url\("#my-filter"\)/)
  })

  it('getHref returns fingerprinted URLs for configured file assets when fingerprinting is enabled', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
      },
      fingerprint: true,
    })

    let href = await assetServer.getHref('app/images/logo.svg')
    assert.match(href, /^\/assets\/app\/images\/logo\.@[A-Za-z0-9_-]+\.svg$/)

    let fingerprintedResponse = await get(assetServer, href)
    assert.ok(fingerprintedResponse)
    let body = await fingerprintedResponse.bytes()
    assert.equal(href.match(/\.@([A-Za-z0-9_-]+)\.svg/)?.[1], await hashContent(body))
    assert.equal(
      fingerprintedResponse.headers.get('Cache-Control'),
      'public, max-age=31536000, immutable',
    )

    let stableResponse = await get(assetServer, '/assets/app/images/logo.svg')
    assert.equal(stableResponse, null)
  })

  it('uses immutable caching for fingerprinted file requests and returns null on mismatch', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
      },
      fingerprint: true,
    })

    let href = await assetServer.getHref('app/images/logo.svg')
    assert.match(href, /^\/assets\/app\/images\/logo\.@[A-Za-z0-9_-]+\.svg$/)

    let fingerprintedResponse = await get(assetServer, href)
    assert.ok(fingerprintedResponse)
    assert.equal(
      fingerprintedResponse.headers.get('Cache-Control'),
      'public, max-age=31536000, immutable',
    )
    assert.ok(fingerprintedResponse.headers.get('ETag'))

    let mismatch = await get(assetServer, '/assets/app/images/logo.@wronghash.svg')
    assert.equal(mismatch, null)
  })

  it('updates source file fingerprints when source files change without watch mode', async () => {
    let filePath = await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg"><title>hello</title></svg>\n',
    )
    // Same-size writes can share an mtime on filesystems with coarse timestamp resolution.
    await fs.utimes(filePath, 1, 1)
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
      },
      fingerprint: true,
    })

    let firstHref = await assetServer.getHref('app/images/logo.svg')
    let firstResponse = await get(assetServer, firstHref)
    assert.ok(firstResponse)
    assert.match(await firstResponse.text(), /hello/)

    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg"><title>world</title></svg>\n',
    )
    await fs.utimes(filePath, 2, 2)

    let secondHref = await assetServer.getHref('app/images/logo.svg')
    assert.notEqual(secondHref, firstHref)

    let secondResponse = await get(assetServer, secondHref)
    assert.ok(secondResponse)
    assert.match(await secondResponse.text(), /world/)
  })

  it('getHref returns fingerprinted URLs for transformed file assets when fingerprinting is enabled', async () => {
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" color="#0EA5E9"><rect fill="currentColor" /></svg>\n',
    )
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder().decode(bytes).replace('currentColor', param)
            },
          }),
        },
      },
      fingerprint: true,
    })

    let href = await assetServer.getHref('app/images/logo.svg', {
      transform: [['recolor', '#8B5CF6']],
    })
    assert.match(
      href,
      /^\/assets\/app\/images\/logo\.@[A-Za-z0-9_-]+\.svg\?transform=recolor%3A%238B5CF6$/,
    )

    let fingerprintedResponse = await get(assetServer, href)
    assert.ok(fingerprintedResponse)
    assert.equal(
      fingerprintedResponse.headers.get('Cache-Control'),
      'public, max-age=31536000, immutable',
    )
    assert.match(await fingerprintedResponse.text(), /#8B5CF6/i)

    let stableResponse = await get(
      assetServer,
      '/assets/app/images/logo.svg?transform=recolor:%238B5CF6',
    )
    assert.equal(stableResponse, null)
  })

  it('returns null for fingerprint mismatches on transformed file requests', async () => {
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" color="#0EA5E9"><rect fill="currentColor" /></svg>\n',
    )
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder().decode(bytes).replace('currentColor', param)
            },
          }),
        },
      },
      fingerprint: true,
    })

    let href = await assetServer.getHref('app/images/logo.svg', {
      transform: [['recolor', '#8B5CF6']],
    })
    assert.match(
      href,
      /^\/assets\/app\/images\/logo\.@[A-Za-z0-9_-]+\.svg\?transform=recolor%3A%238B5CF6$/,
    )

    let fingerprintedResponse = await get(assetServer, href)
    assert.ok(fingerprintedResponse)
    assert.equal(
      fingerprintedResponse.headers.get('Cache-Control'),
      'public, max-age=31536000, immutable',
    )
    assert.ok(fingerprintedResponse.headers.get('ETag'))

    let mismatch = await get(
      assetServer,
      '/assets/app/images/logo.@wronghash.svg?transform=recolor:%238B5CF6',
    )
    assert.equal(mismatch, null)
  })

  it('fingerprints transformed files from their emitted bytes', async () => {
    await write(
      dir,
      'app/images/logo.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" color="#0EA5E9"><rect fill="currentColor" /></svg>\n',
    )
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes, { param }) {
              return new TextDecoder().decode(bytes).replace('currentColor', param)
            },
          }),
        },
      },
      fingerprint: true,
    })

    let purpleHref = await assetServer.getHref('app/images/logo.svg', {
      transform: [['recolor', '#8B5CF6']],
    })
    let redHref = await assetServer.getHref('app/images/logo.svg', {
      transform: [['recolor', '#ef4444']],
    })

    let purpleResponse = await get(assetServer, purpleHref)
    let redResponse = await get(assetServer, redHref)
    assert.ok(purpleResponse)
    assert.ok(redResponse)
    let purpleBody = await purpleResponse.bytes()
    let redBody = await redResponse.bytes()

    let purpleFingerprint = purpleHref.match(/\.@([A-Za-z0-9_-]+)\.svg/)?.[1]
    let redFingerprint = redHref.match(/\.@([A-Za-z0-9_-]+)\.svg/)?.[1]
    assert.equal(purpleFingerprint, await hashContent(purpleBody))
    assert.equal(redFingerprint, await hashContent(redBody))
    assert.notEqual(purpleFingerprint, redFingerprint)
  })

  it('fingerprints CSS import graphs when fingerprinting is enabled', async () => {
    await write(dir, 'app/styles/app.css', '@import "./reset.css";\nbody { color: black; }\n')
    await write(dir, 'app/styles/reset.css', 'body { color: red; }\n')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let appHref = await assetServer.getHref('app/styles/app.css')
    let resetHref = await assetServer.getHref('app/styles/reset.css')
    assert.match(appHref, /^\/assets\/app\/styles\/app\.@[A-Za-z0-9_-]+\.css$/)
    assert.match(resetHref, /^\/assets\/app\/styles\/reset\.@[A-Za-z0-9_-]+\.css$/)

    let response = await get(assetServer, appHref)
    assert.ok(response)
    let css = await response.text()
    assert.ok(css.includes(`@import "${resetHref}";`))

    let stableResponse = await get(assetServer, '/assets/app/styles/app.css')
    assert.equal(stableResponse, null)

    let preloads = await assetServer.getPreloads('app/styles/app.css')
    assert.deepEqual(preloads, [appHref, resetHref])
  })

  it('rejects self-importing CSS without fingerprinting', async () => {
    await write(dir, 'app/styles/app.css', '@import "./app.css";\nbody { color: black; }\n')
    let assetServer = createTestServer(dir)

    await assert.rejects(
      assetServer.getHref('app/styles/app.css'),
      /Circular CSS imports are not supported: .*app\.css -> .*app\.css/,
    )
  })

  it('rejects multi-file CSS import cycles when fingerprinting', async () => {
    await write(dir, 'app/styles/a.css', '@import "./b.css";\n.a { color: red; }\n')
    await write(dir, 'app/styles/b.css', '@import "./a.css";\n.b { color: blue; }\n')
    let assetServer = createTestServer(dir, { fingerprint: true })

    await assert.rejects(
      Promise.all([
        assetServer.getHref('app/styles/a.css'),
        assetServer.getHref('app/styles/b.css'),
      ]),
      /Circular CSS imports are not supported: .*\.css -> .*\.css -> .*\.css/,
    )
    await assert.rejects(
      assetServer.getPreloads('app/styles/a.css'),
      /Circular CSS imports are not supported: .*a\.css -> .*b\.css -> .*a\.css/,
    )
  })

  it('getPreloads accepts multiple style roots and dedupes shared imports', async () => {
    await write(dir, 'app/styles/a.css', '@import "./shared.css";\n.a { color: red; }\n')
    await write(dir, 'app/styles/b.css', '@import "./shared.css";\n.b { color: blue; }\n')
    await write(dir, 'app/styles/shared.css', 'body { color: black; }\n')
    let assetServer = createTestServer(dir)

    let preloads = await assetServer.getPreloads(['app/styles/a.css', 'app/styles/b.css'])
    assert.deepEqual(preloads, [
      '/assets/app/styles/a.css',
      '/assets/app/styles/b.css',
      '/assets/app/styles/shared.css',
    ])
  })

  it('uses immutable caching for fingerprinted style requests and returns null on mismatch', async () => {
    await write(dir, 'app/styles/app.css', '@import "./reset.css";\nbody { color: black; }\n')
    await write(dir, 'app/styles/reset.css', 'body { color: red; }\n')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let appHref = await assetServer.getHref('app/styles/app.css')
    assert.match(appHref, /^\/assets\/app\/styles\/app\.@[A-Za-z0-9_-]+\.css$/)

    let appResponse = await get(assetServer, appHref)
    assert.ok(appResponse)
    assert.equal(appResponse.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
    assert.ok(appResponse.headers.get('ETag'))

    let appBody = await appResponse.text()
    let resetMatch = appBody.match(
      /@import "\/assets\/app\/styles\/reset\.@([A-Za-z0-9_-]+)\.css";/,
    )
    assert.ok(resetMatch)

    let resetResponse = await get(assetServer, `/assets/app/styles/reset.@${resetMatch[1]}.css`)
    assert.ok(resetResponse)
    assert.equal(resetResponse.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
    assert.ok(resetResponse.headers.get('ETag'))

    let nonFingerprinted = await get(assetServer, '/assets/app/styles/reset.css')
    assert.equal(nonFingerprinted, null)

    let mismatch = await get(assetServer, '/assets/app/styles/reset.@wronghash.css')
    assert.equal(mismatch, null)
  })

  it('cascades fingerprinted style graphs when dependencies change', async () => {
    await write(dir, 'app/styles/app.css', '@import "./mid.css";\nbody { color: black; }\n')
    await write(dir, 'app/styles/mid.css', '@import "./leaf.css";\nbody { color: red; }\n')
    await write(dir, 'app/styles/leaf.css', 'body { color: blue; }\n')

    let firstServer = createTestServer(dir, { fingerprint: true })

    let before = await firstServer.getPreloads('app/styles/app.css')
    let beforeMid = before.find((url) => url.includes('/assets/app/styles/mid.@'))
    let beforeLeaf = before.find((url) => url.includes('/assets/app/styles/leaf.@'))

    await write(dir, 'app/styles/leaf.css', 'body { color: green; }\n')

    let secondServer = createTestServer(dir, { fingerprint: true })
    let after = await secondServer.getPreloads('app/styles/app.css')
    let afterMid = after.find((url) => url.includes('/assets/app/styles/mid.@'))
    let afterLeaf = after.find((url) => url.includes('/assets/app/styles/leaf.@'))

    assert.notEqual(afterMid, beforeMid)
    assert.notEqual(afterLeaf, beforeLeaf)
  })

  it('keeps fingerprinted style graphs stable across servers when contents are unchanged', async () => {
    await write(dir, 'app/styles/app.css', '@import "./dep.css";\nbody { color: black; }\n')
    await write(dir, 'app/styles/dep.css', 'body { color: red; }\n')

    let serverA = createTestServer(dir, { fingerprint: true })
    let serverB = createTestServer(dir, { fingerprint: true })

    let bodyA = await (await getByFile(serverA, 'app/styles/app.css'))!.text()
    let bodyB = await (await getByFile(serverB, 'app/styles/app.css'))!.text()
    let matchA = bodyA.match(/@import "\/assets\/app\/styles\/dep\.@([A-Za-z0-9_-]+)\.css";/)
    let matchB = bodyB.match(/@import "\/assets\/app\/styles\/dep\.@([A-Za-z0-9_-]+)\.css";/)

    assert.ok(matchA && matchB)
    assert.equal(matchA[1], matchB[1])
  })

  it('supports external style source maps', async () => {
    let stylePath = await write(dir, 'app/styles/app.css', 'body { color: red; }\n')
    let assetServer = createTestServer(dir, {
      sourceMaps: 'external',
    })

    let { compiledCode, sourceMap } = await getCompiledCodeAndSourceMap(
      assetServer,
      'app/styles/app.css',
    )
    assert.match(compiledCode, /\/assets\/app\/styles\/app\.css\.map/)
    assert.deepEqual(sourceMap.sources, ['/assets/app/styles/app.css'])
    assert.deepEqual(sourceMap.sourcesContent, ['body { color: red; }\n'])

    let headResponse = await head(assetServer, `${await assetServer.getHref(stylePath)}.map`)
    assert.ok(headResponse)
    assert.equal(headResponse.status, 200)
    assert.equal(headResponse.headers.get('Content-Type'), 'application/json; charset=utf-8')
    assert.equal(await headResponse.text(), '')
  })

  it('supports external style source maps for fingerprinted request URLs', async () => {
    await write(dir, 'app/styles/app.css', 'body { color: red; }\n')
    let assetServer = createTestServer(dir, {
      fingerprint: true,
      sourceMaps: 'external',
    })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    let body = await response.text()
    let href = await assetServer.getHref('app/styles/app.css')
    assert.equal(href.match(/\.@([A-Za-z0-9_-]+)\.css/)?.[1], await hashContent(body))
    let sourceMapMatch = body.match(/\/assets\/app\/styles\/app\.@([A-Za-z0-9_-]+)\.css\.map/)
    assert.ok(sourceMapMatch)

    let sourceMapResponse = await get(
      assetServer,
      `/assets/app/styles/app.@${sourceMapMatch[1]}.css.map`,
    )
    assert.ok(sourceMapResponse)

    let sourceMapBody = await sourceMapResponse.text()
    assert.equal(sourceMapMatch[1], await hashContent(sourceMapBody))
    let sourceMap = JSON.parse(sourceMapBody) as RawSourceMap
    assert.deepEqual(sourceMap.sources, ['/assets/app/styles/app.css'])
    assert.deepEqual(sourceMap.sourcesContent, ['body { color: red; }\n'])
  })

  it('supports external style source maps for fingerprinted import graphs', async () => {
    await write(dir, 'app/styles/app.css', '@import "./reset.css";\nbody { color: black; }\n')
    await write(dir, 'app/styles/reset.css', 'body { color: red; }\n')
    let assetServer = createTestServer(dir, {
      fingerprint: true,
      sourceMaps: 'external',
    })

    let appResponse = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(appResponse)
    let appBody = await appResponse.text()
    let appMapMatch = appBody.match(/\/assets\/app\/styles\/app\.@([A-Za-z0-9_-]+)\.css\.map/)
    assert.ok(appMapMatch)

    let resetMatch = appBody.match(
      /@import "\/assets\/app\/styles\/reset\.@([A-Za-z0-9_-]+)\.css";/,
    )
    assert.ok(resetMatch)

    let resetResponse = await get(assetServer, `/assets/app/styles/reset.@${resetMatch[1]}.css`)
    assert.ok(resetResponse)
    let resetBody = await resetResponse.text()
    let resetMapMatch = resetBody.match(/\/assets\/app\/styles\/reset\.@([A-Za-z0-9_-]+)\.css\.map/)
    assert.ok(resetMapMatch)

    let appMap = await get(assetServer, `/assets/app/styles/app.@${appMapMatch[1]}.css.map`)
    let resetMap = await get(assetServer, `/assets/app/styles/reset.@${resetMapMatch[1]}.css.map`)
    assert.ok(appMap && resetMap)
    assert.equal(appMap.status, 200)
    assert.equal(resetMap.status, 200)
    assert.deepEqual((JSON.parse(await appMap.text()) as RawSourceMap).sources, [
      '/assets/app/styles/app.css',
    ])
    assert.deepEqual((JSON.parse(await resetMap.text()) as RawSourceMap).sources, [
      '/assets/app/styles/reset.css',
    ])
  })

  it('supports inline style source maps with absolute source paths', async () => {
    let stylePath = await write(dir, 'app/styles/app.css', 'body { color: red; }\n')
    let assetServer = createTestServer(dir, {
      sourceMaps: 'inline',
      sourceMapSourcePaths: 'absolute',
    })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    let css = await response.text()
    let sourceMap = decodeInlineSourceMap(css)
    let expectedSource = nodeFs
      .realpathSync(stylePath)
      .replace(/\\/g, '/')
      .replace(/^\/([A-Za-z]:\/)/, '$1')

    assert.deepEqual(sourceMap.sources, [expectedSource])
  })

  it('applies top-level common compiler options to styles', async () => {
    let stylePath = await write(
      dir,
      'app/styles/app.css',
      'a { appearance: none; user-select: none; }\n',
    )
    let assetServer = createTestServer(dir, {
      minify: true,
      sourceMapSourcePaths: 'absolute',
      sourceMaps: 'inline',
      target: {
        safari: '14',
      },
    })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    let css = await response.text()
    let sourceMap = decodeInlineSourceMap(css)
    let expectedSource = nodeFs
      .realpathSync(stylePath)
      .replace(/\\/g, '/')
      .replace(/^\/([A-Za-z]:\/)/, '$1')

    assert.deepEqual(sourceMap.sources, [expectedSource])
    assert.match(
      css,
      /a\{-webkit-appearance:none;appearance:none;-webkit-user-select:none;user-select:none\}/,
    )
  })

  it('updates style source map mappings after import rewriting', async () => {
    let sourceText = '@import "./reset.css";\nbody { color: black; }\n'
    await write(dir, 'app/styles/reset.css', 'body { color: red; }\n')
    await write(dir, 'app/styles/app.css', sourceText)
    let assetServer = createTestServer(dir, {
      fingerprint: true,
      sourceMaps: 'external',
    })

    let { compiledCode, sourceMap } = await getCompiledCodeAndSourceMap(
      assetServer,
      'app/styles/app.css',
    )
    let consumer = new SourceMapConsumer(sourceMap)

    let rewrittenImport = getLineAndColumn(compiledCode, '/assets/app/styles/reset.@')
    let originalImport = consumer.originalPositionFor(rewrittenImport)
    let expectedImport = getLineAndColumn(sourceText, '@import')
    assert.equal(originalImport.line, expectedImport.line)
    assert.equal(originalImport.column, expectedImport.column)

    let generatedBody = getLineAndColumn(compiledCode, 'body')
    let originalBody = consumer.originalPositionFor({
      ...generatedBody,
      bias: SourceMapConsumer.LEAST_UPPER_BOUND,
    })
    let expectedBody = getLineAndColumn(sourceText, 'body')
    assert.equal(originalBody.line, expectedBody.line)
    assert.equal(originalBody.column, expectedBody.column)
  })

  it('applies top-level target transforms and minifies CSS output', async () => {
    await write(
      dir,
      'app/styles/app.css',
      'a { appearance: none; user-select: none; text-size-adjust: none; }\n',
    )
    let assetServer = createTestServer(dir, {
      target: {
        safari: '14',
      },
      minify: true,
    })

    let response = await getByFile(assetServer, 'app/styles/app.css')
    assert.ok(response)
    let css = await response.text()

    assert.match(css, /-webkit-appearance:none/)
    assert.match(css, /-webkit-user-select:none/)
    assert.doesNotMatch(css, /\n/)
  })

  it('uses immutable caching for fingerprinted script requests', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.ts"\nexport const entry = true')
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let entryResponse = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(entryResponse)
    let importMap = await assetServer.getImportMap('app/entry.ts')
    let depHref = importMap.imports['/assets/app/dep.ts']
    assert.ok(depHref)

    let depResponse = await get(assetServer, depHref)
    assert.ok(depResponse)
    assert.equal(entryResponse.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
    assert.equal(depResponse.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
  })

  it('fingerprints all modules with filename.@fingerprint.ext urls and returns null on mismatch', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.ts"\nexport const entry = true')
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let entryHref = await assetServer.getHref('app/entry.ts')
    let entryResponse = await get(assetServer, entryHref)
    assert.ok(entryResponse)
    let body = await entryResponse.text()
    let importMap = await assetServer.getImportMap('app/entry.ts')
    let depHref = importMap.imports['/assets/app/dep.ts']
    assert.ok(depHref)
    assert.match(body, /"\.\/dep\.ts"/)
    assert.match(entryHref, /\/assets\/app\/entry\.@[A-Za-z0-9_-]+\.ts/)
    assert.equal(entryHref.match(/\.@([A-Za-z0-9_-]+)\.ts/)?.[1], await hashContent(body))
    assert.match(depHref, /\/assets\/app\/dep\.@[A-Za-z0-9_-]+\.ts/)

    let depResponse = await get(assetServer, depHref)
    assert.ok(depResponse)
    assert.equal(depResponse.status, 200)
    assert.ok(depResponse.headers.get('ETag'))

    let nonFingerprinted = await get(assetServer, '/assets/app/dep.ts')
    assert.equal(nonFingerprinted, null)

    let mismatch = await get(assetServer, '/assets/app/dep.@wronghash.ts')
    assert.equal(mismatch, null)
  })

  it('resolves content-fingerprinted script dependencies via import maps', async () => {
    await write(dir, 'app/entry.ts', 'import { dep } from "./dep.ts"\nexport const entry = dep')
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let entryHref = await assetServer.getHref('app/entry.ts')
    let entryResponse = await get(assetServer, entryHref)
    assert.ok(entryResponse)
    let entryBody = await entryResponse.text()
    let importMap = await assetServer.getImportMap('app/entry.ts')

    assert.match(entryHref, /\/assets\/app\/entry\.@[A-Za-z0-9_-]+\.ts/)
    assert.ok(entryBody.includes('"./dep.ts"'), entryBody)
    assert.equal(importMap.imports['/assets/app/entry.ts'], undefined)
    assert.match(importMap.imports['/assets/app/dep.ts'] ?? '', /\/assets\/app\/dep\.@/)

    let depHref = importMap.imports['/assets/app/dep.ts']
    assert.ok(depHref)
    let depResponse = await get(assetServer, depHref)
    assert.ok(depResponse)
    assert.equal(depResponse.status, 200)
  })

  it('gets href, preloads, and import map for a script entry', async () => {
    await write(dir, 'app/entry.ts', 'import { dep } from "./dep.ts"\nexport const entry = dep')
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let { href, importMap, preloads } = await assetServer.getScriptEntry('app/entry.ts')

    assert.equal(href, await assetServer.getHref('app/entry.ts'))
    assert.deepEqual(preloads, await assetServer.getPreloads('app/entry.ts'))
    assert.deepEqual(importMap, await assetServer.getImportMap('app/entry.ts'))
    assert.match(href, /\/assets\/app\/entry\.@[A-Za-z0-9_-]+\.ts/)
    assert.match(
      importMap.imports['/assets/app/dep.ts'] ?? '',
      /\/assets\/app\/dep\.@[A-Za-z0-9_-]+\.ts/,
    )
  })

  it('reuses script entry metadata across concurrent and later requests', async () => {
    await write(dir, 'app/cached-entry.ts', 'import "./cached-dep.ts"')
    await write(dir, 'app/cached-dep.ts', 'export const value = 1')
    let loadedUrls: string[] = []
    let assetServer = createTestServer(dir, {
      fingerprint: true,
      scripts: {
        loaders: [
          (url, context, nextLoad) => {
            loadedUrls.push(url)
            return nextLoad(url, context)
          },
        ],
      },
    })

    try {
      let [first, concurrent] = await Promise.all([
        assetServer.getScriptEntry('app/cached-entry.ts'),
        assetServer.getScriptEntry('app/cached-entry.ts'),
      ])
      let later = await assetServer.getScriptEntry('app/cached-entry.ts')
      assert.deepEqual(concurrent, first)
      assert.deepEqual(later, first)
      assert.equal(loadedUrls.filter((url) => url.endsWith('/cached-entry.ts')).length, 1)
      assert.equal(loadedUrls.filter((url) => url.endsWith('/cached-dep.ts')).length, 1)

      let dependency = await assetServer.getScriptEntry('app/cached-dep.ts')
      assert.notEqual(dependency.href, first.href)
      assert.equal(loadedUrls.filter((url) => url.endsWith('/cached-dep.ts')).length, 1)

      first.preloads.length = 0
      first.importMap.imports['/assets/app/cached-dep.ts'] = '/changed.ts'
      let unchanged = await assetServer.getScriptEntry('app/cached-entry.ts')
      assert.deepEqual(unchanged, later)
    } finally {
      await assetServer.close()
    }
  })

  it('retries script entry metadata after a failed request', async () => {
    await write(dir, 'app/retried-entry.ts', 'export const value = 1')
    let fail = true
    let assetServer = createTestServer(dir, {
      fingerprint: true,
      scripts: {
        loaders: [
          (url, context, nextLoad) => {
            if (fail) throw new Error('Temporary failure')
            return nextLoad(url, context)
          },
        ],
      },
    })

    try {
      await assert.rejects(assetServer.getScriptEntry('app/retried-entry.ts'), /Temporary failure/)
      fail = false
      let entry = await assetServer.getScriptEntry('app/retried-entry.ts')
      assert.match(entry.href, /retried-entry\.@/)
    } finally {
      await assetServer.close()
    }
  })

  it('refreshes cached script entry metadata after a watched dependency changes', async () => {
    await write(dir, 'app/watched-entry.ts', 'import "./watched-dep.ts"')
    let depPath = await write(dir, 'app/watched-dep.ts', 'export const value = 1')
    let assetServer = createWatchedTestServer(dir)

    try {
      let before = await assetServer.getScriptEntry('app/watched-entry.ts')
      assert.ok(!before.preloads.includes('/assets/app/added-dep.ts'))
      await write(dir, 'app/added-dep.ts', 'export const added = true')
      await write(dir, 'app/watched-dep.ts', 'import "./added-dep.ts"\nexport const value = 2')
      await emitWatchEvent(assetServer, depPath, 'change')
      let after = await assetServer.getScriptEntry('app/watched-entry.ts')
      assert.ok(after.preloads.includes('/assets/app/added-dep.ts'))
    } finally {
      await assetServer.close()
    }
  })

  it('refreshes cached script entries after browser HMR events', async () => {
    await write(dir, 'app/hmr-entry.ts', 'import "./hmr-dep.ts"')
    let depPath = await write(dir, 'app/hmr-dep.ts', 'export const value = 1')
    let handleFileEvents: BrowserHmrFileEventHandler | undefined
    let assetServer = createWatchedTestServer(dir, {
      hmr() {
        return {
          close() {},
          onFileEvents(handler) {
            handleFileEvents = handler
            return () => {}
          },
          updateWatchedFiles() {},
          url: 'http://127.0.0.1:1234/hmr',
        }
      },
    })

    try {
      let before = await assetServer.getScriptEntry('app/hmr-entry.ts')
      assert.ok(!before.preloads.includes('/assets/app/hmr-added.ts'))
      await write(dir, 'app/hmr-added.ts', 'export const added = true')
      await write(dir, 'app/hmr-dep.ts', 'import "./hmr-added.ts"\nexport const value = 2')
      assert.ok(handleFileEvents)
      await handleFileEvents([{ filePath: getWatchEventFilePath(depPath), event: 'change' }])
      let after = await assetServer.getScriptEntry('app/hmr-entry.ts')
      assert.ok(after.preloads.some((href) => href.startsWith('/assets/app/hmr-added.ts')))
    } finally {
      await assetServer.close()
    }
  })

  it('does not cache script entries computed while a browser HMR event is pending', async () => {
    await write(dir, 'app/hmr-race-entry.ts', 'import "./hmr-race-dep.ts"')
    let depPath = await write(dir, 'app/hmr-race-dep.ts', 'export const value = 1')
    let handleFileEvents: BrowserHmrFileEventHandler | undefined
    let assetServer = createWatchedTestServer(dir, {
      hmr() {
        return {
          close() {},
          onFileEvents(handler) {
            handleFileEvents = handler
            return () => {}
          },
          updateWatchedFiles() {},
          url: 'http://127.0.0.1:1234/hmr',
        }
      },
    })

    try {
      let otherPath = await write(dir, 'app/hmr-race-other.ts', 'export const other = 1')
      await assetServer.getScriptEntry('app/hmr-race-other.ts')
      await assetServer.getScriptEntry('app/hmr-race-entry.ts')
      await write(dir, 'app/hmr-race-other.ts', 'export const other = 2')
      await write(dir, 'app/hmr-race-dep.ts', 'export const value = 2')
      assert.ok(handleFileEvents)
      let pending = handleFileEvents([
        { filePath: getWatchEventFilePath(otherPath), event: 'change' },
        { filePath: getWatchEventFilePath(depPath), event: 'change' },
      ])
      await assetServer.getScriptEntry('app/hmr-race-entry.ts')
      await pending
      let entry = await assetServer.getScriptEntry('app/hmr-race-entry.ts')
      assert.deepEqual(entry.preloads, await assetServer.getPreloads('app/hmr-race-entry.ts'))
    } finally {
      await assetServer.close()
    }
  })

  it('getImportMap rejects non-script files with a TypeError', async () => {
    let assetServer = createTestServer(dir)

    await assert.rejects(assetServer.getImportMap('app/styles.css'), (error: unknown) => {
      assert.ok(error instanceof TypeError)
      assert.match(
        error.message,
        /assetServer\.getImportMap\(\) only supports script files: app\/styles\.css/,
      )
      return true
    })
  })

  it('can generate an import map for multiple explicit script roots', async () => {
    await write(
      dir,
      'app/entry.ts',
      'import { shared } from "./shared.ts"\nexport const entry = shared',
    )
    await write(
      dir,
      'app/lazy.ts',
      'import { shared } from "./shared.ts"\nexport const lazy = shared',
    )
    await write(dir, 'app/shared.ts', 'export const shared = 1')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let importMap = await assetServer.getImportMap(['app/entry.ts', 'app/lazy.ts'])

    assert.equal(importMap.imports['/assets/app/entry.ts'], undefined)
    assert.equal(importMap.imports['/assets/app/lazy.ts'], undefined)
    assert.match(importMap.imports['/assets/app/shared.ts'] ?? '', /\/assets\/app\/shared\.@/)
  })

  it('maps a script root when it is imported by another module in its graph', async () => {
    await write(dir, 'app/entry.ts', 'import { dep } from "./dep.ts"\nexport const entry = dep')
    await write(
      dir,
      'app/dep.ts',
      'import { entry } from "./entry.ts"\nexport const dep = () => entry',
    )
    let assetServer = createTestServer(dir, { fingerprint: true })

    let importMap = await assetServer.getImportMap('app/entry.ts')

    assert.match(importMap.imports['/assets/app/entry.ts'] ?? '', /\/assets\/app\/entry\.@/)
    assert.match(importMap.imports['/assets/app/dep.ts'] ?? '', /\/assets\/app\/dep\.@/)
  })

  it('maps an explicit script root when it is imported by another explicit root', async () => {
    await write(dir, 'app/entry.ts', 'import { lazy } from "./lazy.ts"\nexport const entry = lazy')
    await write(dir, 'app/lazy.ts', 'export const lazy = true')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let importMap = await assetServer.getImportMap(['app/entry.ts', 'app/lazy.ts'])

    assert.equal(importMap.imports['/assets/app/entry.ts'], undefined)
    assert.match(importMap.imports['/assets/app/lazy.ts'] ?? '', /\/assets\/app\/lazy\.@/)
  })

  it('maps an explicit script root reached through an optimized barrel file import', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      'import { value } from "./barrel.ts"\nexport const entry = value',
    )
    await write(dir, 'app/barrel.ts', 'export { value } from "./value.ts"')
    await write(dir, 'app/value.ts', 'export const value = true')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let entryBody = await (await getByFile(assetServer, 'app/entry.ts'))!.text()
    let importMap = await assetServer.getImportMap(['app/entry.ts', 'app/value.ts'])

    assert.match(entryBody, /from "\/assets\/app\/value\.ts"/)
    let valueHref = importMap.imports['/assets/app/value.ts']
    assert.match(valueHref ?? '', /\/assets\/app\/value\.@/)
    assert.ok(valueHref)
    assert.equal((await get(assetServer, valueHref))?.status, 200)
  })

  it('reifies package-local bare import resolution with import map scopes', async () => {
    await write(dir, 'app/entry.ts', 'import { value } from "pkg"\nexport const entry = value')
    await writeJson(dir, 'app/node_modules/pkg/package.json', {
      name: 'pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(
      dir,
      'app/node_modules/pkg/index.ts',
      'import { value } from "dep"\nexport { value }',
    )
    await writeJson(dir, 'app/node_modules/pkg/node_modules/dep/package.json', {
      name: 'dep',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/node_modules/pkg/node_modules/dep/index.ts', 'export const value = 1')
    await writeJson(dir, 'app/node_modules/dep/package.json', {
      name: 'dep',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/node_modules/dep/index.ts', 'export const value = 2')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let entryBody = await (await getByFile(assetServer, 'app/entry.ts'))!.text()
    let packageBody = await (await getByFile(assetServer, 'app/node_modules/pkg/index.ts'))!.text()
    let importMap = await assetServer.getImportMap('app/entry.ts')

    assert.match(entryBody, /from "pkg"/)
    assert.match(packageBody, /from "dep"/)
    assert.match(
      importMap.scopes?.['/assets/app/']?.['pkg'] ?? '',
      /\/assets\/app\/node_modules\/pkg\/index\.@.*\.ts/,
    )
    assert.match(
      importMap.scopes?.['/assets/app/node_modules/pkg/']?.['dep'] ?? '',
      /\/assets\/app\/node_modules\/pkg\/node_modules\/dep\/index\.@.*\.ts/,
    )
    assert.deepEqual(Object.keys(importMap.scopes ?? {}).sort(), [
      '/assets/app/',
      '/assets/app/node_modules/pkg/',
    ])
  })

  it('maps bare import scopes through custom source and dependency mounts', async () => {
    await write(dir, 'client/entry.ts', 'import { value } from "pkg"\nexport { value }')
    await writeJson(dir, 'node_modules/pkg/package.json', {
      name: 'pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'node_modules/pkg/index.ts', 'export const value = 1')
    let assetServer = createAssetServerForTest({
      allowFiles: ['client/**', 'node_modules/**'],
      mounts: { source: 'client', vendor: 'node_modules' },
      rootDir: dir,
    })

    let importMap = await assetServer.getImportMap('client/entry.ts')

    assert.equal(importMap.scopes?.['/assets/source/']?.['pkg'], '/assets/vendor/pkg/index.ts')
  })

  it('broadens bare import scopes through the mount root', async () => {
    await write(dir, 'client/entry.ts', 'import { value } from "pkg"\nexport { value }')
    await writeJson(dir, 'node_modules/pkg/package.json', {
      name: 'pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'node_modules/pkg/index.ts', 'export const value = 1')
    let assetServer = createAssetServerForTest({
      allowFiles: ['client/**', 'node_modules/**'],
      mounts: { source: '.' },
      rootDir: dir,
    })

    let importMap = await assetServer.getImportMap('client/entry.ts')

    assert.equal(
      importMap.scopes?.['/assets/source/']?.['pkg'],
      '/assets/source/node_modules/pkg/index.ts',
    )
  })

  it('URL-encodes bare import scope pathnames', async () => {
    await write(
      dir,
      'client/feature files/entry.ts',
      'import { value } from "pkg"\nexport { value }',
    )
    await writeJson(dir, 'client/feature files/node_modules/pkg/package.json', {
      name: 'pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'client/feature files/node_modules/pkg/index.ts', 'export const value = 1')
    let assetServer = createAssetServerForTest({
      allowFiles: ['client/**'],
      mounts: { source: 'client' },
      rootDir: dir,
    })

    let importMap = await assetServer.getImportMap('client/feature files/entry.ts')

    assert.equal(
      importMap.scopes?.['/assets/source/feature%20files/']?.['pkg'],
      '/assets/source/feature%20files/node_modules/pkg/index.ts',
    )
  })

  it('resolves multiple bare import scopes within one module', async () => {
    await write(
      dir,
      'app/multiple-scopes/entry.ts',
      'import { a } from "scope-a"\nimport { b } from "scope-b"\nexport { a, b }',
    )
    await writeJson(dir, 'app/multiple-scopes/node_modules/scope-a/package.json', {
      name: 'scope-a',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/multiple-scopes/node_modules/scope-a/index.ts', 'export const a = 1')
    await writeJson(dir, 'app/multiple-scopes/node_modules/scope-b/package.json', {
      name: 'scope-b',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/multiple-scopes/node_modules/scope-b/index.ts', 'export const b = 2')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let importMap = await assetServer.getImportMap('app/multiple-scopes/entry.ts')

    assert.match(
      importMap.scopes?.['/assets/app/multiple-scopes/']?.['scope-a'] ?? '',
      /\/assets\/app\/multiple-scopes\/node_modules\/scope-a\/index\.@.*\.ts/,
    )
    assert.match(
      importMap.scopes?.['/assets/app/multiple-scopes/']?.['scope-b'] ?? '',
      /\/assets\/app\/multiple-scopes\/node_modules\/scope-b\/index\.@.*\.ts/,
    )
  })

  it('collapses bare imports from many importer directories into one scope', async () => {
    let featureImports: string[] = []
    for (let index = 0; index < 100; index++) {
      let featurePath = `app/features/feature-${index}/index.ts`
      await write(
        dir,
        featurePath,
        `import { value } from "pkg"\nexport const value${index} = value`,
      )
      featureImports.push(`import "./features/feature-${index}/index.ts"`)
    }
    await write(dir, 'app/entry.ts', featureImports.join('\n'))
    await writeJson(dir, 'app/node_modules/pkg/package.json', {
      name: 'pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/node_modules/pkg/index.ts', 'export const value = 1')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let importMap = await assetServer.getImportMap('app/entry.ts')

    assert.deepEqual(Object.keys(importMap.scopes ?? {}), ['/assets/app/'])
    assert.match(
      importMap.scopes?.['/assets/app/']?.['pkg'] ?? '',
      /\/assets\/app\/node_modules\/pkg\/index\.@.*\.ts/,
    )
  })

  it('adds more-specific scopes for independently resolved late entries', async () => {
    await write(dir, 'app/entry.ts', 'import { value } from "pkg"\nexport const entry = value')
    await write(
      dir,
      'app/features/late.ts',
      'import { value } from "pkg"\nexport const late = value',
    )
    await writeJson(dir, 'app/node_modules/pkg/package.json', {
      name: 'pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/node_modules/pkg/index.ts', 'export const value = "root"')
    await writeJson(dir, 'app/features/node_modules/pkg/package.json', {
      name: 'pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/features/node_modules/pkg/index.ts', 'export const value = "feature"')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let initialImportMap = await assetServer.getImportMap('app/entry.ts')
    let lateImportMap = await assetServer.getImportMap('app/features/late.ts')

    assert.deepEqual(Object.keys(initialImportMap.scopes ?? {}), ['/assets/app/'])
    assert.match(
      initialImportMap.scopes?.['/assets/app/']?.['pkg'] ?? '',
      /\/assets\/app\/node_modules\/pkg\/index\.@.*\.ts/,
    )
    assert.deepEqual(Object.keys(lateImportMap.scopes ?? {}), ['/assets/app/features/'])
    assert.match(
      lateImportMap.scopes?.['/assets/app/features/']?.['pkg'] ?? '',
      /\/assets\/app\/features\/node_modules\/pkg\/index\.@.*\.ts/,
    )
  })

  it('reuses broad scopes for independently resolved late entries with the same target', async () => {
    await write(
      dir,
      'app/same-target/entry.ts',
      'import { value } from "same-target-pkg"\nexport const entry = value',
    )
    await write(
      dir,
      'app/same-target/features/late.ts',
      'import { value } from "same-target-pkg"\nexport const late = value',
    )
    await writeJson(dir, 'app/same-target/node_modules/same-target-pkg/package.json', {
      name: 'same-target-pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(
      dir,
      'app/same-target/node_modules/same-target-pkg/index.ts',
      'export const value = "root"',
    )
    let assetServer = createTestServer(dir, { fingerprint: true })

    let initialImportMap = await assetServer.getImportMap('app/same-target/entry.ts')
    let lateImportMap = await assetServer.getImportMap('app/same-target/features/late.ts')

    assert.deepEqual(Object.keys(initialImportMap.scopes ?? {}), ['/assets/app/same-target/'])
    assert.deepEqual(Object.keys(lateImportMap.scopes ?? {}), ['/assets/app/same-target/'])
    assert.equal(
      lateImportMap.scopes?.['/assets/app/same-target/']?.['same-target-pkg'],
      initialImportMap.scopes?.['/assets/app/same-target/']?.['same-target-pkg'],
    )
  })

  it('adds a more specific scope when a parent scope resolves the import differently', async () => {
    await write(
      dir,
      'app/coverage-source.ts',
      'import { value } from "masked-pkg"\nexport const source = value',
    )
    await write(
      dir,
      'app/masked/inner/late.ts',
      'import { value } from "masked-pkg"\nexport const late = value',
    )
    await writeJson(dir, 'app/node_modules/masked-pkg/package.json', {
      name: 'masked-pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/node_modules/masked-pkg/index.ts', 'export const value = "root"')
    await writeJson(dir, 'app/masked/node_modules/masked-pkg/package.json', {
      name: 'masked-pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(
      dir,
      'app/masked/node_modules/masked-pkg/index.ts',
      'export const value = "intermediate"',
    )
    await symlinkDirectory(
      path.join(dir, 'app/node_modules/masked-pkg'),
      path.join(dir, 'app/masked/inner/node_modules/masked-pkg'),
    )
    let assetServer = createTestServer(dir, { fingerprint: true })

    let initialImportMap = await assetServer.getImportMap('app/coverage-source.ts')
    let lateImportMap = await assetServer.getImportMap('app/masked/inner/late.ts')

    assert.deepEqual(Object.keys(initialImportMap.scopes ?? {}), ['/assets/app/'])
    assert.deepEqual(Object.keys(lateImportMap.scopes ?? {}), ['/assets/app/masked/inner/'])
  })

  it('rejects bare import resolution selected by importer file membership', async () => {
    await writeJson(dir, 'tsconfig.json', {
      files: [],
      references: [{ path: './tsconfig.a.json' }, { path: './tsconfig.b.json' }],
    })
    await writeJson(dir, 'tsconfig.a.json', {
      files: ['app/a.ts'],
      compilerOptions: {
        baseUrl: '.',
        paths: { alias: ['./app/a-target.ts'] },
      },
    })
    await writeJson(dir, 'tsconfig.b.json', {
      files: ['app/b.ts'],
      compilerOptions: {
        baseUrl: '.',
        paths: { alias: ['./app/b-target.ts'] },
      },
    })
    await write(dir, 'app/a.ts', 'import { value } from "alias"\nexport { value }')
    await write(dir, 'app/b.ts', 'import { value } from "alias"\nexport { value }')
    await write(dir, 'app/a-target.ts', 'export const value = "a"')
    await write(dir, 'app/b-target.ts', 'export const value = "b"')
    let assetServer = createTestServer(dir)

    await assert.rejects(
      assetServer.getImportMap('app/a.ts'),
      /resolves differently based on the importer file/,
    )
  })

  it('treats non-reference tsconfig file selection as directory-uniform', async () => {
    await writeJson(dir, 'app/directory-uniform/tsconfig.json', {
      files: ['a.ts'],
      compilerOptions: {
        baseUrl: '.',
        paths: { alias: ['./target.ts'] },
      },
    })
    await write(
      dir,
      'app/directory-uniform/a.ts',
      'import { value } from "alias"\nexport const a = value',
    )
    await write(
      dir,
      'app/directory-uniform/b.ts',
      'import { value } from "alias"\nexport const b = value',
    )
    await write(dir, 'app/directory-uniform/target.ts', 'export const value = true')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let importMap = await assetServer.getImportMap([
      'app/directory-uniform/a.ts',
      'app/directory-uniform/b.ts',
    ])

    assert.match(
      importMap.scopes?.['/assets/app/directory-uniform/']?.['alias'] ?? '',
      /\/assets\/app\/directory-uniform\/target\.@.*\.ts/,
    )
  })

  it('reports concurrent scope failures in authored import order', async () => {
    await writeJson(dir, 'tsconfig.json', {
      files: [],
      references: [{ path: './tsconfig.scope-errors.json' }],
    })
    await writeJson(dir, 'tsconfig.scope-errors.json', {
      files: ['app/scope-errors.ts'],
      compilerOptions: {
        baseUrl: '.',
        paths: {
          'first-alias': ['./app/first-target.ts'],
          'second-alias': ['./app/second-target.ts'],
        },
      },
    })
    await write(dir, 'app/scope-errors.ts', 'import "first-alias"\nimport "second-alias"')
    await write(dir, 'app/first-target.ts', 'export const first = true')
    await write(dir, 'app/second-target.ts', 'export const second = true')
    let assetServer = createTestServer(dir)

    await assert.rejects(
      assetServer.getImportMap('app/scope-errors.ts'),
      /Bare import "first-alias" .* resolves differently based on the importer file/,
    )
  })

  it('does not cascade script fingerprints through importers when a dependency changes', async () => {
    await write(dir, 'app/entry.ts', 'import { dep } from "./dep.ts"\nexport const entry = dep')
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    let firstServer = createTestServer(dir, { fingerprint: true })

    let firstEntryHref = await firstServer.getHref('app/entry.ts')
    let firstImportMap = await firstServer.getImportMap('app/entry.ts')

    await write(dir, 'app/dep.ts', 'export const dep = 2')
    let secondServer = createTestServer(dir, { fingerprint: true })

    let secondEntryHref = await secondServer.getHref('app/entry.ts')
    let secondImportMap = await secondServer.getImportMap('app/entry.ts')

    assert.equal(secondEntryHref, firstEntryHref)
    assert.notEqual(
      secondImportMap.imports['/assets/app/dep.ts'],
      firstImportMap.imports['/assets/app/dep.ts'],
    )
  })

  it('keeps fingerprinted script import URLs stable when dependencies change', async () => {
    await write(dir, 'app/entry.ts', 'import "./mid.ts"\nexport const entry = true')
    await write(dir, 'app/mid.ts', 'import "./leaf.ts"\nexport const mid = true')
    await write(dir, 'app/leaf.ts', 'export const leaf = 1')

    let assetServer = createTestServer(dir, { fingerprint: true })

    let before = await assetServer.getPreloads('app/entry.ts')
    let beforeMid = before.find((url) => url.includes('/assets/app/mid.@'))
    let beforeLeaf = before.find((url) => url.includes('/assets/app/leaf.@'))

    await write(dir, 'app/leaf.ts', 'export const leaf = 2')

    let after = await assetServer.getPreloads('app/entry.ts')
    let afterMid = after.find((url) => url.includes('/assets/app/mid.@'))
    let afterLeaf = after.find((url) => url.includes('/assets/app/leaf.@'))

    assert.equal(afterMid, beforeMid)
    assert.equal(afterLeaf, beforeLeaf)
  })

  it('keeps authored relative imports in fingerprinted scripts', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.ts"\nexport const entry = true')
    await write(dir, 'app/dep.ts', 'export const dep = 1')

    let assetServer = createTestServer(dir, { fingerprint: true })

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    assert.match(body, /import "\.\/dep\.ts"/)
    assert.doesNotMatch(body, /\/assets\/app\/dep\.@[A-Za-z0-9_-]+\.ts/)
  })

  it('optimizes barrel file imports by rewriting named imports', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      'import { value as localValue } from "./barrel.ts"\nconsole.log(localValue)',
    )
    await write(dir, 'app/barrel.ts', 'export * from "./nested-barrel.ts"')
    await write(
      dir,
      'app/nested-barrel.ts',
      [
        'export { internalValue as value } from "./value.ts"',
        'export { unused } from "./unused.ts"',
      ].join('\n'),
    )
    await write(dir, 'app/value.ts', 'export const internalValue = 1')
    await write(dir, 'app/unused.ts', 'export const unused = 2')
    let assetServer = createTestServer(dir)

    let entry = await assetServer.getScriptEntry('app/entry.ts')
    let response = await get(assetServer, entry.href)
    assert.ok(response)
    let body = await response.text()

    assert.match(body, /import \{ internalValue as localValue \} from "\/assets\/app\/value\.ts"/)
    assert.deepEqual(entry.preloads, ['/assets/app/entry.ts', '/assets/app/value.ts'])
    assert.doesNotMatch(JSON.stringify(entry), /barrel|unused/)

    let etag = response.headers.get('ETag')
    assert.ok(etag)
    let notModified = await get(assetServer, entry.href, { 'If-None-Match': etag })
    assert.ok(notModified)
    assert.equal(notModified.status, 304)
  })

  it('preserves a barrel file request when another branch cycles back to the importer', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      ['import "./consumer-a.ts"', 'import "./consumer-b.ts"'].join('\n'),
    )
    await write(
      dir,
      'app/consumer-a.ts',
      ['import { first } from "./barrel.ts"', 'export const a = first'].join('\n'),
    )
    await write(
      dir,
      'app/consumer-b.ts',
      ['import { second } from "./barrel.ts"', 'console.log(second)'].join('\n'),
    )
    await write(
      dir,
      'app/barrel.ts',
      ['export { first } from "./first.ts"', 'export { second } from "./second.ts"'].join('\n'),
    )
    await write(dir, 'app/first.ts', 'export const first = 1')
    await write(
      dir,
      'app/second.ts',
      ['import { a } from "./consumer-a.ts"', 'export const second = a'].join('\n'),
    )
    let assetServer = createTestServer(dir)

    let consumerA = await (await getByFile(assetServer, 'app/consumer-a.ts'))!.text()
    let consumerB = await (await getByFile(assetServer, 'app/consumer-b.ts'))!.text()

    assert.match(consumerA, /from "\.\/barrel\.ts"/)
    assert.match(consumerB, /from "\.\/barrel\.ts"/)
    assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
      '/assets/app/entry.ts',
      '/assets/app/consumer-a.ts',
      '/assets/app/consumer-b.ts',
      '/assets/app/barrel.ts',
      '/assets/app/first.ts',
      '/assets/app/second.ts',
    ])
  })

  it('rewrites imports through multiple locally renamed re-exports', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      'import { createStyleManager } from "./style/index.ts"\nconsole.log(createStyleManager)',
    )
    await write(
      dir,
      'app/style/index.ts',
      [
        'import { internalManager as manager } from "./manager.ts"',
        'export { processStyleClass } from "./style.ts"',
        'export { manager as createStyleManager }',
      ].join('\n'),
    )
    await write(
      dir,
      'app/style/manager.ts',
      [
        'import { createStyleManager as manager } from "./stylesheet.ts"',
        'export { manager as internalManager }',
      ].join('\n'),
    )
    await write(dir, 'app/style/stylesheet.ts', 'export function createStyleManager() {}')
    await write(dir, 'app/style/style.ts', 'export function processStyleClass() {}')
    let assetServer = createTestServer(dir, { minify: true })

    let entry = await assetServer.getScriptEntry('app/entry.ts')
    let response = await get(assetServer, entry.href)
    assert.ok(response)
    let body = await response.text()

    assert.match(body, /from "\/assets\/app\/style\/stylesheet\.ts"/)
    assert.deepEqual(entry.preloads, ['/assets/app/entry.ts', '/assets/app/style/stylesheet.ts'])
  })

  it('updates rewritten barrel file imports in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: false })
      await write(
        caseDir,
        'app/entry.ts',
        [
          'import { second } from "./barrel.ts"',
          'import { first } from "./barrel.ts"',
          'console.log(first, second)',
        ].join('\n'),
      )
      let barrelPath = await write(
        caseDir,
        'app/barrel.ts',
        ['export { first } from "./first.ts"', 'export { second } from "./second.ts"'].join('\n'),
      )
      await write(caseDir, 'app/first.ts', 'export const first = 1')
      await write(caseDir, 'app/second.ts', 'export const second = 2')
      await write(caseDir, 'app/third.ts', 'export const first = 3')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        let firstResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(firstResponse)
        let firstEtag = firstResponse.headers.get('ETag')
        let firstBody = await firstResponse.text()
        assert.ok(
          getLineAndColumn(firstBody, '/assets/app/first.ts').line <
            getLineAndColumn(firstBody, '/assets/app/second.ts').line,
        )

        await write(
          caseDir,
          'app/barrel.ts',
          ['export { second } from "./second.ts"', 'export { first } from "./first.ts"'].join('\n'),
        )
        await emitWatchEvent(assetServer, barrelPath, 'change')

        let secondResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(secondResponse)
        let secondEtag = secondResponse.headers.get('ETag')
        let secondBody = await secondResponse.text()
        assert.notEqual(secondEtag, firstEtag)
        assert.ok(
          getLineAndColumn(secondBody, '/assets/app/second.ts').line <
            getLineAndColumn(secondBody, '/assets/app/first.ts').line,
        )
        assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
          '/assets/app/entry.ts',
          '/assets/app/second.ts',
          '/assets/app/first.ts',
        ])

        await write(
          caseDir,
          'app/barrel.ts',
          ['export { second } from "./second.ts"', 'export { first } from "./third.ts"'].join('\n'),
        )
        await emitWatchEvent(assetServer, barrelPath, 'change')

        let thirdResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(thirdResponse)
        let thirdBody = await thirdResponse.text()
        assert.match(thirdBody, /from "\/assets\/app\/third\.ts"/)
        assert.doesNotMatch(thirdBody, /from "\/assets\/app\/first\.ts"/)
        assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
          '/assets/app/entry.ts',
          '/assets/app/second.ts',
          '/assets/app/third.ts',
        ])
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps rewritten barrel file imports when a module behind the barrel changes', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: false })
      await write(
        caseDir,
        'app/entry.ts',
        ['import { first } from "./barrel.ts"', 'console.log(first)'].join('\n'),
      )
      await write(
        caseDir,
        'app/barrel.ts',
        ['export { first } from "./first.ts"', 'export { second } from "./second.ts"'].join('\n'),
      )
      let firstPath = await write(caseDir, 'app/first.ts', 'export const first = 1')
      await write(caseDir, 'app/second.ts', 'export const second = 2')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        let firstResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /from "\/assets\/app\/first\.ts"/)

        await write(caseDir, 'app/first.ts', 'export const first = 10')
        await emitWatchEvent(assetServer, firstPath, 'change')

        let secondResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(secondResponse)
        let secondBody = await secondResponse.text()
        assert.match(secondBody, /from "\/assets\/app\/first\.ts"/)
        assert.doesNotMatch(secondBody, /from "\/assets\/app\/barrel\.ts"/)
        assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
          '/assets/app/entry.ts',
          '/assets/app/first.ts',
        ])
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('retains cached scripts outside an invalidated barrel file import graph', async () => {
    let caseDir = await makeTmpDir()
    let loadCounts = new Map<string, number>()
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: false })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./barrel.ts"\nconsole.log(value)',
      )
      let barrelPath = await write(caseDir, 'app/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/value.ts', 'export const value = 1')
      await write(caseDir, 'app/unrelated.ts', 'export const unrelated = true')
      let assetServer = createWatchedTestServer(caseDir, {
        scripts: {
          loaders: [
            (url, context, nextLoad) => {
              loadCounts.set(url, (loadCounts.get(url) ?? 0) + 1)
              return nextLoad(url, context)
            },
          ],
        },
      })

      try {
        let firstEntry = await getByFile(assetServer, 'app/entry.ts')
        let firstUnrelated = await getByFile(assetServer, 'app/unrelated.ts')
        assert.ok(firstEntry)
        assert.ok(firstUnrelated)
        let unrelatedUrl = [...loadCounts.keys()].find((url) => url.endsWith('/unrelated.ts'))
        assert.ok(unrelatedUrl)
        let unrelatedLoadCount = loadCounts.get(unrelatedUrl)

        await write(caseDir, 'app/barrel.ts', 'export { value } from "./next.ts"')
        await write(caseDir, 'app/next.ts', 'export const value = 2')
        await emitWatchEvent(assetServer, barrelPath, 'change')

        let secondUnrelated = await getByFile(assetServer, 'app/unrelated.ts')
        assert.ok(secondUnrelated)
        assert.equal(loadCounts.get(unrelatedUrl), unrelatedLoadCount)

        let secondEntry = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(secondEntry)
        assert.match(await secondEntry.text(), /from "\/assets\/app\/next\.ts"/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('updates nested local re-exports in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: false })
      await write(
        caseDir,
        'app/entry.ts',
        'import { first, second } from "./outer.ts"\nconsole.log(first, second)',
      )
      await write(caseDir, 'app/outer.ts', 'export * from "./barrel.ts"')
      let barrelPath = await write(
        caseDir,
        'app/barrel.ts',
        [
          'import { secondValue as second } from "./second.ts"',
          'import { firstValue as first } from "./first.ts"',
          'export { first, second }',
        ].join('\n'),
      )
      await write(caseDir, 'app/first.ts', 'export const firstValue = 1')
      await write(caseDir, 'app/second.ts', 'export const secondValue = 2')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        let firstResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(firstResponse)
        let firstEtag = firstResponse.headers.get('ETag')
        let firstBody = await firstResponse.text()
        assert.ok(
          getLineAndColumn(firstBody, '/assets/app/second.ts').line <
            getLineAndColumn(firstBody, '/assets/app/first.ts').line,
        )
        assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
          '/assets/app/entry.ts',
          '/assets/app/second.ts',
          '/assets/app/first.ts',
        ])

        await write(
          caseDir,
          'app/barrel.ts',
          [
            'import { firstValue as first } from "./first.ts"',
            'import { secondValue as second } from "./second.ts"',
            // Export specifier order does not control module evaluation order.
            'export { second, first }',
          ].join('\n'),
        )
        await emitWatchEvent(assetServer, barrelPath, 'change')

        let reorderedResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(reorderedResponse)
        let reorderedEtag = reorderedResponse.headers.get('ETag')
        let reorderedBody = await reorderedResponse.text()
        assert.notEqual(reorderedEtag, firstEtag)
        assert.ok(
          getLineAndColumn(reorderedBody, '/assets/app/first.ts').line <
            getLineAndColumn(reorderedBody, '/assets/app/second.ts').line,
        )
        assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
          '/assets/app/entry.ts',
          '/assets/app/first.ts',
          '/assets/app/second.ts',
        ])

        await write(caseDir, 'app/barrel.ts', 'export const first = 1\nexport const second = 2')
        await emitWatchEvent(assetServer, barrelPath, 'change')

        let retainedResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(retainedResponse)
        let retainedBody = await retainedResponse.text()
        assert.match(retainedBody, /from "\/assets\/app\/barrel\.ts"/)
        assert.doesNotMatch(retainedBody, /from "\/assets\/app\/(?:first|second)\.ts"/)
        assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
          '/assets/app/entry.ts',
          '/assets/app/barrel.ts',
        ])
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('de-opts barrel file imports when sideEffects changes in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      let packageJsonPath = await writeJson(caseDir, 'app/package.json', { sideEffects: false })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/value.ts', 'export const value = 1')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        let optimizedResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(optimizedResponse)
        assert.match(await optimizedResponse.text(), /from "\/assets\/app\/value\.ts"/)

        await writeJson(caseDir, 'app/package.json', { sideEffects: true })
        await emitWatchEvent(assetServer, packageJsonPath, 'change')

        let restoredResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(restoredResponse)
        assert.match(await restoredResponse.text(), /from "\.\/barrel\.ts"/)
        assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
          '/assets/app/entry.ts',
          '/assets/app/barrel.ts',
          '/assets/app/value.ts',
        ])

        await writeJson(caseDir, 'app/package.json', { sideEffects: false })
        await emitWatchEvent(assetServer, packageJsonPath, 'change')

        let optimizedAgainResponse = await getByFile(assetServer, 'app/entry.ts')
        assert.ok(optimizedAgainResponse)
        assert.match(await optimizedAgainResponse.text(), /from "\/assets\/app\/value\.ts"/)
        assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
          '/assets/app/entry.ts',
          '/assets/app/value.ts',
        ])
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('splits imports in re-export dependency order', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import "./before.ts"',
        'import { second as localSecond, first } from "./barrel.ts"',
        'import "./after.ts"',
        'console.log(first, localSecond)',
      ].join('\n'),
    )
    await write(
      dir,
      'app/barrel.ts',
      ['export { first } from "./first.ts"', 'export { second } from "./second.ts"'].join('\n'),
    )
    await write(dir, 'app/first.ts', 'export const first = 1')
    await write(dir, 'app/second.ts', 'export const second = 2')
    await write(dir, 'app/before.ts', 'globalThis.before = true')
    await write(dir, 'app/after.ts', 'globalThis.after = true')
    let assetServer = createTestServer(dir)

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    let firstImport = getLineAndColumn(body, '/assets/app/first.ts')
    let secondImport = getLineAndColumn(body, '/assets/app/second.ts')
    assert.ok(getLineAndColumn(body, './before.ts').line < firstImport.line)
    assert.ok(firstImport.line < secondImport.line)
    assert.ok(secondImport.line < getLineAndColumn(body, './after.ts').line)
    assert.match(body, /import \{ first \} from "\/assets\/app\/first\.ts"/)
    assert.match(body, /import \{ second as localSecond \} from "\/assets\/app\/second\.ts"/)
    assert.doesNotMatch(body, /barrel/)
    assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
      '/assets/app/entry.ts',
      '/assets/app/before.ts',
      '/assets/app/first.ts',
      '/assets/app/second.ts',
      '/assets/app/after.ts',
    ])
  })

  it('derives split import order through nested re-export modules', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      'import { first, second } from "./outer.ts"\nconsole.log(first, second)',
    )
    await write(
      dir,
      'app/outer.ts',
      [
        'export { second } from "./second-barrel.ts"',
        'export { first } from "./first-barrel.ts"',
      ].join('\n'),
    )
    await write(dir, 'app/first-barrel.ts', 'export { first } from "./first.ts"')
    await write(dir, 'app/second-barrel.ts', 'export { second } from "./second.ts"')
    await write(dir, 'app/first.ts', 'export const first = 1')
    await write(dir, 'app/second.ts', 'export const second = 2')
    let assetServer = createTestServer(dir)

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    let secondImport = getLineAndColumn(body, '/assets/app/second.ts')
    let firstImport = getLineAndColumn(body, '/assets/app/first.ts')
    assert.ok(secondImport.line < firstImport.line)
    assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
      '/assets/app/entry.ts',
      '/assets/app/second.ts',
      '/assets/app/first.ts',
    ])
  })

  it('preserves evaluation order for retained dependencies reached through removed branches', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: ['./shared.ts', './other.ts'] })
    await write(dir, 'app/entry.ts', 'import { value } from "./barrel.ts"\nconsole.log(value)')
    await write(
      dir,
      'app/barrel.ts',
      ['export { unused } from "./unused.ts"', 'export { value } from "./value.ts"'].join('\n'),
    )
    await write(dir, 'app/unused.ts', 'import "./shared.ts"\nexport const unused = "unused"')
    await write(
      dir,
      'app/value.ts',
      ['import "./other.ts"', 'import "./shared.ts"', 'export const value = "value"'].join('\n'),
    )
    await write(dir, 'app/shared.ts', 'globalThis.order = ["shared"]')
    await write(dir, 'app/other.ts', 'globalThis.order.push("other")')
    let assetServer = createTestServer(dir)

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    assert.ok(
      getLineAndColumn(body, '/assets/app/shared.ts').line <
        getLineAndColumn(body, '/assets/app/value.ts').line,
    )
    assert.match(body, /import "\/assets\/app\/shared\.ts"/)
    assert.match(body, /import \{ value \} from "\/assets\/app\/value\.ts"/)
    assert.doesNotMatch(body, /(?:barrel|unused)\.ts/)
    assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
      '/assets/app/entry.ts',
      '/assets/app/shared.ts',
      '/assets/app/value.ts',
      '/assets/app/other.ts',
    ])
  })

  it('preserves first evaluation through implementation modules after nested imports are rewritten', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: ['./shared.ts', './other.ts'] })
    await write(dir, 'app/entry.ts', 'import { value } from "./barrel.ts"\nconsole.log(value)')
    await write(
      dir,
      'app/barrel.ts',
      ['export { unused } from "./unused.ts"', 'export { value } from "./value.ts"'].join('\n'),
    )
    await write(
      dir,
      'app/unused.ts',
      'import { shared } from "./shared-barrel.ts"\nexport const unused = shared',
    )
    await write(
      dir,
      'app/value.ts',
      [
        'import "./other.ts"',
        'import { shared } from "./shared-barrel.ts"',
        'export const value = shared',
      ].join('\n'),
    )
    await write(
      dir,
      'app/shared-barrel.ts',
      ['export { shared } from "./shared.ts"', 'export { extra } from "./extra.ts"'].join('\n'),
    )
    await write(dir, 'app/shared.ts', 'globalThis.order = ["shared"]\nexport let shared = 1')
    await write(dir, 'app/other.ts', 'globalThis.order.push("other")')
    await write(dir, 'app/extra.ts', 'export const extra = "extra"')
    let assetServer = createTestServer(dir)

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    assert.match(body, /import "\/assets\/app\/shared\.ts"/)
    assert.ok(
      getLineAndColumn(body, '/assets/app/shared.ts').line <
        getLineAndColumn(body, '/assets/app/value.ts').line,
    )
    assert.doesNotMatch(body, /barrel|unused|extra/)
    assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
      '/assets/app/entry.ts',
      '/assets/app/shared.ts',
      '/assets/app/value.ts',
      '/assets/app/other.ts',
    ])
  })

  it('rewrites repeated imports together in re-export dependency order', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import "./before.ts"',
        'import { second as localSecond } from "./barrel.ts"',
        'import "./between.ts"',
        'import { first as localFirst } from "./barrel.ts"',
        'import "./after.ts"',
        'console.log(localFirst, localSecond)',
      ].join('\n'),
    )
    await write(
      dir,
      'app/barrel.ts',
      ['export { first } from "./first.ts"', 'export { second } from "./second.ts"'].join('\n'),
    )
    await write(dir, 'app/first.ts', 'globalThis.order = ["first"]\nexport const first = 1')
    await write(dir, 'app/second.ts', 'globalThis.order.push("second")\nexport const second = 2')
    await write(dir, 'app/before.ts', 'globalThis.before = true')
    await write(dir, 'app/between.ts', 'globalThis.between = true')
    await write(dir, 'app/after.ts', 'globalThis.after = true')
    let assetServer = createTestServer(dir)

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    let beforeImport = getLineAndColumn(body, './before.ts')
    let firstImport = getLineAndColumn(body, '/assets/app/first.ts')
    let secondImport = getLineAndColumn(body, '/assets/app/second.ts')
    let betweenImport = getLineAndColumn(body, './between.ts')
    let afterImport = getLineAndColumn(body, './after.ts')
    assert.ok(beforeImport.line < firstImport.line)
    assert.ok(firstImport.line < secondImport.line)
    assert.ok(secondImport.line < betweenImport.line)
    assert.ok(betweenImport.line < afterImport.line)
    assert.match(body, /import "\/assets\/app\/first\.ts";/)
    assert.match(body, /import \{ first as localFirst \} from "\/assets\/app\/first\.ts"/)
    assert.match(body, /import \{ second as localSecond \} from "\/assets\/app\/second\.ts"/)
    assert.doesNotMatch(body, /barrel/)
    assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
      '/assets/app/entry.ts',
      '/assets/app/before.ts',
      '/assets/app/first.ts',
      '/assets/app/second.ts',
      '/assets/app/between.ts',
      '/assets/app/after.ts',
    ])
  })

  it('keeps repeated imports in place through nested and renamed re-exports', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import { second as localSecond } from "./outer.ts"',
        'import { first as localFirst } from "./outer.ts"',
        'import { third as localThird } from "./outer.ts"',
        'console.log(localFirst, localSecond, localThird)',
      ].join('\n'),
    )
    await write(
      dir,
      'app/outer.ts',
      [
        'export { nestedFirst as first, nestedThird as third } from "./first-barrel.ts"',
        'export { nestedSecond as second } from "./second-barrel.ts"',
      ].join('\n'),
    )
    await write(
      dir,
      'app/first-barrel.ts',
      [
        'import { rawFirst as localFirst, rawThird as localThird } from "./values.ts"',
        'export { localFirst as nestedFirst, localThird as nestedThird }',
      ].join('\n'),
    )
    await write(
      dir,
      'app/second-barrel.ts',
      'export { rawSecond as nestedSecond } from "./second.ts"',
    )
    await write(dir, 'app/values.ts', 'export const rawFirst = 1\nexport const rawThird = 3')
    await write(dir, 'app/second.ts', 'export const rawSecond = 2')
    let assetServer = createTestServer(dir)

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    assert.ok(
      getLineAndColumn(body, '/assets/app/values.ts').line <
        getLineAndColumn(body, '/assets/app/second.ts').line,
    )
    assert.match(body, /import \{ rawFirst as localFirst \} from "\/assets\/app\/values\.ts"/)
    assert.match(body, /import \{ rawThird as localThird \} from "\/assets\/app\/values\.ts"/)
    assert.match(body, /import \{ rawSecond as localSecond \} from "\/assets\/app\/second\.ts"/)
    assert.doesNotMatch(body, /(?:outer|barrel)\.ts/)
    assert.deepEqual(await assetServer.getPreloads('app/entry.ts'), [
      '/assets/app/entry.ts',
      '/assets/app/values.ts',
      '/assets/app/second.ts',
    ])
  })

  it('groups different specifiers that resolve to the same barrel file', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import { second } from "./nested/../barrel.ts"',
        'import { first } from "./barrel.ts"',
        'console.log(first, second)',
      ].join('\n'),
    )
    await write(
      dir,
      'app/barrel.ts',
      ['export { first } from "./first.ts"', 'export { second } from "./second.ts"'].join('\n'),
    )
    await write(dir, 'app/first.ts', 'export const first = 1')
    await write(dir, 'app/second.ts', 'export const second = 2')
    let assetServer = createTestServer(dir)

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    assert.ok(
      getLineAndColumn(body, '/assets/app/first.ts').line <
        getLineAndColumn(body, '/assets/app/second.ts').line,
    )
    assert.doesNotMatch(body, /barrel/)
  })

  it('leaves all requests to a barrel file unchanged when one is unsupported', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import * as namespace from "./barrel.ts"',
        'import { value } from "./barrel.ts"',
        'console.log(value, namespace)',
      ].join('\n'),
    )
    await write(dir, 'app/barrel.ts', 'export { value } from "./value.ts"')
    await write(dir, 'app/value.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    assert.equal(body.match(/from "\.\/barrel\.ts"/g)?.length, 2)
    assert.doesNotMatch(body, /from "\/assets\/app\/value\.ts"/)
  })

  it('leaves imports with attributes unchanged', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import { value as attributedValue } from "./barrel.ts" with { type: "javascript" }',
        'import { value } from "./barrel.ts"',
        'console.log(value, attributedValue)',
      ].join('\n'),
    )
    await write(dir, 'app/barrel.ts', 'export { value } from "./value.ts"')
    await write(dir, 'app/value.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    assert.equal(body.match(/from "\.\/barrel\.ts"/g)?.length, 2)
    assert.match(body, /from "\.\/barrel\.ts" with \{ type: "javascript" \}/)
    assert.doesNotMatch(body, /from "\/assets\/app\/value\.ts"/)
  })

  it('leaves named re-exports with attributes unchanged', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(dir, 'app/entry.ts', 'import { value } from "./barrel.ts"\nconsole.log(value)')
    await write(
      dir,
      'app/barrel.ts',
      'export { value } from "./value.ts" with { type: "javascript" }',
    )
    await write(dir, 'app/value.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    assert.match(body, /from "\.\/barrel\.ts"/)
    assert.doesNotMatch(body, /from "\/assets\/app\/value\.ts"/)
  })

  it('leaves star re-exports with attributes unchanged', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(dir, 'app/entry.ts', 'import { value } from "./barrel.ts"\nconsole.log(value)')
    await write(dir, 'app/barrel.ts', 'export * from "./value.ts" with { type: "javascript" }')
    await write(dir, 'app/value.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

    assert.match(body, /from "\.\/barrel\.ts"/)
    assert.doesNotMatch(body, /from "\/assets\/app\/value\.ts"/)
  })

  it('optimizes static barrel file imports independently from dynamic imports', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import { value } from "./barrel.ts"',
        'export const load = () => import("./barrel.ts")',
        'console.log(value)',
      ].join('\n'),
    )
    await write(dir, 'app/barrel.ts', 'export { value } from "./value.ts"')
    await write(dir, 'app/value.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    let entry = await assetServer.getScriptEntry('app/entry.ts')
    let body = await (await get(assetServer, entry.href))!.text()

    assert.match(body, /import \{ value \} from "\/assets\/app\/value\.ts"/)
    assert.match(body, /import\("\.\/barrel\.ts"\)/)
    assert.deepEqual(entry.preloads, ['/assets/app/entry.ts', '/assets/app/value.ts'])
  })

  it('keeps source maps aligned when repeated imports are reordered and split', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    let sourceText = [
      'import { second as localSecond } from "./barrel.ts"',
      'import { first } from "./barrel.ts"',
      'export function value() {',
      '  return first + localSecond',
      '}',
    ].join('\n')
    await write(dir, 'app/entry.ts', sourceText)
    await write(
      dir,
      'app/barrel.ts',
      [
        'export { middleFirst as first } from "./middle.ts"',
        'export { rawSecond as second } from "./second.ts"',
      ].join('\n'),
    )
    await write(dir, 'app/middle.ts', 'export { rawFirst as middleFirst } from "./first.ts"')
    await write(dir, 'app/first.ts', 'export const rawFirst = 1')
    await write(dir, 'app/second.ts', 'export const rawSecond = 2')
    let assetServer = createTestServer(dir, {
      scripts: { loaders: [createPrependModuleLoader('// transformed\n')] },
      sourceMaps: 'external',
    })

    let { compiledCode, sourceMap } = await getCompiledCodeAndSourceMap(assetServer, 'app/entry.ts')
    let consumer = new SourceMapConsumer(sourceMap)

    let generatedFirstOrderingImport = getLineAndColumn(
      compiledCode,
      'import "/assets/app/first.ts"',
    )
    let originalFirstOrderingImport = consumer.originalPositionFor(generatedFirstOrderingImport)
    assert.equal(originalFirstOrderingImport.line, 1)

    let generatedFirstImport = getLineAndColumn(compiledCode, 'rawFirst as first')
    let originalFirstImport = consumer.originalPositionFor(generatedFirstImport)
    let expectedFirstImport = getLineAndColumn(sourceText, 'first }')
    assert.equal(originalFirstImport.line, expectedFirstImport.line)
    assert.equal(originalFirstImport.column, expectedFirstImport.column)
    assert.equal(originalFirstImport.name, 'first')

    let generatedLocalFirst = getLineAndColumn(compiledCode, 'first } from "/assets/app/first.ts"')
    let originalLocalFirst = consumer.originalPositionFor(generatedLocalFirst)
    assert.equal(originalLocalFirst.line, expectedFirstImport.line)
    assert.equal(originalLocalFirst.column, expectedFirstImport.column)

    let generatedSecondImport = getLineAndColumn(
      compiledCode,
      'rawSecond as localSecond } from "/assets/app/second.ts"',
    )
    let originalSecondImport = consumer.originalPositionFor(generatedSecondImport)
    let expectedSecondImport = getLineAndColumn(sourceText, 'second as localSecond')
    assert.equal(originalSecondImport.line, expectedSecondImport.line)
    assert.equal(originalSecondImport.column, expectedSecondImport.column)

    let generatedLocalSecond = getLineAndColumn(compiledCode, 'localSecond }')
    let originalLocalSecond = consumer.originalPositionFor(generatedLocalSecond)
    let expectedLocalSecond = getLineAndColumn(sourceText, 'localSecond }')
    assert.equal(originalLocalSecond.line, expectedLocalSecond.line)
    assert.equal(originalLocalSecond.column, expectedLocalSecond.column)
    assert.equal(originalLocalSecond.name, 'localSecond')

    let generatedFirstUrl = getLineAndColumn(compiledCode, '/assets/app/first.ts')
    let originalFirstUrl = consumer.originalPositionFor(generatedFirstUrl)
    let expectedFirstUrl = getLineAndColumn(sourceText, '"./barrel.ts"')
    assert.equal(originalFirstUrl.line, expectedFirstUrl.line)
    assert.equal(originalFirstUrl.column, expectedFirstUrl.column)

    let generatedReturn = getLineAndColumn(compiledCode, 'return')
    let originalReturn = consumer.originalPositionFor(generatedReturn)
    let expectedReturn = getLineAndColumn(sourceText, 'return')
    assert.equal(originalReturn.line, expectedReturn.line)
    assert.equal(originalReturn.column, expectedReturn.column)
  })

  it('keeps rewritten import binding columns aligned through minification', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    let sourceText = [
      'import { value as localValue } from "./barrel.ts"',
      'console.log(localValue)',
    ].join('\n')
    await write(dir, 'app/entry.ts', sourceText)
    await write(dir, 'app/barrel.ts', 'export { rawValue as value } from "./value.ts"')
    await write(dir, 'app/value.ts', 'export const rawValue = 1')
    let assetServer = createTestServer(dir, {
      minify: true,
      sourceMaps: 'external',
    })

    let { compiledCode, sourceMap } = await getCompiledCodeAndSourceMap(assetServer, 'app/entry.ts')
    let consumer = new SourceMapConsumer(sourceMap)

    let generatedBinding = getLineAndColumn(compiledCode, 'rawValue')
    let originalBinding = consumer.originalPositionFor(generatedBinding)
    let expectedBinding = getLineAndColumn(sourceText, 'value as localValue')
    assert.equal(originalBinding.line, expectedBinding.line)
    assert.equal(originalBinding.column, expectedBinding.column)

    let generatedUrl = getLineAndColumn(compiledCode, '/assets/app/value.ts')
    let originalUrl = consumer.originalPositionFor(generatedUrl)
    let expectedUrl = getLineAndColumn(sourceText, '"./barrel.ts"')
    assert.equal(originalUrl.line, expectedUrl.line)
    assert.equal(originalUrl.column, expectedUrl.column)
  })

  it('leaves default and namespace imports through barrel files unchanged', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import value from "./barrel.ts"',
        'import * as values from "./barrel.ts"',
        'console.log(value, values)',
      ].join('\n'),
    )
    await write(
      dir,
      'app/barrel.ts',
      ['export { default } from "./value.ts"', 'export * from "./value.ts"'].join('\n'),
    )
    await write(dir, 'app/value.ts', 'export default 1\nexport const named = 2')
    let assetServer = createTestServer(dir)

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.equal(body.match(/from "\.\/barrel\.ts"/g)?.length, 2)
  })

  it('preserves barrel file requests for ambiguous star exports while honoring explicit exports', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import { value as ambiguous } from "./ambiguous.ts"',
        'import { value as explicit } from "./explicit.ts"',
        'console.log(ambiguous, explicit)',
      ].join('\n'),
    )
    await write(
      dir,
      'app/ambiguous.ts',
      ['export * from "./first.ts"', 'export * from "./second.ts"'].join('\n'),
    )
    await write(
      dir,
      'app/explicit.ts',
      [
        'export * from "./first.ts"',
        'export * from "./second.ts"',
        'export { value } from "./first.ts"',
      ].join('\n'),
    )
    await write(dir, 'app/first.ts', 'export const value = 1')
    await write(dir, 'app/second.ts', 'export const value = 2')
    let assetServer = createTestServer(dir)

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.match(body, /import \{ value as ambiguous \} from "\.\/ambiguous\.ts"/)
    assert.match(body, /import \{ value as explicit \} from "\/assets\/app\/first\.ts"/)
  })

  it('leaves cyclic re-export chains unchanged', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(dir, 'app/entry.ts', 'import { first } from "./outer.ts"\nconsole.log(first)')
    await write(dir, 'app/outer.ts', 'export * from "./barrel.ts"')
    await write(
      dir,
      'app/barrel.ts',
      ['export { first } from "./first.ts"', 'export { second } from "./second.ts"'].join('\n'),
    )
    await write(
      dir,
      'app/first.ts',
      'import { second } from "./barrel.ts"\nexport const first = second',
    )
    await write(dir, 'app/second.ts', 'export const second = 2')
    let assetServer = createTestServer(dir)

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.match(body, /from "\.\/outer\.ts"/)
  })

  it('uses resolved URLs when a re-exported package is not importable from the original module', async () => {
    await writeJson(dir, 'app/node_modules/public-pkg/package.json', {
      name: 'public-pkg',
      sideEffects: false,
      type: 'module',
      exports: './index.ts',
      dependencies: { 'nested-pkg': '1.0.0' },
    })
    await write(dir, 'app/node_modules/public-pkg/index.ts', 'export * from "nested-pkg"')
    await writeJson(dir, 'app/node_modules/public-pkg/node_modules/nested-pkg/package.json', {
      name: 'nested-pkg',
      sideEffects: false,
      type: 'module',
      exports: './index.ts',
    })
    await write(
      dir,
      'app/node_modules/public-pkg/node_modules/nested-pkg/index.ts',
      'export { value } from "./value.ts"',
    )
    await write(
      dir,
      'app/node_modules/public-pkg/node_modules/nested-pkg/value.ts',
      'export const value = 1',
    )
    await write(dir, 'app/entry.ts', 'import { value } from "public-pkg"\nconsole.log(value)')
    let assetServer = createTestServer(dir)

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.doesNotMatch(body, /from "nested-pkg"/)
    assert.match(
      body,
      /from "\/assets\/app\/node_modules\/public-pkg\/node_modules\/nested-pkg\/value\.ts"/,
    )
  })

  it('leaves a re-export chain unchanged without side-effect metadata', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/value.ts', 'export const value = 1')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\.\/barrel\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('leaves the original import unchanged when a barrel file branch has side effects', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: ['./unused.ts'] })
      await write(caseDir, 'app/entry.ts', 'import { value } from "./outer.ts"\nconsole.log(value)')
      await write(caseDir, 'app/outer.ts', 'export * from "./barrel.ts"')
      await write(
        caseDir,
        'app/barrel.ts',
        ['export { value } from "./value.ts"', 'export * from "./unused.ts"'].join('\n'),
      )
      await write(caseDir, 'app/value.ts', 'export const value = 1')
      await write(caseDir, 'app/unused.ts', 'globalThis.unusedLoaded = true')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\.\/outer\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('does not treat a dynamic dependency as a retained side-effectful branch', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: ['./effect.ts'] })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./barrel.ts"\nconsole.log(value)',
      )
      await write(
        caseDir,
        'app/barrel.ts',
        ['export { value } from "./value.ts"', 'export * from "./effect.ts"'].join('\n'),
      )
      await write(
        caseDir,
        'app/value.ts',
        'export const value = 1\nexport function loadEffect() { return import("./effect.ts") }',
      )
      await write(caseDir, 'app/effect.ts', 'globalThis.effectLoaded = true')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\.\/barrel\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('treats sideEffects metadata as authoritative after loaders run', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(dir, 'app/entry.ts', 'import { value } from "./barrel.ts"\nconsole.log(value)')
    await write(
      dir,
      'app/barrel.ts',
      ['export { value } from "./value.ts"', 'export * from "./unused.ts"'].join('\n'),
    )
    await write(dir, 'app/value.ts', 'export const value = 1')
    await write(dir, 'app/unused.ts', 'export const unused = 2')
    let assetServer = createTestServer(dir, {
      scripts: {
        loaders: [
          (url, context, nextLoad) => {
            let result = nextLoad(url, context)
            if (!url.endsWith('/unused.ts')) return result
            if (typeof result.source !== 'string') {
              throw new TypeError('Expected module loader source to be a string')
            }
            return { ...result, source: `console.log('loaded')\n${result.source}` }
          },
        ],
      },
    })

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    assert.match(await response.text(), /from "\/assets\/app\/value\.ts"/)
  })

  it('derives split import order after loaders run', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      'import { first, second } from "./barrel.ts"\nconsole.log(first, second)',
    )
    await write(
      dir,
      'app/barrel.ts',
      ['export { first } from "./first.ts"', 'export { second } from "./second.ts"'].join('\n'),
    )
    await write(dir, 'app/first.ts', 'export const first = 1')
    await write(dir, 'app/second.ts', 'export const second = 2')
    let assetServer = createTestServer(dir, {
      scripts: {
        loaders: [
          (url, context, nextLoad) => {
            let result = nextLoad(url, context)
            if (!url.endsWith('/barrel.ts')) return result
            return {
              ...result,
              source: [
                'export { second } from "./second.ts"',
                'export { first } from "./first.ts"',
              ].join('\n'),
            }
          },
        ],
      },
    })

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.ok(
      getLineAndColumn(body, '/assets/app/second.ts').line <
        getLineAndColumn(body, '/assets/app/first.ts').line,
    )
  })

  it('optimizes imports through barrel files that do not match sideEffects glob patterns', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: ['**/*.css'] })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/value.ts', 'export const value = 1')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\/assets\/app\/value\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('preserves requests for nested barrel files that match sideEffects glob patterns', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: ['**/barrel.ts'] })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./feature/barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/feature/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/feature/value.ts', 'export const value = 1')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\.\/feature\/barrel\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('matches basename-only sideEffects patterns at any depth', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: ['barrel.ts'] })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./feature/barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/feature/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/feature/value.ts', 'export const value = 1')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\.\/feature\/barrel\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('normalizes leading ./ in sideEffects patterns', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: ['./barrel.ts'] })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/value.ts', 'export const value = 1')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\.\/barrel\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('treats leading ./ sideEffects patterns as package-root-relative', async () => {
    let caseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'assets-test-'))
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: ['./barrel.ts'] })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./feature/barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/feature/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/feature/value.ts', 'export const value = 1')
      let assetServer = createTestServer(caseDir)

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\/assets\/app\/feature\/value\.ts"/)
      assert.doesNotMatch(body, /barrel/)
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('treats an empty sideEffects array as side-effect-free', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: [] })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/value.ts', 'export const value = 1')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\/assets\/app\/value\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('leaves a re-export chain unchanged when sideEffects is true', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: true })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/value.ts', 'export const value = 1')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\.\/barrel\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('leaves a re-export chain unchanged with invalid sideEffects metadata', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: 'false' })
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "./barrel.ts"\nconsole.log(value)',
      )
      await write(caseDir, 'app/barrel.ts', 'export { value } from "./value.ts"')
      await write(caseDir, 'app/value.ts', 'export const value = 1')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\.\/barrel\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('optimizes an independent barrel file import when another chain is effectful', async () => {
    let caseDir = await makeTmpDir()
    let assetServer = createTestServer(caseDir)
    try {
      await writeJson(caseDir, 'app/package.json', { sideEffects: ['**/unsafe-*.ts'] })
      await write(
        caseDir,
        'app/entry.ts',
        [
          'import { safe } from "./safe-barrel.ts"',
          'import { unsafe } from "./unsafe-barrel.ts"',
          'console.log(safe, unsafe)',
        ].join('\n'),
      )
      await write(caseDir, 'app/safe-barrel.ts', 'export { safe } from "./safe.ts"')
      await write(caseDir, 'app/safe.ts', 'export const safe = 1')
      await write(
        caseDir,
        'app/unsafe-barrel.ts',
        ['export { unsafe } from "./unsafe.ts"', 'export * from "./unsafe-effect.ts"'].join('\n'),
      )
      await write(caseDir, 'app/unsafe.ts', 'export const unsafe = 2')
      await write(caseDir, 'app/unsafe-effect.ts', 'globalThis.unsafeLoaded = true')

      let body = await (await getByFile(assetServer, 'app/entry.ts'))!.text()

      assert.match(body, /from "\/assets\/app\/safe\.ts"/)
      assert.match(body, /from "\.\/unsafe-barrel\.ts"/)
    } finally {
      await assetServer.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('updates fingerprints and graph metadata when barrel file requests are restored', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: true })
    await write(dir, 'app/entry.ts', 'import { value } from "./barrel.ts"\nconsole.log(value)')
    await write(dir, 'app/barrel.ts', 'export { value } from "./value.ts"')
    await write(dir, 'app/value.ts', 'export const value = 1')

    let preservedServer = createTestServer(dir, {
      fingerprint: true,
    })
    let preservedEntry = await preservedServer.getScriptEntry('app/entry.ts')
    let preservedResponse = await get(preservedServer, preservedEntry.href)
    assert.ok(preservedResponse)
    let preservedBody = await preservedResponse.text()

    await writeJson(dir, 'app/package.json', { sideEffects: false })
    let firstServer = createTestServer(dir, { fingerprint: true })
    let firstEntry = await firstServer.getScriptEntry('app/entry.ts')
    let firstResponse = await get(firstServer, firstEntry.href)
    assert.ok(firstResponse)
    let firstBody = await firstResponse.text()
    let firstTargetHref = firstEntry.importMap.imports['/assets/app/value.ts']

    assert.notEqual(firstEntry.href, preservedEntry.href)
    assert.equal(
      preservedEntry.href.match(/\.@([A-Za-z0-9_-]+)\.ts/)?.[1],
      await hashContent(preservedBody),
    )
    assert.equal(
      firstEntry.href.match(/\.@([A-Za-z0-9_-]+)\.ts/)?.[1],
      await hashContent(firstBody),
    )
    assert.match(preservedBody, /from "\.\/barrel\.ts"/)
    assert.match(firstBody, /from "\/assets\/app\/value\.ts"/)
    assert.match(
      preservedEntry.importMap.imports['/assets/app/barrel.ts'] ?? '',
      /\/assets\/app\/barrel\.@[A-Za-z0-9_-]+\.ts/,
    )
    assert.equal(firstEntry.importMap.imports['/assets/app/barrel.ts'], undefined)
    assert.equal(preservedEntry.preloads.length, 3)
    assert.equal(firstEntry.preloads.length, 2)
    assert.match(firstTargetHref ?? '', /\/assets\/app\/value\.@[A-Za-z0-9_-]+\.ts/)

    await write(dir, 'app/value.ts', 'export const value = 2')
    let secondServer = createTestServer(dir, { fingerprint: true })
    let secondHref = await secondServer.getHref('app/entry.ts')
    let secondImportMap = await secondServer.getImportMap('app/entry.ts')
    let secondTargetHref = secondImportMap.imports['/assets/app/value.ts']

    assert.equal(secondHref, firstEntry.href)
    assert.notEqual(secondTargetHref, firstTargetHref)
  })

  it('updates the importer fingerprint and preserves source maps when re-export order changes', async () => {
    await writeJson(dir, 'app/package.json', { sideEffects: false })
    await write(
      dir,
      'app/entry.ts',
      [
        'import { secondValue } from "./barrel.ts"',
        'import { first } from "./barrel.ts"',
        'console.log(first, secondValue)',
      ].join('\n'),
    )
    await write(
      dir,
      'app/barrel.ts',
      ['export { first } from "./first.ts"', 'export { secondValue } from "./second.ts"'].join(
        '\n',
      ),
    )
    await write(dir, 'app/first.ts', 'export const first = 1')
    await write(dir, 'app/second.ts', 'export const secondValue = 2')
    let options = {
      fingerprint: true,
      sourceMaps: 'external' as const,
    }

    let firstServer = createTestServer(dir, options)
    let firstEntry = await firstServer.getScriptEntry('app/entry.ts')
    let firstResponse = await get(firstServer, firstEntry.href)
    assert.ok(firstResponse)
    let firstBody = await firstResponse.text()
    let firstSourceMapHref = firstBody.match(/sourceMappingURL=([^\s]+)/)?.[1]
    assert.ok(firstSourceMapHref)

    await write(
      dir,
      'app/barrel.ts',
      ['export { secondValue } from "./second.ts"', 'export { first } from "./first.ts"'].join(
        '\n',
      ),
    )

    let secondServer = createTestServer(dir, options)
    let secondEntry = await secondServer.getScriptEntry('app/entry.ts')
    let secondResponse = await get(secondServer, secondEntry.href)
    assert.ok(secondResponse)
    let secondBody = await secondResponse.text()
    let secondSourceMapHref = secondBody.match(/sourceMappingURL=([^\s]+)/)?.[1]
    assert.ok(secondSourceMapHref)

    assert.notEqual(secondEntry.href, firstEntry.href)
    let secondSourceMapResponse = await get(secondServer, secondSourceMapHref)
    assert.ok(secondSourceMapResponse)
    let secondSourceMap = JSON.parse(await secondSourceMapResponse.text()) as RawSourceMap
    let consumer = new SourceMapConsumer(secondSourceMap)
    let generatedSecondImport = getLineAndColumn(secondBody, '/assets/app/second.ts')
    let originalSecondImport = consumer.originalPositionFor(generatedSecondImport)
    assert.equal(originalSecondImport.line, 1)
    assert.match(firstEntry.preloads[1] ?? '', /\/assets\/app\/first\.@.*\.ts/)
    assert.match(firstEntry.preloads[2] ?? '', /\/assets\/app\/second\.@.*\.ts/)
    assert.match(secondEntry.preloads[1] ?? '', /\/assets\/app\/second\.@.*\.ts/)
    assert.match(secondEntry.preloads[2] ?? '', /\/assets\/app\/first\.@.*\.ts/)
  })

  it('keeps cached source output stable until the server restarts', async () => {
    await write(dir, 'app/entry.ts', 'export const value = 1')
    let firstServer = createTestServer(dir)

    let firstResponse = await get(firstServer, '/assets/app/entry.ts')
    assert.ok(firstResponse)
    assert.match(await firstResponse.text(), /value = 1/)

    await write(dir, 'app/entry.ts', 'export const value = 2')

    let sameServer = await get(firstServer, '/assets/app/entry.ts')
    assert.ok(sameServer)
    assert.match(await sameServer.text(), /value = 1/)

    let secondServer = createTestServer(dir)
    let afterRestart = await get(secondServer, '/assets/app/entry.ts')
    assert.ok(afterRestart)
    assert.match(await afterRestart.text(), /value = 2/)
  })

  it('keeps cached importer output stable when dependency contents change', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.ts"\nexport const entry = true')
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    let assetServer = createTestServer(dir)

    let firstResponse = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(firstResponse)
    let firstBody = await firstResponse.text()
    let firstEtag = firstResponse.headers.get('ETag')
    assert.ok(firstEtag)

    await write(dir, 'app/dep.ts', 'export const dep = 2')

    let secondResponse = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(secondResponse)
    let secondBody = await secondResponse.text()
    let secondEtag = secondResponse.headers.get('ETag')

    assert.equal(secondBody, firstBody)
    assert.equal(secondEtag, firstEtag)
  })

  it('omits identity import map entries for stable script URLs', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.ts"\nexport const entry = true')
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    let assetServer = createTestServer(dir)

    let importMap = await assetServer.getImportMap('app/entry.ts')

    assert.deepEqual(importMap, { imports: {} })
  })

  it('keeps non-identity scoped import map entries for stable script URLs', async () => {
    await write(dir, 'app/entry.ts', 'import { value } from "pkg"\nexport const entry = value')
    await writeJson(dir, 'app/node_modules/pkg/package.json', {
      name: 'pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/node_modules/pkg/index.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    let importMap = await assetServer.getImportMap('app/entry.ts')

    assert.deepEqual(importMap.imports, {})
    assert.deepEqual(importMap.scopes, {
      '/assets/app/': {
        pkg: '/assets/app/node_modules/pkg/index.ts',
      },
    })
  })

  it('supports external source maps for fingerprinted request URLs', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.ts"\nexport const entry: number = 1')
    await write(dir, 'app/dep.ts', 'export const dep: number = 2')
    let assetServer = createTestServer(dir, {
      fingerprint: true,
      sourceMaps: 'external',
    })

    let entryResponse = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(entryResponse)
    let entryBody = await entryResponse.text()
    let entryHref = await assetServer.getHref('app/entry.ts')
    assert.equal(entryHref.match(/\.@([A-Za-z0-9_-]+)\.ts/)?.[1], await hashContent(entryBody))
    let entryMapMatch = entryBody.match(/\/assets\/app\/entry\.@([A-Za-z0-9_-]+)\.ts\.map/)
    assert.ok(entryMapMatch)

    let importMap = await assetServer.getImportMap('app/entry.ts')
    let depHref = importMap.imports['/assets/app/dep.ts']
    assert.ok(depHref)
    let depMatch = depHref.match(/\/assets\/app\/dep\.@([A-Za-z0-9_-]+)\.ts/)
    assert.ok(depMatch)

    let depResponse = await get(assetServer, depHref)
    assert.ok(depResponse)
    let depBody = await depResponse.text()
    let depMapMatch = depBody.match(/\/assets\/app\/dep\.@([A-Za-z0-9_-]+)\.ts\.map/)
    assert.ok(depMapMatch)

    let entryMap = await get(assetServer, `/assets/app/entry.@${entryMapMatch[1]}.ts.map`)
    let depMap = await get(assetServer, `/assets/app/dep.@${depMapMatch[1]}.ts.map`)
    assert.ok(entryMap && depMap)
    assert.equal(entryMap.status, 200)
    assert.equal(depMap.status, 200)
    assert.equal(entryMapMatch[1], await hashContent(await entryMap.text()))
  })

  it('supports external source maps after module loaders transform scripts', async () => {
    let source = 'let value: number = 1\nconsole.log(value)\n'
    await write(dir, 'app/entry.ts', source)
    let assetServer = createTestServer(dir, {
      scripts: {
        loaders: [createPrependModuleLoader('console.debug("loader")\n')],
      },
      sourceMaps: 'external',
    })
    try {
      let { compiledCode, sourceMap } = await getCompiledCodeAndSourceMap(
        assetServer,
        'app/entry.ts',
      )
      let consumer = new SourceMapConsumer(sourceMap)

      let generated = getLineAndColumn(compiledCode, 'console.log(value)')
      let original = consumer.originalPositionFor(generated)
      let expected = getLineAndColumn(source, 'console.log(value)')

      assert.equal(original.source, '/assets/app/entry.ts')
      assert.equal(original.line, expected.line)
      assert.equal(original.column, expected.column)
    } finally {
      await assetServer.close()
    }
  })

  it('accounts for injected HMR setup code in external source maps', async (t) => {
    let source = 'console.log("ASSETS_ONLY");\nif (import.meta.hot) import.meta.hot.accept();\n'
    await write(dir, 'app/entry.js', source)
    let assetServer = createWatchedTestServer(dir, {
      hmr: createTestBrowserHmrChannel,
      sourceMaps: 'external',
    })
    t.after(() => assetServer.close())

    let { compiledCode, sourceMap } = await getCompiledCodeAndSourceMap(assetServer, 'app/entry.js')
    let consumer = new SourceMapConsumer(sourceMap)
    let generated = getLineAndColumn(compiledCode, 'console.log')

    assert.equal(generated.line, 3)
    assert.deepEqual(consumer.originalPositionFor(generated), {
      source: '/assets/app/entry.js',
      line: 1,
      column: 0,
      name: null,
    })
    assert.deepEqual(sourceMap.sourcesContent, [source])
    assert.equal(consumer.originalPositionFor({ line: 1, column: 0 }).source, null)
    assert.equal(consumer.originalPositionFor({ line: 2, column: 0 }).source, null)
  })

  it('accounts for injected HMR setup code in inline source maps', async (t) => {
    let source = 'console.log("ASSETS_ONLY");\nif (import.meta.hot) import.meta.hot.accept();\n'
    await write(dir, 'app/entry.js', source)
    let assetServer = createWatchedTestServer(dir, {
      hmr: createTestBrowserHmrChannel,
      sourceMaps: 'inline',
    })
    t.after(() => assetServer.close())

    let response = await get(assetServer, '/assets/app/entry.js')
    assert.ok(response)
    let compiledCode = await response.text()
    let sourceMap = decodeInlineSourceMap(compiledCode) as RawSourceMap
    let consumer = new SourceMapConsumer(sourceMap)
    let generated = getLineAndColumn(compiledCode, 'console.log')

    assert.equal(generated.line, 3)
    assert.deepEqual(consumer.originalPositionFor(generated), {
      source: '/assets/app/entry.js',
      line: 1,
      column: 0,
      name: null,
    })
    assert.deepEqual(sourceMap.sourcesContent, [source])
    assert.equal(consumer.originalPositionFor({ line: 1, column: 0 }).source, null)
    assert.equal(consumer.originalPositionFor({ line: 2, column: 0 }).source, null)
  })

  it('accounts for injected HMR setup code in source maps with loaders and minification', async (t) => {
    let source = [
      'import { value } from "./dep.ts"',
      'console.log(value)',
      'if (import.meta.hot) import.meta.hot.accept()',
      '',
    ].join('\n')
    await write(dir, 'app/entry.ts', source)
    await write(dir, 'app/dep.ts', 'export let value: number = 1')
    let assetServer = createWatchedTestServer(dir, {
      hmr: createTestBrowserHmrChannel,
      minify: true,
      scripts: {
        loaders: [createPrependModuleLoader('console.debug("loader")\n')],
      },
      sourceMaps: 'external',
    })
    t.after(() => assetServer.close())

    let { compiledCode, sourceMap } = await getCompiledCodeAndSourceMap(assetServer, 'app/entry.ts')
    let consumer = new SourceMapConsumer(sourceMap)
    let original = consumer.originalPositionFor(getLineAndColumn(compiledCode, 'console.log'))
    let expected = getLineAndColumn(source, 'console.log')

    assert.equal(original.source, '/assets/app/entry.ts')
    assert.equal(original.line, expected.line)
    assert.equal(original.column, expected.column)
    assert.equal(
      consumer.originalPositionFor(getLineAndColumn(compiledCode, 'console.debug')).source,
      null,
    )
    assert.deepEqual(sourceMap.sourcesContent, [source])
  })

  it('accounts for injected HMR setup code in source maps after rewriting dependency accepts', async (t) => {
    let source = [
      'import { value } from "./dep.ts"',
      'console.log(value)',
      'if (import.meta.hot) import.meta.hot.accept("./dep.ts", () => {})',
      '',
    ].join('\n')
    await write(dir, 'app/entry.ts', source)
    await write(dir, 'app/dep.ts', 'export let value = 1')
    let assetServer = createWatchedTestServer(dir, {
      hmr: createTestBrowserHmrChannel,
      sourceMaps: 'external',
    })
    t.after(() => assetServer.close())

    let { compiledCode, sourceMap } = await getCompiledCodeAndSourceMap(assetServer, 'app/entry.ts')
    let consumer = new SourceMapConsumer(sourceMap)
    let original = consumer.originalPositionFor(getLineAndColumn(compiledCode, 'console.log'))
    let expected = getLineAndColumn(source, 'console.log')

    assert.match(compiledCode, /accept\("\/assets\/app\/dep\.ts"/)
    assert.equal(original.source, '/assets/app/entry.ts')
    assert.equal(original.line, expected.line)
    assert.equal(original.column, expected.column)
  })

  it('supports inline source maps with absolute source paths', async () => {
    let entryPath = await write(dir, 'app/entry.ts', 'export const entry: number = 1')
    let assetServer = createTestServer(dir, {
      sourceMaps: 'inline',
      sourceMapSourcePaths: 'absolute',
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    let body = await response.text()
    let sourceMapMatch = body.match(
      /sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)/,
    )
    assert.ok(sourceMapMatch)

    let sourceMap = JSON.parse(Buffer.from(sourceMapMatch[1], 'base64').toString('utf-8')) as {
      sources: string[]
    }
    let expectedSource = nodeFs
      .realpathSync(entryPath)
      .replace(/\\/g, '/')
      .replace(/^\/([A-Za-z]:\/)/, '$1')
    assert.deepEqual(sourceMap.sources, [expectedSource])
  })

  it('supports inline source maps after module loaders transform scripts', async () => {
    let source = 'let value: number = 1\nconsole.log(value)\n'
    await write(dir, 'app/entry.ts', source)
    let assetServer = createTestServer(dir, {
      scripts: {
        loaders: [createPrependModuleLoader('console.debug("loader")\n')],
      },
      sourceMaps: 'inline',
    })
    try {
      let response = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(response)
      let compiledCode = await response.text()
      let sourceMap = decodeInlineSourceMap(compiledCode) as RawSourceMap
      let consumer = new SourceMapConsumer(sourceMap)

      let generated = getLineAndColumn(compiledCode, 'console.log(value)')
      let original = consumer.originalPositionFor(generated)
      let expected = getLineAndColumn(source, 'console.log(value)')

      assert.equal(original.source, '/assets/app/entry.ts')
      assert.equal(original.line, expected.line)
      assert.equal(original.column, expected.column)
    } finally {
      await assetServer.close()
    }
  })

  it('applies top-level common compiler options to scripts', async () => {
    let entryPath = await write(
      dir,
      'app/entry.ts',
      'const data: { nested?: number } | null = { nested: 1 }\nexport let value = data?.nested ?? 0\n',
    )
    let assetServer = createTestServer(dir, {
      minify: true,
      sourceMapSourcePaths: 'absolute',
      sourceMaps: 'inline',
      target: {
        chrome: '79',
      },
    })

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()
    let sourceMap = decodeInlineSourceMap(body)
    let expectedSource = nodeFs
      .realpathSync(entryPath)
      .replace(/\\/g, '/')
      .replace(/^\/([A-Za-z]:\/)/, '$1')

    assert.deepEqual(sourceMap.sources, [expectedSource])
    assert.doesNotMatch(body, /\?\?|\?\./)
    assert.match(body, /void 0/)
  })

  it('updates source map mappings after import rewriting', async () => {
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    await write(dir, 'app/entry.ts', 'import "./dep.ts"; console.log(1)')
    let assetServer = createTestServer(dir, {
      fingerprint: true,
      sourceMaps: 'external',
      minify: true,
    })

    let entryResponse = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(entryResponse)
    let compiledCode = await entryResponse.text()

    let sourceMapHref = compiledCode.match(/sourceMappingURL=([^\s]+)/)?.[1]
    assert.ok(sourceMapHref)
    let sourceMapResponse = await get(assetServer, sourceMapHref)
    assert.ok(sourceMapResponse)
    let sourceMap = JSON.parse(await sourceMapResponse.text()) as RawSourceMap
    let consumer = new SourceMapConsumer(sourceMap)
    let generated = getLineAndColumn(compiledCode, 'console')
    let original = consumer.originalPositionFor(generated)

    assert.equal(original.line, 1)
    assert.equal(original.column, 19)
  })

  it('preserves quoted dynamic import specifiers with import maps', async () => {
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    await write(
      dir,
      'app/entry.ts',
      'export let load = () => import("./dep.ts").then((mod) => mod.dep)',
    )
    let assetServer = createTestServer(dir, { fingerprint: true })

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.match(body, /import\("\.\/dep\.ts"\)/)
  })

  it('preserves static template-literal dynamic imports with import maps', async () => {
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    await write(
      dir,
      'app/entry.ts',
      'export let load = () => import(`./dep.ts`).then((mod) => mod.dep)',
    )
    let assetServer = createTestServer(dir, { fingerprint: true })

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.match(body, /import\((["`])\.\/dep\.ts\1\)/)
  })

  it('includes statically analyzable dynamic import graphs in the entry import map', async () => {
    await write(
      dir,
      'app/features/lazy.ts',
      'import { value } from "dynamic-pkg"\nexport const lazy = value',
    )
    await write(
      dir,
      'app/entry.ts',
      'export let load = () => import("./features/lazy.ts").then((mod) => mod.lazy)',
    )
    await writeJson(dir, 'app/node_modules/dynamic-pkg/package.json', {
      name: 'dynamic-pkg',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/node_modules/dynamic-pkg/index.ts', 'export const value = 1')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let importMap = await assetServer.getImportMap('app/entry.ts')

    assert.match(
      importMap.imports['/assets/app/features/lazy.ts'] ?? '',
      /\/assets\/app\/features\/lazy\.@.*\.ts/,
    )
    assert.match(
      importMap.scopes?.['/assets/app/']?.['dynamic-pkg'] ?? '',
      /\/assets\/app\/node_modules\/dynamic-pkg\/index\.@.*\.ts/,
    )
  })

  it('excludes statically analyzable dynamic import graphs from entry preloads', async () => {
    await write(
      dir,
      'app/features/lazy.ts',
      'import { value } from "./dep.ts"\nexport const lazy = value',
    )
    await write(dir, 'app/features/dep.ts', 'export const value = 1')
    await write(dir, 'app/static.ts', 'import { value } from "./static-dep.ts"\nexport { value }')
    await write(dir, 'app/static-dep.ts', 'export const value = 2')
    await write(
      dir,
      'app/entry.ts',
      'import "./static.ts"\nexport let load = () => import("./features/lazy.ts").then((mod) => mod.lazy)',
    )
    let assetServer = createTestServer(dir, { fingerprint: true })

    let preloads = await assetServer.getPreloads('app/entry.ts')

    assert.match(preloads[0] ?? '', /\/assets\/app\/entry\.@.*\.ts/)
    assert.match(preloads[1] ?? '', /\/assets\/app\/static\.@.*\.ts/)
    assert.match(preloads[2] ?? '', /\/assets\/app\/static-dep\.@.*\.ts/)
    assert.equal(preloads.length, 3)
  })

  it('maps re-exported package specifiers', async () => {
    await writeJson(dir, 'app/node_modules/@remix-run/__example/package.json', {
      name: '@remix-run/__example',
      type: 'module',
      exports: './index.ts',
    })
    await write(dir, 'app/node_modules/@remix-run/__example/index.ts', 'export const value = 1')
    await write(dir, 'app/bridge.ts', 'export * from "@remix-run/__example"')
    let assetServer = createTestServer(dir)

    let response = await getByFile(assetServer, 'app/bridge.ts')
    assert.ok(response)
    let body = await response.text()
    let importMap = await assetServer.getImportMap('app/bridge.ts')

    assert.match(body, /export \* from "@remix-run\/__example"/)
    assert.match(
      importMap.scopes?.['/assets/app/']?.['@remix-run/__example'] ?? '',
      /\/assets\/app\/node_modules\/%40remix-run\/__example\/index\.ts/,
    )
  })

  it('leaves non-static dynamic imports unchanged', async () => {
    await write(
      dir,
      'app/entry.ts',
      [
        'export let loadVar = (specifier) => import(specifier)',
        'export let loadTemplate = (name) => import(`./${name}.ts`).then((mod) => mod.value)',
        'export let loadConcat = (fileName) => import("./" + fileName).then((mod) => mod.value)',
      ].join('\n'),
    )
    let assetServer = createTestServer(dir, { fingerprint: true })

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.match(body, /import\(specifier\)/)
    assert.match(body, /import\(`\.\/\$\{name\}\.ts`\)/)
    assert.match(body, /import\("\.\/" \+ fileName\)/)
  })

  it('keeps source map mappings for dynamic imports with import maps', async () => {
    await write(dir, 'app/dep.ts', 'export const dep = 1')
    await write(
      dir,
      'app/entry.ts',
      'export let load = () => import("./dep.ts").then((mod) => mod.dep)',
    )
    let assetServer = createTestServer(dir, {
      fingerprint: true,
      sourceMaps: 'external',
    })

    let entryResponse = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(entryResponse)
    let compiledCode = await entryResponse.text()

    let sourceMapHref = compiledCode.match(/sourceMappingURL=([^\s]+)/)?.[1]
    assert.ok(sourceMapHref)
    let sourceMapResponse = await get(assetServer, sourceMapHref)
    assert.ok(sourceMapResponse)
    let sourceMap = JSON.parse(await sourceMapResponse.text()) as RawSourceMap
    let consumer = new SourceMapConsumer(sourceMap)

    let generatedImport = getLineAndColumn(compiledCode, './dep.ts')
    let originalImport = consumer.originalPositionFor(generatedImport)
    assert.equal(originalImport.line, 1)
    assert.equal(originalImport.column, 31)

    let generatedThen = getLineAndColumn(compiledCode, 'then')
    let originalThen = consumer.originalPositionFor(generatedThen)
    assert.equal(originalThen.line, 1)
    assert.equal(originalThen.column, 43)
  })

  it('keeps source map mappings character-accurate with minify enabled', async () => {
    await assertCharacterAccurateImportRewriteSourceMap(dir)
  })

  it('supports HEAD requests for source map URLs', async () => {
    await write(dir, 'app/entry.ts', 'export const entry: number = 1')
    let assetServer = createTestServer(dir, {
      sourceMaps: 'external',
    })

    let response = await head(assetServer, '/assets/app/entry.ts.map')
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), '')
    assert.equal(response.headers.get('Content-Type'), 'application/json; charset=utf-8')
  })

  it('leaves configured external imports unchanged', async () => {
    await write(
      dir,
      'app/entry.ts',
      'import { css } from "@remix-run/component"\nexport const button = css({ color: "red" })',
    )
    let assetServer = createTestServer(dir, {
      scripts: {
        external: ['@remix-run/component'],
      },
    })

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()
    assert.match(body, /from "@remix-run\/component"/)
  })

  it('leaves data and http(s) URL imports unchanged', async () => {
    await write(
      dir,
      'app/entry.ts',
      [
        'import "data:text/javascript,export default 1"',
        'import "http://example.com/script.js"',
        'import "https://example.com/script.js"',
        'export const entry = true',
      ].join('\n'),
    )
    let assetServer = createTestServer(dir, { fingerprint: true })

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.match(body, /import "data:text\/javascript,export default 1"/)
    assert.match(body, /import "http:\/\/example\.com\/script\.js"/)
    assert.match(body, /import "https:\/\/example\.com\/script\.js"/)
  })

  it('uses canonical realpaths for module identity when imports go through symlinks', async () => {
    await write(dir, 'app/shared/value.ts', 'export const value = true')
    await fs.mkdir(path.join(dir, 'app/alias'), { recursive: true })
    await fs.rm(path.join(dir, 'app/alias/value.ts'), { force: true })
    await fs.symlink(path.join(dir, 'app/shared/value.ts'), path.join(dir, 'app/alias/value.ts'))
    await write(dir, 'app/entry.ts', 'import { value } from "./alias/value.ts"\nexport { value }')

    let assetServer = createTestServer(dir, { fingerprint: true })

    let response = await getByFile(assetServer, 'app/entry.ts')
    assert.ok(response)
    let body = await response.text()
    let importMap = await assetServer.getImportMap('app/entry.ts')
    assert.ok(body.includes('./alias/value.ts'))
    assert.ok(!body.includes('/assets/app/shared/value.ts'))
    assert.match(
      importMap.imports['/assets/app/shared/value.ts'] ?? '',
      /\/assets\/app\/shared\/value\.@/,
    )
    assert.match(
      importMap.imports['/assets/app/alias/value.ts'] ?? '',
      /\/assets\/app\/shared\/value\.@/,
    )
  })

  it('uses one canonical URL when app and package imports resolve to the same pnpm package', async () => {
    let caseDir = await makeTmpDir()
    try {
      let uiStorePath = path.join(
        caseDir,
        'app/node_modules/.pnpm/@remix-run+component@1.0.0/node_modules/@remix-run/component',
      )
      await writeJson(
        caseDir,
        'app/node_modules/.pnpm/remix@1.0.0/node_modules/remix/package.json',
        {
          dependencies: {
            '@remix-run/component': '1.0.0',
          },
          name: 'remix',
          type: 'module',
          exports: {
            './component': './dist/component.js',
          },
        },
      )
      await write(
        caseDir,
        'app/node_modules/.pnpm/remix@1.0.0/node_modules/remix/dist/component.js',
        'import { ui } from "@remix-run/component"\nexport { ui }',
      )
      await writeJson(
        caseDir,
        'app/node_modules/.pnpm/@remix-run+component@1.0.0/node_modules/@remix-run/component/package.json',
        {
          name: '@remix-run/component',
          type: 'module',
          exports: {
            '.': './dist/index.js',
          },
        },
      )
      await write(
        caseDir,
        'app/node_modules/.pnpm/@remix-run+component@1.0.0/node_modules/@remix-run/component/dist/index.js',
        'export const ui = true',
      )
      await symlinkDirectory(
        path.join(caseDir, 'app/node_modules/.pnpm/remix@1.0.0/node_modules/remix'),
        path.join(caseDir, 'app/node_modules/remix'),
      )
      await symlinkDirectory(
        uiStorePath,
        path.join(caseDir, 'app/node_modules/@remix-run/component'),
      )
      await symlinkDirectory(
        uiStorePath,
        path.join(caseDir, 'app/node_modules/.pnpm/remix@1.0.0/node_modules/@remix-run/component'),
      )
      await write(
        caseDir,
        'app/entry.ts',
        [
          'import { ui as appUi } from "@remix-run/component"',
          'import { ui as packageUi } from "remix/component"',
          'export const values = [appUi, packageUi]',
        ].join('\n'),
      )

      let assetServer = createTestServer(caseDir)
      try {
        let importMap = await assetServer.getImportMap('app/entry.ts')
        let uiUrls = [
          importMap.scopes?.['/assets/app/']?.['@remix-run/component'],
          importMap.scopes?.[
            '/assets/app/node_modules/.pnpm/remix@1.0.0/node_modules/remix/dist/'
          ]?.['@remix-run/component'],
        ].filter((url): url is string => url != null)

        let expectedUiUrls = [
          '/assets/app/node_modules/.pnpm/%40remix-run%2Bcomponent%401.0.0/node_modules/%40remix-run/component/dist/index.js',
        ]
        assert.deepEqual(uiUrls, expectedUiUrls)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('getHref returns fingerprinted URLs for served script files when fingerprinting is enabled', async () => {
    await write(dir, 'app/entry.ts', 'export const entry = true')
    let assetServer = createTestServer(dir, { fingerprint: true })
    let entryUrl = new URL(`file://${path.join(dir, 'app/entry.ts')}`)
    entryUrl.searchParams.set('tsx-namespace', '123')

    assert.match(
      await assetServer.getHref('app/entry.ts'),
      /\/assets\/app\/entry\.@[A-Za-z0-9_-]+\.ts/,
    )
    assert.match(
      await assetServer.getHref(path.join(dir, 'app/entry.ts')),
      /\/assets\/app\/entry\.@[A-Za-z0-9_-]+\.ts/,
    )
    assert.match(
      await assetServer.getHref(new URL(`file://${path.join(dir, 'app/entry.ts')}`).href),
      /\/assets\/app\/entry\.@[A-Za-z0-9_-]+\.ts/,
    )
    assert.match(
      await assetServer.getHref(entryUrl.href),
      /\/assets\/app\/entry\.@[A-Za-z0-9_-]+\.ts/,
    )
  })

  it('getPreloads is file-oriented and returns the fingerprinted root href first', async () => {
    await write(dir, 'app/entry.ts', 'import "./a.ts"\nimport "./b.ts"\nexport const entry = true')
    await write(dir, 'app/a.ts', 'import "./c.ts"\nexport const a = true')
    await write(dir, 'app/b.ts', 'export const b = true')
    await write(dir, 'app/c.ts', 'export const c = true')

    let assetServer = createTestServer(dir, { fingerprint: true })

    let urls = await assetServer.getPreloads('app/entry.ts')
    assert.match(urls[0] ?? '', /\/assets\/app\/entry\.@[A-Za-z0-9_-]+\.ts/)
    assert.match(urls[1], /\/assets\/app\/a\.@[A-Za-z0-9_-]+\.ts/)
    assert.match(urls[2], /\/assets\/app\/b\.@[A-Za-z0-9_-]+\.ts/)
    assert.match(urls[3], /\/assets\/app\/c\.@[A-Za-z0-9_-]+\.ts/)
  })

  it('getPreloads accepts arbitrary file roots', async () => {
    await write(dir, 'app/entry.ts', 'import "./a.ts"\nexport const entry = true')
    await write(dir, 'app/a.ts', 'import "./b.ts"\nexport const a = true')
    await write(dir, 'app/b.ts', 'export const b = true')

    let assetServer = createTestServer(dir, { fingerprint: true })

    let urls = await assetServer.getPreloads('app/a.ts')
    assert.match(urls[0] ?? '', /\/assets\/app\/a\.@[A-Za-z0-9_-]+\.ts/)
    assert.match(urls[1], /\/assets\/app\/b\.@[A-Za-z0-9_-]+\.ts/)
  })

  it('getPreloads accepts multiple file paths and dedupes shared dependencies', async () => {
    await write(dir, 'app/a.ts', 'import "./shared.ts"\nexport const a = true')
    await write(dir, 'app/b.ts', 'import "./shared.ts"\nexport const b = true')
    await write(dir, 'app/shared.ts', 'export const shared = true')

    let assetServer = createTestServer(dir, { fingerprint: true })

    let urls = await assetServer.getPreloads(['app/a.ts', 'app/b.ts'])
    assert.match(urls[0] ?? '', /\/assets\/app\/a\.@[A-Za-z0-9_-]+\.ts/)
    assert.match(urls[1] ?? '', /\/assets\/app\/b\.@[A-Za-z0-9_-]+\.ts/)
    assert.equal(
      urls.filter((url) => /\/assets\/app\/shared\.@[A-Za-z0-9_-]+\.ts/.test(url)).length,
      1,
    )
    assert.match(urls[2] ?? '', /\/assets\/app\/shared\.@[A-Za-z0-9_-]+\.ts/)
  })

  it('getPreloads stays shallowest-first across multiple roots', async () => {
    await write(dir, 'app/a.ts', 'import "./a-1.ts"\nexport const a = true')
    await write(dir, 'app/b.ts', 'import "./b-1.ts"\nexport const b = true')
    await write(dir, 'app/c.ts', 'import "./c-1.ts"\nexport const c = true')
    await write(dir, 'app/a-1.ts', 'import "./a-2.ts"\nexport const a1 = true')
    await write(dir, 'app/b-1.ts', 'import "./b-2.ts"\nexport const b1 = true')
    await write(dir, 'app/c-1.ts', 'import "./c-2.ts"\nexport const c1 = true')
    await write(dir, 'app/a-2.ts', 'export const a2 = true')
    await write(dir, 'app/b-2.ts', 'export const b2 = true')
    await write(dir, 'app/c-2.ts', 'export const c2 = true')

    let assetServer = createTestServer(dir, { fingerprint: true })

    let urls = await assetServer.getPreloads(['app/a.ts', 'app/b.ts', 'app/c.ts'])

    assert.deepEqual(
      urls.map((url) => url.replace(/\.@[A-Za-z0-9_-]+(?=\.)/, '')),
      [
        '/assets/app/a.ts',
        '/assets/app/b.ts',
        '/assets/app/c.ts',
        '/assets/app/a-1.ts',
        '/assets/app/b-1.ts',
        '/assets/app/c-1.ts',
        '/assets/app/a-2.ts',
        '/assets/app/b-2.ts',
        '/assets/app/c-2.ts',
      ],
    )
  })

  it('getPreloads returns file asset roots as direct hrefs', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')

    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
      },
      fingerprint: true,
    })

    let urls = await assetServer.getPreloads('app/images/logo.svg')
    assert.equal(urls.length, 1)
    assert.match(urls[0] ?? '', /\/assets\/app\/images\/logo\.@[A-Za-z0-9_-]+\.svg/)
  })

  it('getPreloads stays shallowest-first across mixed asset roots', async () => {
    await write(dir, 'app/a.ts', 'import "./a-1.ts"\nexport const a = true')
    await write(dir, 'app/a-1.ts', 'import "./shared.ts"\nexport const a1 = true')
    await write(dir, 'app/b.ts', 'import "./b-1.ts"\nexport const b = true')
    await write(dir, 'app/b-1.ts', 'import "./shared.ts"\nexport const b1 = true')
    await write(
      dir,
      'app/styles/app.css',
      '@import "./reset.css";\n@import "./shared.css";\nbody { color: black; }\n',
    )
    await write(dir, 'app/styles/reset.css', '@import "./shared.css";\nbody { color: red; }\n')
    await write(dir, 'app/styles/shared.css', 'body { color: purple; }\n')
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    await write(dir, 'app/shared.ts', 'export const shared = true')

    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
      },
      fingerprint: true,
    })

    let urls = await assetServer.getPreloads([
      'app/a.ts',
      'app/styles/app.css',
      'app/images/logo.svg',
      'app/b.ts',
    ])

    assert.deepEqual(
      urls.map((url) => url.replace(/\.@[A-Za-z0-9_-]+(?=\.)/, '')),
      [
        '/assets/app/a.ts',
        '/assets/app/b.ts',
        '/assets/app/styles/app.css',
        '/assets/app/images/logo.svg',
        '/assets/app/a-1.ts',
        '/assets/app/b-1.ts',
        '/assets/app/styles/reset.css',
        '/assets/app/styles/shared.css',
        '/assets/app/shared.ts',
      ],
    )
  })

  it('getPreloads rejects script request URLs', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.ts"\nexport const entry = true')
    await write(dir, 'app/dep.ts', 'export const dep = 1')

    let assetServer = createTestServer(dir, { fingerprint: true })

    await assert.rejects(
      () => assetServer.getPreloads('/assets/app/dep.@abc123.ts'),
      /File not found:/,
    )
  })

  it('getPreloads rejects script request URLs in arrays', async () => {
    await write(dir, 'app/entry.ts', 'import "./dep.ts"\nexport const entry = true')
    await write(dir, 'app/dep.ts', 'export const dep = 1')

    let assetServer = createTestServer(dir, { fingerprint: true })

    await assert.rejects(
      () => assetServer.getPreloads(['app/entry.ts', '/assets/app/dep.@abc123.ts']),
      /File not found:/,
    )
  })

  it('getHref rejects modules outside configured mounts', async () => {
    await write(dir, 'other.ts', 'export const value = 1')
    let assetServer = createTestServer(dir)

    await assert.rejects(
      () => assetServer.getHref('other.ts'),
      /not allowed by the asset server access configuration/,
    )
  })

  it('getPreloads rejects denied modules', async () => {
    await write(dir, 'app/entry.ts', 'export const entry = true')
    let assetServer = createAssetServerForTest({
      allowFiles: ['app/**'],
      denyFiles: ['app/entry.ts'],
      rootDir: dir,
    })

    await assert.rejects(
      () => assetServer.getPreloads('app/entry.ts'),
      (error: unknown) => {
        assert.ok(isAssetServerCompilationError(error))
        assert.equal(error.code, 'FILE_NOT_ALLOWED')
        assert.match(error.message, /not allowed by the asset server access configuration/)
        return true
      },
    )
  })

  it('getPreloads uses jsxImportSource inherited through tsconfig extends', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'tsconfig.base.json', {
        compilerOptions: {
          jsx: 'react-jsx',
          jsxImportSource: '@remix-run/component',
        },
      })
      await writeJson(caseDir, 'tsconfig.json', {
        extends: './tsconfig.base.json',
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/component/jsx-runtime.ts',
        'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("fragment")',
      )
      await write(caseDir, 'app/entry.tsx', 'export let entry = <div />')

      let assetServer = createTestServer(caseDir, {
        fingerprint: true,
      })

      let urls = await assetServer.getPreloads('app/entry.tsx')
      assert.ok(urls.some((url) => url.includes('%40remix-run/component/jsx-runtime.@')))
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps cached tsconfig-driven transforms until the server restarts', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'tsconfig.base.json', {
        compilerOptions: {
          jsx: 'react-jsx',
          jsxImportSource: '@remix-run/component-a',
        },
      })
      await writeJson(caseDir, 'tsconfig.json', {
        extends: './tsconfig.base.json',
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/component-a/jsx-runtime.ts',
        'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("a")',
      )
      await write(
        caseDir,
        'app/node_modules/@remix-run/component-b/jsx-runtime.ts',
        'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("b")',
      )
      await write(caseDir, 'app/entry.tsx', 'export let entry = <section />')

      let firstServer = createTestServer(caseDir)

      let before = await firstServer.getPreloads('app/entry.tsx')
      assert.ok(before.some((url) => url.includes('%40remix-run/component-a/jsx-runtime.ts')))
      assert.ok(!before.some((url) => url.includes('%40remix-run/component-b/jsx-runtime.ts')))

      await writeJson(caseDir, 'tsconfig.base.json', {
        compilerOptions: {
          jsx: 'react-jsx',
          jsxImportSource: '@remix-run/component-b',
        },
      })

      let sameServer = await firstServer.getPreloads('app/entry.tsx')
      assert.ok(sameServer.some((url) => url.includes('%40remix-run/component-a/jsx-runtime.ts')))
      assert.ok(!sameServer.some((url) => url.includes('%40remix-run/component-b/jsx-runtime.ts')))

      let secondServer = createTestServer(caseDir)
      let afterRestart = await secondServer.getPreloads('app/entry.tsx')
      assert.ok(afterRestart.some((url) => url.includes('%40remix-run/component-b/jsx-runtime.ts')))
      assert.ok(
        !afterRestart.some((url) => url.includes('%40remix-run/component-a/jsx-runtime.ts')),
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps tsconfig-driven imports stable within a fingerprinted build', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'tsconfig.base.json', {
        compilerOptions: {
          jsx: 'react-jsx',
          jsxImportSource: '@remix-run/component-a',
        },
      })
      await writeJson(caseDir, 'tsconfig.json', {
        extends: './tsconfig.base.json',
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/component-a/jsx-runtime.ts',
        'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("a")',
      )
      await write(
        caseDir,
        'app/node_modules/@remix-run/component-b/jsx-runtime.ts',
        'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("b")',
      )
      await write(caseDir, 'app/entry.tsx', 'export let entry = <section />')

      let assetServer = createTestServer(caseDir, {
        fingerprint: true,
      })

      let before = await assetServer.getPreloads('app/entry.tsx')
      assert.ok(before.some((url) => url.includes('%40remix-run/component-a/jsx-runtime.@')))
      assert.ok(!before.some((url) => url.includes('%40remix-run/component-b/jsx-runtime.@')))

      await writeJson(caseDir, 'tsconfig.base.json', {
        compilerOptions: {
          jsx: 'react-jsx',
          jsxImportSource: '@remix-run/component-b',
        },
      })

      let after = await assetServer.getPreloads('app/entry.tsx')
      assert.ok(after.some((url) => url.includes('%40remix-run/component-a/jsx-runtime.@')))
      assert.ok(!after.some((url) => url.includes('%40remix-run/component-b/jsx-runtime.@')))
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up extensionless import resolution changes after restart', async () => {
    let caseDir = await makeTmpDir()
    try {
      await fs.mkdir(path.join(caseDir, 'app/dep'), { recursive: true })
      await write(caseDir, 'app/dep/index.js', 'export const dep = "js"')
      await write(caseDir, 'app/entry.ts', 'import "./dep"\nexport const entry = true')

      let firstServer = createTestServer(caseDir)

      let before = await get(firstServer, '/assets/app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/dep"/)
      await assertImportMapImport(
        firstServer,
        'app/entry.ts',
        '/assets/app/dep',
        /\/assets\/app\/dep\/index\.js/,
      )

      await fs.rm(path.join(caseDir, 'app/dep/index.js'))
      await write(caseDir, 'app/dep/index.ts', 'export const dep = "ts"')

      let secondServer = createTestServer(caseDir)
      let afterRestart = await get(secondServer, '/assets/app/entry.ts')
      assert.ok(afterRestart)
      let afterRestartBody = await afterRestart.text()
      assert.match(afterRestartBody, /"\.\/dep"/)
      await assertImportMapImport(
        secondServer,
        'app/entry.ts',
        '/assets/app/dep',
        /\/assets\/app\/dep\/index\.ts/,
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps cached extensionless import resolution stable until restart', async () => {
    let caseDir = await makeTmpDir()
    try {
      await fs.mkdir(path.join(caseDir, 'app/dep'), { recursive: true })
      await write(caseDir, 'app/dep/index.js', 'export const dep = "js"')
      await write(caseDir, 'app/entry.ts', 'import "./dep"\nexport const entry = true')

      let assetServer = createTestServer(caseDir)

      let before = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/dep"/)
      await assertImportMapImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/dep',
        /\/assets\/app\/dep\/index\.js/,
      )

      await fs.rm(path.join(caseDir, 'app/dep/index.js'))
      await write(caseDir, 'app/dep/index.ts', 'export const dep = "ts"')
      let after = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(after)
      let afterBody = await after.text()
      assert.match(afterBody, /"\.\/dep"/)
      await assertImportMapImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/dep',
        /\/assets\/app\/dep\/index\.js/,
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up source changes in watch mode without restarting', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        let firstResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /value = 1/)

        let entryPath = await write(caseDir, 'app/entry.ts', 'export const value = 2')
        await emitWatchEvent(assetServer, entryPath, 'change')

        let secondResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(secondResponse)
        let secondBody = await secondResponse.text()

        assert.match(secondBody, /value = 2/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up source changes in default watch mode without restarting', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let assetServer = createAssetServer({
        allowFiles: ['app/**'],
        basePath: '/assets',
        rootDir: caseDir,
      })

      try {
        let firstResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /value = 1/)

        let entryPath = await write(caseDir, 'app/entry.ts', 'export const value = 2')
        await emitWatchEvent(assetServer, entryPath, 'change')

        let secondResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(secondResponse)
        let secondBody = await secondResponse.text()

        assert.match(secondBody, /value = 2/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('serves the HMR client and injects import.meta.hot contexts', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(
        caseDir,
        'app/entry.ts',
        'if (import.meta.hot) {\n  import.meta.hot.accept()\n}\nexport const value = 1',
      )
      let assetServer = createWatchedTestServer(caseDir, {
        hmr: createTestBrowserHmrChannel,
      })

      try {
        let clientResponse = await get(assetServer, '/assets/__remix_hmr/client.js')
        assert.ok(clientResponse)
        assert.equal(clientResponse.status, 200)
        assert.match(await clientResponse.text(), /createHotContext/)

        let eventsResponse = await get(assetServer, '/assets/__remix_hmr/events')
        assert.equal(eventsResponse, null)

        let webKitHeaders = { 'User-Agent': 'AppleWebKit/605.1.15 Safari/605.1.15' }
        let entryResponse = await get(assetServer, '/assets/app/entry.ts', webKitHeaders)
        assert.ok(entryResponse)
        assert.equal(entryResponse.headers.get('Vary'), '*')
        let entryBody = await entryResponse.text()

        assert.match(entryBody, /from "\/assets\/__remix_hmr\/client\.js"/)
        assert.match(
          entryBody,
          /import\.meta\.hot = __remixCreateHotContext\("\/assets\/app\/entry\.ts"\)/,
        )

        let etag = entryResponse.headers.get('ETag')
        assert.ok(etag)
        let notModified = await get(assetServer, '/assets/app/entry.ts', {
          ...webKitHeaders,
          'If-None-Match': etag,
        })
        assert.ok(notModified)
        assert.equal(notModified.status, 304)
        assert.equal(notModified.headers.get('Vary'), '*')

        let chromeHeaders = { 'User-Agent': 'AppleWebKit/537.36 Chrome/153.0.0.0 Safari/537.36' }
        let chromeEntry = await get(assetServer, '/assets/app/entry.ts', chromeHeaders)
        assert.ok(chromeEntry)
        assert.equal(chromeEntry.status, 200)
        assert.equal(chromeEntry.headers.get('Vary'), 'User-Agent, Accept-Encoding')

        let chromeNotModified = await get(assetServer, '/assets/app/entry.ts', {
          ...chromeHeaders,
          'If-None-Match': etag,
        })
        assert.ok(chromeNotModified)
        assert.equal(chromeNotModified.status, 304)
        assert.equal(chromeNotModified.headers.get('Vary'), 'User-Agent, Accept-Encoding')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps ordinary script cache headers when the HMR channel factory opts out', async (t) => {
    await write(dir, 'app/entry.ts', 'export const value = 1')
    let assetServer = createWatchedTestServer(dir, { hmr: async () => undefined })
    t.after(() => assetServer.close())

    let response = await get(assetServer, '/assets/app/entry.ts', {
      'User-Agent': 'AppleWebKit/605.1.15 Safari/605.1.15',
    })
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-cache')
    assert.equal(response.headers.get('Vary'), null)
  })

  it('hot updates optimized barrel import graph changes while keeping CSS updates hot', async () => {
    let caseDir = await makeTmpDir()
    let handleFileEvents: BrowserHmrFileEventHandler | undefined
    let watchedFiles = new Set<string>()
    try {
      let packageJsonPath = await writeJson(caseDir, 'app/package.json', { sideEffects: false })
      let entryPath = await write(
        caseDir,
        'app/nested/entry.ts',
        [
          'import { first, second } from "./outer.ts"',
          'if (import.meta.hot) import.meta.hot.accept()',
          'console.log(first, second)',
        ].join('\n'),
      )
      let outerPath = await write(caseDir, 'app/nested/outer.ts', 'export * from "./barrel.ts"')
      let barrelPath = await write(
        caseDir,
        'app/nested/barrel.ts',
        [
          'export { unused } from "./unused.ts"',
          'export { first } from "./first.ts"',
          'export { second } from "./second.ts"',
        ].join('\n'),
      )
      let unusedPath = await write(
        caseDir,
        'app/nested/unused.ts',
        'import "./shared.ts"\nexport const unused = 0',
      )
      let firstPath = await write(
        caseDir,
        'app/nested/first.ts',
        'import "./other.ts"\nimport "./shared.ts"\nexport const first = 1',
      )
      let secondPath = await write(caseDir, 'app/nested/second.ts', 'export const second = 2')
      let sharedPath = await write(caseDir, 'app/nested/shared.ts', 'export const shared = 1')
      let otherPath = await write(caseDir, 'app/nested/other.ts', 'export const other = 1')
      let stylePath = await write(caseDir, 'app/styles.css', 'body { color: red; }')
      let assetServer = createWatchedTestServer(caseDir, {
        hmr() {
          return {
            close() {},
            onFileEvents(handler) {
              handleFileEvents = handler
              return () => {}
            },
            updateWatchedFiles(delta) {
              for (let filePath of delta.remove) watchedFiles.delete(filePath)
              for (let filePath of delta.add) watchedFiles.add(filePath)
            },
            url: 'http://127.0.0.1:1234/hmr',
          }
        },
      })

      try {
        let entryResponse = await getByFile(assetServer, 'app/nested/entry.ts')
        assert.ok(entryResponse)
        let entryBody = await entryResponse.text()
        let styleResponse = await getByFile(assetServer, 'app/styles.css')
        assert.ok(styleResponse)

        assert.ok(handleFileEvents)
        assert.ok(watchedFiles.has(getBrowserHmrWatchedFilePath(packageJsonPath)))
        assert.ok(watchedFiles.has(getBrowserHmrWatchedFilePath(outerPath)))
        assert.ok(watchedFiles.has(getBrowserHmrWatchedFilePath(barrelPath)))
        assert.ok(watchedFiles.has(getBrowserHmrWatchedFilePath(unusedPath)))
        assert.ok(watchedFiles.has(getBrowserHmrWatchedFilePath(firstPath)))
        assert.ok(watchedFiles.has(getBrowserHmrWatchedFilePath(secondPath)))
        assert.ok(watchedFiles.has(getBrowserHmrWatchedFilePath(sharedPath)))
        assert.ok(watchedFiles.has(getBrowserHmrWatchedFilePath(otherPath)))
        let nestedPackageJsonPath = path.join(caseDir, 'app/nested/package.json')
        assert.ok(watchedFiles.has(getBrowserHmrWatchedFilePath(nestedPackageJsonPath)))

        assert.ok(
          getLineAndColumn(entryBody, '/assets/app/nested/shared.ts').line <
            getLineAndColumn(entryBody, '/assets/app/nested/first.ts').line,
        )
        await write(caseDir, 'app/nested/unused.ts', 'export const unused = 0')
        let unusedEvents = await handleFileEvents([
          { event: 'change', filePath: getWatchEventFilePath(unusedPath) },
        ])

        assert.deepEqual(
          unusedEvents.map((event) => event.type),
          ['update'],
        )
        let reorderedDependencyResponse = await getByFile(assetServer, 'app/nested/entry.ts')
        assert.ok(reorderedDependencyResponse)
        assert.doesNotMatch(await reorderedDependencyResponse.text(), /\/shared\.ts/)

        await write(
          caseDir,
          'app/nested/barrel.ts',
          [
            'export { second } from "./second.ts"',
            'export { unused } from "./unused.ts"',
            'export { first } from "./first.ts"',
          ].join('\n'),
        )
        let barrelEvents = await handleFileEvents([
          { event: 'change', filePath: getWatchEventFilePath(barrelPath) },
        ])

        assert.deepEqual(
          barrelEvents.map((event) => event.type),
          ['update'],
        )
        let reorderedResponse = await getByFile(assetServer, 'app/nested/entry.ts')
        assert.ok(reorderedResponse)
        let reorderedBody = await reorderedResponse.text()
        assert.ok(
          getLineAndColumn(reorderedBody, '/assets/app/nested/second.ts').line <
            getLineAndColumn(reorderedBody, '/assets/app/nested/first.ts').line,
        )

        await writeJson(caseDir, 'app/nested/package.json', { sideEffects: true })
        let packageEvents = await handleFileEvents([
          { event: 'add', filePath: getWatchEventFilePath(nestedPackageJsonPath) },
        ])

        assert.deepEqual(
          packageEvents.map((event) => event.type),
          ['reload'],
        )
        let restoredResponse = await getByFile(assetServer, 'app/nested/entry.ts')
        assert.ok(restoredResponse)
        let outerHref = await assetServer.getHref(outerPath)
        assert.match(outerHref, /^\/assets\/app\/nested\/outer\.ts\?t=\d{13}$/)
        assert.ok((await restoredResponse.text()).includes(`from ${JSON.stringify(outerHref)}`))
        assert.ok((await assetServer.getPreloads(entryPath)).includes(outerHref))

        await write(
          caseDir,
          'app/nested/entry.ts',
          [
            'import { first, second } from "./outer.ts"',
            'if (import.meta.hot) import.meta.hot.accept()',
            'console.log(first, second, "changed")',
          ].join('\n'),
        )
        let scriptEvents = await handleFileEvents([
          { event: 'change', filePath: getWatchEventFilePath(entryPath) },
        ])

        assert.deepEqual(
          scriptEvents.map((event) => event.type),
          ['update'],
        )

        await write(caseDir, 'app/styles.css', 'body { color: blue; }')
        let styleEvents = await handleFileEvents([
          { event: 'change', filePath: getWatchEventFilePath(stylePath) },
        ])

        assert.deepEqual(
          styleEvents.map((event) => event.type),
          ['update'],
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('serves an HMR client with a configured browser module importer', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(
        caseDir,
        'app/module-importer.ts',
        'export async function importModule(specifier) { return import(specifier) }',
      )
      let assetServer = createWatchedTestServer(caseDir, {
        hmr: {
          channel: createTestBrowserHmrChannel,
          moduleImporter: './app/module-importer.ts',
        },
      })

      try {
        let clientResponse = await get(assetServer, '/assets/__remix_hmr/client.js')
        assert.ok(clientResponse)
        assert.match(
          await clientResponse.text(),
          /import \{ importModule as __remixImport \} from "\/assets\/app\/module-importer\.ts"/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('includes imports used by the HMR browser module importer in generated import maps', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'tsconfig.json', {
        compilerOptions: {
          baseUrl: '.',
          paths: {
            'module-importer-package': ['./app/module-importer-package.ts'],
          },
        },
      })
      await writeJson(caseDir, 'app/package.json', { sideEffects: false })
      await write(
        caseDir,
        'app/module-importer.ts',
        "export { importModule } from 'module-importer-package'",
      )
      await write(
        caseDir,
        'app/module-importer-package.ts',
        'export async function importModule(specifier) { return import(specifier) }',
      )
      let entryPath = await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let assetServer = createWatchedTestServer(caseDir, {
        hmr: {
          channel: createTestBrowserHmrChannel,
          moduleImporter: './app/module-importer.ts',
        },
      })

      try {
        let entryPaths = [entryPath]
        await assertImportMapScopeImport(
          assetServer,
          entryPaths,
          '/assets/app/',
          'module-importer-package',
          /\/assets\/app\/module-importer-package\.ts$/,
        )
        assert.deepEqual(entryPaths, [entryPath])
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects an empty HMR browser module importer', async () => {
    let caseDir = await makeTmpDir()
    try {
      assert.throws(
        () =>
          createWatchedTestServer(caseDir, {
            hmr: {
              channel: createTestBrowserHmrChannel,
              moduleImporter: '  ',
            },
          }),
        /hmr\.moduleImporter must be a non-empty string/,
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('can use an external HMR event stream', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(
        caseDir,
        'app/entry.ts',
        'if (import.meta.hot) {\n  import.meta.hot.accept()\n}\nexport const value = 1',
      )
      let assetServer = createWatchedTestServer(caseDir, {
        hmr: createTestBrowserHmrChannel,
      })

      try {
        let clientResponse = await get(assetServer, '/assets/__remix_hmr/client.js')
        assert.ok(clientResponse)
        assert.match(
          await clientResponse.text(),
          /new EventSource\("http:\/\/127\.0\.0\.1:1234\/hmr"\)/,
        )

        let eventsResponse = await get(assetServer, '/assets/__remix_hmr/events')
        assert.equal(eventsResponse, null)

        let entryResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(entryResponse)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('creates and closes the browser HMR channel with the asset server', async () => {
    let caseDir = await makeTmpDir()
    let createCount = 0
    let unsubscribeCount = 0
    let closeCount = 0
    try {
      let assetServer = createWatchedTestServer(caseDir, {
        async hmr() {
          createCount += 1
          return {
            close() {
              closeCount += 1
            },
            onFileEvents() {
              return () => {
                unsubscribeCount += 1
              }
            },
            updateWatchedFiles() {},
            url: 'http://127.0.0.1:1234/hmr',
          }
        },
      })

      let clientResponse = await get(assetServer, '/assets/__remix_hmr/client.js')
      assert.ok(clientResponse)

      await assetServer.close()
      await assetServer.close()

      assert.equal(createCount, 1)
      assert.equal(unsubscribeCount, 1)
      assert.equal(closeCount, 1)
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('closes the browser HMR channel when an async factory resolves after the asset server closes', async () => {
    let caseDir = await makeTmpDir()
    let createCount = 0
    let unsubscribeCount = 0
    let closeCount = 0
    let resolveChannel: (channel: BrowserHmrChannel) => void = (_channel) => {
      throw new Error('Channel promise was not created')
    }
    let channelPromise = new Promise<BrowserHmrChannel>((resolve) => {
      resolveChannel = resolve
    })

    try {
      let assetServer = createWatchedTestServer(caseDir, {
        hmr() {
          createCount += 1
          return channelPromise
        },
      })

      let closePromise = assetServer.close()

      resolveChannel({
        close() {
          closeCount += 1
        },
        onFileEvents() {
          return () => {
            unsubscribeCount += 1
          }
        },
        updateWatchedFiles() {},
        url: 'http://127.0.0.1:1234/hmr',
      })

      await closePromise

      assert.equal(createCount, 1)
      assert.equal(unsubscribeCount, 0)
      assert.equal(closeCount, 1)
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('rehydrates style and script roots from browser HMR session data across restarts', async () => {
    let caseDir = await makeTmpDir()
    let sessionData = new Map<string, BrowserHmrData>()
    let createStatefulChannel = () => {
      let handleFileEvents: BrowserHmrFileEventHandler | undefined
      let watchedFiles = new Set<string>()
      let channel: BrowserHmrChannel = {
        close() {},
        onFileEvents(handler) {
          handleFileEvents = handler
          return () => {
            handleFileEvents = undefined
          }
        },
        sessionData,
        updateWatchedFiles(delta) {
          for (let filePath of delta.remove) watchedFiles.delete(filePath)
          for (let filePath of delta.add) watchedFiles.add(filePath)
        },
        url: 'http://127.0.0.1:1234/hmr',
      }
      return {
        channel,
        getHandleFileEvents: () => handleFileEvents,
        watchedFiles,
      }
    }

    try {
      let stylesPath = await write(caseDir, 'app/styles.css', '@import "./themes/theme.css";\n')
      let themePath = await write(caseDir, 'app/themes/theme.css', 'body { color: red; }\n')
      let deletedStylePath = await write(caseDir, 'app/deleted.css', 'body { margin: 0; }\n')
      let entryPath = await write(
        caseDir,
        'app/entry.ts',
        [
          'import { label } from "./dep.ts"',
          'console.log(label)',
          'if (import.meta.hot) {',
          '  import.meta.hot.accept("./dep.ts", () => {})',
          '}',
          '',
        ].join('\n'),
      )
      let depPath = await write(caseDir, 'app/dep.ts', 'export const label = "before"\n')
      let cyclicEntryPath = await write(
        caseDir,
        'app/cyclic-entry.ts',
        [
          'import { getCyclicLabel } from "./cyclic-helper.ts"',
          'export function getTag() { return "cyclic" }',
          'console.log(getCyclicLabel())',
          'if (import.meta.hot) {',
          '  import.meta.hot.accept("./cyclic-helper.ts", () => {})',
          '}',
          '',
        ].join('\n'),
      )
      let cyclicHelperPath = await write(
        caseDir,
        'app/cyclic-helper.ts',
        [
          'import { getTag } from "./cyclic-entry.ts"',
          'export function getCyclicLabel() { return getTag() + ":before" }',
          '',
        ].join('\n'),
      )

      let first = createStatefulChannel()
      let firstServer = createWatchedTestServer(caseDir, {
        hmr: () => first.channel,
      })

      try {
        assert.equal((await get(firstServer, '/assets/app/styles.css'))?.status, 200)
        assert.equal((await get(firstServer, '/assets/app/themes/theme.css'))?.status, 200)
        assert.equal((await get(firstServer, '/assets/app/deleted.css'))?.status, 200)
        assert.equal((await get(firstServer, '/assets/app/entry.ts'))?.status, 200)
        assert.equal((await get(firstServer, '/assets/app/dep.ts'))?.status, 200)
        assert.equal((await get(firstServer, '/assets/app/cyclic-entry.ts'))?.status, 200)
        assert.equal((await get(firstServer, '/assets/app/cyclic-helper.ts'))?.status, 200)
      } finally {
        await firstServer.close()
      }

      let realStylesPath = getBrowserHmrWatchedFilePath(stylesPath)
      let realThemePath = getBrowserHmrWatchedFilePath(themePath)
      let realDeletedStylePath = getBrowserHmrWatchedFilePath(deletedStylePath)
      let realEntryPath = getBrowserHmrWatchedFilePath(entryPath)
      let realDepPath = getBrowserHmrWatchedFilePath(depPath)
      let realCyclicEntryPath = getBrowserHmrWatchedFilePath(cyclicEntryPath)
      let realCyclicHelperPath = getBrowserHmrWatchedFilePath(cyclicHelperPath)

      let readSessionRoots = () => {
        let value = sessionData.get('remix/assets@1:/assets') as {
          files: string[]
          scripts: Array<[number, number[]]>
          styles: Array<[number, number[]]>
        }
        return {
          files: value.files,
          scripts: value.scripts.map(([rootIndex]) => value.files[rootIndex]),
          styles: value.styles.map(([rootIndex]) => value.files[rootIndex]),
        }
      }

      let restoredBeforeRestart = readSessionRoots()
      assert.deepEqual(restoredBeforeRestart.scripts, [realEntryPath, realCyclicEntryPath])
      assert.deepEqual(restoredBeforeRestart.styles, [realStylesPath, realDeletedStylePath])
      assert.equal(restoredBeforeRestart.files.includes(realThemePath), true)
      assert.equal(restoredBeforeRestart.files.includes(realDepPath), true)
      assert.equal(restoredBeforeRestart.files.includes(realCyclicHelperPath), true)

      await fs.rm(deletedStylePath)

      let loadedScriptsOnSecondServer = new Set<string>()
      let second = createStatefulChannel()
      let secondServer = createWatchedTestServer(caseDir, {
        hmr: () => second.channel,
        scripts: {
          loaders: [
            (url, context, nextLoad) => {
              loadedScriptsOnSecondServer.add(url)
              return nextLoad(url, context)
            },
          ],
        },
      })

      try {
        await get(secondServer, '/assets/__remix_hmr/client.js')
        // Transitive subdirectory dependencies must already be watched without compiling upfront.
        assert.equal(second.watchedFiles.has(realThemePath), true)
        assert.equal(second.watchedFiles.has(realDepPath), true)
        assert.equal(loadedScriptsOnSecondServer.size, 0)

        let handleFileEvents = second.getHandleFileEvents()
        assert.ok(handleFileEvents)

        await write(caseDir, 'app/themes/theme.css', 'body { color: blue; }\n')
        let styleEvents = await handleFileEvents([{ event: 'change', filePath: realThemePath }])
        assert.equal(styleEvents.length, 1)
        assert.equal(styleEvents[0].type, 'update')
        assert.deepEqual(
          (styleEvents[0].data['remix/assets@1:/assets'] as { updates: unknown }).updates,
          [{ path: '/assets/app/styles.css', type: 'css' }],
        )
        // A CSS change must not trigger script rehydration.
        assert.equal(loadedScriptsOnSecondServer.size, 0)

        await write(caseDir, 'app/dep.ts', 'export const label = "after"\n')
        let scriptEvents = await handleFileEvents([{ event: 'change', filePath: realDepPath }])
        assert.equal(scriptEvents.length, 1)
        assert.equal(scriptEvents[0].type, 'update')
        assert.deepEqual(
          (scriptEvents[0].data['remix/assets@1:/assets'] as { updates: unknown }).updates,
          [
            {
              acceptedPath: '/assets/app/dep.ts',
              importMap: { imports: {} },
              path: '/assets/app/entry.ts',
              type: 'js',
            },
          ],
        )
        // Only the affected entry.ts graph should have warmed, not unrelated cyclic-entry.ts.
        assert.equal(
          [...loadedScriptsOnSecondServer].some((url) => url.endsWith('/cyclic-entry.ts')),
          false,
        )

        // Touching a root deleted before restart prunes it and stops watching it.
        let deletedEvents = await handleFileEvents([
          { event: 'change', filePath: realDeletedStylePath },
        ])
        assert.deepEqual(deletedEvents, [])

        let storedAfterRestart = readSessionRoots()
        assert.deepEqual(storedAfterRestart.scripts, [realEntryPath, realCyclicEntryPath])
        assert.deepEqual(storedAfterRestart.styles, [realStylesPath])
        assert.equal(storedAfterRestart.files.includes(realDeletedStylePath), false)
        assert.equal(second.watchedFiles.has(realDeletedStylePath), false)
        assert.equal(second.watchedFiles.has(realStylesPath), true)
        assert.equal(second.watchedFiles.has(realThemePath), true)
        assert.equal(second.watchedFiles.has(realEntryPath), true)
        assert.equal(second.watchedFiles.has(realDepPath), true)
        assert.equal(second.watchedFiles.has(realCyclicEntryPath), true)
        assert.equal(second.watchedFiles.has(realCyclicHelperPath), true)

        await fs.rm(stylesPath)
        await handleFileEvents([{ event: 'unlink', filePath: realStylesPath }])
        let storedAfterUnlink = readSessionRoots()
        assert.deepEqual(storedAfterUnlink.scripts, [realEntryPath, realCyclicEntryPath])
        assert.deepEqual(storedAfterUnlink.styles, [])
      } finally {
        await secondServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('emits CSS HMR updates when stylesheets that failed their first compile recover', async () => {
    let caseDir = await makeTmpDir()
    let handleFileEvents: BrowserHmrFileEventHandler | undefined
    let watchedFiles = new Set<string>()

    try {
      let brokenRootPath = await write(
        caseDir,
        'app/broken.css',
        'body { background: url("foo); }\n',
      )
      let withBrokenImportPath = await write(
        caseDir,
        'app/with-broken-import.css',
        '@import "./broken-theme.css";\n',
      )
      let brokenThemePath = await write(
        caseDir,
        'app/broken-theme.css',
        'body { background: url("foo); }\n',
      )
      let withMissingImportPath = await write(
        caseDir,
        'app/with-missing-import.css',
        '@import "./missing-theme.css";\n',
      )
      let missingThemePath = path.join(caseDir, 'app/missing-theme.css')

      let assetServer = createWatchedTestServer(caseDir, {
        hmr: () => ({
          close() {},
          onFileEvents(handler) {
            handleFileEvents = handler
            return () => {
              handleFileEvents = undefined
            }
          },
          updateWatchedFiles(delta) {
            for (let filePath of delta.remove) watchedFiles.delete(filePath)
            for (let filePath of delta.add) watchedFiles.add(filePath)
          },
          url: 'http://127.0.0.1:1234/hmr',
        }),
        onError() {},
      })

      try {
        assert.equal((await get(assetServer, '/assets/app/broken.css'))?.status, 500)
        assert.equal((await get(assetServer, '/assets/app/with-broken-import.css'))?.status, 500)
        assert.equal((await get(assetServer, '/assets/app/with-missing-import.css'))?.status, 500)
        assert.ok(handleFileEvents)

        let realBrokenRootPath = getBrowserHmrWatchedFilePath(brokenRootPath)
        let realBrokenThemePath = getBrowserHmrWatchedFilePath(brokenThemePath)
        let realMissingThemePath = getBrowserHmrWatchedFilePath(missingThemePath)
        assert.equal(watchedFiles.has(realBrokenRootPath), true)
        assert.equal(watchedFiles.has(realBrokenThemePath), true)
        assert.equal(watchedFiles.has(realMissingThemePath), true)

        await write(caseDir, 'app/broken.css', 'body { color: green; }\n')
        let rootEvents = await handleFileEvents([{ event: 'change', filePath: realBrokenRootPath }])
        assert.equal(rootEvents.length, 1)
        assert.equal(rootEvents[0].type, 'update')
        assert.deepEqual(
          (rootEvents[0].data['remix/assets@1:/assets'] as { updates: unknown }).updates,
          [{ path: '/assets/app/broken.css', type: 'css' }],
        )

        await write(caseDir, 'app/broken-theme.css', 'body { color: blue; }\n')
        let importedEvents = await handleFileEvents([
          { event: 'change', filePath: realBrokenThemePath },
        ])
        assert.equal(importedEvents.length, 1)
        assert.equal(importedEvents[0].type, 'update')
        assert.deepEqual(
          (importedEvents[0].data['remix/assets@1:/assets'] as { updates: unknown }).updates,
          [{ path: '/assets/app/with-broken-import.css', type: 'css' }],
        )
        assert.equal((await get(assetServer, '/assets/app/with-broken-import.css'))?.status, 200)
        assert.ok(withBrokenImportPath)

        await write(caseDir, 'app/missing-theme.css', 'body { color: purple; }\n')
        let missingEvents = await handleFileEvents([
          { event: 'add', filePath: getBrowserHmrWatchedFilePath(missingThemePath) },
        ])
        assert.equal(missingEvents.length, 1)
        assert.equal(missingEvents[0].type, 'update')
        assert.deepEqual(
          (missingEvents[0].data['remix/assets@1:/assets'] as { updates: unknown }).updates,
          [{ path: '/assets/app/with-missing-import.css', type: 'css' }],
        )
        assert.ok(withMissingImportPath)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('rejects invalid optional browser HMR channel sessionData', async () => {
    let caseDir = await makeTmpDir()
    try {
      let invalidSessionDataServer = createWatchedTestServer(caseDir, {
        hmr: () =>
          ({
            close() {},
            onFileEvents: () => () => {},
            sessionData: { get: () => undefined },
            updateWatchedFiles() {},
            url: 'http://127.0.0.1:1234/hmr',
          }) as unknown as BrowserHmrChannel,
      })
      await assert.rejects(
        () => get(invalidSessionDataServer, '/assets/__remix_hmr/client.js'),
        /hmr channel sessionData must provide get, set, and delete functions/,
      )
      await assert.rejects(
        () => invalidSessionDataServer.close(),
        /hmr channel sessionData must provide get, set, and delete functions/,
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('runs script module loaders before HMR analysis', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let assetServer = createWatchedTestServer(caseDir, {
        hmr: createTestBrowserHmrChannel,
        scripts: {
          loaders: [
            (url, context, nextLoad) => {
              let result = nextLoad(url, context)
              return {
                ...result,
                source: `${result.source}\nif (import.meta.hot) import.meta.hot.accept()`,
              }
            },
          ],
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 200)
        let body = await response.text()

        assert.match(body, /import\.meta\.hot\.accept\(/)
        assert.match(
          body,
          /import\.meta\.hot = __remixCreateHotContext\("\/assets\/app\/entry\.ts"\)/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('runs script module loaders in configured order', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const values = []')
      let assetServer = createWatchedTestServer(caseDir, {
        scripts: {
          loaders: [
            (url, context, nextLoad) => {
              let result = nextLoad(url, context)
              return {
                ...result,
                source: `${result.source}\nvalues.push('first')`,
              }
            },
            (url, context, nextLoad) => {
              let result = nextLoad(url, context)
              return {
                ...result,
                source: `${result.source}\nvalues.push('second')`,
              }
            },
          ],
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 200)
        let body = await response.text()

        assert.match(body, /values\.push\('first'\)\nvalues\.push\('second'\)/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('passes Node-shaped context to script module loaders', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = 1')
      await write(caseDir, 'app/entry.ts', "import { dep } from './dep.ts'\nexport { dep }")
      let seenLoadContext: unknown
      let assetServer = createTestServer(caseDir, {
        scripts: {
          loaders: [
            (url, context, nextLoad) => {
              seenLoadContext = context
              return nextLoad(url, context)
            },
          ],
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 200)

        assert.ok(seenLoadContext !== null && typeof seenLoadContext === 'object')
        let loadContext = seenLoadContext as {
          conditions?: unknown
          format?: unknown
          importAttributes?: unknown
          moduleUrl?: unknown
        }
        assert.deepEqual(loadContext.conditions, ['browser', 'import', 'module', 'default'])
        assert.equal(loadContext.format, 'module')
        assert.deepEqual(loadContext.importAttributes, {})
        assert.equal(typeof loadContext.moduleUrl, 'string')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('loads script source through module loaders', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let assetServer = createTestServer(caseDir, {
        scripts: {
          loaders: [
            (url, context, nextLoad) => {
              let result = nextLoad(url, context)
              return {
                ...result,
                source: new TextEncoder().encode(`${result.source}\nexport const extra = 2`),
              }
            },
          ],
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 200)
        let body = await response.text()

        assert.match(body, /export const extra = 2/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('fails when script module loaders do not return source', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let errors: unknown[] = []
      let assetServer = createTestServer(caseDir, {
        onError(error) {
          errors.push(error)
        },
        scripts: {
          loaders: [
            () => ({
              format: 'module',
              shortCircuit: true,
            }),
          ],
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 500)
        assert.equal(await response.text(), 'Internal Server Error')

        let error = errors.at(-1)
        assert.ok(isAssetServerCompilationError(error))
        assert.equal(error.code, 'LOADER_FAILED')
        assert.match(error.message, /did not return source/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('fails when script module loaders do not call nextLoad or short circuit', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let errors: unknown[] = []
      let assetServer = createTestServer(caseDir, {
        onError(error) {
          errors.push(error)
        },
        scripts: {
          loaders: [
            () => ({
              format: 'module',
              source: 'export const value = 2',
            }),
          ],
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 500)
        assert.equal(await response.text(), 'Internal Server Error')

        let error = errors.at(-1)
        assert.ok(isAssetServerCompilationError(error))
        assert.equal(error.code, 'LOADER_FAILED')
        assert.match(error.message, /without calling nextLoad or setting shortCircuit: true/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('fails when script module loaders change the URL passed to nextLoad', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let errors: unknown[] = []
      let assetServer = createTestServer(caseDir, {
        onError(error) {
          errors.push(error)
        },
        scripts: {
          loaders: [(url, context, nextLoad) => nextLoad(new URL('./other.ts', url).href, context)],
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 500)
        assert.equal(await response.text(), 'Internal Server Error')

        let error = errors.at(-1)
        assert.ok(isAssetServerCompilationError(error))
        assert.equal(error.code, 'LOADER_FAILED')
        assert.match(error.message, /attempted to change the module URL/)
        assert.match(error.message, /Loaders cannot change module URLs/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('reports exceptions thrown by script module loaders as loader failures', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let errors: unknown[] = []
      let loaderError = new Error('Loader exploded')
      let assetServer = createTestServer(caseDir, {
        onError(error) {
          errors.push(error)
        },
        scripts: {
          loaders: [
            () => {
              throw loaderError
            },
          ],
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 500)
        assert.equal(await response.text(), 'Internal Server Error')

        let error = errors.at(-1)
        assert.ok(isAssetServerCompilationError(error))
        assert.equal(error.code, 'LOADER_FAILED')
        assert.equal(error.cause, loaderError)
        assert.match(error.message, /Loader exploded/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('fails when script module loaders return unsupported formats', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let errors: unknown[] = []
      let assetServer = createTestServer(caseDir, {
        onError(error) {
          errors.push(error)
        },
        scripts: {
          loaders: [
            (url, context, nextLoad) => {
              let result = nextLoad(url, context)
              return {
                ...result,
                format: 'commonjs',
              }
            },
          ],
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 500)
        assert.equal(await response.text(), 'Internal Server Error')

        let error = errors.at(-1)
        assert.ok(isAssetServerCompilationError(error))
        assert.equal(error.code, 'LOADER_FAILED')
        assert.match(error.message, /unsupported format "commonjs"/)
        assert.match(error.message, /Only "module" is supported/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up source changes outside rootDir in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      let projectDir = path.join(caseDir, 'project')
      let packageFilePath = await write(
        caseDir,
        'packages/shared/value.ts',
        'export const value = 1',
      )
      await fs.mkdir(projectDir, { recursive: true })
      let assetServer = createAssetServer({
        allowFiles: ['../packages/**'],
        basePath: '/assets',
        mounts: {
          '/packages': '../packages',
        },
        rootDir: projectDir,
      })

      try {
        let firstResponse = await get(assetServer, '/assets/packages/shared/value.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /value = 1/)

        await write(caseDir, 'packages/shared/value.ts', 'export const value = 2')
        await emitWatchEvent(assetServer, packageFilePath, 'change')

        let secondResponse = await get(assetServer, '/assets/packages/shared/value.ts')
        assert.ok(secondResponse)
        let secondBody = await secondResponse.text()

        assert.match(secondBody, /value = 2/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('ignores source changes that match watch.ignore in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const value = 1')
      let assetServer = createWatchedTestServer(caseDir, {
        watch: {
          ignore: ['app/dep.ts'],
        },
      })

      try {
        let firstResponse = await get(assetServer, '/assets/app/dep.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /value = 1/)

        let depPath = await write(caseDir, 'app/dep.ts', 'export const value = 2')
        await emitWatchEvent(assetServer, depPath, 'change')

        let secondResponse = await get(assetServer, '/assets/app/dep.ts')
        assert.ok(secondResponse)
        assert.match(await secondResponse.text(), /value = 1/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('recovers in watch mode when a previously missing import is created', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'import "./missing.ts"\nexport const entry = true')
      let assetServer = createWatchedTestServer(caseDir, {
        onError() {
          return
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        await assertInternalServerError(before)

        let missingPath = await write(caseDir, 'app/missing.ts', 'export const value = "ready"')
        await emitWatchEvent(assetServer, missingPath, 'add')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        assert.equal(after.status, 200)
        let afterBody = await after.text()

        assert.match(afterBody, /"\.\/missing\.ts"/)
        await assertNoImportMapImport(assetServer, 'app/entry.ts', '/assets/app/missing.ts')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up style source changes in watch mode without restarting', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/styles/app.css', 'body { color: red; }\n')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        let firstResponse = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /color: red/)

        let stylePath = await write(caseDir, 'app/styles/app.css', 'body { color: blue; }\n')
        await emitWatchEvent(assetServer, stylePath, 'change')

        let secondResponse = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(secondResponse)
        assert.match(await secondResponse.text(), /color: (#00f|blue)/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('recovers in watch mode when a previously missing CSS import is created', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(
        caseDir,
        'app/styles/app.css',
        '@import "./missing.css";\nbody { color: black; }\n',
      )
      let assetServer = createWatchedTestServer(caseDir, {
        onError() {
          return
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(before)
        await assertInternalServerError(before)

        let missingPath = await write(caseDir, 'app/styles/missing.css', 'body { color: blue; }\n')
        await emitWatchEvent(assetServer, missingPath, 'add')

        let after = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(after)
        assert.equal(after.status, 200)
        assert.match(await after.text(), /@import "\/assets\/app\/styles\/missing\.css";/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('recovers in watch mode when a previously missing CSS url file is created', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(
        caseDir,
        'app/styles/app.css',
        'body { background-image: url("../images/logo.svg"); }\n',
      )
      let errorCodes: string[] = []
      let assetServer = createWatchedTestServer(caseDir, {
        files: {
          extensions: ['.svg'],
        },
        onError(error) {
          if (isAssetServerCompilationError(error)) {
            errorCodes.push(error.code)
          }
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(before)
        await assertInternalServerError(before)
        assert.equal(errorCodes.at(-1), 'URL_RESOLUTION_FAILED')

        let missingPath = await write(
          caseDir,
          'app/images/logo.svg',
          '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n',
        )
        await emitWatchEvent(assetServer, missingPath, 'add')

        let after = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(after)
        assert.equal(after.status, 200)
        assert.match(await after.text(), /url\("\/assets\/app\/images\/logo\.svg"\)/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('does not watch style dependency ancestor directories in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(
        caseDir,
        'app/styles/app.css',
        'body { background-image: url("../images/logo.svg"); }\n',
      )
      await write(
        caseDir,
        'app/images/logo.svg',
        '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n',
      )
      let assetServer = createWatchedTestServer(caseDir, {
        files: {
          extensions: ['.svg'],
        },
      })
      let appDir = normalizeWindowsPath(nodeFs.realpathSync(path.join(caseDir, 'app')))
      let imagesDir = normalizeWindowsPath(nodeFs.realpathSync(path.join(caseDir, 'app/images')))
      let rootDir = normalizeWindowsPath(nodeFs.realpathSync(caseDir))
      let stylesDir = normalizeWindowsPath(nodeFs.realpathSync(path.join(caseDir, 'app/styles')))

      try {
        let response = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(response)
        assert.equal(response.status, 200)
        await response.text()

        let targets = getInternalWatchTargets(assetServer).map((target) =>
          normalizeWindowsPath(target),
        )

        assert.ok(targets.includes(imagesDir))
        assert.ok(targets.includes(stylesDir))
        assert.ok(!targets.includes(appDir))
        assert.ok(!targets.includes(rootDir))
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('fails in watch mode when a CSS url file is deleted', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(
        caseDir,
        'app/styles/app.css',
        'body { background-image: url("../images/logo.svg"); }\n',
      )
      let logoPath = await write(
        caseDir,
        'app/images/logo.svg',
        '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n',
      )
      let errorCodes: string[] = []
      let assetServer = createWatchedTestServer(caseDir, {
        files: {
          extensions: ['.svg'],
        },
        onError(error) {
          if (isAssetServerCompilationError(error)) {
            errorCodes.push(error.code)
          }
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(before)
        assert.equal(before.status, 200)
        assert.match(await before.text(), /url\("\/assets\/app\/images\/logo\.svg"\)/)

        await fs.rm(logoPath)
        await emitWatchEvent(assetServer, logoPath, 'unlink')

        let after = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(after)
        await assertInternalServerError(after)
        assert.equal(errorCodes.at(-1), 'URL_RESOLUTION_FAILED')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('fails in watch mode when a CSS url file ancestor directory is deleted', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(
        caseDir,
        'app/styles/app.css',
        'body { background-image: url("../public/images/logo.svg"); }\n',
      )
      let logoPath = await write(
        caseDir,
        'app/public/images/logo.svg',
        '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n',
      )
      let logoWatchPath = nodeFs.realpathSync(logoPath)
      let errorCodes: string[] = []
      let assetServer = createWatchedTestServer(caseDir, {
        files: {
          extensions: ['.svg'],
        },
        onError(error) {
          if (isAssetServerCompilationError(error)) {
            errorCodes.push(error.code)
          }
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(before)
        assert.equal(before.status, 200)
        assert.match(await before.text(), /url\("\/assets\/app\/public\/images\/logo\.svg"\)/)

        await fs.rm(path.join(caseDir, 'app/public'), { recursive: true })
        let chokidarWatcher = getInternalChokidarWatcher(assetServer)
        assert.ok(chokidarWatcher)
        chokidarWatcher.emit('unlink', logoWatchPath)

        let after = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(after)
        await assertInternalServerError(after)
        assert.equal(errorCodes.at(-1), 'URL_RESOLUTION_FAILED')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('recovers in watch mode when a previously broken style transform is fixed', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/styles/app.css', 'body { background: url("foo); }\n')
      let errorCodes: string[] = []
      let assetServer = createWatchedTestServer(caseDir, {
        onError(error) {
          if (isAssetServerCompilationError(error)) {
            errorCodes.push(error.code)
          }
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(before)
        await assertInternalServerError(before)
        assert.equal(errorCodes.at(-1), 'TRANSFORM_FAILED')

        let stylePath = await write(caseDir, 'app/styles/app.css', 'body { color: red; }\n')
        await emitWatchEvent(assetServer, stylePath, 'change')

        let after = await get(assetServer, '/assets/app/styles/app.css')
        assert.ok(after)
        assert.equal(after.status, 200)
        assert.match(await after.text(), /color: red/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('ignores extensionless import recovery when the candidate matches watch.ignore', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'import "./missing"\nexport const entry = true')
      let assetServer = createWatchedTestServer(caseDir, {
        onError() {
          return
        },
        watch: {
          ignore: ['app/missing.ts'],
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        await assertInternalServerError(before)

        let missingPath = await write(caseDir, 'app/missing.ts', 'export const value = "ready"')
        await emitWatchEvent(assetServer, missingPath, 'add')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        await assertInternalServerError(after)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up root package imports changes in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'package.json', {
        imports: {
          '#dep': './app/dep-a.ts',
        },
        name: '@remix-run/__watch-test',
        type: 'module',
      })
      await write(caseDir, 'app/dep-a.ts', 'export const dep = "a"')
      await write(caseDir, 'app/dep-b.ts', 'export const dep = "b"')
      await write(caseDir, 'app/entry.ts', 'import { dep } from "#dep"\nexport { dep }')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        let firstResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep-a\.ts/,
        )

        let packageJsonPath = await writeJson(caseDir, 'package.json', {
          imports: {
            '#dep': './app/dep-b.ts',
          },
          name: '@remix-run/__watch-test',
          type: 'module',
        })
        await emitWatchEvent(assetServer, packageJsonPath, 'change')

        let secondResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(secondResponse)
        let secondBody = await secondResponse.text()

        assert.match(secondBody, /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep-b\.ts/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('ignores root package.json changes that match watch.ignore in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'package.json', {
        imports: {
          '#dep': './app/dep-a.ts',
        },
        name: '@remix-run/__watch-test',
        type: 'module',
      })
      await write(caseDir, 'app/dep-a.ts', 'export const dep = "a"')
      await write(caseDir, 'app/dep-b.ts', 'export const dep = "b"')
      await write(caseDir, 'app/entry.ts', 'import { dep } from "#dep"\nexport { dep }')
      let assetServer = createWatchedTestServer(caseDir, {
        watch: {
          ignore: ['package.json'],
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep-a\.ts/,
        )

        let packageJsonPath = await writeJson(caseDir, 'package.json', {
          imports: {
            '#dep': './app/dep-b.ts',
          },
          name: '@remix-run/__watch-test',
          type: 'module',
        })
        await emitWatchEvent(assetServer, packageJsonPath, 'change')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()
        assert.match(afterBody, /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep-a\.ts/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up root package imports when package.json is added in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = "dep"')
      await write(caseDir, 'app/entry.ts', 'import { dep } from "#dep"\nexport { dep }')
      let assetServer = createWatchedTestServer(caseDir, {
        onError() {
          return
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        await assertInternalServerError(before)

        let packageJsonPath = await writeJson(caseDir, 'package.json', {
          imports: {
            '#dep': './app/dep.ts',
          },
          name: '@remix-run/__watch-test',
          type: 'module',
        })
        await emitWatchEvent(assetServer, packageJsonPath, 'add')

        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        let body = await response.text()

        assert.match(body, /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep\.ts/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('fails alias resolution when root package.json is removed in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'package.json', {
        imports: {
          '#dep': './app/dep.ts',
        },
        name: '@remix-run/__watch-test',
        type: 'module',
      })
      await write(caseDir, 'app/dep.ts', 'export const dep = "dep"')
      await write(caseDir, 'app/entry.ts', 'import { dep } from "#dep"\nexport { dep }')
      let errorCodes: string[] = []
      let assetServer = createWatchedTestServer(caseDir, {
        onError(error) {
          if (isAssetServerCompilationError(error)) {
            errorCodes.push(error.code)
          }
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep\.ts/,
        )

        let packageJsonPath = path.join(caseDir, 'package.json')
        await fs.rm(packageJsonPath)
        await emitWatchEvent(assetServer, packageJsonPath, 'unlink')

        let afterResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(afterResponse)
        let after = {
          code: errorCodes.at(-1),
          status: afterResponse.status,
        }

        assert.equal(after.status, 500)
        assert.equal(after.code, 'IMPORT_RESOLUTION_FAILED')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('converges to the latest source content after burst writes in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 0')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        let firstResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /value = 0/)

        for (let index = 1; index <= 12; index++) {
          let entryPath = await write(caseDir, 'app/entry.ts', `export const value = ${index}`)
          await emitWatchEvent(assetServer, entryPath, 'change')
        }

        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        let body = await response.text()

        assert.match(body, /value = 12/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('converges to the latest broken source after burst writes in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 0')
      let errorCodes: string[] = []
      let assetServer = createWatchedTestServer(caseDir, {
        onError(error) {
          if (isAssetServerCompilationError(error)) {
            errorCodes.push(error.code)
          }
        },
      })

      try {
        let firstResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /value = 0/)

        for (let index = 1; index <= 6; index++) {
          let entryPath = await write(caseDir, 'app/entry.ts', `export const value = ${index}`)
          await emitWatchEvent(assetServer, entryPath, 'change')
        }
        let brokenEntryPath = await write(caseDir, 'app/entry.ts', 'export const value =')
        await emitWatchEvent(assetServer, brokenEntryPath, 'change')

        let failureResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(failureResponse)

        let failure = {
          body: await failureResponse.text(),
          code: errorCodes.at(-1),
          status: failureResponse.status,
        }

        assert.equal(failure.status, 500)
        assert.equal(failure.code, 'TRANSFORM_FAILED')
        assert.equal(failure.body, 'Internal Server Error')

        let fixedEntryPath = await write(caseDir, 'app/entry.ts', 'export const value = 7')
        await emitWatchEvent(assetServer, fixedEntryPath, 'change')

        let recoveredResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(recoveredResponse)

        let recovered = {
          body: await recoveredResponse.text(),
          status: recoveredResponse.status,
        }

        assert.equal(recovered.status, 200)
        assert.match(recovered.body, /value = 7/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('converges across repeated package imports toggles in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'package.json', {
        imports: {
          '#dep': './app/dep-a.ts',
        },
        name: '@remix-run/__watch-test',
        type: 'module',
      })
      await write(caseDir, 'app/dep-a.ts', 'export const dep = "a"')
      await write(caseDir, 'app/dep-b.ts', 'export const dep = "b"')
      await write(caseDir, 'app/entry.ts', 'import { dep } from "#dep"\nexport { dep }')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        for (let index = 0; index < 8; index++) {
          let useA = index % 2 === 0
          let expected = useA ? /\/assets\/app\/dep-a\.ts/ : /\/assets\/app\/dep-b\.ts/
          let packageJsonPath = await writeJson(caseDir, 'package.json', {
            imports: {
              '#dep': useA ? './app/dep-a.ts' : './app/dep-b.ts',
            },
            name: '@remix-run/__watch-test',
            type: 'module',
          })
          await emitWatchEvent(assetServer, packageJsonPath, 'change')

          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          let body = await response.text()

          assert.match(body, /"#dep"/)
          await assertImportMapScopeImport(
            assetServer,
            'app/entry.ts',
            '/assets/app/',
            '#dep',
            expected,
          )
        }
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('recovers in watch mode when a previously broken transform is fixed', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'import "./broken.ts"\nexport const entry = true')
      await write(caseDir, 'app/broken.ts', 'export const nope =')
      let errorCodes: string[] = []
      let assetServer = createWatchedTestServer(caseDir, {
        onError(error) {
          if (isAssetServerCompilationError(error)) {
            errorCodes.push(error.code)
          }
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        await assertInternalServerError(before)
        assert.equal(errorCodes.at(-1), 'TRANSFORM_FAILED')

        let brokenPath = await write(caseDir, 'app/broken.ts', 'export const nope = 1')
        await emitWatchEvent(assetServer, brokenPath, 'change')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()

        assert.match(afterBody, /"\.\/broken\.ts"/)
        await assertNoImportMapImport(assetServer, 'app/entry.ts', '/assets/app/broken.ts')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps serving healthy modules while another module fails and recovers through multiple watch-mode errors', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'import "./broken.ts"\nexport const entry = true')
      await write(caseDir, 'app/healthy.ts', 'export const healthy = true')
      await write(caseDir, 'app/broken.ts', 'export const nope =')
      let errorCodes: string[] = []
      let assetServer = createWatchedTestServer(caseDir, {
        onError(error) {
          if (isAssetServerCompilationError(error)) {
            errorCodes.push(error.code)
          }
        },
      })

      try {
        let firstFailure = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(firstFailure)
        await assertInternalServerError(firstFailure)
        assert.equal(errorCodes.at(-1), 'TRANSFORM_FAILED')

        let repeatedFailure = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(repeatedFailure)
        await assertInternalServerError(repeatedFailure)
        assert.equal(errorCodes.at(-1), 'TRANSFORM_FAILED')

        let healthyResponse = await get(assetServer, '/assets/app/healthy.ts')
        assert.ok(healthyResponse)
        assert.equal(healthyResponse.status, 200)
        assert.match(await healthyResponse.text(), /healthy = true/)

        let brokenPath = await write(
          caseDir,
          'app/broken.ts',
          'import "./missing.ts"\nexport const nope = true',
        )
        await emitWatchEvent(assetServer, brokenPath, 'change')

        let missingFailure = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(missingFailure)
        assert.equal(missingFailure.status, 500)
        assert.equal(errorCodes.at(-1), 'IMPORT_RESOLUTION_FAILED')

        let missingPath = await write(caseDir, 'app/missing.ts', 'export const missing = true')
        await emitWatchEvent(assetServer, missingPath, 'add')

        let recovered = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(recovered)
        let recoveredBody = await recovered.text()

        assert.match(recoveredBody, /"\.\/broken\.ts"/)
        await assertNoImportMapImport(assetServer, 'app/entry.ts', '/assets/app/broken.ts')
        assert.match(recoveredBody, /entry = true/)
        assert.ok(errorCodes.includes('TRANSFORM_FAILED'))
        assert.ok(errorCodes.includes('IMPORT_RESOLUTION_FAILED'))
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up tsconfig-driven transform changes in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'tsconfig.base.json', {
        compilerOptions: {
          jsx: 'react-jsx',
          jsxImportSource: '@remix-run/component-a',
        },
      })
      await writeJson(caseDir, 'tsconfig.json', {
        extends: './tsconfig.base.json',
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/component-a/jsx-runtime.ts',
        'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("a")',
      )
      await write(
        caseDir,
        'app/node_modules/@remix-run/component-b/jsx-runtime.ts',
        'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("b")',
      )
      await write(caseDir, 'app/entry.tsx', 'export let entry = <section />')

      let assetServer = createWatchedTestServer(caseDir)

      try {
        let before = await assetServer.getPreloads('app/entry.tsx')
        assert.ok(before.some((url) => url.includes('%40remix-run/component-a/jsx-runtime.ts')))

        let tsconfigPath = await writeJson(caseDir, 'tsconfig.base.json', {
          compilerOptions: {
            jsx: 'react-jsx',
            jsxImportSource: '@remix-run/component-b',
          },
        })
        await emitWatchEvent(assetServer, tsconfigPath, 'change')

        let after = await assetServer.getPreloads('app/entry.tsx')

        assert.ok(after.some((url) => url.includes('%40remix-run/component-b/jsx-runtime.ts')))
        assert.ok(!after.some((url) => url.includes('%40remix-run/component-a/jsx-runtime.ts')))
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('ignores tsconfig changes that match watch.ignore in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'tsconfig.base.json', {
        compilerOptions: {
          jsx: 'react-jsx',
          jsxImportSource: '@remix-run/component-a',
        },
      })
      await writeJson(caseDir, 'tsconfig.json', {
        extends: './tsconfig.base.json',
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/component-a/jsx-runtime.ts',
        'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("a")',
      )
      await write(
        caseDir,
        'app/node_modules/@remix-run/component-b/jsx-runtime.ts',
        'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("b")',
      )
      await write(caseDir, 'app/entry.tsx', 'export let entry = <section />')
      let assetServer = createWatchedTestServer(caseDir, {
        watch: {
          ignore: ['tsconfig.base.json'],
        },
      })

      try {
        let before = await assetServer.getPreloads('app/entry.tsx')
        assert.ok(before.some((url) => url.includes('%40remix-run/component-a/jsx-runtime.ts')))

        let tsconfigPath = await writeJson(caseDir, 'tsconfig.base.json', {
          compilerOptions: {
            jsx: 'react-jsx',
            jsxImportSource: '@remix-run/component-b',
          },
        })
        await emitWatchEvent(assetServer, tsconfigPath, 'change')

        let after = await assetServer.getPreloads('app/entry.tsx')
        assert.ok(after.some((url) => url.includes('%40remix-run/component-a/jsx-runtime.ts')))
        assert.ok(!after.some((url) => url.includes('%40remix-run/component-b/jsx-runtime.ts')))
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up tsconfig paths resolution changes in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'tsconfig.json', {
        compilerOptions: {
          baseUrl: '.',
          paths: {
            '#dep': ['./app/dep-a.ts'],
          },
        },
      })
      await write(caseDir, 'app/dep-a.ts', 'export const dep = "a"')
      await write(caseDir, 'app/dep-b.ts', 'export const dep = "b"')
      await write(caseDir, 'app/entry.ts', 'import { dep } from "#dep"\nexport { dep }')

      let assetServer = createWatchedTestServer(caseDir)

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep-a\.ts/,
        )

        let tsconfigPath = await writeJson(caseDir, 'tsconfig.json', {
          compilerOptions: {
            baseUrl: '.',
            paths: {
              '#dep': ['./app/dep-b.ts'],
            },
          },
        })
        await emitWatchEvent(assetServer, tsconfigPath, 'change')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()

        assert.match(afterBody, /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep-b\.ts/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up tsconfig paths when tsconfig.json is added in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = "dep"')
      await write(caseDir, 'app/entry.ts', 'import { dep } from "#dep"\nexport { dep }')
      let assetServer = createWatchedTestServer(caseDir, {
        onError() {
          return
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        await assertInternalServerError(before)

        let tsconfigPath = await writeJson(caseDir, 'tsconfig.json', {
          compilerOptions: {
            baseUrl: '.',
            paths: {
              '#dep': ['./app/dep.ts'],
            },
          },
        })
        await emitWatchEvent(assetServer, tsconfigPath, 'add')

        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        let body = await response.text()

        assert.match(body, /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep\.ts/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('fails tsconfig paths resolution when tsconfig.json is removed in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'tsconfig.json', {
        compilerOptions: {
          baseUrl: '.',
          paths: {
            '#dep': ['./app/dep.ts'],
          },
        },
      })
      await write(caseDir, 'app/dep.ts', 'export const dep = "dep"')
      await write(caseDir, 'app/entry.ts', 'import { dep } from "#dep"\nexport { dep }')
      let errorCodes: string[] = []
      let assetServer = createWatchedTestServer(caseDir, {
        onError(error) {
          if (isAssetServerCompilationError(error)) {
            errorCodes.push(error.code)
          }
        },
      })

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"#dep"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '#dep',
          /\/assets\/app\/dep\.ts/,
        )

        let tsconfigPath = path.join(caseDir, 'tsconfig.json')
        await fs.rm(tsconfigPath)
        await emitWatchEvent(assetServer, tsconfigPath, 'unlink')

        let afterResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(afterResponse)
        let after = {
          code: errorCodes.at(-1),
          status: afterResponse.status,
        }

        assert.equal(after.status, 500)
        assert.equal(after.code, 'IMPORT_RESOLUTION_FAILED')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('converges across repeated tsconfig paths toggles in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'tsconfig.json', {
        compilerOptions: {
          baseUrl: '.',
          paths: {
            '#dep': ['./app/dep-a.ts'],
          },
        },
      })
      await write(caseDir, 'app/dep-a.ts', 'export const dep = "a"')
      await write(caseDir, 'app/dep-b.ts', 'export const dep = "b"')
      await write(caseDir, 'app/entry.ts', 'import { dep } from "#dep"\nexport { dep }')
      let assetServer = createWatchedTestServer(caseDir)

      try {
        for (let index = 0; index < 8; index++) {
          let useA = index % 2 === 0
          let expected = useA ? /\/assets\/app\/dep-a\.ts/ : /\/assets\/app\/dep-b\.ts/
          let tsconfigPath = await writeJson(caseDir, 'tsconfig.json', {
            compilerOptions: {
              baseUrl: '.',
              paths: {
                '#dep': [useA ? './app/dep-a.ts' : './app/dep-b.ts'],
              },
            },
          })
          await emitWatchEvent(assetServer, tsconfigPath, 'change')

          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          let body = await response.text()

          assert.match(body, /"#dep"/)
          await assertImportMapScopeImport(
            assetServer,
            'app/entry.ts',
            '/assets/app/',
            '#dep',
            expected,
          )
        }
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up package resolution changes in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'app/node_modules/@remix-run/__example/package.json', {
        exports: {
          '.': './a.ts',
        },
        name: '@remix-run/__example',
      })
      await write(caseDir, 'app/node_modules/@remix-run/__example/a.ts', 'export const value = "a"')
      await write(caseDir, 'app/node_modules/@remix-run/__example/b.ts', 'export const value = "b"')
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "@remix-run/__example"\nexport { value }',
      )

      let assetServer = createWatchedTestServer(caseDir, {
        allowPackages: ['@remix-run/__example'],
      })

      try {
        let firstResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /"@remix-run\/__example"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '@remix-run/__example',
          /%40remix-run\/__example\/a\.ts/,
        )

        let packageJsonPath = await writeJson(
          caseDir,
          'app/node_modules/@remix-run/__example/package.json',
          {
            exports: {
              '.': './b.ts',
            },
            name: '@remix-run/__example',
          },
        )
        await emitWatchEvent(assetServer, packageJsonPath, 'change')

        let secondResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(secondResponse)
        let secondBody = await secondResponse.text()

        assert.match(secondBody, /"@remix-run\/__example"/)
        await assertImportMapScopeImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/',
          '@remix-run/__example',
          /%40remix-run\/__example\/b\.ts/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('converges across repeated package exports toggles in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await writeJson(caseDir, 'app/node_modules/@remix-run/__example/package.json', {
        exports: {
          '.': './a.ts',
        },
        name: '@remix-run/__example',
      })
      await write(caseDir, 'app/node_modules/@remix-run/__example/a.ts', 'export const value = "a"')
      await write(caseDir, 'app/node_modules/@remix-run/__example/b.ts', 'export const value = "b"')
      await write(
        caseDir,
        'app/entry.ts',
        'import { value } from "@remix-run/__example"\nexport { value }',
      )

      let assetServer = createWatchedTestServer(caseDir, {
        allowPackages: ['@remix-run/__example'],
      })

      try {
        for (let index = 0; index < 8; index++) {
          let useA = index % 2 === 0
          let expected = useA ? /%40remix-run\/__example\/a\.ts/ : /%40remix-run\/__example\/b\.ts/

          let packageJsonPath = await writeJson(
            caseDir,
            'app/node_modules/@remix-run/__example/package.json',
            {
              exports: {
                '.': useA ? './a.ts' : './b.ts',
              },
              name: '@remix-run/__example',
            },
          )
          await emitWatchEvent(assetServer, packageJsonPath, 'change')

          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          let body = await response.text()

          assert.match(body, /"@remix-run\/__example"/)
          await assertImportMapScopeImport(
            assetServer,
            'app/entry.ts',
            '/assets/app/',
            '@remix-run/__example',
            expected,
          )
        }
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('switches extensionless imports to a higher-priority file in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.js', 'export const dep = "js"')
      await write(caseDir, 'app/entry.ts', 'import "./dep"\nexport const entry = true')

      let assetServer = createWatchedTestServer(caseDir)

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"\.\/dep"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/dep',
          /\/assets\/app\/dep\.js/,
        )

        let depPath = await write(caseDir, 'app/dep.ts', 'export const dep = "ts"')
        await emitWatchEvent(assetServer, depPath, 'add')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()

        assert.match(afterBody, /"\.\/dep"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/dep',
          /\/assets\/app\/dep\.ts/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('falls back to the next valid extensionless candidate in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.js', 'export const dep = "js"')
      await write(caseDir, 'app/dep.ts', 'export const dep = "ts"')
      await write(caseDir, 'app/entry.ts', 'import "./dep"\nexport const entry = true')

      let assetServer = createWatchedTestServer(caseDir)

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"\.\/dep"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/dep',
          /\/assets\/app\/dep\.ts/,
        )

        let depPath = path.join(caseDir, 'app/dep.ts')
        await fs.rm(depPath)
        await emitWatchEvent(assetServer, depPath, 'unlink')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()

        assert.match(afterBody, /"\.\/dep"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/dep',
          /\/assets\/app\/dep\.js/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('stops watching a deleted module directory after the module is removed in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/nested/only.ts', 'export const value = 1')
      let assetServer = createWatchedTestServer(caseDir)
      let nestedDir = normalizeWindowsPath(nodeFs.realpathSync(path.join(caseDir, 'app/nested')))
      let appDir = normalizeWindowsPath(nodeFs.realpathSync(path.join(caseDir, 'app')))

      try {
        let response = await get(assetServer, '/assets/app/nested/only.ts')
        assert.ok(response)
        await response.text()

        let beforeTargets = getInternalWatchTargets(assetServer).map((target) =>
          normalizeWindowsPath(target),
        )
        assert.ok(beforeTargets.includes(nestedDir))
        assert.ok(beforeTargets.includes(appDir))

        let deletedPath = path.join(caseDir, 'app/nested/only.ts')
        await fs.rm(deletedPath)
        await emitWatchEvent(assetServer, deletedPath, 'unlink')

        let afterDelete = {
          response: await get(assetServer, '/assets/app/nested/only.ts'),
          targets: getInternalWatchTargets(assetServer).map((target) =>
            normalizeWindowsPath(target),
          ),
        }

        assert.equal(afterDelete.response, null)
        assert.ok(!afterDelete.targets.includes(nestedDir))
        assert.ok(!afterDelete.targets.includes(appDir))
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('stops invalidating caches after close is called in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let assetServer = createWatchedTestServer(caseDir)

      let firstResponse = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(firstResponse)
      assert.match(await firstResponse.text(), /value = 1/)

      await assetServer.close()
      await write(caseDir, 'app/entry.ts', 'export const value = 2')

      let secondResponse = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(secondResponse)
      assert.match(await secondResponse.text(), /value = 1/)
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps extensionless import resolution stable within a fingerprinted build', async () => {
    let caseDir = await makeTmpDir()
    try {
      await fs.mkdir(path.join(caseDir, 'app/dep'), { recursive: true })
      await write(caseDir, 'app/dep/index.js', 'export const dep = "js"')
      await write(caseDir, 'app/entry.ts', 'import "./dep"\nexport const entry = true')

      let assetServer = createTestServer(caseDir, {
        fingerprint: true,
      })

      let before = await getByFile(assetServer, 'app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/dep"/)
      let importMap = await assetServer.getImportMap('app/entry.ts')
      assert.match(importMap.imports['/assets/app/dep'] ?? '', /\/assets\/app\/dep\/index\.@.*\.js/)

      await fs.rm(path.join(caseDir, 'app/dep/index.js'))
      await write(caseDir, 'app/dep/index.ts', 'export const dep = "ts"')

      let after = await getByFile(assetServer, 'app/entry.ts')
      assert.ok(after)
      let afterBody = await after.text()
      assert.match(afterBody, /"\.\/dep"/)
      assert.doesNotMatch(afterBody, /\/assets\/app\/dep\/index\.ts/)
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up dotted extensionless import resolution changes after restart', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/styles.css.js', 'export const styles = "js"')
      await write(caseDir, 'app/entry.ts', 'import "./styles.css"\nexport const entry = true')

      let firstServer = createTestServer(caseDir)

      let before = await get(firstServer, '/assets/app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/styles\.css"/)
      await assertImportMapImport(
        firstServer,
        'app/entry.ts',
        '/assets/app/styles.css',
        /\/assets\/app\/styles\.css\.js/,
      )

      await fs.rm(path.join(caseDir, 'app/styles.css.js'))
      await write(caseDir, 'app/styles.css.ts', 'export const styles = "ts"')

      let secondServer = createTestServer(caseDir)
      let afterRestart = await get(secondServer, '/assets/app/entry.ts')
      assert.ok(afterRestart)
      let afterRestartBody = await afterRestart.text()
      assert.match(afterRestartBody, /"\.\/styles\.css"/)
      await assertImportMapImport(
        secondServer,
        'app/entry.ts',
        '/assets/app/styles.css',
        /\/assets\/app\/styles\.css\.ts/,
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps cached dotted extensionless import resolution stable until restart', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/styles.css.js', 'export const styles = "js"')
      await write(caseDir, 'app/entry.ts', 'import "./styles.css"\nexport const entry = true')

      let assetServer = createTestServer(caseDir)

      let before = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/styles\.css"/)
      await assertImportMapImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/styles.css',
        /\/assets\/app\/styles\.css\.js/,
      )

      await fs.rm(path.join(caseDir, 'app/styles.css.js'))
      await write(caseDir, 'app/styles.css.ts', 'export const styles = "ts"')

      let after = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(after)
      let afterBody = await after.text()
      assert.match(afterBody, /"\.\/styles\.css"/)
      await assertImportMapImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/styles.css',
        /\/assets\/app\/styles\.css\.js/,
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('switches dotted extensionless imports to a higher-priority file in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/styles.css.js', 'export const styles = "js"')
      await write(caseDir, 'app/entry.ts', 'import "./styles.css"\nexport const entry = true')

      let assetServer = createWatchedTestServer(caseDir)

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"\.\/styles\.css"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/styles.css',
          /\/assets\/app\/styles\.css\.js/,
        )

        let stylesPath = await write(caseDir, 'app/styles.css.ts', 'export const styles = "ts"')
        await emitWatchEvent(assetServer, stylesPath, 'add')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()

        assert.match(afterBody, /"\.\/styles\.css"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/styles.css',
          /\/assets\/app\/styles\.css\.ts/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('falls back to the next valid dotted extensionless candidate in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/styles.css.js', 'export const styles = "js"')
      await write(caseDir, 'app/styles.css.ts', 'export const styles = "ts"')
      await write(caseDir, 'app/entry.ts', 'import "./styles.css"\nexport const entry = true')

      let assetServer = createWatchedTestServer(caseDir)

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"\.\/styles\.css"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/styles.css',
          /\/assets\/app\/styles\.css\.ts/,
        )

        let stylesPath = path.join(caseDir, 'app/styles.css.ts')
        await fs.rm(stylesPath)
        await emitWatchEvent(assetServer, stylesPath, 'unlink')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()

        assert.match(afterBody, /"\.\/styles\.css"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/styles.css',
          /\/assets\/app\/styles\.css\.js/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps dotted extensionless import resolution stable within a fingerprinted build', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/styles.css.js', 'export const styles = "js"')
      await write(caseDir, 'app/entry.ts', 'import "./styles.css"\nexport const entry = true')

      let assetServer = createTestServer(caseDir, {
        fingerprint: true,
      })

      let before = await getByFile(assetServer, 'app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/styles\.css"/)
      let importMap = await assetServer.getImportMap('app/entry.ts')
      assert.match(
        importMap.imports['/assets/app/styles.css'] ?? '',
        /\/assets\/app\/styles\.css\.@.*\.js/,
      )

      await fs.rm(path.join(caseDir, 'app/styles.css.js'))
      await write(caseDir, 'app/styles.css.ts', 'export const styles = "ts"')

      let after = await getByFile(assetServer, 'app/entry.ts')
      assert.ok(after)
      let afterBody = await after.text()
      assert.match(afterBody, /"\.\/styles\.css"/)
      assert.doesNotMatch(afterBody, /\/assets\/app\/styles\.css\.ts/)
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up aliased import resolution changes after restart', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = "ts"')
      await write(caseDir, 'app/entry.ts', 'import "./dep.js"\nexport const entry = true')

      let firstServer = createTestServer(caseDir)

      let before = await get(firstServer, '/assets/app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/dep\.js"/)
      await assertImportMapImport(
        firstServer,
        'app/entry.ts',
        '/assets/app/dep.js',
        /\/assets\/app\/dep\.ts/,
      )

      await write(caseDir, 'app/dep.js', 'export const dep = "js"')

      let secondServer = createTestServer(caseDir)
      let afterRestart = await get(secondServer, '/assets/app/entry.ts')
      assert.ok(afterRestart)
      let afterRestartBody = await afterRestart.text()
      assert.match(afterRestartBody, /"\.\/dep\.js"/)
      await assertNoImportMapImport(secondServer, 'app/entry.ts', '/assets/app/dep.js')
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('picks up aliased directory resolution changes after restart', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = "ts"')
      await write(caseDir, 'app/entry.ts', 'import "./dep.js"\nexport const entry = true')

      let firstServer = createTestServer(caseDir)

      let before = await get(firstServer, '/assets/app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/dep\.js"/)
      await assertImportMapImport(
        firstServer,
        'app/entry.ts',
        '/assets/app/dep.js',
        /\/assets\/app\/dep\.ts/,
      )

      await fs.rm(path.join(caseDir, 'app/dep.ts'))
      await write(caseDir, 'app/dep.js/index.js', 'export const dep = "dir"')

      let secondServer = createTestServer(caseDir)
      let afterRestart = await get(secondServer, '/assets/app/entry.ts')
      assert.ok(afterRestart)
      let afterRestartBody = await afterRestart.text()
      assert.match(afterRestartBody, /"\.\/dep\.js"/)
      await assertImportMapImport(
        secondServer,
        'app/entry.ts',
        '/assets/app/dep.js',
        /\/assets\/app\/dep\.js\/index\.js/,
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps cached aliased import resolution stable until restart', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = "ts"')
      await write(caseDir, 'app/entry.ts', 'import "./dep.js"\nexport const entry = true')

      let assetServer = createTestServer(caseDir)

      let before = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/dep\.js"/)
      await assertImportMapImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/dep.js',
        /\/assets\/app\/dep\.ts/,
      )

      await write(caseDir, 'app/dep.js', 'export const dep = "js"')

      let after = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(after)
      let afterBody = await after.text()
      assert.match(afterBody, /"\.\/dep\.js"/)
      await assertImportMapImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/dep.js',
        /\/assets\/app\/dep\.ts/,
      )
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('switches aliased imports to an exact-match file in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = "ts"')
      await write(caseDir, 'app/entry.ts', 'import "./dep.js"\nexport const entry = true')

      let assetServer = createWatchedTestServer(caseDir)

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"\.\/dep\.js"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/dep.js',
          /\/assets\/app\/dep\.ts/,
        )

        let depPath = await write(caseDir, 'app/dep.js', 'export const dep = "js"')
        await emitWatchEvent(assetServer, depPath, 'add')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()

        assert.match(afterBody, /"\.\/dep\.js"/)
        await assertNoImportMapImport(assetServer, 'app/entry.ts', '/assets/app/dep.js')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('falls back to the next valid aliased candidate in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = "ts"')
      await write(caseDir, 'app/dep.js', 'export const dep = "js"')
      await write(caseDir, 'app/entry.ts', 'import "./dep.js"\nexport const entry = true')

      let assetServer = createWatchedTestServer(caseDir)

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"\.\/dep\.js"/)
        await assertNoImportMapImport(assetServer, 'app/entry.ts', '/assets/app/dep.js')

        let depPath = path.join(caseDir, 'app/dep.js')
        await fs.rm(depPath)
        await emitWatchEvent(assetServer, depPath, 'unlink')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()

        assert.match(afterBody, /"\.\/dep\.js"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/dep.js',
          /\/assets\/app\/dep\.ts/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('falls back to an aliased directory candidate in watch mode', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = "ts"')
      await write(caseDir, 'app/entry.ts', 'import "./dep.js"\nexport const entry = true')

      let assetServer = createWatchedTestServer(caseDir)

      try {
        let before = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(before)
        assert.match(await before.text(), /"\.\/dep\.js"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/dep.js',
          /\/assets\/app\/dep\.ts/,
        )

        let depPath = path.join(caseDir, 'app/dep.ts')
        await fs.rm(depPath)
        await emitWatchEvent(assetServer, depPath, 'unlink')
        let depIndexPath = await write(caseDir, 'app/dep.js/index.js', 'export const dep = "dir"')
        await emitWatchEvent(assetServer, depIndexPath, 'add')

        let after = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(after)
        let afterBody = await after.text()

        assert.match(afterBody, /"\.\/dep\.js"/)
        await assertImportMapImport(
          assetServer,
          'app/entry.ts',
          '/assets/app/dep.js',
          /\/assets\/app\/dep\.js\/index\.js/,
        )
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('keeps aliased import resolution stable within a fingerprinted build', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/dep.ts', 'export const dep = "ts"')
      await write(caseDir, 'app/entry.ts', 'import "./dep.js"\nexport const entry = true')

      let assetServer = createTestServer(caseDir, {
        fingerprint: true,
      })

      let before = await getByFile(assetServer, 'app/entry.ts')
      assert.ok(before)
      assert.match(await before.text(), /"\.\/dep\.js"/)
      let importMap = await assetServer.getImportMap('app/entry.ts')
      assert.match(importMap.imports['/assets/app/dep.js'] ?? '', /\/assets\/app\/dep\.@.*\.ts/)

      await write(caseDir, 'app/dep.js', 'export const dep = "js"')

      let after = await getByFile(assetServer, 'app/entry.ts')
      assert.ok(after)
      let afterBody = await after.text()
      assert.match(afterBody, /"\.\/dep\.js"/)
      assert.doesNotMatch(afterBody, /\/assets\/app\/dep\.js/)
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('supports absolute entry-point paths', async () => {
    let entryPath = await write(dir, 'app/entry-abs.ts', 'export const abs = true')
    let assetServer = createTestServer(dir, { fingerprint: true })

    let response = await get(assetServer, await assetServer.getHref(entryPath))
    assert.ok(response)
    assert.equal(response.status, 200)
  })

  it('does not require separate entry-point configuration when fingerprinting', async () => {
    let assetServer = createTestServer(dir, { fingerprint: true })
    assert.ok(assetServer)
  })

  it('treats an empty basePath as root', async () => {
    await write(dir, 'app/entry.ts', 'export const value = 1')

    let assetServer = createAssetServer({
      allowFiles: ['app/**'],
      basePath: '',
      rootDir: dir,
      watch: false,
    })

    let response = await get(assetServer, '/app/entry.ts')
    assert.ok(response)
    assert.equal(response.status, 200)
  })

  it('rethrows unexpected realpath errors for exact file matchers', async () => {
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: ['app/\0allowed-realpath.ts'],
          rootDir: dir,
        }),
      { code: 'ERR_INVALID_ARG_VALUE' },
    )
  })

  it('rejects invalid allowed package names', async () => {
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['.'],
          rootDir: dir,
        }),
      /allowPackages values must be package names/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['..'],
          rootDir: dir,
        }),
      /allowPackages values must be package names/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['@remix-run/__allowed-package/subpath'],
          rootDir: dir,
        }),
      /allowPackages values must be package names/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['@scope/.'],
          rootDir: dir,
        }),
      /allowPackages values must be package names/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['@scope/..'],
          rootDir: dir,
        }),
      /allowPackages values must be package names/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['../@remix-run/__allowed-package'],
          rootDir: dir,
        }),
      /allowPackages values must be package names/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['@remix-run/__allowed-package\\subpath'],
          rootDir: dir,
        }),
      /allowPackages values must be package names/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['@scope'],
          rootDir: dir,
        }),
      /allowPackages values must be package names/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['@scope/@remix-run/__allowed-package/subpath'],
          rootDir: dir,
        }),
      /allowPackages values must be package names/,
    )
  })

  it('does not treat Node builtin names as installed packages', async () => {
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['path'],
          rootDir: dir,
        }),
      /Could not resolve allowed package "path"/,
    )
  })

  it('rejects invalid allowed package dependency names', async () => {
    await writeJson(dir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
      name: '@remix-run/__allowed-package',
      type: 'module',
      dependencies: {
        '..': '1.0.0',
      },
    })

    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['@remix-run/__allowed-package'],
          rootDir: dir,
        }),
      /Dependency "\.\." .* must be a package name/,
    )
  })

  it('rejects invalid allowed optional package dependency names', async () => {
    await writeJson(dir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
      name: '@remix-run/__allowed-package',
      type: 'module',
      optionalDependencies: {
        '@scope/..': '1.0.0',
      },
    })

    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [],
          allowPackages: ['@remix-run/__allowed-package'],
          rootDir: dir,
        }),
      /Optional dependency "@scope\/\.\." .* must be a package name/,
    )
  })

  it('supports absolute allowFiles rules and denyFiles overrides', async () => {
    let allowedPath = await write(dir, 'app/allowed.ts', 'export const allowed = true')
    await write(dir, 'app/blocked.ts', 'export const blocked = true')
    await write(dir, 'app/.dotfile.ts', 'export const dotfile = true')
    let assetServer = createAssetServerForTest({
      allowFiles: [allowedPath, path.join(dir, 'app')],
      denyFiles: [path.join(dir, 'app/blocked.ts')],
      rootDir: dir,
    })

    let allowedResponse = await get(assetServer, '/assets/app/allowed.ts')
    let blockedResponse = await get(assetServer, '/assets/app/blocked.ts')
    let dotfileResponse = await get(assetServer, '/assets/app/.dotfile.ts')
    assert.ok(allowedResponse)
    assert.equal(allowedResponse.status, 200)
    assert.equal(blockedResponse, null)
    assert.ok(dotfileResponse)
    assert.equal(dotfileResponse.status, 200)
  })

  it('uses app and npm mounts by default', async () => {
    await write(dir, 'app/entry.ts', 'export const value = true')
    await write(dir, 'node_modules/pkg/index.ts', 'export const value = true')
    let assetServer = createAssetServerForTest({
      allowFiles: ['app/**', 'node_modules/**'],
      rootDir: dir,
    })

    assert.equal(await assetServer.getHref('app/entry.ts'), '/assets/app/entry.ts')
    assert.equal(await assetServer.getHref('node_modules/pkg/index.ts'), '/assets/npm/pkg/index.ts')
  })

  it('supports mount URL roots with multiple path segments', async () => {
    await write(dir, 'packages/runtime/entry.ts', 'export const value = true')
    let assetServer = createAssetServerForTest({
      allowFiles: ['packages/runtime/**'],
      rootDir: dir,
      mounts: { '/internal/runtime/': 'packages/runtime' },
    })

    let href = await assetServer.getHref('packages/runtime/entry.ts')
    assert.equal(href, '/assets/internal/runtime/entry.ts')

    let response = await get(assetServer, href)
    assert.ok(response)
    assert.equal(response.status, 200)
  })

  it('rejects empty, absolute, or overlapping mounts during startup', () => {
    assert.throws(
      () => createAssetServerForTest({ allowFiles: ['app/**'], rootDir: dir, mounts: {} }),
      /mounts must include at least one entry/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: [path.join(dir, 'app')],
          rootDir: dir,
          mounts: { app: path.join(dir, 'app') },
          fingerprint: true,
          watch: false,
        }),
      /mounts values must be relative to rootDir/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: ['app/**'],
          rootDir: dir,
          mounts: { app: 'app', 'app/routes': 'routes' },
        }),
      /mounts keys must not overlap\. Received "app" and "app\/routes"\./,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: ['app/**'],
          rootDir: dir,
          mounts: { app: 'app', 'app/vendor': 'app/vendor' },
        }),
      /mounts values must not overlap\. Received "app" and "app\/vendor"/,
    )
    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: ['app/**'],
          rootDir: dir,
          mounts: { app: 'app', routes: 'app/routes' },
        }),
      /mounts values must not overlap\. Received "app" and "app\/routes"/,
    )
  })

  it('rejects symlinked overlapping mount file roots during startup', async () => {
    await fs.mkdir(path.join(dir, 'app'), { recursive: true })
    await symlinkDirectory(path.join(dir, 'app'), path.join(dir, 'alias'))

    assert.throws(
      () =>
        createAssetServerForTest({
          allowFiles: ['app/**'],
          rootDir: dir,
          mounts: { app: 'app', alias: 'alias' },
        }),
      /mounts values must not overlap\. Received "app" and "alias", resolving to/,
    )
  })

  it('supports glob-style allowFiles and denyFiles rules', async () => {
    await write(dir, 'app/features/allowed.ts', 'export const allowed = true')
    await write(dir, 'app/features/private/blocked.ts', 'export const blocked = true')
    let assetServer = createAssetServerForTest({
      allowFiles: ['app/**/*.ts'],
      denyFiles: ['app/**/private/**'],
      rootDir: dir,
    })

    let allowedResponse = await get(assetServer, '/assets/app/features/allowed.ts')
    let blockedResponse = await get(assetServer, '/assets/app/features/private/blocked.ts')
    assert.ok(allowedResponse)
    assert.equal(allowedResponse.status, 200)
    assert.equal(blockedResponse, null)
  })

  it('allows package files by package name', async () => {
    await writeJson(dir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
      name: '@remix-run/__allowed-package',
      type: 'module',
      exports: {
        '.': './index.ts',
      },
    })
    await write(
      dir,
      'app/node_modules/@remix-run/__allowed-package/index.ts',
      'export const value = true',
    )
    let assetServer = createAssetServerForTest({
      allowFiles: [],
      allowPackages: ['@remix-run/__allowed-package'],
      rootDir: dir,
      mounts: { node_modules: 'app/node_modules' },
    })

    let response = await get(
      assetServer,
      '/assets/node_modules/@remix-run/__allowed-package/index.ts',
    )
    assert.ok(response)
    assert.equal(response.status, 200)
    let details = await assetServer.getAssetDetails(
      '/assets/node_modules/@remix-run/__allowed-package/index.ts',
    )
    assert.deepEqual(details.access?.allowedBy, {
      kind: 'package',
      value: '@remix-run/__allowed-package',
    })
  })

  it('allows imported package files by package name', async () => {
    await writeJson(dir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
      name: '@remix-run/__allowed-package',
      type: 'module',
      exports: {
        '.': './index.ts',
      },
    })
    await write(
      dir,
      'app/node_modules/@remix-run/__allowed-package/index.ts',
      'export const value = true',
    )
    await write(
      dir,
      'app/entry.ts',
      'import { value } from "@remix-run/__allowed-package"\nexport { value }',
    )
    let assetServer = createAssetServerForTest({
      allowFiles: ['app/entry.ts'],
      allowPackages: ['@remix-run/__allowed-package'],
      rootDir: dir,
    })

    await assertImportMapScopeImport(
      assetServer,
      'app/entry.ts',
      '/assets/app/',
      '@remix-run/__allowed-package',
      /\/assets\/app\/node_modules\/%40remix-run\/__allowed-package\/index\.ts/,
    )
  })

  it('allows package dependency files by package name without prior importer requests', async () => {
    await writeJson(dir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
      name: '@remix-run/__allowed-package',
      type: 'module',
      dependencies: {
        '@remix-run/__dep-of-allowed-package': '1.0.0',
      },
      optionalDependencies: {
        '@remix-run/__optional-dep-of-allowed-package': '1.0.0',
      },
      peerDependencies: {
        '@remix-run/__peer-of-allowed-package': '1.0.0',
      },
      devDependencies: {
        '@remix-run/__dev-dep-of-allowed-package': '1.0.0',
      },
    })
    await writeJson(dir, 'app/node_modules/@remix-run/__dep-of-allowed-package/package.json', {
      name: '@remix-run/__dep-of-allowed-package',
      type: 'module',
      dependencies: {
        '@remix-run/__nested-dep-of-allowed-package': '1.0.0',
      },
    })
    await write(
      dir,
      'app/node_modules/@remix-run/__dep-of-allowed-package/index.ts',
      'export const dep = true',
    )
    await writeJson(
      dir,
      'app/node_modules/@remix-run/__nested-dep-of-allowed-package/package.json',
      {
        name: '@remix-run/__nested-dep-of-allowed-package',
        type: 'module',
      },
    )
    await write(
      dir,
      'app/node_modules/@remix-run/__nested-dep-of-allowed-package/index.ts',
      'export const nestedDep = true',
    )
    await writeJson(
      dir,
      'app/node_modules/@remix-run/__optional-dep-of-allowed-package/package.json',
      {
        name: '@remix-run/__optional-dep-of-allowed-package',
        type: 'module',
      },
    )
    await write(
      dir,
      'app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
      'export const optionalDep = true',
    )
    await writeJson(dir, 'app/node_modules/@remix-run/__peer-of-allowed-package/package.json', {
      name: '@remix-run/__peer-of-allowed-package',
      type: 'module',
    })
    await write(
      dir,
      'app/node_modules/@remix-run/__peer-of-allowed-package/index.ts',
      'export const peer = true',
    )
    await writeJson(dir, 'app/node_modules/@remix-run/__dev-dep-of-allowed-package/package.json', {
      name: '@remix-run/__dev-dep-of-allowed-package',
      type: 'module',
    })
    await write(
      dir,
      'app/node_modules/@remix-run/__dev-dep-of-allowed-package/index.ts',
      'export const dev = true',
    )

    let createServer = () =>
      createAssetServerForTest({
        allowFiles: [],
        allowPackages: ['@remix-run/__allowed-package'],
        rootDir: dir,
      })

    let firstAssetServer = createServer()
    await firstAssetServer.close()

    let restartedAssetServer = createServer()
    try {
      let dependencyResponse = await get(
        restartedAssetServer,
        '/assets/app/node_modules/@remix-run/__dep-of-allowed-package/index.ts',
      )
      let nestedDependencyResponse = await get(
        restartedAssetServer,
        '/assets/app/node_modules/@remix-run/__nested-dep-of-allowed-package/index.ts',
      )
      let optionalDependencyResponse = await get(
        restartedAssetServer,
        '/assets/app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
      )
      let peerDependencyResponse = await get(
        restartedAssetServer,
        '/assets/app/node_modules/@remix-run/__peer-of-allowed-package/index.ts',
      )
      let devDependencyResponse = await get(
        restartedAssetServer,
        '/assets/app/node_modules/@remix-run/__dev-dep-of-allowed-package/index.ts',
      )

      assert.ok(dependencyResponse)
      assert.equal(dependencyResponse.status, 200)
      assert.ok(nestedDependencyResponse)
      assert.equal(nestedDependencyResponse.status, 200)
      assert.ok(optionalDependencyResponse)
      assert.equal(optionalDependencyResponse.status, 200)
      assert.equal(peerDependencyResponse, null)
      assert.equal(devDependencyResponse, null)
    } finally {
      await restartedAssetServer.close()
    }
  })

  it('does not allow installed package files outside allowed package dependencies', async () => {
    let caseDir = await makeTmpDir()
    let assetServer: AssetServer<AssetRequestTransformMap> | null = null
    try {
      await writeJson(caseDir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
        name: '@remix-run/__allowed-package',
        type: 'module',
        dependencies: {
          '@remix-run/__dep-of-allowed-package': '1.0.0',
        },
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/__allowed-package/index.ts',
        'export const value = true',
      )
      await writeJson(
        caseDir,
        'app/node_modules/@remix-run/__dep-of-allowed-package/package.json',
        {
          name: '@remix-run/__dep-of-allowed-package',
          type: 'module',
        },
      )
      await write(
        caseDir,
        'app/node_modules/@remix-run/__dep-of-allowed-package/index.ts',
        'export const dep = true',
      )
      await writeJson(caseDir, 'app/node_modules/@remix-run/__non-allowed-package/package.json', {
        name: '@remix-run/__non-allowed-package',
        type: 'module',
        dependencies: {
          '@remix-run/__dep-of-non-allowed-package': '1.0.0',
        },
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/__non-allowed-package/index.ts',
        'export const nonAllowed = true',
      )
      await writeJson(
        caseDir,
        'app/node_modules/@remix-run/__dep-of-non-allowed-package/package.json',
        {
          name: '@remix-run/__dep-of-non-allowed-package',
          type: 'module',
        },
      )
      await write(
        caseDir,
        'app/node_modules/@remix-run/__dep-of-non-allowed-package/index.ts',
        'export const depOfNonAllowed = true',
      )

      assetServer = createAssetServerForTest({
        allowFiles: [],
        allowPackages: ['@remix-run/__allowed-package'],
        rootDir: caseDir,
      })

      let allowedPackageResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__allowed-package/index.ts',
      )
      let allowedDependencyResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__dep-of-allowed-package/index.ts',
      )
      let nonAllowedPackageResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__non-allowed-package/index.ts',
      )
      let nonAllowedDependencyResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__dep-of-non-allowed-package/index.ts',
      )

      assert.ok(allowedPackageResponse)
      assert.equal(allowedPackageResponse.status, 200)
      assert.ok(allowedDependencyResponse)
      assert.equal(allowedDependencyResponse.status, 200)
      assert.equal(nonAllowedPackageResponse, null)
      assert.equal(nonAllowedDependencyResponse, null)
      let currentAssetServer = assetServer
      assert.ok(currentAssetServer)
      await assert.rejects(
        () =>
          currentAssetServer.getHref('app/node_modules/@remix-run/__non-allowed-package/index.ts'),
        /not allowed by the asset server access configuration/,
      )
    } finally {
      await assetServer?.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('does not allow installed peer dependency files unless they are explicitly allowed', async () => {
    let caseDir = await makeTmpDir()
    let assetServer: AssetServer<AssetRequestTransformMap> | null = null
    try {
      await writeJson(caseDir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
        name: '@remix-run/__allowed-package',
        type: 'module',
        peerDependencies: {
          '@remix-run/__peer-of-allowed-package': '1.0.0',
        },
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/__allowed-package/index.ts',
        'import { peer } from "@remix-run/__peer-of-allowed-package"\nexport { peer }',
      )
      await writeJson(
        caseDir,
        'app/node_modules/@remix-run/__peer-of-allowed-package/package.json',
        {
          name: '@remix-run/__peer-of-allowed-package',
          type: 'module',
        },
      )
      await write(
        caseDir,
        'app/node_modules/@remix-run/__peer-of-allowed-package/index.ts',
        'export const peer = true',
      )
      let errors: unknown[] = []

      assetServer = createAssetServerForTest({
        allowFiles: [],
        allowPackages: ['@remix-run/__allowed-package'],
        onError(error) {
          errors.push(error)
          return new Response('Blocked import', { status: 500 })
        },
        rootDir: caseDir,
      })

      let peerDependencyResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__peer-of-allowed-package/index.ts',
      )
      let importerResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__allowed-package/index.ts',
      )

      assert.equal(peerDependencyResponse, null)
      assert.ok(importerResponse)
      assert.equal(importerResponse.status, 500)
      assert.equal(await importerResponse.text(), 'Blocked import')
      assert.equal(errors.length, 1)
      assert.ok(isAssetServerCompilationError(errors[0]))
      assert.equal(errors[0].code, 'IMPORT_NOT_ALLOWED')
      assert.match(errors[0].message, /Import "@remix-run\/__peer-of-allowed-package"/)
      let currentAssetServer = assetServer
      assert.ok(currentAssetServer)
      await assert.rejects(
        () =>
          currentAssetServer.getHref(
            'app/node_modules/@remix-run/__peer-of-allowed-package/index.ts',
          ),
        /not allowed by the asset server access configuration/,
      )
    } finally {
      await assetServer?.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('allows peer dependency files when they are explicitly allowed by package name', async () => {
    await writeJson(dir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
      name: '@remix-run/__allowed-package',
      type: 'module',
      peerDependencies: {
        '@remix-run/__peer-of-allowed-package': '1.0.0',
      },
    })
    await writeJson(dir, 'app/node_modules/@remix-run/__peer-of-allowed-package/package.json', {
      name: '@remix-run/__peer-of-allowed-package',
      type: 'module',
    })
    await write(
      dir,
      'app/node_modules/@remix-run/__peer-of-allowed-package/index.ts',
      'export const peer = true',
    )
    let assetServer = createAssetServerForTest({
      allowFiles: [],
      allowPackages: ['@remix-run/__allowed-package', '@remix-run/__peer-of-allowed-package'],
      rootDir: dir,
    })

    let response = await get(
      assetServer,
      '/assets/app/node_modules/@remix-run/__peer-of-allowed-package/index.ts',
    )
    assert.ok(response)
    assert.equal(response.status, 200)
  })

  it('updates allowed package dependencies when workspace lockfiles change in watch mode', async () => {
    let caseDir = await makeTmpDir()
    let assetServer: AssetServer<AssetRequestTransformMap> | null = null
    try {
      await write(caseDir, 'pnpm-lock.yaml', 'lockfile')
      await writeJson(caseDir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
        name: '@remix-run/__allowed-package',
        type: 'module',
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/__allowed-package/index.ts',
        'export const value = true',
      )

      assetServer = createWatchedTestServer(caseDir, {
        allowFiles: [],
        allowPackages: ['@remix-run/__allowed-package'],
      })

      let beforeResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__new-dep-of-allowed-package/index.ts',
      )
      assert.equal(beforeResponse, null)

      await writeJson(caseDir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
        name: '@remix-run/__allowed-package',
        type: 'module',
        dependencies: {
          '@remix-run/__new-dep-of-allowed-package': '1.0.0',
        },
      })
      await writeJson(
        caseDir,
        'app/node_modules/@remix-run/__new-dep-of-allowed-package/package.json',
        {
          name: '@remix-run/__new-dep-of-allowed-package',
          type: 'module',
        },
      )
      await write(
        caseDir,
        'app/node_modules/@remix-run/__new-dep-of-allowed-package/index.ts',
        'export const dep = true',
      )
      let appPackageJsonPath = await writeJson(caseDir, 'package.json', {
        dependencies: {
          '@remix-run/__allowed-package': '1.0.0',
        },
      })
      await emitWatchEvent(assetServer, appPackageJsonPath, 'change')

      let unchangedResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__new-dep-of-allowed-package/index.ts',
      )
      assert.equal(unchangedResponse, null)

      let lockfilePath = await write(caseDir, 'pnpm-lock.yaml', 'changed')
      await emitWatchEvent(assetServer, lockfilePath, 'change')

      let afterResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__new-dep-of-allowed-package/index.ts',
      )
      assert.ok(afterResponse)
      assert.equal(afterResponse.status, 200)
    } finally {
      await assetServer?.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('watches workspace package state files for allowed packages without watching all of node_modules', async () => {
    let caseDir = await makeTmpDir()
    let assetServer: AssetServer<AssetRequestTransformMap> | null = null
    try {
      await write(caseDir, 'pnpm-lock.yaml', 'lockfile')
      await writeJson(caseDir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
        name: '@remix-run/__allowed-package',
        type: 'module',
      })

      assetServer = createWatchedTestServer(caseDir, {
        allowFiles: [],
        allowPackages: ['@remix-run/__allowed-package'],
      })

      let targets = getInternalWatchTargets(assetServer).map((target) =>
        normalizeWindowsPath(target),
      )
      assert.ok(targets.includes(normalizeWindowsPath(nodeFs.realpathSync(caseDir))))
      assert.ok(
        !targets.includes(
          normalizeWindowsPath(nodeFs.realpathSync(path.join(caseDir, 'app/node_modules'))),
        ),
      )
    } finally {
      await assetServer?.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('does not watch package state files for allowed packages when no package manager root is found', async () => {
    let caseDir = await makeTmpDir()
    let assetServer: AssetServer<AssetRequestTransformMap> | null = null
    try {
      await writeJson(caseDir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
        name: '@remix-run/__allowed-package',
        type: 'module',
      })

      assetServer = createWatchedTestServer(caseDir, {
        allowFiles: [],
        allowPackages: ['@remix-run/__allowed-package'],
      })

      let targets = getInternalWatchTargets(assetServer).map((target) =>
        normalizeWindowsPath(target),
      )
      assert.ok(!targets.includes(normalizeWindowsPath(nodeFs.realpathSync(caseDir))))
      assert.ok(
        !targets.includes(normalizeWindowsPath(nodeFs.realpathSync(path.join(caseDir, 'app')))),
      )
      assert.ok(
        !targets.includes(
          normalizeWindowsPath(nodeFs.realpathSync(path.join(caseDir, 'app/node_modules'))),
        ),
      )
    } finally {
      await assetServer?.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('updates installed optional package dependencies when workspace lockfiles change in watch mode', async () => {
    let caseDir = await makeTmpDir()
    let assetServer: AssetServer<AssetRequestTransformMap> | null = null
    try {
      await write(caseDir, 'pnpm-lock.yaml', 'lockfile')
      await writeJson(caseDir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
        name: '@remix-run/__allowed-package',
        type: 'module',
        optionalDependencies: {
          '@remix-run/__optional-dep-of-allowed-package': '1.0.0',
        },
      })
      await write(
        caseDir,
        'app/node_modules/@remix-run/__allowed-package/index.ts',
        'export const value = true',
      )

      assetServer = createWatchedTestServer(caseDir, {
        allowFiles: [],
        allowPackages: ['@remix-run/__allowed-package'],
      })

      let beforeResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
      )
      assert.equal(beforeResponse, null)

      await writeJson(
        caseDir,
        'app/node_modules/@remix-run/__optional-dep-of-allowed-package/package.json',
        {
          name: '@remix-run/__optional-dep-of-allowed-package',
          type: 'module',
        },
      )
      await write(
        caseDir,
        'app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
        'export const optionalDep = true',
      )
      let installStatePath = await write(caseDir, 'app/node_modules/.install-state', 'changed')
      await emitWatchEvent(assetServer, installStatePath, 'change')

      let unchangedResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
      )
      assert.equal(unchangedResponse, null)

      let lockfilePath = await write(caseDir, 'pnpm-lock.yaml', 'changed')
      await emitWatchEvent(assetServer, lockfilePath, 'change')

      let afterResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
      )
      assert.ok(afterResponse)
      assert.equal(afterResponse.status, 200)
    } finally {
      await assetServer?.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('traverses out of a nested asset server root to watch workspace lockfiles', async () => {
    let caseDir = await makeTmpDir()
    let workspaceDir = path.join(caseDir, 'workspace')
    let appDir = path.join(workspaceDir, 'packages/app')
    let assetServer: AssetServer<AssetRequestTransformMap> | null = null
    try {
      await write(caseDir, 'workspace/pnpm-lock.yaml', 'lockfile')
      await writeJson(
        caseDir,
        'workspace/packages/app/app/node_modules/@remix-run/__allowed-package/package.json',
        {
          name: '@remix-run/__allowed-package',
          type: 'module',
          optionalDependencies: {
            '@remix-run/__optional-dep-of-allowed-package': '1.0.0',
          },
        },
      )
      await write(
        caseDir,
        'workspace/packages/app/app/node_modules/@remix-run/__allowed-package/index.ts',
        'export const value = true',
      )

      assetServer = createWatchedTestServer(appDir, {
        allowFiles: [],
        allowPackages: ['@remix-run/__allowed-package'],
      })

      let targets = getInternalWatchTargets(assetServer).map((target) =>
        normalizeWindowsPath(target),
      )
      assert.ok(targets.includes(normalizeWindowsPath(nodeFs.realpathSync(workspaceDir))))
      assert.ok(!targets.includes(normalizeWindowsPath(nodeFs.realpathSync(appDir))))
      assert.ok(
        !targets.includes(
          normalizeWindowsPath(nodeFs.realpathSync(path.join(appDir, 'app/node_modules'))),
        ),
      )

      let beforeResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
      )
      assert.equal(beforeResponse, null)

      await writeJson(
        caseDir,
        'workspace/packages/app/app/node_modules/@remix-run/__optional-dep-of-allowed-package/package.json',
        {
          name: '@remix-run/__optional-dep-of-allowed-package',
          type: 'module',
        },
      )
      await write(
        caseDir,
        'workspace/packages/app/app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
        'export const optionalDep = true',
      )
      let appPackageJsonPath = await writeJson(caseDir, 'workspace/packages/app/package.json', {
        dependencies: {
          '@remix-run/__allowed-package': '1.0.0',
        },
      })
      await emitWatchEvent(assetServer, appPackageJsonPath, 'change')

      let unchangedResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
      )
      assert.equal(unchangedResponse, null)

      let lockfilePath = await write(caseDir, 'workspace/pnpm-lock.yaml', 'changed')
      await emitWatchEvent(assetServer, lockfilePath, 'change')

      let afterResponse = await get(
        assetServer,
        '/assets/app/node_modules/@remix-run/__optional-dep-of-allowed-package/index.ts',
      )
      assert.ok(afterResponse)
      assert.equal(afterResponse.status, 200)
    } finally {
      await assetServer?.close()
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('applies denyFiles rules to allowed package files', async () => {
    await writeJson(dir, 'app/node_modules/@remix-run/__allowed-package/package.json', {
      name: '@remix-run/__allowed-package',
      type: 'module',
    })
    await write(
      dir,
      'app/node_modules/@remix-run/__allowed-package/public.ts',
      'export const value = true',
    )
    await write(
      dir,
      'app/node_modules/@remix-run/__allowed-package/private.ts',
      'export const secret = true',
    )
    let assetServer = createAssetServerForTest({
      allowFiles: [],
      allowPackages: ['@remix-run/__allowed-package'],
      denyFiles: ['app/node_modules/@remix-run/__allowed-package/private.ts'],
      rootDir: dir,
      mounts: { node_modules: 'app/node_modules' },
    })

    let publicResponse = await get(
      assetServer,
      '/assets/node_modules/@remix-run/__allowed-package/public.ts',
    )
    let privateResponse = await get(
      assetServer,
      '/assets/node_modules/@remix-run/__allowed-package/private.ts',
    )
    assert.ok(publicResponse)
    assert.equal(publicResponse.status, 200)
    assert.equal(privateResponse, null)
  })

  it('applies denyFiles rules to allowed package realpaths', async () => {
    let packageStoreRelPath =
      'app/node_modules/.pnpm/@remix-run+__allowed-package@1.0.0/node_modules/@remix-run/__allowed-package'
    let packageStoreUrlPath =
      '/assets/node_modules/.pnpm/@remix-run+__allowed-package@1.0.0/node_modules/@remix-run/__allowed-package'
    let packageLinkRelPath = 'app/node_modules/@remix-run/__allowed-package'
    await writeJson(dir, `${packageStoreRelPath}/package.json`, {
      name: '@remix-run/__allowed-package',
      type: 'module',
    })
    await write(dir, `${packageStoreRelPath}/public.ts`, 'export const value = true')
    await write(dir, `${packageStoreRelPath}/secret.ts`, 'export const secret = true')
    await symlinkDirectory(path.join(dir, packageStoreRelPath), path.join(dir, packageLinkRelPath))
    let assetServer = createAssetServerForTest({
      allowFiles: [],
      allowPackages: ['@remix-run/__allowed-package'],
      denyFiles: ['app/node_modules/**/@remix-run/__allowed-package/secret.ts'],
      rootDir: dir,
      mounts: { node_modules: 'app/node_modules' },
    })

    let publicResponse = await get(assetServer, `${packageStoreUrlPath}/public.ts`)
    let secretResponse = await get(assetServer, `${packageStoreUrlPath}/secret.ts`)

    assert.ok(publicResponse)
    assert.equal(publicResponse.status, 200)
    assert.equal(secretResponse, null)
  })

  it('allows pnpm package realpaths by package name', async () => {
    let allowedPackageStorePath = path.join(
      dir,
      'app/node_modules/.pnpm/@remix-run+__allowed-package@1.0.0/node_modules/@remix-run/__allowed-package',
    )
    await writeJson(
      dir,
      'app/node_modules/.pnpm/@remix-run+__allowed-package@1.0.0/node_modules/@remix-run/__allowed-package/package.json',
      {
        name: '@remix-run/__allowed-package',
        type: 'module',
        exports: {
          '.': './index.ts',
        },
      },
    )
    await write(
      dir,
      'app/node_modules/.pnpm/@remix-run+__allowed-package@1.0.0/node_modules/@remix-run/__allowed-package/index.ts',
      'export const value = true',
    )
    await symlinkDirectory(
      allowedPackageStorePath,
      path.join(dir, 'app/node_modules/@remix-run/__allowed-package'),
    )
    await write(
      dir,
      'app/entry.ts',
      'import { value } from "@remix-run/__allowed-package"\nexport { value }',
    )
    let assetServer = createAssetServerForTest({
      allowFiles: ['app/entry.ts'],
      allowPackages: ['@remix-run/__allowed-package'],
      rootDir: dir,
    })

    await assertImportMapScopeImport(
      assetServer,
      'app/entry.ts',
      '/assets/app/',
      '@remix-run/__allowed-package',
      /\/assets\/app\/node_modules\/\.pnpm\/%40remix-run%2B__allowed-package%401\.0\.0\/node_modules\/%40remix-run\/__allowed-package\/index\.ts/,
    )
  })

  it('serves a virtual store outside rootDir listed in node_modules/.modules.yaml', async () => {
    let projectDir = await makeTmpDir()
    let storeDir = await makeTmpDir()
    try {
      await writeVirtualStorePackage(projectDir, storeDir)
      let relativeStoreDir = normalizeWindowsPath(
        path.relative(path.join(projectDir, 'node_modules'), storeDir),
      )
      await write(
        projectDir,
        'node_modules/.modules.yaml',
        `hoistPattern:\n  - '*'\nvirtualStoreDir: ${relativeStoreDir}\nvirtualStoreDirMaxLength: 120\n`,
      )
      let assetServer = createAssetServerForTest({
        allowFiles: ['app/entry.ts'],
        allowPackages: ['@remix-run/__allowed-package'],
        rootDir: projectDir,
      })

      let packageUrl = await assertImportMapScopeImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/',
        '@remix-run/__allowed-package',
        /\/assets\/__@remix\/virtual-store\//,
      )
      assert.equal(packageUrl, `/assets/__@remix/virtual-store/${virtualStorePackageUrlPath}`)
      let packageResponse = await get(assetServer, packageUrl)
      assert.ok(packageResponse)
      assert.equal(packageResponse.status, 200)
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true })
      await fs.rm(storeDir, { recursive: true, force: true })
    }
  })

  it('reads an absolute virtual store directory from a JSON node_modules/.modules.yaml', async () => {
    let projectDir = await makeTmpDir()
    let storeDir = await makeTmpDir()
    try {
      await writeVirtualStorePackage(projectDir, storeDir)
      await writeJson(projectDir, 'node_modules/.modules.yaml', {
        virtualStoreDir: storeDir,
        virtualStoreDirMaxLength: 120,
      })
      let assetServer = createAssetServerForTest({
        allowFiles: ['app/entry.ts'],
        allowPackages: ['@remix-run/__allowed-package'],
        rootDir: projectDir,
      })

      let packageUrl = await assertImportMapScopeImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/',
        '@remix-run/__allowed-package',
        /\/assets\/__@remix\/virtual-store\//,
      )
      assert.equal(packageUrl, `/assets/__@remix/virtual-store/${virtualStorePackageUrlPath}`)
      let packageResponse = await get(assetServer, packageUrl)
      assert.ok(packageResponse)
      assert.equal(packageResponse.status, 200)
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true })
      await fs.rm(storeDir, { recursive: true, force: true })
    }
  })

  it('leaves a package outside every mount unserved without a node_modules/.modules.yaml', async () => {
    let projectDir = await makeTmpDir()
    let storeDir = await makeTmpDir()
    try {
      await writeVirtualStorePackage(projectDir, storeDir)
      let receivedError: unknown
      let assetServer = createAssetServerForTest({
        allowFiles: ['app/entry.ts'],
        allowPackages: ['@remix-run/__allowed-package'],
        rootDir: projectDir,
        onError(error) {
          receivedError = error
        },
      })

      let response = await get(assetServer, '/assets/app/entry.ts')
      assert.ok(response)
      await assertInternalServerError(response)
      assert.ok(isAssetServerCompilationError(receivedError))
      assert.equal(receivedError.code, 'IMPORT_OUTSIDE_MOUNTS')
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true })
      await fs.rm(storeDir, { recursive: true, force: true })
    }
  })

  it('does not mount a virtual store that a configured mount already covers', async () => {
    let projectDir = await makeTmpDir()
    try {
      await writeVirtualStorePackage(projectDir, path.join(projectDir, 'node_modules/.pnpm'))
      await write(
        projectDir,
        'node_modules/.modules.yaml',
        'virtualStoreDir: .pnpm\nvirtualStoreDirMaxLength: 120\n',
      )
      let assetServer = createAssetServerForTest({
        allowFiles: ['app/entry.ts'],
        allowPackages: ['@remix-run/__allowed-package'],
        rootDir: projectDir,
      })

      let packageUrl = await assertImportMapScopeImport(
        assetServer,
        'app/entry.ts',
        '/assets/app/',
        '@remix-run/__allowed-package',
        /\/assets\/npm\/\.pnpm\//,
      )
      assert.equal(packageUrl, `/assets/npm/.pnpm/${virtualStorePackageUrlPath}`)
      let packageResponse = await get(assetServer, packageUrl)
      assert.ok(packageResponse)
      assert.equal(packageResponse.status, 200)
      assert.equal(
        await get(assetServer, `/assets/__@remix/virtual-store/${virtualStorePackageUrlPath}`),
        null,
        'Expected no virtual store mount for a store the npm mount already covers',
      )
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true })
    }
  })

  it('does not allow other installed copies of transitive dependencies by package name', async () => {
    let depOfAllowedPackageStorePath = path.join(
      dir,
      'app/node_modules/.pnpm/@remix-run+__dep-of-allowed-package@1.0.0/node_modules/@remix-run/__dep-of-allowed-package',
    )
    let otherDepOfAllowedPackageStorePath = path.join(
      dir,
      'app/node_modules/.pnpm/@remix-run+__dep-of-allowed-package@2.0.0/node_modules/@remix-run/__dep-of-allowed-package',
    )
    await writeJson(
      dir,
      'app/node_modules/.pnpm/@remix-run+__allowed-package@1.0.0/node_modules/@remix-run/__allowed-package/package.json',
      {
        name: '@remix-run/__allowed-package',
        type: 'module',
        dependencies: {
          '@remix-run/__dep-of-allowed-package': '1.0.0',
        },
      },
    )
    await writeJson(
      dir,
      'app/node_modules/.pnpm/@remix-run+__dep-of-allowed-package@1.0.0/node_modules/@remix-run/__dep-of-allowed-package/package.json',
      {
        name: '@remix-run/__dep-of-allowed-package',
        type: 'module',
      },
    )
    await write(
      dir,
      'app/node_modules/.pnpm/@remix-run+__dep-of-allowed-package@1.0.0/node_modules/@remix-run/__dep-of-allowed-package/index.ts',
      'export const allowedDep = true',
    )
    await writeJson(
      dir,
      'app/node_modules/.pnpm/@remix-run+__dep-of-allowed-package@2.0.0/node_modules/@remix-run/__dep-of-allowed-package/package.json',
      {
        name: '@remix-run/__dep-of-allowed-package',
        type: 'module',
      },
    )
    await write(
      dir,
      'app/node_modules/.pnpm/@remix-run+__dep-of-allowed-package@2.0.0/node_modules/@remix-run/__dep-of-allowed-package/index.ts',
      'export const otherDep = true',
    )
    await symlinkDirectory(
      path.join(
        dir,
        'app/node_modules/.pnpm/@remix-run+__allowed-package@1.0.0/node_modules/@remix-run/__allowed-package',
      ),
      path.join(dir, 'app/node_modules/@remix-run/__allowed-package'),
    )
    await symlinkDirectory(
      depOfAllowedPackageStorePath,
      path.join(
        dir,
        'app/node_modules/.pnpm/@remix-run+__allowed-package@1.0.0/node_modules/@remix-run/__dep-of-allowed-package',
      ),
    )
    await symlinkDirectory(
      otherDepOfAllowedPackageStorePath,
      path.join(dir, 'app/node_modules/@remix-run/__dep-of-allowed-package'),
    )
    let assetServer = createAssetServerForTest({
      allowFiles: [],
      allowPackages: ['@remix-run/__allowed-package'],
      rootDir: dir,
      mounts: { node_modules: 'app/node_modules' },
    })

    let allowedDependencyResponse = await get(
      assetServer,
      '/assets/node_modules/.pnpm/@remix-run+__dep-of-allowed-package@1.0.0/node_modules/@remix-run/__dep-of-allowed-package/index.ts',
    )
    let otherDependencyResponse = await get(
      assetServer,
      '/assets/node_modules/.pnpm/@remix-run+__dep-of-allowed-package@2.0.0/node_modules/@remix-run/__dep-of-allowed-package/index.ts',
    )
    let appDependencyResponse = await get(
      assetServer,
      '/assets/node_modules/@remix-run/__dep-of-allowed-package/index.ts',
    )

    assert.ok(allowedDependencyResponse)
    assert.equal(allowedDependencyResponse.status, 200)
    assert.equal(otherDependencyResponse, null)
    assert.equal(appDependencyResponse, null)
  })

  it('matches dot-prefixed files and directories in glob-style allowFiles rules', async () => {
    await write(dir, 'app/.dotfile.ts', 'export const dotfile = true')
    await write(dir, 'node_modules/.dotdir/example/index.ts', 'export const dotdir = true')
    let assetServer = createAssetServerForTest({
      allowFiles: ['app/**/*', 'node_modules/**/*'],
      rootDir: dir,
    })

    let dotfileResponse = await get(assetServer, '/assets/app/.dotfile.ts')
    let dotdirResponse = await get(assetServer, '/assets/npm/.dotdir/example/index.ts')
    assert.ok(dotfileResponse)
    assert.equal(dotfileResponse.status, 200)
    assert.ok(dotdirResponse)
    assert.equal(dotdirResponse.status, 200)
  })

  it('does not call onError for denied direct requests', async () => {
    await write(dir, 'app/blocked.ts', 'export const blocked = true')
    let receivedError: unknown
    let assetServer = createAssetServerForTest({
      allowFiles: ['app/**'],
      denyFiles: ['app/blocked.ts'],
      rootDir: dir,
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/blocked.ts')
    assert.equal(response, null)
    assert.equal(receivedError, undefined)
  })

  it('minifies output when requested', async () => {
    await write(
      dir,
      'app/entry.ts',
      'export function greet(name: string) {\n  return "Hello " + name\n}\n',
    )
    let assetServer = createTestServer(dir, { minify: true })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    let body = await response.text()
    assert.ok(body.length < 60, `expected minified output, got:\n${body}`)
  })

  it('lowers syntax to the configured ECMAScript target', async () => {
    await write(
      dir,
      'app/entry.ts',
      'const data: { nested?: number } | null = { nested: 1 }\nexport let value = data?.nested ?? 0\n',
    )
    let assetServer = createTestServer(dir, {
      minify: true,
      target: {
        es: '2019',
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    // ?? and ?. are not supported by the specified target
    assert.doesNotMatch(body, /\?\?|\?\./)
    assert.match(body, /void 0/)
  })

  it('lowers syntax to the configured browser target object', async () => {
    await write(
      dir,
      'app/entry.ts',
      'const data: { nested?: number } | null = { nested: 1 }\nexport let value = data?.nested ?? 0\n',
    )
    let assetServer = createTestServer(dir, {
      target: {
        chrome: '79',
      },
      minify: true,
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.doesNotMatch(body, /\?\?|\?\./)
    assert.match(body, /void 0/)
  })

  it('serves injected helpers while preserving authored imports of the same package', async () => {
    await writeJson(dir, 'app/node_modules/@oxc-project/runtime/package.json', {
      name: '@oxc-project/runtime',
    })
    await write(
      dir,
      'app/node_modules/@oxc-project/runtime/src/helpers/esm/classPrivateMethodInitSpec.js',
      'export default "user-runtime-helper"',
    )
    await write(
      dir,
      'app/entry.ts',
      [
        'import helper from "@oxc-project/runtime/src/helpers/esm/classPrivateMethodInitSpec.js"',
        'void helper',
        'export class Example {',
        '  #value = 1',
        '  #getValue() {',
        '    return this.#value',
        '  }',
        '  value() {',
        '    return this.#getValue()',
        '  }',
        '}',
      ].join('\n'),
    )
    let assetServer = createTestServer(dir, {
      target: {
        es: '2020',
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    assert.equal(response.status, 200)

    let body = await response.text()
    let importMap = await assetServer.getImportMap('app/entry.ts')

    assert.doesNotMatch(body, /~oxc-project\/runtime/)
    assert.match(
      body,
      /from ["']@oxc-project\/runtime\/src\/helpers\/esm\/classPrivateMethodInitSpec\.js["']/,
    )
    assert.equal(
      importMap.scopes?.['/assets/app/']?.[
        '@oxc-project/runtime/src/helpers/esm/classPrivateMethodInitSpec.js'
      ],
      '/assets/app/node_modules/%40oxc-project/runtime/src/helpers/esm/classPrivateMethodInitSpec.js',
    )
    assert.match(
      importMap.scopes?.['/assets/app/']?.[
        '@oxc-project/runtime/helpers/classPrivateMethodInitSpec'
      ] ?? '',
      /\/assets\/__@remix\/injected\/@oxc-project\/runtime\/src\/helpers\/esm\/classPrivateMethodInitSpec\.js/,
    )

    let servedUrls = await assertRecursivelyServedImports(assetServer, ['/assets/app/entry.ts'])
    assert.deepEqual(servedUrls, new Set(['/assets/app/entry.ts']))
  })

  it('does not inherit target from tsconfig', async () => {
    await writeJson(dir, 'app/tsconfig.json', {
      compilerOptions: {
        target: 'es2019',
      },
    })
    await write(
      dir,
      'app/entry.ts',
      'const data: { nested?: number } | null = { nested: 1 }\nexport let value = data?.nested ?? 0\n',
    )
    let assetServer = createTestServer(dir)

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    let body = await response.text()

    assert.match(body, /\?\?/)
    assert.match(body, /\?\./)
  })

  describe('tsconfig transform support', () => {
    it('supports jsxImportSource with the automatic JSX runtime', async () => {
      await withTsconfigTransformCase(
        {
          'tsconfig.json': {
            compilerOptions: {
              jsx: 'react-jsx',
              jsxImportSource: '@remix-run/component',
            },
          },
          'app/node_modules/@remix-run/component/jsx-runtime.ts':
            'export function jsx() {}\nexport const jsxs = jsx\nexport const Fragment = Symbol.for("fragment")',
          'app/entry.tsx': 'export let entry = <div />',
        },
        async ({ assetServer }) => {
          let urls = await assetServer.getPreloads('app/entry.tsx')
          assert.ok(urls.some((url) => url.includes('%40remix-run/component/jsx-runtime.ts')))
        },
      )
    })

    it('supports the react-jsxdev runtime', async () => {
      await withTsconfigTransformCase(
        {
          'tsconfig.json': {
            compilerOptions: {
              jsx: 'react-jsxdev',
            },
          },
          'app/node_modules/react/jsx-dev-runtime.ts':
            'export function jsxDEV() {}\nexport const Fragment = Symbol.for("fragment")',
          'app/entry.tsx': 'export let entry = <div />',
        },
        async ({ assetServer }) => {
          let urls = await assetServer.getPreloads('app/entry.tsx')
          assert.ok(urls.some((url) => url.includes('react/jsx-dev-runtime.ts')))
        },
      )
    })

    it('supports classic JSX pragma options', async () => {
      await withTsconfigTransformCase(
        {
          'tsconfig.json': {
            compilerOptions: {
              jsxFactory: 'h',
              jsxFragmentFactory: 'Fragment',
            },
          },
          'app/entry.tsx': 'export let entry = <><span /></>',
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.tsx')
          assert.ok(response)
          assert.equal(response.status, 200)

          let body = await response.text()
          assert.match(body, /\bh\(/)
          assert.match(body, /\bFragment\b/)
          assert.doesNotMatch(body, /jsx-runtime/)
        },
      )
    })

    it('rejects unsupported JSX preserve mode', async () => {
      let receivedError: unknown

      await withTsconfigTransformCase(
        {
          'tsconfig.json': {
            compilerOptions: {
              jsx: 'preserve',
            },
          },
          'app/entry.tsx': 'export let entry = <div />',
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.tsx')
          assert.ok(response)
          await assertInternalServerError(response)
        },
        {
          onError(error) {
            receivedError = error
          },
        },
      )

      assert.ok(isAssetServerCompilationError(receivedError))
      assert.equal(receivedError.code, 'TRANSFORM_FAILED')
      assert.match(receivedError.message, /compilerOptions\.jsx = "preserve"/)
    })

    it('supports namespaces and respects allowNamespaces when it is disabled', async () => {
      let source = 'namespace Example { export const value = 1 }\nexport let result = Example.value'
      let receivedError: unknown

      await withTsconfigTransformCase(
        {
          'tsconfig.json': {
            compilerOptions: {
              allowNamespaces: false,
            },
          },
          'app/entry.ts': source,
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          await assertInternalServerError(response)
        },
        {
          onError(error) {
            receivedError = error
          },
        },
      )

      assert.ok(isAssetServerCompilationError(receivedError))
      assert.equal(receivedError.code, 'TRANSFORM_FAILED')

      await withTsconfigTransformCase(
        {
          'app/entry.ts': source,
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          assert.equal(response.status, 200)
          assert.match(await response.text(), /Example/)
        },
      )
    })

    it('passes experimentalDecorators through to Oxc', async () => {
      let source =
        'function applyExampleDecorator(value) { return value }\n' +
        '@applyExampleDecorator\n' +
        'export class Example {}'
      let withoutDecoratorsBody = ''
      let decorateHelperSpecifier = '@oxc-project/runtime/helpers/decorate'

      await withTsconfigTransformCase(
        {
          'app/entry.ts': source,
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          assert.equal(response.status, 200)
          withoutDecoratorsBody = await response.text()
          assert.match(withoutDecoratorsBody, /@applyExampleDecorator/)
        },
        {
          scripts: {
            external: [decorateHelperSpecifier],
          },
        },
      )

      await withTsconfigTransformCase(
        {
          'tsconfig.json': {
            compilerOptions: {
              experimentalDecorators: true,
            },
          },
          'app/entry.ts': source,
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          assert.equal(response.status, 200)

          let body = await response.text()
          assert.doesNotMatch(body, /@applyExampleDecorator/)
          assert.match(body, /applyExampleDecorator/)
        },
        {
          scripts: {
            external: [decorateHelperSpecifier],
          },
        },
      )
    })

    it('emits decorator metadata only when tsconfig enables it', async () => {
      let source = [
        'function dec(value) { return value }',
        'function meta(...args) { return args }',
        '@dec',
        'export class Example {',
        '  @meta',
        '  method(value) { return value }',
        '}',
      ].join('\n')
      let withoutMetadataBody = ''
      let withMetadataBody = ''
      let decorateHelperSpecifier = '@oxc-project/runtime/helpers/decorate'
      let decorateMetadataHelperSpecifier = '@oxc-project/runtime/helpers/decorateMetadata'

      await withTsconfigTransformCase(
        {
          'tsconfig.json': {
            compilerOptions: {
              experimentalDecorators: true,
            },
          },
          'app/entry.ts': source,
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          assert.equal(response.status, 200)
          withoutMetadataBody = await response.text()
        },
        {
          scripts: {
            external: [decorateHelperSpecifier, decorateMetadataHelperSpecifier],
          },
        },
      )

      await withTsconfigTransformCase(
        {
          'tsconfig.json': {
            compilerOptions: {
              emitDecoratorMetadata: true,
              experimentalDecorators: true,
            },
          },
          'app/entry.ts': source,
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          assert.equal(response.status, 200)
          withMetadataBody = await response.text()
        },
        {
          scripts: {
            external: [decorateHelperSpecifier, decorateMetadataHelperSpecifier],
          },
        },
      )

      assert.doesNotMatch(withoutMetadataBody, /design:type/)
      assert.doesNotMatch(withoutMetadataBody, /design:paramtypes/)
      assert.doesNotMatch(withoutMetadataBody, /design:returntype/)
      assert.match(withMetadataBody, /design:type/)
      assert.match(withMetadataBody, /design:paramtypes/)
      assert.match(withMetadataBody, /design:returntype/)
    })

    it('supports useDefineForClassFields false when lowering class fields', async () => {
      let source = [
        'class Base {',
        '  set value(next) {',
        '    globalThis.setterCalls = (globalThis.setterCalls ?? 0) + next',
        '  }',
        '}',
        'export class Derived extends Base {',
        '  value = 1',
        '  declared: number',
        '}',
      ].join('\n')
      let defaultBody = ''
      let assignBody = ''
      let definePropertyHelperSpecifier = '@oxc-project/runtime/helpers/defineProperty'

      await withTsconfigTransformCase(
        {
          'app/entry.ts': source,
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          assert.equal(response.status, 200)
          defaultBody = await response.text()
        },
        {
          target: {
            es: '2015',
          },
          scripts: {
            external: [definePropertyHelperSpecifier],
          },
        },
      )

      await withTsconfigTransformCase(
        {
          'tsconfig.json': {
            compilerOptions: {
              useDefineForClassFields: false,
            },
          },
          'app/entry.ts': source,
        },
        async ({ assetServer }) => {
          let response = await get(assetServer, '/assets/app/entry.ts')
          assert.ok(response)
          assert.equal(response.status, 200)
          assignBody = await response.text()
        },
        {
          target: {
            es: '2015',
          },
          scripts: {
            external: [definePropertyHelperSpecifier],
          },
        },
      )

      assert.doesNotMatch(defaultBody, /this\.value = 1/)
      assert.match(defaultBody, /["']value["']/)
      assert.match(defaultBody, /["']declared["']/)
      assert.match(assignBody, /this\.value = 1/)
      assert.doesNotMatch(assignBody, /declared/)
    })
  })

  it('rejects invalid fingerprint, watch, and HMR startup option combinations', () => {
    assert.throws(
      () => createWatchedTestServer(dir, { fingerprint: true }),
      /fingerprint cannot be used with watch mode/,
    )
    assert.throws(
      () => createTestServer(dir, { fingerprint: {} as never }),
      /fingerprint must be a boolean/,
    )
    assert.throws(
      () =>
        createAssetServer({
          allowFiles: ['app/**'],
          basePath: '/assets',
          rootDir: dir,
          fingerprint: true,
        }),
      /fingerprint cannot be used with watch mode/,
    )
    let createCount = 0
    assert.throws(
      () =>
        createTestServer(dir, {
          hmr() {
            createCount += 1
            return createTestBrowserHmrChannel()
          },
        }),
      /hmr requires watch mode/,
    )
    assert.equal(createCount, 0)
  })

  it('rejects invalid files configuration options during startup', () => {
    assert.throws(
      () => createTestServer(dir, { files: { extensions: ['.css'] } }),
      /files\.extensions cannot include compiled asset extensions/,
    )
    assert.throws(
      () => createTestServer(dir, { files: { extensions: ['.ts'] } }),
      /files\.extensions cannot include compiled asset extensions/,
    )
    assert.throws(
      () => createTestServer(dir, { files: { extensions: ['.svg'], maxRequestTransforms: 0 } }),
      /files\.maxRequestTransforms must be a positive integer/,
    )
    assert.throws(
      () =>
        createTestServer(dir, {
          files: {
            extensions: ['.svg'],
            // @ts-expect-error - exercise runtime validation of an incomplete cache
            cache: {
              get() {
                return null
              },
            },
          },
        }),
      /files\.cache must implement the FileCache interface \(get and put\)/,
    )
    assert.throws(
      () =>
        createTestServer(dir, {
          files: {
            extensions: ['.svg'],
            // @ts-expect-error - exercise runtime validation of an incomplete cache
            cache: { put() {} },
          },
        }),
      /files\.cache must implement the FileCache interface \(get and put\)/,
    )
    assert.throws(
      () =>
        createTestServer(dir, {
          files: {
            // @ts-expect-error - exercise runtime validation for invalid cache keys
            cacheKey: 123,
            extensions: ['.svg'],
          },
        }),
      /files\.cacheKey must be a string/,
    )
    assert.throws(
      () => createTestServer(dir, { files: { cacheKey: '', extensions: ['.svg'] } }),
      /files\.cacheKey must be a non-empty string/,
    )
    assert.throws(
      () =>
        createTestServer(dir, {
          files: {
            extensions: ['.svg'],
            transforms: {
              optimize: defineFileTransform({
                extensions: ['svg'],
                async transform(bytes) {
                  return bytes
                },
              }),
            },
          },
        }),
      /files\.transforms\.optimize\.extensions values must use "\.ext" format/,
    )
    assert.throws(
      () =>
        createTestServer(dir, {
          files: {
            extensions: ['.svg'],
            globalTransforms: [
              {
                extensions: [],
                async transform(bytes) {
                  return bytes
                },
              },
            ],
          },
        }),
      /files\.globalTransforms\[0\]\.extensions must include at least one extension/,
    )
  })

  it('calls onError for unexpected compilation failures', async () => {
    await write(dir, 'app/entry.ts', 'import "./broken.ts"\nexport const entry = true')
    await write(dir, 'app/broken.ts', 'export const nope =')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'TRANSFORM_FAILED')
    assert.match(
      normalizeWindowsPath(receivedError.message),
      /Failed to transform script .*app\/broken\.ts/,
    )
  })

  it('calls onError for unsupported imported file types', async () => {
    await write(dir, 'app/entry.ts', 'import "./data.json"\nexport const entry = true')
    await write(dir, 'app/data.json', '{"ok":true}')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'IMPORT_NOT_SUPPORTED')
    assert.match(receivedError.message, /not a supported script file/)
    assert.match(receivedError.message, /"\.\/data\.json"/)
    assert.match(normalizeWindowsPath(receivedError.message), /app\/entry\.ts/)
    assert.match(normalizeWindowsPath(receivedError.message), /app\/data\.json/)
  })

  it('calls onError for import resolution failures', async () => {
    await write(dir, 'app/entry.ts', 'import "./missing.ts"\nexport const entry = true')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'IMPORT_RESOLUTION_FAILED')
    assert.match(receivedError.message, /Failed to resolve import/)
    assert.match(receivedError.message, /"\.\/missing\.ts"/)
  })

  it('calls onError for CSS import resolution failures', async () => {
    await write(dir, 'app/styles/app.css', '@import "./missing.css";\nbody { color: red; }\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'IMPORT_RESOLUTION_FAILED')
    assert.match(receivedError.message, /Failed to resolve import/)
    assert.match(receivedError.message, /"\.\/missing\.css"/)
  })

  it('calls onError for CSS imports that traverse through a file', async () => {
    await write(
      dir,
      'app/styles/app.css',
      '@import "./theme.css/dark.css";\nbody { color: red; }\n',
    )
    await write(dir, 'app/styles/theme.css', 'body { color: blue; }\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'IMPORT_RESOLUTION_FAILED')
    assert.match(receivedError.message, /"\.\/theme\.css\/dark\.css"/)
  })

  it('calls onError for unsupported CSS url dependencies when files are not configured', async () => {
    await write(
      dir,
      'app/styles/app.css',
      'body { background-image: url("../images/logo.svg"); }\n',
    )
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'URL_NOT_SUPPORTED')
    assert.match(receivedError.message, /files\.extensions/)
    assert.match(receivedError.message, /"\.\.\/images\/logo\.svg"/)
  })

  it('calls onError for CSS url resolution failures', async () => {
    await write(
      dir,
      'app/styles/app.css',
      'body { background-image: url("../images/missing.svg"); }\n',
    )
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
      },
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'URL_RESOLUTION_FAILED')
    assert.match(receivedError.message, /Failed to resolve url/)
    assert.match(receivedError.message, /"\.\.\/images\/missing\.svg"/)
  })

  it('warns for malformed CSS-authored file transform queries without failing the stylesheet', async (t) => {
    await write(
      dir,
      'app/styles/app.css',
      'body { background-image: url("../images/logo.svg?transform=wat"); }\n',
    )
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let onErrorCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          optimize: defineFileTransform({
            async transform(bytes) {
              return bytes
            },
          }),
        },
      },
      onError() {
        onErrorCalls += 1
      },
    })
    let consoleWarn = t.mock.method(console, 'warn', () => {})

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(onErrorCalls, 0)
    assert.match(await response.text(), /url\("\/assets\/app\/images\/logo\.svg\?transform=wat"\)/)

    let warning = consoleWarn.mock.calls.at(-1)
    assert.ok(warning)
    assert.match(
      normalizeWindowsPath(String(warning.arguments[0])),
      /Invalid file transform request "wat" in CSS asset .*app\/styles\/app\.css.*Unknown file transform "wat"/,
    )

    let assetResponse = await get(assetServer, '/assets/app/images/logo.svg?transform=wat')
    assert.ok(assetResponse)
    assert.equal(assetResponse.status, 400)
    assert.match(await assetResponse.text(), /Unknown file transform "wat"/)
  })

  it('treats inherited object property names as unknown file transform requests', async () => {
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let onErrorCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          optimize: defineFileTransform({
            async transform(bytes) {
              return bytes
            },
          }),
        },
      },
      onError() {
        onErrorCalls += 1
      },
    })

    let constructorResponse = await get(
      assetServer,
      '/assets/app/images/logo.svg?transform=constructor',
    )
    assert.ok(constructorResponse)
    assert.equal(constructorResponse.status, 400)
    assert.match(await constructorResponse.text(), /Unknown file transform "constructor"/)

    let toStringResponse = await get(assetServer, '/assets/app/images/logo.svg?transform=toString')
    assert.ok(toStringResponse)
    assert.equal(toStringResponse.status, 400)
    assert.match(await toStringResponse.text(), /Unknown file transform "toString"/)

    let protoResponse = await get(assetServer, '/assets/app/images/logo.svg?transform=__proto__')
    assert.ok(protoResponse)
    assert.equal(protoResponse.status, 400)
    assert.match(await protoResponse.text(), /Unknown file transform "__proto__"/)
    assert.equal(onErrorCalls, 0)
  })

  it('warns for invalid CSS-authored file transform requests without failing the stylesheet', async (t) => {
    await write(
      dir,
      'app/styles/app.css',
      'body { background-image: url("../images/logo.svg?transform=recolor"); }\n',
    )
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let onErrorCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          recolor: defineFileTransform<string>({
            param: true,
            async transform(bytes) {
              return bytes
            },
          }),
        },
      },
      onError() {
        onErrorCalls += 1
      },
    })
    let consoleWarn = t.mock.method(console, 'warn', () => {})

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(onErrorCalls, 0)
    assert.match(
      await response.text(),
      /url\("\/assets\/app\/images\/logo\.svg\?transform=recolor"\)/,
    )

    let warning = consoleWarn.mock.calls.at(-1)
    assert.ok(warning)
    assert.match(
      normalizeWindowsPath(String(warning.arguments[0])),
      /Invalid file transform request "recolor" in CSS asset .*app\/styles\/app\.css.*File transform "recolor" requires a param/,
    )

    let assetResponse = await get(assetServer, '/assets/app/images/logo.svg?transform=recolor')
    assert.ok(assetResponse)
    assert.equal(assetResponse.status, 400)
    assert.match(await assetResponse.text(), /File transform "recolor" requires a param/)
  })

  it('warns for over-limit CSS-authored file transform requests without failing the stylesheet', async (t) => {
    await write(
      dir,
      'app/styles/app.css',
      'body { background-image: url("../images/logo.svg?transform=optimize&transform=optimize&transform=optimize&transform=optimize&transform=optimize&transform=optimize"); }\n',
    )
    await write(dir, 'app/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let onErrorCalls = 0
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
        transforms: {
          optimize: defineFileTransform({
            async transform(bytes) {
              return bytes
            },
          }),
        },
      },
      onError() {
        onErrorCalls += 1
      },
    })
    let consoleWarn = t.mock.method(console, 'warn', () => {})

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(onErrorCalls, 0)

    let warning = consoleWarn.mock.calls.at(-1)
    assert.ok(warning)
    assert.match(
      normalizeWindowsPath(String(warning.arguments[0])),
      /Invalid file transform request "optimize,optimize,optimize,optimize,optimize,optimize" in CSS asset .*app\/styles\/app\.css.*Expected at most 5 request transforms/,
    )

    let assetResponse = await get(
      assetServer,
      '/assets/app/images/logo.svg?transform=optimize&transform=optimize&transform=optimize&transform=optimize&transform=optimize&transform=optimize',
    )
    assert.ok(assetResponse)
    assert.equal(assetResponse.status, 400)
    assert.match(await assetResponse.text(), /Expected at most 5 request transforms/)
  })

  it('calls onError for malformed CSS transforms', async () => {
    await write(dir, 'app/styles/app.css', 'body { background: url("foo); }\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'TRANSFORM_FAILED')
    assert.match(
      normalizeWindowsPath(receivedError.message),
      /Failed to transform style .*app\/styles\/app\.css/,
    )
  })

  it('calls onError for disallowed CSS imports', async () => {
    await write(dir, 'app/styles/app.css', '@import "../../secret.css";\nbody { color: red; }\n')
    await write(dir, 'secret.css', 'body { color: black; }\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'IMPORT_NOT_ALLOWED')
    assert.match(receivedError.message, /not allowed by the asset server access configuration/)
    assert.match(receivedError.message, /allowFiles or allowPackages/)
    assert.match(receivedError.message, /denyFiles/)
    assert.match(receivedError.message, /"\.\.\/\.\.\/secret\.css"/)
    assert.match(normalizeWindowsPath(receivedError.message), /app\/styles\/app\.css/)
    assert.match(normalizeWindowsPath(receivedError.message), /secret\.css/)
  })

  it('calls onError for disallowed CSS url dependencies', async () => {
    await write(dir, 'app/styles/app.css', 'body { background-image: url("../../secret.svg"); }\n')
    await write(dir, 'secret.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      files: {
        extensions: ['.svg'],
      },
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'URL_NOT_ALLOWED')
    assert.match(receivedError.message, /not allowed by the asset server access configuration/)
    assert.match(receivedError.message, /allowFiles or allowPackages/)
    assert.match(receivedError.message, /denyFiles/)
    assert.match(receivedError.message, /"\.\.\/\.\.\/secret\.svg"/)
    assert.match(normalizeWindowsPath(receivedError.message), /app\/styles\/app\.css/)
    assert.match(normalizeWindowsPath(receivedError.message), /secret\.svg/)
  })

  it('calls onError when a CSS import is outside configured mounts', async () => {
    await write(
      dir,
      'app/styles/app.css',
      '@import "../../shared/reset.css";\nbody { color: red; }\n',
    )
    await write(dir, 'shared/reset.css', 'body { color: black; }\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      allowFiles: ['app/**', 'shared/**'],
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'IMPORT_OUTSIDE_MOUNTS')
    assert.match(receivedError.message, /outside all configured mounts/)
    assert.match(receivedError.message, /"\.\.\/\.\.\/shared\/reset\.css"/)
    assert.match(normalizeWindowsPath(receivedError.message), /app\/styles\/app\.css/)
    assert.match(normalizeWindowsPath(receivedError.message), /shared\/reset\.css/)
  })

  it('calls onError when a CSS url dependency is outside configured mounts', async () => {
    await write(
      dir,
      'app/styles/app.css',
      'body { background-image: url("../../shared/logo.svg"); }\n',
    )
    await write(dir, 'shared/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      allowFiles: ['app/**', 'shared/**'],
      files: {
        extensions: ['.svg'],
      },
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/styles/app.css')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'URL_OUTSIDE_MOUNTS')
    assert.match(receivedError.message, /outside all configured mounts/)
    assert.match(receivedError.message, /"\.\.\/\.\.\/shared\/logo\.svg"/)
    assert.match(normalizeWindowsPath(receivedError.message), /app\/styles\/app\.css/)
    assert.match(normalizeWindowsPath(receivedError.message), /shared\/logo\.svg/)
  })

  it('calls onError for CommonJS modules', async () => {
    await write(dir, 'app/entry.ts', 'import "./legacy.js"\nexport const entry = true')
    await write(dir, 'app/dep.js', 'export const dep = true')
    await write(dir, 'app/legacy.js', 'let x = require("./dep.js")\nexport { x }')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'COMMONJS_NOT_SUPPORTED')
    assert.match(receivedError.message, /CommonJS module detected/)
    assert.match(normalizeWindowsPath(receivedError.message), /app\/legacy\.js/)
  })

  it('calls onError for disallowed imported scripts', async () => {
    await write(dir, 'app/entry.ts', 'import "../secret.ts"\nexport const entry = true')
    await write(dir, 'secret.ts', 'export const secret = true')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'IMPORT_NOT_ALLOWED')
    assert.match(receivedError.message, /not allowed by the asset server access configuration/)
    assert.match(receivedError.message, /allowFiles or allowPackages/)
    assert.match(receivedError.message, /denyFiles/)
    assert.match(receivedError.message, /"\.\.\/secret\.ts"/)
    assert.match(normalizeWindowsPath(receivedError.message), /app\/entry\.ts/)
    assert.match(normalizeWindowsPath(receivedError.message), /secret\.ts/)
  })

  it('calls onError when an imported module is outside configured mounts', async () => {
    await write(dir, 'app/entry.ts', 'import "../shared/util.ts"\nexport const entry = util')
    await write(dir, 'shared/util.ts', 'export const util = true')
    let receivedError: unknown
    let assetServer = createTestServer(dir, {
      allowFiles: ['app/**', 'shared/**'],
      onError(error) {
        receivedError = error
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.ok(isAssetServerCompilationError(receivedError))
    assert.equal(receivedError.code, 'IMPORT_OUTSIDE_MOUNTS')
    assert.match(receivedError.message, /outside all configured mounts/)
    assert.match(receivedError.message, /"\.\.\/shared\/util\.ts"/)
    assert.match(normalizeWindowsPath(receivedError.message), /app\/entry\.ts/)
    assert.match(normalizeWindowsPath(receivedError.message), /shared\/util\.ts/)
  })

  it('uses a custom response returned from onError', async () => {
    await write(dir, 'app/entry.ts', 'import "./broken.ts"\nexport const entry = true')
    await write(dir, 'app/broken.ts', 'export const nope =')
    let assetServer = createTestServer(dir, {
      onError() {
        return new Response('Custom build error', { status: 418 })
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    assert.equal(response.status, 418)
    assert.equal(await response.text(), 'Custom build error')
  })

  it('falls back to the default 500 when onError throws', async (t) => {
    await write(dir, 'app/entry.ts', 'import "./broken.ts"\nexport const entry = true')
    await write(dir, 'app/broken.ts', 'export const nope =')
    let consoleError = t.mock.method(console, 'error', () => {})
    let assetServer = createTestServer(dir, {
      onError() {
        throw new Error('error handler failed')
      },
    })

    let response = await get(assetServer, '/assets/app/entry.ts')
    assert.ok(response)
    await assertInternalServerError(response)
    assert.equal(consoleError.mock.calls.length, 1)
    assert.match(String(consoleError.mock.calls[0]?.arguments[0]), /error handler failed/)
  })

  it('logs watcher errors', async (t) => {
    let caseDir = await makeTmpDir()
    let onError = t.mock.fn<(error: unknown) => void>()

    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let assetServer = createWatchedTestServer(caseDir, {
        onError,
      })
      let chokidarWatcher = getInternalChokidarWatcher(assetServer)
      assert.ok(chokidarWatcher)
      let consoleError = t.mock.method(console, 'error', () => {})

      try {
        assert.ok(
          consoleError.mock.calls.every((call) => !/watcher\./i.test(String(call.arguments[0]))),
        )

        let firstResponse = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(firstResponse)
        assert.match(await firstResponse.text(), /value = 1/)

        let watchError = new Error('EMFILE') as Error & { code?: string }
        watchError.code = 'EMFILE'
        chokidarWatcher.emit('error', watchError)

        assert.equal(onError.mock.calls.length, 0)
        let lastConsoleError = consoleError.mock.calls.at(-1)
        assert.ok(lastConsoleError)
        let error = lastConsoleError.arguments[1]
        assert.ok(error && typeof error === 'object' && 'code' in error)
        assert.equal(error.code, 'EMFILE')
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('does not start a duplicate chokidar watcher when a browser HMR channel is active', async () => {
    let caseDir = await makeTmpDir()
    try {
      await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let watchedFiles = new Set<string>()
      let assetServer = createWatchedTestServer(caseDir, {
        hmr() {
          return {
            close() {},
            onFileEvents() {
              return () => {}
            },
            updateWatchedFiles(delta) {
              for (let filePath of delta.remove) watchedFiles.delete(filePath)
              for (let filePath of delta.add) watchedFiles.add(filePath)
            },
            url: 'http://127.0.0.1:1234/hmr',
          }
        },
      })

      try {
        let response = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(response)
        assert.equal(response.status, 200)

        assert.equal(getInternalChokidarWatcher(assetServer), undefined)
        assert.ok(watchedFiles.size > 0)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('starts the fallback chokidar watcher when the HMR channel factory opts out', async () => {
    let caseDir = await makeTmpDir()
    try {
      let entryPath = await write(caseDir, 'app/entry.ts', 'export const value = 1')
      let assetServer = createWatchedTestServer(caseDir, {
        hmr: async () => undefined,
      })

      try {
        let first = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(first)
        assert.match(await first.text(), /value = 1/)

        assert.ok(getInternalChokidarWatcher(assetServer))
        await write(caseDir, 'app/entry.ts', 'export const value = 2')
        await emitWatchEvent(assetServer, entryPath, 'change')

        let second = await get(assetServer, '/assets/app/entry.ts')
        assert.ok(second)
        assert.match(await second.text(), /value = 2/)
      } finally {
        await assetServer.close()
      }
    } finally {
      await fs.rm(caseDir, { recursive: true, force: true })
    }
  })

  it('does not retain or serve external .map assets when sourceMaps is inline', async () => {
    await write(dir, 'app/inline-only.ts', 'export const value: number = 1')
    await write(dir, 'app/inline-only.css', 'body { color: red; }')
    let assetServer = createTestServer(dir, {
      sourceMaps: 'inline',
    })

    let scriptResponse = await get(assetServer, '/assets/app/inline-only.ts')
    assert.ok(scriptResponse)
    assert.equal(scriptResponse.status, 200)
    assert.match(await scriptResponse.text(), /sourceMappingURL=data:application\/json;base64,/)

    let scriptMapResponse = await get(assetServer, '/assets/app/inline-only.ts.map')
    assert.ok(scriptMapResponse)
    assert.equal(scriptMapResponse.status, 404)

    let styleResponse = await get(assetServer, '/assets/app/inline-only.css')
    assert.ok(styleResponse)
    assert.equal(styleResponse.status, 200)
    assert.match(await styleResponse.text(), /sourceMappingURL=data:application\/json;base64,/)

    let styleMapResponse = await get(assetServer, '/assets/app/inline-only.css.map')
    assert.ok(styleMapResponse)
    assert.equal(styleMapResponse.status, 404)
  })

  it('includes Cache-Control on 304 responses and Content-Length on 200 and HEAD responses', async () => {
    await write(dir, 'app/headers-entry.ts', 'export const value = 1')
    await write(dir, 'app/headers-style.css', 'body { color: blue; }')
    await write(dir, 'app/content/headers-file.txt', 'hello world')
    let assetServer = createTestServer(dir, {
      files: { extensions: ['.txt'] },
      fingerprint: true,
    })

    for (let filePath of [
      'app/headers-entry.ts',
      'app/headers-style.css',
      'app/content/headers-file.txt',
    ]) {
      let href = await assetServer.getHref(filePath)
      let response = await get(assetServer, href)
      assert.ok(response)
      assert.equal(response.status, 200)
      let body = await response.arrayBuffer()
      assert.equal(response.headers.get('Content-Length'), String(body.byteLength))

      let headResponse = await assetServer.fetch(
        new Request(`http://localhost${href}`, { method: 'HEAD' }),
      )
      assert.ok(headResponse)
      assert.equal(headResponse.status, 200)
      assert.equal(headResponse.headers.get('Content-Length'), String(body.byteLength))

      let notModified = await get(assetServer, href, {
        'If-None-Match': response.headers.get('ETag')!,
      })
      assert.ok(notModified)
      assert.equal(notModified.status, 304)
      assert.equal(notModified.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
    }
  })

  it('avoids rehashing transformed file bodies on filesystem cache hits', async (t) => {
    await write(dir, 'app/content/cached-hash.txt', 'hello')
    let cache = createFsFileCache({ directory: path.join(dir, 'cached-hash-cache') })
    let assetServer = createTestServer(dir, {
      files: {
        cache,
        extensions: ['.txt'],
        transforms: {
          upper: defineFileTransform({
            transform(bytes) {
              return new TextDecoder().decode(bytes).toUpperCase()
            },
          }),
        },
      },
    })

    let href = '/assets/app/content/cached-hash.txt?transform=upper'
    let first = await get(assetServer, href)
    assert.ok(first)
    assert.equal(await first.text(), 'HELLO')

    let digest = t.mock.method(crypto.subtle, 'digest')
    let second = await get(assetServer, href)
    assert.ok(second)
    assert.equal(await second.text(), 'HELLO')
    // Verify the cached transformed body bytes are not re-hashed separately for ETag/fingerprint.
    let hashedBodyDirectly = digest.mock.calls.some((call) => {
      let data = call.arguments[1]
      let bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data)
      return new TextDecoder().decode(bytes) === 'HELLO'
    })
    assert.equal(hashedBodyDirectly, false)
  })
})

function createMemoryFileCache() {
  let files = new Map<string, File>()
  return {
    files,
    get(key: string) {
      return files.get(key) ?? null
    },
    put(key: string, file: File) {
      files.set(key, file)
    },
  }
}
