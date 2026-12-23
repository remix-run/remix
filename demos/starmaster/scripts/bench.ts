import { chromium, type Browser } from 'playwright'

interface Target {
  name: string
  base: string
}

interface RouteSpec {
  label: string
  path: string
}

interface BytesByType {
  Document: number
  Stylesheet: number
  Script: number
  Image: number
  Font: number
  Other: number
}

interface WarmMetrics {
  ttfb: number
  fcp: number
  lcp: number
  cls: number
  tbt: number
}

interface LoadSample extends WarmMetrics {
  domNodes: number
  blockingStyles: number
  reqCount: number
  totalBytes: number
  bytesByType: BytesByType
  warm: WarmMetrics | null
}

interface ColdSummary {
  ttfb: number
  fcp: number
  lcp: number
  fcpMinusTtfb: number
  lcpMinusTtfb: number
  cls: number
  tbt: number
  totalKB: number
  htmlKB: number
  cssKB: number
  jsKB: number
  imgKB: number
  reqs: number
  domNodes: number
  blockingStyles: number
}

interface WarmSummary {
  ttfb: number
  fcp: number
  lcp: number
  cls: number
}

interface InpSample {
  interactions: number
  maxMs: number
  medianMs: number
}

interface InpSummary {
  medianMaxInpMs: number
  medianInteractionMs: number
}

interface MeasureLoadOptions {
  viewport: { width: number; height: number }
  mobile: boolean
  cpuThrottle: number
  measureWarm: boolean
  network?: {
    offline: boolean
    latency: number
    downloadThroughput: number
    uploadThroughput: number
  }
}

interface CwvWindowState {
  lcp: number
  cls: number
  fcp: number
  tbt: number
  inpEvents: Array<{ name: string; duration: number }>
}

const DEFAULT_DATASTAR_URL = 'https://starmaster.fly.dev'
const DEFAULT_REMIX_URL = 'https://starmaster-remix.unpkg.workers.dev'

const PAGES: ReadonlyArray<RouteSpec> = [
  { label: 'Home', path: '/' },
  { label: 'Collection', path: '/art-books-and-educational-materials' },
  { label: 'Category', path: '/products/anatomy-and-figure-drawing' },
  { label: 'Subcategory', path: '/products/anatomy-and-figure-drawing/3d-anatomy-models' },
  {
    label: 'Product',
    path: '/products/drawing-accessories/Zipper-Cases/canvas-zipper-tool-bag',
  },
]

const MOBILE_PAGES: ReadonlyArray<RouteSpec> = [PAGES[0], PAGES[2], PAGES[4]]

function parseArgs(argv: ReadonlyArray<string>): {
  datastarUrl: string
  remixUrl: string
  runs: number
  inpRuns: number
  json: boolean
  skipMobile: boolean
  skipInp: boolean
} {
  let datastarUrl = process.env.DATASTAR_URL ?? DEFAULT_DATASTAR_URL
  let remixUrl = process.env.REMIX_URL ?? DEFAULT_REMIX_URL
  let runs = 5
  let inpRuns = 3
  let json = false
  let skipMobile = false
  let skipInp = false

  for (let arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.log(`StarMaster apples-to-apples Core Web Vitals benchmark

Usage:
  pnpm -C demos/starmaster bench [options]

Options:
  --datastar=<url>   Datastar origin (default: ${DEFAULT_DATASTAR_URL})
  --remix=<url>      Remix 3 origin  (default: ${DEFAULT_REMIX_URL})
  --runs=<n>         Interleaved runs per route (default: 5)
  --inp-runs=<n>     Runs per INP suite (default: 3)
  --skip-mobile      Skip 4x CPU throttled mobile suite
  --skip-inp         Skip interactive INP suite
  --json             Emit raw JSON instead of Markdown tables
`)
      process.exit(0)
    } else if (arg.startsWith('--datastar=')) {
      datastarUrl = arg.slice('--datastar='.length).replace(/\/$/, '')
    } else if (arg.startsWith('--remix=')) {
      remixUrl = arg.slice('--remix='.length).replace(/\/$/, '')
    } else if (arg.startsWith('--runs=')) {
      let parsed = Number.parseInt(arg.slice('--runs='.length), 10)
      if (Number.isFinite(parsed) && parsed > 0) runs = parsed
    } else if (arg.startsWith('--inp-runs=')) {
      let parsed = Number.parseInt(arg.slice('--inp-runs='.length), 10)
      if (Number.isFinite(parsed) && parsed > 0) inpRuns = parsed
    } else if (arg === '--json') {
      json = true
    } else if (arg === '--skip-mobile') {
      skipMobile = true
    } else if (arg === '--skip-inp') {
      skipInp = true
    }
  }

  return { datastarUrl, remixUrl, runs, inpRuns, json, skipMobile, skipInp }
}

