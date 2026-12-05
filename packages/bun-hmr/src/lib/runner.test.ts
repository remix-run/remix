import * as path from 'node:path'
import { get, type IncomingMessage } from 'node:http'
import { pathToFileURL } from 'node:url'

import * as assert from '@remix-run/assert'
import { describe, it, type TestContext } from '@remix-run/test'

import {
  buildChildProcessEnv,
  buildChildProcessArgs,
  createBrowserHmrEventChannel,
  createFileChangeEventDeduper,
  getBrowserHmrFileEventsForWatchedFiles,
  getWatchedDirectoriesForFiles,
  normalizeBrowserHmrFilePath,
  resolveChokidarWatchOptions,
} from './runner.ts'

describe('createBrowserHmrEventChannel', () => {
  it(
    'sends comments every 30 seconds while preserving update delivery',
    { timeout: 5_000 },
    async (t) => {
      let timers = useHeartbeatTimers(t)
      let channel = await createBrowserHmrEventChannel({})
      let response = await connectEventStream(channel.url)
      let frames = readEventFrames(response)

      try {
        assert.equal((await frames.next()).value, ': connected')

        timers.advance(29_999)
        channel.send({ type: 'browser:reload' })
        assert.equal((await frames.next()).value, 'data: {"type":"browser:reload"}')

        timers.advance(1)
        channel.send({ type: 'browser:update', data: { version: 1 } })
        assert.equal((await frames.next()).value, ': heartbeat')
        assert.equal(
          (await frames.next()).value,
          'data: {"type":"browser:update","data":{"version":1}}',
        )

        timers.advance(30_000)
        assert.equal((await frames.next()).value, ': heartbeat')
      } finally {
        response.destroy()
        await channel.close()
      }
    },
  )

  it(
    'clears a disconnected client timer without affecting other clients',
    { timeout: 5_000 },
    async (t) => {
      let timers = useHeartbeatTimers(t)
      let clearInterval = t.mock.method(globalThis, 'clearInterval')
      let channel = await createBrowserHmrEventChannel({})
      let first = await connectEventStream(channel.url)
      let second = await connectEventStream(channel.url)
      let firstFrames = readEventFrames(first)
      let secondFrames = readEventFrames(second)

      try {
        assert.equal((await firstFrames.next()).value, ': connected')
        assert.equal((await secondFrames.next()).value, ': connected')
        let clearedBeforeDisconnect = clearInterval.mock.calls.length
        first.destroy()
        await t.waitFor(() => {
          assert.ok(clearInterval.mock.calls.length > clearedBeforeDisconnect)
        })

        timers.advance(30_000)
        assert.equal((await secondFrames.next()).value, ': heartbeat')
      } finally {
        first.destroy()
        second.destroy()
        await channel.close()
      }
    },
  )

  it(
    'clears client timers and ends streams when the channel closes',
    { timeout: 5_000 },
    async (t) => {
      let timers = useHeartbeatTimers(t)
      let setInterval = t.mock.method(globalThis, 'setInterval')
      let clearInterval = t.mock.method(globalThis, 'clearInterval')
      let channel = await createBrowserHmrEventChannel({})
      let closed: Promise<void> | undefined
      let response = await connectEventStream(channel.url)
      let frames = readEventFrames(response)

      try {
        assert.equal((await frames.next()).value, ': connected')
        let heartbeat = setInterval.mock.calls[0].result
        assert.ok(heartbeat)

        await (closed = channel.close())
        assert.ok(clearInterval.mock.calls.some((call) => call.arguments[0] === heartbeat))
        timers.advance(60_000)
        assert.deepEqual(await frames.next(), { value: undefined, done: true })
      } finally {
        response.destroy()
        await (closed ?? channel.close())
      }
    },
  )
})

function useHeartbeatTimers(t: TestContext) {
  let native = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setImmediate: globalThis.setImmediate,
    clearImmediate: globalThis.clearImmediate,
  }
  let timers = t.useFakeTimers()
  // Bun's HTTP transport uses these schedulers internally. Only heartbeat intervals need a clock.
  Object.assign(globalThis, native)
  return timers
}

async function connectEventStream(url: string): Promise<IncomingMessage> {
  return await new Promise((resolve, reject) => {
    get(url, resolve).on('error', reject)
  })
}

async function* readEventFrames(response: IncomingMessage): AsyncGenerator<string> {
  response.setEncoding('utf8')
  let buffer = ''
  for await (let chunk of response) {
    buffer += chunk
    let end: number
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      yield buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
    }
  }
}

describe('buildChildProcessArgs', () => {
  it('passes ordered transform URLs to the bootstrap and preserves runtime and entry arguments', () => {
    let args = buildChildProcessArgs({
      entry: '/app/server.ts',
      entryArgs: ['hello'],
      bunArgs: ['--preload', './setup.ts'],
      registerPath: '/hmr/register.ts',
      transforms: ['file:///app/first-transform.ts', 'file:///app/second-transform.ts'],
      browserEventUrl: 'http://localhost:1234/hmr',
    })
    assert.deepEqual(args, [
      '--preload',
      './setup.ts',
      '--conditions=bun-hmr',
      '/hmr/register.ts',
      JSON.stringify({
        entry: '/app/server.ts',
        browserEventUrl: 'http://localhost:1234/hmr',
        transforms: ['file:///app/first-transform.ts', 'file:///app/second-transform.ts'],
      }),
      'hello',
    ])
  })
})

