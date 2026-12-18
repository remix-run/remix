import { createSSRApp } from 'vue'
import { renderToString, renderToWebStream } from '@vue/server-renderer'
import { wrapHydrateDocument } from '../shared.ts'
import type { Row, SsrAdapter } from '../shared.ts'
import Dashboard from './Dashboard.vue'
import TableView from './TableView.vue'

const noop = () => {}

export const name = 'vue'

export function renderTable(rows: Row[]): Promise<string> {
  return renderToString(createSSRApp(TableView, { initialRows: rows }))
}

export function renderDashboard(rows: Row[]): Promise<string> {
  return renderToString(createSSRApp(Dashboard, { initialRows: rows, onSwitchToTable: noop }))
}

export function renderTableStream(rows: Row[]): ReadableStream<Uint8Array> {
  return renderToWebStream(
    createSSRApp(TableView, { initialRows: rows }),
  ) as ReadableStream<Uint8Array>
}

export function renderDashboardStream(rows: Row[]): ReadableStream<Uint8Array> {
  return renderToWebStream(
    createSSRApp(Dashboard, { initialRows: rows, onSwitchToTable: noop }),
  ) as ReadableStream<Uint8Array>
}

export async function renderHydratePage(rows: Row[]): Promise<string> {
  let bodyHtml = await renderDashboard(rows)
  return wrapHydrateDocument({
    title: 'Vue Hydrate Benchmark',
    bodyHtml,
    rows,
    scriptSrc: '/vue/dist/hydrate.js',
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
