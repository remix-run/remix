import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import {
  parsePackagePath,
  resolveVersion,
  isFullyResolvedVersion,
  getFilesAtPath,
  PackageNotFoundError,
  VersionNotFoundError,
  InvalidPathError,
  type PackageMetadata,
  type PackageFile,
} from './npm.ts'

describe('parsePackagePath', () => {
  it('parses unscoped package names, versions, and file paths', () => {
    assert.deepEqual(parsePackagePath('lodash'), {
      name: 'lodash',
      version: 'latest',
      filePath: '',
    })
    assert.deepEqual(parsePackagePath('lodash@4.17.21'), {
      name: 'lodash',
      version: '4.17.21',
      filePath: '',
    })
    assert.deepEqual(parsePackagePath('react@18'), { name: 'react', version: '18', filePath: '' })
    assert.deepEqual(parsePackagePath('lodash/package.json'), {
      name: 'lodash',
      version: 'latest',
      filePath: 'package.json',
    })
    assert.deepEqual(parsePackagePath('lodash@4/lib/utils.js'), {
      name: 'lodash',
      version: '4',
      filePath: 'lib/utils.js',
    })
  })

  it('parses scoped packages with versions and file paths', () => {
    assert.deepEqual(parsePackagePath('@remix-run/cookie'), {
      name: '@remix-run/cookie',
      version: 'latest',
      filePath: '',
    })
    assert.deepEqual(parsePackagePath('@remix-run/cookie@1.0.0'), {
      name: '@remix-run/cookie',
      version: '1.0.0',
      filePath: '',
    })
    assert.deepEqual(parsePackagePath('@remix-run/cookie/src/index.ts'), {
      name: '@remix-run/cookie',
      version: 'latest',
      filePath: 'src/index.ts',
    })
    assert.deepEqual(parsePackagePath('@remix-run/cookie@1.0.0/src/lib/cookie.ts'), {
      name: '@remix-run/cookie',
      version: '1.0.0',
      filePath: 'src/lib/cookie.ts',
    })
  })

  it('parses encoded and unencoded semver ranges', () => {
    assert.deepEqual(parsePackagePath('react@%5E18.2'), {
      name: 'react',
      version: '^18.2',
      filePath: '',
    })
    assert.deepEqual(parsePackagePath('lodash@%7E4.17'), {
      name: 'lodash',
      version: '~4.17',
      filePath: '',
    })
    assert.deepEqual(parsePackagePath('react@^18.2'), {
      name: 'react',
      version: '^18.2',
      filePath: '',
    })
  })

  it('throws InvalidPathError for incomplete scoped package paths', () => {
    assert.throws(() => parsePackagePath('@remix-run'), {
      name: 'InvalidPathError',
    })
  })
})

describe('resolveVersion', () => {
  let mockMetadata: PackageMetadata = {
    name: 'test-package',
    'dist-tags': {
      latest: '2.0.0',
      beta: '3.0.0-beta.1',
      next: '2.1.0-alpha.1',
    },
    versions: {
      '1.0.0': {
        name: 'test-package',
        version: '1.0.0',
        dist: { tarball: 'http://example.com/1.0.0.tgz', shasum: 'abc' },
      },
      '1.0.1': {
        name: 'test-package',
        version: '1.0.1',
        dist: { tarball: 'http://example.com/1.0.1.tgz', shasum: 'def' },
      },
      '1.1.0': {
        name: 'test-package',
        version: '1.1.0',
        dist: { tarball: 'http://example.com/1.1.0.tgz', shasum: 'ghi' },
      },
      '2.0.0': {
        name: 'test-package',
        version: '2.0.0',
        dist: { tarball: 'http://example.com/2.0.0.tgz', shasum: 'jkl' },
      },
      '3.0.0-beta.1': {
        name: 'test-package',
        version: '3.0.0-beta.1',
        dist: { tarball: 'http://example.com/3.0.0-beta.1.tgz', shasum: 'mno' },
      },
      '2.1.0-alpha.1': {
        name: 'test-package',
        version: '2.1.0-alpha.1',
        dist: { tarball: 'http://example.com/2.1.0-alpha.1.tgz', shasum: 'pqr' },
      },
    },
  }

  it('resolves dist-tags and exact versions', () => {
    assert.equal(resolveVersion(mockMetadata, 'latest'), '2.0.0')
    assert.equal(resolveVersion(mockMetadata, 'beta'), '3.0.0-beta.1')
    assert.equal(resolveVersion(mockMetadata, 'next'), '2.1.0-alpha.1')
    assert.equal(resolveVersion(mockMetadata, '1.0.0'), '1.0.0')
    assert.equal(resolveVersion(mockMetadata, '2.0.0'), '2.0.0')
  })

  it('resolves partial versions and semver ranges to highest matching version', () => {
    assert.equal(resolveVersion(mockMetadata, '1'), '1.1.0')
    assert.equal(resolveVersion(mockMetadata, '1.0'), '1.0.1')
    assert.equal(resolveVersion(mockMetadata, '^1.0.0'), '1.1.0')
    assert.equal(resolveVersion(mockMetadata, '~1.0.0'), '1.0.1')
    assert.equal(resolveVersion(mockMetadata, '>=1.0.0'), '2.0.0')
    assert.equal(resolveVersion(mockMetadata, '>=1.0.0 <2.0.0'), '1.1.0')
  })

  it('throws VersionNotFoundError when no version matches', () => {
    assert.throws(() => resolveVersion(mockMetadata, '5.0.0'), { name: 'VersionNotFoundError' })
    assert.throws(() => resolveVersion(mockMetadata, '4'), { name: 'VersionNotFoundError' })
    assert.throws(() => resolveVersion(mockMetadata, '^5.0.0'), { name: 'VersionNotFoundError' })
  })
})

