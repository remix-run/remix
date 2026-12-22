import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import * as zlib from 'node:zlib'

import { buildDeterministicData } from './frameworks/shared.ts'
import type { SsrAdapter } from './frameworks/shared.ts'

let rawArgs = process.argv.slice(2)
if (rawArgs[0] === '--') rawArgs = rawArgs.slice(1)

let { values: args } = parseArgs({
  args: rawArgs,
  options: {
    rounds: { type: 'string', default: '15' },
    warmups: { type: 'string', default: '3' },
    framework: { type: 'string', multiple: true, short: 'f' },
    benchmark: { type: 'string', multiple: true, short: 'b' },
    json: { type: 'string' },
  },
})

let rounds = parseInt(args.rounds!, 10)
let warmups = parseInt(args.warmups!, 10)
let frameworkFilter = args.framework ?? []
let benchmarkFilter = args.benchmark ?? []
let jsonOut = args.json

const FRAMEWORKS_DIR = path.join(import.meta.dirname, 'frameworks')
const ROWS_1K = buildDeterministicData(1000)
const ROWS_300 = buildDeterministicData(300)

interface SsrStats {
  times: number[]
  median: number
  mean: number
  min: number
  max: number
  iqr: number
}

interface SsrResult {
  framework: string
  operation: string
  msPerRender: SsrStats
  ttfbMs?: SsrStats
  rendersPerSec: number
  htmlBytes: number
  htmlGzipBytes: number
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  let pos = (sorted.length - 1) * p
  let base = Math.floor(pos)
  let rest = pos - base
  if (base + 1 < sorted.length) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base])
  }
  return sorted[base]
}

function calcStats(times: number[]): SsrStats {
  let sorted = [...times].sort((a, b) => a - b)
  let p25 = quantile(sorted, 0.25)
  let p75 = quantile(sorted, 0.75)
  return {
    times,
    median: quantile(sorted, 0.5),
    mean: times.reduce((a, b) => a + b, 0) / times.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    iqr: p75 - p25,
  }
}

function verifyTableHtml(framework: string, html: string): void {
  let rowCount = (html.match(/<tr[\s>]/g) ?? []).length
  if (rowCount !== 1000) {
    throw new Error(`[${framework}] table1k expected 1000 <tr> elements, got ${rowCount}`)
  }
  if (!html.includes(ROWS_1K[0].label) || !html.includes(ROWS_1K[999].label)) {
    throw new Error(`[${framework}] table1k missing expected first/last row labels`)
  }
}

function verifyDashboardHtml(framework: string, op: string, html: string): void {
  for (let expected of [
    'Dashboard',
    'Total Sales',
    'Sales Performance',
    'Recent Activity',
    'Dashboard Items',
    'Settings',
    ROWS_300[0].label,
    ROWS_300[299].label,
  ]) {
    if (!html.includes(expected)) {
      throw new Error(`[${framework}] ${op} missing expected content "${expected}"`)
    }
  }
  let rowCount = (html.match(/<tr[\s>]/g) ?? []).length
  if (rowCount < 301) {
    throw new Error(
      `[${framework}] ${op} expected >= 301 <tr> elements (header + 300), got ${rowCount}`,
    )
  }
}

async function drainStreamTimed(
  createStream: () => ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>,
): Promise<{ html: string; ttfbMs: number; totalMs: number }> {
  let decoder = new TextDecoder()
  let start = performance.now()
  let stream = await createStream()
  let reader = stream.getReader()
  let ttfbMs = 0
  let chunks: string[] = []
  let first = true

  while (true) {
    let { done, value } = await reader.read()
    if (done) break
    if (first) {
      ttfbMs = performance.now() - start
      first = false
    }
    chunks.push(decoder.decode(value, { stream: true }))
  }
  chunks.push(decoder.decode())
  let totalMs = performance.now() - start
  return { html: chunks.join(''), ttfbMs: first ? totalMs : ttfbMs, totalMs }
}

