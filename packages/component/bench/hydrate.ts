import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseArgs } from 'node:util'
import * as zlib from 'node:zlib'

import { chromium, type Browser } from 'playwright'

const PORT = 44100
const BASE_URL = `http://localhost:${PORT}`

const DEFAULT_TARGETS = [
  'remix',
  'remix-css',
  'remix-islands',
  'react',
  'preact',
  'preact-signals',
  'solid',
  'svelte',
  'vue',
]

let rawArgs = process.argv.slice(2)
if (rawArgs[0] === '--') rawArgs = rawArgs.slice(1)

let { values: args } = parseArgs({
  args: rawArgs,
  options: {
    cpu: { type: 'string', default: '4' },
    runs: { type: 'string', default: '10' },
    warmups: { type: 'string', default: '3' },
    headed: { type: 'boolean', default: false },
    framework: { type: 'string', multiple: true, short: 'f' },
    json: { type: 'string' },
  },
})

let cpuThrottling = parseInt(args.cpu!, 10)
let benchmarkRuns = parseInt(args.runs!, 10)
let warmupRuns = parseInt(args.warmups!, 10)
let headless = !args.headed
let frameworkFilter = args.framework ?? []
let jsonOut = args.json

interface HydrateStats {
  times: number[]
  median: number
  mean: number
  min: number
  max: number
  iqr: number
}

