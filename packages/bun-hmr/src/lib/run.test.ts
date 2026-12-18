import * as fs from 'node:fs/promises'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import * as path from 'node:path'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { HmrServerExitedError, run } from './run.ts'
import {
  createHmrSupervisor,
  getSupervisorWatchedDirectories,
  getSupervisorWatchEvents,
} from './runner.ts'

const packageRoot = fileURLToPath(new URL('../../', import.meta.url))
const isWindows = process.platform === 'win32'
// Failure bounds for awaited signals. Tests resolve as soon as the signal arrives.
const failureTimeout = 5_000
const fixtureServerReadyTimeout = isWindows ? 15_000 : failureTimeout

describe('bun-hmr', () => {
  it('validates browserHmrChannel.port before starting', () => {
    for (let port of [-1, 65_536, 1.5]) {
      assert.throws(() => run('server.ts', { browserHmrChannel: { port } }), {
        name: 'TypeError',
        message: `Invalid browser HMR channel port: ${port}`,
      })
    }
  })

  it('stops the fixture child server during cleanup', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': 'export function getMessage() { return "hello" }',
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'hello')

      await server.stop()

      assert.throws(() => process.kill(ready.pid, 0), { code: 'ESRCH' })
    } finally {
      await server.stop()
    }
  })

  it('runs an entry module with a shebang', async () => {
    await using fixture = await createFixture({
      'server.ts': '#!/usr/bin/env bun\n' + getServerSource('./message.ts', 'getMessage()'),
      'message.ts': 'export function getMessage() { return "hello" }',
    })
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'hello')
    } finally {
      await server.stop()
    }
  })

  it('hot updates self-accepting modules without restarting the server', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': getSelfAcceptingMessageSource('one'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        getSelfAcceptingMessageSource('two'),
      )

      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'two')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('preserves canonical import.meta properties and built-in resolution', async () => {
    let getMetaMessageSource = (version: number) => `
        let current = ${version}
        export function getMessage() {
          return JSON.stringify({
            version: current,
            builtin: import.meta.resolve('node:fs'),
            builtinSync: import.meta.resolveSync('node:fs'),
            resolvedRelative: import.meta.resolve('./sub/target.ts'),
            resolvedWithParent: import.meta.resolve(
              './target.ts',
              new URL('./sub/other.ts', import.meta.url),
            ),
            resolvedSyncRelative: import.meta.resolveSync('./sub/target.ts'),
            resolvedSyncWithParent: import.meta.resolveSync(
              './target.ts',
              new URL('./sub/other.ts', import.meta.url).href,
            ),
            url: import.meta.url,
            path: import.meta.path,
            file: import.meta.file,
            filename: import.meta.filename,
            dir: import.meta.dir,
            dirname: import.meta.dirname,
            envMatchesProcessEnv: import.meta.env === process.env,
            main: import.meta.main,
          })
        }
        if (import.meta.hot) {
          import.meta.hot.accept((mod) => {
            if (mod) current = JSON.parse(mod.getMessage()).version
          })
        }
      `
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': getMetaMessageSource(1),
      'sub/target.ts': 'export const ok = true\n',
    })
    let server = startFixtureServer(fixture.path)
    let messagePath = path.join(fixture.path, 'message.ts')
    let targetPath = path.join(fixture.path, 'sub/target.ts')
    let expected = (version: number) => ({
      version,
      builtin: 'node:fs',
      builtinSync: 'node:fs',
      resolvedRelative: pathToFileURL(targetPath).href,
      resolvedWithParent: pathToFileURL(targetPath).href,
      resolvedSyncRelative: targetPath,
      resolvedSyncWithParent: targetPath,
      url: pathToFileURL(messagePath).href,
      path: messagePath,
      file: 'message.ts',
      filename: messagePath,
      dir: fixture.path,
      dirname: fixture.path,
      envMatchesProcessEnv: true,
      main: false,
    })
    try {
      let ready = await server.waitForReady(0)
      assert.deepEqual(JSON.parse(await fetchText(ready.port)), expected(1))

      await writeFileAtomically(messagePath, getMetaMessageSource(2))
      await waitForHotUpdate(server, /message\.ts/)
      assert.deepEqual(JSON.parse(await fetchText(ready.port)), expected(2))
    } finally {
      await server.stop()
    }
  })

  it('loads CommonJS package dependencies and restarts when direct or transitive files change', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': `import readMessage from 'fixture-commonjs'
        export function getMessage() { return readMessage() }`,
      'node_modules/fixture-commonjs/package.json': JSON.stringify({
        name: 'fixture-commonjs',
        main: './index.js',
      }),
      'node_modules/fixture-commonjs/index.js': `const message = require('./message.js')
        module.exports = function readMessage() { return message }`,
      'node_modules/fixture-commonjs/message.js': `module.exports = 'one'`,
    })
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'node_modules/fixture-commonjs/message.js'),
        `module.exports = 'two'`,
      )
      let firstRestart = await server.waitForReady(1)
      assert.notEqual(firstRestart.pid, ready.pid)
      assert.equal(await fetchText(firstRestart.port), 'two')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'node_modules/fixture-commonjs/index.js'),
        `module.exports = function readMessage() { return 'three' }`,
      )
      let secondRestart = await server.waitForReady(2)
      assert.notEqual(secondRestart.pid, firstRestart.pid)
      assert.equal(await fetchText(secondRestart.port), 'three')
    } finally {
      await server.stop()
    }
  })

  it('restarts when a relative dependency loaded through createRequire changes', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': `import { createRequire } from 'node:module'
        const require = createRequire(import.meta.url)
        const dependency = require('./node_modules/fixture-message/index.cjs')
        export function getMessage() { return dependency.getMessage() }`,
      'node_modules/fixture-message/package.json': JSON.stringify({ main: 'index.cjs' }),
      'node_modules/fixture-message/index.cjs': `module.exports = require('./message.cjs')`,
      'node_modules/fixture-message/message.cjs': `exports.getMessage = () => 'one'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'node_modules/fixture-message/message.cjs'),
        `exports.getMessage = () => 'two'`,
      )

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      assert.equal(await fetchText(restarted.port), 'two')
    } finally {
      await server.stop()
    }
  })

  it('keeps watching CommonJS dependencies after importing a cached URL alias', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `import { getMessage } from 'fixture-message'`,
        `await import(new URL('./node_modules/fixture-message/index.cjs?again', import.meta.url))`,
        `await import(new URL('./node_modules/fixture-message/index.cjs#again', import.meta.url))`,
        // Loading a new module synchronises watches after the cached import.
        `await import('./fresh.ts')`,
        `export { getMessage }`,
      ].join('\n'),
      'fresh.ts': `export const fresh = true`,
      'node_modules/fixture-message/package.json': JSON.stringify({ main: 'index.cjs' }),
      'node_modules/fixture-message/index.cjs': `module.exports = require('./nested/message.cjs')`,
      'node_modules/fixture-message/nested/message.cjs': `exports.getMessage = () => 'one'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'node_modules/fixture-message/nested/message.cjs'),
        `exports.getMessage = () => 'two'`,
      )

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      assert.equal(await fetchText(restarted.port), 'two')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'node_modules/fixture-message/nested/message.cjs'),
        `exports.getMessage = () => 'three'`,
      )

      let restartedAgain = await server.waitForReady(2)
      assert.notEqual(restartedAgain.pid, restarted.pid)
      assert.equal(await fetchText(restartedAgain.port), 'three')
    } finally {
      await server.stop()
    }
  })

  it('stops watching obsolete dependencies after CommonJS cache eviction', async () => {
    await using fixture = await createFixture({
      'server.ts': [
        `import { createRequire } from 'node:module'`,
        `let require = createRequire(import.meta.url)`,
        `globalThis.currentDependency = './old/value.cjs'`,
        `require('./entry.cjs')`,
        `await import(new URL('./entry.cjs?cached', import.meta.url))`,
        `globalThis.currentDependency = './current/value.cjs'`,
        `delete require.cache[require.resolve('./entry.cjs')]`,
        `require('./entry.cjs')`,
        getIdleHmrServerSource(),
      ].join('\n'),
      'entry.cjs': `module.exports = require(globalThis.currentDependency)`,
      'old/value.cjs': `module.exports = 'old'`,
      'current/value.cjs': `module.exports = 'current'`,
    })
    let supervisor = createFixtureSupervisor(fixture.path)
    let closed = supervisor.start()

    try {
      await supervisor.ready()
      let watcher = getSupervisorWatchEvents(supervisor)!
      watcher.emit(
        'all',
        'change',
        'old/value.cjs',
        await fs.stat(path.join(fixture.path, 'old/value.cjs')),
      )
      await supervisor.ready()
      assert.equal(supervisor.generation, 0)

      watcher.emit(
        'all',
        'change',
        'current/value.cjs',
        await fs.stat(path.join(fixture.path, 'current/value.cjs')),
      )
      await supervisor.ready()
      assert.equal(supervisor.generation, 1)
    } finally {
      await supervisor.stop()
      await closed
    }
  })

  it('restarts when an accepted CommonJS dependency changes', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `import dependency from './dependency.cjs'`,
        `let message = dependency.message`,
        `export function getMessage() { return message }`,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept('./dependency.cjs', (module) => { message = module.default.message })`,
        `}`,
      ].join('\n'),
      'dependency.cjs': `exports.message = 'one'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'dependency.cjs'),
        `exports.message = 'two'`,
      )

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      assert.equal(await fetchText(restarted.port), 'two')
    } finally {
      await server.stop()
    }
  })

  it('keeps watching cached CommonJS dependencies after an ESM hot update', async () => {
    let getMessageSource = (prefix: string) =>
      [
        `import dependency from './dependency.cjs'`,
        `export let message = ${JSON.stringify(prefix)} + dependency.message`,
        `export function getMessage() { return message }`,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept((module) => { message = module.message })`,
        `}`,
      ].join('\n')
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': getMessageSource('one-'),
      'dependency.cjs': `module.exports = require('./value.cjs')`,
      'value.cjs': `exports.message = 'a'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one-a')
      await server.waitForRunnerReady()

      await writeFileAtomically(path.join(fixture.path, 'message.ts'), getMessageSource('two-'))
      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'two-a')
      await server.waitForRunnerReady()

      await writeFileAtomically(path.join(fixture.path, 'value.cjs'), `exports.message = 'b'`)

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      assert.equal(await fetchText(restarted.port), 'two-b')
    } finally {
      await server.stop()
    }
  })

  it('restarts when imported or required JSON files change', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `import config from './config.json' with { type: 'json' }`,
        `import { getData } from './reader.cjs'`,
        `export function getMessage() { return config.message + ':' + getData() }`,
      ].join('\n'),
      'reader.cjs': `const data = require('./data.json'); exports.getData = () => data.message`,
      'config.json': JSON.stringify({ message: 'esm-one' }),
      'data.json': JSON.stringify({ message: 'cjs-one' }),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'esm-one:cjs-one')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'data.json'),
        JSON.stringify({ message: 'cjs-two' }),
      )
      let firstRestart = await server.waitForReady(1)
      assert.notEqual(firstRestart.pid, ready.pid)
      assert.equal(await fetchText(firstRestart.port), 'esm-one:cjs-two')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'config.json'),
        JSON.stringify({ message: 'esm-two' }),
      )
      let secondRestart = await server.waitForReady(2)
      assert.notEqual(secondRestart.pid, firstRestart.pid)
      assert.equal(await fetchText(secondRestart.port), 'esm-two:cjs-two')
    } finally {
      await server.stop()
    }
  })

  it('restarts when CommonJS or createRequire dependencies change below an accepting importer', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `import { createRequire } from 'node:module'`,
        `import dependency from './dependency.cjs'`,
        `let require = createRequire(import.meta.url)`,
        `let tsValue = require('./value.ts').message`,
        `export function getMessage() { return dependency.message + ':' + tsValue }`,
        `if (import.meta.hot) import.meta.hot.accept()`,
      ].join('\n'),
      'dependency.cjs': `module.exports = require('./value.mjs')`,
      'value.mjs': `export const message = 'mjs-one'`,
      'value.ts': `export const message = 'ts-one'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'mjs-one:ts-one')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'value.mjs'),
        `export const message = 'mjs-two'`,
      )
      let firstRestart = await server.waitForReady(1)
      assert.notEqual(firstRestart.pid, ready.pid)
      assert.equal(await fetchText(firstRestart.port), 'mjs-two:ts-one')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'value.ts'),
        `export const message = 'ts-two'`,
      )
      let secondRestart = await server.waitForReady(2)
      assert.notEqual(secondRestart.pid, firstRestart.pid)
      assert.equal(await fetchText(secondRestart.port), 'mjs-two:ts-two')
    } finally {
      await server.stop()
    }
  })

  it('tracks computed and URL-valued dynamic imports across repeated dependency updates', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `let specifier = './computed.ts'`,
        `let { value: computed } = await import(specifier)`,
        `let { value: fromUrl } = await import(new URL('./from-url.ts', import.meta.url))`,
        `export function getMessage() { return computed + ':' + fromUrl }`,
        `import.meta.hot.accept(['./unused.ts', './computed.ts'], (modules) => {`,
        `  if (modules[0] !== undefined) throw new Error('Unexpected unchanged dependency')`,
        `  computed = modules[1].value`,
        `})`,
        `import.meta.hot.accept('./from-url.ts', (module) => { fromUrl = module.value })`,
      ].join('\n'),
      'computed.ts': `export const value = 'c1'`,
      'from-url.ts': `export const value = 'u1'`,
      'unused.ts': `export const unused = true`,
    })
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'c1:u1')

      await writeFileAtomically(path.join(fixture.path, 'computed.ts'), `export const value = 'c2'`)
      await waitForHotUpdate(server, /computed\.ts/)
      assert.equal(await fetchText(ready.port), 'c2:u1')

      await writeFileAtomically(path.join(fixture.path, 'from-url.ts'), `export const value = 'u2'`)
      await waitForHotUpdate(server, /from-url\.ts/)
      assert.equal(await fetchText(ready.port), 'c2:u2')

      await writeFileAtomically(path.join(fixture.path, 'from-url.ts'), `export const value = 'u3'`)
      await waitForOutput(server, /hmr update from-url\.ts[\s\S]*hmr update from-url\.ts/)
      await server.waitForRunnerReady()
      assert.equal(await fetchText(ready.port), 'c2:u3')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('preserves dynamic import laziness, rejection semantics, and import options', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `export function loadOptional() { return import('./not-installed.ts') }`,
        `let specifier = './missing-computed.ts'`,
        `let literal = await import('./missing-literal.ts').catch(() => 'literal fallback')`,
        `let computed = await import(specifier).catch(() => 'computed fallback')`,
        `let specifierObject = { toString() { throw new Error('conversion failed') } }`,
        `let conversion = await import(specifierObject).catch(() => 'conversion fallback')`,
        `let text = await import('./config.json', { with: { type: 'text' } })`,
        `export function getMessage() { return [literal, computed, conversion, text.default].join('|') }`,
      ].join('\n'),
      'config.json': JSON.stringify({ message: 'read as text' }),
    })
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      assert.equal(
        await fetchText(ready.port),
        `literal fallback|computed fallback|conversion fallback|${JSON.stringify({ message: 'read as text' })}`,
      )
    } finally {
      await server.stop()
    }
  })

  it('applies asynchronous transform modules in order on initial loads and repeated updates', async () => {
    await using fixture = await createFixture(
      {
        'server.ts': getServerSource('./message.ts', 'getMessage()'),
        'message.ts': getSelfAcceptingMessageSource('original-one'),
        'prefix.txt': 'intermediate-',
        'first-transform.ts': `import { readFile } from 'node:fs/promises'
          export default async function transform(source, { moduleUrl }) {
            if (!moduleUrl.endsWith('/message.ts')) return
            if (moduleUrl.includes('?')) throw new Error('Expected original file URL')
            if (!process.send) throw new Error('Expected transform to run in the child process')
            let prefix = await readFile(new URL('./prefix.txt', import.meta.url), 'utf8')
            return { code: source.replaceAll('original-', prefix) }
          }`,
        'second-transform.ts': `export default function transform(source) {
          return { code: source.replaceAll('intermediate-', 'transformed-') }
        }`,
        'skip-transform.ts': `export default function transform() {}`,
      },
      { transforms: ['./first-transform.ts', './skip-transform.ts', './second-transform.ts'] },
    )
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'transformed-one')
      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        getSelfAcceptingMessageSource('original-two'),
      )
      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'transformed-two')
      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        getSelfAcceptingMessageSource('original-three'),
      )
      await waitForOutput(server, /hmr update message\.ts[\s\S]*hmr update message\.ts/)
      await server.waitForRunnerReady()
      assert.equal(await fetchText(ready.port), 'transformed-three')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('transforms ES modules while leaving CommonJS dependencies with Bun', async () => {
    await using fixture = await createFixture(
      {
        'server.ts': getServerSource('./message.ts', 'getMessage()'),
        'message.ts': `import { createRequire } from 'node:module'
          import local from './value.cjs'
          import dependency from 'fixture-commonjs'
          const require = createRequire(import.meta.url)
          const required = require('./value.cjs')
          export function getMessage() {
            return ['esm-original', local.message, required.message, dependency.message].join(', ')
          }`,
        'value.cjs': `module.exports = { message: 'local-one' }`,
        'node_modules/fixture-commonjs/package.json': JSON.stringify({ main: 'index.js' }),
        'node_modules/fixture-commonjs/index.js': `module.exports = { message: 'dependency' }`,
        'transform.ts': `export default function transform(source, { moduleUrl }) {
          if (moduleUrl.endsWith('.cjs') || moduleUrl.endsWith('/fixture-commonjs/index.js')) {
            throw new Error('CommonJS source must stay with Bun')
          }
          return { code: source.replaceAll('esm-original', 'esm-transformed') }
        }`,
      },
      { transforms: ['./transform.ts'] },
    )
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'esm-transformed, local-one, local-one, dependency')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'value.cjs'),
        `module.exports = { message: 'local-two' }`,
      )
      let replacement = await server.waitForReady(1)
      assert.notEqual(replacement.pid, ready.pid)
      assert.equal(
        await fetchText(replacement.port),
        'esm-transformed, local-two, local-two, dependency',
      )
    } finally {
      await server.stop()
    }
  })

  it('reports a transform module without a default function export', async () => {
    await using fixture = await createFixture(
      {
        'server.ts': getServerSource('./message.ts', 'getMessage()'),
        'message.ts': getSelfAcceptingMessageSource('one'),
        'invalid-transform.ts': 'export default 42',
      },
      { transforms: ['./invalid-transform.ts'] },
    )
    let server = startFixtureServer(fixture.path)
    try {
      await waitForOutput(server, /invalid-transform\.ts must have a default function export/)
      assert.equal(server.readyCount, 0)
    } finally {
      await server.stop()
    }
  })

  it('reports an invalid result returned by a transform', async () => {
    await using fixture = await createFixture(
      {
        'server.ts': getServerSource('./message.ts', 'getMessage()'),
        'message.ts': getSelfAcceptingMessageSource('one'),
        'invalid-transform.ts': 'export default function transform() { return { code: 42 } }',
      },
      { transforms: ['./invalid-transform.ts'] },
    )
    let server = startFixtureServer(fixture.path)
    try {
      await waitForOutput(server, /invalid-transform\.ts must return/)
      assert.equal(server.readyCount, 0)
    } finally {
      await server.stop()
    }
  })

  it('updates app modules when cwd is a symlink', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': getSelfAcceptingMessageSource('one'),
    })
    let linkedRoot = fixture.path + '-link'
    await fs.symlink(fixture.path, linkedRoot, 'junction')
    let server = startFixtureServer(fixture.path, { env: { HMR_CWD: linkedRoot } })
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')
      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        getSelfAcceptingMessageSource('two'),
      )
      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'two')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
      await fs.rm(linkedRoot, { force: true })
    }
  })

  it('transforms and hot updates modules in node_modules', async () => {
    await using fixture = await createFixture(
      {
        'server.ts': getServerSource('fixture-message', 'getMessage()'),
        'node_modules/fixture-message/package.json': JSON.stringify({
          name: 'fixture-message',
          type: 'module',
          exports: './index.js',
        }),
        'node_modules/fixture-message/index.js': getSelfAcceptingMessageSource('original-one'),
        'transform.ts': `export default function transform(source, { moduleUrl }) {
          if (!moduleUrl.endsWith('/node_modules/fixture-message/index.js')) return
          return { code: source.replaceAll('original-', 'transformed-') }
        }`,
      },
      { transforms: ['./transform.ts'] },
    )
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'transformed-one')

      await writeFileAtomically(
        path.join(fixture.path, 'node_modules/fixture-message/index.js'),
        getSelfAcceptingMessageSource('original-two'),
      )
      await waitForHotUpdate(server, /node_modules\/fixture-message\/index\.js/)
      assert.equal(await fetchText(ready.port), 'transformed-two')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('transforms and hot updates imported modules outside cwd', async () => {
    await using fixture = await createFixture(
      {
        'app/server.ts': getServerSource('../shared/message.ts', 'getMessage()'),
        'shared/message.ts': getSelfAcceptingMessageSource('original-one'),
        'transform.ts': `export default function transform(source, { moduleUrl }) {
          if (!moduleUrl.endsWith('/shared/message.ts')) return
          return { code: source.replaceAll('original-', 'transformed-') }
        }`,
      },
      { transforms: ['../transform.ts'] },
    )
    let server = startFixtureServer(fixture.path, {
      env: { HMR_CWD: path.join(fixture.path, 'app') },
    })
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'transformed-one')

      await writeFileAtomically(
        path.join(fixture.path, 'shared/message.ts'),
        getSelfAcceptingMessageSource('original-two'),
      )
      await waitForHotUpdate(server, /\.\.\/shared\/message\.ts/)
      assert.equal(await fetchText(ready.port), 'transformed-two')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('resolves bare package transform specifiers from cwd', async () => {
    await using fixture = await createFixture(
      {
        'server.ts': getServerSource('./message.ts', 'getMessage()'),
        'message.ts': getSelfAcceptingMessageSource('original-one'),
        'node_modules/fixture-transform/package.json': JSON.stringify({
          name: 'fixture-transform',
          type: 'module',
          exports: {
            './bun-hmr': './bun-hmr.ts',
          },
        }),
        'node_modules/fixture-transform/bun-hmr.ts': `export default function transform(source, { moduleUrl }) {
          if (!moduleUrl.endsWith('/message.ts')) return
          return { code: source.replaceAll('original-', 'packaged-') }
        }`,
      },
      { transforms: ['fixture-transform/bun-hmr'] },
    )
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'packaged-one')

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        getSelfAcceptingMessageSource('original-two'),
      )
      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'packaged-two')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('watches modules first imported after an accepted hot update', async () => {
    await using fixture = await createFixture({
      'server.ts': [
        `import { getMessage } from './message.ts'`,
        `import { emitServerReady } from ${JSON.stringify(pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href)}`,
        `let server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(request) {`,
        `  if (new URL(request.url).pathname === '/load') {`,
        `    let module = await import('./later/value.ts')`,
        `    console.log('later module loaded')`,
        `    return new Response(module.value)`,
        `  }`,
        `  return new Response(getMessage())`,
        `}})`,
        `emitServerReady()`,
        `console.log(JSON.stringify({ type: 'ready', port: server.port, pid: process.pid }))`,
      ].join('\n'),
      'message.ts': getSelfAcceptingMessageSource('one'),
      'later/value.ts': `export const value = 'later'`,
    })
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      await server.waitForRunnerReady()
      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        getSelfAcceptingMessageSource('two'),
      )
      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'two')

      let response = await fetch(`http://127.0.0.1:${ready.port}/load`)
      assert.equal(await response.text(), 'later')
      await waitForOutput(server, /later module loaded/)
      await server.waitForRunnerReady()
      await writeFileAtomically(
        path.join(fixture.path, 'later/value.ts'),
        `export const value = 'updated'`,
      )
      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      let updatedResponse = await fetch(`http://127.0.0.1:${restarted.port}/load`)
      assert.equal(await updatedResponse.text(), 'updated')
    } finally {
      await server.stop()
    }
  })

  it('keeps watching and preserving unchanged dependencies of a hot updated module', async () => {
    let getMessageSource = (prefix: string) =>
      [
        `import { marker, suffix } from './suffix.ts'`,
        `export let initialMarker = marker`,
        `export let message = ${JSON.stringify(prefix)} + suffix`,
        `export function getMessage() {`,
        `  return message`,
        `}`,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept((module) => {`,
        `    message = String(module.message) + (module.initialMarker === initialMarker ? ':same' : ':new')`,
        `  })`,
        `}`,
      ].join('\n')
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': getMessageSource('one'),
      'suffix.ts': `export const marker = {}\nexport const suffix = '-a'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one-a')

      await writeFileAtomically(path.join(fixture.path, 'message.ts'), getMessageSource('two'))
      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'two-a:same')

      await writeFileAtomically(
        path.join(fixture.path, 'suffix.ts'),
        `export const marker = {}\nexport const suffix = '-b'`,
      )
      await waitForHotUpdate(server, /suffix\.ts/)
      assert.equal(await fetchText(ready.port), 'two-b:new')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('maps runtime stack traces to the original source', async () => {
    await using fixture = await createFixture(
      {
        'server.ts': [
          `import { emitServerReady } from ${JSON.stringify(pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href)}`,
          `import { createServer } from 'node:http'`,
          `import { getMessage } from './message.ts'`,
          ``,
          `let firstMessage = getMessage`,
          `let server = createServer((request, response) => {`,
          `  try {`,
          `    response.end(request.url === '/old' ? firstMessage() : getMessage())`,
          `  } catch (error) {`,
          `    response.statusCode = 500`,
          `    response.end(error instanceof Error && error.stack ? error.stack : String(error))`,
          `  }`,
          `})`,
          ``,
          `server.listen(0, '127.0.0.1', () => {`,
          `  let address = server.address()`,
          `  if (address && typeof address === 'object') {`,
          `    emitServerReady()`,
          `    console.log(JSON.stringify({ type: 'ready', port: address.port, pid: process.pid }))`,
          `  }`,
          `})`,
        ].join('\n'),
        'message.ts': [
          `export let getMessage = () => {`,
          `  throw new Error('mapped failure')`,
          `}`,
          ``,
          `if (import.meta.hot) {`,
          `  import.meta.hot.accept((next) => { getMessage = next.getMessage })`,
          `}`,
        ].join('\n'),
      },
      {
        bunArgs: [],
      },
    )
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      let stack = await fetchText(ready.port)

      assert.match(stack, /Error: mapped failure/)
      assert.match(stack, /message\.ts:2:\d+/)

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        [
          `export let getMessage = () => {`,
          `  let details: string = 'updated failure'`,
          ``,
          `  throw new Error(details)`,
          `}`,
          `if (import.meta.hot) {`,
          `  import.meta.hot.accept((next) => { getMessage = next.getMessage })`,
          `}`,
        ].join('\n'),
      )
      await waitForHotUpdate(server, /message\.ts/)
      let updatedStack = await fetchText(ready.port)
      assert.match(updatedStack, /Error: updated failure/)
      assert.match(updatedStack, /message\.ts:4:\d+/)
      let oldStack = await fetchText(ready.port, '/old')
      assert.match(oldStack, /Error: mapped failure/)
      assert.match(oldStack, /message\.ts:2:\d+/)
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('composes source maps across transform modules and preserves an existing stack formatter', async () => {
    let magicStringUrl = import.meta.resolve('magic-string')
    await using fixture = await createFixture(
      {
        'server.ts': getServerSource('./message.ts', 'getMessage()'),
        'message.ts': [
          `export function getMessage() {`,
          `  return JSON.stringify(new Error('mapped hook failure').stack)`,
          `}`,
        ].join('\n'),
        'first-transform.ts': `import MagicString from ${JSON.stringify(magicStringUrl)}
        Error.prepareStackTrace = (error, frames) => JSON.stringify({
          message: error.message,
          frame: {
            file: frames[0].getFileName(),
            line: frames[0].getLineNumber(),
            column: frames[0].getColumnNumber(),
            text: frames[0].toString(),
          },
        })
        export default function transform(source, { moduleUrl }) {
          if (!moduleUrl.endsWith('/message.ts')) return
          let edited = new MagicString(source)
          edited.prepend('/* generated header */\\n\\n\\n')
          let map = edited.generateMap({ source: moduleUrl, includeContent: true, hires: true })
          return { code: edited.toString(), map: map.toString() }
        }`,
        'second-transform.ts': `import MagicString from ${JSON.stringify(magicStringUrl)}
          export default function transform(source, { moduleUrl }) {
            let edited = new MagicString(source)
            edited.replace('  return JSON', '      return JSON')
            return { code: edited.toString(), map: edited.generateMap({ source: moduleUrl, includeContent: true, hires: true }).toString() }
          }`,
        'skip-transform.ts': 'export default function transform() {}',
      },
      { transforms: ['./first-transform.ts', './skip-transform.ts', './second-transform.ts'] },
    )
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      let result = JSON.parse(JSON.parse(await fetchText(ready.port)))
      assert.equal(result.message, 'mapped hook failure')
      assert.equal(result.frame.file, path.join(fixture.path, 'message.ts'))
      assert.equal(result.frame.line, 2)
      assert.equal(result.frame.column, 29)
      assert.match(result.frame.text, /getMessage .*message\.ts:2:29/)
    } finally {
      await server.stop()
    }
  })

  it('restarts when a statically self-accepting module does not register an accept handler', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `export function getMessage() {`,
        `  return 'one'`,
        `}`,
        ``,
        `if (globalThis.__enableMessageHmr) {`,
        `  import.meta.hot.accept()`,
        `}`,
      ].join('\n'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        [
          `export function getMessage() {`,
          `  return 'two'`,
          `}`,
          ``,
          `if (globalThis.__enableMessageHmr) {`,
          `  import.meta.hot.accept()`,
          `}`,
        ].join('\n'),
      )

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      assert.equal(await fetchText(restarted.port), 'two')
      assert.match(server.output, /No HMR accept handler found for .*message\.ts/)
      assert.match(server.output, /restart No HMR accept handler found for .*message\.ts/)
    } finally {
      await server.stop()
    }
  })

  it('resolves pending ready() calls after an accept handler requests a restart', async () => {
    await using fixture = await createFixture({
      'server.ts': [
        `import { getMessage } from './message.ts'`,
        `// The test holds this request open until it releases the replacement child.`,
        `if (getMessage() !== 'one') await fetch(process.env.GATE_URL + '/replacement')`,
        getIdleHmrServerSource(),
      ].join('\n'),
      'message.ts': getSelfAcceptingMessageSource('one', { requestRestart: true }),
    })
    await using gates = await createFixtureGateServer()
    let supervisor = createFixtureSupervisor(fixture.path, {
      env: { ...process.env, GATE_URL: gates.url },
    })
    let closed = supervisor.start()

    try {
      await supervisor.ready()

      let replacement = gates.hold('replacement')
      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        getSelfAcceptingMessageSource('two', { requestRestart: true }),
      )
      // The old child accepted the update after requesting the restart, and the replacement is
      // held before it reports ready, so this call must wait for the replacement.
      await replacement.arrived
      let ready = supervisor.ready()

      replacement.release()
      await withFailureBound(ready, () => 'Timed out waiting for runner.ready()')
    } finally {
      await supervisor.stop()
      await closed
    }
  })

  it('coalesces rapid restart-causing file changes', async () => {
    await using fixture = await createFixture({
      'server.ts': [`import './message.ts'`, getIdleHmrServerSource()].join('\n'),
      'message.ts': `export const message = 'one'`,
    })
    let supervisor = createFixtureSupervisor(fixture.path)
    let closed = supervisor.start()

    try {
      await supervisor.ready()
      let watcher = getSupervisorWatchEvents(supervisor)!
      let entryStats = await fs.stat(path.join(fixture.path, 'server.ts'))
      let messageStats = await fs.stat(path.join(fixture.path, 'message.ts'))
      watcher.emit('all', 'change', 'message.ts', messageStats)
      watcher.emit('all', 'change', 'server.ts', entryStats)

      // ready() waits for every scheduled restart, so a second restart would bump the generation.
      await supervisor.ready()
      assert.equal(supervisor.generation, 1)
    } finally {
      await supervisor.stop()
      await closed
    }
  })

  it('ignores a repeated entry change event after the first restart completes', async () => {
    await using fixture = await createFixture({
      'server.ts': getIdleHmrServerSource(),
    })
    let supervisor = createFixtureSupervisor(fixture.path)
    let closed = supervisor.start()

    try {
      await supervisor.ready()
      let watcher = getSupervisorWatchEvents(supervisor)
      assert.ok(watcher)

      let entryPath = path.join(fixture.path, 'server.ts')
      let entryStats = await fs.stat(entryPath)
      watcher.emit('all', 'change', 'server.ts', entryStats)

      await supervisor.ready()
      assert.equal(supervisor.generation, 1)

      // A relevant change schedules its flush synchronously, so ready() would wait for a restart.
      watcher.emit('all', 'change', 'server.ts', entryStats)

      await supervisor.ready()
      assert.equal(supervisor.generation, 1)
    } finally {
      await supervisor.stop()
      await closed
    }
  })

  it('proxies requests through the ready child server generation', async () => {
    await using fixture = await createHmrProxyFixture({
      'server.ts': getHmrProxyChildServerSource('one'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(fixture.entryPath, getHmrProxyChildServerSource('two'))
      await waitForOutput(server, /restart server\.ts/)

      let response = await fetch(`http://127.0.0.1:${ready.port}`)
      assert.equal(await response.text(), 'two')
      await waitForOutput(server, /"type":"child-ready","message":"two"/)
    } finally {
      await server.stop()
    }
  })

  it('waits for a normal restart when navigation recovery is enabled', async () => {
    await using fixture = await createHmrProxyFixture(
      { 'server.ts': getHmrProxyChildServerSource('initial') },
      { errorPage: true },
    )
    await using gates = await createFixtureGateServer()
    let replacement = gates.hold('replacement')
    let server = startFixtureServer(fixture.path, { env: { GATE_URL: gates.url } })

    try {
      let ready = await server.waitForReady(0)
      await writeFileAtomically(
        fixture.entryPath,
        `await fetch(process.env.GATE_URL + '/replacement')\n` +
          getHmrProxyChildServerSource('replacement'),
      )
      await replacement.arrived

      let navigation = new Promise<http.IncomingMessage>((resolve, reject) => {
        http
          .get(
            `http://127.0.0.1:${ready.port}/during-restart`,
            { headers: { 'Sec-Fetch-Mode': 'navigate' } },
            resolve,
          )
          .on('error', reject)
      })
      await waitForOutput(server, /"path":"\/during-restart"/)
      replacement.release()

      let response = await navigation
      assert.equal(response.statusCode, 200)
      let body = ''
      for await (let chunk of response) body += chunk
      assert.equal(body, 'replacement')
    } finally {
      await server.stop()
    }
  })

  it('releases a waiting navigation into the recovery page when startup fails', async () => {
    await using fixture = await createHmrProxyFixture(
      {
        'server.ts': `await fetch(process.env.GATE_URL + '/startup')\nthrow new Error('Invalid configuration')`,
      },
      { errorPage: true },
    )
    await using gates = await createFixtureGateServer()
    let startup = gates.hold('startup')
    let server = startFixtureServer(fixture.path, { env: { GATE_URL: gates.url } })

    try {
      let ready = await server.waitForProxyReady()
      await startup.arrived
      let navigation = new Promise<http.IncomingMessage>((resolve, reject) => {
        http
          .get(
            `http://127.0.0.1:${ready.port}/during-startup`,
            { headers: { 'Sec-Fetch-Mode': 'navigate' } },
            resolve,
          )
          .on('error', reject)
      })
      await waitForOutput(server, /"path":"\/during-startup"/)
      startup.release()

      let response = await navigation
      assert.equal(response.statusCode, 503)
      let body = ''
      for await (let chunk of response) body += chunk
      assert.match(body, /The development server stopped/)
      assert.match(body, /<div class="details-summary">Error: Invalid configuration<\/div>/)
      assert.match(body, /<div class="details-location">.*server\.ts:2:\d+<\/div>/)
      assert.match(body, /<div class="code-frame"/)
      assert.match(body, /throw new Error\(&#39;Invalid configuration&#39;\)/)
      assert.match(body, /<span class="code-caret">/)
      assert.match(body, /<pre class="stack">[\s\S]*server\.ts[\s\S]*<\/pre>/)
      assert.match(body, /new EventSource/)
    } finally {
      await server.stop()
    }
  })

  it('serves the recovery page when the child exits during an upstream request', async () => {
    let childSource = getHmrProxyChildServerSource('healthy').replace(
      `() => new Response("healthy")`,
      `(request) => { if (new URL(request.url).pathname === '/crash') process.exit(1); return new Response('healthy') }`,
    )
    await using fixture = await createHmrProxyFixture(
      { 'server.ts': childSource },
      { errorPage: true },
    )
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'healthy')
      let response = await new Promise<http.IncomingMessage>((resolve, reject) => {
        http
          .get(
            `http://127.0.0.1:${ready.port}/crash`,
            { headers: { 'Sec-Fetch-Mode': 'navigate' } },
            resolve,
          )
          .on('error', reject)
      })
      assert.equal(response.statusCode, 503)
      let html = ''
      for await (let chunk of response) html += chunk
      assert.match(html, /The development server stopped/)
      await writeFileAtomically(fixture.entryPath, getHmrProxyChildServerSource('fixed'))
      await waitForOutput(server, /"type":"child-ready","message":"fixed"/)
      assert.equal(await fetchText(ready.port), 'fixed')
    } finally {
      await server.stop()
    }
  })

  it('keeps in-flight assets waiting through repeated broken edits', async () => {
    let childSource = getHmrProxyChildServerSource('initial').replace(
      `() => new Response("initial")`,
      `async (request) => { if (new URL(request.url).pathname === '/entry.js') await fetch(process.env.GATE_URL + '/asset'); return new Response('initial') }`,
    )
    await using fixture = await createHmrProxyFixture(
      { 'server.ts': childSource },
      { errorPage: true },
    )
    await using gates = await createFixtureGateServer()
    let assetGate = gates.hold('asset')
    let replacementGate = gates.hold('replacement')
    let server = startFixtureServer(fixture.path, { env: { GATE_URL: gates.url } })
    try {
      let ready = await server.waitForReady(0)
      let entry = fetch(`http://127.0.0.1:${ready.port}/entry.js`)
      await assetGate.arrived
      await writeFileAtomically(fixture.entryPath, 'export function broken( {')
      await waitForOutput(server, /Failed running server\.ts/)
      let stylesheet = fetch(`http://127.0.0.1:${ready.port}/app.css`)
      await waitForOutput(server, /"path":"\/app\.css"/)
      await writeFileAtomically(
        fixture.entryPath,
        `await fetch(process.env.GATE_URL + '/replacement')\n` +
          getHmrProxyChildServerSource('intermediate'),
      )
      await replacementGate.arrived
      await writeFileAtomically(fixture.entryPath, 'export function brokenAgain( {')
      await waitForOutput(server, /Failed running server\.ts[\s\S]*Failed running server\.ts/)
      await writeFileAtomically(fixture.entryPath, getHmrProxyChildServerSource('final'))
      let entryResponse = await entry
      let stylesheetResponse = await stylesheet
      assert.equal(entryResponse.status, 200)
      assert.equal(await entryResponse.text(), 'final')
      assert.equal(stylesheetResponse.status, 200)
      assert.equal(await stylesheetResponse.text(), 'final')
    } finally {
      await server.stop()
    }
  })

  it('retries an asset after an unexpected child exit and subsequent fix', async () => {
    let childSource = getHmrProxyChildServerSource('initial').replace(
      `() => new Response("initial")`,
      `(request) => { if (new URL(request.url).pathname === '/entry.js') process.exit(1); return new Response('initial') }`,
    )
    await using fixture = await createHmrProxyFixture(
      { 'server.ts': childSource },
      { errorPage: true },
    )
    let server = startFixtureServer(fixture.path)
    try {
      let ready = await server.waitForReady(0)
      let entry = fetch(`http://127.0.0.1:${ready.port}/entry.js`)
      await waitForOutput(server, /Failed running server\.ts/)
      await writeFileAtomically(fixture.entryPath, getHmrProxyChildServerSource('fixed'))
      let response = await entry
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'fixed')
    } finally {
      await server.stop()
    }
  })

  it('waits for entry hot updates before proxying requests', async () => {
    await using fixture = await createHmrProxyFixture({
      'server.ts': getHmrProxyHotChildServerSource('one'),
    })
    await using gates = await createFixtureGateServer()
    let server = startFixtureServer(fixture.path, { env: { GATE_URL: gates.url } })

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      let listen = gates.hold('listen-two')
      await writeFileAtomically(
        fixture.entryPath,
        getHmrProxyHotChildServerSource('two', { gate: 'listen-two' }),
      )
      await listen.arrived

      // The request reaches the proxy while the updated entry is not listening yet.
      let responsePromise = fetch(`http://127.0.0.1:${ready.port}/during-entry-update`)
      await waitForOutput(server, /"type":"proxy-request","path":"\/during-entry-update"/)
      listen.release()

      let response = await responsePromise
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'two')
      await waitForOutput(server, /"type":"child-ready","message":"two"/)
    } finally {
      await server.stop()
    }
  })

  it('waits for all overlapping browser HMR file handlers before reporting ready', async () => {
    await using fixture = await createFixture({
      'browser/a.css': 'one',
      'browser/b.css': 'one',
      'server.ts': getOverlappingBrowserHmrServerSource(),
      'signals/.gitkeep': '',
    })
    await using gates = await createFixtureGateServer()
    let watchFileA = path.join(fixture.path, 'browser/a.css')
    let watchFileB = path.join(fixture.path, 'browser/b.css')
    let hmrUrlFile = path.join(fixture.path, 'signals/hmr-url')
    let supervisor = createFixtureSupervisor(fixture.path, {
      browserHmrChannel: { port: 0 },
      env: {
        ...process.env,
        GATE_URL: gates.url,
        HMR_URL_FILE: hmrUrlFile,
        WATCH_FILE_A: watchFileA,
        WATCH_FILE_B: watchFileB,
      },
    })
    let closed = supervisor.start()
    let events: Awaited<ReturnType<typeof connectHmrEvents>> | undefined

    try {
      await supervisor.ready()
      events = await connectHmrEvents(await fs.readFile(hmrUrlFile, 'utf-8'))
      assert.deepEqual(await events.read(), { type: 'server:ready' })

      let handlerA = gates.hold('a')
      let handlerB = gates.hold('b')
      await writeFileAtomically(watchFileA, 'two')
      await handlerA.arrived
      await writeFileAtomically(watchFileB, 'two')
      await handlerB.arrived

      let readyResolved = false
      let ready = supervisor.ready().then(() => {
        readyResolved = true
      })

      handlerA.release()
      assert.deepEqual(await events.read(), {
        data: {
          'test/browser@1': { path: '/a.css', timestamp: 1 },
        },
        type: 'browser:update',
      })
      assert.equal(readyResolved, false)

      handlerB.release()
      await ready
      assert.equal(readyResolved, true)
    } finally {
      await events?.close()
      await supervisor.stop()
      await closed
    }
  })

  it('ignores a repeated browser change event after the first update completes', async () => {
    await using fixture = await createFixture({
      'browser/entry.ts': 'one',
      'browser/other.ts': 'one',
      'server.ts': getBrowserHmrServerSource(),
      'signals/.gitkeep': '',
    })
    let watchFile = path.join(fixture.path, 'browser/entry.ts')
    let otherWatchFile = path.join(fixture.path, 'browser/other.ts')
    let hmrUrlFile = path.join(fixture.path, 'signals/hmr-url')
    let supervisor = createFixtureSupervisor(fixture.path, {
      browserHmrChannel: { port: 0 },
      env: {
        ...process.env,
        HMR_URL_FILE: hmrUrlFile,
        OTHER_WATCH_FILE: otherWatchFile,
        WATCH_FILE: watchFile,
      },
    })
    let closed = supervisor.start()
    let events: Awaited<ReturnType<typeof connectHmrEvents>> | undefined

    try {
      await supervisor.ready()
      events = await connectHmrEvents(await fs.readFile(hmrUrlFile, 'utf-8'))
      assert.deepEqual(await events.read(), { type: 'server:ready' })
      let watcher = getSupervisorWatchEvents(supervisor)
      assert.ok(watcher)

      let watchFileStats = await fs.stat(watchFile)
      watcher.emit('all', 'change', 'browser/entry.ts', watchFileStats)

      assert.deepEqual(await events.read(), {
        data: {
          'test/browser@1': {
            details: [null, true, { version: 1 }],
            path: '/entry.ts',
            timestamp: 1,
          },
        },
        type: 'browser:update',
      })

      watcher.emit('all', 'change', 'browser/entry.ts', watchFileStats)
      await supervisor.ready()

      // A later, distinct change must produce the next event if the repeated one was ignored.
      watcher.emit('all', 'change', 'browser/other.ts', await fs.stat(otherWatchFile))
      assert.deepEqual(await events.read(), {
        data: {
          'test/browser@1': {
            details: [null, true, { version: 2 }],
            path: '/other.ts',
            timestamp: 2,
          },
        },
        type: 'browser:update',
      })
    } finally {
      await events?.close()
      await supervisor.stop()
      await closed
    }
  })

  it('retries safe proxy responses during a restart', async () => {
    await using fixture = await createHmrProxyFixture({
      'server.ts': getHmrProxyChildServerSource('one'),
    })
    await using gates = await createFixtureGateServer()
    let server = startFixtureServer(fixture.path, { env: { GATE_URL: gates.url } })

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      let staleResponse = gates.hold('retry-during-restart')
      let responsePromise = fetch(`http://127.0.0.1:${ready.port}/retry-during-restart`)
      await staleResponse.arrived
      await writeFileAtomically(fixture.entryPath, getHmrProxyChildServerSource('two'))
      await waitForOutput(server, /restart server\.ts/)
      staleResponse.release()

      let response = await responsePromise
      assert.equal(response.status, 200)
      assert.equal(await response.text(), 'two')
      await waitForOutput(server, /"type":"child-ready","message":"two"/)
    } finally {
      await server.stop()
    }
  })

  it('hot updates dependency changes through accepting importers without restarting the server', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `import { message as importedMessage } from './value.ts'`,
        ``,
        `let message = importedMessage`,
        ``,
        `export function getMessage() {`,
        `  return message`,
        `}`,
        ``,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept('./value.ts', (module) => {`,
        `    if (module && typeof module === 'object' && 'message' in module) {`,
        `      message = String(module.message)`,
        `    }`,
        `  })`,
        `}`,
      ].join('\n'),
      'value.ts': `export const message = 'one'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(path.join(fixture.path, 'value.ts'), `export const message = 'two'`)

      await waitForHotUpdate(server, /value\.ts/)
      assert.equal(await fetchText(ready.port), 'two')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('lets independent importers accept a shared replacement without disposing it twice', async () => {
    function sharedSource(value: string): string {
      return [
        `globalThis.updateEvents ??= []`,
        `globalThis.updateEvents.push('evaluate:${value}')`,
        `export let state = { value: '${value}', disposed: false }`,
        `import.meta.hot.dispose(() => {`,
        `  state.disposed = true`,
        `  globalThis.updateEvents.push('dispose:${value}')`,
        `})`,
      ].join('\n')
    }
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `await import('./left.ts')`,
        `await import('./right.ts')`,
        `export function getMessage() { return JSON.stringify(globalThis.updateEvents) }`,
      ].join('\n'),
      'left.ts': [
        `import './shared.ts'`,
        `import.meta.hot.accept('./shared.ts', async ({ state }) => {`,
        `  globalThis.updateEvents.push('left start:' + state.value)`,
        `  await fetch(process.env.GATE_URL + '/left-' + state.value)`,
        `  globalThis.updateEvents.push('left end:' + state.value)`,
        `})`,
      ].join('\n'),
      'right.ts': [
        `import './shared.ts'`,
        `import.meta.hot.accept('./shared.ts', ({ state }) => {`,
        `  if (state.disposed) throw new Error('The replacement was already disposed')`,
        `  globalThis.updateEvents.push('right:' + state.value)`,
        `  console.log('right accepted:' + state.value)`,
        `})`,
      ].join('\n'),
      'shared.ts': sharedSource('one'),
    })
    await using gates = await createFixtureGateServer()
    let server = startFixtureServer(fixture.path, { env: { GATE_URL: gates.url } })
    try {
      let ready = await server.waitForReady(0)
      assert.deepEqual(JSON.parse(await fetchText(ready.port)), ['evaluate:one'])
      await server.waitForRunnerReady()

      let left = gates.hold('left-two')
      await writeFileAtomically(path.join(fixture.path, 'shared.ts'), sharedSource('two'))
      await left.arrived
      await waitForOutput(server, /right accepted:two/)
      left.release()
      await waitForHotUpdate(server, /shared\.ts/)
      let firstEvents: unknown = JSON.parse(await fetchText(ready.port))
      assert.ok(Array.isArray(firstEvents))
      assert.deepEqual(firstEvents.slice(0, 3), ['evaluate:one', 'dispose:one', 'evaluate:two'])
      assert.deepEqual(new Set(firstEvents.slice(3, 5)), new Set(['left start:two', 'right:two']))
      assert.deepEqual(firstEvents.slice(5), ['left end:two'])
      let nextLeft = gates.hold('left-three')
      await writeFileAtomically(path.join(fixture.path, 'shared.ts'), sharedSource('three'))
      await nextLeft.arrived
      await waitForOutput(server, /right accepted:three/)
      nextLeft.release()
      await waitForOutput(server, /hmr update shared\.ts[\s\S]*hmr update shared\.ts/)
      await server.waitForRunnerReady()
      let finalEvents: unknown = JSON.parse(await fetchText(ready.port))
      assert.ok(Array.isArray(finalEvents))
      assert.deepEqual(finalEvents.slice(0, 8), [...firstEvents, 'dispose:two', 'evaluate:three'])
      assert.deepEqual(
        new Set(finalEvents.slice(8, 10)),
        new Set(['left start:three', 'right:three']),
      )
      assert.deepEqual(finalEvents.slice(10), ['left end:three'])
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('disposes accepted dependencies that are not HMR boundaries without restarting the server', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `import { message as importedMessage } from './value.ts'`,
        ``,
        `let message = importedMessage`,
        ``,
        `export function getMessage() {`,
        `  return [message, ...(globalThis.__hmrEvents ?? [])].join('|')`,
        `}`,
        ``,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept('./value.ts', (module) => {`,
        `    if (module && typeof module === 'object' && 'message' in module) {`,
        `      message = String(module.message)`,
        `      globalThis.__hmrEvents.push(\`parent accept: \${message}\`)`,
        `    }`,
        `  })`,
        `}`,
      ].join('\n'),
      'value.ts': getDisposeOnlyValueSource('one'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one|message eval: one')

      await writeFileAtomically(
        path.join(fixture.path, 'value.ts'),
        getDisposeOnlyValueSource('two'),
      )

      await waitForHotUpdate(server, /value\.ts/)
      assert.equal(
        await fetchText(ready.port),
        [
          'two',
          'message eval: one',
          'message dispose: one',
          'message eval after dispose: one',
          'message eval: two',
          'parent accept: two',
        ].join('|'),
      )
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('bubbles runtime invalidation to accepting importers without restarting the server', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./parent.ts', 'getMessage()'),
      'parent.ts': [
        `import { getMessage as getImportedMessage } from './message.ts'`,
        ``,
        `let getMessage = getImportedMessage`,
        ``,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept('./message.ts', (module) => {`,
        `    if (module && typeof module === 'object' && 'getMessage' in module) {`,
        `      getMessage = module.getMessage as typeof getMessage`,
        `    }`,
        `  })`,
        `}`,
        ``,
        `export { getMessage }`,
      ].join('\n'),
      'message.ts': [
        `export function getMessage() {`,
        `  return 'one'`,
        `}`,
        ``,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept((module) => {`,
        `    if (module && typeof module === 'object' && 'getMessage' in module) {`,
        `      import.meta.hot.invalidate('message boundary declined update')`,
        `    }`,
        `  })`,
        `}`,
      ].join('\n'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        [
          `export function getMessage() {`,
          `  return 'two'`,
          `}`,
          ``,
          `if (import.meta.hot) {`,
          `  import.meta.hot.accept((module) => {`,
          `    if (module && typeof module === 'object' && 'getMessage' in module) {`,
          `      import.meta.hot.invalidate('message boundary declined update')`,
          `    }`,
          `  })`,
          `}`,
        ].join('\n'),
      )

      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'two')
      assert.equal(server.readyCount, 1)
      assert.match(server.output, /message boundary declined update/)
      assert.doesNotMatch(server.output, /restart message boundary declined update/)
    } finally {
      await server.stop()
    }
  })

  it('restarts when runtime invalidation cannot bubble to an accepting importer', async () => {
    await using fixture = await createFixture({
      'server.ts': getPidServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `export function getMessage() {`,
        `  return 'one'`,
        `}`,
        ``,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept(() => {`,
        `    import.meta.hot.invalidate('message boundary declined update')`,
        `  })`,
        `}`,
      ].join('\n'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), `${ready.pid}:one`)

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        [
          `export function getMessage() {`,
          `  return 'two'`,
          `}`,
          ``,
          `if (import.meta.hot) {`,
          `  import.meta.hot.accept(() => {`,
          `    import.meta.hot.invalidate('message boundary declined update')`,
          `  })`,
          `}`,
        ].join('\n'),
      )

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      assert.equal(await fetchText(restarted.port), `${restarted.pid}:two`)
      assert.match(server.output, /message boundary declined update/)
      assert.match(server.output, /restart message boundary declined update/)
    } finally {
      await server.stop()
    }
  })

  it('hot updates bare dependency changes through accepting importers without restarting the server', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `import { message as importedMessage } from 'fixture-message'`,
        ``,
        `let message = importedMessage`,
        ``,
        `export function getMessage() {`,
        `  return message`,
        `}`,
        ``,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept('fixture-message', (module) => {`,
        `    if (module && typeof module === 'object' && 'message' in module) {`,
        `      message = String(module.message)`,
        `    }`,
        `  })`,
        `}`,
      ].join('\n'),
      'packages/fixture-message/index.ts': `export const message = 'one'`,
      'packages/fixture-message/require.ts': `export const message = 'require'`,
      'packages/fixture-message/package.json': JSON.stringify({
        exports: {
          import: './index.ts',
          require: './require.ts',
        },
        name: 'fixture-message',
        type: 'module',
      }),
    })
    await fs.mkdir(path.join(fixture.path, 'node_modules'), { recursive: true })
    await fs.symlink(
      path.join(fixture.path, 'packages/fixture-message'),
      path.join(fixture.path, 'node_modules/fixture-message'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')
      await server.waitForRunnerReady()

      await writeFileAtomically(
        path.join(fixture.path, 'packages/fixture-message/index.ts'),
        `export const message = 'two'`,
      )

      await waitForHotUpdate(server, /packages\/fixture-message\/index\.ts/)
      assert.equal(await fetchText(ready.port), 'two')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('ignores files that leave the imported module graph after a module update', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `import { message as importedMessage } from './value.ts'`,
        ``,
        `let message = importedMessage`,
        ``,
        `export function getMessage() {`,
        `  return message`,
        `}`,
        ``,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept((module) => {`,
        `    if (module && typeof module === 'object' && 'getMessage' in module) {`,
        `      message = String(module.getMessage())`,
        `    }`,
        `  })`,
        `}`,
      ].join('\n'),
      'other.ts': `export const message = 'two'`,
      'value.ts': `export const message = 'one'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        [
          `import { message as importedMessage } from './other.ts'`,
          ``,
          `let message = importedMessage`,
          ``,
          `export function getMessage() {`,
          `  return message`,
          `}`,
          ``,
          `if (import.meta.hot) {`,
          `  import.meta.hot.accept((module) => {`,
          `    if (module && typeof module === 'object' && 'getMessage' in module) {`,
          `      message = String(module.getMessage())`,
          `    }`,
          `  })`,
          `}`,
        ].join('\n'),
      )

      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'two')
      assert.equal(server.readyCount, 1)

      let outputBeforeStaleChange = server.output.length
      await writeFileAtomically(
        path.join(fixture.path, 'value.ts'),
        `export const message = 'stale'`,
      )
      // A later change to the current dependency proves the watcher has moved past the stale one.
      await writeFileAtomically(
        path.join(fixture.path, 'other.ts'),
        `export const message = 'three'`,
      )

      await waitForHotUpdate(server, /other\.ts/)
      assert.equal(await fetchText(ready.port), 'three')
      assert.equal(server.readyCount, 1)
      assert.doesNotMatch(server.output.slice(outputBeforeStaleChange), /value\.ts/)
    } finally {
      await server.stop()
    }
  })

  it('ignores file changes outside the imported module graph', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': getSelfAcceptingMessageSource('one'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      let sessionPath = path.join(fixture.path, 'tmp/sessions/session-id')
      await fs.mkdir(path.dirname(sessionPath), { recursive: true })
      await fs.writeFile(sessionPath, 'session data')
      // A later change inside the module graph proves the watcher has moved past the session file.
      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        getSelfAcceptingMessageSource('two'),
      )

      await waitForHotUpdate(server, /message\.ts/)
      assert.equal(await fetchText(ready.port), 'two')
      assert.equal(server.readyCount, 1)
      assert.doesNotMatch(server.output, /tmp[\\/]sessions/)
    } finally {
      await server.stop()
    }
  })

  it('restarts when a dependency has both accepting and non-accepting importer paths', async () => {
    await using fixture = await createFixture({
      'server.ts': [
        `import './side-effect.ts'`,
        getServerSource('./message.ts', 'getMessage()'),
      ].join('\n'),
      'message.ts': [
        `import { message as importedMessage } from './value.ts'`,
        ``,
        `let message = importedMessage`,
        ``,
        `export function getMessage() {`,
        `  return message`,
        `}`,
        ``,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept('./value.ts', (module) => {`,
        `    if (module && typeof module === 'object' && 'message' in module) {`,
        `      message = String(module.message)`,
        `    }`,
        `  })`,
        `}`,
      ].join('\n'),
      'side-effect.ts': [`import { message } from './value.ts'`, `void message`].join('\n'),
      'value.ts': `export const message = 'one'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(path.join(fixture.path, 'value.ts'), `export const message = 'two'`)

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      await server.waitForRunnerReady()
      assert.equal(await fetchText(restarted.port), 'two')
      assert.match(server.output, /restart value\.ts/)
    } finally {
      await server.stop()
    }
  })

  it('hot updates when a transitive importer accepts updates without restarting the server', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [
        `import { message as importedMessage } from './intermediate.ts'`,
        ``,
        `let message = importedMessage`,
        ``,
        `export function getMessage() {`,
        `  return message`,
        `}`,
        ``,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept('./intermediate.ts', (module) => {`,
        `    if (module && typeof module === 'object' && 'message' in module) {`,
        `      message = String(module.message)`,
        `    }`,
        `  })`,
        `}`,
      ].join('\n'),
      'intermediate.ts': [`import { message } from './value.ts'`, `export { message }`].join('\n'),
      'value.ts': `export const message = 'one'`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(path.join(fixture.path, 'value.ts'), `export const message = 'two'`)

      await waitForHotUpdate(server, /value\.ts/)
      assert.equal(await fetchText(ready.port), 'two')
      assert.equal(server.readyCount, 1)
    } finally {
      await server.stop()
    }
  })

  it('restarts when changed modules are not self-accepting', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [`export function getMessage() {`, `  return 'one'`, `}`].join('\n'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        [`export function getMessage() {`, `  return 'two'`, `}`].join('\n'),
      )

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      await server.waitForRunnerReady()
      assert.equal(await fetchText(restarted.port), 'two')
      assert.match(server.output, /restart message\.ts/)
    } finally {
      await server.stop()
    }
  })

  it('keeps active server exports current across repeated updates', async () => {
    let initialSource = getSelfAcceptingMessageSource('initial')
    let updatedSource = getSelfAcceptingMessageSource('updated')
    await using fixture = await createFixture({
      'server.ts': getEventChannelMessageServerSource(),
      'message.ts': initialSource,
    })
    let server = startFixtureServer(fixture.path)

    try {
      let hmrUrl = await server.waitForHmrUrl(0)
      let events = await connectHmrEvents(hmrUrl.url)
      try {
        let ready = await server.waitForReady(0)
        assert.deepEqual(await events.read(), { type: 'server:ready' })
        assert.equal(await fetchText(ready.port), `${ready.pid}:initial`)

        await writeFileAtomically(path.join(fixture.path, 'message.ts'), updatedSource)
        assert.deepEqual(await events.read(), { type: 'server:update' })
        assert.equal(await fetchText(ready.port), `${ready.pid}:updated`)

        await writeFileAtomically(path.join(fixture.path, 'message.ts'), updatedSource)
        assert.deepEqual(await events.read(), { type: 'server:update' })
        assert.equal(await fetchText(ready.port), `${ready.pid}:updated`)
        assert.equal(server.output.match(/hmr update message\.ts/g)?.length, 2)

        await writeFileAtomically(path.join(fixture.path, 'message.ts'), initialSource)
        assert.deepEqual(await events.read(), { type: 'server:update' })
        assert.equal(await fetchText(ready.port), `${ready.pid}:initial`)
        assert.equal(server.output.match(/hmr update message\.ts/g)?.length, 3)
      } finally {
        await events.close()
      }
    } finally {
      await server.stop()
    }
  })

  it('sends one readiness-gated server update when an accept handler invalidates', async () => {
    let getInvalidatingSource = (message: string) =>
      [
        `export function getMessage() {`,
        `  return ${JSON.stringify(message)}`,
        `}`,
        `if (import.meta.hot) {`,
        `  import.meta.hot.accept(() => {`,
        `    import.meta.hot.invalidate('Forced restart from accept')`,
        `  })`,
        `}`,
      ].join('\n')
    await using fixture = await createFixture({
      'server.ts': getEventChannelMessageServerSource(),
      'message.ts': getInvalidatingSource('one'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let hmrUrl = await server.waitForHmrUrl(0)
      let events = await connectHmrEvents(hmrUrl.url)
      try {
        let ready = await server.waitForReady(0)
        assert.deepEqual(await events.read(), { type: 'server:ready' })
        assert.equal(await fetchText(ready.port), `${ready.pid}:one`)

        await writeFileAtomically(
          path.join(fixture.path, 'message.ts'),
          getInvalidatingSource('two'),
        )

        let restarted = await server.waitForReady(1)
        assert.notEqual(restarted.pid, ready.pid)
        assert.equal(await fetchText(restarted.port), `${restarted.pid}:two`)
        assert.match(server.output, /restart Forced restart from accept/)
        assert.doesNotMatch(server.output, /Failed to hot update/)

        let payload = await events.read()
        assert.deepEqual(payload, { type: 'server:update' })
        assert.deepEqual(await events.read(), { type: 'server:ready' })

        // The next event must be the marker if only one server update was sent.
        assert.equal(await fetchText(restarted.port, '/marker'), 'marker')
        assert.deepEqual(await events.read(), { type: 'test:marker' })
      } finally {
        await events.close()
      }
    } finally {
      await server.stop()
    }
  })

  it('waits for the replacement child before flushing browser reloads', async () => {
    await using fixture = await createFixture(
      {
        'server.ts': getOverlappingServerUpdateSource(),
        'rejecting.ts': getRejectingServerUpdateSource(),
        'shared.ts': getSharedServerUpdateSource({ addedExport: false }),
      },
      { watch: { poll: true } },
    )
    await using gates = await createFixtureGateServer()
    let server = startFixtureServer(fixture.path, { env: { GATE_URL: gates.url } })

    try {
      let hmrUrl = await server.waitForHmrUrl(0)
      let events = await connectHmrEvents(hmrUrl.url)
      try {
        let ready = await server.waitForReady(0)
        assert.deepEqual(await events.read(), { type: 'server:ready' })
        let replacement = gates.hold('replacement')
        let browserEvent: HmrEventPayload | undefined
        let browserEventPromise = events.read().then((event) => {
          browserEvent = event
        })

        await writeFileAtomically(
          path.join(fixture.path, 'shared.ts'),
          getSharedServerUpdateSource({ addedExport: true }),
        )

        let staleReady = await server.waitForReady(1)
        assert.equal(staleReady.pid, ready.pid)
        await replacement.arrived
        assert.equal(browserEvent, undefined)

        replacement.release()
        let restarted = await server.waitForReady(2)
        assert.notEqual(restarted.pid, ready.pid)
        await browserEventPromise
        assert.deepEqual(browserEvent, { type: 'browser:reload' })
      } finally {
        await events.close()
      }
    } finally {
      await server.stop()
    }
  })

  it('waits for file changes after the server throws during startup', async () => {
    await using fixture = await createFixture({
      'server.ts': [`console.log('booting broken server')`, `throw new Error('boom')`].join('\n'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      await waitForOutput(server, /Failed running server\.ts\. Waiting for file changes/)

      await writeFileAtomically(fixture.entryPath, getServerSource('./message.ts', 'getMessage()'))
      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        [`export function getMessage() {`, `  return 'fixed'`, `}`].join('\n'),
      )

      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'fixed')
      assert.match(server.output, /restart .*server\.ts/)
    } finally {
      await server.stop()
    }
  })

  it('waits for file changes after a syntax error in a subdirectory module during startup', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./sub/message.tsx', 'getMessage()'),
      'sub/message.tsx': `export function getMessage( {\n`,
    })
    let server = startFixtureServer(fixture.path)

    try {
      await waitForOutput(server, /Failed running server\.ts\. Waiting for file changes/)

      await writeFileAtomically(
        path.join(fixture.path, 'sub/message.tsx'),
        [`export function getMessage() {`, `  return 'fixed'`, `}`].join('\n'),
      )

      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'fixed')
    } finally {
      await server.stop()
    }
  })

  it('waits for file changes after a syntax error during restart', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./message.ts', 'getMessage()'),
      'message.ts': [`export function getMessage() {`, `  return 'one'`, `}`].join('\n'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        `export function getMessage( {\n`,
      )

      await waitForOutput(server, /Failed running server\.ts\. Waiting for file changes/)

      await writeFileAtomically(
        path.join(fixture.path, 'message.ts'),
        [`export function getMessage() {`, `  return 'two'`, `}`].join('\n'),
      )

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      assert.equal(await fetchText(restarted.port), 'two')
    } finally {
      await server.stop()
    }
  })

  it('waits for file changes after a syntax error in a subdirectory module during restart', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./sub/message.tsx', 'getMessage()'),
      'sub/message.tsx': [`export function getMessage() {`, `  return 'one'`, `}`].join('\n'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      await server.waitForRunnerReady()
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(
        path.join(fixture.path, 'sub/message.tsx'),
        `export function getMessage( {\n`,
      )

      await waitForOutput(server, /Failed running server\.ts\. Waiting for file changes/)

      await writeFileAtomically(
        path.join(fixture.path, 'sub/message.tsx'),
        [`export function getMessage() {`, `  return 'two'`, `}`].join('\n'),
      )

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      assert.equal(await fetchText(restarted.port), 'two')
    } finally {
      await server.stop()
    }
  })

  it('waits for file changes after a syntax error in a self-accepting subdirectory module', async () => {
    await using fixture = await createFixture({
      'server.ts': getServerSource('./sub/message.tsx', 'getMessage()'),
      'sub/message.tsx': getSelfAcceptingMessageSource('one'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let ready = await server.waitForReady(0)
      await server.waitForRunnerReady()
      assert.equal(await fetchText(ready.port), 'one')

      await writeFileAtomically(
        path.join(fixture.path, 'sub/message.tsx'),
        `export function getMessage( {\n`,
      )

      await waitForOutput(server, /Failed running server\.ts\. Waiting for file changes/)

      await writeFileAtomically(
        path.join(fixture.path, 'sub/message.tsx'),
        getSelfAcceptingMessageSource('two'),
      )

      let restarted = await server.waitForReady(1)
      assert.notEqual(restarted.pid, ready.pid)
      assert.equal(await fetchText(restarted.port), 'two')
    } finally {
      await server.stop()
    }
  })

  it('unwatches retained subdirectory watchers after recovery and ignores caught dynamic load failures', async () => {
    await using fixture = await createFixture({
      'server.ts': [`import './sub/message.tsx'`, getIdleHmrServerSource()].join('\n'),
      'sub/message.tsx': `export const message = 'one'`,
      'other/message.tsx': `export const message = 'two'`,
      'optional/broken.tsx': `export function broken( {\n`,
    })
    let supervisor = createFixtureSupervisor(fixture.path)
    let closed = supervisor.start()

    try {
      await supervisor.ready()
      let watcher = getSupervisorWatchEvents(supervisor)
      assert.ok(watcher)
      let subDir = path.join(fixture.path, 'sub')
      let otherDir = path.join(fixture.path, 'other')
      let optionalDir = path.join(fixture.path, 'optional')
      assert.equal(getSupervisorWatchedDirectories(supervisor)?.has(subDir), true)

      // Replace the entry with one that drops `sub/` and catches a failing dynamic import.
      await writeFileAtomically(
        fixture.entryPath,
        [
          `import './other/message.tsx'`,
          `try {`,
          `  await import('./optional/broken.tsx')`,
          `} catch {}`,
          getIdleHmrServerSource(),
        ].join('\n'),
      )
      watcher.emit('all', 'change', 'server.ts', await fs.stat(fixture.entryPath))

      await withFailureBound(supervisor.ready(), () => 'Timed out waiting for replacement child')
      assert.equal(supervisor.generation, 1)
      let watchedDirectories = getSupervisorWatchedDirectories(supervisor)
      assert.equal(watchedDirectories?.has(otherDir), true)
      assert.equal(watchedDirectories?.has(subDir), false)
      assert.equal(watchedDirectories?.has(optionalDir), false)
    } finally {
      await supervisor.stop()
      await closed
    }
  })

  it('keeps the HMR event endpoint alive while the child process crashes and recovers', async () => {
    await using fixture = await createFixture({
      'server.ts': getEventChannelServerSource('one'),
    })
    let server = startFixtureServer(fixture.path)

    try {
      let hmrUrl = await server.waitForHmrUrl(0)
      let events = await connectHmrEvents(hmrUrl.url)
      try {
        let ready = await server.waitForReady(0)
        assert.deepEqual(await events.read(), { type: 'server:ready' })
        assert.equal(await fetchText(ready.port), 'one')

        await writeFileAtomically(fixture.entryPath, `export function broken( {\n`)
        await waitForOutput(server, /Failed running server\.ts\. Waiting for file changes/)
        let crashPayload = await events.read()
        assert.equal(crashPayload.type, 'server:error')
        assert.equal(crashPayload.exitCode, 1)
        assert.equal(crashPayload.signal, null)
        let crashError = crashPayload.error as {
          frame?: { column?: number; line: number; lines: Array<{ number: number; text: string }> }
          loc?: { column?: number; file: string; line?: number }
          message?: string
          name?: string
        }
        assert.equal(crashError.name, 'SyntaxError')
        assert.equal(crashError.loc?.file, 'server.ts')
        assert.ok(crashError.frame?.lines.some((line) => line.number === crashError.frame?.line))

        await writeFileAtomically(fixture.entryPath, getEventChannelServerSource('two'))

        let restarted = await server.waitForReady(1)
        assert.notEqual(restarted.pid, ready.pid)
        assert.equal(await fetchText(restarted.port), 'two')
        let payload = await events.read()
        assert.deepEqual(payload, { type: 'server:update' })
        assert.deepEqual(await events.read(), { type: 'server:ready' })
      } finally {
        await events.close()
      }
    } finally {
      await server.stop()
    }
  })

  it(
    'waits for child process exit before restarting',
    { skip: isWindows && 'Windows terminates child processes without delivering SIGTERM handlers' },
    async () => {
      await using fixture = await createFixture({
        'server.ts': getSlowShutdownServerSource('one', { ignoredSigterms: 1 }),
      })
      let server = startFixtureServer(fixture.path)

      try {
        let ready = await server.waitForReady(0)
        assert.equal(await fetchText(ready.port), 'one')

        // The replacement exits on its first SIGTERM so cleanup does not wait for a force kill.
        await writeFileAtomically(fixture.entryPath, getSlowShutdownServerSource('two'))

        await waitForOutput(server, /"type":"child-sigterm","count":1/)
        // The old child ignores the first SIGTERM, so the restart must stay blocked on its exit.
        // The runner spawns synchronously after signaling, so a replacement would already exist.
        let { stdout } = await promisify(execFile)('pgrep', ['-P', String(server.pid)])
        assert.deepEqual(stdout.trim().split('\n'), [String(ready.pid)])

        // A second SIGTERM releases the old child. The replacement must only start after it exits.
        process.kill(ready.pid, 'SIGTERM')
        let restarted = await server.waitForReady(1)
        assert.notEqual(restarted.pid, ready.pid)
        assert.equal(await fetchText(restarted.port), 'two')
        assert.throws(() => process.kill(ready.pid, 0), { code: 'ESRCH' })
      } finally {
        await server.stop()
      }
    },
  )

  it(
    'spawns one replacement when files change while the previous child is exiting',
    { skip: isWindows && 'Windows terminates child processes without delivering SIGTERM handlers' },
    async () => {
      await using fixture = await createFixture({
        'server.ts': getSlowShutdownServerSource('one', { ignoredSigterms: 1 }),
      })
      let server = startFixtureServer(fixture.path)

      try {
        let ready = await server.waitForReady(0)
        assert.equal(await fetchText(ready.port), 'one')

        await writeFileAtomically(fixture.entryPath, getSlowShutdownServerSource('two'))
        await waitForOutput(server, /"type":"child-sigterm","count":1/)
        // The old child ignores the first SIGTERM, so this change arrives while it is exiting.
        await writeFileAtomically(fixture.entryPath, getSlowShutdownServerSource('three'))
        await waitForOutput(server, /restart server\.ts[\s\S]*restart server\.ts/)
        process.kill(ready.pid, 'SIGTERM')

        ready = await server.waitForReady(1)
        assert.equal(await fetchText(ready.port), 'three')
        // runner.ready() waits for any scheduled restart, so a second replacement would show here.
        await server.waitForRunnerReady()
        assert.equal(server.readyCount, 2)
      } finally {
        await server.stop()
      }
    },
  )

  it(
    'restarts and shuts down cleanly when the child closes its own handles on SIGTERM',
    { skip: isWindows && 'Windows terminates child processes without delivering SIGTERM handlers' },
    async () => {
      let getGracefulServerSource = (message: string) => {
        let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

        return [
          `import { appendFileSync } from 'node:fs'`,
          `import { createServer } from 'node:http'`,
          `import { createBrowserHmrChannel, emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
          ``,
          `let channel = await createBrowserHmrChannel()`,
          `channel.updateWatchedFiles({ add: ['client.ts'], remove: [] })`,
          ``,
          `let server = createServer((_request, response) => {`,
          `  response.end(${JSON.stringify(message)})`,
          `})`,
          ``,
          `process.on('exit', (code) => {`,
          `  appendFileSync('exits.log', \`\${process.pid}:\${code}\\n\`)`,
          `})`,
          ``,
          `process.on('SIGTERM', () => {`,
          `  server.closeAllConnections()`,
          `  server.close(() => {`,
          `    channel.close()`,
          `  })`,
          `})`,
          ``,
          `server.listen(0, '127.0.0.1', () => {`,
          `  let address = server.address()`,
          `  if (address && typeof address === 'object') {`,
          `    console.log(JSON.stringify({ type: 'ready', port: address.port, pid: process.pid }))`,
          `  }`,
          `  emitServerReady()`,
          `})`,
        ].join('\n')
      }

      await using fixture = await createFixture({
        'server.ts': getGracefulServerSource('one'),
      })
      let server = startFixtureServer(fixture.path)

      try {
        let ready = await server.waitForReady(0)
        assert.equal(await fetchText(ready.port), 'one')

        await writeFileAtomically(fixture.entryPath, getGracefulServerSource('two'))

        let restarted = await server.waitForReady(1)
        assert.notEqual(restarted.pid, ready.pid)
        assert.equal(await fetchText(restarted.port), 'two')
        assert.throws(() => process.kill(ready.pid, 0), { code: 'ESRCH' })

        await server.stop()

        let exitLog = (await fs.readFile(path.join(fixture.path, 'exits.log'), 'utf-8'))
          .trim()
          .split('\n')
        assert.deepEqual(exitLog, [`${ready.pid}:0`, `${restarted.pid}:0`])
        assert.doesNotMatch(server.output, /ERR_IPC_CHANNEL_CLOSED/)
      } finally {
        await server.stop()
      }
    },
  )

  it(
    'allows a process.once SIGTERM handler to finish async cleanup before exiting',
    { skip: isWindows && 'Windows terminates child processes without delivering SIGTERM handlers' },
    async () => {
      let getOnceShutdownServerSource = (message: string) => {
        let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

        return [
          `import { appendFileSync } from 'node:fs'`,
          `import { writeFile } from 'node:fs/promises'`,
          `import { createServer } from 'node:http'`,
          `import { emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
          ``,
          `let server = createServer((_request, response) => {`,
          `  response.end(${JSON.stringify(message)})`,
          `})`,
          ``,
          `process.on('exit', (code) => {`,
          `  appendFileSync('exits.log', \`\${process.pid}:\${code}\\n\`)`,
          `})`,
          ``,
          `process.once('SIGTERM', () => {`,
          `  server.closeAllConnections()`,
          `  server.close(() => {`,
          `    void writeFile('cleaned-up.txt', String(process.pid))`,
          `  })`,
          `})`,
          ``,
          `server.listen(0, '127.0.0.1', () => {`,
          `  let address = server.address()`,
          `  if (address && typeof address === 'object') {`,
          `    console.log(JSON.stringify({ type: 'ready', port: address.port, pid: process.pid }))`,
          `  }`,
          `  emitServerReady()`,
          `})`,
        ].join('\n')
      }

      await using fixture = await createFixture({
        'server.ts': getOnceShutdownServerSource('one'),
      })
      let server = startFixtureServer(fixture.path)

      try {
        let ready = await server.waitForReady(0)
        assert.equal(await fetchText(ready.port), 'one')

        await writeFileAtomically(fixture.entryPath, getOnceShutdownServerSource('two'))

        let restarted = await server.waitForReady(1)
        assert.notEqual(restarted.pid, ready.pid)
        assert.equal(await fetchText(restarted.port), 'two')
        assert.equal(
          await fs.readFile(path.join(fixture.path, 'cleaned-up.txt'), 'utf-8'),
          String(ready.pid),
        )
        let exitLog = (await fs.readFile(path.join(fixture.path, 'exits.log'), 'utf-8'))
          .trim()
          .split('\n')
        assert.deepEqual(exitLog, [`${ready.pid}:0`])
      } finally {
        await server.stop()
      }
    },
  )

  it(
    'waits for a force-killed child process before completing shutdown',
    { skip: isWindows && 'Windows terminates child processes without delivering SIGTERM handlers' },
    async () => {
      await using fixture = await createFixture({
        'server.ts': [
          `import { writeFileSync } from 'node:fs'`,
          `process.on('SIGTERM', () => {})`,
          `writeFileSync('child.pid', String(process.pid))`,
          getIdleHmrServerSource(),
        ].join('\n'),
      })
      let supervisor = createFixtureSupervisor(fixture.path, {
        shutdownTimeoutMs: 0,
      })
      let closed = supervisor.start()
      await supervisor.ready()
      let pid = Number(await fs.readFile(path.join(fixture.path, 'child.pid'), 'utf-8'))

      await supervisor.stop()
      await closed
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    },
  )

  it('removes its signal listeners when the runner closes', async () => {
    await using fixture = await createFixture({ 'server.ts': getIdleHmrServerSource() })
    let before = {
      SIGINT: process.listenerCount('SIGINT'),
      SIGTERM: process.listenerCount('SIGTERM'),
    }
    let supervisor = createFixtureSupervisor(fixture.path)
    let closed = supervisor.start()
    try {
      await supervisor.ready()
    } finally {
      await supervisor.stop()
      await closed
    }
    assert.equal(process.listenerCount('SIGINT'), before.SIGINT)
    assert.equal(process.listenerCount('SIGTERM'), before.SIGTERM)
  })

  it('serves same-origin browser HMR events via supervisor.fetch when mode is fetch', async () => {
    await using fixture = await createFixture({
      'server.ts': getBrowserHmrServerSource(),
      'app.css': 'body { color: red; }',
      'other.css': 'body { color: blue; }',
    })
    let watchFile = path.join(fixture.path, 'app.css')
    let otherWatchFile = path.join(fixture.path, 'other.css')
    let hmrUrlFile = path.join(fixture.path, 'hmr-url.txt')
    let supervisor = createFixtureSupervisor(fixture.path, {
      browserHmrChannel: { mode: 'fetch', pathname: '/__hmr' },
      env: {
        ...process.env,
        HMR_URL_FILE: hmrUrlFile,
        OTHER_WATCH_FILE: otherWatchFile,
        WATCH_FILE: watchFile,
      },
    })
    let closed = supervisor.start()

    assert.ok(supervisor.fetch)
    let response = supervisor.fetch(new Request('https://remix.run/__hmr'))
    assert.ok(response)
    assert.equal(supervisor.fetch(new Request('https://remix.run/')), null)
    let reader = response.body!.getReader()
    let decoder = new TextDecoder()
    let buffer = ''

    async function readNextDataEvent(label: string): Promise<Record<string, unknown>> {
      return await withFailureBound(
        (async () => {
          while (true) {
            let end = buffer.indexOf('\n\n')
            if (end !== -1) {
              let frame = buffer.slice(0, end)
              buffer = buffer.slice(end + 2)
              if (frame.startsWith('data: ')) {
                return JSON.parse(frame.slice('data: '.length))
              }
              continue
            }
            let { done, value } = await reader.read()
            if (done) throw new Error('Browser HMR stream closed unexpectedly')
            buffer += decoder.decode(value, { stream: true })
          }
        })(),
        () => `Timed out waiting for browser HMR event (${label})`,
      )
    }

    try {
      await supervisor.ready()
      assert.deepEqual(await readNextDataEvent('server:ready'), { type: 'server:ready' })
      let channelUrl = await fs.readFile(hmrUrlFile, 'utf-8')
      assert.equal(channelUrl, '/__hmr')

      await writeFileAtomically(watchFile, 'body { color: green; }')
      let browserUpdate = await readNextDataEvent('browser:update')
      assert.deepEqual(browserUpdate, {
        data: {
          'test/browser@1': {
            details: [null, true, { version: 1 }],
            path: '/app.css',
            timestamp: 1,
          },
        },
        type: 'browser:update',
      })

      await writeFileAtomically(
        fixture.entryPath,
        `${getBrowserHmrServerSource()}\n// trigger restart\n`,
      )
      let serverUpdate = await readNextDataEvent('server:update')
      assert.deepEqual(serverUpdate, { type: 'server:update' })
      assert.deepEqual(await readNextDataEvent('server:ready'), { type: 'server:ready' })

      await supervisor.stop()
      await closed
      let done = await reader.read()
      assert.equal(done.done, true)
    } finally {
      await reader.cancel()
      await supervisor.stop()
      await closed
    }
  })

  it('advertises publicUrl for standalone browser HMR channels and rejects blank publicUrl', async () => {
    assert.throws(
      () => run('server.ts', { browserHmrChannel: { pathname: 'hmr' } }),
      /Invalid browser HMR channel pathname/,
    )
    assert.throws(
      () => run('server.ts', { browserHmrChannel: { publicUrl: '   ' } }),
      /Invalid browser HMR channel publicUrl/,
    )

    await using fixture = await createFixture({
      'server.ts': getBrowserHmrServerSource(),
      'app.css': 'body { color: red; }',
      'other.css': 'body { color: blue; }',
    })
    let hmrUrlFile = path.join(fixture.path, 'hmr-url.txt')
    let supervisor = createFixtureSupervisor(fixture.path, {
      browserHmrChannel: { port: 0, publicUrl: '/public-hmr' },
      env: {
        ...process.env,
        HMR_URL_FILE: hmrUrlFile,
        OTHER_WATCH_FILE: path.join(fixture.path, 'other.css'),
        WATCH_FILE: path.join(fixture.path, 'app.css'),
      },
    })
    let closed = supervisor.start()

    try {
      await supervisor.ready()
      assert.equal(await fs.readFile(hmrUrlFile, 'utf-8'), '/public-hmr')
      assert.equal(supervisor.fetch, undefined)
    } finally {
      await supervisor.stop()
      await closed
    }
  })

  it('rejects opted-in crash waits and recovers through the parent event stream', async () => {
    await using fixture = await createFixture({
      'server.ts': `await fetch(process.env.GATE_URL + '/startup')\nthrow new Error('broken startup')`,
    })
    await using gates = await createFixtureGateServer()
    let gate = gates.hold('startup')
    let supervisor = createFixtureSupervisor(fixture.path, {
      env: { ...process.env, GATE_URL: gates.url },
      browserHmrChannel: {},
    })
    let closed = supervisor.start()
    try {
      await gate.arrived
      let waiting = supervisor.ready()
      let crashError: unknown
      let crash = supervisor.ready({ rejectOnCrash: true }).then(
        () => assert.fail('Expected ready({ rejectOnCrash: true }) to reject'),
        (error) => {
          crashError = error
        },
      )
      gate.release()
      await withFailureBound(crash, () => 'Timed out waiting for crash rejection')
      assert.ok(crashError instanceof HmrServerExitedError)
      assert.equal(crashError.exitCode, 1)
      assert.equal(crashError.signal, null)
      assert.ok(crashError.cause instanceof Error)
      assert.equal(crashError.cause.message, 'broken startup')
      await assert.rejects(supervisor.ready({ rejectOnCrash: true }), HmrServerExitedError)

      let controller = new AbortController()
      let aborted = assert.rejects(supervisor.ready({ signal: controller.signal }), {
        name: 'AbortError',
      })
      controller.abort()
      await aborted
      await assert.rejects(supervisor.ready({ signal: controller.signal }), { name: 'AbortError' })

      // The child never requested a channel. The error page must be able to start one itself.
      let url = await supervisor.getBrowserHmrUrl()
      assert.ok(url)
      let events = await connectHmrEvents(url)
      try {
        let initialError = await events.read()
        assert.equal(initialError.type, 'server:error')
        await writeFileAtomically(fixture.entryPath, getIdleHmrServerSource())
        await withFailureBound(waiting, () => 'Timed out waiting for replacement')
        let event = await events.read()
        while (event.type !== 'server:ready') event = await events.read()
        assert.deepEqual(event, { type: 'server:ready' })
      } finally {
        await events.close()
      }
      // A connection made after recovery receives the current ready state too.
      let lateEvents = await connectHmrEvents(url)
      try {
        assert.deepEqual(await lateEvents.read(), { type: 'server:ready' })
      } finally {
        await lateEvents.close()
      }
    } finally {
      await supervisor.stop()
      await closed
    }
  })

  it('recovers through the parent fetch event stream after a cold startup crash', async () => {
    await using fixture = await createFixture({
      'server.ts': `await fetch(process.env.GATE_URL + '/startup')\nthrow new Error('broken startup')`,
    })
    await using gates = await createFixtureGateServer()
    let gate = gates.hold('startup')
    let supervisor = createFixtureSupervisor(fixture.path, {
      env: { ...process.env, GATE_URL: gates.url },
      browserHmrChannel: { mode: 'fetch', pathname: '/__hmr' },
    })
    let closed = supervisor.start()
    try {
      await gate.arrived
      let waiting = supervisor.ready()
      let crash = assert.rejects(supervisor.ready({ rejectOnCrash: true }), HmrServerExitedError)
      gate.release()
      await withFailureBound(crash, () => 'Timed out waiting for crash rejection')

      let url = supervisor.getBrowserHmrUrl()
      assert.equal(url, '/__hmr')
      assert.ok(supervisor.fetch)
      let response = supervisor.fetch(new Request(`http://127.0.0.1${url}`))
      assert.ok(response)
      let reader = readHmrResponseEvents(response)
      try {
        let replayed = await reader.read()
        assert.equal(replayed.type, 'server:error')
        assert.equal(replayed.exitCode, 1)
        assert.equal(
          (replayed.error as { message?: string } | undefined)?.message,
          'broken startup',
        )
        await writeFileAtomically(fixture.entryPath, getIdleHmrServerSource())
        await withFailureBound(waiting, () => 'Timed out waiting for replacement')
        let event = await reader.read()
        while (event.type !== 'server:ready') event = await reader.read()
        assert.deepEqual(event, { type: 'server:ready' })
      } finally {
        await reader.close()
      }

      let lateResponse = supervisor.fetch(new Request(`http://127.0.0.1${url}`))
      assert.ok(lateResponse)
      let lateReader = readHmrResponseEvents(lateResponse)
      try {
        assert.deepEqual(await lateReader.read(), { type: 'server:ready' })
      } finally {
        await lateReader.close()
      }
    } finally {
      await supervisor.stop()
      await closed
    }
  })

  it('captures cause chains, null-prototype throws, unhandled rejections, and missing imports on crash', async () => {
    await using fixture = await createFixture({
      'server.ts': `throw new Error('outer failure', { cause: new Error('inner cause') })\n`,
    })
    let supervisor = createFixtureSupervisor(fixture.path, {
      browserHmrChannel: { mode: 'fetch', pathname: '/__hmr' },
    })
    let closed = supervisor.start()
    try {
      let waitForNextCrash = async () => {
        try {
          await withFailureBound(
            supervisor.ready({ rejectOnCrash: true }),
            () => 'Timed out waiting for crash',
          )
          assert.fail('Expected supervisor.ready({ rejectOnCrash: true }) to reject')
        } catch (error) {
          assert.ok(error instanceof HmrServerExitedError)
          return error
        }
      }

      let causeCrash = await waitForNextCrash()
      assert.ok(causeCrash.cause instanceof Error)
      assert.equal(causeCrash.cause.message, 'outer failure')
      assert.ok(causeCrash.cause.cause instanceof Error)
      assert.equal(causeCrash.cause.cause.message, 'inner cause')

      let url = supervisor.getBrowserHmrUrl()
      let response = supervisor.fetch!(new Request(`http://127.0.0.1${url}`))
      assert.ok(response)
      let reader = readHmrResponseEvents(response)
      try {
        let initialError = await reader.read()
        assert.equal(initialError.type, 'server:error')

        await writeFileAtomically(
          fixture.entryPath,
          `let value = Object.create(null); value.reason = 'null-proto'; throw value\n`,
        )
        let event = await reader.read()
        while (event.type !== 'server:error') event = await reader.read()
        let nullProtoCrash = await waitForNextCrash()
        assert.ok(nullProtoCrash.cause instanceof Error)
        assert.match(nullProtoCrash.cause.message, /null-proto/)

        await writeFileAtomically(
          fixture.entryPath,
          `void Promise.reject(new Error('unhandled async crash'))\n`,
        )
        event = await reader.read()
        while (event.type !== 'server:error') event = await reader.read()
        let rejectionCrash = await waitForNextCrash()
        assert.ok(rejectionCrash.cause instanceof Error)
        assert.equal(rejectionCrash.cause.message, 'unhandled async crash')

        await writeFileAtomically(fixture.entryPath, `import './missing-bun-dep.ts'\n`)
        event = await reader.read()
        while (event.type !== 'server:error') event = await reader.read()
        let missingImportCrash = await waitForNextCrash()
        assert.ok(missingImportCrash.cause instanceof Error)
        assert.match(missingImportCrash.cause.message, /missing-bun-dep\.ts/)
      } finally {
        await reader.close()
      }
    } finally {
      await supervisor.stop()
      await closed
    }
  })
})

function getServerSource(importSpecifier: string, responseExpression: string): string {
  return getFixtureServerSource(importSpecifier, `String(${responseExpression})`)
}

function getPidServerSource(importSpecifier: string, responseExpression: string): string {
  return getFixtureServerSource(
    importSpecifier,
    `String(process.pid) + ':' + String(${responseExpression})`,
  )
}

function getSelfAcceptingMessageSource(
  message: string,
  options: { requestRestart?: boolean } = {},
): string {
  return [
    `export let message = ${JSON.stringify(message)}`,
    `export function getMessage() {`,
    `  return message`,
    `}`,
    `if (import.meta.hot) {`,
    `  import.meta.hot.accept((module) => {`,
    // Spoofs the runtime's internal restart request from a handler that then finishes accepting.
    ...(options.requestRestart
      ? [`    process.send?.({ type: 'bun-hmr:child:restart-requested' })`]
      : []),
    `    if (module && typeof module === 'object' && 'message' in module) {`,
    `      message = String(module.message)`,
    `    }`,
    `  })`,
    `}`,
  ].join('\n')
}

function getSlowShutdownServerSource(message: string, options = { ignoredSigterms: 0 }): string {
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

  return [
    `import { createServer } from 'node:http'`,
    `import { emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    ``,
    `let sigtermCount = 0`,
    `let server = createServer((_request, response) => {`,
    `  response.end(${JSON.stringify(message)})`,
    `})`,
    ``,
    `process.on('SIGTERM', () => {`,
    `  sigtermCount += 1`,
    `  console.log(JSON.stringify({ type: 'child-sigterm', count: sigtermCount, pid: process.pid }))`,
    `  if (sigtermCount > ${options.ignoredSigterms}) process.exit(0)`,
    `})`,
    ``,
    `server.listen(0, '127.0.0.1', () => {`,
    `  let address = server.address()`,
    `  if (address && typeof address === 'object') {`,
    `    console.log(JSON.stringify({ type: 'ready', port: address.port, pid: process.pid }))`,
    `  }`,
    `  emitServerReady()`,
    `})`,
    ``,
    `setInterval(() => {}, 1_000)`,
  ].join('\n')
}

function getDisposeOnlyValueSource(message: string): string {
  return [
    `globalThis.__hmrEvents ??= []`,
    `if (import.meta.hot?.data.disposedMessage) {`,
    `  globalThis.__hmrEvents.push(\`message eval after dispose: \${import.meta.hot.data.disposedMessage}\`)`,
    `}`,
    `globalThis.__hmrEvents.push(${JSON.stringify(`message eval: ${message}`)})`,
    ``,
    `export const message = ${JSON.stringify(message)}`,
    ``,
    `if (import.meta.hot) {`,
    `  import.meta.hot.dispose((data) => {`,
    `    globalThis.__hmrEvents.push(\`message dispose: \${message}\`)`,
    `    data.disposedMessage = message`,
    `  })`,
    `}`,
  ].join('\n')
}

function getFixtureServerSource(importSpecifier: string, responseExpression: string): string {
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

  return [
    `import { createServer } from 'node:http'`,
    `import { emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    `import { ${importSpecifier.includes('greeting') ? 'Greeting' : 'getMessage'} } from ${JSON.stringify(
      importSpecifier,
    )}`,
    ``,
    `let server = createServer((_request, response) => {`,
    `  response.end(${responseExpression})`,
    `})`,
    ``,
    `server.listen(0, '127.0.0.1', () => {`,
    `  let address = server.address()`,
    `  if (address && typeof address === 'object') {`,
    `    emitServerReady()`,
    `    console.log(JSON.stringify({ type: 'ready', port: address.port, pid: process.pid }))`,
    `  }`,
    `})`,
  ].join('\n')
}

function getEventChannelServerSource(message: string): string {
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

  return [
    `import { createServer } from 'node:http'`,
    `import { createBrowserHmrChannel, emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    ``,
    `let browserHmrChannel = await createBrowserHmrChannel()`,
    `console.log(JSON.stringify({ type: 'hmr-url', url: browserHmrChannel.url, pid: process.pid }))`,
    ``,
    `let server = createServer((_request, response) => {`,
    `  response.end(${JSON.stringify(message)})`,
    `})`,
    ``,
    `server.listen(0, '127.0.0.1', () => {`,
    `  let address = server.address()`,
    `  if (address && typeof address === 'object') {`,
    `    emitServerReady()`,
    `    console.log(JSON.stringify({ type: 'ready', port: address.port, pid: process.pid }))`,
    `  }`,
    `})`,
  ].join('\n')
}

function getEventChannelMessageServerSource(): string {
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

  return [
    `import { createServer } from 'node:http'`,
    `import { createBrowserHmrChannel, emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    `import { getMessage } from './message.ts'`,
    ``,
    `let browserHmrChannel = await createBrowserHmrChannel()`,
    `console.log(JSON.stringify({ type: 'hmr-url', url: browserHmrChannel.url, pid: process.pid }))`,
    ``,
    `let server = createServer((request, response) => {`,
    `  if (request.url === '/marker') {`,
    `    // Spoofs the runtime's internal browser-event IPC message so the test can append a known`,
    `    // event to the parent's HMR stream and prove no other event was sent before it.`,
    `    process.send?.({ type: 'bun-hmr:child:browser-event-emitted', payload: { type: 'test:marker' } })`,
    `    response.end('marker')`,
    `    return`,
    `  }`,
    `  response.end(String(process.pid) + ':' + getMessage())`,
    `})`,
    ``,
    `server.listen(0, '127.0.0.1', () => {`,
    `  let address = server.address()`,
    `  if (address && typeof address === 'object') {`,
    `    emitServerReady()`,
    `    console.log(JSON.stringify({ type: 'ready', port: address.port, pid: process.pid }))`,
    `  }`,
    `})`,
  ].join('\n')
}

function getOverlappingServerUpdateSource(): string {
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

  return [
    `import { createServer } from 'node:http'`,
    `import { access, writeFile } from 'node:fs/promises'`,
    `import { fileURLToPath } from 'node:url'`,
    `import { createBrowserHmrChannel, emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    `import './rejecting.ts'`,
    `import * as shared from './shared.ts'`,
    ``,
    `let initialStartedFile = fileURLToPath(new URL('./initial-started', import.meta.url))`,
    `let watchFile = fileURLToPath(new URL('./shared.ts', import.meta.url))`,
    ``,
    `let isReplacement = await exists(initialStartedFile)`,
    `if (isReplacement) {`,
    `  // The test holds this request open until it releases the replacement child.`,
    `  await fetch(process.env.GATE_URL + '/replacement')`,
    `} else {`,
    `  await writeFile(initialStartedFile, '')`,
    `}`,
    ``,
    `let browserHmrChannel = await createBrowserHmrChannel()`,
    `browserHmrChannel.updateWatchedFiles({ add: [watchFile], remove: [] })`,
    `browserHmrChannel.onFileEvents(() => [{ type: 'reload' }])`,
    `console.log(JSON.stringify({ type: 'hmr-url', url: browserHmrChannel.url, pid: process.pid }))`,
    ``,
    `let currentMessage = shared.message`,
    `let server`,
    `await listen()`,
    ``,
    `if (import.meta.hot) {`,
    `  import.meta.hot.accept('./shared.ts', async (updatedModule) => {`,
    `    // Keep this update in flight until rejecting.ts has started invalidating the same change.`,
    `    await globalThis.__invalidationStarted.promise`,
    `    if (updatedModule && typeof updatedModule.message === 'string') {`,
    `      currentMessage = updatedModule.message`,
    `    }`,
    `    server.closeAllConnections()`,
    `    await new Promise((resolve) => server.close(resolve))`,
    `    await listen()`,
    `  })`,
    `}`,
    ``,
    `async function listen() {`,
    `  server = createServer((_request, response) => {`,
    `    response.end(currentMessage)`,
    `  })`,
    `  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))`,
    `  let address = server.address()`,
    `  if (address && typeof address === 'object') {`,
    `    emitServerReady()`,
    `    console.log(JSON.stringify({ type: 'ready', port: address.port, pid: process.pid }))`,
    `  }`,
    `}`,
    ``,
    `async function exists(filePath) {`,
    `  try {`,
    `    await access(filePath)`,
    `    return true`,
    `  } catch {`,
    `    return false`,
    `  }`,
    `}`,
  ].join('\n')
}

function getRejectingServerUpdateSource(): string {
  return [
    `import './shared.ts'`,
    ``,
    `globalThis.__invalidationStarted = Promise.withResolvers()`,
    ``,
    `if (import.meta.hot) {`,
    `  import.meta.hot.accept('./shared.ts', async () => {`,
    `    globalThis.__invalidationStarted.resolve()`,
    `    import.meta.hot.invalidate('Rejected shared server update')`,
    `  })`,
    `}`,
  ].join('\n')
}

function getSharedServerUpdateSource(options: { addedExport: boolean }): string {
  return [
    `export const message = 'hello'`,
    ...(options.addedExport ? [`export const added = true`] : []),
  ].join('\n')
}

function getOverlappingBrowserHmrServerSource(): string {
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

  return [
    `import * as fs from 'node:fs/promises'`,
    `import { createBrowserHmrChannel, emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    ``,
    `let channel = await createBrowserHmrChannel()`,
    `channel.updateWatchedFiles({`,
    `  add: [process.env.WATCH_FILE_A, process.env.WATCH_FILE_B],`,
    `  remove: [],`,
    `})`,
    `channel.onFileEvents(async (events) => {`,
    `  let filePath = events[0]?.filePath`,
    `  let isFileA = filePath === process.env.WATCH_FILE_A`,
    `  // The test holds this request open until it releases the handler.`,
    `  await fetch(process.env.GATE_URL + (isFileA ? '/a' : '/b'))`,
    `  return [{`,
    `    data: {`,
    `      'test/browser@1': {`,
    `        path: isFileA ? '/a.css' : '/b.css',`,
    `        timestamp: isFileA ? 1 : 2,`,
    `      },`,
    `    },`,
    `    type: 'update',`,
    `  }]`,
    `})`,
    `await fs.writeFile(process.env.HMR_URL_FILE, channel.url)`,
    `emitServerReady()`,
    `setInterval(() => {}, 1_000)`,
  ].join('\n')
}

function getBrowserHmrServerSource(): string {
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

  return [
    `import * as fs from 'node:fs/promises'`,
    `import { createBrowserHmrChannel, emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    ``,
    `let channel = await createBrowserHmrChannel()`,
    `channel.updateWatchedFiles({`,
    `  add: [process.env.WATCH_FILE, process.env.OTHER_WATCH_FILE],`,
    `  remove: [],`,
    `})`,
    `let version = 0`,
    `channel.onFileEvents((events) => {`,
    `  version += 1`,
    `  let fileName = events[0].filePath.split(/[\\\\/]/).pop()`,
    `  return [{`,
    `    data: {`,
    `      'test/browser@1': {`,
    `        details: [null, true, { version }],`,
    `        path: '/' + fileName,`,
    `        timestamp: version,`,
    `      },`,
    `    },`,
    `    type: 'update',`,
    `  }]`,
    `})`,
    `await fs.writeFile(process.env.HMR_URL_FILE, channel.url)`,
    `emitServerReady()`,
    `setInterval(() => {}, 1_000)`,
  ].join('\n')
}

function getIdleHmrServerSource(): string {
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href

  return [
    `import { emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    `emitServerReady()`,
    `setInterval(() => {}, 1_000)`,
  ].join('\n')
}

function getHmrProxyChildServerSource(message: string): string {
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href
  let nodeFetchServerImportUrl = pathToFileURL(
    path.join(packageRoot, '../node-fetch-server/src/index.ts'),
  ).href

  return [
    `import * as http from 'node:http'`,
    ``,
    `import { emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    `import { createRequestListener } from ${JSON.stringify(nodeFetchServerImportUrl)}`,
    ``,
    `const server = http.createServer(`,
    `  createRequestListener(() => new Response(${JSON.stringify(message)})),`,
    `)`,
    ``,
    `const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 0`,
    ``,
    `server.listen(port, '127.0.0.1', async () => {`,
    `  let address = server.address()`,
    `  if (address && typeof address === 'object') {`,
    `    await fetch(process.env.CHILD_PORT_URL, { method: 'POST', body: String(address.port) })`,
    `    emitServerReady()`,
    `    console.log(JSON.stringify({ type: 'child-ready', message: ${JSON.stringify(message)}, port: address.port, pid: process.pid }))`,
    `  }`,
    `})`,
  ].join('\n')
}

function getHmrProxyHotChildServerSource(message: string, options: { gate?: string } = {}): string {
  let listenGate =
    options.gate === undefined
      ? 'Promise.resolve()'
      : `fetch(process.env.GATE_URL + ${JSON.stringify(`/${options.gate}`)})`
  let bunHmrRuntimeUrl = pathToFileURL(path.join(packageRoot, 'src/runtime.bun-hmr.ts')).href
  let nodeFetchServerImportUrl = pathToFileURL(
    path.join(packageRoot, '../node-fetch-server/src/index.ts'),
  ).href

  return [
    `import * as http from 'node:http'`,
    ``,
    `import { emitServerReady } from ${JSON.stringify(bunHmrRuntimeUrl)}`,
    `import { createRequestListener } from ${JSON.stringify(nodeFetchServerImportUrl)}`,
    ``,
    `const server = http.createServer(`,
    `  createRequestListener(() => new Response(${JSON.stringify(message)})),`,
    `)`,
    ``,
    `const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 0`,
    ``,
    `// The test can hold the gate request open to keep an entry update from listening yet.`,
    `${listenGate}.then(() => {`,
    `  server.listen(port, '127.0.0.1', async () => {`,
    `    let address = server.address()`,
    `    if (address && typeof address === 'object') {`,
    `      await fetch(process.env.CHILD_PORT_URL, { method: 'POST', body: String(address.port) })`,
    `      emitServerReady()`,
    `      console.log(JSON.stringify({ type: 'child-ready', message: ${JSON.stringify(message)}, port: address.port, pid: process.pid }))`,
    `    }`,
    `  })`,
    `})`,
    `console.log(JSON.stringify({ type: 'entry-scheduled', message: ${JSON.stringify(message)} }))`,
    ``,
    `if (import.meta.hot) {`,
    `  import.meta.hot.accept()`,
    `  import.meta.hot.dispose(async () => {`,
    `    server.closeAllConnections()`,
    `    await new Promise((resolve) => server.close(resolve))`,
    `    console.log(JSON.stringify({ type: 'child-disposed', message: ${JSON.stringify(message)} }))`,
    `  })`,
    `}`,
  ].join('\n')
}

function createFixtureSupervisor(
  cwd: string,
  options: Partial<Parameters<typeof createHmrSupervisor>[0]> = {},
) {
  return createHmrSupervisor({
    browserHmrChannel: null,
    cwd,
    entry: 'server.ts',
    entryArgs: [],
    env: process.env,
    bunArgs: [],
    registerPath: path.join(packageRoot, 'src/register.ts'),
    watch: { poll: true, pollInterval: 10 },
    ...options,
  })
}

async function createFixture(
  files: Record<string, string>,
  options: { bunArgs?: string[]; transforms?: string[]; watch?: { poll: boolean } } = {},
): Promise<AsyncDisposable & { entryPath: string; path: string }> {
  let fixtureRoot = path.join(packageRoot, '.tmp')
  await fs.mkdir(fixtureRoot, { recursive: true })

  let fixturePath = await fs.mkdtemp(path.join(fixtureRoot, 'bun-hmr-'))
  let bunHmrImportUrl = pathToFileURL(path.join(packageRoot, 'src/index.ts')).href
  let bunArgs = options.bunArgs ?? []
  await writeFixtureFiles(fixturePath, {
    ...files,
    'dev.ts': [
      `import { createServer } from 'node:http'`,
      `import { run } from ${JSON.stringify(bunHmrImportUrl)}`,
      ``,
      `let runner = run('server.ts', {`,
      `  cwd: process.env.HMR_CWD,`,
      `  bunArgs: ${JSON.stringify(bunArgs)},`,
      `  transforms: ${JSON.stringify(options.transforms ?? [])},`,
      ...(options.watch === undefined ? [] : [`  watch: ${JSON.stringify(options.watch)},`]),
      `})`,
      ``,
      `runner.ready().then(() => console.log(JSON.stringify({ type: 'runner-initial-ready' })))`,
      ``,
      `// Each request waits for the runner to settle before responding. This uses HTTP rather`,
      `// than stdin because the runner's child inherits stdin, and on Windows a pending read on`,
      `// an inherited pipe blocks the child from starting.`,
      `let readyServer = createServer(async (_request, response) => {`,
      `  await runner.ready()`,
      `  response.end('ready')`,
      `})`,
      `readyServer.unref()`,
      `readyServer.listen(0, '127.0.0.1', () => {`,
      `  let address = readyServer.address()`,
      `  console.log(JSON.stringify({ type: 'runner-ready-url', url: \`http://127.0.0.1:\${address.port}/\`, pid: process.pid }))`,
      `})`,
    ].join('\n'),
  })

  return {
    entryPath: path.join(fixturePath, 'server.ts'),
    path: fixturePath,
    async [Symbol.asyncDispose]() {
      await removeFixture(fixturePath)
    },
  }
}

async function createHmrProxyFixture(
  files: Record<string, string>,
  options: { errorPage?: boolean } = {},
): Promise<AsyncDisposable & { entryPath: string; path: string }> {
  let fixtureRoot = path.join(packageRoot, '.tmp')
  await fs.mkdir(fixtureRoot, { recursive: true })

  let fixturePath = await fs.mkdtemp(path.join(fixtureRoot, 'bun-hmr-'))
  let bunHmrImportUrl = pathToFileURL(path.join(packageRoot, 'src/index.ts')).href
  let fetchProxyImportUrl = pathToFileURL(
    path.join(packageRoot, '../fetch-proxy/src/index.ts'),
  ).href
  let nodeFetchServerImportUrl = pathToFileURL(
    path.join(packageRoot, '../node-fetch-server/src/index.ts'),
  ).href
  await writeFixtureFiles(fixturePath, {
    ...files,
    'dev.ts': [
      `import * as http from 'node:http'`,
      ``,
      `import { createFetchProxy } from ${JSON.stringify(fetchProxyImportUrl)}`,
      `import { createHmrReadyFetch, run } from ${JSON.stringify(bunHmrImportUrl)}`,
      `import { createRequestListener } from ${JSON.stringify(nodeFetchServerImportUrl)}`,
      ``,
      `const originPort = 0`,
      `let childPort = 0`,
      ``,
      `let returnedStaleGateway = false`,
      ``,
      `// Child servers POST their port here before emitServerReady(), so the port is current`,
      `// whenever createHmrReadyFetch() lets a request through.`,
      `const portRegistry = http.createServer(async (request, response) => {`,
      `  let body = ''`,
      `  for await (let chunk of request) body += chunk`,
      `  childPort = Number(body)`,
      `  response.end()`,
      `})`,
      `await new Promise((resolve) => portRegistry.listen(0, '127.0.0.1', resolve))`,
      ``,
      `const hmrRunner = run('server.ts', {`,
      `  env: {`,
      `    ...process.env,`,
      `    CHILD_PORT_URL: 'http://127.0.0.1:' + portRegistry.address().port,`,
      `    PORT: String(childPort),`,
      `  },`,
      `  bunArgs: ${JSON.stringify([])},`,
      `})`,
      ``,
      `hmrRunner.ready().then(() => console.log(JSON.stringify({ type: 'runner-initial-ready' })))`,
      ``,
      `const readyFetch = createHmrReadyFetch(`,
      `  hmrRunner,`,
      `  createFetchProxy('http://127.0.0.1:0', {`,
      `    xForwardedHeaders: true,`,
      `    async fetch(input, init) {`,
      `      let targetUrl = new URL(String(input))`,
      `      if (targetUrl.pathname === '/retry-during-restart' && !returnedStaleGateway) {`,
      `        returnedStaleGateway = true`,
      `        // The test releases this stale response once its entry change has started a restart.`,
      `        await fetch(process.env.GATE_URL + '/retry-during-restart')`,
      `        return new Response('stale gateway', { status: 503 })`,
      `      }`,
      `      targetUrl.port = String(childPort)`,
      `      return await fetch(targetUrl, init)`,
      `    },`,
      `  }),`,
      `  ${JSON.stringify(options)},`,
      `)`,
      ``,
      `const server = http.createServer(`,
      `  createRequestListener((request) => {`,
      `    console.log(JSON.stringify({ type: 'proxy-request', path: new URL(request.url).pathname }))`,
      `    return readyFetch(request)`,
      `  }),`,
      `)`,
      ``,
      `server.listen(originPort, '127.0.0.1', () => {`,
      `  let address = server.address()`,
      `  if (address && typeof address === 'object') {`,
      `    console.log(JSON.stringify({ type: 'proxy-ready', port: address.port, pid: process.pid }))`,
      `  }`,
      `})`,
      ``,
      `let shuttingDown = false`,
      ``,
      `function shutdown() {`,
      `  if (shuttingDown) return`,
      `  shuttingDown = true`,
      `  portRegistry.close()`,
      `  server.close(() => hmrRunner.close().finally(() => process.exit(0)))`,
      `  server.closeAllConnections()`,
      `}`,
      ``,
      `process.on('SIGINT', shutdown)`,
      `process.on('SIGTERM', shutdown)`,
    ].join('\n'),
  })

  return {
    entryPath: path.join(fixturePath, 'server.ts'),
    path: fixturePath,
    async [Symbol.asyncDispose]() {
      await removeFixture(fixturePath)
    },
  }
}

async function writeFixtureFiles(root: string, files: Record<string, string>): Promise<void> {
  await Promise.all(
    Object.entries(files).map(async ([filePath, contents]) => {
      let absolutePath = path.join(root, filePath)
      await fs.mkdir(path.dirname(absolutePath), { recursive: true })
      await fs.writeFile(absolutePath, contents)
    }),
  )
}

async function writeFileAtomically(filePath: string, contents: string): Promise<void> {
  let temporaryPath = `${filePath}.tmp`
  await fs.writeFile(temporaryPath, contents)
  await fs.rename(temporaryPath, filePath)
}

async function waitForOutput(server: ReturnType<typeof startFixtureServer>, pattern: RegExp) {
  await server.waitUntil(
    () => pattern.test(server.output),
    () => `Timed out waiting for output ${pattern}.\n${server.output}`,
  )
}

// Waits for the runner's hot update log for a file, then for the runner to report that every
// pending update was accepted. Callers can then fetch once and assert the exact response.
async function waitForHotUpdate(server: ReturnType<typeof startFixtureServer>, file: RegExp) {
  await waitForOutput(server, new RegExp(`hmr update ${file.source}`))
  await server.waitForRunnerReady()
}

// Fixture processes fetch `${url}/<name>` to report that they reached a point. The request is
// held open until the test calls `release()`, so the fixture can await it as an explicit gate.
async function createFixtureGateServer() {
  let gates = new Map<
    string,
    { arrived: PromiseWithResolvers<void>; released: PromiseWithResolvers<void> }
  >()
  let getGate = (name: string) => {
    let gate = gates.get(name) ?? {
      arrived: Promise.withResolvers(),
      released: Promise.withResolvers(),
    }
    gates.set(name, gate)
    return gate
  }

  let server = http.createServer(async (request, response) => {
    let gate = getGate(request.url!.slice(1))
    gate.arrived.resolve()
    await gate.released.promise
    response.writeHead(204, { Connection: 'close' })
    response.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${port}`,
    hold(name: string) {
      let gate = getGate(name)
      let arrived = withFailureBound(
        gate.arrived.promise,
        () => `Timed out waiting for gate ${name}`,
      )
      // A test that fails before awaiting a gate must not crash the worker with this rejection.
      arrived.catch(() => {})
      return { arrived, release: gate.released.resolve }
    },
    async [Symbol.asyncDispose]() {
      // Destroys requests that are still held, so fixtures do not wait on them during cleanup.
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

async function withFailureBound<value>(
  promise: Promise<value>,
  getMessage: () => string,
  timeoutMs = failureTimeout,
): Promise<value> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(getMessage())), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

async function removeFixture(fixturePath: string): Promise<void> {
  await fs.rm(fixturePath, {
    force: true,
    maxRetries: process.platform === 'win32' ? 5 : 0,
    recursive: true,
    retryDelay: 100,
  })
}

function startFixtureServer(cwd: string, options: { env?: Record<string, string> } = {}) {
  // pnpm's binary shims set NODE_PATH to the workspace virtual store, which lets
  // CJS resolution find workspace packages that the fixture app cannot import via ESM.
  let { NODE_PATH: _nodePath, ...env } = process.env
  let child = spawn(process.execPath, ['dev.ts'], {
    cwd,
    env: {
      ...env,
      ...options.env,
      NODE_ENV: 'development',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let readyEvents: Array<{ pid: number; port: number }> = []
  let initialRunnerReady = false
  let runnerReadyUrl: string | undefined
  let hmrUrlEvents: Array<{ pid: number; url: string }> = []
  let outputListeners = new Set<() => void>()
  let lineBuffer = ''
  let processOutput = ''
  let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null

  child.stdout?.setEncoding('utf-8')
  child.stdout?.on('data', (chunk: string) => {
    processOutput += chunk
    lineBuffer += chunk

    let lines = lineBuffer.split('\n')
    lineBuffer = lines.pop() ?? ''

    for (let line of lines) {
      if (line === '{"type":"runner-initial-ready"}') initialRunnerReady = true
      let event = parseReadyEvent(line)
      if (event !== null) {
        readyEvents.push(event)
        continue
      }

      let hmrUrlEvent = parseUrlEvent(line, 'hmr-url')
      if (hmrUrlEvent !== null) {
        hmrUrlEvents.push(hmrUrlEvent)
        continue
      }

      runnerReadyUrl ??= parseUrlEvent(line, 'runner-ready-url')?.url
    }

    notifyOutputListeners()
  })

  child.stderr?.setEncoding('utf-8')
  child.stderr?.on('data', (chunk: string) => {
    processOutput += chunk
    notifyOutputListeners()
  })

  child.once('exit', (code, signal) => {
    exit = { code, signal }
    notifyOutputListeners()
  })

  function notifyOutputListeners() {
    for (let listener of outputListeners) listener()
  }

  // Resolves as soon as the fixture's output satisfies `check`.
  function waitUntil(check: () => boolean, getTimeoutMessage: () => string, timeoutMs?: number) {
    let { promise, resolve } = Promise.withResolvers<void>()
    let listener = () => check() && resolve()
    outputListeners.add(listener)
    listener()
    return withFailureBound(promise, getTimeoutMessage, timeoutMs).finally(() =>
      outputListeners.delete(listener),
    )
  }

  return {
    pid: child.pid,
    waitUntil,

    get readyCount() {
      return readyEvents.length
    },

    get output() {
      return processOutput
    },

    async waitForProxyReady() {
      await waitUntil(
        () => readyEvents[0] !== undefined,
        () => {
          let exitText = exit
            ? ` Process exited with code ${exit.code} and signal ${exit.signal}.`
            : ''
          return `Timed out waiting for fixture proxy server.${exitText}\n${processOutput}`
        },
        fixtureServerReadyTimeout,
      )
      return readyEvents[0]
    },

    async waitForReady(index: number) {
      await waitUntil(
        () => readyEvents[index] !== undefined && (index !== 0 || initialRunnerReady),
        () => {
          let exitText = exit
            ? ` Process exited with code ${exit.code} and signal ${exit.signal}.`
            : ''
          return `Timed out waiting for fixture server.${exitText}\n${processOutput}`
        },
        fixtureServerReadyTimeout,
      )
      return readyEvents[index]
    },

    async waitForHmrUrl(index: number) {
      await waitUntil(
        () => hmrUrlEvents[index] !== undefined,
        () => {
          let exitText = exit
            ? ` Process exited with code ${exit.code} and signal ${exit.signal}.`
            : ''
          return `Timed out waiting for fixture HMR URL.${exitText}\n${processOutput}`
        },
        fixtureServerReadyTimeout,
      )
      return hmrUrlEvents[index]
    },

    // Asks the fixture's dev process to await `runner.ready()`, which it does before responding.
    async waitForRunnerReady() {
      await waitUntil(
        () => runnerReadyUrl !== undefined,
        () => `Timed out waiting for the runner readiness URL.\n${processOutput}`,
      )
      let response = await withFailureBound(
        fetch(runnerReadyUrl!, { headers: { Connection: 'close' } }),
        () => `Timed out waiting for runner.ready().\n${processOutput}`,
      )
      assert.equal(await response.text(), 'ready')
    },

    async stop() {
      await stopProcess(child)
    },
  }
}

async function fetchText(port: number, pathname = '/'): Promise<string> {
  // Fixture processes may exit between requests; do not reuse their sockets.
  let response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    headers: { Connection: 'close' },
  })
  return await response.text()
}

interface HmrEventPayload {
  type: string
  [key: string]: unknown
}

async function connectHmrEvents(url: string): Promise<{
  close(): Promise<void>
  read(): Promise<HmrEventPayload>
}> {
  let response = await fetch(url)
  return readHmrResponseEvents(response)
}

function readHmrResponseEvents(response: Response): {
  close(): Promise<void>
  read(): Promise<HmrEventPayload>
} {
  assert.ok(response.body)

  let reader = response.body.getReader()
  let decoder = new TextDecoder()
  let buffer = ''

  return {
    async close() {
      await reader.cancel()
    },

    async read() {
      while (true) {
        let eventEnd = buffer.indexOf('\n\n')
        if (eventEnd !== -1) {
          let eventText = buffer.slice(0, eventEnd)
          buffer = buffer.slice(eventEnd + 2)
          if (eventText.startsWith(':')) continue
          return parseHmrEventPayload(eventText)
        }

        let { done, value } = await reader.read()
        if (done) {
          throw new Error('HMR event stream closed before the next payload.')
        }

        buffer += decoder.decode(value, { stream: true })
      }
    },
  }
}

function parseHmrEventPayload(eventText: string): HmrEventPayload {
  let dataPrefix = 'data: '
  assert.ok(eventText.startsWith(dataPrefix), eventText)
  let payload: unknown = JSON.parse(eventText.slice(dataPrefix.length))
  assert.ok(isHmrEventPayload(payload), eventText)
  return payload
}

function isHmrEventPayload(value: unknown): value is HmrEventPayload {
  return isRecord(value) && typeof value.type === 'string'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseReadyEvent(line: string): { pid: number; port: number } | null {
  try {
    let event: unknown = JSON.parse(line)
    if (
      typeof event === 'object' &&
      event !== null &&
      'type' in event &&
      (event.type === 'ready' || event.type === 'proxy-ready') &&
      'port' in event &&
      typeof event.port === 'number' &&
      'pid' in event &&
      typeof event.pid === 'number'
    ) {
      return {
        pid: event.pid,
        port: event.port,
      }
    }
  } catch {
    // Ignore non-JSON process output.
  }

  return null
}

function parseUrlEvent(
  line: string,
  type: 'hmr-url' | 'runner-ready-url',
): { pid: number; url: string } | null {
  try {
    let event: unknown = JSON.parse(line)
    if (
      isRecord(event) &&
      event.type === type &&
      typeof event.url === 'string' &&
      typeof event.pid === 'number'
    ) {
      return { pid: event.pid, url: event.url }
    }
  } catch {
    // Ignore non-JSON process output.
  }

  return null
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return

  if (isWindows && child.pid !== undefined) {
    // Windows does not run SIGTERM handlers, so stop the child server as well as its parent.
    await Promise.all([
      once(child, 'exit'),
      promisify(execFile)('taskkill', ['/pid', String(child.pid), '/T', '/F']),
    ])
    return
  }

  await new Promise<void>((resolve) => {
    // The HMR runner gives its child five seconds to exit before force-killing it.
    // Keep the fixture parent alive long enough to reap that child first.
    let timeout = setTimeout(() => {
      child.kill('SIGKILL')
    }, 10_000)

    let complete = () => {
      clearTimeout(timeout)
      resolve()
    }

    child.once('exit', complete)

    if (child.exitCode !== null || child.signalCode !== null) {
      complete()
      return
    }

    child.kill('SIGTERM')
  })
}
