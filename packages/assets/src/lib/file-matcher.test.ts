import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createFileMatcher } from './file-matcher.ts'

describe('createFileMatcher', () => {
  it('matches literal parentheses in the root directory', () => {
    let matcher = createFileMatcher('app/**/public/**', '/project (copy)')

    assert.equal(matcher('/project (copy)/app/routes/public/entry.ts'), true)
    assert.equal(matcher('/project copy/app/routes/public/entry.ts'), false)
  })

  it('matches other glob syntax in the root directory literally', () => {
    for (let root of ['/project [one]', '/project {one}', '/project+one', '/project@one']) {
      let matcher = createFileMatcher('app/**', root)
      assert.equal(matcher(`${root}/app/entry.ts`), true)
    }
  })

  it('still applies glob syntax from the pattern', () => {
    let matcher = createFileMatcher('app/**/public/**', '/project (copy)')

    assert.equal(matcher('/project (copy)/app/routes/public/entry.ts'), true)
    assert.equal(matcher('/project (copy)/app/routes/other/entry.ts'), false)
  })
})
