import { renderToStream, renderToString } from '@remix-run/component/server'
import { splitHeadAndBody, wrapHydrateDocument } from '../shared.ts'
import type { Row, SsrAdapter } from '../shared.ts'
import { Dashboard, TableView } from './components.tsx'

const noop = () => {}

export const name = 'remix-css'

export function renderTable(rows: Row[]): Promise<string> {
  return renderToString(<TableView initialRows={rows} />)
}

export function renderDashboard(rows: Row[]): Promise<string> {
  return renderToString(<Dashboard initialRows={rows} onSwitchToTable={noop} />)
}

export function renderTableStream(rows: Row[]): ReadableStream<Uint8Array> {
  return renderToStream(<TableView initialRows={rows} />)
}

export function renderDashboardStream(rows: Row[]): ReadableStream<Uint8Array> {
  return renderToStream(<Dashboard initialRows={rows} onSwitchToTable={noop} />)
}

export async function renderHydratePage(rows: Row[]): Promise<string> {
  let html = await renderDashboard(rows)
  let { headHtml, bodyHtml } = splitHeadAndBody(html)
  return wrapHydrateDocument({
    title: 'Remix CSS Hydrate Benchmark',
    headHtml,
    bodyHtml,
    rows,
    scriptSrc: '/remix-css/dist/hydrate.js',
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