function median(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0
  let sorted = [...values].sort((a, b) => a - b)
  let mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

function installCwvObservers(): void {
  let state: CwvWindowState = { lcp: 0, cls: 0, fcp: 0, tbt: 0, inpEvents: [] }
  ;(window as unknown as { __cwv: CwvWindowState }).__cwv = state

  try {
    new PerformanceObserver((list) => {
      for (let entry of list.getEntries()) {
        if (entry.name === 'first-contentful-paint') {
          state.fcp = entry.startTime
        }
      }
    }).observe({ type: 'paint', buffered: true })
  } catch {
    // Unsupported observer
  }

  try {
    new PerformanceObserver((list) => {
      for (let entry of list.getEntries()) {
        state.lcp = entry.startTime
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true })
  } catch {
    // Unsupported observer
  }

  try {
    let sessionValue = 0
    let sessionEntries: Array<{ startTime: number; value: number }> = []
    new PerformanceObserver((list) => {
      for (let raw of list.getEntries()) {
        let entry = raw as unknown as {
          hadRecentInput?: boolean
          startTime: number
          value: number
        }
        if (entry.hadRecentInput) continue
        let first = sessionEntries[0]
        let last = sessionEntries[sessionEntries.length - 1]
        if (
          first &&
          last &&
          entry.startTime - last.startTime < 1000 &&
          entry.startTime - first.startTime < 5000
        ) {
          sessionValue += entry.value
          sessionEntries.push(entry)
        } else {
          sessionValue = entry.value
          sessionEntries = [entry]
        }
        if (sessionValue > state.cls) {
          state.cls = sessionValue
        }
      }
    }).observe({ type: 'layout-shift', buffered: true })
  } catch {
    // Unsupported observer
  }

  try {
    new PerformanceObserver((list) => {
      for (let entry of list.getEntries()) {
        if (entry.duration > 50) {
          state.tbt += entry.duration - 50
        }
      }
    }).observe({ type: 'longtask', buffered: true })
  } catch {
    // Unsupported observer
  }

  try {
    new PerformanceObserver((list) => {
      for (let raw of list.getEntries()) {
        let entry = raw as unknown as {
          interactionId?: number
          name: string
          duration: number
        }
        if (entry.interactionId) {
          state.inpEvents.push({ name: entry.name, duration: entry.duration })
        }
      }
    }).observe({
      type: 'event',
      durationThreshold: 16,
      buffered: true,
    } as PerformanceObserverInit)
  } catch {
    // Unsupported observer
  }
}

async function measureLoad(
  browser: Browser,
  url: string,
  options: MeasureLoadOptions,
): Promise<LoadSample> {
  let ctx = await browser.newContext({
    viewport: options.viewport,
    deviceScaleFactor: options.mobile ? 2 : 1,
    isMobile: options.mobile,
  })
  await ctx.addInitScript(installCwvObservers)
  let page = await ctx.newPage()
  let cdp = await ctx.newCDPSession(page)
  await cdp.send('Network.enable')

  if (options.cpuThrottle > 1) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: options.cpuThrottle })
  }
  if (options.network) {
    await cdp.send('Network.emulateNetworkConditions', options.network)
  }

  let bytesByType: BytesByType = {
    Document: 0,
    Stylesheet: 0,
    Script: 0,
    Image: 0,
    Font: 0,
    Other: 0,
  }
  let reqCount = 0
  let typeById = new Map<string, keyof BytesByType>()

  cdp.on('Network.responseReceived', (ev: { requestId: string; type?: string }) => {
    let raw = ev.type ?? 'Other'
    let key: keyof BytesByType = raw in bytesByType ? (raw as keyof BytesByType) : 'Other'
    typeById.set(ev.requestId, key)
  })
  cdp.on('Network.loadingFinished', (ev: { requestId: string; encodedDataLength?: number }) => {
    reqCount++
    let key = typeById.get(ev.requestId) ?? 'Other'
    bytesByType[key] += ev.encodedDataLength ?? 0
  })

  await page.goto(url, { waitUntil: 'load', timeout: 30_000 })
  await page.waitForTimeout(800)

  let metrics = await page.evaluate(() => {
    let cwv = (window as unknown as { __cwv: CwvWindowState }).__cwv
    let nav = performance.getEntriesByType('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined
    let ttfb = nav ? nav.responseStart - nav.requestStart : 0
    return {
      ttfb,
      fcp: cwv.fcp,
      lcp: cwv.lcp,
      cls: cwv.cls,
      tbt: cwv.tbt,
      domNodes: document.getElementsByTagName('*').length,
      blockingStyles: document.querySelectorAll('link[rel="stylesheet"]').length,
    }
  })

  let warm: WarmMetrics | null = null
  if (options.measureWarm) {
    let page2 = await ctx.newPage()
    await page2.goto(url, { waitUntil: 'load', timeout: 30_000 })
    await page2.waitForTimeout(500)
    warm = await page2.evaluate(() => {
      let cwv = (window as unknown as { __cwv: CwvWindowState }).__cwv
      let nav = performance.getEntriesByType('navigation')[0] as
        | PerformanceNavigationTiming
        | undefined
      return {
        ttfb: nav ? nav.responseStart - nav.requestStart : 0,
        fcp: cwv.fcp,
        lcp: cwv.lcp,
        cls: cwv.cls,
        tbt: cwv.tbt,
      }
    })
    await page2.close()
  }

  await ctx.close()

  let totalBytes =
    bytesByType.Document +
    bytesByType.Stylesheet +
    bytesByType.Script +
    bytesByType.Image +
    bytesByType.Font +
    bytesByType.Other

  return {
    ...metrics,
    reqCount,
    totalBytes,
    bytesByType,
    warm,
  }
}

