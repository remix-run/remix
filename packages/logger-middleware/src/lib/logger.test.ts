import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRouter } from '@remix-run/fetch-router'
import { route } from '@remix-run/fetch-router/routes'
import { createStyles } from '@remix-run/terminal'

import { Logger, logger } from './logger.ts'

const styles = createStyles({ colors: true, env: {} })

describe('logger', () => {
  it('provides the configured logger on request context', async () => {
    let messages: string[] = []
    let router = createRouter({
      middleware: [
        logger({
          colors: false,
          format: 'access',
          log: (message) => messages.push(message),
        }),
      ],
    })

    router.get('/', (context) => {
      context.logger('direct')
      context.get(Logger)('keyed')
      return new Response('Home')
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')
    assert.deepEqual(messages, ['direct', 'keyed', 'access'])
  })

  it('logs the default format to console.log when no log function is provided', async (t) => {
    let now = new Date(2025, 8, 23, 11, 34, 12)
    t.useFakeTimers({ now })

    let consoleLog = t.mock.method(console, 'log', () => {})
    let routes = route({ home: '/' })
    let router = createRouter({
      middleware: [logger({ colors: false })],
    })

    router.map(routes.home, (context) => {
      assert.equal(context.logger, console.log)
      assert.equal(context.get(Logger), console.log)
      return new Response('Home', {
        headers: {
          'Content-Length': '4',
          'Content-Type': 'text/plain',
        },
      })
    })

    let response = await router.fetch('https://remix.run/')

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Home')
    assert.equal(consoleLog.mock.callCount(), 1)
    assert.equal(
      consoleLog.mock.calls[0].arguments[0],
      `[23/Sep/2025:11:34:12 ${formatTimezoneOffset(now)}] GET / 200 4`,
    )
  })

  it('formats all supported tokens and falls back to "-" for missing headers and unknown tokens', async (t) => {
    let timers = t.useFakeTimers({ now: new Date('2025-09-23T18:34:12.345Z') })

    let { message } = await logRequest({
      url: 'https://example.com:8443/posts?sort=asc',
      loggerOptions: {
        colors: false,
        format:
          '%dateISO|%duration|%contentLength|%contentType|%host|%hostname|%method|%path|%pathname|%port|%protocol|%query|%referer|%search|%status|%statusText|%url|%userAgent|%unknown',
      },
      requestInit: {
        method: 'POST',
        headers: {
          Referer: 'https://remix.run/',
          'User-Agent': 'RemixTest/1.0',
        },
      },
      handler: () => {
        timers.advance(42)
        return new Response('Hello', {
          status: 201,
          statusText: 'Created',
          headers: {
            'Content-Length': '5',
            'Content-Type': 'text/plain',
          },
        })
      },
    })

    assert.equal(
      message,
      [
        '2025-09-23T18:34:12.345Z',
        '42',
        '5',
        'text/plain',
        'example.com:8443',
        'example.com',
        'POST',
        '/posts?sort=asc',
        '/posts',
        '8443',
        'https:',
        '?sort=asc',
        'https://remix.run/',
        '?sort=asc',
        '201',
        'Created',
        'https://example.com:8443/posts?sort=asc',
        'RemixTest/1.0',
        '-',
      ].join('|'),
    )

    let missing = await logRequest({
      loggerOptions: {
        colors: false,
        format: '%contentLength %contentType %referer %userAgent %unknown',
      },
      response: new Response(null, { status: 204 }),
    })

    assert.equal(missing.message, '- - - - -')
  })

  it('does not log when the downstream handler throws', async () => {
    let messages: string[] = []
    let router = createRouter({
      middleware: [
        logger({
          colors: false,
          log: (message) => messages.push(message),
        }),
      ],
    })

    router.get('/', () => {
      throw new Error('boom')
    })

    await assert.rejects(() => router.fetch('https://remix.run/'), {
      name: 'Error',
      message: 'boom',
    })
    assert.deepEqual(messages, [])
  })

  it('colorizes methods and statuses by severity', async () => {
    let format = '%method %status'
    let loggerOptions = { colors: true, format }

    let get200 = await logRequest({
      loggerOptions,
      requestInit: { method: 'GET' },
      response: new Response('OK', { status: 200 }),
    })
    assert.equal(get200.message, `${styles.green('GET')} ${styles.green('200')}`)

    let head302 = await logRequest({
      loggerOptions,
      requestInit: { method: 'HEAD' },
      response: new Response(null, { status: 302 }),
    })
    assert.equal(head302.message, `${styles.green('HEAD')} ${styles.cyan('302')}`)

    let post404 = await logRequest({
      loggerOptions,
      requestInit: { method: 'POST' },
      response: new Response('Nope', { status: 404 }),
    })
    assert.equal(post404.message, `${styles.cyan('POST')} ${styles.yellow('404')}`)

    let put500 = await logRequest({
      loggerOptions,
      requestInit: { method: 'PUT' },
      response: new Response('Err', { status: 500 }),
    })
    assert.equal(put500.message, `${styles.yellow('PUT')} ${styles.red('500')}`)

    let patch200 = await logRequest({
      loggerOptions,
      requestInit: { method: 'PATCH' },
      response: new Response('OK', { status: 200 }),
    })
    assert.equal(patch200.message, `${styles.yellow('PATCH')} ${styles.green('200')}`)

    let delete200 = await logRequest({
      loggerOptions,
      requestInit: { method: 'DELETE' },
      response: new Response('OK', { status: 200 }),
    })
    assert.equal(delete200.message, `${styles.red('DELETE')} ${styles.green('200')}`)

    let options204 = await logRequest({
      loggerOptions,
      requestInit: { method: 'OPTIONS' },
      response: new Response(null, { status: 204 }),
    })
    assert.equal(options204.message, `${styles.magenta('OPTIONS')} ${styles.green('204')}`)
  })

  it('colorizes durations by threshold', async (t) => {
    let timers = t.useFakeTimers({ now: 0 })
    let loggerOptions = { colors: true, format: '%duration' }

    let fast = await logRequest({
      loggerOptions,
      handler: () => {
        timers.advance(99)
        return new Response('OK')
      },
    })
    assert.equal(fast.message, styles.green('99'))

    let slow = await logRequest({
      loggerOptions,
      handler: () => {
        timers.advance(100)
        return new Response('OK')
      },
    })
    assert.equal(slow.message, styles.yellow('100'))

    let slower = await logRequest({
      loggerOptions,
      handler: () => {
        timers.advance(500)
        return new Response('OK')
      },
    })
    assert.equal(slower.message, styles.magenta('500'))

    let verySlow = await logRequest({
      loggerOptions,
      handler: () => {
        timers.advance(1000)
        return new Response('OK')
      },
    })
    assert.equal(verySlow.message, styles.red('1000'))
  })

  it('colorizes content lengths by size and leaves missing, small, or invalid values uncolored', async () => {
    let loggerOptions = { colors: true, format: '%contentLength' }

    let missing = await logRequest({
      loggerOptions,
      response: new Response('Home'),
    })
    assert.equal(missing.message, '-')

    let small = await logRequest({
      loggerOptions,
      response: new Response('Home', { headers: { 'Content-Length': '1023' } }),
    })
    assert.equal(small.message, '1023')

    let medium = await logRequest({
      loggerOptions,
      response: new Response('Home', { headers: { 'Content-Length': '1024' } }),
    })
    assert.equal(medium.message, styles.cyan('1024'))

    let large = await logRequest({
      loggerOptions,
      response: new Response('Home', { headers: { 'Content-Length': '102400' } }),
    })
    assert.equal(large.message, styles.yellow('102400'))

    let huge = await logRequest({
      loggerOptions,
      response: new Response('Home', { headers: { 'Content-Length': '1048576' } }),
    })
    assert.equal(huge.message, styles.red('1048576'))

    let invalid = await logRequest({
      loggerOptions,
      response: new Response('Home', { headers: { 'Content-Length': 'bad' } }),
    })
    assert.equal(invalid.message, 'bad')

    let negative = await logRequest({
      loggerOptions,
      response: new Response('Home', { headers: { 'Content-Length': '-1' } }),
    })
    assert.equal(negative.message, '-1')

    let float = await logRequest({
      loggerOptions,
      response: new Response('Home', { headers: { 'Content-Length': '1.5' } }),
    })
    assert.equal(float.message, '1.5')
  })

  it('controls colorization via colors option and terminal environment defaults', async () => {
    let defaultEnv = {
      NO_COLOR: undefined,
      FORCE_COLOR: undefined,
      CI: undefined,
      TERM: undefined,
    }
    let responseHeaders = { 'Content-Length': '2048' }
    let format = '%method %status %contentLength'

    await withEnv(defaultEnv, async () => {
      await withTTY(true, async () => {
        let enabledInTTY = await logRequest({
          loggerOptions: { format },
          response: new Response('Home', { headers: responseHeaders }),
        })
        assert.equal(
          enabledInTTY.message,
          `${styles.green('GET')} ${styles.green('200')} ${styles.cyan('2048')}`,
        )

        let optedOutInTTY = await logRequest({
          loggerOptions: { colors: false, format },
          response: new Response('Home', { headers: responseHeaders }),
        })
        assert.equal(optedOutInTTY.message, 'GET 200 2048')

        await withEnv({ NO_COLOR: '1' }, async () => {
          let disabledByNoColor = await logRequest({
            loggerOptions: { format },
            response: new Response('Home', { headers: responseHeaders }),
          })
          assert.equal(disabledByNoColor.message, 'GET 200 2048')

          let forcedOnOverNoColor = await logRequest({
            loggerOptions: { colors: true, format },
            response: new Response('Home', { headers: responseHeaders }),
          })
          assert.equal(
            forcedOnOverNoColor.message,
            `${styles.green('GET')} ${styles.green('200')} ${styles.cyan('2048')}`,
          )
        })
      })

      await withTTY(false, async () => {
        let disabledOutsideTTY = await logRequest({
          loggerOptions: { format },
          response: new Response('Home', { headers: responseHeaders }),
        })
        assert.equal(disabledOutsideTTY.message, 'GET 200 2048')
      })
    })
  })
})

async function logRequest({
  url = 'https://remix.run/',
  loggerOptions = {},
  requestInit,
  response = new Response('Home'),
  handler,
}: {
  url?: string
  loggerOptions?: Parameters<typeof logger>[0]
  requestInit?: RequestInit
  response?: Response
  handler?: () => Response | Promise<Response>
}): Promise<{ message: string; response: Response }> {
  let pathname = new URL(url).pathname
  let routes = route({
    target: pathname,
  })

  let messages: string[] = []

  let router = createRouter({
    middleware: [
      logger({
        ...loggerOptions,
        log: (message) => messages.push(message),
      }),
    ],
  })

  router.map(routes.target, () => (handler ? handler() : response))

  let result = await router.fetch(url, requestInit)

  assert.equal(messages.length, 1)

  return {
    message: messages[0],
    response: result,
  }
}

function formatTimezoneOffset(date: Date): string {
  let timezoneOffset = date.getTimezoneOffset()
  let sign = timezoneOffset <= 0 ? '+' : '-'
  let hours = String(Math.floor(Math.abs(timezoneOffset) / 60)).padStart(2, '0')
  let minutes = String(Math.abs(timezoneOffset) % 60).padStart(2, '0')
  return `${sign}${hours}${minutes}`
}

async function withEnv<result>(
  overrides: Record<string, string | undefined>,
  callback: () => Promise<result>,
): Promise<result> {
  let previous = Object.entries(overrides).map(([name, value]) => ({
    name,
    hadValue: Object.hasOwn(process.env, name),
    value: process.env[name],
    nextValue: value,
  }))

  for (let entry of previous) {
    if (entry.nextValue === undefined) {
      delete process.env[entry.name]
    } else {
      process.env[entry.name] = entry.nextValue
    }
  }

  try {
    return await callback()
  } finally {
    for (let entry of previous) {
      if (entry.hadValue) {
        process.env[entry.name] = entry.value
      } else {
        delete process.env[entry.name]
      }
    }
  }
}

async function withTTY<result>(value: boolean, callback: () => Promise<result>): Promise<result> {
  let descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
  Object.defineProperty(process.stdout, 'isTTY', {
    configurable: true,
    value,
  })

  try {
    return await callback()
  } finally {
    if (descriptor) {
      Object.defineProperty(process.stdout, 'isTTY', descriptor)
    } else {
      Reflect.deleteProperty(process.stdout, 'isTTY')
    }
  }
}
