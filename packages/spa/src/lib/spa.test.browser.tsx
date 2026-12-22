import { expect } from '@remix-run/assert'
import { on, spaResponse, type Handle } from '@remix-run/component'
import { createContextKey, createRouter, type Middleware } from '@remix-run/fetch-router'
import { afterEach, describe, it, mock, type TestContext } from '@remix-run/test'

import { render, run, type Router } from './spa.ts'

const Greeting = createContextKey<string>()

function greeting(value: string): Middleware<{
  key: typeof Greeting
  value: string
  property: 'greeting'
}> {
  return async (context, next) => {
    context.set(Greeting, value, { property: 'greeting' })
    return next()
  }
}

function replaceUrl(t: TestContext, url: URL): string {
  let initialUrl = window.location.href
  window.history.replaceState(null, '', url)
  t.after(() => {
    window.history.replaceState(null, '', initialUrl)
  })
  return initialUrl
}

describe('render', () => {
  afterEach(() => {
    document.body.textContent = ''
  })

  it('adds a request-aware node renderer to an ordinary router context', async (t) => {
    let routeUrl = new URL('/hello', window.location.href)
    replaceUrl(t, routeUrl)

    let router = createRouter({
      middleware: [
        render((node, context) => (
          <h1>
            {context.url.pathname}: {node}
          </h1>
        )),
        greeting('Hello'),
      ],
    })

    router.get('/hello', ({ greeting, render }) => {
      let value: string = greeting
      return render(value, { status: 201, headers: { 'X-Route': 'hello' } })
    })

    let response = await router.fetch(routeUrl)
    let app = run(router)
    t.after(() => app.dispose())

    await app.ready()
    expect(response.status).toBe(201)
    expect(response.headers.get('X-Route')).toBe('hello')
    expect(document.querySelector('h1')?.textContent).toBe('/hello: Hello')
  })

  it('makes the renderer available to the default handler', async (t) => {
    let routeUrl = new URL('/missing', window.location.href)
    replaceUrl(t, routeUrl)

    let router = createRouter({
      middleware: [render()],
      defaultHandler: ({ render }) => render(<h1>Not Found</h1>, { status: 404 }),
    })

    let response = await router.fetch(routeUrl)
    let app = run(router)
    t.after(() => app.dispose())

    await app.ready()
    expect(response.status).toBe(404)
    expect(document.querySelector('h1')?.textContent).toBe('Not Found')
  })
})