async function measureInp(browser: Browser, target: Target, mobile: boolean): Promise<InpSample> {
  let ctx = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile,
  })
  await ctx.addInitScript(installCwvObservers)
  let page = await ctx.newPage()
  let cdp = await ctx.newCDPSession(page)
  if (mobile) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  }

  await page.goto(`${target.base}/`, { waitUntil: 'load', timeout: 30_000 })
  await page.waitForTimeout(500)

  let search = page.locator('input[type="search"], input[placeholder*="Search" i]').first()
  await search.click()
  await search.pressSequentially('canvas', { delay: 40 })
  await page.waitForTimeout(500)

  let themeBtn = page
    .locator(
      'button[aria-label*="theme" i], button[title*="theme" i], button[aria-label*="dark" i], button[aria-label*="mode" i]',
    )
    .first()
  if (await themeBtn.isVisible().catch(() => false)) {
    await themeBtn.click()
    await page.waitForTimeout(200)
  }

  let homeEvents = await page.evaluate(
    () => (window as unknown as { __cwv: CwvWindowState }).__cwv.inpEvents,
  )

  await page.goto(`${target.base}${PAGES[4].path}`, { waitUntil: 'load', timeout: 30_000 })
  await page.waitForTimeout(400)
  let addBtn = page
    .locator('button:has-text("Add to Cart"), button:has-text("Add to cart")')
    .first()
  if (await addBtn.isVisible().catch(() => false)) {
    await addBtn.click()
    await page.waitForTimeout(300)
    await addBtn.click()
    await page.waitForTimeout(300)
  }

  let prodEvents = await page.evaluate(
    () => (window as unknown as { __cwv: CwvWindowState }).__cwv.inpEvents,
  )
  await ctx.close()

  let durations = [...homeEvents, ...prodEvents].map((e) => e.duration).sort((a, b) => b - a)
  return {
    interactions: durations.length,
    maxMs: durations[0] ?? 0,
    medianMs: median(durations),
  }
}

