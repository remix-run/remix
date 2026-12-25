import * as assert from '@remix-run/assert'
import { after, before, describe, it } from '@remix-run/test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

import { createAssetServer } from './asset-server.ts'
import type { AssetServer } from './asset-server.ts'
import type { AssetRequestTransformMap } from './files/config.ts'

const servedPackageUrl = '/assets/npm/animejs/dist/modules/waapi/waapi.js'

async function makeTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'bare-specifier-rewrite-'))
}

async function write(dir: string, rel: string, content: string): Promise<void> {
  let fullPath = path.join(dir, rel)
  await fs.mkdir(path.dirname(fullPath), { recursive: true })
  await fs.writeFile(fullPath, content, 'utf-8')
}

function createIssueReproServer(
  rootDir: string,
): AssetServer<AssetRequestTransformMap> {
  return createAssetServer({
    allowFiles: ['src/**'],
    allowPackages: ['animejs'],
    basePath: '/assets',
    fingerprint: false,
    minify: false,
    mounts: { app: 'src', npm: 'node_modules' },
    rootDir,
    target: { es: '2022' },
    watch: false,
  })
}

async function setupAnimejsFixture(rootDir: string): Promise<void> {
  await write(
    rootDir,
    'node_modules/animejs/package.json',
    JSON.stringify({
      name: 'animejs',
      type: 'module',
      exports: { './waapi': './dist/modules/waapi/waapi.js' },
    }),
  )
  await write(
    rootDir,
    'node_modules/animejs/dist/modules/waapi/waapi.js',
    'export const waapi = { animate() {} }',
  )
}

describe('bare package specifier rewriting (issue #12287)', () => {
  let dir: string
  let assetServer: AssetServer<AssetRequestTransformMap>

  before(async () => {
    dir = await makeTmpDir()
    await setupAnimejsFixture(dir)
    assetServer = createIssueReproServer(dir)
  })

  after(async () => {
    await assetServer.close()
    await fs.rm(dir, { recursive: true, force: true })
  })

  async function getEntryBody(entryPath: string): Promise<string> {
    let entry = await assetServer.getScriptEntry(entryPath)
    let response = await assetServer.fetch(new Request(`http://localhost${entry.href}`))
    assert.ok(response)
    assert.equal(response.status, 200)
    return response.text()
  }

  it('rewrites bare package specifiers in static import declarations', async () => {
    await write(
      dir,
      'src/static.ts',
      "import { waapi } from 'animejs/waapi'; export const a = waapi",
    )

    let body = await getEntryBody('src/static.ts')

    assert.match(body, new RegExp(`import \\{ waapi \\} from "${servedPackageUrl}"`))
    assert.doesNotMatch(body, /from ["']animejs\/waapi["']/)
  })

  it('rewrites bare package specifiers in export … from declarations', async () => {
    await write(dir, 'src/reexport.ts', "export { waapi } from 'animejs/waapi'")

    let body = await getEntryBody('src/reexport.ts')

    assert.match(body, new RegExp(`export \\{ waapi \\} from "${servedPackageUrl}"`))
    assert.doesNotMatch(body, /from ["']animejs\/waapi["']/)
  })

  it('rewrites bare package specifiers in export * from declarations', async () => {
    await write(dir, 'src/star.ts', "export * from 'animejs/waapi'")

    let body = await getEntryBody('src/star.ts')

    assert.match(body, new RegExp(`export \\* from "${servedPackageUrl}"`))
    assert.doesNotMatch(body, /from ["']animejs\/waapi["']/)
  })

  it('resolves and rewrites bare package specifiers in dynamic import()', async () => {
    await write(dir, 'src/dynamic.ts', "export const load = () => import('animejs/waapi')")

    let entry = await assetServer.getScriptEntry('src/dynamic.ts')
    let body = await (await assetServer.fetch(new Request(`http://localhost${entry.href}`)))!.text()

    assert.match(body, new RegExp(`import\\("${servedPackageUrl}"\\)`))
    assert.doesNotMatch(body, /import\(["']animejs\/waapi["']\)/)

    let packageResponse = await assetServer.fetch(
      new Request('http://localhost/assets/npm/animejs/dist/modules/waapi/waapi.js'),
    )
    assert.ok(packageResponse)
    assert.equal(packageResponse.status, 200)
  })
})