describe('run', () => {
  afterEach(() => {
    document.body.textContent = ''
  })

  it('renders the current URL through the router before ready resolves', async (t) => {
    let routeUrl = new URL(window.location.href)
    routeUrl.searchParams.set('spa-test', 'initial')
    replaceUrl(t, routeUrl)

    let fetch = mock.fn(async (input: string | URL | Request, init?: RequestInit) => {
      let request = input instanceof Request ? input : new Request(input, init)
      return spaResponse.create(<h1>{new URL(request.url).searchParams.get('spa-test')}</h1>)
    })
    let app = run({ fetch })
    t.after(() => app.dispose())

    await app.ready()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(document.querySelector('h1')?.textContent).toBe('initial')
  })

  it('renders an interactive fallback while the initial route loads', async (t) => {
    let routeResponse = Promise.withResolvers<Response>()
    let requestStarted = Promise.withResolvers<void>()
    let sawReloadStart = false
    let fallbackAtRequest: string | undefined
    let reloadStartedAtRequest = false
    let ready = false

    function Fallback(handle: Handle) {
      let count = 0

      handle.queueTask(() => {
        handle.frame.addEventListener(
          'reloadStart',
          () => {
            sawReloadStart = true
          },
          { signal: handle.signal },
        )
      })

      return () => (
        <button
          mix={on('click', () => {
            count++
            void handle.update()
          })}
        >
          Loading: {count}
        </button>
      )
    }

    let fetch = mock.fn(async () => {
      fallbackAtRequest = document.querySelector('button')?.textContent ?? undefined
      reloadStartedAtRequest = sawReloadStart
      requestStarted.resolve()
      return await routeResponse.promise
    })
    let app = run({ fetch }, { fallback: <Fallback /> })
    t.after(() => app.dispose())

    let readyPromise = app.ready().then(() => {
      ready = true
    })
    await requestStarted.promise

    expect(ready).toBe(false)
    expect(fallbackAtRequest).toBe('Loading: 0')
    expect(reloadStartedAtRequest).toBe(true)
    let button = document.querySelector('button')
    button?.click()
    app.flush()
    expect(button?.textContent).toBe('Loading: 1')

    routeResponse.resolve(spaResponse.create(<h1>Ready</h1>))
    await readyPromise

    expect(ready).toBe(true)
    expect(document.querySelector('button')).toBeNull()
    expect(document.querySelector('h1')?.textContent).toBe('Ready')
  })

  it('defaults POST FormData to URL encoding without navigating', async (t) => {
    let initialUrl = window.location.href
    let router = createRouter({ middleware: [render()] })
    router.get(new URL(initialUrl).pathname, ({ render }) => render(<p>Initial</p>))
    router.post('/save', async ({ request, render }) => {
      expect(request.headers.get('Content-Type')).toBe('application/x-www-form-urlencoded')
      return render(<p>{(await request.formData()).get('name')?.toString()}</p>)
    })
    let app = run(router)
    t.after(() => app.dispose())
    await app.ready()

    let body = new FormData()
    body.set('name', 'Ada')

    await app.frames.top.reload({
      src: '/save',
      method: 'post',
      body,
    })

    expect(document.body.textContent).toBe('Ada')
    expect(app.frames.top.src).toBe('/save')
    expect(window.location.href).toBe(initialUrl)
  })

  it('reloads GET form values in the source query without navigating', async (t) => {
    let initialUrl = window.location.href
    let router = createRouter({ middleware: [render()] })
    router.get(new URL(initialUrl).pathname, ({ render }) => render(<p>Initial</p>))
    router.get('/search', async ({ request, render }) => {
      expect(await request.text()).toBe('')
      expect(request.body ?? null).toBeNull()
      expect(new URL(request.url).search).toBe('?name=Ada+Lovelace&name=Grace')
      return render(<p>Found</p>)
    })
    let app = run(router)
    t.after(() => app.dispose())
    await app.ready()

    let body = new FormData()
    body.append('name', 'Ada Lovelace')
    body.append('name', 'Grace')

    await app.frames.top.reload({ src: '/search?old=1', body })

    expect(document.body.textContent).toBe('Found')
    expect(app.frames.top.src).toBe(
      new URL('/search?name=Ada+Lovelace&name=Grace', initialUrl).href,
    )
    expect(window.location.href).toBe(initialUrl)
  })

  it('encodes multipart/form-data form submissions', async (t) => {
    let submittedRequest = Promise.withResolvers<Request>()
    let requestCount = 0
    let router: Router = {
      async fetch(input, init) {
        let request = input instanceof Request ? input : new Request(input, init)
        requestCount++

        if (requestCount === 1) {
          return spaResponse.create(
            <form method="post" encType="multipart/form-data">
              <input name="name" value="Ada" />
              <button type="submit">Upload</button>
            </form>,
          )
        }

        submittedRequest.resolve(request)
        return spaResponse.create(<h1>Uploaded</h1>)
      },
    }
    let app = run(router)
    t.after(() => app.dispose())

    await app.ready()

    let form = document.querySelector('form')
    if (!form) throw new Error('Expected a form')
    form.requestSubmit()

    let request = await submittedRequest.promise
    expect(request.headers.get('Content-Type')).toMatch(/^multipart\/form-data; boundary=/)
    let formData = await request.formData()
    expect(formData.get('name')).toBe('Ada')
  })

  it('encodes text/plain form submissions with normalized line breaks', async (t) => {
    let submittedRequest = Promise.withResolvers<Request>()
    let requestCount = 0
    let router: Router = {
      async fetch(input, init) {
        let request = input instanceof Request ? input : new Request(input, init)
        requestCount++

        if (requestCount === 1) {
          return spaResponse.create(
            <form method="post" encType="text/plain">
              <textarea name="note" defaultValue={'first\nsecond'} />
              <input name="city" value="Paris" />
              <button type="submit">Submit</button>
            </form>,
          )
        }

        submittedRequest.resolve(request)
        return spaResponse.create(<h1>Submitted</h1>)
      },
    }
    let app = run(router)
    t.after(() => app.dispose())

    await app.ready()

    let form = document.querySelector('form')
    if (!form) throw new Error('Expected a form')
    form.requestSubmit()

    let request = await submittedRequest.promise
    expect(request.headers.get('Content-Type')).toBe('text/plain')
    expect(await request.text()).toBe('note=first\r\nsecond\r\ncity=Paris\r\n')
  })

  it('follows same-origin redirects with Fetch redirect method semantics', async (t) => {
    let initialUrl = window.location.href
    let requests: Array<{ method: string; contentType: string | null; body: string }> = []
    let router: Router = {
      async fetch(input, init) {
        let request = input instanceof Request ? input : new Request(input, init)
        let pathname = new URL(request.url).pathname

        if (pathname === '/redirect-303') {
          requests.push({
            method: request.method,
            contentType: request.headers.get('Content-Type'),
            body: await request.text(),
          })
          return new Response(null, { status: 303, headers: { Location: '/final-get' } })
        }

        if (pathname === '/redirect-302') {
          requests.push({
            method: request.method,
            contentType: request.headers.get('Content-Type'),
            body: await request.text(),
          })
          return new Response(null, { status: 302, headers: { Location: '/final-get' } })
        }

        if (pathname === '/redirect-307') {
          requests.push({
            method: request.method,
            contentType: request.headers.get('Content-Type'),
            body: await request.text(),
          })
          return new Response(null, { status: 307, headers: { Location: '/final-post' } })
        }

        if (pathname === '/final-get' || pathname === '/final-post') {
          requests.push({
            method: request.method,
            contentType: request.headers.get('Content-Type'),
            body: await request.text(),
          })
          return spaResponse.create(<p>{pathname}</p>)
        }

        return spaResponse.create(<p>Initial</p>)
      },
    }
    let app = run(router)
    t.after(() => app.dispose())
    await app.ready()

    let body = new FormData()
    body.set('name', 'Ada')

    await app.frames.top.reload({ src: '/redirect-303', method: 'post', body })
    expect(requests).toEqual([
      { method: 'POST', contentType: 'application/x-www-form-urlencoded', body: 'name=Ada' },
      { method: 'GET', contentType: null, body: '' },
    ])
    expect(document.body.textContent).toBe('/final-get')
    expect(window.location.href).toBe(initialUrl)

    requests.length = 0
    await app.frames.top.reload({ src: '/redirect-302', method: 'post', body })
    expect(requests).toEqual([
      { method: 'POST', contentType: 'application/x-www-form-urlencoded', body: 'name=Ada' },
      { method: 'GET', contentType: null, body: '' },
    ])

    requests.length = 0
    await app.frames.top.reload({ src: '/redirect-307', method: 'post', body })
    expect(requests).toEqual([
      { method: 'POST', contentType: 'application/x-www-form-urlencoded', body: 'name=Ada' },
      { method: 'POST', contentType: 'application/x-www-form-urlencoded', body: 'name=Ada' },
    ])
    expect(document.body.textContent).toBe('/final-post')
  })

  it('rejects cross-origin redirects, redirect loops, and non-SPA responses', async (t) => {
    let router: Router = {
      async fetch(input, init) {
        let request = input instanceof Request ? input : new Request(input, init)
        let pathname = new URL(request.url).pathname

        if (pathname === '/cross-origin') {
          return new Response(null, {
            status: 302,
            headers: { Location: 'https://other-origin.example/target' },
          })
        }

        if (pathname === '/loop') {
          return new Response(null, {
            status: 302,
            headers: { Location: '/loop' },
          })
        }

        if (pathname === '/plain') {
          return new Response('plain text')
        }

        return spaResponse.create(<p>Initial</p>)
      },
    }
    let app = run(router)
    t.after(() => app.dispose())
    await app.ready()

    await expect(app.frames.top.reload({ src: '/cross-origin' })).rejects.toThrow(
      new TypeError('SPA routes cannot redirect to another origin'),
    )
    await expect(app.frames.top.reload({ src: '/loop' })).rejects.toThrow(
      new TypeError('SPA route exceeded 10 redirects'),
    )
    await expect(app.frames.top.reload({ src: '/plain' })).rejects.toThrow(
      new TypeError('Expected a Remix SPA response'),
    )
  })
})