function summarizeCold(samples: ReadonlyArray<LoadSample>): ColdSummary {
  return {
    ttfb: round1(median(samples.map((s) => s.ttfb))),
    fcp: round1(median(samples.map((s) => s.fcp))),
    lcp: round1(median(samples.map((s) => s.lcp))),
    fcpMinusTtfb: round1(median(samples.map((s) => s.fcp - s.ttfb))),
    lcpMinusTtfb: round1(median(samples.map((s) => s.lcp - s.ttfb))),
    cls: round4(median(samples.map((s) => s.cls))),
    tbt: round1(median(samples.map((s) => s.tbt))),
    totalKB: round1(median(samples.map((s) => s.totalBytes)) / 1024),
    htmlKB: round1(median(samples.map((s) => s.bytesByType.Document)) / 1024),
    cssKB: round1(median(samples.map((s) => s.bytesByType.Stylesheet)) / 1024),
    jsKB: round1(median(samples.map((s) => s.bytesByType.Script)) / 1024),
    imgKB: round1(median(samples.map((s) => s.bytesByType.Image)) / 1024),
    reqs: Math.round(median(samples.map((s) => s.reqCount))),
    domNodes: Math.round(median(samples.map((s) => s.domNodes))),
    blockingStyles: Math.round(median(samples.map((s) => s.blockingStyles))),
  }
}

function summarizeWarm(samples: ReadonlyArray<LoadSample>): WarmSummary {
  let warm = samples.map((s) => s.warm).filter((w): w is WarmMetrics => w !== null)
  return {
    ttfb: round1(median(warm.map((w) => w.ttfb))),
    fcp: round1(median(warm.map((w) => w.fcp))),
    lcp: round1(median(warm.map((w) => w.lcp))),
    cls: round4(median(warm.map((w) => w.cls))),
  }
}

function printMarkdownTables(
  targets: readonly [Target, Target],
  runs: number,
  desktop: Record<string, Record<string, { cold: ColdSummary; warm: WarmSummary }>>,
  mobile: Record<string, Record<string, ColdSummary>>,
  inp: Record<string, Record<string, InpSummary>>,
): void {
  let [a, b] = targets
  console.log(`\n## Desktop Cold Cache (1440x900, median of ${runs} interleaved runs)\n`)
  console.log(
    `| Route | ${a.name} TTFB / LCP | ${b.name} TTFB / LCP | ${a.name} LCP−TTFB | ${b.name} LCP−TTFB | ${a.name} JS KB | ${b.name} JS KB | CLS (A/B) |`,
  )
  console.log('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: |')
  for (let page of PAGES) {
    let sa = desktop[page.label][a.name].cold
    let sb = desktop[page.label][b.name].cold
    console.log(
      `| ${page.label} | ${sa.ttfb}ms / ${sa.lcp}ms | ${sb.ttfb}ms / ${sb.lcp}ms | ${sa.lcpMinusTtfb}ms | ${sb.lcpMinusTtfb}ms | ${sa.jsKB} | ${sb.jsKB} | ${sa.cls} / ${sb.cls} |`,
    )
  }

  console.log(`\n## Desktop Warm Cache (repeat visit, median of ${runs} runs)\n`)
  console.log(`| Route | ${a.name} LCP | ${b.name} LCP | Delta |`)
  console.log('| :--- | ---: | ---: | ---: |')
  for (let page of PAGES) {
    let wa = desktop[page.label][a.name].warm
    let wb = desktop[page.label][b.name].warm
    let delta = round1(wb.lcp - wa.lcp)
    console.log(
      `| ${page.label} | ${wa.lcp}ms | ${wb.lcp}ms | ${delta >= 0 ? `+${delta}` : delta}ms |`,
    )
  }

  if (Object.keys(mobile).length > 0) {
    console.log(
      `\n## Mobile Throttled (390x844, 4x CPU, Fast 4G 10Mbps/40ms RTT, median of ${runs} runs)\n`,
    )
    console.log(
      `| Route | ${a.name} LCP (LCP−TTFB) | ${b.name} LCP (LCP−TTFB) | TBT (A/B) | CLS (A/B) |`,
    )
    console.log('| :--- | ---: | ---: | :---: | :---: |')
    for (let page of MOBILE_PAGES) {
      let ma = mobile[page.label]?.[a.name]
      let mb = mobile[page.label]?.[b.name]
      if (!ma || !mb) continue
      console.log(
        `| ${page.label} | ${ma.lcp}ms (${ma.lcpMinusTtfb}ms) | ${mb.lcp}ms (${mb.lcpMinusTtfb}ms) | ${ma.tbt}ms / ${mb.tbt}ms | ${ma.cls} / ${mb.cls} |`,
      )
    }
  }

  if (Object.keys(inp).length > 0) {
    console.log('\n## Interactive INP (Search + Theme Toggle + Add to Cart)\n')
    console.log(`| Device | ${a.name} max / median | ${b.name} max / median |`)
    console.log('| :--- | ---: | ---: |')
    for (let [mode, label] of [
      ['desktop', 'Desktop'],
      ['mobile4x', 'Mobile (4x CPU)'],
    ] as const) {
      let ia = inp[mode]?.[a.name]
      let ib = inp[mode]?.[b.name]
      if (!ia || !ib) continue
      console.log(
        `| ${label} | ${ia.medianMaxInpMs}ms / ${ia.medianInteractionMs}ms | ${ib.medianMaxInpMs}ms / ${ib.medianInteractionMs}ms |`,
      )
    }
  }
}

