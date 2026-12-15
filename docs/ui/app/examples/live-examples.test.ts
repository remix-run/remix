import { access, glob } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

const directory = fileURLToPath(new URL('.', import.meta.url))

describe('Live example coverage', () => {
  it('keeps a companion browser test beside every live example', async () => {
    let count = 0
    for await (let example of glob('**/*.example.tsx', { cwd: directory })) {
      count++
      let test = example.replace(/\.tsx$/, '.test.browser.tsx')
      await assert.doesNotReject(
        () => access(join(directory, test)),
        `Missing browser test for ${example}`,
      )
    }
    assert.ok(count > 0)
  })

  it('keeps every demo controls module beside the example it wraps', async () => {
    let count = 0
    for await (let controls of glob('**/*.controls.tsx', { cwd: directory })) {
      count++
      let example = controls.replace(/\.controls\.tsx$/, '.example.tsx')
      await assert.doesNotReject(
        () => access(join(directory, example)),
        `Missing example for ${controls}`,
      )
    }
    assert.ok(count > 0)
  })
})
