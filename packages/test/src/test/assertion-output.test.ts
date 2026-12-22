import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import * as assert from '@remix-run/assert'
import { describe, it } from '../lib/framework.ts'
import { IS_BUN } from '../lib/runtime.ts'

const execFileAsync = promisify(execFile)
const packageDir = fileURLToPath(new URL('../../', import.meta.url))

describe('spec assertion output', () => {
  it('prints deep comparison values from the server worker', { skip: IS_BUN }, async () => {
    let result = await execFileAsync(
      process.execPath,
      [
        '../remix/src/cli-entry.ts',
        'test',
        '--type',
        'server',
        '--glob.test',
        'src/test/fixtures/assertion-output.ts',
      ],
      { cwd: packageDir },
    ).catch((error) => error)

    assert.equal(result.code, 1)
    assert.match(result.stdout, /Actual: \{ published: false, text: '' \}/)
    assert.match(result.stdout, /Expected: \{ published: false, text: undefined \}/)
    assert.match(result.stdout, /Actual: .*\[Circular \*1\]/)
    assert.match(result.stdout, /Expected: \{ value: 2 \}/)
    assert.match(result.stdout, /Fixture error/)
    assert.equal(result.stdout.match(/Actual:/g)?.length, 2)
  })
})
