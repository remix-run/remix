import * as fs from 'node:fs'
import * as http from 'node:http'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

import { createRouter } from '@remix-run/fetch-router'
import { route } from '@remix-run/fetch-router/routes'
import { createRequestListener } from '@remix-run/node-fetch-server'
import { staticFiles } from '@remix-run/static-middleware'

import { buildDeterministicData } from './frameworks/shared.ts'
import type { SsrAdapter } from './frameworks/shared.ts'

let frameworksDir = path.resolve(import.meta.dirname, 'frameworks')
let hydrateRows = buildDeterministicData(300)
let hydrateHtmlCache = new Map<string, string>()

let routes = route({
  index: '/',
  hydrate: '/hydrate/:framework',
})

let router = createRouter({
  middleware: [staticFiles('./frameworks')],
})

let html = String.raw

router.get(routes.index, () => {
  let entries = fs.readdirSync(frameworksDir, { withFileTypes: true })
  let frameworks = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

  let links = frameworks
    .map((name) => `<li><a href="/${name}/index.html">${name}</a></li>`)
    .join('')

  return new Response(
    html`<!doctype html>
      <html>
        <head>
          <title>Benchmarks</title>
          <style>
            body {
              font-family:
                system-ui,
                -apple-system,
                BlinkMacSystemFont,
                sans-serif;
              max-width: 600px;
              margin: 40px auto;
              padding: 0 20px;
            }
            h1 {
              margin-bottom: 24px;
            }
            ul {
              list-style: none;
              padding: 0;
            }
            li {
              margin: 8px 0;
            }
            a {
              color: #337ab7;
              text-decoration: none;
              font-size: 18px;
            }
            a:hover {
              text-decoration: underline;
            }
          </style>
        </head>
        <body>
          <h1>Benchmarks</h1>
          <ul>
            ${links}
          </ul>
        </body>
      </html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  )
})

router.get(routes.hydrate, async ({ params }) => {
  let target = params.framework
  let cached = hydrateHtmlCache.get(target)
  if (cached) {
    return new Response(cached, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }

  let ssrModulePath =
    target === 'remix-islands'
      ? path.join(frameworksDir, 'remix', 'dist', 'ssr-islands.mjs')
      : path.join(frameworksDir, target, 'dist', 'ssr.mjs')

  if (!fs.existsSync(ssrModulePath)) {
    return new Response(`Hydration target not found: ${target}`, { status: 404 })
  }

  let mod = (await import(pathToFileURL(ssrModulePath).href)) as Pick<
    SsrAdapter,
    'renderHydratePage'
  >
  let rendered = await mod.renderHydratePage(hydrateRows)
  hydrateHtmlCache.set(target, rendered)
  return new Response(rendered, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
})

let server = http.createServer(createRequestListener(router.fetch))

server.listen(44100, () => {
  console.log('Benchmark server running at http://localhost:44100')
})

function shutdown() {
  server.close(() => {
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
