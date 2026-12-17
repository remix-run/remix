import { expect } from '@remix-run/assert'
import { describe, it, type TestContext } from '@remix-run/test'

import { invariant } from '../runtime/vnode.ts'
import { clientEntry } from '../runtime/client-entries.ts'
import { jsx } from '../runtime/vnode.ts'
import { Frame } from '../runtime/frame.ts'
import { renderToStream } from '../server/stream.ts'

describe('Trusted Types enforcement', () => {
  it('rejects raw HTML without an application policy or a default policy', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let root = createRoot(document.body)
      root.addEventListener('error', event => {
        document.documentElement.dataset.error = event.error.name
      })
      root.render(jsx('div', { innerHTML: unsafeHTML('<p>Blocked</p>') }))
      root.flush()
      document.documentElement.dataset.defaultPolicy = String(trustedTypes.defaultPolicy)
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.error).toBe('TypeError')
    expect(doc.documentElement.dataset.defaultPolicy).toBe('null')
  })

  it('reports a single CSP violation when rejecting property-backed trusted attributes', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let violations = []
      let sentinel = Promise.withResolvers()
      document.addEventListener('securitypolicyviolation', event => {
        if (event.effectiveDirective !== 'require-trusted-types-for') return
        violations.push(event.sample)
        if (event.sample.includes('sentinel')) sentinel.resolve()
      })
      let errors = []
      let root = createRoot(document.body)
      root.addEventListener('error', event => errors.push(event.error.name))
      root.render(jsx('script', { src: '/blocked.js' }))
      root.flush()
      root.render(jsx('iframe', { srcdoc: unsafeHTML('<p>Blocked</p>') }))
      root.flush()
      try { document.createElement('div').innerHTML = 'sentinel' } catch {}
      await sentinel.promise
      document.documentElement.dataset.errors = JSON.stringify(errors)
      document.documentElement.dataset.violations = String(violations.length)
      root.dispose()
    `,
    )
    expect(JSON.parse(doc.documentElement.dataset.errors ?? '[]')).toEqual([
      'TypeError',
      'TypeError',
    ])
    expect(doc.documentElement.dataset.violations).toBe('3')
  })

  it('rejects frame parsing without an application policy', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let app = run({
        loadModule: async () => () => null,
        resolveFrame: () => '<p>Blocked frame</p>',
      })
      await app.ready()
      app.frames.top.src = '/next'
      try { await app.frames.top.reload() }
      catch (error) { document.documentElement.dataset.error = error.name }
      app.dispose()
    `,
    )
    expect(doc.documentElement.dataset.error).toBe('TypeError')
  })

  it('leaves prefetch contents inert when parsing is blocked by enforcement', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let violation = new Promise(resolve => {
        document.addEventListener('securitypolicyviolation', event => {
          if (event.effectiveDirective === 'require-trusted-types-for') resolve()
        })
      })
      let processed = false
      await defaultPrefetch('/trusted-types-prefetch', undefined, {
        fetch: async () => new Response('<script>throw new Error("must stay inert")</script><p>Blocked</p>', {
          headers: { 'Content-Type': 'text/html' },
        }),
        processFrame() { processed = true },
      })
      await violation
      document.documentElement.dataset.processed = String(processed)
    `,
    )
    expect(doc.documentElement.dataset.processed).toBe('false')
  })

  it('preserves native HTML through mounting, updates, iframe props, and removal', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let html = trustedTypes.createPolicy('app-html', { createHTML: value => value })
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML() { throw new Error('native HTML must not be reapproved') },
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      let errors = []
      root.addEventListener('error', event => errors.push(String(event.error)))
      root.render(jsx('section', { children: [
        jsx('div', { id: 'raw', innerHTML: html.createHTML('<strong>First</strong>') }),
        jsx('iframe', { id: 'camel', srcDoc: html.createHTML('<p>camel</p>') }),
        jsx('iframe', { id: 'lower', srcdoc: html.createHTML('<p>lower</p>') }),
      ] }))
      root.flush()
      root.render(jsx('section', { children: [
        jsx('div', { id: 'raw', innerHTML: html.createHTML('<em>Next</em>') }),
        jsx('iframe', { id: 'camel', srcDoc: html.createHTML('<p>changed</p>') }),
        jsx('iframe', { id: 'lower', srcdoc: html.createHTML('<p>lower</p>') }),
      ] }))
      root.flush()
      document.documentElement.dataset.ssr = await renderToString(jsx('article', { innerHTML: html.createHTML('<strong>Server</strong>') }))
      document.documentElement.dataset.updated = document.querySelector('#raw').innerHTML
      document.documentElement.dataset.srcdoc = document.querySelector('#camel').srcdoc
      root.render(jsx('section', { children: [
        jsx('div', { id: 'raw', children: 'Ordinary child' }),
        jsx('iframe', { id: 'camel' }),
        jsx('iframe', { id: 'lower' }),
      ] }))
      root.flush()
      if (errors.length) throw new Error(errors.join('; '))
      document.documentElement.dataset.defaultPolicy = String(trustedTypes.defaultPolicy)
    `,
    )
    expect(doc.documentElement.dataset.ssr).toBe('<article><strong>Server</strong></article>')
    expect(doc.documentElement.dataset.updated).toBe('<em>Next</em>')
    expect(doc.documentElement.dataset.srcdoc).toBe('<p>changed</p>')
    expect(doc.querySelector('#raw')?.textContent).toBe('Ordinary child')
    expect(doc.querySelector('#camel')?.hasAttribute('srcdoc')).toBe(false)
    expect(doc.querySelector('#lower')?.hasAttribute('srcdoc')).toBe(false)
    expect(doc.documentElement.dataset.defaultPolicy).toBe('null')
  })

  it('approves wrapped HTML and script text with their purposes and preserves native script URLs', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let urls = trustedTypes.createPolicy('app-html', { createScriptURL: value => value })
      let calls = []
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML(value, purpose) { calls.push(purpose); return value },
        createScript(value, purpose) { calls.push(purpose); return value },
        createScriptURL() { throw new Error('native script URL must not be reapproved') },
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      let errors = []
      root.addEventListener('error', event => errors.push(String(event.error)))
      root.render(jsx('section', { children: [
        jsx('div', { innerHTML: unsafeHTML('<p>Wrapped</p>') }),
        jsx('iframe', { srcDoc: unsafeHTML('<p>Wrapped iframe</p>') }),
        jsx('script', { nonce: 'document-nonce', children: 'document.documentElement.dataset.executed = "yes"' }),
        jsx('script', { type: 'application/json', id: 'url', src: urls.createScriptURL('/assets/data.js'), children: '{}' }),
      ] }))
      root.flush()
      if (errors.length) throw new Error(errors.join('; '))
      root.render(jsx('section', { children: [
        jsx('div', { innerHTML: unsafeHTML('<p>Wrapped</p>') }),
        jsx('iframe', { srcDoc: unsafeHTML('<p>Wrapped iframe</p>') }),
        jsx('script', { nonce: 'document-nonce', children: 'document.documentElement.dataset.executed = "must not rerun"' }),
        jsx('script', { type: 'application/json', id: 'url', src: urls.createScriptURL('/assets/data.js'), children: '{"updated":true}' }),
      ] }))
      root.flush()
      if (errors.length) throw new Error(errors.join('; '))
      document.documentElement.dataset.calls = JSON.stringify(calls)
    `,
    )
    expect(doc.documentElement.dataset.executed).toBe('yes')
    expect(doc.querySelector('#url')?.getAttribute('src')).toBe('/assets/data.js')
    expect(JSON.parse(doc.documentElement.dataset.calls ?? '[]')).toEqual([
      'raw-html',
      'raw-html',
      'script',
      'script',
    ])
  })

  it('parses prefetch responses inertly using the application policy', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let calls = []
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML(value, purpose) { calls.push(purpose); return value },
      })
      let app = run({ loadModule: async () => () => null, trustedTypesPolicy: policy })
      await app.ready()
      await defaultPrefetch('/prefetch', undefined, {
        fetch: async () => new Response('<style>body{color:red}</style><script>document.documentElement.dataset.executed="yes"</script><p>Prefetched</p>', {
          headers: { 'Content-Type': 'text/html' },
        }),
        processFrame(_prefetch, context) {
          document.documentElement.dataset.prefetched = context.fragment.querySelector('p').textContent
          document.documentElement.dataset.scripts = String(context.fragment.querySelectorAll('script').length)
        },
      })
      document.documentElement.dataset.calls = JSON.stringify(calls)
      app.dispose()
    `,
    )
    expect(doc.documentElement.dataset.prefetched).toBe('Prefetched')
    expect(doc.documentElement.dataset.scripts).toBe('1')
    expect(doc.documentElement.dataset.executed).toBeUndefined()
    expect(JSON.parse(doc.documentElement.dataset.calls ?? '[]')).toEqual(['prefetch'])
  })

  it('preserves streamed frames, late client entries, import maps, inert scripts, and response nonces', async (t) => {
    let moduleUrl = new URL('./fixtures/trusted-types-entry.ts', import.meta.url).href
    let loaderUrl = new URL('../../../multiple-import-maps-polyfill/src/index.ts', import.meta.url)
      .href
    let Island = clientEntry('trusted-island#Island', function Island() {
      return () => jsx('p', { id: 'island', children: 'Server island' })
    })
    let response = await new Response(
      renderToStream(jsx(Frame, { src: '/nested' }), {
        resolveFrame: async () =>
          renderToStream(
            jsx('section', {
              children: [
                jsx('style', {
                  nonce: 'response-nonce',
                  children: '#styled { color: rgb(65, 43, 21); }',
                }),
                jsx('p', { id: 'styled', children: 'Styled' }),
                jsx('script', {
                  nonce: 'response-nonce',
                  children: 'document.documentElement.dataset.executed="yes"',
                }),
                jsx('svg', {
                  children: jsx('script', {
                    children: 'document.documentElement.dataset.svgExecuted="yes"',
                    xlinkHref: '/assets/inert-svg.js',
                    xlinkTitle: 'Inert SVG',
                  }),
                }),
                jsx(Island, {}),
              ],
            }),
            {
              resolveClientEntry: () => ({
                href: 'trusted-island',
                exportName: 'Island',
                importMap: { imports: { 'trusted-island': moduleUrl } },
              }),
            },
          ),
      }),
    ).text()
    let body = await new Response(
      renderToStream(jsx(Frame, { name: 'child', src: '/child' }), {
        resolveFrame: () => '<p>Initial</p>',
      }),
    ).text()
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let calls = []
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML(value, purpose) { calls.push(purpose); return value },
        createScript(value, purpose) {
          if (purpose !== 'import-map') throw new Error('frame scripts must stay inert')
          JSON.parse(value)
          calls.push(purpose)
          return value
        },
        createScriptURL(value, purpose) { calls.push(purpose); return value },
      })
      // The import map arrives with the frame response, after the document's initial import map.
      let { detectMultipleImportMapSupport, importModule, preloadShim } = await import(${JSON.stringify(loaderUrl)})
      let app = run({ trustedTypesPolicy: policy,
        async loadModule(url, name) { return (await importModule(url))[name] },
        async processClientEntryPreloads(preloads) {
          if (await detectMultipleImportMapSupport()) return preloads
          await preloadShim(preloads)
          return []
        },
        resolveFrame: () => new Response(new ReadableStream({
          start(controller) {
            let bytes = new TextEncoder().encode(${JSON.stringify(response)})
            controller.enqueue(bytes.slice(0, 57))
            controller.enqueue(bytes.slice(57))
            controller.close()
          },
        }), { headers: { 'Content-Security-Policy': "script-src 'nonce-response-nonce'; style-src 'nonce-response-nonce'" } }),
      })
      app.addEventListener('error', event => { document.documentElement.dataset.runtimeError = String(event.error) })
      await app.ready()
      await app.frames.get('child').reload()
      app.flush()
      let styled = document.querySelector('#styled')
      document.documentElement.dataset.color = getComputedStyle(styled).color
      document.documentElement.dataset.island = document.querySelector('#island')?.textContent
      document.documentElement.dataset.calls = JSON.stringify(calls)
      document.documentElement.dataset.svgHref = document.querySelector('svg script')?.getAttribute('href')
      document.documentElement.dataset.svgTitle = document.querySelector('svg script')?.getAttributeNS('http://www.w3.org/1999/xlink', 'title')
      document.documentElement.dataset.scriptNonce = document.querySelector('section > script').nonce
      app.dispose()
    `,
      { body },
    )
    expect(doc.documentElement.dataset.runtimeError).toBeUndefined()
    expect(doc.documentElement.dataset.island).toBe('Hydrated island')
    expect(doc.documentElement.dataset.color).toBe('rgb(65, 43, 21)')
    expect(doc.documentElement.dataset.scriptNonce).toBe('document-nonce')
    expect(doc.documentElement.dataset.executed).toBeUndefined()
    expect(doc.documentElement.dataset.svgExecuted).toBeUndefined()
    expect(doc.documentElement.dataset.svgHref).toBe('/assets/inert-svg.js')
    expect(doc.documentElement.dataset.svgTitle).toBe('Inert SVG')
    expect(JSON.parse(doc.documentElement.dataset.calls ?? '[]')).toContain('frame')
    expect(JSON.parse(doc.documentElement.dataset.calls ?? '[]')).toContain('import-map')
    expect(doc.querySelector<HTMLScriptElement>('script[data-rmx-import-map]')?.nonce).toBe(
      'document-nonce',
    )
  })

  it('preserves document attributes and policy approval for reconciled iframe and script source attributes', async (t) => {
    let next =
      '<!doctype html><html lang="next"><head><title>Next</title></head><body><iframe id="child" srcdoc="<p>Next</p>"></iframe><script id="data" type="application/json" src="/next.js">{}</script></body></html>'
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let calls = []
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML(value, purpose) { calls.push(purpose); return value },
        createScriptURL(value, purpose) { calls.push(purpose); return value },
      })
      let app = run({ trustedTypesPolicy: policy, loadModule: async () => () => null, resolveFrame: () => ${JSON.stringify(next)} })
      await app.ready()
      app.frames.top.src = '/next'
      await app.frames.top.reload()
      document.documentElement.dataset.calls = JSON.stringify(calls)
      app.dispose()
    `,
      {
        body: '<iframe id="child" srcdoc="<p>Initial</p>"></iframe><script id="data" type="application/json" src="/old.js">{}</script>',
      },
    )
    expect(doc.documentElement.lang).toBe('next')
    expect(doc.title).toBe('Next')
    expect(doc.querySelector<HTMLIFrameElement>('#child')?.srcdoc).toBe('<p>Next</p>')
    expect(doc.querySelector('#data')?.getAttribute('src')).toBe('/next.js')
    expect(JSON.parse(doc.documentElement.dataset.calls ?? '[]')).toContain('raw-html')
    expect(JSON.parse(doc.documentElement.dataset.calls ?? '[]')).toContain('script')
  })

  it('keeps root policy rejection effective', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML() { throw new Error('application rejected HTML') },
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      root.addEventListener('error', event => { document.documentElement.dataset.rejection = String(event.error) })
      root.render(jsx('div', { innerHTML: unsafeHTML('<p>Rejected</p>') }))
      root.flush()
      document.documentElement.dataset.defaultPolicy = String(trustedTypes.defaultPolicy)
    `,
    )
    expect(doc.documentElement.dataset.rejection).toContain('application rejected HTML')
    expect(doc.querySelector('div p')).toBeNull()
    expect(doc.documentElement.dataset.defaultPolicy).toBe('null')
  })

  it('rejects spoofed trusted HTML and conversions returning plain strings', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let root = createRoot(document.body)
      try { root.render(jsx('div', { innerHTML: { toString: () => '<p>Spoofed</p>' } })) }
      catch (error) { document.documentElement.dataset.spoofed = String(error) }
      root = createRoot(document.body, { trustedTypesPolicy: { createHTML: value => value } })
      root.addEventListener('error', event => { document.documentElement.dataset.rejection = String(event.error) })
      root.render(jsx('div', { innerHTML: unsafeHTML('<p>Untrusted return</p>') }))
      root.flush()
    `,
    )
    expect(doc.documentElement.dataset.spoofed).toContain(
      'expected a value created with unsafeHTML() or native TrustedHTML',
    )
    expect(doc.documentElement.dataset.rejection).toContain('must return native TrustedHTML')
    expect(doc.querySelector('div p')).toBeNull()
  })

  it('isolates runtime and root policies and inherits an explicitly shared frame policy', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policyA = trustedTypes.createPolicy('app-runtime', {
        createHTML: html => html.replace('Value', 'A'),
      })
      let policyB = trustedTypes.createPolicy('app-html', {
        createHTML: html => html.replace('Value', 'B'),
        createScriptURL: url => url,
      })
      let app = run({ loadModule: async () => () => null, trustedTypesPolicy: policyA })
      await app.ready()
      let errors = []
      let container = document.createElement('div')
      document.body.append(container)
      let root = createRoot(container, { trustedTypesPolicy: policyA })
      root.addEventListener('error', event => errors.push(String(event.error)))
      root.render(jsx('article', { innerHTML: unsafeHTML('<p>Value</p>') }))

      let start = document.createComment('start')
      let end = document.createComment('end')
      let region = document.createElement('div')
      region.append(start, end)
      document.body.append(region)
      let range = createRangeRoot([start, end], {
        frame: app.frames.top,
        trustedTypesPolicy: policyB,
      })
      range.addEventListener('error', event => errors.push(String(event.error)))
      let source = '/assets/old.js'
      let update
      let sourceMixin = createMixin(handle => {
        update = () => { source = '/assets/next.js'; handle.update() }
        return props => jsx(handle.element, { ...props, src: source })
      })
      range.render(jsx('section', { children: [
        jsx('article', { innerHTML: unsafeHTML('<p>Value</p>') }),
        jsx('script', { id: 'mixed-source', type: 'application/json', mix: sourceMixin() }),
      ] }))
      update()
      range.flush()

      let inherited = document.createElement('div')
      document.body.append(inherited)
      let inheritedRoot = createRoot(inherited, { frame: app.frames.top })
      inheritedRoot.addEventListener('error', event => errors.push(String(event.error)))
      inheritedRoot.render(jsx('article', { innerHTML: unsafeHTML('<p>Value</p>') }))

      let unconfigured = createRoot(document.createElement('div'))
      unconfigured.addEventListener('error', event => {
        document.documentElement.dataset.unconfigured = event.error.name
      })
      unconfigured.render(jsx('article', { innerHTML: unsafeHTML('<p>Value</p>') }))
      if (errors.length) throw new Error(errors.join('; '))
      document.documentElement.dataset.root = container.textContent
      document.documentElement.dataset.range = region.textContent
      document.documentElement.dataset.inherited = inherited.textContent
      document.documentElement.dataset.mixedSource = region.querySelector('script').getAttribute('src')
      root.dispose()
      range.dispose()
      inheritedRoot.dispose()
      unconfigured.dispose()
      app.dispose()
    `,
    )
    expect(doc.documentElement.dataset.root).toBe('A')
    expect(doc.documentElement.dataset.range).toBe('B')
    expect(doc.documentElement.dataset.inherited).toBe('A')
    expect(doc.documentElement.dataset.mixedSource).toBe('/assets/next.js')
    expect(doc.documentElement.dataset.unconfigured).toBe('TypeError')
  })

  it('inherits a standalone root policy through client-created frames and fallback roots', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let calls = []
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML(html, purpose) { calls.push(purpose); return html },
      })
      let container = document.createElement('div')
      document.body.append(container)
      let completed = Promise.withResolvers()
      let root = createRoot(container, {
        trustedTypesPolicy: policy,
        frameInit: {
          resolveFrame(src) {
            if (src.endsWith('/inner')) return '<p id="finished">Loaded</p>'
            return jsx(Frame, {
              src: '/inner',
              fallback: jsx('div', { innerHTML: unsafeHTML('<em>Inner fallback</em>') }),
            })
          },
        },
      })
      root.addEventListener('error', event => completed.reject(event.error))
      let observer = new MutationObserver(() => {
        if (container.querySelector('#finished')) completed.resolve()
      })
      observer.observe(container, { childList: true, subtree: true })
      try {
        root.render(jsx(Frame, {
          src: '/outer',
          fallback: jsx('div', { innerHTML: unsafeHTML('<em>Outer fallback</em>') }),
        }))
        await completed.promise
        document.documentElement.dataset.finished = container.querySelector('#finished').textContent
        document.documentElement.dataset.calls = JSON.stringify(calls)
      } finally {
        observer.disconnect()
        root.dispose()
      }
    `,
    )
    expect(doc.documentElement.dataset.finished).toBe('Loaded')
    expect(JSON.parse(doc.documentElement.dataset.calls ?? '[]')).toContain('raw-html')
    expect(JSON.parse(doc.documentElement.dataset.calls ?? '[]')).toContain('frame')
  })

  it('uses the active run policy for prefetching without inheriting independent root policies', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policyA = trustedTypes.createPolicy('app-runtime', { createHTML: html => html.replace('Value', 'A') })
      let policyB = trustedTypes.createPolicy('app-html', { createHTML: html => html.replace('Value', 'B') })
      let container = document.createElement('div')
      document.body.append(container)
      let root = createRoot(container, { trustedTypesPolicy: policyB })
      root.render(jsx('article', { innerHTML: unsafeHTML('<p>Value</p>') }))
      document.documentElement.dataset.root = container.textContent
      async function fetchHTML() {
        return new Response('<p>Value</p>', { headers: { 'Content-Type': 'text/html' } })
      }
      let results = []
      await defaultPrefetch('/standalone', undefined, {
        fetch: fetchHTML,
        processFrame() { results.push('standalone') },
      })
      let app = run({ loadModule: async () => () => null, trustedTypesPolicy: policyA })
      await app.ready()
      await defaultPrefetch('/inherited', undefined, {
        fetch: fetchHTML,
        processFrame(_prefetch, context) {
          results.push(context.fragment.querySelector('p').textContent)
        },
      })
      app.dispose()
      await defaultPrefetch('/after-dispose', undefined, {
        fetch: fetchHTML,
        processFrame() { results.push('after-dispose') },
      })
      document.documentElement.dataset.results = JSON.stringify(results)
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.root).toBe('B')
    expect(JSON.parse(doc.documentElement.dataset.results ?? '[]')).toEqual(['A'])
  })

  it('approves raw HTML updates while keeping portal content connected', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let calls = []
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML(value, purpose) { calls.push(purpose); return value },
      })
      let container = document.createElement('div')
      document.body.append(container)
      let root = createRoot(container, { trustedTypesPolicy: policy })
      let portalRoot = createRoot(document.createElement('div'), { trustedTypesPolicy: policy })
      let errors = []
      root.addEventListener('error', event => errors.push(String(event.error)))
      portalRoot.addEventListener('error', event => errors.push(String(event.error)))
      root.render(jsx('article', { innerHTML: unsafeHTML('<p>Initial</p>') }))
      let target = container.querySelector('article')
      portalRoot.render(jsx(Portal, {
        container: target,
        children: jsx('p', { id: 'portal', innerHTML: unsafeHTML('<em>Portal</em>') }),
      }))
      let portal = target.querySelector('#portal')
      root.render(jsx('article', { innerHTML: unsafeHTML('<p>Updated</p>') }))
      document.documentElement.dataset.updated = target.textContent
      root.render(jsx('article', { innerHTML: policy.createHTML('<p>Native</p>', 'raw-html') }))
      document.documentElement.dataset.native = target.textContent
      root.render(jsx('article', { children: 'Final' }))
      document.documentElement.dataset.final = target.textContent
      document.documentElement.dataset.connected = String(portal.isConnected && target.querySelector('#portal') === portal)
      document.documentElement.dataset.calls = JSON.stringify(calls)
      if (errors.length) throw new Error(errors.join('; '))
      portalRoot.dispose()
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.updated).toBe('UpdatedPortal')
    expect(doc.documentElement.dataset.native).toBe('NativePortal')
    expect(doc.documentElement.dataset.final).toBe('PortalFinal')
    expect(doc.documentElement.dataset.connected).toBe('true')
    expect(JSON.parse(doc.documentElement.dataset.calls ?? '[]')).toEqual([
      'raw-html',
      'raw-html',
      'raw-html',
      'raw-html',
    ])
  })

  it('applies policy conversions when switching between strings and native HTML', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policy = trustedTypes.createPolicy('app-runtime', { createHTML: html => html.replace('Value', 'Approved') })
      let native = trustedTypes.createPolicy('app-html', { createHTML: html => html })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      root.render(jsx('article', { innerHTML: unsafeHTML('<p>Value</p>') }))
      root.render(jsx('article', { innerHTML: native.createHTML('<p>Value</p>') }))
      document.documentElement.dataset.native = document.querySelector('article').textContent
      root.render(jsx('article', { innerHTML: unsafeHTML('<p>Value</p>') }))
      document.documentElement.dataset.wrapped = document.querySelector('article').textContent
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.native).toBe('Value')
    expect(doc.documentElement.dataset.wrapped).toBe('Approved')
  })

  it('disposes component children when replacing them with script text', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let signal
      function Data(handle) {
        return () => { signal = handle.signal; return '{}' }
      }
      let root = createRoot(document.body)
      root.render(jsx('script', { type: 'text/javascript', nonce: 'document-nonce', children: jsx(Data, {}) }))
      root.render(jsx('script', { type: 'text/javascript', nonce: 'document-nonce', children: 'void 0' }))
      root.flush()
      document.documentElement.dataset.disposed = String(signal.aborted)
      document.documentElement.dataset.text = document.body.querySelector('script').textContent
      root.dispose()
    `,
      { enforce: false },
    )
    expect(doc.documentElement.dataset.disposed).toBe('true')
    expect(doc.documentElement.dataset.text).toBe('void 0')
  })

  it('preserves state for equivalent newly created native values', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policy = trustedTypes.createPolicy('app-html', {
        createHTML: html => html,
        createScriptURL: url => url,
      })
      function content() {
        return jsx('section', { children: [
          jsx('article', { innerHTML: policy.createHTML('<input value="initial">') }),
          jsx('iframe', { srcdoc: policy.createHTML('<p>Frame</p>') }),
          jsx('script', { type: 'application/json', src: policy.createScriptURL('/assets/data.json') }),
        ] })
      }
      let root = createRoot(document.body)
      root.render(content())
      let input = document.querySelector('input')
      input.value = 'edited'
      let frame = document.querySelector('iframe')
      let script = document.body.querySelector('script')
      let frameSetter = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc')
      let scriptSetter = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src')
      let writes = 0
      Object.defineProperty(frame, 'srcdoc', {
        get() { return frameSetter.get.call(this) },
        set(value) { writes++; frameSetter.set.call(this, value) },
      })
      Object.defineProperty(script, 'src', {
        get() { return scriptSetter.get.call(this) },
        set(value) { writes++; scriptSetter.set.call(this, value) },
      })
      root.render(content())
      document.documentElement.dataset.sameInput = String(document.querySelector('input') === input)
      document.documentElement.dataset.value = document.querySelector('input').value
      document.documentElement.dataset.writes = String(writes)
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.sameInput).toBe('true')
    expect(doc.documentElement.dataset.value).toBe('edited')
    expect(doc.documentElement.dataset.writes).toBe('0')
  })

  it('retains string behavior with a tinyfill instead of a native factory', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      Object.defineProperty(window, 'trustedTypes', { value: { createPolicy: (_name, rules) => rules } })
      let root = createRoot(document.body, {
        trustedTypesPolicy: { createHTML() { throw new Error('must not call a tinyfill policy') } },
      })
      root.addEventListener('error', event => { throw event.error })
      root.render(jsx('div', { id: 'legacy', innerHTML: unsafeHTML('<p>Legacy</p>') }))
      root.flush()
      document.documentElement.dataset.legacy = document.querySelector('#legacy p')?.textContent
      root.dispose()
    `,
      { enforce: false },
    )
    expect(doc.documentElement.dataset.legacy).toBe('Legacy')
  })

  it('retains string behavior with a clobbered Trusted Types global', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let clobbered = document.createElement('form')
      let field = document.createElement('input')
      field.name = 'isHTML'
      clobbered.append(field)
      Object.defineProperty(window, 'trustedTypes', { value: clobbered })
      let root = createRoot(document.body)
      root.addEventListener('error', event => { throw event.error })
      root.render(jsx('div', { id: 'legacy', innerHTML: unsafeHTML('<p>Legacy</p>') }))
      root.flush()
      document.documentElement.dataset.legacy = document.querySelector('#legacy p')?.textContent
      root.dispose()
    `,
      { enforce: false },
    )
    expect(doc.documentElement.dataset.legacy).toBe('Legacy')
  })

  it('warns when active script children cannot be approved as script text', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let warnings = []
      let approved = []
      let warn = console.warn
      console.warn = message => warnings.push(String(message))
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML: html => html,
        createScript(script) {
          approved.push(script)
          return script
        },
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      root.render(jsx('section', { children: [
        jsx('script', { nonce: 'document-nonce', children: 'document.documentElement.dataset.stringRan = "true"' }),
        jsx('script', { type: 'application/json', children: ['{"ok":', 'true}'] }),
      ] }))
      root.flush()
      document.documentElement.dataset.stringWarnings = String(warnings.length)
      root.render(jsx('div', { children: [jsx('script', { children: ['void ', '"array"'] })] }))
      root.flush()
      console.warn = warn
      document.documentElement.dataset.approved = JSON.stringify(approved)
      document.documentElement.dataset.warnings = JSON.stringify(warnings)
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.stringWarnings).toBe('0')
    // The nonce lets approved inline scripts run, so inert-type tests can observe execution.
    expect(doc.documentElement.dataset.stringRan).toBe('true')
    expect(JSON.parse(doc.documentElement.dataset.approved ?? '[]')).toEqual([
      'document.documentElement.dataset.stringRan = "true"',
    ])
    let warnings: string[] = JSON.parse(doc.documentElement.dataset.warnings ?? '[]')
    expect(warnings.length).toBe(1)
    expect(warnings[0]).toContain('must be a single string')
  })

  it('renders inert JSON script text without executable-script approval', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML: html => html,
        createScript() { throw new Error('Executable script text rejected') },
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      let errors = []
      root.addEventListener('error', event => errors.push(String(event.error)))
      root.render(jsx('section', { children: [
        jsx('script', { id: 'json', type: 'application/json', children: '{"ok":true}' }),
        jsx('script', { id: 'ld', type: 'application/ld+json', children: '{"@type":"Thing"}' }),
        jsx('script', { id: 'parameters', nonce: 'document-nonce', type: 'text/javascript; charset=utf-8', children: 'document.documentElement.dataset.parameterRan = "true"' }),
      ] }))
      if (errors.length) throw new Error(errors.join('; '))
      document.documentElement.dataset.json = document.querySelector('#json').textContent
      document.documentElement.dataset.ld = document.querySelector('#ld').textContent
      document.documentElement.dataset.parameters = document.querySelector('#parameters').textContent
      root.render(jsx('section', { children: [
        jsx('script', { id: 'json', type: 'module', children: '{"ok":true}' }),
        jsx('script', { id: 'ld', type: 'application/ld+json', children: '{"@type":"Thing"}' }),
      ] }))
      document.documentElement.dataset.blocked = errors[0]
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.json).toBe('{"ok":true}')
    expect(doc.documentElement.dataset.ld).toBe('{"@type":"Thing"}')
    expect(doc.documentElement.dataset.parameters).toBe(
      'document.documentElement.dataset.parameterRan = "true"',
    )
    expect(doc.documentElement.dataset.parameterRan).toBeUndefined()
    expect(doc.documentElement.dataset.blocked).toContain('Executable script text rejected')
  })

  it('clears inert script children without executable-script approval', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML: html => html,
        createScript() { throw new Error('Executable script text rejected') },
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      let errors = []
      root.addEventListener('error', event => errors.push(String(event.error)))
      root.render(jsx('script', { type: 'application/json', children: '{}' }))
      root.render(jsx('script', { type: 'application/json', children: [] }))
      root.flush()
      document.documentElement.dataset.emptyArray = document.body.querySelector('script').textContent
      root.render(jsx('script', { type: 'application/json', children: '{}' }))
      root.render(jsx('script', { type: 'application/json' }))
      root.flush()
      document.documentElement.dataset.omitted = document.body.querySelector('script').textContent
      document.documentElement.dataset.errors = String(errors.length)
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.emptyArray).toBe('')
    expect(doc.documentElement.dataset.omitted).toBe('')
    expect(doc.documentElement.dataset.errors).toBe('0')
  })

  it('requires script approval after a mixin changes a data block to an active type', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML: html => html,
        createScript() { throw new Error('Executable script text rejected') },
      })
      let type = 'application/json'
      let update
      let withType = createMixin(handle => {
        update = () => { type = 'module'; handle.update() }
        return props => jsx(handle.element, { ...props, type })
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      root.addEventListener('error', event => {
        document.documentElement.dataset.blocked = String(event.error)
      })
      root.render(jsx('script', { mix: withType(), children: '{}' }))
      update()
      root.flush()
      root.render(jsx('script', { mix: withType(), children: '{}' }))
      root.flush()
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.blocked).toContain('Executable script text rejected')
  })

  it('does not duplicate script text when a mixin switches an active script to a data block', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML: html => html,
        createScript: script => script,
      })
      let type = 'module'
      let update
      let withType = createMixin(handle => {
        update = () => { type = 'application/json'; handle.update() }
        return props => jsx(handle.element, { ...props, type })
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      let errors = []
      root.addEventListener('error', event => errors.push(String(event.error)))
      root.render(jsx('script', { mix: withType(), children: '{}' }))
      root.flush()
      update()
      root.flush()
      root.render(jsx('script', { mix: withType(), children: '{}' }))
      root.flush()
      document.documentElement.dataset.text = document.body.querySelector('script').textContent
      document.documentElement.dataset.errors = String(errors.length)
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.text).toBe('{}')
    expect(doc.documentElement.dataset.errors).toBe('0')
  })

  it('hydrates an active SSR script containing escaped script tags without calling createScript', async (t) => {
    let code = 'document.documentElement.dataset.ssr = "</script>"'
    let body = await new Response(
      renderToStream(jsx('script', { nonce: 'document-nonce', children: code })),
    ).text()
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML: html => html,
        createScript() { throw new Error('Hydrated script must not call createScript') },
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      let errors = []
      root.addEventListener('error', event => errors.push(String(event.error)))
      root.render(jsx('script', { nonce: 'document-nonce', children: 'document.documentElement.dataset.ssr = "</' + 'script>"' }))
      root.flush()
      document.documentElement.dataset.errors = JSON.stringify(errors)
      root.dispose()
    `,
      { body },
    )
    expect(doc.documentElement.dataset.ssr).toBe('</script>')
    expect(JSON.parse(doc.documentElement.dataset.errors ?? '[]')).toEqual([])
  })

  it('preserves script innerHTML on re-render when a string child is also passed', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let policy = trustedTypes.createPolicy('app-runtime', {
        createHTML: html => html,
      })
      let root = createRoot(document.body, { trustedTypesPolicy: policy })
      let errors = []
      root.addEventListener('error', event => errors.push(String(event.error)))
      root.render(jsx('script', { id: 'raw-script', type: 'text/javascript', innerHTML: unsafeHTML('void 1'), children: 'ignored' }))
      root.flush()
      root.render(jsx('script', { id: 'raw-script', type: 'text/javascript', innerHTML: unsafeHTML('void 1'), children: 'ignored' }))
      root.flush()
      document.documentElement.dataset.text = document.querySelector('#raw-script').textContent
      document.documentElement.dataset.errors = String(errors.length)
      root.dispose()
    `,
    )
    expect(doc.documentElement.dataset.text).toBe('void 1')
    expect(doc.documentElement.dataset.errors).toBe('0')
  })

  it('still rejects empty unsafeHTML updates on a portal container without a policy', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      let html = trustedTypes.createPolicy('app-html', { createHTML: value => value })
      let container = document.createElement('div')
      document.body.append(container)
      let root = createRoot(container)
      let portalRoot = createRoot(document.createElement('div'))
      let errors = []
      root.addEventListener('error', event => errors.push(event.error.name))
      root.render(jsx('article', { innerHTML: html.createHTML('<p>Initial</p>') }))
      let target = container.querySelector('article')
      portalRoot.render(jsx(Portal, { container: target, children: jsx('span', { children: 'Portal' }) }))
      root.render(jsx('article', { innerHTML: unsafeHTML('') }))
      root.flush()
      root.render(jsx('article', { children: 'Cleared' }))
      root.flush()
      document.documentElement.dataset.errors = JSON.stringify(errors)
      document.documentElement.dataset.text = target.textContent
      portalRoot.dispose()
      root.dispose()
    `,
    )
    expect(JSON.parse(doc.documentElement.dataset.errors ?? '[]')).toEqual(['TypeError'])
    expect(doc.documentElement.dataset.text).toBe('PortalCleared')
  })

  it('retains legacy behavior when the browser has no Trusted Types API', async (t) => {
    let doc = await renderTrustedTypesDocument(
      t,
      `
      Object.defineProperty(window, 'trustedTypes', { value: undefined })
      let root = createRoot(document.body, {
        trustedTypesPolicy: { createHTML() { throw new Error('must not run without Trusted Types') } },
      })
      root.render(jsx('div', { innerHTML: unsafeHTML('<p>Legacy</p>') }))
      root.flush()
    `,
      { enforce: false },
    )
    expect(doc.querySelector('div p')?.textContent).toBe('Legacy')
  })
})