describe('isFullyResolvedVersion', () => {
  let mockMetadata: PackageMetadata = {
    name: 'test-package',
    'dist-tags': {
      latest: '2.0.0',
    },
    versions: {
      '1.0.0': {
        name: 'test-package',
        version: '1.0.0',
        dist: { tarball: 'http://example.com/1.0.0.tgz', shasum: 'abc' },
      },
      '2.0.0': {
        name: 'test-package',
        version: '2.0.0',
        dist: { tarball: 'http://example.com/2.0.0.tgz', shasum: 'def' },
      },
    },
  }

  it('returns true only for exact published versions', () => {
    assert.equal(isFullyResolvedVersion(mockMetadata, '1.0.0'), true)
    assert.equal(isFullyResolvedVersion(mockMetadata, '2.0.0'), true)
    assert.equal(isFullyResolvedVersion(mockMetadata, 'latest'), false)
    assert.equal(isFullyResolvedVersion(mockMetadata, '1'), false)
    assert.equal(isFullyResolvedVersion(mockMetadata, '1.0'), false)
    assert.equal(isFullyResolvedVersion(mockMetadata, '^1.0.0'), false)
    assert.equal(isFullyResolvedVersion(mockMetadata, '~1.0.0'), false)
    assert.equal(isFullyResolvedVersion(mockMetadata, '>=1.0.0'), false)
    assert.equal(isFullyResolvedVersion(mockMetadata, '3.0.0'), false)
  })
})

describe('getFilesAtPath', () => {
  let mockFiles: Map<string, PackageFile> = new Map([
    ['dist', { name: 'dist', path: 'dist', size: 0, type: 'directory' }],
    ['src', { name: 'src', path: 'src', size: 0, type: 'directory' }],
    ['LICENSE', { name: 'LICENSE', path: 'LICENSE', size: 1024, type: 'file' }],
    ['package.json', { name: 'package.json', path: 'package.json', size: 512, type: 'file' }],
    ['README.md', { name: 'README.md', path: 'README.md', size: 2048, type: 'file' }],
    ['src/index.ts', { name: 'index.ts', path: 'src/index.ts', size: 256, type: 'file' }],
    ['src/lib', { name: 'lib', path: 'src/lib', size: 0, type: 'directory' }],
    ['src/lib/utils.ts', { name: 'utils.ts', path: 'src/lib/utils.ts', size: 128, type: 'file' }],
    ['dist/index.js', { name: 'index.js', path: 'dist/index.js', size: 384, type: 'file' }],
    ['dist/index.d.ts', { name: 'index.d.ts', path: 'dist/index.d.ts', size: 192, type: 'file' }],
  ])

  it('lists root and nested directories with directories sorted before files', () => {
    assert.deepEqual(
      getFilesAtPath(mockFiles, '').map((f) => [f.name, f.type]),
      [
        ['dist', 'directory'],
        ['src', 'directory'],
        ['LICENSE', 'file'],
        ['package.json', 'file'],
        ['README.md', 'file'],
      ],
    )
    assert.deepEqual(
      getFilesAtPath(mockFiles, 'src').map((f) => f.name),
      ['lib', 'index.ts'],
    )
    assert.deepEqual(
      getFilesAtPath(mockFiles, 'src/lib').map((f) => f.name),
      ['utils.ts'],
    )
    assert.deepEqual(
      getFilesAtPath(mockFiles, 'dist').map((f) => f.name),
      ['index.d.ts', 'index.js'],
    )
  })

  it('normalizes leading and trailing slashes and returns empty for missing paths', () => {
    assert.deepEqual(
      getFilesAtPath(mockFiles, 'src/').map((f) => f.name),
      ['lib', 'index.ts'],
    )
    assert.deepEqual(
      getFilesAtPath(mockFiles, '/src').map((f) => f.name),
      ['lib', 'index.ts'],
    )
    assert.deepEqual(getFilesAtPath(mockFiles, 'nonexistent'), [])
  })
})

describe('Error classes', () => {
  it('sets name, metadata properties, and message on each error type', () => {
    let packageError = new PackageNotFoundError('my-package')
    assert.equal(packageError.name, 'PackageNotFoundError')
    assert.equal(packageError.packageName, 'my-package')
    assert.equal(packageError.message, 'Package not found: my-package')

    let versionError = new VersionNotFoundError('my-package', '5.0.0')
    assert.equal(versionError.name, 'VersionNotFoundError')
    assert.equal(versionError.packageName, 'my-package')
    assert.equal(versionError.version, '5.0.0')
    assert.equal(versionError.message, 'Version not found: my-package@5.0.0')

    let pathError = new InvalidPathError('@incomplete')
    assert.equal(pathError.name, 'InvalidPathError')
    assert.equal(pathError.path, '@incomplete')
    assert.equal(pathError.message, 'Invalid package path: @incomplete')
  })
})
