import assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  getAffectedWorkspaceDirs,
  getChangedWorkspaceDirs,
  getFullRunReasons,
} from './workspaces.ts'
import type { WorkspaceInfo } from './workspaces.ts'

function makeWorkspace(
  dir: string,
  name: string,
  { dependencies = [], scripts = ['test', 'typecheck'] }: Partial<WorkspaceInfo> = {},
): WorkspaceInfo {
  return { dir, name, dependencies, scripts }
}

describe('getChangedWorkspaceDirs', () => {
  it('includes a nested benchmark and its enclosing package without a dependency edge', () => {
    let workspaces = [
      makeWorkspace('packages/component', '@remix-run/component'),
      makeWorkspace('packages/component/bench', 'component-bench', { scripts: ['typecheck'] }),
    ]

    assert.deepEqual(
      [...getChangedWorkspaceDirs(['packages/component/bench/runner.ts'], workspaces)].sort(),
      ['packages/component', 'packages/component/bench'],
    )
  })
})

describe('getAffectedWorkspaceDirs', () => {
  it('includes reverse dependents across workspaces', () => {
    let workspaces = [
      makeWorkspace('packages/headers', '@remix-run/headers'),
      makeWorkspace('packages/cookie', '@remix-run/cookie', {
        dependencies: ['@remix-run/headers'],
      }),
      makeWorkspace('docs/site', 'remix-docs', {
        dependencies: ['remix'],
        scripts: ['typecheck'],
      }),
      makeWorkspace('packages/remix', 'remix', {
        dependencies: ['@remix-run/cookie'],
      }),
    ]

    assert.deepEqual(getAffectedWorkspaceDirs(new Set(['packages/headers']), workspaces), [
      'docs/site',
      'packages/cookie',
      'packages/headers',
      'packages/remix',
    ])
  })
})

describe('workspace test inputs', () => {
  it('includes the parent suite and dependents for a nested fixture without test scripts', () => {
    let workspaces = [
      makeWorkspace('packages/cli', '@remix-run/cli', { scripts: ['test'] }),
      makeWorkspace('packages/cli/test/fixtures/routes-basic', 'routes-basic-fixture', {
        scripts: [],
      }),
      makeWorkspace('demos/app', 'app', {
        dependencies: ['@remix-run/cli'],
        scripts: ['test'],
      }),
    ]
    let changed = getChangedWorkspaceDirs(
      ['packages/cli/test/fixtures/routes-basic/app/routes.ts'],
      workspaces,
    )
    let affected = getAffectedWorkspaceDirs(changed, workspaces)

    assert.deepEqual(
      workspaces
        .filter(
          (workspace) => affected.includes(workspace.dir) && workspace.scripts.includes('test'),
        )
        .map((workspace) => workspace.dir),
      ['packages/cli', 'demos/app'],
    )
  })

  it('includes CLI scaffolding tests when the app template changes', () => {
    let workspaces = [
      makeWorkspace('packages/cli', '@remix-run/cli', { scripts: ['test'] }),
      makeWorkspace('template', 'remix-template', { scripts: ['test'] }),
    ]

    assert.deepEqual(
      getAffectedWorkspaceDirs(
        getChangedWorkspaceDirs(['template/package.json'], workspaces),
        workspaces,
      ),
      ['packages/cli', 'template'],
    )
  })
})

describe('getFullRunReasons', () => {
  it('requires a full run for shared config, script, and CI changes while ignoring unrelated root files', () => {
    let sharedFiles = [
      'package.json',
      'playwright.config.ts',
      'playwright.config.js',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.json',
      'tsconfig.shared.json',
      'scripts/run-changed-workspaces.ts',
      'scripts/utils/workspaces.ts',
      '.github/workflows/check-pr.yaml',
      '.github/actions/setup-node-pnpm-cache/action.yaml',
    ]

    assert.deepEqual(getFullRunReasons([...sharedFiles, 'README.md'], []), sharedFiles)
  })

  it('flags deleted workspace manifests, including nested workspaces under an existing parent', () => {
    let workspaces = [makeWorkspace('packages/component', '@remix-run/component')]

    assert.deepEqual(
      getFullRunReasons(
        [
          'packages/component/package.json',
          'packages/removed/package.json',
          'packages/component/removed/package.json',
        ],
        workspaces,
      ),
      ['packages/removed/package.json', 'packages/component/removed/package.json'],
    )
  })
})
