import { render } from 'svelte/server'
import { wrapHydrateDocument } from '../shared.ts'
import type { Row, SsrAdapter } from '../shared.ts'
import Dashboard from './Dashboard.svelte'
import TableView from './TableView.svelte'

const noop = () => {}

export const name = 'svelte'

export function renderTable(rows: Row[]): string {
  return render(TableView, { props: { initialRows: rows } }).body
}

export function renderDashboard(rows: Row[]): string {
  return render(Dashboard, { props: { initialRows: rows, onSwitchToTable: noop } }).body
}

export function renderHydratePage(rows: Row[]): string {
  let rendered = render(Dashboard, { props: { initialRows: rows, onSwitchToTable: noop } })
  return wrapHydrateDocument({
    title: 'Svelte Hydrate Benchmark',
    headHtml: rendered.head,
    bodyHtml: rendered.body,
    rows,
    scriptSrc: '/svelte/dist/hydrate.js',
  })
}

let _adapterCheck: SsrAdapter = {
  name,
  renderTable,
  renderDashboard,
  renderHydratePage,
}
void _adapterCheck
