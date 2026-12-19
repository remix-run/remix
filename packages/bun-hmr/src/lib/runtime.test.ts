import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { emitServerReady, installBunHmrRuntime, type RemixBunHmrRuntime } from './runtime.ts'
import { serverHmrEvents, type ServerHmrEvent } from './events.ts'

type TestRuntimeGlobal = typeof globalThis & {
  __remixBunHmr?: RemixBunHmrRuntime
}

describe('installBunHmrRuntime', () => {
  it('creates a browser HMR channel for the process runtime', async () => {
    using installed = installIsolatedRuntime({ browserEventUrl: 'http://127.0.0.1:1234/hmr' })
    let browserHmrChannel = await installed.runtime.createBrowserHmrChannel()

    assert.equal(browserHmrChannel.url, 'http://127.0.0.1:1234/hmr')
  })

  it('throws when browser HMR is disabled for the process runtime', async () => {
    using installed = installIsolatedRuntime()

    await assert.rejects(
      () => installed.runtime.createBrowserHmrChannel(),
      /Browser HMR is disabled for this bun-hmr runtime/,
    )
  })

  it('preserves browser HMR session data across closed channels and ignores writes after close', async (t) => {
    using installed = installIsolatedRuntime({ browserEventUrl: 'http://127.0.0.1:1234/hmr' })
    let sentMessages = mockProcessSend(t)
    let first = await installed.runtime.createBrowserHmrChannel()

    assert.equal(first.sessionData?.get('remix/assets@1:/assets'), undefined)

    let data = { styles: ['/app/styles.css'] }
    first.sessionData?.set('remix/assets@1:/assets', data)
    data.styles.push('/app/mutated.css')
    assert.deepEqual(first.sessionData?.get('remix/assets@1:/assets'), {
      styles: ['/app/styles.css'],
    })

    first.close()
    first.sessionData?.set('remix/assets@1:/assets', { styles: ['/app/ignored.css'] })
    first.sessionData?.delete('remix/assets@1:/assets')

    let second = await installed.runtime.createBrowserHmrChannel()
    try {
      assert.deepEqual(second.sessionData?.get('remix/assets@1:/assets'), {
        styles: ['/app/styles.css'],
      })

      second.sessionData?.delete('remix/assets@1:/assets')
      assert.equal(second.sessionData?.get('remix/assets@1:/assets'), undefined)
    } finally {
      second.close()
    }

    assert.deepEqual(
      sentMessages.filter(
        (message) =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'bun-hmr:child:browser-hmr-session-data-updated',
      ),
      [
        {
          key: 'remix/assets@1:/assets',
          type: 'bun-hmr:child:browser-hmr-session-data-updated',
          value: { styles: ['/app/styles.css'] },
        },
        {
          key: 'remix/assets@1:/assets',
          type: 'bun-hmr:child:browser-hmr-session-data-updated',
        },
      ],
    )
  })

  it('preserves data for repeated hot contexts with the same URL', () => {
    using installed = installIsolatedRuntime()
    let first = installed.runtime.createHotContext('file:///app/server.ts')

    first.data.count = 1

    let second = installed.runtime.createHotContext('file:///app/server.ts')

    assert.equal(second.data.count, 1)
  })

  it('runs dispose callbacks with persistent data', async () => {
    using installed = installIsolatedRuntime()
    let context = installed.runtime.createHotContext('file:///app/dispose.ts')
    let disposedValue: unknown

    context.data.value = 'hello'
    context.dispose((data) => {
      disposedValue = data.value
    })

    await installed.runtime.disposeAll()

    assert.equal(disposedValue, 'hello')
  })

  it('reports repeated watched-file additions and removals only once', async (t) => {
    using installed = installIsolatedRuntime({ browserEventUrl: 'http://127.0.0.1:1234/hmr' })
    let channel = await installed.runtime.createBrowserHmrChannel()
    let messages = mockProcessSend(t)

    try {
      channel.updateWatchedFiles({ add: ['/app/one.ts', '/app/one.ts'], remove: [] })
      channel.updateWatchedFiles({ add: ['/app/one.ts'], remove: [] })
      channel.updateWatchedFiles({ add: [], remove: ['/app/one.ts', '/app/one.ts'] })
      channel.updateWatchedFiles({ add: [], remove: ['/app/one.ts'] })
      let deltas = messages.map((message) => {
        assert.ok(typeof message === 'object' && message !== null && 'delta' in message)
        return message.delta
      })
      assert.deepEqual(deltas, [
        { add: ['/app/one.ts'], remove: [] },
        { add: [], remove: [] },
        { add: [], remove: ['/app/one.ts'] },
        { add: [], remove: [] },
      ])
    } finally {
      channel.close()
    }
  })

  it('awaits dispose callbacks before re-importing and running accept callbacks', async () => {
    using installed = installIsolatedRuntime()
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bun-hmr-runtime-test-'))
    try {
      let modulePath = path.join(tmpDir, 'server-module.mjs')
      let moduleUrl = pathToFileURL(modulePath).href
      let events: string[] = []
      let context = installed.runtime.createHotContext(moduleUrl)

      // The module does not exist until dispose writes it, so update() fails unless dispose is awaited first.
      context.dispose(async () => {
        await fs.writeFile(modulePath, 'export const value = 2\n')
        events.push('dispose')
      })
      context.accept((module) => {
        assert.equal(module.value, 2)
        events.push('accept')
      })

      await installed.runtime.update([
        { url: moduleUrl, timestamp: 123, invalidatedUrls: { [moduleUrl]: 123 } },
      ])

      assert.deepEqual(events, ['dispose', 'accept'])
    } finally {
      await fs.rm(tmpDir, { force: true, recursive: true })
    }
  })

  it('awaits accepted dependency dispose callbacks before dependency accept callbacks', async () => {
    using installed = installIsolatedRuntime()
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bun-hmr-runtime-test-'))
    try {
      let depPath = path.join(tmpDir, 'dep.mjs')
      let parentUrl = pathToFileURL(path.join(tmpDir, 'parent.mjs')).href
      let depUrl = pathToFileURL(depPath).href
      let events: string[] = []
      let depContext = installed.runtime.createHotContext(depUrl)
      let parentContext = installed.runtime.createHotContext(parentUrl)

      depContext.dispose(async (data) => {
        await fs.writeFile(depPath, 'export const value = 1\n')
        data.disposed = true
        events.push('dep dispose')
      })
      parentContext.dispose(() => {
        events.push('parent dispose')
      })
      parentContext.accept('./dep.mjs', (module) => {
        assert.equal(module.value, 1)
        assert.equal(depContext.data.disposed, true)
        events.push('parent accept dep')
      })

      await installed.runtime.update([
        { url: parentUrl, timestamp: 123, acceptedUrl: depUrl, invalidatedUrls: { [depUrl]: 123 } },
      ])

      assert.deepEqual(events, ['dep dispose', 'parent accept dep'])
    } finally {
      await fs.rm(tmpDir, { force: true, recursive: true })
    }
  })

  it('delivers updated modules at their declared index for array dependency accepts', async () => {
    using installed = installIsolatedRuntime()
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bun-hmr-runtime-test-'))
    try {
      let secondPath = path.join(tmpDir, 'second.mjs')
      await fs.writeFile(secondPath, 'export const label = "second"\n')
      let parentUrl = pathToFileURL(path.join(tmpDir, 'parent.mjs')).href
      let secondUrl = pathToFileURL(secondPath).href
      let received: Array<unknown> | undefined

      let parentContext = installed.runtime.createHotContext(parentUrl)
      parentContext.accept(['./first.mjs', './second.mjs'], (modules) => {
        received = modules.map((module) => module?.label)
      })

      await installed.runtime.update([
        {
          url: parentUrl,
          timestamp: 456,
          acceptedUrl: secondUrl,
          invalidatedUrls: { [secondUrl]: 456 },
        },
      ])

      assert.deepEqual(received, [undefined, 'second'])
    } finally {
      await fs.rm(tmpDir, { force: true, recursive: true })
    }
  })

  it('awaits each dependency accept handler on the same module', { timeout: 5_000 }, async () => {
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bun-hmr-runtime-test-'))
    let firstStarted = Promise.withResolvers<void>()
    let releaseFirst = Promise.withResolvers<void>()
    try {
      let dependencyPath = path.join(tmpDir, 'dependency.mjs')
      await fs.writeFile(dependencyPath, 'export const value = 1')
      let module = await import(pathToFileURL(dependencyPath).href)
      using installed = installIsolatedRuntime({ importModule: async () => module })
      let parentUrl = pathToFileURL(path.join(tmpDir, 'parent.mjs')).href
      let firstUrl = pathToFileURL(path.join(tmpDir, 'first.mjs')).href
      let secondUrl = pathToFileURL(path.join(tmpDir, 'second.mjs')).href
      let context = installed.runtime.createHotContext(parentUrl)
      let events: string[] = []
      context.accept('./first.mjs', async () => {
        events.push('first start')
        firstStarted.resolve()
        await releaseFirst.promise
        events.push('first end')
      })
      context.accept('./second.mjs', () => {
        events.push('second')
      })

      let update = installed.runtime.update([
        {
          url: parentUrl,
          timestamp: 123,
          acceptedUrl: firstUrl,
          invalidatedUrls: { [firstUrl]: 123 },
        },
        {
          url: parentUrl,
          timestamp: 123,
          acceptedUrl: secondUrl,
          invalidatedUrls: { [secondUrl]: 123 },
        },
      ])
      await firstStarted.promise
      releaseFirst.resolve()
      await update
      assert.deepEqual(events, ['first start', 'first end', 'second'])
    } finally {
      releaseFirst.resolve()
      await fs.rm(tmpDir, { force: true, recursive: true })
    }
  })

  it('emits server update events after successful hot updates', async () => {
    using installed = installIsolatedRuntime()
    let tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bun-hmr-runtime-test-'))
    let unsubscribe: (() => void) | undefined
    try {
      let modulePath = path.join(tmpDir, 'server-module.mjs')
      await fs.writeFile(modulePath, 'export const value = 1\n')
      let moduleUrl = pathToFileURL(modulePath).href
      let eventPromise = new Promise<ServerHmrEvent>((resolve) => {
        unsubscribe = serverHmrEvents.subscribe(resolve)
      })

      installed.runtime.createHotContext(moduleUrl).accept()
      await installed.runtime.update([
        { url: moduleUrl, timestamp: 123, invalidatedUrls: { [moduleUrl]: 123 } },
      ])

      assert.deepEqual(await eventPromise, {
        filePath: modulePath,
        timestamp: 123,
        type: 'update',
        url: moduleUrl,
      })
    } finally {
      unsubscribe?.()
      await fs.rm(tmpDir, { force: true, recursive: true })
    }
  })

  it('emits server restart events when a hot context invalidates', async (t) => {
    using installed = installIsolatedRuntime()
    t.useFakeTimers({ now: 1_000 })
    let warn = t.mock.method(console, 'warn', () => {})
    let sentMessages = mockProcessSend(t)
    let eventPromise = new Promise<ServerHmrEvent>((resolve) => {
      let unsubscribe = serverHmrEvents.subscribe((event) => {
        unsubscribe()
        resolve(event)
      })
    })
    let context = installed.runtime.createHotContext('file:///app/server.ts')

    context.invalidate('server graph restart')

    assert.deepEqual(await eventPromise, {
      reason: 'server graph restart',
      timestamp: 1_000,
      type: 'restart',
    })
    assert.deepEqual(sentMessages, [
      {
        message: 'server graph restart',
        type: 'bun-hmr:child:restart-requested',
      },
    ])
    assert.equal(warn.mock.calls.length, 1)
    assert.deepEqual(warn.mock.calls[0].arguments, ['server graph restart'])
  })
})