async function loadSsrAdapters(): Promise<SsrAdapter[]> {
  let dirs = fs
    .readdirSync(FRAMEWORKS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

  let adapters: SsrAdapter[] = []
  for (let dir of dirs) {
    let ssrPath = path.join(FRAMEWORKS_DIR, dir, 'dist', 'ssr.mjs')
    if (!fs.existsSync(ssrPath)) continue
    let mod = (await import(pathToFileURL(ssrPath).href)) as SsrAdapter
    adapters.push(mod)
  }

  if (frameworkFilter.length > 0) {
    let available = new Set(adapters.map((a) => a.name))
    let invalid = frameworkFilter.filter((f) => !available.has(f))
    if (invalid.length > 0) {
      throw new Error(
        `Invalid SSR framework(s): ${invalid.join(', ')}. Available: ${[...available].join(', ')}`,
      )
    }
    adapters = adapters.filter((a) => frameworkFilter.includes(a.name))
  }

  return adapters
}

async function main(): Promise<void> {
  let adapters = await loadSsrAdapters()
  let operations = [
    { name: 'table1k', isStream: false },
    { name: 'dashboard', isStream: false },
    { name: 'dashboardStream', isStream: true },
  ]
  if (benchmarkFilter.length > 0) {
    operations = operations.filter((op) => benchmarkFilter.some((f) => op.name.includes(f)))
  }

  console.log(
    `SSR Benchmarking ${adapters.length} frameworks: ${adapters.map((a) => a.name).join(', ')}`,
  )
  console.log(`${warmups} warmup rounds, ${rounds} measured rounds per operation\n`)

  let results: SsrResult[] = []

  for (let op of operations) {
    let eligible = adapters.filter((a) =>
      op.name === 'dashboardStream' ? typeof a.renderDashboardStream === 'function' : true,
    )
    if (eligible.length === 0) continue

    let htmlSizes = new Map<string, { raw: number; gzip: number }>()
    let batchCounts = new Map<string, number>()

    // Verify correctness and calibrate per-round batch count (>20ms per sample)
    for (let adapter of eligible) {
      let sampleHtml = ''
      let singleStart = performance.now()
      if (op.name === 'table1k') {
        sampleHtml = await adapter.renderTable(ROWS_1K)
        verifyTableHtml(adapter.name, sampleHtml)
      } else if (op.name === 'dashboard') {
        sampleHtml = await adapter.renderDashboard(ROWS_300)
        verifyDashboardHtml(adapter.name, op.name, sampleHtml)
      } else {
        let drained = await drainStreamTimed(() => adapter.renderDashboardStream!(ROWS_300))
        sampleHtml = drained.html
        verifyDashboardHtml(adapter.name, op.name, sampleHtml)
      }
      let singleMs = Math.max(0.05, performance.now() - singleStart)
      let batch = op.isStream ? 5 : Math.max(1, Math.min(250, Math.ceil(25 / singleMs)))
      batchCounts.set(adapter.name, batch)

      let buf = Buffer.from(sampleHtml, 'utf8')
      htmlSizes.set(adapter.name, {
        raw: buf.byteLength,
        gzip: zlib.gzipSync(buf).byteLength,
      })
    }

    let samples = new Map<string, number[]>()
    let ttfbSamples = new Map<string, number[]>()
    for (let adapter of eligible) {
      samples.set(adapter.name, [])
      ttfbSamples.set(adapter.name, [])
    }

    let totalRounds = warmups + rounds
    for (let r = 0; r < totalRounds; r++) {
      let isMeasured = r >= warmups
      // Rotate framework execution order every round
      let offset = r % eligible.length
      let rotated = [...eligible.slice(offset), ...eligible.slice(0, offset)]

      for (let adapter of rotated) {
        globalThis.gc?.()
        let batch = batchCounts.get(adapter.name)!

        if (op.name === 'table1k') {
          let start = performance.now()
          let first = adapter.renderTable(ROWS_1K)
          if (typeof first === 'string') {
            if (r === warmups) verifyTableHtml(adapter.name, first)
            for (let i = 1; i < batch; i++) {
              adapter.renderTable(ROWS_1K)
            }
          } else {
            let html = await first
            if (r === warmups) verifyTableHtml(adapter.name, html)
            for (let i = 1; i < batch; i++) {
              await adapter.renderTable(ROWS_1K)
            }
          }
          let perRender = (performance.now() - start) / batch
          if (isMeasured) samples.get(adapter.name)!.push(perRender)
        } else if (op.name === 'dashboard') {
          let start = performance.now()
          let first = adapter.renderDashboard(ROWS_300)
          if (typeof first === 'string') {
            if (r === warmups) verifyDashboardHtml(adapter.name, op.name, first)
            for (let i = 1; i < batch; i++) {
              adapter.renderDashboard(ROWS_300)
            }
          } else {
            let html = await first
            if (r === warmups) verifyDashboardHtml(adapter.name, op.name, html)
            for (let i = 1; i < batch; i++) {
              await adapter.renderDashboard(ROWS_300)
            }
          }
          let perRender = (performance.now() - start) / batch
          if (isMeasured) samples.get(adapter.name)!.push(perRender)
        } else {
          let totalSum = 0
          let ttfbSum = 0
          for (let i = 0; i < batch; i++) {
            let drained = await drainStreamTimed(() => adapter.renderDashboardStream!(ROWS_300))
            if (r === warmups && i === 0) verifyDashboardHtml(adapter.name, op.name, drained.html)
            totalSum += drained.totalMs
            ttfbSum += drained.ttfbMs
          }
          if (isMeasured) {
            samples.get(adapter.name)!.push(totalSum / batch)
            ttfbSamples.get(adapter.name)!.push(ttfbSum / batch)
          }
        }
      }
    }

    for (let adapter of eligible) {
      let stats = calcStats(samples.get(adapter.name)!)
      let size = htmlSizes.get(adapter.name)!
      let ttfbArr = ttfbSamples.get(adapter.name)!
      results.push({
        framework: adapter.name,
        operation: op.name,
        msPerRender: stats,
        ttfbMs: op.isStream ? calcStats(ttfbArr) : undefined,
        rendersPerSec: stats.median > 0 ? 1000 / stats.median : 0,
        htmlBytes: size.raw,
        htmlGzipBytes: size.gzip,
      })
    }
  }

  for (let op of operations) {
    let opResults = results.filter((r) => r.operation === op.name)
    if (opResults.length === 0) continue

    let remixResult = opResults.find((r) => r.framework === 'remix')
    let remixMedian = remixResult?.msPerRender.median ?? 0

    console.log(`\nSSR: ${op.name}`)
    let tableRows: Record<string, Record<string, string | number>> = {}
    for (let r of opResults.sort((a, b) => a.msPerRender.median - b.msPerRender.median)) {
      let ratio = remixMedian > 0 ? `${(r.msPerRender.median / remixMedian).toFixed(2)}x` : '-'
      let row: Record<string, string | number> = {
        'Median (ms)': Number(r.msPerRender.median.toFixed(3)),
        'IQR (ms)': Number(r.msPerRender.iqr.toFixed(3)),
        'Renders/sec': Math.round(r.rendersPerSec),
        'vs remix': r.framework === 'remix' ? '1.00x' : ratio,
        'HTML (KB)': Number((r.htmlBytes / 1024).toFixed(1)),
        'Gzip (KB)': Number((r.htmlGzipBytes / 1024).toFixed(1)),
      }
      if (r.ttfbMs) {
        row['TTFB (ms)'] = Number(r.ttfbMs.median.toFixed(3))
      }
      tableRows[r.framework] = row
    }
    console.table(tableRows)
  }

  // Geometric mean summary across non-stream operations
  let coreOps = ['table1k', 'dashboard']
  let frameworkNames = [...new Set(results.map((r) => r.framework))]
  let remixCoreResults = coreOps
    .map((op) => results.find((r) => r.framework === 'remix' && r.operation === op))
    .filter((r): r is SsrResult => Boolean(r))

  if (remixCoreResults.length === coreOps.length) {
    let geoRows: Record<string, Record<string, string | number>> = {}
    for (let fw of frameworkNames) {
      let fwResults = coreOps
        .map((op) => results.find((r) => r.framework === fw && r.operation === op))
        .filter((r): r is SsrResult => Boolean(r))
      if (fwResults.length !== coreOps.length) continue
      let geomeanMs = Math.exp(
        fwResults.reduce((acc, r) => acc + Math.log(r.msPerRender.median), 0) / fwResults.length,
      )
      let remixGeo = Math.exp(
        remixCoreResults.reduce((acc, r) => acc + Math.log(r.msPerRender.median), 0) /
          remixCoreResults.length,
      )
      geoRows[fw] = {
        'Geomean (ms)': Number(geomeanMs.toFixed(3)),
        'vs remix': `${(geomeanMs / remixGeo).toFixed(2)}x`,
      }
    }
    console.log('\nSSR Geometric Mean (table1k + dashboard):')
    console.table(geoRows)
  }

  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify({ rounds, warmups, results }, null, 2))
    console.log(`\nWrote JSON results to ${jsonOut}`)
  }
}

main().catch((error) => {
  console.error('SSR benchmark failed:', error)
  process.exit(1)
})