async function renderTrustedTypesDocument(
  t: TestContext,
  script: string,
  options: { body?: string; enforce?: boolean } = {},
): Promise<Document> {
  let entry = new URL('../index.ts', import.meta.url).href
  let vnode = new URL('../runtime/vnode.ts', import.meta.url).href
  let server = new URL('../server/stream.ts', import.meta.url).href
  let message = crypto.randomUUID()
  let html = `<!doctype html><html><head>
    <meta http-equiv="Content-Security-Policy" content="${options.enforce === false ? '' : `require-trusted-types-for 'script'; `}trusted-types app-html app-runtime remix/multiple-import-maps-polyfill; script-src 'self' blob: 'nonce-document-nonce'; style-src 'nonce-document-nonce'">
    <base href="${location.origin}/">
    <meta name="rmx-nonce" nonce="document-nonce">
    <script type="module" nonce="document-nonce">
      import { run, createRoot, createRangeRoot, createMixin, Frame, Portal, unsafeHTML, defaultPrefetch } from ${JSON.stringify(entry)}
      import { jsx } from ${JSON.stringify(vnode)}
      import { renderToString } from ${JSON.stringify(server)}
      try { ${script.replaceAll('</script', '<\\/script')} }
      catch (error) { document.documentElement.dataset.failure = String(error) }
      parent.postMessage(${JSON.stringify(message)}, ${JSON.stringify(location.origin)})
    </script>
    </head><body>${options.body ?? '<p>Initial</p>'}</body></html>`
  let iframe = document.createElement('iframe')
  let url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  t.after(() => {
    iframe.remove()
    URL.revokeObjectURL(url)
  })
  let completed = new Promise<void>((resolve) => {
    window.addEventListener(
      'message',
      function onMessage(event) {
        if (event.source !== iframe.contentWindow || event.data !== message) return
        window.removeEventListener('message', onMessage)
        resolve()
      },
      { signal: t.signal },
    )
  })
  iframe.src = url
  document.body.append(iframe)
  await completed
  let doc = iframe.contentDocument
  invariant(doc)
  expect(doc.documentElement.dataset.failure).toBeUndefined()
  return doc
}
