import * as cp from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  createPublishPlan,
  fetchDocsReleaseTags,
  getDocsReleaseTag,
  getReleaseNotes,
  isPackageVersionPublished,
} from './publish.ts'
import type { PublishCandidate, RegistryRequest } from './publish.ts'

function makePackage(packageName: string): PublishCandidate {
  return {
    packageName,
    version: '1.0.0',
    tag: `${packageName.replace('@remix-run/', '')}@1.0.0`,
  }
}

function withReleaseRepository(run: (cwd: string, git: (...args: string[]) => string) => void) {
  let cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'remix-docs-release-test-'))

  function git(...args: string[]) {
    return cp
      .execFileSync(
        'git',
        ['-c', 'user.name=Test Bot', '-c', 'user.email=test@example.com', ...args],
        { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      )
      .trim()
  }

  try {
    git('init')
    git('commit', '--allow-empty', '-m', 'Initial release')
    run(cwd, git)
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
}

function withShallowReleaseCheckout(
  source: string,
  run: (cwd: string, git: (...args: string[]) => string) => void,
) {
  let root = fs.mkdtempSync(path.join(os.tmpdir(), 'remix-docs-fetch-test-'))
  let remote = path.join(root, 'remote.git')
  let cwd = path.join(root, 'checkout')
  try {
    cp.execFileSync('git', ['clone', '--bare', source, remote], { stdio: 'pipe' })
    cp.execFileSync('git', ['clone', '--no-tags', '--depth=1', pathToFileURL(remote).href, cwd], {
      stdio: 'pipe',
    })
    function git(...args: string[]) {
      return cp.execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
    }
    let sha = git('rev-parse', 'HEAD')
    git('fetch', '--no-tags', '--unshallow', 'origin', sha)
    run(cwd, git)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

describe('fetchDocsReleaseTags', () => {
  it('restores an existing active tag on a fresh release retry without fetching unrelated tags or branches', () => {
    withReleaseRepository((source, git) => {
      git('tag', 'remix@1.0.0')
      git('tag', 'remix@0.9.0')
      git('branch', 'preview/pr-123')
      git('commit', '--allow-empty', '-m', 'After release')
      withShallowReleaseCheckout(source, (cwd, checkoutGit) => {
        let packages = [makePackage('remix'), makePackage('@remix-run/ui')]
        assert.equal(getDocsReleaseTag(packages, cwd), undefined)

        fetchDocsReleaseTags(packages, cwd)

        assert.equal(getDocsReleaseTag(packages, cwd), 'remix@1.0.0')
        assert.equal(checkoutGit('tag', '--list'), 'remix@1.0.0')
        assert.equal(
          checkoutGit('for-each-ref', '--format=%(refname)', 'refs/remotes/origin/preview'),
          '',
        )
      })
    })
  })

  it('fetches the completed newer active tag when a retry repairs an older package', () => {
    withReleaseRepository((source, git) => {
      git('tag', 'remix@1.0.0')
      git('commit', '--allow-empty', '-m', 'Newer UI release')
      git('tag', '-a', 'ui@1.0.0', '-m', 'UI release')
      withShallowReleaseCheckout(source, (cwd, checkoutGit) => {
        let packages = [makePackage('remix'), makePackage('@remix-run/ui')]
        checkoutGit('tag', 'remix@1.0.0', 'HEAD^')
        assert.equal(getDocsReleaseTag(packages, cwd), 'remix@1.0.0')

        fetchDocsReleaseTags(packages, cwd)

        assert.equal(getDocsReleaseTag(packages, cwd), 'ui@1.0.0')
      })
    })
  })

  it('does not fetch unrelated refs when no active tags exist remotely', () => {
    withReleaseRepository((source, git) => {
      git('tag', 'remix@0.9.0')
      git('commit', '--allow-empty', '-m', 'Unreleased changes')
      withShallowReleaseCheckout(source, (cwd, checkoutGit) => {
        let packages = [makePackage('remix')]
        fetchDocsReleaseTags([], cwd)
        fetchDocsReleaseTags(packages, cwd)

        assert.equal(getDocsReleaseTag(packages, cwd), undefined)
        assert.equal(checkoutGit('tag', '--list'), '')
      })
    })
  })
})

describe('getDocsReleaseTag', () => {
  it('uses any published package as the shared docs source', () => {
    withReleaseRepository((cwd, git) => {
      git('tag', 'component@1.0.0')
      git('tag', 'ui@1.0.0')

      assert.equal(getDocsReleaseTag([makePackage('@remix-run/component')], cwd), 'component@1.0.0')
      assert.equal(getDocsReleaseTag([makePackage('@remix-run/ui')], cwd), 'ui@1.0.0')
    })
  })

  it('prefers the Remix tag when packages share a release commit', () => {
    withReleaseRepository((cwd, git) => {
      git('tag', 'ui@1.0.0')
      git('tag', 'remix@1.0.0')
      let packages = [makePackage('@remix-run/ui'), makePackage('remix')]

      assert.equal(getDocsReleaseTag(packages, cwd), 'remix@1.0.0')
      assert.equal(getDocsReleaseTag(packages.toReversed(), cwd), 'remix@1.0.0')
    })
  })

  it('keeps a completed newer release when a retry repairs only an older release', () => {
    withReleaseRepository((cwd, git) => {
      let olderCommit = git('rev-parse', 'HEAD')
      git('commit', '--allow-empty', '-m', 'Newer UI release')
      git('tag', 'ui@1.0.0')
      let packages = [makePackage('remix'), makePackage('@remix-run/ui')]

      assert.equal(getDocsReleaseTag(packages, cwd), 'ui@1.0.0')

      // UI completed in a previous run. This retry repairs the older Remix tag.
      git('tag', 'remix@1.0.0', olderCommit)

      assert.equal(getDocsReleaseTag(packages, cwd), 'ui@1.0.0')
      assert.equal(getDocsReleaseTag(packages.toReversed(), cwd), 'ui@1.0.0')
    })
  })

  it('ignores current versions without a release tag', () => {
    withReleaseRepository((cwd, git) => {
      let packages = [makePackage('remix'), makePackage('@remix-run/ui')]

      assert.equal(getDocsReleaseTag(packages, cwd), undefined)

      git('tag', 'remix@1.0.0')

      assert.equal(getDocsReleaseTag(packages, cwd), 'remix@1.0.0')
    })
  })
})

function createRegistryRequest(
  status: number,
  statusText = '',
): {
  request: RegistryRequest
  urls: URL[]
} {
  let urls: URL[] = []

  return {
    request(url) {
      urls.push(url)
      return Promise.resolve(new Response(null, { status, statusText }))
    },
    urls,
  }
}

describe('getReleaseNotes', () => {
  it('combines skipped changelog entries since the previous published version', async () => {
    let publishedVersions = new Set(['3.0.0-beta.6'])
    let notes = await getReleaseNotes({
      entries: [
        { version: '3.0.0-beta.9', body: 'Beta 9 changes' },
        { version: '3.0.0-beta.8', body: 'Beta 8 changes' },
        { version: '3.0.0-beta.7', body: 'Beta 7 changes' },
        { version: '3.0.0-beta.6', body: 'Beta 6 changes' },
      ],
      targetVersion: '3.0.0-beta.9',
      isVersionPublished: async (version) => publishedVersions.has(version),
    })

    assert.equal(
      notes,
      `This release includes all changes since v3.0.0-beta.6.

## v3.0.0-beta.7

Beta 7 changes

## v3.0.0-beta.8

Beta 8 changes

## v3.0.0-beta.9

Beta 9 changes`,
    )
  })

  it('uses the target changelog entry when the previous version was published', async () => {
    let notes = await getReleaseNotes({
      entries: [
        { version: '0.7.0', body: 'Current changes' },
        { version: '0.6.0', body: 'Previous changes' },
      ],
      targetVersion: '0.7.0',
      isVersionPublished: async () => true,
    })

    assert.equal(notes, 'Current changes')
  })

  it('returns null when the target changelog entry is missing and includes all entries when none were published', async () => {
    assert.equal(
      await getReleaseNotes({
        entries: [],
        targetVersion: '1.0.0',
        isVersionPublished: async () => false,
      }),
      null,
    )

    assert.equal(
      await getReleaseNotes({
        entries: [
          { version: '0.2.0', body: 'Second changes' },
          { version: '0.1.0', body: 'Initial changes' },
        ],
        targetVersion: '0.2.0',
        isVersionPublished: async () => false,
      }),
      `This release includes all previously unpublished changelog entries.

## v0.1.0

Initial changes

## v0.2.0

Second changes`,
    )
  })
})

describe('isPackageVersionPublished', () => {
  it('checks scoped packages using the npm registry API', async () => {
    let { request, urls } = createRegistryRequest(200)

    assert.equal(
      await isPackageVersionPublished('@remix-run/static-middleware', '0.4.14', request),
      true,
    )
    assert.deepEqual(urls.map(String), [
      'https://registry.npmjs.org/%40remix-run%2Fstatic-middleware/0.4.14',
    ])
  })

  it('returns false when the package version is not found', async () => {
    let { request } = createRegistryRequest(404, 'Not Found')

    assert.equal(await isPackageVersionPublished('remix', '3.0.0-beta.8', request), false)
  })

  it('fails when the registry cannot answer the request', async () => {
    let { request } = createRegistryRequest(503, 'Service Unavailable')

    await assert.rejects(
      isPackageVersionPublished('remix', '3.0.0-beta.8', request),
      /Could not check remix@3\.0\.0-beta\.8 on npm: 503 Service Unavailable/,
    )
  })
})

describe('createPublishPlan', () => {
  it('publishes dependencies first and prerelease packages after latest packages', () => {
    let plan = createPublishPlan({
      packages: [makePackage('remix'), makePackage('@remix-run/app'), makePackage('@remix-run/db')],
      prereleaseDirNames: new Set(['remix']),
      getDirectoryName(packageName) {
        if (packageName === 'remix') return 'remix'
        return packageName.slice('@remix-run/'.length)
      },
      getDependencies(packageName) {
        if (packageName === '@remix-run/app') return ['@remix-run/db']
        return []
      },
    })

    assert.deepEqual(
      plan.map((pkg) => [pkg.packageName, pkg.npmTag]),
      [
        ['@remix-run/db', 'latest'],
        ['@remix-run/app', 'latest'],
        ['remix', 'next'],
      ],
    )
  })

  it('only plans the unpublished packages provided by the caller', () => {
    let plan = createPublishPlan({
      packages: [makePackage('@remix-run/unpublished')],
      prereleaseDirNames: new Set(),
      getDirectoryName() {
        return 'unpublished'
      },
      getDependencies() {
        return ['@remix-run/already-published']
      },
    })

    assert.deepEqual(
      plan.map((pkg) => pkg.packageName),
      ['@remix-run/unpublished'],
    )
  })

  it('fails on unmapped workspace directories and dependency cycles', () => {
    assert.throws(
      () =>
        createPublishPlan({
          packages: [makePackage('@remix-run/unknown')],
          prereleaseDirNames: new Set(),
          getDirectoryName: () => null,
          getDependencies: () => [],
        }),
      /Could not map package "@remix-run\/unknown" to a workspace directory/,
    )

    assert.throws(
      () =>
        createPublishPlan({
          packages: [makePackage('@remix-run/a'), makePackage('@remix-run/b')],
          prereleaseDirNames: new Set(),
          getDirectoryName: (name) => name.slice('@remix-run/'.length),
          getDependencies: (name) =>
            name === '@remix-run/a' ? ['@remix-run/b'] : ['@remix-run/a'],
        }),
      /Detected a dependency cycle while planning publication of @remix-run\/a/,
    )
  })
})