async function main(): Promise<void> {
  let config = parseArgs(process.argv.slice(2))
  let targets: readonly [Target, Target] = [
    { name: 'Datastar', base: config.datastarUrl },
    { name: 'Remix 3', base: config.remixUrl },
  ]

  if (!config.json) {
    console.log(`Comparing:\n  - Datastar: ${config.datastarUrl}\n  - Remix 3:  ${config.remixUrl}`)
    console.log(`Warming up origins across ${PAGES.length} shared routes...`)
  }

  for (let target of targets) {
    for (let page of PAGES) {
      await fetch(`${target.base}${page.path}`, { signal: AbortSignal.timeout(15_000) }).catch(
        () => {},
      )
    }
  }

  let browser = await chromium.launch()
  try {
    let desktop: Record<string, Record<string, { cold: ColdSummary; warm: WarmSummary }>> = {}
    for (let page of PAGES) {
      desktop[page.label] = {}
      let samples: Record<string, LoadSample[]> = {
        [targets[0].name]: [],
        [targets[1].name]: [],
      }
      for (let run = 0; run < config.runs; run++) {
        let order = run % 2 === 0 ? targets : [targets[1], targets[0]]
        for (let target of order) {
          samples[target.name].push(
            await measureLoad(browser, `${target.base}${page.path}`, {
              viewport: { width: 1440, height: 900 },
              mobile: false,
              cpuThrottle: 1,
              measureWarm: true,
            }),
          )
        }
      }
      for (let target of targets) {
        desktop[page.label][target.name] = {
          cold: summarizeCold(samples[target.name]),
          warm: summarizeWarm(samples[target.name]),
        }
      }
    }

    let mobile: Record<string, Record<string, ColdSummary>> = {}
    if (!config.skipMobile) {
      for (let page of MOBILE_PAGES) {
        mobile[page.label] = {}
        let samples: Record<string, LoadSample[]> = {
          [targets[0].name]: [],
          [targets[1].name]: [],
        }
        for (let run = 0; run < config.runs; run++) {
          let order = run % 2 === 0 ? targets : [targets[1], targets[0]]
          for (let target of order) {
            samples[target.name].push(
              await measureLoad(browser, `${target.base}${page.path}`, {
                viewport: { width: 390, height: 844 },
                mobile: true,
                cpuThrottle: 4,
                measureWarm: false,
                network: {
                  offline: false,
                  latency: 40,
                  downloadThroughput: (10 * 1024 * 1024) / 8,
                  uploadThroughput: (3 * 1024 * 1024) / 8,
                },
              }),
            )
          }
        }
        for (let target of targets) {
          mobile[page.label][target.name] = summarizeCold(samples[target.name])
        }
      }
    }

    let inp: Record<string, Record<string, InpSummary>> = {}
    if (!config.skipInp) {
      for (let mode of ['desktop', 'mobile4x'] as const) {
        inp[mode] = {}
        for (let target of targets) {
          let runs: InpSample[] = []
          for (let i = 0; i < config.inpRuns; i++) {
            runs.push(await measureInp(browser, target, mode === 'mobile4x'))
          }
          inp[mode][target.name] = {
            medianMaxInpMs: round1(median(runs.map((r) => r.maxMs))),
            medianInteractionMs: round1(median(runs.map((r) => r.medianMs))),
          }
        }
      }
    }

    if (config.json) {
      console.log(JSON.stringify({ targets, runs: config.runs, desktop, mobile, inp }, null, 2))
    } else {
      printMarkdownTables(targets, config.runs, desktop, mobile, inp)
    }
  } finally {
    await browser.close()
  }
}

await main()