interface HydrateTargetResult {
  framework: string
  hydrateMs: HydrateStats
  loadToHydratedMs: HydrateStats
  firstClickMs: HydrateStats
  heapMB: HydrateStats
  bundleRawKB: number
  bundleGzipKB: number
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

function calcStats(times: number[]): HydrateStats {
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

function getBundleSizes(target: string): { rawKB: number; gzipKB: number } {
  let frameworksDir = path.join(import.meta.dirname, 'frameworks')
  let files: string[]
  if (target === 'remix-islands') {
    let remixDist = path.join(frameworksDir, 'remix', 'dist')
    let chunks = fs.existsSync(remixDist)
      ? fs
          .readdirSync(remixDist)
          .filter((name) => name.startsWith('chunk-') && name.endsWith('.js'))
          .map((name) => path.join(remixDist, name))
      : []
    files = [
      path.join(remixDist, 'hydrate-islands.js'),
      path.join(remixDist, 'islands-entries.js'),
      ...chunks,
    ]
  } else {
    files = [path.join(frameworksDir, target, 'dist', 'hydrate.js')]
  }

  let raw = 0
  let gzip = 0
  for (let file of files) {
    if (!fs.existsSync(file)) continue
    let buf = fs.readFileSync(file)
    raw += buf.byteLength
    gzip += zlib.gzipSync(buf).byteLength
  }
  return { rawKB: raw / 1024, gzipKB: gzip / 1024 }
}

function startServer(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    let server = spawn(process.execPath, ['--import', 'remix/node-tsx', 'server.ts'], {
      cwd: import.meta.dirname,
      env: { ...process.env, NODE_ENV: 'production' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let started = false
    server.stdout?.on('data', (data: Buffer) => {
      if (data.toString().includes('Benchmark server running') && !started) {
        started = true
        resolve(server)
      }
    })
    server.stderr?.on('data', (data: Buffer) => {
      if (!started) reject(new Error(`Server error: ${data.toString()}`))
    })
    server.on('error', reject)

    setTimeout(() => {
      if (!started) {
        server.kill()
        reject(new Error('Server failed to start within timeout'))
      }
    }, 10000)
  })
}

function stopServer(server: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    server.on('close', () => resolve())
    server.kill('SIGTERM')
  })
}

async function measureHydrationRun(browser: Browser, target: string) {
  let context = await browser.newContext()
  let page = await context.newPage()
  let errors: string[] = []

  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
  page.on('console', (msg) => {
    let text = msg.text()
    if (msg.type() === 'error' || /hydration|mismatch|did not match/i.test(text)) {
      errors.push(`console.${msg.type()}: ${text}`)
    }
  })

  let cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottling })
  await cdp.send('Performance.enable')
  await cdp.send('HeapProfiler.enable')

  try {
    let navStart = performance.now()
    let response = await page.goto(`${BASE_URL}/hydrate/${target}`, {
      waitUntil: 'domcontentloaded',
    })
    if (!response || response.status() >= 400) {
      throw new Error(
        `[${target}] HTTP ${response ? response.status() : 'no response'} for /hydrate/${target}`,
      )
    }
    await page.waitForFunction(() => Boolean((window as any).__hydrateResult), { timeout: 10000 })
    let loadToHydratedMs = performance.now() - navStart

    let result = await page.evaluate(() => {
      let w = window as any
      let pre = w.__preHydrateNodes
      let checks = {
        h1: Boolean(pre?.h1 && pre.h1 === document.querySelector('h1')),
        firstCard: Boolean(
          pre?.firstCard && pre.firstCard === document.querySelector('.metric-card'),
        ),
        firstRow: Boolean(pre?.firstRow && pre.firstRow === document.querySelector('tbody tr')),
        searchInput: Boolean(
          pre?.searchInput &&
          pre.searchInput === document.querySelector('input[placeholder="Search..."]'),
        ),
        firstDropdownBtn: Boolean(
          pre?.firstDropdownBtn &&
          pre.firstDropdownBtn ===
            document.querySelector('tbody tr:first-child td:last-child button'),
        ),
        firstCheckbox: Boolean(
          pre?.firstCheckbox &&
          pre.firstCheckbox === document.querySelector('input[type="checkbox"]'),
        ),
      }
      let failed = Object.entries(checks)
        .filter(([, ok]) => !ok)
        .map(([k]) => k)

      return {
        scripting: w.__hydrateResult?.scripting ?? 0,
        adopted: failed.length === 0,
        failed,
      }
    })

    if (!result.adopted) {
      throw new Error(
        `[${target}] Hydration replaced DOM nodes instead of adopting them! Failed: ${result.failed.join(', ')}`,
      )
    }
    if (errors.length > 0) {
      throw new Error(`[${target}] Hydration errors/warnings:\n  ${errors.join('\n  ')}`)
    }

    await cdp.send('HeapProfiler.collectGarbage')
    let { metrics } = await cdp.send('Performance.getMetrics')
    let heapUsed = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0
    let heapMB = heapUsed / (1024 * 1024)

    // Measure first interactive click on .metric-card
    await page.evaluate(`
      window.__clickScripting = null;
      (function() {
        var t0 = 0;
        var cap = function(e) { if (e.isTrusted) t0 = performance.now(); };
        var bub = function(e) {
          if (!e.isTrusted) return;
          queueMicrotask(function() {
            window.__clickScripting = performance.now() - t0;
          });
        };
        window.addEventListener('click', cap, true);
        window.addEventListener('click', bub, false);
      })();
    `)
    await page.click('.metric-card:first-child')
    let firstClickMs = await page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          let deadline = performance.now() + 5000
          function check() {
            let v = (window as any).__clickScripting
            if (v !== null && v !== undefined) {
              let selected = document.querySelector('.metric-card.selected') !== null
              if (!selected) {
                reject(new Error('Expected first .metric-card to have .selected class after click'))
                return
              }
              resolve(v)
              return
            }
            if (performance.now() > deadline) {
              reject(new Error('Timed out waiting for first click measurement'))
              return
            }
            requestAnimationFrame(check)
          }
          requestAnimationFrame(check)
        }),
    )

    if (errors.length > 0) {
      throw new Error(`[${target}] Post-click errors/warnings:\n  ${errors.join('\n  ')}`)
    }

    return {
      hydrateMs: result.scripting,
      loadToHydratedMs,
      firstClickMs,
      heapMB,
    }
  } finally {
    await context.close()
  }
}

