import { createRoot } from '@remix-run/component'
import type { Row } from '../shared.ts'
import { Dashboard } from './components.tsx'

declare global {
  interface Window {
    __BENCH_ROWS__?: Row[]
    __hydrateResult?: { scripting: number }
  }
}

let rows = window.__BENCH_ROWS__ ?? []
let el = document.getElementById('app')!
let t0 = performance.now()
let root = createRoot(el)
root.render(<Dashboard initialRows={rows} onSwitchToTable={() => {}} />)
root.flush()
window.__hydrateResult = { scripting: performance.now() - t0 }