describe('emitServerReady', () => {
  it('does nothing outside the HMR runtime', (t) => {
    let runtimeGlobal = globalThis as TestRuntimeGlobal
    let originalRuntime = runtimeGlobal.__remixBunHmr
    let sentMessages = mockProcessSend(t)

    try {
      delete runtimeGlobal.__remixBunHmr
      emitServerReady()
    } finally {
      runtimeGlobal.__remixBunHmr = originalRuntime
    }

    assert.deepEqual(sentMessages, [])
  })
})

function installIsolatedRuntime(
  options?: Parameters<typeof installBunHmrRuntime>[0],
): Disposable & {
  runtime: RemixBunHmrRuntime
} {
  let runtimeGlobal = globalThis as TestRuntimeGlobal
  let originalRuntime = runtimeGlobal.__remixBunHmr
  let existingListeners = new Set(process.rawListeners('message'))

  delete runtimeGlobal.__remixBunHmr
  let runtime = installBunHmrRuntime(options)

  return {
    runtime,
    [Symbol.dispose]() {
      for (let listener of process.rawListeners('message')) {
        if (!existingListeners.has(listener)) {
          process.off('message', listener as (...args: unknown[]) => void)
        }
      }
      if (originalRuntime === undefined) {
        delete runtimeGlobal.__remixBunHmr
      } else {
        runtimeGlobal.__remixBunHmr = originalRuntime
      }
    },
  }
}

function mockProcessSend(t: {
  after(fn: () => void): void
  mock: {
    fn<fn extends (...args: never[]) => unknown>(implementation: fn): fn
    method: (
      object: object,
      methodName: string,
      implementation?: (...args: never[]) => unknown,
    ) => unknown
  }
}): unknown[] {
  let sentMessages: unknown[] = []
  let implementation = (message: unknown) => {
    sentMessages.push(message)
    return true
  }

  if (typeof process.send === 'function') {
    t.mock.method(process, 'send', implementation)
  } else {
    let descriptor = Object.getOwnPropertyDescriptor(process, 'send')
    Object.defineProperty(process, 'send', {
      configurable: true,
      value: t.mock.fn(implementation),
      writable: true,
    })
    t.after(() => {
      if (descriptor === undefined) {
        delete (process as { send?: unknown }).send
      } else {
        Object.defineProperty(process, 'send', descriptor)
      }
    })
  }

  return sentMessages
}