async function main(): Promise<void> {
  let targets = DEFAULT_TARGETS
  if (frameworkFilter.length > 0) {
    let invalid = frameworkFilter.filter((f) => !DEFAULT_TARGETS.includes(f))
    if (invalid.length > 0) {
      throw new Error(
        `Invalid hydration target(s): ${invalid.join(', ')}. Available: ${DEFAULT_TARGETS.join(', ')}`,
      )
    }
    targets = frameworkFilter
  }

  let server: ChildProcess | null = null
  let browser: Browser | null = null

  try {
    console.log('Starting benchmark server...')
    server = await startServer()

    console.log('Launching browser...')
    browser = await chromium.launch({ headless })

    console.log(`Hydration Benchmarking ${targets.length} targets: ${targets.join(', ')}`)
    console.log(`${warmupRuns} warmup runs, ${benchmarkRuns} measured runs per target`)
    console.log(`CPU throttling: ${cpuThrottling}x\n`)

    let hydrateSamples = new Map<string, number[]>()
    let loadSamples = new Map<string, number[]>()
    let clickSamples = new Map<string, number[]>()
    let heapSamples = new Map<string, number[]>()
    for (let t of targets) {
      hydrateSamples.set(t, [])
      loadSamples.set(t, [])
      clickSamples.set(t, [])
      heapSamples.set(t, [])
    }

    let totalRuns = warmupRuns + benchmarkRuns
    for (let r = 0; r < totalRuns; r++) {
      let isMeasured = r >= warmupRuns
      let offset = r % targets.length
      let rotated = [...targets.slice(offset), ...targets.slice(0, offset)]
      for (let target of rotated) {
        let sample = await measureHydrationRun(browser, target)
        if (isMeasured) {
          hydrateSamples.get(target)!.push(sample.hydrateMs)
          loadSamples.get(target)!.push(sample.loadToHydratedMs)
          clickSamples.get(target)!.push(sample.firstClickMs)
          heapSamples.get(target)!.push(sample.heapMB)
        }
        process.stdout.write('.')
      }
    }
    console.log(' done\n')

    let results: HydrateTargetResult[] = targets.map((target) => {
      let sizes = getBundleSizes(target)
      return {
        framework: target,
        hydrateMs: calcStats(hydrateSamples.get(target)!),
        loadToHydratedMs: calcStats(loadSamples.get(target)!),
        firstClickMs: calcStats(clickSamples.get(target)!),
        heapMB: calcStats(heapSamples.get(target)!),
        bundleRawKB: sizes.rawKB,
        bundleGzipKB: sizes.gzipKB,
      }
    })

    let remixHydrate = results.find((r) => r.framework === 'remix')?.hydrateMs.median ?? 0

    let table: Record<string, Record<string, string | number>> = {}
    for (let r of [...results].sort((a, b) => a.hydrateMs.median - b.hydrateMs.median)) {
      table[r.framework] = {
        Scope: r.framework === 'remix-islands' ? 'Partial (306/377)' : 'Full Tree',
        'Hydrate (ms)': Number(r.hydrateMs.median.toFixed(2)),
        'IQR (ms)': Number(r.hydrateMs.iqr.toFixed(2)),
        'vs remix': remixHydrate > 0 ? `${(r.hydrateMs.median / remixHydrate).toFixed(2)}x` : '-',
        'Load->Hydrated (ms)': Number(r.loadToHydratedMs.median.toFixed(2)),
        'First Click (ms)': Number(r.firstClickMs.median.toFixed(2)),
        'Heap (MB)': Number(r.heapMB.median.toFixed(2)),
        'Bundle Gzip (KB)': Number(r.bundleGzipKB.toFixed(2)),
        'Bundle Raw (KB)': Number(r.bundleRawKB.toFixed(2)),
      }
    }
    console.log('Dashboard Hydration Benchmark (300 rows + widgets, DOM adoption verified):')
    console.table(table)

    if (jsonOut) {
      fs.writeFileSync(
        jsonOut,
        JSON.stringify(
          { cpuThrottling, runs: benchmarkRuns, warmups: warmupRuns, results },
          null,
          2,
        ),
      )
      console.log(`\nWrote JSON results to ${jsonOut}`)
    }
  } finally {
    if (browser) await browser.close()
    if (server) await stopServer(server)
  }
}

main().catch((error) => {
  console.error('Hydration benchmark failed:', error)
  process.exit(1)
})
