import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const BENCH_DIR = import.meta.dirname
const OUT_FILE = path.join(BENCH_DIR, 'report.html')

function readJson<T>(filename: string): T {
  let filePath = path.join(BENCH_DIR, filename)
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing benchmark result file: ${filePath}`)
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
}

function escapeJsonForHtml(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

function main(): void {
  let csr = readJson<any>('csr.bench-results.json')
  let ssr = readJson<any>('ssr.bench-results.json')
  let serverMixins = readJson<any[]>('server-mixins.bench-results.json')
  let hydrate = readJson<any>('hydrate.bench-results.json')

  let cpus = os.cpus()
  let meta = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    cpuModel: cpus[0]?.model ?? 'unknown',
    cpuCores: cpus.length,
    memoryGB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
  }

  let payload = {
    meta,
    csr,
    ssr,
    serverMixins,
    hydrate,
  }

  let html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>@remix-run/component Benchmark Report</title>
    <style>
      :root {
        --bg: #f8fafc;
        --surface: #ffffff;
        --surface-alt: #f1f5f9;
        --border: #e2e8f0;
        --text: #0f172a;
        --muted: #475569;
        --faint: #64748b;
        --accent: #2563eb;
        --accent-soft: #dbeafe;
        --css-accent: #7c3aed;
        --islands-accent: #0891b2;
        --bar-other: #94a3b8;
        --good: #15803d;
        --good-bg: #dcfce7;
        --warn: #b45309;
        --warn-bg: #fef3c7;
        --bad: #b91c1c;
        --bad-bg: #fee2e2;
        --shadow: 0 1px 3px rgba(15, 23, 42, 0.06), 0 1px 2px rgba(15, 23, 42, 0.04);
      }

      [data-theme='dark'] {
        --bg: #0b1120;
        --surface: #111827;
        --surface-alt: #1e293b;
        --border: #273449;
        --text: #f1f5f9;
        --muted: #cbd5e1;
        --faint: #94a3b8;
        --accent: #60a5fa;
        --accent-soft: rgba(96, 165, 250, 0.16);
        --css-accent: #a78bfa;
        --islands-accent: #22d3ee;
        --bar-other: #475569;
        --good: #4ade80;
        --good-bg: rgba(74, 222, 128, 0.14);
        --warn: #fbbf24;
        --warn-bg: rgba(251, 191, 36, 0.14);
        --bad: #f87171;
        --bad-bg: rgba(248, 113, 113, 0.14);
        --shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        background: var(--bg);
        color: var(--text);
        font-family:
          system-ui,
          -apple-system,
          BlinkMacSystemFont,
          'Segoe UI',
          sans-serif;
        line-height: 1.5;
      }

      .wrap {
        max-width: 1320px;
        margin: 0 auto;
        padding: 24px 24px 64px;
      }

      header.hero {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        align-items: flex-start;
        gap: 16px;
        margin-bottom: 20px;
      }

      .hero h1 {
        margin: 0 0 6px;
        font-size: 28px;
        letter-spacing: -0.02em;
      }

      .subtitle {
        color: var(--muted);
        margin: 0;
        font-size: 14px;
      }

      .meta-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 10px;
      }

      .pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        background: var(--surface);
        border: 1px solid var(--border);
        font-size: 12px;
        color: var(--muted);
      }

      .btn-toggle {
        background: var(--surface);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 8px 12px;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        box-shadow: var(--shadow);
      }

      .btn-toggle:hover {
        background: var(--surface-alt);
      }

      nav.toc {
        position: sticky;
        top: 0;
        z-index: 20;
        background: color-mix(in srgb, var(--bg) 90%, transparent);
        backdrop-filter: blur(8px);
        border-bottom: 1px solid var(--border);
        margin: 0 -24px 28px;
        padding: 10px 24px;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }

      nav.toc a {
        text-decoration: none;
        color: var(--muted);
        font-size: 13px;
        font-weight: 500;
        padding: 5px 10px;
        border-radius: 6px;
        border: 1px solid transparent;
      }

      nav.toc a:hover {
        color: var(--text);
        background: var(--surface);
        border-color: var(--border);
      }

      .kpi-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
        gap: 14px;
        margin-bottom: 24px;
      }

      .kpi-card {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 12px;
        padding: 16px;
        box-shadow: var(--shadow);
      }

      .kpi-label {
        font-size: 12px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--faint);
        margin-bottom: 6px;
      }

      .kpi-value {
        font-size: 24px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        letter-spacing: -0.02em;
      }

      .kpi-sub {
        font-size: 12px;
        color: var(--muted);
        margin-top: 4px;
      }

      .findings {
        background: var(--surface);
        border: 1px solid var(--border);
        border-left: 4px solid var(--accent);
        border-radius: 10px;
        padding: 16px 20px;
        margin-bottom: 32px;
        box-shadow: var(--shadow);
      }

      .findings h2 {
        margin: 0 0 8px;
        font-size: 16px;
      }

      .findings ul {
        margin: 0;
        padding-left: 18px;
        color: var(--muted);
        font-size: 14px;
      }

      .findings li {
        margin: 6px 0;
      }

      section.category {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 14px;
        padding: 22px 24px;
        margin-bottom: 28px;
        box-shadow: var(--shadow);
        scroll-margin-top: 64px;
      }

      .cat-header {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        align-items: flex-start;
        gap: 12px;
        margin-bottom: 18px;
      }

      .cat-header h2 {
        margin: 0 0 4px;
        font-size: 20px;
        letter-spacing: -0.01em;
      }

      .cat-desc {
        margin: 0;
        font-size: 13px;
        color: var(--muted);
      }

      .segmented {
        display: inline-flex;
        background: var(--surface-alt);
        padding: 3px;
        border-radius: 8px;
        border: 1px solid var(--border);
      }

      .segmented button {
        border: none;
        background: transparent;
        color: var(--muted);
        font-size: 12px;
        font-weight: 600;
        padding: 5px 10px;
        border-radius: 6px;
        cursor: pointer;
      }

      .segmented button.active {
        background: var(--surface);
        color: var(--text);
        box-shadow: var(--shadow);
      }

      .subgrid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
        gap: 18px;
        margin-bottom: 20px;
      }

      .chart-card {
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 10px;
        padding: 14px 16px;
      }

      .chart-title {
        font-size: 13px;
        font-weight: 600;
        margin: 0 0 12px;
        color: var(--text);
      }

      .bar-row {
        display: grid;
        grid-template-columns: 112px 1fr 124px;
        align-items: center;
        gap: 10px;
        margin: 7px 0;
        font-size: 12px;
      }

      .bar-label {
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .bar-track {
        height: 16px;
        background: var(--surface-alt);
        border-radius: 4px;
        overflow: hidden;
        position: relative;
      }

      .bar-fill {
        height: 100%;
        border-radius: 4px;
        transition: width 0.2s ease;
      }

      .bar-fill.fw-remix {
        background: var(--accent);
      }
      .bar-fill.fw-remix-css {
        background: var(--css-accent);
      }
      .bar-fill.fw-remix-islands {
        background: var(--islands-accent);
      }
      .bar-fill.fw-other {
        background: var(--bar-other);
      }

      .bar-val {
        text-align: right;
        font-variant-numeric: tabular-nums;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        color: var(--muted);
        white-space: nowrap;
      }

      .table-wrap {
        overflow-x: auto;
        border: 1px solid var(--border);
        border-radius: 10px;
      }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12.5px;
        font-variant-numeric: tabular-nums;
      }

      th,
      td {
        padding: 9px 11px;
        border-bottom: 1px solid var(--border);
        text-align: right;
        white-space: nowrap;
      }

      th {
        background: var(--surface-alt);
        font-weight: 600;
        color: var(--muted);
        font-size: 12px;
      }

      th:first-child,
      td:first-child {
        text-align: left;
        font-weight: 600;
        position: sticky;
        left: 0;
        background: inherit;
      }

      tbody tr {
        background: var(--surface);
      }

      tbody tr:nth-child(even) {
        background: color-mix(in srgb, var(--surface-alt) 45%, var(--surface));
      }

      tbody tr:last-child td {
        border-bottom: none;
      }

      td.col-remix {
        background: color-mix(in srgb, var(--accent-soft) 55%, transparent);
        font-weight: 600;
      }

      .badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }

      .badge-good {
        background: var(--good-bg);
        color: var(--good);
      }

      .badge-warn {
        background: var(--warn-bg);
        color: var(--warn);
      }

      .badge-bad {
        background: var(--bad-bg);
        color: var(--bad);
      }

      .badge-neutral {
        background: var(--surface-alt);
        color: var(--muted);
      }

      .iqr {
        color: var(--faint);
        font-size: 11px;
      }

      .best-cell {
        color: var(--good);
        font-weight: 700;
      }

      .callout-note {
        margin-top: 12px;
        font-size: 12.5px;
        color: var(--muted);
      }

      footer {
        text-align: center;
        color: var(--faint);
        font-size: 12px;
        margin-top: 32px;
      }
    </style>
  </head>
  <body>
    <div class="wrap">
      <header class="hero">
        <div>
          <h1>@remix-run/component Benchmark Suite</h1>
          <p class="subtitle">
            Cross-framework comparison across CSR, Dashboard Lifecycle, Localized Updates, Bundle &amp;
            Memory, SSR &amp; Streaming, and Hydration.
          </p>
          <div class="meta-pills" id="meta-pills"></div>
        </div>
        <button class="btn-toggle" id="theme-toggle" type="button">Toggle Dark Mode</button>
      </header>

      <nav class="toc">
        <a href="#cat-list">1. CSR List &amp; Reconciliation</a>
        <a href="#cat-dashboard">2. Dashboard Lifecycle</a>
        <a href="#cat-local">3. Localized Subtree Updates</a>
        <a href="#cat-bundle-mem">4. Bundle, Bootup &amp; Memory</a>
        <a href="#cat-ssr">5. SSR, Streaming &amp; Mixins</a>
        <a href="#cat-hydrate">6. Hydration &amp; Islands</a>
      </nav>

      <div class="kpi-grid" id="kpi-grid"></div>
      <div class="findings" id="findings"></div>

      <section class="category" id="cat-list">
        <div class="cat-header">
          <div>
            <h2>1. Client-Side List &amp; Reconciliation</h2>
            <p class="cat-desc">
              11 flat 1,000-row table operations measured via CDP Tracing at 4x CPU throttling (lower
              is better).
            </p>
          </div>
          <div class="segmented" data-metric-group="list">
            <button type="button" class="active" data-metric="total">Total Active (ms)</button>
            <button type="button" data-metric="scripting">Scripting Only (ms)</button>
          </div>
        </div>
        <div class="subgrid" id="list-charts"></div>
        <div class="table-wrap" id="list-table"></div>
      </section>

      <section class="category" id="cat-dashboard">
        <div class="cat-header">
          <div>
            <h2>2. Complex Dashboard Lifecycle &amp; Sorting</h2>
            <p class="cat-desc">
              ~375-component Dashboard (300 stateful rows with dropdowns, 50 activities, 20 bars, 4
              cards, search, form widgets). Compares inline styles (<code>remix</code>) vs.
              <code>css()</code> mixin (<code>remix-css</code>).
            </p>
          </div>
          <div class="segmented" data-metric-group="dashboard">
            <button type="button" class="active" data-metric="total">Total Active (ms)</button>
            <button type="button" data-metric="scripting">Scripting Only (ms)</button>
          </div>
        </div>
        <div class="subgrid" id="dashboard-charts"></div>
        <div class="table-wrap" id="dashboard-table"></div>
      </section>

      <section class="category" id="cat-local">
        <div class="cat-header">
          <div>
            <h2>3. Localized / Subtree State Updates</h2>
            <p class="cat-desc">
              Leaf component interactions inside the mounted Dashboard without parent re-renders.
            </p>
          </div>
          <div class="segmented" data-metric-group="local">
            <button type="button" class="active" data-metric="total">Total Active (ms)</button>
            <button type="button" data-metric="scripting">Scripting Only (ms)</button>
          </div>
        </div>
        <div class="subgrid" id="local-charts"></div>
        <div class="table-wrap" id="local-table"></div>
      </section>

      <section class="category" id="cat-bundle-mem">
        <div class="cat-header">
          <div>
            <h2>4. Bundle Size, Bootup &amp; Memory Footprint</h2>
            <p class="cat-desc">
              Production minified bundle sizes, fresh-context bootup latency (4x CPU), and post-GC
              JSHeapUsedSize lifecycle.
            </p>
          </div>
        </div>
        <div class="subgrid" id="bundle-mem-charts"></div>
        <div class="table-wrap" id="memory-table"></div>
      </section>

      <section class="category" id="cat-ssr">
        <div class="cat-header">
          <div>
            <h2>5. Server-Side Rendering, Streaming &amp; Mixins</h2>
            <p class="cat-desc">
              Node.js SSR throughput on 1,000-row table, 300-row Dashboard, Web Streams TTFB/total,
              and Remix server mixin microbenchmark.
            </p>
          </div>
        </div>
        <div class="subgrid" id="ssr-charts"></div>
        <div class="table-wrap" id="ssr-table"></div>
        <h3 style="margin: 20px 0 10px; font-size: 15px">
          Remix Server Mixin Microbenchmark (100 Elements)
        </h3>
        <div class="table-wrap" id="mixins-table"></div>
      </section>

      <section class="category" id="cat-hydrate">
        <div class="cat-header">
          <div>
            <h2>6. Hydration (Full-Tree &amp; Selective Islands)</h2>
            <p class="cat-desc">
              SSR Dashboard hydration at 4x CPU throttling with strict DOM node adoption verified and
              zero console/hydration errors. Full-tree targets hydrate all widgets;
              <code>remix-islands</code> selectively hydrates 4 widget groups (306 islands: 300 row
              dropdowns, search, sort, form) while chart bars, activity list, row selection, and
              table sort buttons remain static HTML.
            </p>
          </div>
        </div>
        <div class="subgrid" id="hydrate-charts"></div>
        <div class="table-wrap" id="hydrate-table"></div>
      </section>

      <footer>
        Generated by <code>packages/component/bench/generate-report.ts</code> — all measurements
        verified with post-operation DOM correctness and hydration node adoption checks.
      </footer>
    </div>

    <script id="bench-data" type="application/json">
      ${escapeJsonForHtml(payload)}
    </script>

    <script>
      ;(function () {
        let data = JSON.parse(document.getElementById('bench-data').textContent)
        let metricState = { list: 'total', dashboard: 'total', local: 'total' }

        const LIST_OPS = [
          'create1k',
          'append1k',
          'update',
          'clear',
          'swapRows',
          'selectRow',
          'selectRowMove',
          'removeRow',
          'replace1k',
          'sortAsc',
          'sortDesc',
        ]
        const DASHBOARD_OPS = [
          'switchToDashboard',
          'renderDashboard',
          'teardownDashboard',
          'sortDashboardAsc',
          'sortDashboardDesc',
        ]
        const LOCAL_OPS = [
          'toggleMetricCard',
          'toggleDropdown',
          'selectDashboardRow',
          'typeSearchInput',
        ]

        function geomean(nums) {
          let valid = nums.filter((n) => n > 0)
          if (valid.length === 0) return 0
          return Math.exp(valid.reduce((a, b) => a + Math.log(b), 0) / valid.length)
        }

        function barClass(fw) {
          if (fw === 'remix') return 'fw-remix'
          if (fw === 'remix-css') return 'fw-remix-css'
          if (fw === 'remix-islands') return 'fw-remix-islands'
          return 'fw-other'
        }

        function ratioBadge(ratio, invertGood) {
          if (!Number.isFinite(ratio) || ratio <= 0) return ''
          let cls = 'badge-neutral'
          if (invertGood) {
            cls = ratio >= 1.05 ? 'badge-good' : ratio <= 0.9 ? 'badge-bad' : 'badge-neutral'
          } else {
            cls = ratio <= 0.95 ? 'badge-good' : ratio >= 1.15 ? 'badge-bad' : ratio > 1.05 ? 'badge-warn' : 'badge-neutral'
          }
          return '<span class="badge ' + cls + '">' + ratio.toFixed(2) + 'x</span>'
        }

        function renderBars(container, title, items, opts) {
          opts = opts || {}
          let unit = opts.unit || 'ms'
          let decimals = opts.decimals ?? 1
          let max = Math.max(0.001, ...items.map((i) => i.value))
          let remixItem = items.find((i) => i.framework === 'remix')
          let remixVal = remixItem ? remixItem.value : null

          let html = '<div class="chart-card"><div class="chart-title">' + title + '</div>'
          for (let item of items) {
            let pct = Math.max(1.5, (item.value / max) * 100)
            let ratioStr = ''
            if (remixVal && item.framework !== 'remix') {
              ratioStr = ' ' + ratioBadge(item.value / remixVal, opts.higherIsBetter)
            }
            html +=
              '<div class="bar-row">' +
              '<div class="bar-label">' + item.framework + '</div>' +
              '<div class="bar-track"><div class="bar-fill ' + barClass(item.framework) + '" style="width:' + pct.toFixed(1) + '%"></div></div>' +
              '<div class="bar-val">' + item.value.toFixed(decimals) + ' ' + unit + ratioStr + '</div>' +
              '</div>'
          }
          html += '</div>'
          return html
        }

        function buildCsrSection(ops, metric, chartsId, tableId, extraChartTitle) {
          let results = data.csr.results.filter((r) => ops.includes(r.operation))
          let frameworks = [...new Set(results.map((r) => r.framework))]
          if (frameworks.includes('remix')) {
            frameworks = ['remix', ...frameworks.filter((f) => f !== 'remix')]
          }

          let geoByFw = frameworks
            .map((fw) => {
              let fwOps = ops
                .map((op) => results.find((r) => r.framework === fw && r.operation === op))
                .filter(Boolean)
              return {
                framework: fw,
                value: geomean(fwOps.map((r) => Math.max(0.05, r[metric].median))),
              }
            })
            .sort((a, b) => a.value - b.value)

          let chartsHtml = renderBars(
            null,
            extraChartTitle + ' — Geometric Mean (' + (metric === 'total' ? 'Total Active' : 'Scripting') + ')',
            geoByFw,
            { unit: 'ms', decimals: 2 },
          )

          // Pick 1 representative op chart alongside geomean
          let highlightOp = ops[0]
          let highlightItems = frameworks
            .map((fw) => {
              let r = results.find((x) => x.framework === fw && x.operation === highlightOp)
              return { framework: fw, value: r ? r[metric].median : 0 }
            })
            .sort((a, b) => a.value - b.value)
          chartsHtml += renderBars(
            null,
            highlightOp + ' (' + (metric === 'total' ? 'Total Active' : 'Scripting') + ')',
            highlightItems,
            { unit: 'ms', decimals: 1 },
          )
          document.getElementById(chartsId).innerHTML = chartsHtml

          // Full matrix table
          let thead = '<thead><tr><th>Operation</th>'
          for (let fw of frameworks) {
            thead += '<th>' + fw + '</th>'
          }
          thead += '</tr></thead>'

          let tbody = '<tbody>'
          for (let op of ops) {
            let opResults = frameworks.map((fw) =>
              results.find((r) => r.framework === fw && r.operation === op),
            )
            let minVal = Math.min(
              ...opResults.filter(Boolean).map((r) => r[metric].median),
            )
            let remixRes = results.find((r) => r.framework === 'remix' && r.operation === op)
            let remixVal = remixRes ? remixRes[metric].median : 0

            tbody += '<tr><td>' + op + '</td>'
            for (let i = 0; i < frameworks.length; i++) {
              let fw = frameworks[i]
              let r = opResults[i]
              if (!r) {
                tbody += '<td>-</td>'
                continue
              }
              let val = r[metric].median
              let iqr = r[metric].iqr
              let isBest = Math.abs(val - minVal) < 0.05
              let cls = fw === 'remix' ? 'col-remix' : ''
              let valCls = isBest ? 'best-cell' : ''
              let badge =
                fw !== 'remix' && remixVal > 0
                  ? ' ' + ratioBadge(val / remixVal, false)
                  : ''
              tbody +=
                '<td class="' +
                cls +
                '"><span class="' +
                valCls +
                '">' +
                val.toFixed(1) +
                '</span> <span class="iqr">±' +
                iqr.toFixed(1) +
                '</span>' +
                badge +
                '</td>'
            }
            tbody += '</tr>'
          }
          tbody += '</tbody>'
          document.getElementById(tableId).innerHTML = '<table>' + thead + tbody + '</table>'
        }

        function renderMetaAndKpis() {
          let m = data.meta
          document.getElementById('meta-pills').innerHTML = [
            'Node ' + m.nodeVersion,
            m.cpuModel + ' (' + m.cpuCores + ' cores, ' + m.memoryGB + ' GB)',
            'CSR: ' + data.csr.runs + ' runs (' + data.csr.warmups + ' warmup), ' + data.csr.cpuThrottling + 'x CPU',
            'SSR: ' + data.ssr.rounds + ' rounds (' + data.ssr.warmups + ' warmup)',
            'Hydrate: ' + data.hydrate.runs + ' runs (' + data.hydrate.warmups + ' warmup), ' + data.hydrate.cpuThrottling + 'x CPU',
          ]
            .map((p) => '<span class="pill">' + p + '</span>')
            .join('')

          let csrResults = data.csr.results
          let remixAllGeo = geomean(
            csrResults.filter((r) => r.framework === 'remix').map((r) => r.total.median),
          )
          let reactAllGeo = geomean(
            csrResults.filter((r) => r.framework === 'react').map((r) => r.total.median),
          )
          let remixBundle = data.csr.bundleStats.find((b) => b.framework === 'remix')
          let reactBundle = data.csr.bundleStats.find((b) => b.framework === 'react')
          let remixMem = data.csr.memoryStats.find((x) => x.framework === 'remix')
          let reactMem = data.csr.memoryStats.find((x) => x.framework === 'react')

          let remixSsrGeo = geomean(
            data.ssr.results
              .filter((r) => r.framework === 'remix' && (r.operation === 'table1k' || r.operation === 'dashboard'))
              .map((r) => r.msPerRender.median),
          )
          let reactSsrGeo = geomean(
            data.ssr.results
              .filter((r) => r.framework === 'react' && (r.operation === 'table1k' || r.operation === 'dashboard'))
              .map((r) => r.msPerRender.median),
          )
          let remixStream = data.ssr.results.find(
            (r) => r.framework === 'remix' && r.operation === 'dashboardStream',
          )

          let remixHyd = data.hydrate.results.find((r) => r.framework === 'remix')
          let islandsHyd = data.hydrate.results.find((r) => r.framework === 'remix-islands')

          let kpis = [
            {
              label: 'CSR Overall Geomean',
              value: remixAllGeo > 0 ? remixAllGeo.toFixed(1) + ' ms' : '-',
              sub:
                remixAllGeo > 0 && reactAllGeo > 0
                  ? 'Remix across 20 ops (' +
                    (reactAllGeo / remixAllGeo).toFixed(2) +
                    'x faster than React)'
                  : 'Remix across CSR ops',
            },
            {
              label: 'Client Bundle (Gzip)',
              value: remixBundle ? remixBundle.gzipKB.toFixed(1) + ' KB' : '-',
              sub:
                remixBundle && reactBundle
                  ? 'vs React ' +
                    reactBundle.gzipKB.toFixed(1) +
                    ' KB (' +
                    (reactBundle.gzipKB / remixBundle.gzipKB).toFixed(1) +
                    'x smaller)'
                  : 'Production minified gzip',
            },
            {
              label: 'Heap After 1k Rows',
              value: remixMem ? remixMem.afterCreate1kMB.toFixed(2) + ' MB' : '-',
              sub:
                remixMem && reactMem
                  ? 'Retained after clear: ' +
                    remixMem.retainedMB.toFixed(2) +
                    ' MB (React ' +
                    reactMem.retainedMB.toFixed(2) +
                    ' MB)'
                  : 'Post-GC browser heap',
            },
            {
              label: 'SSR Geomean',
              value: remixSsrGeo > 0 ? remixSsrGeo.toFixed(2) + ' ms' : '-',
              sub:
                remixSsrGeo > 0 && reactSsrGeo > 0
                  ? (reactSsrGeo / remixSsrGeo).toFixed(1) +
                    'x faster than React; stream TTFB ' +
                    (remixStream?.ttfbMs ? remixStream.ttfbMs.median.toFixed(2) : '-') +
                    ' ms'
                  : 'Sync SSR geomean',
            },
            {
              label: 'Hydration (300-row Dash)',
              value: remixHyd ? remixHyd.hydrateMs.median.toFixed(1) + ' ms' : '-',
              sub:
                remixHyd && islandsHyd
                  ? 'Partial islands heap (306/377): ' +
                    islandsHyd.heapMB.median.toFixed(2) +
                    ' MB vs full ' +
                    remixHyd.heapMB.median.toFixed(2) +
                    ' MB'
                  : 'Full-tree dashboard hydration',
            },
          ]

          document.getElementById('kpi-grid').innerHTML = kpis
            .map(
              (k) =>
                '<div class="kpi-card"><div class="kpi-label">' +
                k.label +
                '</div><div class="kpi-value">' +
                k.value +
                '</div><div class="kpi-sub">' +
                k.sub +
                '</div></div>',
            )
            .join('')

          let csrByFramework = Array.from(new Set(csrResults.map((r) => r.framework)))
            .filter((fw) => fw !== 'vanilla')
            .map((fw) => ({
              framework: fw,
              geo: geomean(
                csrResults.filter((r) => r.framework === fw).map((r) => r.total.median),
              ),
            }))
            .filter((x) => x.geo > 0)
            .sort((a, b) => a.geo - b.geo)
          let csrLeader = csrByFramework[0]

          let remixTeardown = csrResults.find(
            (r) => r.framework === 'remix' && r.operation === 'teardownDashboard',
          )
          let remixCssTeardown = csrResults.find(
            (r) => r.framework === 'remix-css' && r.operation === 'teardownDashboard',
          )

          let syncSsrGeo = (fw) =>
            geomean(
              data.ssr.results
                .filter((r) => r.framework === fw && (r.operation === 'table1k' || r.operation === 'dashboard'))
                .map((r) => r.msPerRender.median),
            )
          let ssrRanking = Array.from(new Set(data.ssr.results.map((r) => r.framework)))
            .map((fw) => ({ framework: fw, geo: syncSsrGeo(fw) }))
            .filter((x) => x.geo > 0)
            .sort((a, b) => a.geo - b.geo)
          let ssrLeader = ssrRanking[0]
          let streamSorted = data.ssr.results
            .filter((r) => r.operation === 'dashboardStream')
            .sort((a, b) => a.msPerRender.median - b.msPerRender.median)
          let streamTotalLeader = streamSorted[0]
          let streamTtfbLeader = [...streamSorted]
            .filter((r) => r.ttfbMs)
            .sort((a, b) => a.ttfbMs.median - b.ttfbMs.median)[0]

          let fullHydSorted = data.hydrate.results
            .filter((r) => r.framework !== 'remix-islands')
            .sort((a, b) => a.hydrateMs.median - b.hydrateMs.median)
          let fullHydLeader = fullHydSorted[0]
          let solidHyd = data.hydrate.results.find((r) => r.framework === 'solid')

          let findings = []
          if (csrLeader && remixAllGeo > 0) {
            findings.push(
              '<strong>CSR performance:</strong> Across all ' +
                new Set(csrResults.map((r) => r.operation)).size +
                ' client operations, <code>' +
                csrLeader.framework +
                '</code> leads UI frameworks at <code>' +
                csrLeader.geo.toFixed(2) +
                ' ms</code> geomean; <code>remix</code> measures <code>' +
                remixAllGeo.toFixed(2) +
                ' ms</code>' +
                (reactAllGeo > 0
                  ? ' (<code>' + (reactAllGeo / remixAllGeo).toFixed(2) + 'x</code> faster than <code>react</code> at ' + reactAllGeo.toFixed(2) + ' ms)'
                  : '') +
                '.',
            )
          }
          if (remixTeardown && remixCssTeardown) {
            findings.push(
              '<strong><code>css()</code> mixin parity:</strong> <code>remix-css</code> measures <code>' +
                remixCssTeardown.scripting.median.toFixed(2) +
                ' ms</code> scripting / <code>' +
                remixCssTeardown.total.median.toFixed(2) +
                ' ms</code> total on <code>teardownDashboard</code> vs <code>' +
                remixTeardown.scripting.median.toFixed(2) +
                ' ms</code> / <code>' +
                remixTeardown.total.median.toFixed(2) +
                ' ms</code> for inline styles.',
            )
          }
          if (ssrLeader && remixSsrGeo > 0) {
            findings.push(
              '<strong>SSR &amp; streaming:</strong> <code>' +
                ssrLeader.framework +
                '</code> leads sync SSR (<code>' +
                ssrLeader.geo.toFixed(2) +
                ' ms</code> geomean), with <code>remix</code> at <code>' +
                remixSsrGeo.toFixed(2) +
                ' ms</code>' +
                (reactSsrGeo > 0
                  ? ' (<code>' + (reactSsrGeo / remixSsrGeo).toFixed(2) + 'x</code> faster than <code>react</code> at ' + reactSsrGeo.toFixed(2) + ' ms)'
                  : '') +
                (streamTotalLeader && streamTtfbLeader
                  ? '; in <code>dashboardStream</code>, <code>' +
                    streamTotalLeader.framework +
                    '</code> leads total time (<code>' +
                    streamTotalLeader.msPerRender.median.toFixed(2) +
                    ' ms</code>) and <code>' +
                    streamTtfbLeader.framework +
                    '</code> leads TTFB (<code>' +
                    streamTtfbLeader.ttfbMs.median.toFixed(2) +
                    ' ms</code>).'
                  : '.'),
            )
          }
          if (remixHyd && fullHydLeader) {
            findings.push(
              '<strong>Hydration &amp; selective islands:</strong> Full-tree <code>remix</code> hydrates the 300-row Dashboard in <code>' +
                remixHyd.hydrateMs.median.toFixed(1) +
                ' ms</code> (<code>' +
                remixHyd.bundleGzipKB.toFixed(1) +
                ' KB</code> gzip; full-tree leader: <code>' +
                fullHydLeader.framework +
                '</code> at <code>' +
                fullHydLeader.hydrateMs.median.toFixed(1) +
                ' ms</code>).' +
                (islandsHyd
                  ? ' <code>remix-islands</code> (partial scope: 306/377 interactive islands) takes <code>' +
                    islandsHyd.hydrateMs.median.toFixed(1) +
                    ' ms</code> and <code>' +
                    islandsHyd.heapMB.median.toFixed(2) +
                    ' MB</code> heap' +
                    (solidHyd ? ' (vs <code>solid</code> ' + solidHyd.heapMB.median.toFixed(2) + ' MB full-tree).' : '.')
                  : ''),
            )
          }

          document.getElementById('findings').innerHTML =
            '<h2>Key Takeaways</h2><ul>' +
            findings.map((f) => '<li>' + f + '</li>').join('') +
            '</ul>'
        }

        function renderBundleAndMemory() {
          let bundle = [...data.csr.bundleStats].sort((a, b) => a.gzipKB - b.gzipKB)
          let mem = [...data.csr.memoryStats].sort((a, b) => a.afterCreate1kMB - b.afterCreate1kMB)

          let chartsHtml =
            renderBars(
              null,
              'Client Bundle Size (Gzip KB)',
              bundle.map((b) => ({ framework: b.framework, value: b.gzipKB })),
              { unit: 'KB', decimals: 2 },
            ) +
            renderBars(
              null,
              'Fresh Context Bootup Time (ms)',
              [...bundle]
                .sort((a, b) => a.bootupMs - b.bootupMs)
                .map((b) => ({ framework: b.framework, value: b.bootupMs })),
              { unit: 'ms', decimals: 1 },
            )
          document.getElementById('bundle-mem-charts').innerHTML = chartsHtml

          let rows = bundle
            .map((b) => {
              let m = mem.find((x) => x.framework === b.framework)
              let cls = b.framework === 'remix' ? ' class="col-remix"' : ''
              return (
                '<tr>' +
                '<td' + cls + '>' + b.framework + '</td>' +
                '<td' + cls + '>' + b.rawKB.toFixed(2) + '</td>' +
                '<td' + cls + '>' + b.gzipKB.toFixed(2) + '</td>' +
                '<td' + cls + '>' + b.brotliKB.toFixed(2) + '</td>' +
                '<td' + cls + '>' + b.bootupMs.toFixed(1) + '</td>' +
                '<td' + cls + '>' + m.readyMB.toFixed(2) + '</td>' +
                '<td' + cls + '>' + m.afterCreate1kMB.toFixed(2) + '</td>' +
                '<td' + cls + '>' + m.afterUpdate5xMB.toFixed(2) + '</td>' +
                '<td' + cls + '>' + m.afterClearMB.toFixed(2) + '</td>' +
                '<td' + cls + '>' + m.retainedMB.toFixed(2) + '</td>' +
                '</tr>'
              )
            })
            .join('')

          document.getElementById('memory-table').innerHTML =
            '<table><thead><tr>' +
            '<th>Framework</th><th>Raw (KB)</th><th>Gzip (KB)</th><th>Brotli (KB)</th><th>Bootup (ms)</th>' +
            '<th>Heap Ready (MB)</th><th>After 1k (MB)</th><th>After 5x Update (MB)</th><th>After Clear (MB)</th><th>Retained (MB)</th>' +
            '</tr></thead><tbody>' +
            rows +
            '</tbody></table>'
        }

        function renderSsrAndMixins() {
          let ssrRes = data.ssr.results
          let table1k = ssrRes
            .filter((r) => r.operation === 'table1k')
            .sort((a, b) => a.msPerRender.median - b.msPerRender.median)
          let dash = ssrRes
            .filter((r) => r.operation === 'dashboard')
            .sort((a, b) => a.msPerRender.median - b.msPerRender.median)
          let stream = ssrRes
            .filter((r) => r.operation === 'dashboardStream')
            .sort((a, b) => a.msPerRender.median - b.msPerRender.median)

          document.getElementById('ssr-charts').innerHTML =
            renderBars(
              null,
              'SSR Dashboard (ms/render, lower is better)',
              dash.map((r) => ({ framework: r.framework, value: r.msPerRender.median })),
              { unit: 'ms', decimals: 2 },
            ) +
            renderBars(
              null,
              'Streaming SSR Dashboard (total ms, lower is better)',
              stream.map((r) => ({ framework: r.framework, value: r.msPerRender.median })),
              { unit: 'ms', decimals: 2 },
            )

          let remixTable1k = table1k.find((r) => r.framework === 'remix')?.msPerRender.median ?? 0
          let remixDash = dash.find((r) => r.framework === 'remix')?.msPerRender.median ?? 0
          let remixStream = stream.find((r) => r.framework === 'remix')?.msPerRender.median ?? 0

          let allSsrRows = [
            ...table1k.map((r) => ({ op: 'table1k', r, ref: remixTable1k })),
            ...dash.map((r) => ({ op: 'dashboard', r, ref: remixDash })),
            ...stream.map((r) => ({ op: 'dashboardStream', r, ref: remixStream })),
          ]

          document.getElementById('ssr-table').innerHTML =
            '<table><thead><tr>' +
            '<th>Workload</th><th>Framework</th><th>Median (ms)</th><th>IQR (ms)</th><th>Renders/sec</th><th>vs remix</th><th>TTFB (ms)</th><th>HTML (KB)</th><th>Gzip (KB)</th>' +
            '</tr></thead><tbody>' +
            allSsrRows
              .map(({ op, r, ref }) => {
                let cls = r.framework === 'remix' ? ' class="col-remix"' : ''
                let badge =
                  r.framework === 'remix' ? '1.00x' : ratioBadge(r.msPerRender.median / ref, false)
                return (
                  '<tr>' +
                  '<td>' + op + '</td>' +
                  '<td' + cls + '>' + r.framework + '</td>' +
                  '<td' + cls + '>' + r.msPerRender.median.toFixed(3) + '</td>' +
                  '<td' + cls + '>' + r.msPerRender.iqr.toFixed(3) + '</td>' +
                  '<td' + cls + '>' + Math.round(r.rendersPerSec).toLocaleString() + '</td>' +
                  '<td' + cls + '>' + badge + '</td>' +
                  '<td' + cls + '>' + (r.ttfbMs ? r.ttfbMs.median.toFixed(3) : '-') + '</td>' +
                  '<td' + cls + '>' + (r.htmlBytes / 1024).toFixed(1) + '</td>' +
                  '<td' + cls + '>' + (r.htmlGzipBytes / 1024).toFixed(1) + '</td>' +
                  '</tr>'
                )
              })
              .join('') +
            '</tbody></table>'

          document.getElementById('mixins-table').innerHTML =
            '<table><thead><tr>' +
            '<th>Scenario</th><th>Elements</th><th>Renders</th><th>Renders/sec</th><th>HTML (KB)</th><th>Heap Delta (MB)</th>' +
            '</tr></thead><tbody>' +
            data.serverMixins
              .map((m) => {
                let heapEnd = m.afterGc ? m.afterGc.heapUsed : m.after.heapUsed
                let heapDeltaMB = (heapEnd - m.before.heapUsed) / (1024 * 1024)
                return (
                  '<tr>' +
                  '<td>' + m.scenario + '</td>' +
                  '<td>' + m.size + '</td>' +
                  '<td>' + m.renders.toLocaleString() + '</td>' +
                  '<td>' + Math.round(m.rendersPerSecond).toLocaleString() + '</td>' +
                  '<td>' + (m.htmlBytes / 1024).toFixed(2) + '</td>' +
                  '<td>' + heapDeltaMB.toFixed(2) + '</td>' +
                  '</tr>'
                )
              })
              .join('') +
            '</tbody></table>'
        }

        function renderHydrate() {
          let sorted = [...data.hydrate.results].sort(
            (a, b) => a.hydrateMs.median - b.hydrateMs.median,
          )
          let remixVal = sorted.find((r) => r.framework === 'remix')?.hydrateMs.median ?? 0

          document.getElementById('hydrate-charts').innerHTML =
            renderBars(
              null,
              'Hydration Scripting Time (ms, lower is better)',
              sorted.map((r) => ({ framework: r.framework, value: r.hydrateMs.median })),
              { unit: 'ms', decimals: 1 },
            ) +
            renderBars(
              null,
              'Post-Hydration JS Heap (MB, lower is better)',
              [...sorted]
                .sort((a, b) => a.heapMB.median - b.heapMB.median)
                .map((r) => ({ framework: r.framework, value: r.heapMB.median })),
              { unit: 'MB', decimals: 2 },
            )

          document.getElementById('hydrate-table').innerHTML =
            '<table><thead><tr>' +
            '<th>Target</th><th>Scope</th><th>Hydrate (ms)</th><th>IQR (ms)</th><th>vs remix</th><th>Load → Hydrated (ms)</th><th>First Click (ms)</th><th>Heap (MB)</th><th>Bundle Gzip (KB)</th><th>Bundle Raw (KB)</th>' +
            '</tr></thead><tbody>' +
            sorted
              .map((r) => {
                let cls = r.framework === 'remix' ? ' class="col-remix"' : ''
                let scope = r.framework === 'remix-islands' ? 'Partial (306/377)' : 'Full Tree'
                let badge =
                  r.framework === 'remix'
                    ? '1.00x'
                    : remixVal > 0
                      ? ratioBadge(r.hydrateMs.median / remixVal, false)
                      : '-'
                return (
                  '<tr>' +
                  '<td' + cls + '>' + r.framework + '</td>' +
                  '<td' + cls + '>' + scope + '</td>' +
                  '<td' + cls + '>' + r.hydrateMs.median.toFixed(2) + '</td>' +
                  '<td' + cls + '>' + r.hydrateMs.iqr.toFixed(2) + '</td>' +
                  '<td' + cls + '>' + badge + '</td>' +
                  '<td' + cls + '>' + r.loadToHydratedMs.median.toFixed(1) + '</td>' +
                  '<td' + cls + '>' + r.firstClickMs.median.toFixed(2) + '</td>' +
                  '<td' + cls + '>' + r.heapMB.median.toFixed(2) + '</td>' +
                  '<td' + cls + '>' + r.bundleGzipKB.toFixed(2) + '</td>' +
                  '<td' + cls + '>' + r.bundleRawKB.toFixed(2) + '</td>' +
                  '</tr>'
                )
              })
              .join('') +
            '</tbody></table>'
        }

        function renderAllCsr() {
          buildCsrSection(LIST_OPS, metricState.list, 'list-charts', 'list-table', 'List Ops')
          buildCsrSection(
            DASHBOARD_OPS,
            metricState.dashboard,
            'dashboard-charts',
            'dashboard-table',
            'Dashboard Ops',
          )
          buildCsrSection(
            LOCAL_OPS,
            metricState.local,
            'local-charts',
            'local-table',
            'Localized Ops',
          )
        }

        document.querySelectorAll('.segmented').forEach((group) => {
          let key = group.getAttribute('data-metric-group')
          group.querySelectorAll('button').forEach((btn) => {
            btn.addEventListener('click', () => {
              group.querySelectorAll('button').forEach((b) => b.classList.remove('active'))
              btn.classList.add('active')
              metricState[key] = btn.getAttribute('data-metric')
              renderAllCsr()
            })
          })
        })

        document.getElementById('theme-toggle').addEventListener('click', () => {
          let root = document.documentElement
          let dark = root.getAttribute('data-theme') === 'dark'
          root.setAttribute('data-theme', dark ? 'light' : 'dark')
        })

        renderMetaAndKpis()
        renderAllCsr()
        renderBundleAndMemory()
        renderSsrAndMixins()
        renderHydrate()
      })()
    </script>
  </body>
</html>
`

  fs.writeFileSync(OUT_FILE, html)
  console.log(`Generated ${OUT_FILE} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`)
}

main()
