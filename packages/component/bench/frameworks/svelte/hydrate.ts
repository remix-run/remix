import { hydrate } from 'svelte'
import type { Row } from '../shared.ts'
import Dashboard from './Dashboard.svelte'

declare global {
  interface Window {
    __BENCH_ROWS__?: Row[]
    __hydrateResult?: { scripting: number }
  }
}

let rows = window.__BENCH_ROWS__ ?? []
let el = document.getElementById('app')!
let t0 = performance.now()
hydrate(Dashboard, {
  target: el,
  props: {
    initialRows: rows,
    onSwitchToTable: () => {},
  },
})
window.__hydrateResult = { scripting: performance.now() - t0 }
