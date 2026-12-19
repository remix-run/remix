import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { runMiddleware } from './middleware.ts'
import type { NextFunction } from './middleware.ts'
import { RequestContext } from './request-context.ts'

function createContext(input: string | Request, params: Record<string, any> = {}): RequestContext {
  let context =
    input instanceof Request ? new RequestContext(input) : new RequestContext(new Request(input))
  context.params = params
  return context
}

describe('runMiddleware', () => {
  it('runs the handler directly when middleware is empty', async () => {
    let context = createContext('https://remix.run')
    let handler = () => new Response('From handler')

    let response = await runMiddleware([], context, handler)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'From handler')
  })

  it('runs middleware in onion order and allows modifying the downstream response', async () => {
    let requestLog: string[] = []

    let middleware = [
      async (_: RequestContext, next: NextFunction) => {
        requestLog.push('one:before')
        let response = await next()
        requestLog.push('one:after')
        response.headers.set('X-One', '1')
        return response
      },
      async (_: RequestContext, next: NextFunction) => {
        requestLog.push('two:before')
        let response = await next()
        requestLog.push('two:after')
        response.headers.set('X-Two', '2')
        return response
      },
    ]
    let context = createContext('https://remix.run')
    let handler = () => {
      requestLog.push('handler')
      return new Response('Hello, world!')
    }

    let response = await runMiddleware(middleware, context, handler)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Hello, world!')
    assert.equal(response.headers.get('X-One'), '1')
    assert.equal(response.headers.get('X-Two'), '2')
    assert.deepEqual(requestLog, ['one:before', 'two:before', 'handler', 'two:after', 'one:after'])
  })

  it('short-circuits the chain when a middleware returns a response', async () => {
    let requestLog: string[] = []

    let middleware = [
      () => {
        requestLog.push('one')
        return new Response('Hello, middleware!')
      },
      (_: RequestContext, next: NextFunction) => {
        requestLog.push('two') // we never get here
        return next()
      },
    ]
    let context = createContext('https://remix.run')
    let handler = () => {
      requestLog.push('handler')
      return new Response('Hello, world!')
    }

    let response = await runMiddleware(middleware, context, handler)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Hello, middleware!')
    assert.deepEqual(requestLog, ['one'])
  })

  it('uses the downstream response when async middleware calls next() without returning', async () => {
    let requestLog: string[] = []

    let middleware = [
      async (_: RequestContext, next: NextFunction) => {
        requestLog.push('one')
        await next()
      },
      async (_: RequestContext, next: NextFunction) => {
        requestLog.push('two')
        await next()
      },
    ] as any
    let context = createContext('https://remix.run')
    let handler = () => new Response('Hello, world!')

    let response = await runMiddleware(middleware, context, handler)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Hello, world!')
    assert.deepEqual(requestLog, ['one', 'two'])
  })

  it('uses the downstream response when sync middleware calls next() without returning', async () => {
    let requestLog: string[] = []

    let middleware = [
      (_: RequestContext, next: NextFunction) => {
        requestLog.push('one')
        void next()
      },
    ] as any
    let context = createContext('https://remix.run')
    let handler = () => new Response('Downstream')

    let response = await runMiddleware(middleware, context, handler)

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Downstream')
    assert.deepEqual(requestLog, ['one'])
  })

  it('rejects when a sync middleware neither returns a response nor calls next()', async () => {
    let middleware = [
      () => {
        // no response, no next()
      },
    ] as any
    let context = createContext('https://remix.run')
    let handler = () => new Response('Hello, world!')

    await assert.rejects(async () => {
      await runMiddleware(middleware, context, handler)
    }, new Error('Middleware must return a Response or call next()'))
  })

  it('rejects when an async middleware neither returns a response nor calls next()', async () => {
    let middleware = [
      async () => {
        await Promise.resolve()
      },
    ] as any
    let context = createContext('https://remix.run')
    let handler = () => new Response('Hello, world!')

    await assert.rejects(async () => {
      await runMiddleware(middleware, context, handler)
    }, new Error('Middleware must return a Response or call next()'))
  })

  it('rejects when a middleware calls next() multiple times', async () => {
    let middleware = [
      async (_: RequestContext, next: NextFunction) => {
        await next()
        await next() // error
      },
    ] as any
    let context = createContext('https://remix.run')
    let handler = () => new Response('Hello, world!')

    await assert.rejects(async () => {
      await runMiddleware(middleware, context, handler)
    }, new Error('next() called multiple times'))
  })

  it('rejects when a handler throws an error', async () => {
    let middleware = [(_: RequestContext, next: NextFunction) => next()]
    let context = createContext('https://remix.run')
    let handler = () => {
      throw new Error('Handler error!')
    }

    await assert.rejects(async () => {
      await runMiddleware(middleware, context, handler)
    }, new Error('Handler error!'))
  })

  it('rejects when a middleware throws an error', async () => {
    let middleware = [
      () => {
        throw new Error('Middleware error!')
      },
    ]
    let context = createContext('https://remix.run')
    let handler = () => new Response('Hello, world!')

    await assert.rejects(async () => {
      await runMiddleware(middleware, context, handler)
    }, new Error('Middleware error!'))
  })

  it('does not leak an unhandled rejection when middleware calls next() and short-circuits', async () => {
    let middleware = [
      (_: RequestContext, next: NextFunction) => {
        void next()
        return new Response('Short-circuit')
      },
    ]
    let context = createContext('https://remix.run')
    let handler = () => {
      throw new Error('Downstream boom')
    }

    let response = await runMiddleware(middleware, context, handler)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Short-circuit')
  })

  it('does not leak an unhandled rejection when async middleware calls next() and returns another response after awaiting', async () => {
    let middleware = [
      async (_: RequestContext, next: NextFunction) => {
        void next()
        await Promise.resolve()
        return new Response('Async short-circuit')
      },
    ]
    let context = createContext('https://remix.run')
    let handler = async () => {
      throw new Error('Async downstream boom')
    }

    let response = await runMiddleware(middleware, context, handler)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Async short-circuit')
  })

  it('does not overwrite the first next() promise when a second next() call is caught', async () => {
    let middleware = [
      async (_: RequestContext, next: NextFunction) => {
        await next()
        try {
          await next()
        } catch {
          // ignore duplicate next() error
        }
      },
    ] as any
    let context = createContext('https://remix.run')
    let handler = () => new Response('Downstream OK')

    let response = await runMiddleware(middleware, context, handler)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'Downstream OK')
  })
})
