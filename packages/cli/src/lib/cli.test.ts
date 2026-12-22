import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import * as process from 'node:process'
import { fileURLToPath } from 'node:url'
import * as assert from '@remix-run/assert'
import { after, before, describe, it } from '@remix-run/test'

import { cleanCliTemplate, syncCliTemplate } from '../../../../scripts/utils/cli-template.ts'
import { captureOutput } from '../../test/capture-output.ts'
import { withEnv } from '../../test/with-env.ts'
import { runRemix } from '../index.ts'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const REMIX_PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'packages', 'remix', 'package.json')
const ANSI_CSI = `${String.fromCharCode(27)}[`

const ROOT_HELP_TEXT = [
  'Usage:',
  '  remix <command> [options]',
  '',
  'Commands:',
  '  assets [command]  List or inspect browser-reachable assets',
  '  completion        Print shell completion scripts for Remix',
  '  help [command]    Show help for Remix commands',
  '  new <name>        Create a new Remix project',
  '  db <command>      Manage the current app database',
  '  doctor            Check project health for the current project',
  '  routes            Show the route tree for the current project',
  '  test [glob]       Run tests for the current project',
  '  version           Show the current Remix version',
  '',
  'Options:',
  '  --config <path>  Use a custom Remix config file',
  '  -h, --help       Show help',
  '  --no-color       Disable ANSI color output',
  '  -v, --version    Show version',
  '',
  'Examples:',
  '  remix assets',
  '  remix completion bash',
  '  remix help',
  '  remix help completion',
  '  remix help doctor',
  '  remix db status',
  '  remix doctor',
  '  remix new my-remix-app',
  '  remix new my-remix-app --app-name "My Remix App"',
  '  remix routes',
  '  remix test',
  '  remix version',
  '',
].join('\n')

const HELP_COMMAND_HELP_TEXT = [
  'Usage:',
  '  remix help [command]',
  '',
  'Show help for Remix commands.',
  '',
  'Examples:',
  '  remix help',
  '  remix help assets',
  '  remix help completion',
  '  remix help db',
  '  remix help doctor',
  '  remix help new',
  '  remix help routes',
  '  remix help test',
  '  remix help version',
  '',
].join('\n')

const NEW_COMMAND_HELP_TEXT = [
  'Usage:',
  '  remix new <target-dir> [--app-name <name>] [--force]',
  '',
  'Create a new Remix project in the target directory.',
  '',
  'Examples:',
  '  remix new ./my-remix-app',
  '  remix new ./my-remix-app --app-name "My Remix App"',
  '  remix new ./my-remix-app --force',
  '',
].join('\n')

const VERSION_COMMAND_HELP_TEXT = [
  'Usage:',
  '  remix version',
  '',
  'Show the current Remix version.',
  '',
  'Examples:',
  '  remix version',
  '  remix --version',
  '',
].join('\n')

const UNKNOWN_COMMAND_ERROR_TEXT = [
  'Error [RMX_UNKNOWN_COMMAND] Unknown command',
  'Unknown command: unknown',
  '',
  'Try:',
  '  Run `remix help` to see available commands.',
  '',
  ROOT_HELP_TEXT,
].join('\n')

const UNKNOWN_HELP_TOPIC_ERROR_TEXT = [
  'Error [RMX_UNKNOWN_HELP_TOPIC] Unknown help topic',
  'Unknown help topic: unknown',
  '',
  'Try:',
  '  Run `remix help` to see available commands and help topics.',
  '',
  ROOT_HELP_TEXT,
].join('\n')

