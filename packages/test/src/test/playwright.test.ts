import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import * as assert from '@remix-run/assert'
import type { TestContext } from '../lib/context.ts'
import { describe, it } from '../lib/framework.ts'
import { loadPlaywrightConfig } from '../lib/playwright.ts'

describe('loadPlaywrightConfig', () => {
  it('loads an explicit config relative to the supplied working directory', async (t) => {
    let cwd = await createTempDir(t, 'remix-playwright-config-')
    await fs.mkdir(path.join(cwd, 'config'))
    await fs.writeFile(
      path.join(cwd, 'config', 'playwright.config.ts'),
      "export default { use: { browserName: 'firefox' } }\n",
      'utf8',
    )

    let config = await loadPlaywrightConfig('config/playwright.config.ts', cwd)

    assert.equal(config?.use?.browserName, 'firefox')
  })

  it('reports failures loading an explicit config', async (t) => {
    let cwd = await createTempDir(t, 'remix-playwright-config-error-')
    await fs.writeFile(
      path.join(cwd, 'playwright.config.ts'),
      "throw new Error('broken playwright config')\n",
      'utf8',
    )

    await assert.rejects(loadPlaywrightConfig('missing.config.ts', cwd), /missing\.config\.ts/)
    await assert.rejects(
      loadPlaywrightConfig('playwright.config.ts', cwd),
      /broken playwright config/,
    )
  })

  it('ignores absent automatically discovered configs', async (t) => {
    let cwd = await createTempDir(t, 'remix-playwright-config-absent-')

    assert.equal(await loadPlaywrightConfig(undefined, cwd), undefined)
  })
})

async function createTempDir(t: TestContext, prefix: string): Promise<string> {
  let cwd = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rm(cwd, { recursive: true, force: true }))
  return cwd
}
