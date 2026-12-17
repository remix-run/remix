import * as path from 'node:path'
import { get, type IncomingMessage } from 'node:http'
import { pathToFileURL } from 'node:url'

import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  buildChildProcessEnv,
  buildChildProcessArgs,
  createBrowserHmrEventChannel,
  createBrowserHmrFetchChannel,
  createFileChangeEventDeduper,
  getBrowserHmrFileEventsForWatchedFiles,
  getWatchedDirectoriesForFiles,
  normalizeBrowserHmrFilePath,
  resolveChokidarWatchOptions,
} from './runner.ts'

describe('createBrowserHmrEventChannel', () => {
  it('sends comments every 30 seconds while preserving update delivery', async (t) => {
    let timers = t.useFakeTimers()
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
  })

  it('cancels a recovery readiness wait when its browser disconnects', async () => {
    let disconnected = Promise.withResolvers<void>()
    let channel = await createBrowserHmrEventChannel(
      {},
      (signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              disconnected.resolve()
              resolve(false)
            },
            { once: true },
          )
        }),
    )
    let response = await connectEventStream(channel.url + '?recovery')
    let frames = readEventFrames(response)
    try {
      assert.equal((await frames.next()).value, ': connected')
      response.destroy()
      await disconnected.promise
    } finally {
      response.destroy()
      await channel.close()
    }
  })

  it('clears a disconnected client timer without affecting other clients', async (t) => {
    let timers = t.useFakeTimers()
    let setInterval = t.mock.method(globalThis, 'setInterval')
    let clearInterval = t.mock.method(globalThis, 'clearInterval')
    let channel = await createBrowserHmrEventChannel({})
    let first = await connectEventStream(channel.url)
    let second = await connectEventStream(channel.url)
    let firstFrames = readEventFrames(first)
    let secondFrames = readEventFrames(second)

    try {
      assert.equal((await firstFrames.next()).value, ': connected')
      assert.equal((await secondFrames.next()).value, ': connected')
      let firstTimer = setInterval.mock.calls[0].result
      let secondTimer = setInterval.mock.calls[1].result
      assert.ok(firstTimer)
      assert.ok(secondTimer)
      assert.equal(firstTimer.hasRef(), false)
      assert.equal(secondTimer.hasRef(), false)

      first.destroy()
      await t.waitFor(() => {
        assert.equal(clearInterval.mock.calls.length, 1)
      })
      assert.equal(clearInterval.mock.calls[0].arguments[0], firstTimer)

      timers.advance(30_000)
      assert.equal((await secondFrames.next()).value, ': heartbeat')
    } finally {
      first.destroy()
      second.destroy()
      await channel.close()
    }
  })

  it('clears client timers and ends streams when the channel closes', async (t) => {
    let timers = t.useFakeTimers()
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
  })

  it('advertises publicUrl when configured', async () => {
    let channel = await createBrowserHmrEventChannel({
      port: 0,
      publicUrl: '/hmr',
    })

    try {
      assert.equal(channel.url, '/hmr')
    } finally {
      await channel.close()
    }
  })
})

