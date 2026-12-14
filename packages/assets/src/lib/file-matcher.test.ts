import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createFileMatcher } from './file-matcher.ts'
import { normalizeFilePath } from './paths.ts'

describe('createFileMatcher', () => {
  it('matches files under a root directory whose name contains parentheses', () => {
    let matcher = createFileMatcher('app/**/public/**', '/srv/app (copy)')

    assert.equal(matcher('/srv/app (copy)/app/actions/public/entry.ts'), true)
    // The `(copy)` group must not be treated as glob syntax that also
    // matches the same path without the parentheses.
    assert.equal(matcher('/srv/app copy/app/actions/public/entry.ts'), false)
    assert.equal(matcher('/srv/app (copy)2/app/actions/public/entry.ts'), false)
  })

  it('matches the root directory itself with a globstar pattern', () => {
    let matcher = createFileMatcher('**', '/srv/app (copy)')

    assert.equal(matcher('/srv/app (copy)'), true)
    assert.equal(matcher('/srv/app (copy)/app/entry.ts'), true)
    assert.equal(matcher('/srv/app (copy)2'), false)
  })

  it('matches patterns against the full file path, including the root directory', () => {
    let matcher = createFileMatcher('**/(?<!public/)*.map', '/srv/public')

    assert.equal(matcher('/srv/public/nested/bundle.map'), true)
    assert.equal(matcher('/srv/public/bundle.map'), false)
  })

  it('matches files under a Windows drive root directory whose name contains parentheses', () => {
    let matcher = createFileMatcher('app/**', 'C:\\proj (1)')

    assert.equal(matcher('C:/proj (1)/app/entry.ts'), true)
    assert.equal(matcher('C:/proj 1/app/entry.ts'), false)
  })

  it('matches files under a UNC root directory whose name contains parentheses', () => {
    let matcher = createFileMatcher('app/**', '//server/share/proj (1)')

    assert.equal(matcher('//server/share/proj (1)/app/entry.ts'), true)
    assert.equal(matcher('//server/share/proj 1/app/entry.ts'), false)
  })

  it('matches files under a root directory whose name contains double quotes', () => {
    let matcher = createFileMatcher('app/**', '/srv/app "(copy)"')

    assert.equal(matcher('/srv/app "(copy)"/app/entry.ts'), true)
    assert.equal(matcher('/srv/app (copy)/app/entry.ts'), false)
  })

  it('matches files under a root directory whose name contains brackets', () => {
    let matcher = createFileMatcher('app/**', '/srv/with [brackets]')

    assert.equal(matcher('/srv/with [brackets]/app/entry.ts'), true)
    assert.equal(matcher('/srv/with b/app/entry.ts'), false)
  })

  it('matches files under a root directory whose name contains braces', () => {
    let matcher = createFileMatcher('app/**', '/srv/with {braces}')

    assert.equal(matcher('/srv/with {braces}/app/entry.ts'), true)
    assert.equal(matcher('/srv/with braces/app/entry.ts'), false)
  })

  it('keeps glob syntax in the pattern itself working', () => {
    let matcher = createFileMatcher('app/[ab]/*.ts', '/srv/app (copy)')

    assert.equal(matcher('/srv/app (copy)/app/a/entry.ts'), true)
    assert.equal(matcher('/srv/app (copy)/app/c/entry.ts'), false)
    assert.equal(matcher('/srv/app (copy)/app/a/entry.js'), false)
  })

  it('matches glob patterns under a plain root directory', () => {
    let matcher = createFileMatcher('app/**/*.ts', '/srv/plain')

    assert.equal(matcher('/srv/plain/app/entry.ts'), true)
    assert.equal(matcher('/srv/plain/app/entry.js'), false)
  })

  it('matches absolute glob patterns under a root directory whose name contains parentheses', () => {
    let matcher = createFileMatcher('/srv/app (copy)/app/**/*.ts', '/srv/app (copy)')

    assert.equal(matcher('/srv/app (copy)/app/actions/entry.ts'), true)
    assert.equal(matcher('/srv/app (copy)/app/actions/entry.js'), false)
    assert.equal(matcher('/srv/app copy/app/actions/entry.ts'), false)
  })

  it('matches absolute file paths exactly under a root directory whose name contains parentheses', () => {
    let matcher = createFileMatcher('/srv/app (copy)/app/routes.ts', '/srv/app (copy)')

    assert.equal(matcher('/srv/app (copy)/app/routes.ts'), true)
    assert.equal(matcher('/srv/app (copy)/app/other.ts'), false)
    assert.equal(matcher('/srv/app copy/app/routes.ts'), false)
  })

  it('matches descendants of an absolute directory path under a root directory whose name contains parentheses', () => {
    let tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'file-matcher-')))

    try {
      let rootDir = normalizeFilePath(path.join(tempDir, 'app (copy)'))
      fs.mkdirSync(path.join(rootDir, 'app'), { recursive: true })

      let matcher = createFileMatcher(`${rootDir}/app`, rootDir)

      assert.equal(matcher(`${rootDir}/app/actions/entry.ts`), true)
      assert.equal(matcher(`${rootDir}/other/entry.ts`), false)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('treats glob syntax in absolute patterns outside the root directory as a glob', () => {
    let matcher = createFileMatcher('/shared/(a|b)/**', '/srv/app (copy)')

    assert.equal(matcher('/shared/a/entry.ts'), true)
    assert.equal(matcher('/shared/(a|b)/entry.ts'), false)
  })

  it('matches patterns that resolve outside the root directory', () => {
    let matcher = createFileMatcher('../shared/**', '/srv/app (copy)')

    assert.equal(matcher('/srv/shared/entry.ts'), true)
    assert.equal(matcher('/srv/app (copy)/app/entry.ts'), false)
  })

  it('matches patterns that resolve outside a root directory whose parent name contains parentheses', () => {
    let matcher = createFileMatcher('../packages/**', '/srv/repo (1)/app')

    assert.equal(matcher('/srv/repo (1)/packages/ui/entry.ts'), true)
    assert.equal(matcher('/srv/repo 1/packages/ui/entry.ts'), false)
    assert.equal(matcher('/srv/repo (1)/app/entry.ts'), false)
  })
})
