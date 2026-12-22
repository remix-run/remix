import { renderToReadableStream, renderToString } from 'react-dom/server'
import { wrapHydrateDocument } from '../shared.ts'
import type { Row, SsrAdapter } from '../shared.ts'
import { Dashboard, TableView } from './components.tsx'

const noop = () => {}

export const name = 'react'

export function renderTable(rows: Row[]): string {
  return renderToString(<TableView initialRows={rows} />)
}

export function renderDashboard(rows: Row[]): string {
  return renderToString(<Dashboard initialRows={rows} onSwitchToTable={noop} />)
}

export function renderTableStream(rows: Row[]): Promise<ReadableStream<Uint8Array>> {
  return renderToReadableStream(<TableView initialRows={rows} />)
}

export function renderDashboardStream(rows: Row[]): Promise<ReadableStream<Uint8Array>> {
  return renderToReadableStream(<Dashboard initialRows={rows} onSwitchToTable={noop} />)
}

export function renderHydratePage(rows: Row[]): string {
  let bodyHtml = renderDashboard(rows)
  return wrapHydrateDocument({
    title: 'React Hydrate Benchmark',
    bodyHtml,
    rows,
    scriptSrc: '/react/dist/hydrate.js',
  })
}

let _adapterCheck: SsrAdapter = {
  name,
  renderTable,
  renderDashboard,
  renderTableStream,
  renderDashboardStream,
  renderHydratePage,
}
void _adapterCheck
