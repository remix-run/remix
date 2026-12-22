import { createSSRApp } from 'vue'
import type { Row } from '../shared.ts'
import Dashboard from './Dashboard.vue'

declare global {
  interface Window {
    __BENCH_ROWS__?: Row[]
    __hydrateResult?: { scripting: number }
  }
}

let rows = window.__BENCH_ROWS__ ?? []
let el = document.getElementById('app')!
let t0 = performance.now()
createSSRApp(Dashboard, { initialRows: rows, onSwitchToTable: () => {} }).mount(el)
window.__hydrateResult = { scripting: performance.now() - t0 }
