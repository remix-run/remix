import { useLayoutEffect } from 'react'
import { hydrateRoot } from 'react-dom/client'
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

function HydratedDashboard() {
  useLayoutEffect(() => {
    window.__hydrateResult = { scripting: performance.now() - t0 }
  }, [])
  return <Dashboard initialRows={rows} onSwitchToTable={() => {}} />
}

hydrateRoot(el, <HydratedDashboard />)
