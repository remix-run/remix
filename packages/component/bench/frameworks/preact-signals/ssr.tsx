import renderToString from 'preact-render-to-string'
import { wrapHydrateDocument } from '../shared.ts'
import type { Row, SsrAdapter } from '../shared.ts'
import { Dashboard, TableView } from './components.tsx'

const noop = () => {}

export const name = 'preact-signals'

export function renderTable(rows: Row[]): string {
  return renderToString(<TableView initialRows={rows} />)
}

export function renderDashboard(rows: Row[]): string {
  return renderToString(<Dashboard initialRows={rows} onSwitchToTable={noop} />)
}

export function renderHydratePage(rows: Row[]): string {
  let bodyHtml = renderDashboard(rows)
  return wrapHydrateDocument({
    title: 'Preact Signals Hydrate Benchmark',
    bodyHtml,
    rows,
    scriptSrc: '/preact-signals/dist/hydrate.js',
  })
}

let _adapterCheck: SsrAdapter = {
  name,
  renderTable,
  renderDashboard,
  renderHydratePage,
}
void _adapterCheck