describe('buildChildProcessEnv', () => {
  it('marks the child process as running inside bun-hmr', () => {
    assert.deepEqual(buildChildProcessEnv({ NODE_ENV: 'development', REMIX_BUN_HMR: '0' }), {
      NODE_ENV: 'development',
      REMIX_BUN_HMR: '1',
    })
  })
})

describe('resolveChokidarWatchOptions', () => {
  it('uses graph-scoped watch defaults', () => {
    assert.deepEqual(resolveChokidarWatchOptions(), {
      awaitWriteFinish: {
        pollInterval: 10,
        stabilityThreshold: 10,
      },
      depth: 0,
      ignorePermissionErrors: true,
      ignored: ['**/.git/**'],
      ignoreInitial: true,
      interval: 100,
      usePolling: process.platform === 'win32' || process.platform === 'darwin',
    })
  })

  it('applies custom watch options', () => {
    assert.deepEqual(
      resolveChokidarWatchOptions({
        ignore: ['**/node_modules/**', '**/dist/**'],
        poll: true,
        pollInterval: 250,
      }),
      {
        awaitWriteFinish: {
          pollInterval: 10,
          stabilityThreshold: 10,
        },
        depth: 0,
        ignorePermissionErrors: true,
        ignored: ['**/.git/**', '**/node_modules/**', '**/dist/**'],
        ignoreInitial: true,
        interval: 250,
        usePolling: true,
      },
    )
  })

  it('uses native filesystem events when polling is explicitly disabled', () => {
    assert.equal(resolveChokidarWatchOptions({ poll: false }).usePolling, false)
  })
})

describe('createFileChangeEventDeduper', () => {
  it('suppresses same-path events until the file metadata changes', () => {
    let isDuplicate = createFileChangeEventDeduper()
    let stats = {
      birthtimeMs: 1,
      ctimeMs: 2,
      ino: 3,
      mtimeMs: 4,
      size: 5,
    }

    assert.equal(isDuplicate('/app/server.ts', stats), false)
    assert.equal(isDuplicate('/app/server.ts', stats), true)
    assert.equal(isDuplicate('/app/other.ts', stats), false)
    assert.equal(isDuplicate('/app/server.ts', { ...stats, mtimeMs: 5 }), false)
    assert.equal(isDuplicate('/app/server.ts', { ...stats, mtimeMs: 5 }), true)
  })

  it('does not suppress events without file metadata', () => {
    let isDuplicate = createFileChangeEventDeduper()

    assert.equal(isDuplicate('/app/server.ts', undefined), false)
    assert.equal(isDuplicate('/app/server.ts', undefined), false)
  })
})

describe('getWatchedDirectoriesForFiles', () => {
  it('maps watched files to shallow parent directories', () => {
    assert.deepEqual(
      getWatchedDirectoriesForFiles(['/app/routes/home.tsx', '/app/routes/about.tsx']),
      new Set(['/app/routes']),
    )
  })
})

describe('getBrowserHmrFileEventsForWatchedFiles', () => {
  it('only forwards events for exact watched files', () => {
    assert.deepEqual(
      getBrowserHmrFileEventsForWatchedFiles({
        changedPaths: ['/app/routes/home.tsx', '/app/routes/ignored.tsx'],
        restartPathEvents: new Map([
          ['/app/routes/about.tsx', 'add'],
          ['/app/routes/ignored.css', 'unlink'],
        ]),
        watchedFiles: new Set(['/app/routes/home.tsx', '/app/routes/about.tsx']),
      }),
      [
        { event: 'change', filePath: '/app/routes/home.tsx' },
        { event: 'add', filePath: '/app/routes/about.tsx' },
      ],
    )
  })

  it('matches Windows watcher paths against normalized browser watched files', () => {
    assert.deepEqual(
      getBrowserHmrFileEventsForWatchedFiles({
        changedPaths: ['d:\\app\\routes\\home.tsx', 'd:\\app\\routes\\ignored.tsx'],
        restartPathEvents: new Map([['d:\\app\\routes\\about.tsx', 'add']]),
        watchedFiles: new Set(['D:/app/routes/home.tsx', 'D:/app/routes/about.tsx']),
      }),
      [
        { event: 'change', filePath: 'd:\\app\\routes\\home.tsx' },
        { event: 'add', filePath: 'd:\\app\\routes\\about.tsx' },
      ],
    )
  })
})

describe('normalizeBrowserHmrFilePath', () => {
  it('normalizes separators and Windows drive letter casing', () => {
    assert.equal(normalizeBrowserHmrFilePath('d:\\app\\routes\\home.tsx'), 'D:/app/routes/home.tsx')
  })
})
