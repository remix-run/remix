export interface Benchmark {
  run(): void
  teardown(): void
}

export interface Framework {
  name: string
  insert: () => Benchmark
}

export type Row = { id: number; label: string }

export interface MetricCardItem {
  id: number
  label: string
  value: string
  change: string
}

export interface ActivityItemData {
  id: number
  title: string
  time: string
  icon: string
}

export interface SsrAdapter {
  name: string
  renderTable(rows: Row[]): string | Promise<string>
  renderDashboard(rows: Row[]): string | Promise<string>
  renderTableStream?(rows: Row[]): ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>
  renderDashboardStream?(
    rows: Row[],
  ): ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>
  renderHydratePage(rows: Row[]): string | Promise<string>
}

export const METRIC_CARDS: readonly MetricCardItem[] = [
  { id: 1, label: 'Total Sales', value: '$125,430', change: '+12.5%' },
  { id: 2, label: 'Orders', value: '1,234', change: '+8.2%' },
  { id: 3, label: 'Customers', value: '5,678', change: '+15.3%' },
  { id: 4, label: 'Revenue', value: '$89,123', change: '+9.7%' },
]

export const CHART_DATA: readonly number[] = [
  65, 45, 78, 52, 89, 34, 67, 91, 43, 56, 72, 38, 55, 82, 47, 63, 71, 39, 58, 84,
]

const ACTIVITY_TYPES = [
  'Order placed',
  'Payment received',
  'Shipment created',
  'Customer registered',
  'Product updated',
]
const ACTIVITY_ICONS = ['O', 'P', 'S', 'C', 'U']

export const ACTIVITIES: readonly ActivityItemData[] = Array.from({ length: 50 }, (_, i) => ({
  id: i + 1,
  title: `Activity ${i + 1}: ${ACTIVITY_TYPES[i % 5]}`,
  time: `${i + 1} ${i === 0 ? 'minute' : 'minutes'} ago`,
  icon: ACTIVITY_ICONS[i % 5],
}))

export const DROPDOWN_ACTIONS: readonly string[] = [
  'View Details',
  'Edit',
  'Duplicate',
  'Archive',
  'Delete',
]

export const CHECKBOX_LABELS: readonly string[] = ['Checkbox 1', 'Checkbox 2', 'Checkbox 3']

export const RADIO_LABELS: readonly string[] = ['Radio 1', 'Radio 2', 'Radio 3']

let idCounter = 1

const A = [
  'pretty',
  'large',
  'big',
  'small',
  'tall',
  'short',
  'long',
  'handsome',
  'plain',
  'quaint',
  'clean',
  'elegant',
  'easy',
  'angry',
  'crazy',
  'helpful',
  'mushy',
  'odd',
  'unsightly',
  'adorable',
  'important',
  'inexpensive',
  'cheap',
  'expensive',
  'fancy',
]
const C = [
  'red',
  'yellow',
  'blue',
  'green',
  'pink',
  'brown',
  'purple',
  'brown',
  'white',
  'black',
  'orange',
]
const N = [
  'table',
  'chair',
  'house',
  'bbq',
  'desk',
  'car',
  'pony',
  'cookie',
  'sandwich',
  'burger',
  'pizza',
  'mouse',
  'keyboard',
]

export function buildData(count: number): Row[] {
  let data: Row[] = new Array(count)

  for (let i = 0; i < count; i++) {
    // Use deterministic selection based on index to ensure same data every time
    data[i] = {
      id: idCounter++,
      label: `${A[i % A.length]} ${C[i % C.length]} ${N[i % N.length]}`,
    }
  }

  return data
}

export function buildDeterministicData(count: number): Row[] {
  let data: Row[] = new Array(count)

  for (let i = 0; i < count; i++) {
    data[i] = {
      id: i + 1,
      label: `${A[i % A.length]} ${C[i % C.length]} ${N[i % N.length]}`,
    }
  }

  return data
}

export function get1000Rows(): Row[] {
  return buildData(1000)
}

export function get10000Rows(): Row[] {
  return buildData(10000)
}

export function updatedEvery10thRow(data: Row[]): Row[] {
  let newData = data.slice(0)
  for (let i = 0, d = data, len = d.length; i < len; i += 10) {
    newData[i] = { id: data[i].id, label: data[i].label + ' !!!' }
  }
  return newData
}

export function swapRows(data: Row[]): Row[] {
  let d = data.slice()
  if (d.length > 998) {
    let tmp = d[1]
    d[1] = d[998]
    d[998] = tmp
  }
  return d
}

export function remove(data: Row[], id: number): Row[] {
  return data.filter((d) => d.id !== id)
}

export function sortRows(data: Row[], ascending = true): Row[] {
  return data.slice().sort((a, b) => {
    if (ascending) {
      return a.label.localeCompare(b.label)
    }
    return b.label.localeCompare(a.label)
  })
}

export function splitHeadAndBody(html: string): { headHtml: string; bodyHtml: string } {
  if (!html.startsWith('<head>')) {
    return { headHtml: '', bodyHtml: html }
  }
  let closeIndex = html.indexOf('</head>')
  if (closeIndex === -1) {
    return { headHtml: '', bodyHtml: html }
  }
  return {
    headHtml: html.slice('<head>'.length, closeIndex),
    bodyHtml: html.slice(closeIndex + '</head>'.length),
  }
}

export function wrapHydrateDocument(options: {
  title: string
  headHtml?: string
  bodyHtml: string
  rows: Row[]
  scriptSrc: string
  wrapInAppDiv?: boolean
}): string {
  let serializedRows = JSON.stringify(options.rows).replace(/</g, '\\u003c')
  let appMarkup =
    options.wrapInAppDiv === false ? options.bodyHtml : `<div id="app">${options.bodyHtml}</div>`

  return `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <title>${options.title}</title>
    <link rel="stylesheet" href="/styles.css" />
    ${options.headHtml ?? ''}
  </head>
  <body>
    ${appMarkup}
    <script>
      window.__BENCH_ROWS__ = ${serializedRows};
      window.__preHydrateNodes = {
        h1: document.querySelector('h1'),
        firstCard: document.querySelector('.metric-card'),
        firstRow: document.querySelector('tbody tr'),
        searchInput: document.querySelector('input[placeholder="Search..."]'),
        firstDropdownBtn: document.querySelector('tbody tr:first-child td:last-child button'),
        firstCheckbox: document.querySelector('input[type="checkbox"]'),
      };
    </script>
    <script type="module" src="${options.scriptSrc}"></script>
  </body>
</html>`
}