describe('run', () => {
  before(async () => {
    await syncCliTemplate(ROOT_DIR)
  })

  after(async () => {
    await cleanCliTemplate(ROOT_DIR)
  })

  it('prints root help via --help, help, and a leading -- separator', async () => {
    for (let argv of [['--help'], ['help'], ['--', '--help']]) {
      let result = await captureOutput(() => runRemix(argv))
      assert.equal(result.exitCode, 0)
      assert.equal(result.stdout, ROOT_HELP_TEXT)
      assert.equal(result.stderr, '')
    }
  })

  it('prints command help from --help and the help command', async () => {
    let helpHelp = await captureOutput(() => runRemix(['help', '--help']))
    assert.equal(helpHelp.exitCode, 0)
    assert.equal(helpHelp.stdout, HELP_COMMAND_HELP_TEXT)
    assert.equal(helpHelp.stderr, '')

    let newHelp = await captureOutput(() => runRemix(['new', '--help']))
    let newNoArgs = await captureOutput(() => runRemix(['new']))
    assert.equal(newHelp.exitCode, 0)
    assert.equal(newHelp.stdout, NEW_COMMAND_HELP_TEXT)
    assert.equal(newNoArgs.stdout, NEW_COMMAND_HELP_TEXT)
    assert.equal(newHelp.stderr, '')

    let versionHelp = await captureOutput(() => runRemix(['version', '--help']))
    assert.equal(versionHelp.exitCode, 0)
    assert.equal(versionHelp.stdout, VERSION_COMMAND_HELP_TEXT)
    assert.equal(versionHelp.stderr, '')

    for (let command of [
      'assets',
      'completion',
      'db',
      'doctor',
      'help',
      'new',
      'routes',
      'test',
      'version',
    ]) {
      let viaFlag = await captureOutput(() => runRemix([command, '--help']))
      let viaHelp = await captureOutput(() => runRemix(['help', command]))
      assert.equal(viaHelp.exitCode, 0, command)
      assert.equal(viaHelp.stdout, viaFlag.stdout, command)
      assert.equal(viaHelp.stderr, '', command)
    }
  })

  it('prints the configured version and ignores REMIX_VERSION', async () => {
    for (let argv of [['--version'], ['version'], ['--no-color', '--', '--version']]) {
      let result = await withEnv({ REMIX_VERSION: '4.5.6' }, () =>
        captureOutput(() => runRemix(argv, { remixVersion: '9.9.9' })),
      )
      assert.equal(result.exitCode, 0)
      assert.equal(result.stdout, '9.9.9\n')
      assert.equal(result.stderr, '')
    }
  })

  it('resolves the current Remix package version by default and from the runtime cwd', async () => {
    let remixVersion = await readRepoRemixVersion()
    let defaultResult = await captureOutput(() => runRemix(['version']))

    assert.equal(defaultResult.exitCode, 0)
    assert.equal(defaultResult.stdout, `${remixVersion}\n`)
    assert.equal(defaultResult.stderr, '')

    let projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-version-'))

    try {
      await fs.mkdir(path.join(projectDir, 'node_modules', 'remix'), { recursive: true })
      await fs.writeFile(
        path.join(projectDir, 'node_modules', 'remix', 'package.json'),
        `${JSON.stringify({ name: 'remix', version: '1.2.3' }, null, 2)}\n`,
        'utf8',
      )

      let cwdResult = await captureOutput(() => runRemix(['version'], { cwd: projectDir }))

      assert.equal(cwdResult.exitCode, 0)
      assert.equal(cwdResult.stdout, '1.2.3\n')
      assert.equal(cwdResult.stderr, '')
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true })
    }
  })

  it('disables ANSI color output with the global --no-color flag', async () => {
    let [colored, plain] = await withEnv(
      { FORCE_COLOR: '1', NO_COLOR: undefined, TERM: 'xterm-256color' },
      async () => [
        await captureOutput(() => runRemix(['--help']), { stdoutTTY: true }),
        await captureOutput(() => runRemix(['--no-color', '--help']), { stdoutTTY: true }),
      ],
    )

    assert.equal(colored.exitCode, 0)
    assert.ok(colored.stdout.includes(`${ANSI_CSI}1m${ANSI_CSI}94mUsage${ANSI_CSI}0m:`))
    assert.equal(plain.exitCode, 0)
    // `runRemix` still emits a final ANSI reset on TTY exit via `restoreTerminalFormatting()`.
    assert.equal(plain.stdout, `${ROOT_HELP_TEXT}\u001B[0m`)
  })

  it('runs commands that do not read the config despite an invalid remix.json', async () => {
    let projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-broken-config-'))

    try {
      await fs.writeFile(path.join(projectDir, 'remix.json'), '{ "test": nope }', 'utf8')

      let help = await captureOutput(() => runRemix(['--help'], { cwd: projectDir }))
      let version = await captureOutput(() =>
        runRemix(['version'], { cwd: projectDir, remixVersion: '9.9.9' }),
      )

      assert.equal(help.exitCode, 0)
      assert.equal(help.stdout, ROOT_HELP_TEXT)
      assert.equal(version.exitCode, 0)
      assert.equal(version.stdout, '9.9.9\n')
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true })
    }
  })

  it('validates an explicitly selected config for every command', async () => {
    let projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-explicit-config-'))

    try {
      await fs.writeFile(path.join(projectDir, 'remix.json'), '{ "test": nope }', 'utf8')

      let result = await captureOutput(() =>
        runRemix(['--config', 'remix.json', 'version'], { cwd: projectDir, remixVersion: '9.9.9' }),
      )

      assert.equal(result.exitCode, 1)
      assert.match(result.stderr, /Error \[RMX_INVALID_CONFIG\]/)
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true })
    }
  })

  it('fails for unknown commands', async () => {
    let result = await captureOutput(() => runRemix(['unknown']))

    assert.equal(result.exitCode, 1)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr, UNKNOWN_COMMAND_ERROR_TEXT)
  })

  it('fails for unknown help topics', async () => {
    let result = await captureOutput(() => runRemix(['help', 'unknown']))

    assert.equal(result.exitCode, 1)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr, UNKNOWN_HELP_TOPIC_ERROR_TEXT)
  })

  it('renders doctor usage errors without rejecting', async () => {
    let result = await captureOutput(() => runRemix(['doctor', '--bad-flag']))

    assert.equal(result.exitCode, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /Error \[RMX_UNKNOWN_ARGUMENT\] Unknown argument/)
    assert.match(result.stderr, /Unknown argument: --bad-flag/)
    assert.match(result.stderr, /Usage:\n  remix doctor/)
  })

  it('creates the expected scaffold', async () => {
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-'))
    try {
      let appDir = path.join(tmpDir, 'my-app')
      let result = await captureOutput(() => runRemix(['new', appDir, '--app-name', 'My App']))

      assert.equal(result.exitCode, 0)
      assert.match(result.stderr, /• Prepare target directory\.\.\./)
      assert.match(result.stderr, /✓ Prepare target directory/)
      assert.match(result.stderr, /• Generate scaffold files\.\.\./)
      assert.match(result.stderr, /✓ Generate scaffold files/)
      assert.match(result.stderr, /• Finalize package\.json\.\.\./)
      assert.match(result.stderr, /✓ Finalize package\.json/)
      assert.match(result.stderr, /✓ Finalize package\.json\n\n$/)
      assert.match(
        result.stdout,
        new RegExp(`Created My App at ${escapeRegExp(path.relative(process.cwd(), appDir))}`),
      )

      let packageJson = JSON.parse(
        await fs.readFile(path.join(appDir, 'package.json'), 'utf8'),
      ) as {
        dependencies: Record<string, string>
        name: string
      }
      let agentsGuide = await fs.readFile(path.join(appDir, 'AGENTS.md'), 'utf8')
      let readme = await fs.readFile(path.join(appDir, 'README.md'), 'utf8')
      let assets = await fs.readFile(path.join(appDir, 'app', 'assets.ts'), 'utf8')

      // package.json is finalized by the CLI
      assert.equal(packageJson.name, 'my-app')
      assert.equal(packageJson.dependencies.remix, `^${await readRepoRemixVersion()}`)

      // App name placeholders are substituted
      assert.match(agentsGuide, /^# My App Agent Guide/m)
      assert.match(readme, /^# My App/m)

      // Monorepo-only template blocks are stripped
      assert.doesNotMatch(assets, /remix-template:remove-/)
      assert.doesNotMatch(assets, /\bmounts\s*:/)

      // Template files are copied, including nested files, public assets, and the renamed dotfile
      await assertPathExists(path.join(appDir, 'app', 'actions', 'controller.tsx'))
      await assertPathExists(path.join(appDir, 'app', 'actions', 'controller.test.ts'))
      await assertPathExists(path.join(appDir, 'public', 'favicon.svg'))
      await assertPathExists(path.join(appDir, '.gitignore'))
      await assertPathMissing(path.join(appDir, 'gitignore'))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('resolves relative scaffold targets from the configured cwd', async () => {
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-cwd-'))
    let targetDir = `${path.basename(tmpDir)}-app`
    let appDir = path.join(tmpDir, targetDir)
    let strayDir = path.resolve(targetDir)

    try {
      let result = await captureOutput(() =>
        runRemix(['new', targetDir, '--app-name', 'Configured Cwd App'], {
          cwd: tmpDir,
          remixVersion: '4.5.6',
        }),
      )

      assert.equal(result.exitCode, 0, result.stderr)
      assert.match(
        result.stdout,
        new RegExp(`Created Configured Cwd App at ${escapeRegExp(targetDir)}`),
      )
      assert.ok(!result.stdout.includes(tmpDir))
      await assertPathExists(path.join(appDir, 'package.json'))

      let packageJson = JSON.parse(
        await fs.readFile(path.join(appDir, 'package.json'), 'utf8'),
      ) as {
        dependencies: Record<string, string>
      }
      assert.equal(packageJson.dependencies.remix, '^4.5.6')
      await assertPathMissing(path.join(strayDir, 'package.json'))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
      await fs.rm(strayDir, { recursive: true, force: true })
    }
  })

  it('escapes scaffold app names in generated document title defaults', async () => {
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-'))
    try {
      let appDir = path.join(tmpDir, 'quoted-app')
      let appName = `Bob's \\ "App"`
      let result = await captureOutput(() => runRemix(['new', appDir, '--app-name', appName]))

      assert.equal(result.exitCode, 0)

      let documentSource = await fs.readFile(
        path.join(appDir, 'app', 'actions', 'document.tsx'),
        'utf8',
      )
      let homePageSource = await fs.readFile(
        path.join(appDir, 'app', 'actions', 'home-page.tsx'),
        'utf8',
      )
      let encodedAppName = encodeURIComponent(appName)

      assert.match(
        documentSource,
        new RegExp(`readAppDisplayName\\('${escapeRegExp(encodedAppName)}'\\)`),
      )
      assert.ok(!homePageSource.includes('readAppDisplayName'))
      assert.ok(!homePageSource.includes(encodedAppName))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('rejects non-empty target directories without --force', async () => {
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-'))
    try {
      let appDir = path.join(tmpDir, 'my-app')
      await fs.mkdir(appDir, { recursive: true })
      await fs.writeFile(path.join(appDir, 'keep.txt'), 'keep', 'utf8')

      let result = await captureOutput(() => runRemix(['new', appDir]))

      assert.equal(result.exitCode, 1)
      assert.match(
        result.stderr,
        new RegExp(`Target directory is not empty: ${escapeRegExp(appDir)}`),
      )
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('rejects app names that cannot become package names before writing files', async () => {
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-'))

    try {
      let appDir = path.join(tmpDir, 'invalid-name')
      let result = await captureOutput(() => runRemix(['new', appDir, '--app-name', '!!!']))

      assert.equal(result.exitCode, 1)
      assert.equal(result.stdout, '')
      assert.match(result.stderr, /Could not derive a valid package name from "!!!"/)
      await assertPathMissing(appDir)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('marks scaffold generation as failed before rendering the error', async () => {
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-'))

    try {
      let appDir = path.join(tmpDir, 'my-app')
      await fs.mkdir(appDir, { recursive: true })
      await fs.writeFile(path.join(appDir, 'app'), 'blocking file', 'utf8')

      let result = await captureOutput(() => runRemix(['new', appDir, '--force']))

      assert.equal(result.exitCode, 1)
      assert.equal(result.stdout, '')
      assert.match(result.stderr, /• Prepare target directory\.\.\./)
      assert.match(result.stderr, /✓ Prepare target directory/)
      assert.match(result.stderr, /• Generate scaffold files\.\.\./)
      assert.match(result.stderr, /✗ Generate scaffold files/)
      assert.match(result.stderr, /✗ Generate scaffold files\n\n/)
      assert.match(result.stderr, /Target path is not a directory|EEXIST|ENOTDIR/)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('uses REMIX_VERSION override when scaffolding', async () => {
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-cli-'))
    try {
      let appDir = path.join(tmpDir, 'my-app')
      let result = await withEnv({ REMIX_VERSION: '4.5.6' }, () =>
        captureOutput(() => runRemix(['new', appDir], { remixVersion: '9.9.9' })),
      )

      assert.equal(result.exitCode, 0)

      let packageJson = JSON.parse(
        await fs.readFile(path.join(appDir, 'package.json'), 'utf8'),
      ) as {
        dependencies: Record<string, string>
      }

      assert.equal(packageJson.dependencies.remix, '4.5.6')
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('rejects the removed remix version flag', async () => {
    let result = await captureOutput(() => runRemix(['new', 'my-app', '--remix-version', '1.2.3']))

    assert.equal(result.exitCode, 1)
    assert.match(result.stderr, /Unknown argument: --remix-version/)
  })
})

async function readRepoRemixVersion(): Promise<string> {
  let packageJson = JSON.parse(await fs.readFile(REMIX_PACKAGE_JSON_PATH, 'utf8')) as {
    version: string
  }
  return packageJson.version
}

async function assertPathExists(filePath: string): Promise<void> {
  await fs.access(filePath)
}

async function assertPathMissing(filePath: string): Promise<void> {
  await assert.rejects(fs.access(filePath), (error: unknown) => {
    let nodeError = error as NodeJS.ErrnoException
    return nodeError.code === 'ENOENT'
  })
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+*?.-]/g, '\\$&')
}
