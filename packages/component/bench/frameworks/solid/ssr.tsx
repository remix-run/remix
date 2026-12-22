import { generateHydrationScript, renderToStream, renderToString } from 'solid-js/web'
import { wrapHydrateDocument } from '../shared.ts'
import type { Row, SsrAdapter } from '../shared.ts'
import { Dashboard, TableView } from './components.tsx'

const noop = () => {}

export const name = 'solid'

export function renderTable(rows: Row[]): string {
  return renderToString(() => <TableView initialRows={rows} />)
}

export function renderDashboard(rows: Row[]): string {
  return renderToString(() => <Dashboard initialRows={rows} onSwitchToTable={noop} />)
}

function toWebReadableStream(solidStream: {
  pipeTo(writable: WritableStream<Uint8Array>): Promise<void>
}): ReadableStream<Uint8Array> {
  let { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  void solidStream.pipeTo(writable)
  return readable
}

export function renderTableStream(rows: Row[]): ReadableStream<Uint8Array> {
  return toWebReadableStream(renderToStream(() => <TableView initialRows={rows} />) as any)
}

export function renderDashboardStream(rows: Row[]): ReadableStream<Uint8Array> {
  return toWebReadableStream(
    renderToStream(() => <Dashboard initialRows={rows} onSwitchToTable={noop} />) as any,
  )
}

export function renderHydratePage(rows: Row[]): string {
  let bodyHtml = renderDashboard(rows)
  let headHtml = generateHydrationScript()
  return wrapHydrateDocument({
    title: 'SolidJS Hydrate Benchmark',
    headHtml,
    bodyHtml,
    rows,
    scriptSrc: '/solid/dist/hydrate.js',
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