describe('createBrowserHmrFetchChannel', () => {
  it('returns null for non-matching paths and non-GET requests', () => {
    let channel = createBrowserHmrFetchChannel({ pathname: '/__hmr' })

    try {
      assert.equal(channel.url, '/__hmr')
      assert.equal(channel.fetch(new Request('https://remix.run/')), null)
      assert.equal(channel.fetch(new Request('https://remix.run/hmr')), null)
      assert.equal(channel.fetch(new Request('https://remix.run/__hmr', { method: 'POST' })), null)
      assert.equal(channel.fetch(new Request('https://remix.run/__hmr', { method: 'HEAD' })), null)
    } finally {
      channel.close()
    }
  })

  it('sends comments every 30 seconds while preserving update delivery', async (t) => {
    let timers = t.useFakeTimers()
    let channel = createBrowserHmrFetchChannel()
    assert.equal(channel.url, '/__remix_hmr')
    let response = channel.fetch(new Request('https://remix.run/__remix_hmr'))
    assert.ok(response)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Type'), 'text/event-stream; charset=utf-8')
    assert.equal(response.headers.get('Cache-Control'), 'no-cache')
    assert.equal(response.headers.get('X-Accel-Buffering'), 'no')

    let frames = readResponseEventFrames(response)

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
      await frames.return(undefined)
      channel.close()
    }
  })

  it('clears a disconnected client timer on cancel or abort without affecting other clients', async (t) => {
    let timers = t.useFakeTimers()
    let setInterval = t.mock.method(globalThis, 'setInterval')
    let clearInterval = t.mock.method(globalThis, 'clearInterval')
    let channel = createBrowserHmrFetchChannel()
    let abortController = new AbortController()
    let first = channel.fetch(
      new Request('https://remix.run/__remix_hmr', { signal: abortController.signal }),
    )
    let second = channel.fetch(new Request('https://remix.run/__remix_hmr'))
    let third = channel.fetch(new Request('https://remix.run/__remix_hmr'))
    assert.ok(first)
    assert.ok(second)
    assert.ok(third)

    let firstFrames = readResponseEventFrames(first)
    let secondFrames = readResponseEventFrames(second)
    let thirdFrames = readResponseEventFrames(third)

    try {
      assert.equal((await firstFrames.next()).value, ': connected')
      assert.equal((await secondFrames.next()).value, ': connected')
      assert.equal((await thirdFrames.next()).value, ': connected')
      let firstTimer = setInterval.mock.calls[0].result
      let secondTimer = setInterval.mock.calls[1].result
      let thirdTimer = setInterval.mock.calls[2].result
      assert.ok(firstTimer)
      assert.ok(secondTimer)
      assert.ok(thirdTimer)
      assert.equal(firstTimer.hasRef(), false)
      assert.equal(secondTimer.hasRef(), false)
      assert.equal(thirdTimer.hasRef(), false)

      abortController.abort()
      assert.deepEqual(await firstFrames.next(), { value: undefined, done: true })
      assert.equal(clearInterval.mock.calls.length, 1)
      assert.equal(clearInterval.mock.calls[0].arguments[0], firstTimer)

      await secondFrames.return(undefined)
      assert.equal(clearInterval.mock.calls.length, 2)
      assert.equal(clearInterval.mock.calls[1].arguments[0], secondTimer)

      timers.advance(30_000)
      assert.equal((await thirdFrames.next()).value, ': heartbeat')
    } finally {
      await firstFrames.return(undefined)
      await secondFrames.return(undefined)
      await thirdFrames.return(undefined)
      channel.close()
    }
  })

  it('clears client timers and closes streams when the channel closes', async (t) => {
    let timers = t.useFakeTimers()
    let setInterval = t.mock.method(globalThis, 'setInterval')
    let clearInterval = t.mock.method(globalThis, 'clearInterval')
    let channel = createBrowserHmrFetchChannel()
    let response = channel.fetch(new Request('https://remix.run/__remix_hmr'))
    assert.ok(response)
    let frames = readResponseEventFrames(response)

    try {
      assert.equal((await frames.next()).value, ': connected')
      let heartbeat = setInterval.mock.calls[0].result
      assert.ok(heartbeat)

      channel.close()
      assert.ok(clearInterval.mock.calls.some((call) => call.arguments[0] === heartbeat))
      timers.advance(60_000)
      assert.deepEqual(await frames.next(), { value: undefined, done: true })

      let postClose = channel.fetch(new Request('https://remix.run/__remix_hmr'))
      assert.ok(postClose)
      assert.equal(postClose.status, 204)
      assert.equal(postClose.body, null)
    } finally {
      await frames.return(undefined)
      channel.close()
    }
  })

  it('advertises publicUrl when configured', () => {
    let channel = createBrowserHmrFetchChannel({
      pathname: '/hmr',
      publicUrl: '/app/hmr',
    })

    try {
      assert.equal(channel.url, '/app/hmr')
      assert.ok(channel.fetch(new Request('https://remix.run/hmr')))
      assert.equal(channel.fetch(new Request('https://remix.run/app/hmr')), null)
    } finally {
      channel.close()
    }
  })

  it('emits server:ready for recovery clients and cancels readiness waits on disconnect', async () => {
    let ready = Promise.withResolvers<boolean>()
    let disconnected = Promise.withResolvers<void>()
    let callCount = 0
    let channel = createBrowserHmrFetchChannel({}, (signal) => {
      callCount += 1
      if (callCount === 1) return ready.promise
      return new Promise((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            disconnected.resolve()
            resolve(false)
          },
          { once: true },
        )
      })
    })

    let normal = channel.fetch(new Request('https://remix.run/__remix_hmr'))
    let recovering = channel.fetch(new Request('https://remix.run/__remix_hmr?recovery='))
    let abortController = new AbortController()
    let disconnecting = channel.fetch(
      new Request('https://remix.run/__remix_hmr?recovery=', { signal: abortController.signal }),
    )
    assert.ok(normal)
    assert.ok(recovering)
    assert.ok(disconnecting)

    let normalFrames = readResponseEventFrames(normal)
    let recoveringFrames = readResponseEventFrames(recovering)
    let disconnectingFrames = readResponseEventFrames(disconnecting)

    try {
      assert.equal((await normalFrames.next()).value, ': connected')
      assert.equal((await recoveringFrames.next()).value, ': connected')
      assert.equal((await disconnectingFrames.next()).value, ': connected')
      assert.equal(callCount, 2)

      abortController.abort()
      await disconnected.promise

      ready.resolve(true)
      assert.equal((await recoveringFrames.next()).value, 'data: {"type":"server:ready"}')
    } finally {
      await normalFrames.return(undefined)
      await recoveringFrames.return(undefined)
      await disconnectingFrames.return(undefined)
      channel.close()
    }
  })
})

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

