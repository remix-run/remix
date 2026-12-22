import { run } from '@remix-run/component'

declare global {
  interface Window {
    __hydrateResult?: { scripting: number }
  }
}

let t0 = performance.now()
let app = run({
  async loadModule(moduleUrl, exportName) {
    let mod = await import(moduleUrl)
    return mod[exportName]
  },
})

await app.ready()
window.__hydrateResult = { scripting: performance.now() - t0 }
