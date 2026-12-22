import assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import type { PackageRelease } from './changes.ts'
import { generatePrBody, generatePrTitle } from './release-pr.ts'

function makeRelease({
  packageDirName,
  packageName,
  nextVersion,
  changes = [{ file: 'patch.test-change.md', bump: 'patch', content: 'Test change' }],
  dependencyBumps = [],
}: {
  packageDirName: string
  packageName: string
  nextVersion: string
  changes?: PackageRelease['changes']
  dependencyBumps?: PackageRelease['dependencyBumps']
}): PackageRelease {
  return {
    packageDirName,
    packageName,
    currentVersion: '1.0.0',
    nextVersion,
    bump: 'patch',
    changes,
    dependencyBumps,
  }
}

describe('generatePrTitle', () => {
  it('uses the pending Remix version and falls back to generic title for subpackage-only releases', () => {
    let assets = makeRelease({
      packageDirName: 'assets',
      packageName: '@remix-run/assets',
      nextVersion: '0.6.0',
    })
    let remix = makeRelease({
      packageDirName: 'remix',
      packageName: 'remix',
      nextVersion: '3.0.0-rc.1',
    })

    assert.equal(generatePrTitle([assets, remix]), 'Release v3.0.0-rc.1')
    assert.equal(generatePrTitle([assets]), 'Release')
  })
})

describe('generatePrBody', () => {
  it('counts change files by bump type and marks dependency-only releases as n/a', () => {
    let release = makeRelease({
      packageDirName: 'example',
      packageName: '@remix-run/example',
      nextVersion: '2.0.0',
      changes: [
        { file: 'patch.fix.md', bump: 'patch', content: 'Fix a bug' },
        { file: 'minor.feature.md', bump: 'minor', content: 'Add a feature' },
        { file: 'major.breaking.md', bump: 'major', content: 'BREAKING CHANGE: Remove an API' },
        { file: 'minor.another-feature.md', bump: 'minor', content: 'Add another feature' },
      ],
    })
    let dependent = makeRelease({
      packageDirName: 'dependent',
      packageName: '@remix-run/dependent',
      nextVersion: '1.0.1',
      changes: [],
      dependencyBumps: [
        {
          packageName: release.packageName,
          version: release.nextVersion,
          releaseUrl: 'https://github.com/remix-run/remix/releases/tag/example@2.0.0',
        },
      ],
    })

    let body = generatePrBody([release, dependent])
    let tableRows = body.split('\n').filter((line) => line.startsWith('|'))

    assert.deepEqual(tableRows, [
      '| Package | Version | Change files |',
      '|---------|---------|--------------|',
      '| @remix-run/dependent | `1.0.0` → `1.0.1` | n/a |',
      '| @remix-run/example | `1.0.0` → `2.0.0` | 1 major, 2 minor, 1 patch |',
    ])
  })

  it('puts remix first and sorts remaining packages alphabetically', () => {
    let body = generatePrBody([
      makeRelease({ packageDirName: 'zeta', packageName: '@remix-run/zeta', nextVersion: '1.0.1' }),
      makeRelease({ packageDirName: 'remix', packageName: 'remix', nextVersion: '3.0.0' }),
      makeRelease({ packageDirName: 'beta', packageName: '@remix-run/beta', nextVersion: '1.0.1' }),
      makeRelease({
        packageDirName: 'alpha',
        packageName: '@remix-run/alpha',
        nextVersion: '1.0.1',
      }),
    ])
    let lines = body.split('\n')

    assert.deepEqual(lines.filter((line) => line.startsWith('| ')).slice(1), [
      '| remix | `1.0.0` → `3.0.0` | 1 patch |',
      '| @remix-run/alpha | `1.0.0` → `1.0.1` | 1 patch |',
      '| @remix-run/beta | `1.0.0` → `1.0.1` | 1 patch |',
      '| @remix-run/zeta | `1.0.0` → `1.0.1` | 1 patch |',
    ])
    assert.deepEqual(
      lines.filter((line) => line.startsWith('## ')),
      [
        '## remix v3.0.0',
        '## @remix-run/alpha v1.0.1',
        '## @remix-run/beta v1.0.1',
        '## @remix-run/zeta v1.0.1',
      ],
    )
  })

  it('truncates oversized changelogs to stay under the GitHub PR body limit', () => {
    let body = generatePrBody([
      makeRelease({
        packageDirName: 'alpha',
        packageName: '@remix-run/alpha',
        nextVersion: '1.0.1',
      }),
      makeRelease({
        packageDirName: 'large',
        packageName: '@remix-run/large',
        nextVersion: '1.0.1',
        changes: [{ file: 'patch.big.md', bump: 'patch', content: 'x'.repeat(60_000) }],
      }),
    ])

    assert.ok(body.length <= 60_000)
    assert.deepEqual(
      body.split('\n').filter((line) => line.startsWith('## ')),
      ['## @remix-run/alpha v1.0.1'],
    )
    assert.match(
      body,
      /> ⚠️ 1 changelog omitted due to size limits\. See the PR diff for full details\.$/,
    )
  })
})