async function* readResponseEventFrames(response: Response): AsyncGenerator<string> {
  assert.ok(response.body)
  let reader = response.body.getReader()
  let decoder = new TextDecoder()
  let buffer = ''

  try {
    while (true) {
      let { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let end: number
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        yield buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
      }
    }
  } finally {
    await reader.cancel()
  }
}

describe('buildChildProcessArgs', () => {
  it('preloads the node-hmr register hook after explicit child node options', () => {
    let entryPath = path.resolve('app/server.ts')
    let registerPath = path.resolve('app/register.ts')

    let args = buildChildProcessArgs({
      browserEventUrl: 'http://127.0.0.1:1234/hmr',
      entry: entryPath,
      entryArgs: ['--debug'],
      nodeArgs: ['--import', 'remix/node-tsx', '--enable-source-maps'],
      registerPath,
      rootPath: path.resolve('app'),
    })

    let registerUrl = pathToFileURL(registerPath)
    registerUrl.searchParams.set('browserEventUrl', 'http://127.0.0.1:1234/hmr')
    registerUrl.searchParams.set('rootPath', path.resolve('app'))

    assert.deepEqual(args, [
      '--import',
      'remix/node-tsx',
      '--enable-source-maps',
      '--conditions=node-hmr',
      '--import',
      registerUrl.href,
      entryPath,
      '--debug',
    ])
  })

  it('adds the node-hmr condition alongside explicit child conditions', () => {
    let entryPath = path.resolve('app/server.ts')
    let registerPath = path.resolve('app/register.ts')

    let args = buildChildProcessArgs({
      entry: entryPath,
      entryArgs: [],
      nodeArgs: ['--conditions=custom', '--conditions', 'react-server'],
      registerPath,
    })

    assert.deepEqual(args, [
      '--conditions=custom',
      '--conditions',
      'react-server',
      '--conditions=node-hmr',
      '--import',
      pathToFileURL(registerPath).href,
      entryPath,
    ])
  })

  it('omits the browser HMR URL when the browser HMR channel is disabled', () => {
    let registerPath = path.resolve('app/register.ts')
    let args = buildChildProcessArgs({
      entry: 'server.ts',
      entryArgs: [],
      nodeArgs: [],
      registerPath,
      rootPath: path.resolve('app'),
    })

    let registerUrl = pathToFileURL(registerPath)
    registerUrl.searchParams.set('rootPath', path.resolve('app'))

    assert.deepEqual(args, ['--conditions=node-hmr', '--import', registerUrl.href, 'server.ts'])
  })
})

describe('buildChildProcessEnv', () => {
  it('marks the child process as running inside node-hmr', () => {
    assert.deepEqual(buildChildProcessEnv({ NODE_ENV: 'development', REMIX_NODE_HMR: '0' }), {
      NODE_ENV: 'development',
      REMIX_NODE_HMR: '1',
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
      usePolling: process.platform === 'win32',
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
