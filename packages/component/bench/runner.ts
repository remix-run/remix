import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseArgs } from 'node:util'
import * as zlib from 'node:zlib'

import { chromium, type Browser, type CDPSession, type Page } from 'playwright'

const PORT = 44100
const BASE_URL = `http://localhost:${PORT}`
const REMIX_RESULTS_FILE = path.join(import.meta.dirname, '.remix-prev-results.json')
const LAST_ARGS_FILE = path.join(import.meta.dirname, '.last-args.json')
const MEASUREMENT_TIMEOUT_MS = 10000

interface SavedArgs {
  cpu: string
  runs: string
  warmups: string
  headed: boolean
  table: boolean
  profile: boolean
  allocProfile: boolean
  include10k: boolean
  framework: string[]
  benchmark: string[]
}

function saveArgs(saved: SavedArgs): void {
  fs.writeFileSync(LAST_ARGS_FILE, JSON.stringify(saved, null, 2))
}

function loadLastArgs(): SavedArgs | null {
  try {
    if (fs.existsSync(LAST_ARGS_FILE)) {
      return JSON.parse(fs.readFileSync(LAST_ARGS_FILE, 'utf-8'))
    }
  } catch {
    // Ignore invalid saved args
  }
  return null
}

let rawArgs = process.argv.slice(2)
let isRepeat = rawArgs[0] === 'repeat'
if (isRepeat) rawArgs = rawArgs.slice(1)
if (rawArgs[0] === '--') rawArgs = rawArgs.slice(1)

let { values: args } = parseArgs({
  args: rawArgs,
  options: {
    cpu: { type: 'string', default: '4' },
    runs: { type: 'string', default: '10' },
    warmups: { type: 'string', default: '3' },
    headed: { type: 'boolean', default: false },
    headless: { type: 'boolean', default: true },
    table: { type: 'boolean', default: false },
    profile: { type: 'boolean', default: false },
    'alloc-profile': { type: 'boolean', default: false },
    'include-10k': { type: 'boolean', default: false },
    framework: { type: 'string', multiple: true, short: 'f' },
    benchmark: { type: 'string', multiple: true, short: 'b' },
    json: { type: 'string' },
  },
})

if (isRepeat) {
  let savedArgs = loadLastArgs()
  if (!savedArgs) {
    console.error('No previous run found. Run a benchmark first.')
    process.exit(1)
  }
  args = {
    ...args,
    ...savedArgs,
    'alloc-profile': savedArgs.allocProfile,
    'include-10k': savedArgs.include10k,
  }
  console.log('Repeating with saved options:', savedArgs)
} else {
  saveArgs({
    cpu: args.cpu!,
    runs: args.runs!,
    warmups: args.warmups!,
    headed: Boolean(args.headed),
    table: Boolean(args.table),
    profile: Boolean(args.profile),
    allocProfile: Boolean(args['alloc-profile']),
    include10k: Boolean(args['include-10k']),
    framework: args.framework ?? [],
    benchmark: args.benchmark ?? [],
  })
}

let cpuThrottling = parseInt(args.cpu!, 10)
let benchmarkRuns = parseInt(args.runs!, 10)
let warmupRuns = parseInt(args.warmups!, 10)
let headless = args.headed ? false : Boolean(args.headless)
let useTable = Boolean(args.table)
let showProfile = Boolean(args.profile)
let showAllocProfile = Boolean(args['alloc-profile'])
let include10k = Boolean(args['include-10k'])
let frameworkFilter = args.framework ?? []
let benchmarkFilter = args.benchmark ?? []
let jsonOut = args.json

interface FunctionProfile {
  name: string
  time: number
  percentage: number
}

interface AllocationProfile {
  name: string
  bytes: number
  percentage: number
}

interface TimingResult {
  scripting: number
  render: number
  total: number
  profile?: FunctionProfile[]
  allocProfile?: AllocationProfile[]
}

interface MetricStats {
  times: number[]
  mean: number
  median: number
  min: number
  max: number
  p25: number
  p75: number
  iqr: number
}

interface BenchmarkResult {
  framework: string
  operation: string
  scripting: MetricStats
  render: MetricStats
  total: MetricStats
}

interface BundleStats {
  framework: string
  rawKB: number
  gzipKB: number
  brotliKB: number
  bootupMs: number
}

interface MemoryStats {
  framework: string
  readyMB: number
  afterCreate1kMB: number
  afterUpdate5xMB: number
  afterClearMB: number
  retainedMB: number
}

interface BeforeState {
  rowCount: number
  firstId: number | null
  secondId: number | null
  row998Id: number | null
  firstLabel: string
  ids: number[]
}

interface Operation {
  name: string
  optInOnly?: boolean
  eventType: 'click' | 'input'
  setup?: (page: Page) => Promise<void>
  captureBefore?: (page: Page) => Promise<BeforeState>
  action: (page: Page, cdp: CDPSession, collectPerf: boolean) => Promise<TimingResult>
  verify: (page: Page, before: BeforeState | undefined, framework: string) => Promise<void>
  teardown?: (page: Page) => Promise<void>
}

interface TraceEvent {
  name: string
  cat?: string
  ph?: string
  ts: number
  dur?: number
  pid?: number
  tid?: number
  args?: {
    data?: {
      type?: string
    }
  }
}

const RENDER_EVENT_NAMES = new Set([
  'UpdateLayoutTree',
  'Layout',
  'PrePaint',
  'Paint',
  'UpdateLayerTree',
  'Layerize',
  'CompositeLayers',
  'Commit',
])

function mergeIntervals(intervals: Array<[number, number]>): number {
  if (intervals.length === 0) return 0
  let sorted = [...intervals].sort((a, b) => a[0] - b[0])
  let total = 0
  let [curStart, curEnd] = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    let [start, end] = sorted[i]
    if (start <= curEnd) {
      if (end > curEnd) curEnd = end
    } else {
      total += curEnd - curStart
      curStart = start
      curEnd = end
    }
  }
  total += curEnd - curStart
  return total
}

function parseTraceTiming(
  traceEvents: TraceEvent[],
  eventType: 'click' | 'input',
  fallback: { scripting: number; total: number },
): { scripting: number; render: number; total: number } {
  traceEvents = [...traceEvents].sort((a, b) => a.ts - b.ts)
  let scriptEndEvent = traceEvents.find(
    (ev) => ev.name === 'bench:script-end' && ev.cat?.includes('blink.user_timing'),
  )
  if (!scriptEndEvent || scriptEndEvent.tid === undefined) {
    return {
      scripting: fallback.scripting,
      render: Math.max(0, fallback.total - fallback.scripting),
      total: fallback.total,
    }
  }

  let mainTid = scriptEndEvent.tid
  let scriptEndTs = scriptEndEvent.ts

  // Find the last EventDispatch matching eventType before scriptEndTs on the main thread
  let eventDispatches = traceEvents.filter(
    (ev) =>
      ev.tid === mainTid &&
      ev.name === 'EventDispatch' &&
      ev.args?.data?.type === eventType &&
      ev.ts <= scriptEndTs,
  )
  let dispatchEvent = eventDispatches.at(-1)
  let scriptingMs = dispatchEvent ? (scriptEndTs - dispatchEvent.ts) / 1000 : fallback.scripting

  // Find the first Commit (or CompositeLayers) after dispatchEvent and overlapping/after scriptEndTs
  let minCommitTs = dispatchEvent?.ts ?? 0
  let firstCommit = traceEvents.find(
    (ev) =>
      ev.tid === mainTid &&
      (ev.name === 'Commit' || ev.name === 'CompositeLayers') &&
      ev.ts >= minCommitTs &&
      ev.ts + (ev.dur ?? 0) >= scriptEndTs,
  )
  let frameEndLimit = firstCommit
    ? firstCommit.ts + (firstCommit.dur ?? 0)
    : scriptEndTs + fallback.total * 1000

  let intervals: Array<[number, number]> = []
  for (let ev of traceEvents) {
    if (ev.tid !== mainTid || !ev.dur || ev.dur <= 0) continue
    if (!RENDER_EVENT_NAMES.has(ev.name)) continue
    let start = Math.max(ev.ts, scriptEndTs)
    let end = Math.min(ev.ts + ev.dur, frameEndLimit)
    if (end > start) {
      intervals.push([start, end])
    }
  }

  let renderMs =
    intervals.length > 0
      ? mergeIntervals(intervals) / 1000
      : Math.max(0, fallback.total - scriptingMs)

  return {
    scripting: Math.max(0, scriptingMs),
    render: Math.max(0, renderMs),
    total: Math.max(0, scriptingMs + renderMs),
  }
}

async function performAndMeasure(
  page: Page,
  cdp: CDPSession,
  options: {
    eventType: 'click' | 'input'
    selector?: string
    inputText?: string
    operationName: string
    collectPerf: boolean
  },
): Promise<TimingResult> {
  let { eventType, selector, inputText, operationName, collectPerf } = options

  if (collectPerf) {
    await cdp.send('HeapProfiler.collectGarbage')
  }

  await page.evaluate(
    ({ evtType }) => {
      let w = window as any
      w.__benchResult = null
      let activeEvent: Event | null = null
      let start: number | null = null
      let finished = false

      function finish(t0: number) {
        if (finished) return
        finished = true
        performance.mark('bench:script-end')
        let scripting = performance.now() - t0
        requestAnimationFrame(() => {
          setTimeout(() => {
            w.__benchResult = {
              scripting,
              total: performance.now() - t0,
            }
          }, 0)
        })
      }

      let origStop = Event.prototype.stopPropagation
      Event.prototype.stopPropagation = function () {
        if (this === activeEvent && start !== null) {
          let t0 = start
          start = null
          queueMicrotask(() => queueMicrotask(() => finish(t0)))
        }
        return origStop.call(this)
      }

      let cap = (event: Event) => {
        if (!event.isTrusted) return
        activeEvent = event
        start = performance.now()
        finished = false
        performance.mark('bench:event-start')
      }
      let bub = (event: Event) => {
        if (!event.isTrusted || start === null) return
        let t0 = start
        start = null
        queueMicrotask(() => finish(t0))
      }
      window.addEventListener(evtType, cap, true)
      window.addEventListener(evtType, bub, false)
      w.__benchCleanup = () => {
        Event.prototype.stopPropagation = origStop
        window.removeEventListener(evtType, cap, true)
        window.removeEventListener(evtType, bub, false)
      }
    },
    { evtType: eventType },
  )

  let useTrace = !showProfile && !showAllocProfile
  let traceEvents: TraceEvent[] = []
  let tracingDonePromise: Promise<void> | null = null
  let onDataCollected: ((params: { value: any[] }) => void) | null = null

  if (useTrace) {
    onDataCollected = (params) => {
      traceEvents.push(...(params.value as TraceEvent[]))
    }
    cdp.on('Tracing.dataCollected', onDataCollected)
    tracingDonePromise = new Promise<void>((resolve) => {
      cdp.once('Tracing.tracingComplete', () => resolve())
    })
    await cdp.send('Tracing.start', {
      categories: 'blink.user_timing,devtools.timeline',
      options: 'sampling-frequency=10000',
    })
  }

  if (showProfile) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.start')
  }
  if (showAllocProfile) {
    await cdp.send('HeapProfiler.startSampling', {
      samplingInterval: 32768,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    })
  }

  if (eventType === 'click') {
    await page.click(selector!)
  } else {
    await page.keyboard.type(inputText ?? 'a')
  }

  let fallbackTiming: { scripting: number; total: number }
  let cpuProfileResult: any
  let allocProfileResult: any

  try {
    fallbackTiming = (await page.evaluate(
      ({ timeoutMs, opName, sel }) =>
        new Promise<{ scripting: number; total: number }>((resolve, reject) => {
          let w = window as any
          let start = performance.now()
          function cleanup() {
            if (w.__benchCleanup) {
              w.__benchCleanup()
              w.__benchCleanup = null
            }
          }
          function check() {
            if (w.__benchResult !== null) {
              cleanup()
              resolve(w.__benchResult)
              return
            }
            if (performance.now() - start > timeoutMs) {
              cleanup()
              reject(
                new Error(
                  `Timed out waiting for measurement after ${timeoutMs}ms (op="${opName}", selector="${sel}")`,
                ),
              )
              return
            }
            requestAnimationFrame(check)
          }
          requestAnimationFrame(check)
        }),
      { timeoutMs: MEASUREMENT_TIMEOUT_MS, opName: operationName, sel: selector ?? 'keyboard' },
    )) as { scripting: number; total: number }
  } finally {
    if (useTrace) {
      await cdp.send('Tracing.end')
      if (tracingDonePromise) await tracingDonePromise
      if (onDataCollected) cdp.off('Tracing.dataCollected', onDataCollected)
    }
    if (showProfile) {
      cpuProfileResult = await cdp.send('Profiler.stop').catch(() => null)
      await cdp.send('Profiler.disable').catch(() => undefined)
    }
    if (showAllocProfile) {
      allocProfileResult = await cdp.send('HeapProfiler.stopSampling').catch(() => null)
    }
  }

  let parsed = useTrace
    ? parseTraceTiming(traceEvents, eventType, fallbackTiming)
    : {
        scripting: fallbackTiming.scripting,
        render: Math.max(0, fallbackTiming.total - fallbackTiming.scripting),
        total: fallbackTiming.total,
      }

  let profileData: FunctionProfile[] | undefined
  if (showProfile && cpuProfileResult?.profile) {
    profileData = buildFunctionProfile(cpuProfileResult.profile)
  }

  let allocProfileData: AllocationProfile[] | undefined
  if (showAllocProfile && allocProfileResult?.profile) {
    allocProfileData = buildAllocationProfile(allocProfileResult.profile)
  }

  return { ...parsed, profile: profileData, allocProfile: allocProfileData }
}

function buildFunctionProfile(profile: any): FunctionProfile[] {
  let nodes = profile.nodes || []
  let samples = profile.samples || []
  let timeDeltas = profile.timeDeltas || []
  let functionTimes = new Map<number, number>()
  let functionNames = new Map<number, string>()

  for (let node of nodes) {
    let name = node.callFrame?.functionName || node.callFrame?.url || 'unknown'
    if (name.includes('node_modules')) continue
    functionNames.set(node.id, name)
  }

  let totalTime = 0
  for (let i = 0; i < samples.length; i++) {
    let sampleId = samples[i]
    let delta = timeDeltas[i] || 0
    totalTime += delta
    functionTimes.set(sampleId, (functionTimes.get(sampleId) || 0) + delta)
  }

  return Array.from(functionTimes.entries())
    .map(([id, time]) => ({
      name: functionNames.get(id) || 'unknown',
      time: time / 1000,
      percentage: totalTime > 0 ? (time / totalTime) * 100 : 0,
    }))
    .filter((item) => !item.name.includes('node_modules'))
    .sort((a, b) => b.time - a.time)
    .slice(0, 30)
}

function buildAllocationProfile(rawProfile: any): AllocationProfile[] {
  let bytesByName = new Map<string, number>()
  let totalBytes = 0

  function walk(node: any) {
    if (!node || typeof node !== 'object') return
    let selfSize = Number(node.selfSize || 0)
    let name =
      node.callFrame?.functionName || node.callFrame?.url || node.callFrame?.scriptId || 'unknown'
    if (!name.includes('node_modules')) {
      bytesByName.set(name, (bytesByName.get(name) || 0) + selfSize)
      totalBytes += selfSize
    }
    let children = Array.isArray(node.children) ? node.children : []
    for (let child of children) {
      walk(child)
    }
  }

  walk(rawProfile.head)

  return Array.from(bytesByName.entries())
    .map(([name, bytes]) => ({
      name,
      bytes,
      percentage: totalBytes > 0 ? (bytes / totalBytes) * 100 : 0,
    }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 30)
}

async function waitForIdle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestIdleCallback(() => resolve(), { timeout: 20 })
        })
      }),
  )
}

async function clickIdle(page: Page, selector: string): Promise<void> {
  await page.click(selector)
  await waitForIdle(page)
}

async function clear(page: Page): Promise<void> {
  await clickIdle(page, '#clear')
}

async function create1k(page: Page): Promise<void> {
  await clickIdle(page, '#run')
}

async function readTableState(page: Page): Promise<BeforeState> {
  return page.evaluate(() => {
    let rows = Array.from(document.querySelectorAll('tbody tr'))
    let ids = rows.map((tr) => Number(tr.children[0]?.textContent?.trim() || 0))
    return {
      rowCount: rows.length,
      firstId: ids[0] ?? null,
      secondId: ids[1] ?? null,
      row998Id: ids[998] ?? null,
      firstLabel: rows[0]?.children[1]?.textContent?.trim() ?? '',
      ids,
    }
  })
}

async function readDashboardRowIds(page: Page): Promise<BeforeState> {
  return page.evaluate(() => {
    let rows = Array.from(document.querySelectorAll('tbody tr'))
    let ids = rows.map((tr) => Number(tr.children[0]?.textContent?.trim() || 0))
    return {
      rowCount: rows.length,
      firstId: ids[0] ?? null,
      secondId: ids[1] ?? null,
      row998Id: null,
      firstLabel: rows[0]?.children[1]?.textContent?.trim() ?? '',
      ids,
    }
  })
}

function assertSameIdSet(
  framework: string,
  op: string,
  beforeIds: number[],
  afterIds: number[],
): void {
  if (beforeIds.length !== afterIds.length) {
    throw new Error(
      `[${framework}] ${op}: expected ${beforeIds.length} rows, got ${afterIds.length}`,
    )
  }
  let beforeSet = new Set(beforeIds)
  if (beforeSet.size !== afterIds.length) {
    throw new Error(`[${framework}] ${op}: duplicate or missing IDs detected`)
  }
  for (let id of afterIds) {
    if (!beforeSet.has(id)) {
      throw new Error(`[${framework}] ${op}: unexpected row ID ${id} after sort (rows recreated?)`)
    }
  }
}

function assertSortedLabels(
  framework: string,
  op: string,
  labels: string[],
  ascending: boolean,
): void {
  for (let i = 0; i < labels.length - 1; i++) {
    let cmp = labels[i].localeCompare(labels[i + 1])
    if (ascending ? cmp > 0 : cmp < 0) {
      throw new Error(
        `[${framework}] ${op}: labels out of order at index ${i}: "${labels[i]}" vs "${labels[i + 1]}"`,
      )
    }
  }
}

const operations: Operation[] = [
  {
    name: 'create1k',
    eventType: 'click',
    setup: clear,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#run',
        operationName: 'create1k',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let count = await page.locator('tbody tr').count()
      if (count !== 1000) throw new Error(`[${fw}] create1k: expected 1000 rows, got ${count}`)
    },
  },
  {
    name: 'create10k',
    optInOnly: true,
    eventType: 'click',
    setup: clear,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#runlots',
        operationName: 'create10k',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let count = await page.locator('tbody tr').count()
      if (count !== 10000) throw new Error(`[${fw}] create10k: expected 10000 rows, got ${count}`)
    },
    teardown: clear,
  },
  {
    name: 'append1k',
    eventType: 'click',
    setup: create1k,
    captureBefore: readTableState,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#add',
        operationName: 'append1k',
        collectPerf,
      }),
    verify: async (page, before, fw) => {
      let after = await readTableState(page)
      if (after.rowCount !== 2000) {
        throw new Error(`[${fw}] append1k: expected 2000 rows, got ${after.rowCount}`)
      }
      if (after.firstId !== before?.firstId) {
        throw new Error(`[${fw}] append1k: first row ID changed`)
      }
    },
    teardown: clear,
  },
  {
    name: 'update',
    eventType: 'click',
    setup: create1k,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#update',
        operationName: 'update',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let check = await page.evaluate(() => {
        let rows = document.querySelectorAll('tbody tr')
        return {
          count: rows.length,
          row0: rows[0]?.children[1]?.textContent ?? '',
          row1: rows[1]?.children[1]?.textContent ?? '',
          row10: rows[10]?.children[1]?.textContent ?? '',
        }
      })
      if (check.count !== 1000) throw new Error(`[${fw}] update: expected 1000 rows`)
      if (
        !check.row0.endsWith(' !!!') ||
        !check.row10.endsWith(' !!!') ||
        check.row1.endsWith(' !!!')
      ) {
        throw new Error(`[${fw}] update: unexpected labels: ${JSON.stringify(check)}`)
      }
    },
    teardown: clear,
  },
  {
    name: 'clear',
    eventType: 'click',
    setup: create1k,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#clear',
        operationName: 'clear',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let count = await page.locator('tbody tr').count()
      if (count !== 0) throw new Error(`[${fw}] clear: expected 0 rows, got ${count}`)
    },
  },
  {
    name: 'swapRows',
    eventType: 'click',
    setup: create1k,
    captureBefore: readTableState,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#swaprows',
        operationName: 'swapRows',
        collectPerf,
      }),
    verify: async (page, before, fw) => {
      let after = await readTableState(page)
      if (after.rowCount !== 1000) throw new Error(`[${fw}] swapRows: expected 1000 rows`)
      if (after.secondId !== before?.row998Id || after.row998Id !== before?.secondId) {
        throw new Error(`[${fw}] swapRows: rows 1 and 998 did not swap`)
      }
    },
    teardown: clear,
  },
  {
    name: 'selectRow',
    eventType: 'click',
    setup: create1k,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: 'tbody tr:first-child td.col-md-4 a',
        operationName: 'selectRow',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let info = await page.evaluate(() => ({
        firstSelected: document.querySelector('tbody tr:first-child')?.classList.contains('danger'),
        totalSelected: document.querySelectorAll('tbody tr.danger').length,
      }))
      if (!info.firstSelected || info.totalSelected !== 1) {
        throw new Error(
          `[${fw}] selectRow: expected first row selected, got ${JSON.stringify(info)}`,
        )
      }
    },
    teardown: clear,
  },
  {
    name: 'selectRowMove',
    eventType: 'click',
    setup: async (page) => {
      await create1k(page)
      await clickIdle(page, 'tbody tr:first-child td.col-md-4 a')
    },
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: 'tbody tr:nth-child(5) td.col-md-4 a',
        operationName: 'selectRowMove',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let info = await page.evaluate(() => ({
        firstSelected: document.querySelector('tbody tr:first-child')?.classList.contains('danger'),
        fifthSelected: document
          .querySelector('tbody tr:nth-child(5)')
          ?.classList.contains('danger'),
        totalSelected: document.querySelectorAll('tbody tr.danger').length,
      }))
      if (info.firstSelected || !info.fifthSelected || info.totalSelected !== 1) {
        throw new Error(
          `[${fw}] selectRowMove: expected selection move, got ${JSON.stringify(info)}`,
        )
      }
    },
    teardown: clear,
  },
  {
    name: 'removeRow',
    eventType: 'click',
    setup: create1k,
    captureBefore: readTableState,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: 'tbody tr:first-child td.col-md-1 a',
        operationName: 'removeRow',
        collectPerf,
      }),
    verify: async (page, before, fw) => {
      let after = await readTableState(page)
      if (after.rowCount !== 999 || after.firstId === before?.firstId) {
        throw new Error(`[${fw}] removeRow: expected 999 rows and removed first row`)
      }
    },
    teardown: clear,
  },
  {
    name: 'replace1k',
    eventType: 'click',
    setup: create1k,
    captureBefore: readTableState,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#run',
        operationName: 'replace1k',
        collectPerf,
      }),
    verify: async (page, before, fw) => {
      let after = await readTableState(page)
      if (after.rowCount !== 1000 || after.firstId === before?.firstId) {
        throw new Error(`[${fw}] replace1k: expected 1000 new rows`)
      }
    },
    teardown: clear,
  },
  {
    name: 'sortAsc',
    eventType: 'click',
    setup: create1k,
    captureBefore: readTableState,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#sortasc',
        operationName: 'sortAsc',
        collectPerf,
      }),
    verify: async (page, before, fw) => {
      let after = await page.evaluate(() => {
        let rows = Array.from(document.querySelectorAll('tbody tr'))
        return {
          ids: rows.map((tr) => Number(tr.children[0]?.textContent?.trim() || 0)),
          labels: rows.map((tr) => tr.children[1]?.textContent?.trim() ?? ''),
        }
      })
      assertSameIdSet(fw, 'sortAsc', before!.ids, after.ids)
      assertSortedLabels(fw, 'sortAsc', after.labels, true)
    },
    teardown: clear,
  },
  {
    name: 'sortDesc',
    eventType: 'click',
    setup: create1k,
    captureBefore: readTableState,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#sortdesc',
        operationName: 'sortDesc',
        collectPerf,
      }),
    verify: async (page, before, fw) => {
      let after = await page.evaluate(() => {
        let rows = Array.from(document.querySelectorAll('tbody tr'))
        return {
          ids: rows.map((tr) => Number(tr.children[0]?.textContent?.trim() || 0)),
          labels: rows.map((tr) => tr.children[1]?.textContent?.trim() ?? ''),
        }
      })
      assertSameIdSet(fw, 'sortDesc', before!.ids, after.ids)
      assertSortedLabels(fw, 'sortDesc', after.labels, false)
    },
    teardown: clear,
  },
  {
    name: 'switchToDashboard',
    eventType: 'click',
    setup: create1k,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#switchToDashboard',
        operationName: 'switchToDashboard',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let info = await page.evaluate(() => ({
        h1: document.querySelector('h1')?.textContent?.trim(),
        cards: document.querySelectorAll('.metric-card').length,
        rows: document.querySelectorAll('tbody tr').length,
      }))
      if (info.h1 !== 'Dashboard' || info.cards !== 4 || info.rows !== 300) {
        throw new Error(`[${fw}] switchToDashboard: unexpected DOM ${JSON.stringify(info)}`)
      }
    },
    teardown: async (page) => {
      await clickIdle(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'renderDashboard',
    eventType: 'click',
    setup: clear,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#switchToDashboard',
        operationName: 'renderDashboard',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let info = await page.evaluate(() => ({
        h1: document.querySelector('h1')?.textContent?.trim(),
        cards: document.querySelectorAll('.metric-card').length,
        rows: document.querySelectorAll('tbody tr').length,
      }))
      if (info.h1 !== 'Dashboard' || info.cards !== 4 || info.rows !== 300) {
        throw new Error(`[${fw}] renderDashboard: unexpected DOM ${JSON.stringify(info)}`)
      }
    },
    teardown: async (page) => {
      await clickIdle(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'teardownDashboard',
    eventType: 'click',
    setup: async (page) => {
      await clear(page)
      await clickIdle(page, '#switchToDashboard')
    },
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#switchToTable',
        operationName: 'teardownDashboard',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let hasRun = await page.locator('#run').count()
      let rows = await page.locator('tbody tr').count()
      if (hasRun !== 1 || rows !== 0) {
        throw new Error(`[${fw}] teardownDashboard: expected table view with 0 rows`)
      }
    },
    teardown: clear,
  },
  {
    name: 'sortDashboardAsc',
    eventType: 'click',
    setup: async (page) => {
      await clear(page)
      await clickIdle(page, '#switchToDashboard')
    },
    captureBefore: readDashboardRowIds,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#sortDashboardAsc',
        operationName: 'sortDashboardAsc',
        collectPerf,
      }),
    verify: async (page, before, fw) => {
      let after = await page.evaluate(() => {
        let rows = Array.from(document.querySelectorAll('tbody tr'))
        return {
          ids: rows.map((tr) => Number(tr.children[0]?.textContent?.trim() || 0)),
          labels: rows.map((tr) => tr.children[1]?.textContent?.trim() ?? ''),
        }
      })
      assertSameIdSet(fw, 'sortDashboardAsc', before!.ids, after.ids)
      assertSortedLabels(fw, 'sortDashboardAsc', after.labels, true)
    },
    teardown: async (page) => {
      await clickIdle(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'sortDashboardDesc',
    eventType: 'click',
    setup: async (page) => {
      await clear(page)
      await clickIdle(page, '#switchToDashboard')
    },
    captureBefore: readDashboardRowIds,
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '#sortDashboardDesc',
        operationName: 'sortDashboardDesc',
        collectPerf,
      }),
    verify: async (page, before, fw) => {
      let after = await page.evaluate(() => {
        let rows = Array.from(document.querySelectorAll('tbody tr'))
        return {
          ids: rows.map((tr) => Number(tr.children[0]?.textContent?.trim() || 0)),
          labels: rows.map((tr) => tr.children[1]?.textContent?.trim() ?? ''),
        }
      })
      assertSameIdSet(fw, 'sortDashboardDesc', before!.ids, after.ids)
      assertSortedLabels(fw, 'sortDashboardDesc', after.labels, false)
    },
    teardown: async (page) => {
      await clickIdle(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'toggleMetricCard',
    eventType: 'click',
    setup: async (page) => {
      await clear(page)
      await clickIdle(page, '#switchToDashboard')
    },
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: '.metric-card:first-child',
        operationName: 'toggleMetricCard',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let count = await page.locator('.metric-card.selected').count()
      if (count !== 1) {
        throw new Error(`[${fw}] toggleMetricCard: expected 1 selected card, got ${count}`)
      }
    },
    teardown: async (page) => {
      await clickIdle(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'toggleDropdown',
    eventType: 'click',
    setup: async (page) => {
      await clear(page)
      await clickIdle(page, '#switchToDashboard')
    },
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: 'tbody tr:first-child td:last-child button',
        operationName: 'toggleDropdown',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let text = await page.locator('tbody tr:first-child td:last-child').textContent()
      if (!text?.includes('View Details')) {
        throw new Error(`[${fw}] toggleDropdown: dropdown menu did not open`)
      }
      let isSelected = await page
        .locator('tbody tr:first-child')
        .evaluate((tr) => tr.classList.contains('danger'))
      if (isSelected) {
        throw new Error(`[${fw}] toggleDropdown: row became selected when toggling dropdown`)
      }
    },
    teardown: async (page) => {
      await clickIdle(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'selectDashboardRow',
    eventType: 'click',
    setup: async (page) => {
      await clear(page)
      await clickIdle(page, '#switchToDashboard')
    },
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'click',
        selector: 'tbody tr:first-child td:first-child',
        operationName: 'selectDashboardRow',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let selected = await page.evaluate(() =>
        document.querySelector('tbody tr:first-child')?.classList.contains('danger'),
      )
      if (!selected) {
        throw new Error(`[${fw}] selectDashboardRow: expected first row selected`)
      }
    },
    teardown: async (page) => {
      await clickIdle(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'typeSearchInput',
    eventType: 'input',
    setup: async (page) => {
      await clear(page)
      await clickIdle(page, '#switchToDashboard')
      await clickIdle(page, 'input[placeholder="Search..."]')
    },
    action: (page, cdp, collectPerf) =>
      performAndMeasure(page, cdp, {
        eventType: 'input',
        inputText: 'a',
        operationName: 'typeSearchInput',
        collectPerf,
      }),
    verify: async (page, _before, fw) => {
      let val = await page.locator('input[placeholder="Search..."]').inputValue()
      if (val !== 'a') {
        throw new Error(`[${fw}] typeSearchInput: expected input value "a", got "${val}"`)
      }
    },
    teardown: async (page) => {
      await clickIdle(page, '#switchToTable')
      await clear(page)
    },
  },
]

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

function getFrameworks(): string[] {
  let frameworksDir = path.join(import.meta.dirname, 'frameworks')
  let entries = fs.readdirSync(frameworksDir, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

function saveRemixResults(results: BenchmarkResult[]): void {
  let remixResults = results.filter((r) => r.framework === 'remix')
  if (remixResults.length === 0) return

  let merged = new Map<string, BenchmarkResult>()
  for (let prev of loadPreviousRemixResults()) {
    merged.set(prev.operation, { ...prev, framework: 'remix' })
  }
  for (let result of remixResults) {
    merged.set(result.operation, result)
  }

  fs.writeFileSync(REMIX_RESULTS_FILE, JSON.stringify([...merged.values()], null, 2))
}

function loadPreviousRemixResults(): BenchmarkResult[] {
  try {
    if (fs.existsSync(REMIX_RESULTS_FILE)) {
      let data = fs.readFileSync(REMIX_RESULTS_FILE, 'utf-8')
      let results: BenchmarkResult[] = JSON.parse(data)
      return results.map((r) => ({ ...r, framework: 'remix (prev)' }))
    }
  } catch {
    // Ignore errors
  }
  return []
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

function calcStats(times: number[]): MetricStats {
  let sorted = [...times].sort((a, b) => a - b)
  let p25 = quantile(sorted, 0.25)
  let p75 = quantile(sorted, 0.75)
  return {
    times,
    mean: times.reduce((a, b) => a + b, 0) / times.length,
    median: quantile(sorted, 0.5),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    p25,
    p75,
    iqr: p75 - p25,
  }
}

async function measureOperation(
  page: Page,
  cdp: CDPSession,
  operation: Operation,
  framework: string,
  collectPerf: boolean,
): Promise<TimingResult> {
  if (operation.setup) {
    await operation.setup(page)
  }
  await waitForIdle(page)

  let before = operation.captureBefore ? await operation.captureBefore(page) : undefined
  let timing = await operation.action(page, cdp, collectPerf)

  await operation.verify(page, before, framework)

  if (operation.teardown) {
    await operation.teardown(page)
  }
  await waitForIdle(page)

  return timing
}

async function runFrameworkOperation(
  browser: Browser,
  framework: string,
  operation: Operation,
): Promise<{
  result: BenchmarkResult
  profiles: FunctionProfile[][]
  allocProfiles: AllocationProfile[][]
}> {
  let context = await browser.newContext()
  let page = await context.newPage()
  let cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottling })
  await cdp.send('HeapProfiler.enable')

  let errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  try {
    let url = `${BASE_URL}/${framework}/index.html`
    let response = await page.goto(url, { waitUntil: 'domcontentloaded' })
    if (!response || response.status() >= 400) {
      throw new Error(`Failed to load ${url} (status ${response?.status()})`)
    }
    await page.waitForSelector('#run')

    for (let i = 0; i < warmupRuns; i++) {
      await measureOperation(page, cdp, operation, framework, false)
    }

    let scriptingTimes: number[] = []
    let renderTimes: number[] = []
    let totalTimes: number[] = []
    let profiles: FunctionProfile[][] = []
    let allocProfiles: AllocationProfile[][] = []

    for (let i = 0; i < benchmarkRuns; i++) {
      let timing = await measureOperation(page, cdp, operation, framework, true)
      scriptingTimes.push(timing.scripting)
      renderTimes.push(timing.render)
      totalTimes.push(timing.total)
      if (showProfile && timing.profile) profiles.push(timing.profile)
      if (showAllocProfile && timing.allocProfile) allocProfiles.push(timing.allocProfile)
    }

    if (errors.length > 0) {
      throw new Error(`[${framework}] ${operation.name} page errors:\n  ${errors.join('\n  ')}`)
    }

    return {
      result: {
        framework,
        operation: operation.name,
        scripting: calcStats(scriptingTimes),
        render: calcStats(renderTimes),
        total: calcStats(totalTimes),
      },
      profiles,
      allocProfiles,
    }
  } finally {
    await context.close()
  }
}

function measureBundleSizes(framework: string): {
  rawKB: number
  gzipKB: number
  brotliKB: number
} {
  let filePath = path.join(import.meta.dirname, 'frameworks', framework, 'dist', 'index.js')
  let buf = fs.readFileSync(filePath)
  return {
    rawKB: buf.byteLength / 1024,
    gzipKB: zlib.gzipSync(buf).byteLength / 1024,
    brotliKB: zlib.brotliCompressSync(buf).byteLength / 1024,
  }
}

async function measureBootupMs(browser: Browser, framework: string): Promise<number> {
  let samples: number[] = []
  for (let i = 0; i < 3; i++) {
    let context = await browser.newContext()
    let page = await context.newPage()
    let cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottling })
    try {
      let start = performance.now()
      await page.goto(`${BASE_URL}/${framework}/index.html`, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('#run')
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
      samples.push(performance.now() - start)
    } finally {
      await context.close()
    }
  }
  return calcStats(samples).median
}

async function measureMemoryStats(browser: Browser, framework: string): Promise<MemoryStats> {
  let context = await browser.newContext()
  let page = await context.newPage()
  let cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottling })
  await cdp.send('Performance.enable')
  await cdp.send('HeapProfiler.enable')

  async function readHeapMB(): Promise<number> {
    await cdp.send('HeapProfiler.collectGarbage')
    let { metrics } = await cdp.send('Performance.getMetrics')
    let bytes = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0
    return bytes / (1024 * 1024)
  }

  try {
    await page.goto(`${BASE_URL}/${framework}/index.html`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#run')
    await waitForIdle(page)
    let readyMB = await readHeapMB()

    await clickIdle(page, '#run')
    let afterCreate1kMB = await readHeapMB()

    for (let i = 0; i < 5; i++) {
      await clickIdle(page, '#update')
    }
    let afterUpdate5xMB = await readHeapMB()

    await clickIdle(page, '#clear')
    let afterClearMB = await readHeapMB()

    return {
      framework,
      readyMB,
      afterCreate1kMB,
      afterUpdate5xMB,
      afterClearMB,
      retainedMB: afterClearMB - readyMB,
    }
  } finally {
    await context.close()
  }
}

function aggregateProfiles(profiles: FunctionProfile[][]): FunctionProfile[] | null {
  if (profiles.length === 0) return null
  let functionMap = new Map<string, number[]>()
  for (let profile of profiles) {
    for (let func of profile) {
      if (!functionMap.has(func.name)) functionMap.set(func.name, [])
      functionMap.get(func.name)!.push(func.time)
    }
  }

  let aggregated: FunctionProfile[] = []
  for (let [name, times] of functionMap.entries()) {
    let sorted = [...times].sort((a, b) => a - b)
    let median = sorted[Math.floor(sorted.length / 2)]
    let percentages: number[] = []
    for (let profile of profiles) {
      let func = profile.find((f) => f.name === name)
      if (func) percentages.push(func.percentage)
    }
    let avgPercentage =
      percentages.length > 0 ? percentages.reduce((a, b) => a + b, 0) / percentages.length : 0
    aggregated.push({ name, time: median, percentage: avgPercentage })
  }
  return aggregated.sort((a, b) => b.time - a.time).slice(0, 30)
}

function aggregateAllocationProfiles(profiles: AllocationProfile[][]): AllocationProfile[] | null {
  if (profiles.length === 0) return null
  let functionMap = new Map<string, number[]>()
  for (let profile of profiles) {
    for (let func of profile) {
      if (!functionMap.has(func.name)) functionMap.set(func.name, [])
      functionMap.get(func.name)!.push(func.bytes)
    }
  }

  let aggregated: AllocationProfile[] = []
  for (let [name, bytes] of functionMap.entries()) {
    let sorted = [...bytes].sort((a, b) => a - b)
    let median = sorted[Math.floor(sorted.length / 2)]
    let percentages: number[] = []
    for (let profile of profiles) {
      let func = profile.find((f) => f.name === name)
      if (func) percentages.push(func.percentage)
    }
    let avgPercentage =
      percentages.length > 0 ? percentages.reduce((a, b) => a + b, 0) / percentages.length : 0
    aggregated.push({ name, bytes: median, percentage: avgPercentage })
  }
  return aggregated.sort((a, b) => b.bytes - a.bytes).slice(0, 30)
}

function printProfileTable(profile: FunctionProfile[], operationName: string): void {
  if (profile.length === 0) return
  console.log(`\n${operationName}`)
  console.log('Top functions by self time (median):')
  console.log('═'.repeat(90))
  console.log(`${'Function'.padEnd(70)} ${'Time (ms)'.padStart(10)} ${'%'.padStart(8)}`)
  console.log('─'.repeat(90))
  for (let item of profile) {
    let name = item.name.length > 68 ? '...' + item.name.slice(-65) : item.name
    console.log(
      `${name.padEnd(70)} ${item.time.toFixed(2).padStart(10)} ${item.percentage.toFixed(1).padStart(7)}%`,
    )
  }
  console.log('═'.repeat(90))
}

function printAllocationProfileTable(profile: AllocationProfile[], operationName: string): void {
  if (profile.length === 0) return
  console.log(`\n${operationName}`)
  console.log('Top functions by allocated heap (median):')
  console.log('═'.repeat(100))
  console.log(
    `${'Function'.padEnd(68)} ${'Bytes'.padStart(14)} ${'KB'.padStart(10)} ${'%'.padStart(8)}`,
  )
  console.log('─'.repeat(100))
  for (let item of profile) {
    let name = item.name.length > 66 ? '...' + item.name.slice(-63) : item.name
    let kb = item.bytes / 1024
    console.log(
      `${name.padEnd(68)} ${item.bytes.toFixed(0).padStart(14)} ${kb.toFixed(2).padStart(10)} ${item.percentage.toFixed(1).padStart(7)}%`,
    )
  }
  console.log('═'.repeat(100))
}

const RESET = '\x1b[0m'
const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const WHITE = '\x1b[97m'
const BG_GRAY = '\x1b[48;5;240m'
const DIM = '\x1b[2m'

function printBarGraph(allResults: BenchmarkResult[]): void {
  let operationNames = [...new Set(allResults.map((r) => r.operation))]
  let frameworks = [...new Set(allResults.map((r) => r.framework))]
  let hasRemix = frameworks.includes('remix')
  if (hasRemix) {
    frameworks = ['remix', ...frameworks.filter((f) => f !== 'remix')]
  }

  let termWidth = Math.min(process.stdout.columns || 100, 120)
  let maxNameLen = Math.max(...frameworks.map((f) => f.length))
  let labelWidth = maxNameLen + 4
  let suffixWidth = 34
  let barMaxWidth = Math.max(20, termWidth - labelWidth - suffixWidth)

  for (let opName of operationNames) {
    console.log(`${DIM}${opName}${RESET}`)
    let opResults = allResults.filter((r) => r.operation === opName)
    let opMax = Math.max(0.01, ...opResults.map((r) => r.total.median))
    let remixResult = hasRemix ? opResults.find((r) => r.framework === 'remix') : null
    let remixTotal = remixResult ? remixResult.total.median : null

    for (let fw of frameworks) {
      let result = opResults.find((r) => r.framework === fw)
      let scriptingValue = result ? result.scripting.median : 0
      let totalValue = result ? result.total.median : 0
      let iqrValue = result ? result.total.iqr : 0

      let scriptingBarLen = Math.round((scriptingValue / opMax) * barMaxWidth)
      let totalBarLen = Math.round((totalValue / opMax) * barMaxWidth)
      let remainingBarLen = Math.max(0, totalBarLen - scriptingBarLen)

      let scriptingBar = '█'.repeat(scriptingBarLen)
      let remainingBar = '█'.repeat(remainingBarLen)
      let scriptingText = ` ${scriptingValue.toFixed(1).padStart(5)} `

      let totalSuffix = `${totalValue.toFixed(1)}±${iqrValue.toFixed(1)}`
      if (fw !== 'remix' && remixTotal !== null && remixTotal > 0) {
        let ratio = totalValue / remixTotal
        let color = ratio < 0.95 ? RED : ratio > 1.05 ? GREEN : ''
        totalSuffix += ` ${color}(${ratio.toFixed(2)}x)${color ? RESET : ''}`
      }

      let label = ('  ' + fw + ':').padEnd(labelWidth)
      console.log(
        `${label}${YELLOW}${scriptingBar}${RESET}${BG_GRAY}${WHITE}${scriptingText}${RESET}${remainingBar} ${totalSuffix}`,
      )
    }
    console.log('')
  }
}

function printTable(allResults: BenchmarkResult[]): void {
  let operationNames = [...new Set(allResults.map((r) => r.operation))]
  let frameworks = [...new Set(allResults.map((r) => r.framework))]
  if (frameworks.includes('remix')) {
    frameworks = ['remix', ...frameworks.filter((f) => f !== 'remix')]
  }

  let scriptingData: Record<string, Record<string, string>> = {}
  let totalData: Record<string, Record<string, string>> = {}

  for (let opName of operationNames) {
    let remixResult = allResults.find((r) => r.framework === 'remix' && r.operation === opName)
    let remixScripting = remixResult?.scripting.median ?? 0
    let remixTotal = remixResult?.total.median ?? 0

    let otherScripting = frameworks
      .filter((fw) => fw !== 'remix')
      .map(
        (fw) =>
          allResults.find((r) => r.framework === fw && r.operation === opName)?.scripting.median ??
          0,
      )
      .filter((v) => v > 0)
    let otherTotal = frameworks
      .filter((fw) => fw !== 'remix')
      .map(
        (fw) =>
          allResults.find((r) => r.framework === fw && r.operation === opName)?.total.median ?? 0,
      )
      .filter((v) => v > 0)

    let slowScripting =
      remixScripting > 0 &&
      otherScripting.length > 0 &&
      remixScripting > Math.min(...otherScripting) * 2
    let slowTotal =
      remixTotal > 0 && otherTotal.length > 0 && remixTotal > Math.min(...otherTotal) * 1.2

    let sKey = slowScripting ? `${opName} 🚩` : opName
    let tKey = slowTotal ? `${opName} 🚩` : opName
    scriptingData[sKey] = {}
    totalData[tKey] = {}

    for (let fw of frameworks) {
      let r = allResults.find((x) => x.framework === fw && x.operation === opName)
      scriptingData[sKey][fw] = r
        ? `${r.scripting.median.toFixed(1)} (±${r.scripting.iqr.toFixed(1)})`
        : '-'
      totalData[tKey][fw] = r ? `${r.total.median.toFixed(1)} (±${r.total.iqr.toFixed(1)})` : '-'
    }
  }

  console.log('Scripting Time (ms, median ± IQR):')
  console.table(scriptingData)
  console.log('\nTotal Active Time (ms, scripting + render, median ± IQR):')
  console.table(totalData)
}

function printSummaryTables(
  allResults: BenchmarkResult[],
  bundleStats: BundleStats[],
  memoryStats: MemoryStats[],
): void {
  let frameworks = [...new Set(allResults.map((r) => r.framework))]
  let operationNames = [...new Set(allResults.map((r) => r.operation))]

  if (operationNames.length > 1) {
    let remixMap = new Map(
      allResults.filter((r) => r.framework === 'remix').map((r) => [r.operation, r]),
    )
    let remixTotalGeo =
      remixMap.size === operationNames.length
        ? Math.exp(
            operationNames.reduce(
              (acc, op) => acc + Math.log(Math.max(0.01, remixMap.get(op)!.total.median)),
              0,
            ) / operationNames.length,
          )
        : 0
    let remixScriptGeo =
      remixMap.size === operationNames.length
        ? Math.exp(
            operationNames.reduce(
              (acc, op) => acc + Math.log(Math.max(0.01, remixMap.get(op)!.scripting.median)),
              0,
            ) / operationNames.length,
          )
        : 0

    let summary: Record<string, Record<string, string | number>> = {}
    let sortedFws = [...frameworks].sort((a, b) => {
      let aRes = allResults.filter((r) => r.framework === a)
      let bRes = allResults.filter((r) => r.framework === b)
      let aGeo = Math.exp(
        aRes.reduce((acc, r) => acc + Math.log(Math.max(0.01, r.total.median)), 0) / aRes.length,
      )
      let bGeo = Math.exp(
        bRes.reduce((acc, r) => acc + Math.log(Math.max(0.01, r.total.median)), 0) / bRes.length,
      )
      return aGeo - bGeo
    })

    for (let fw of sortedFws) {
      let fwRes = allResults.filter((r) => r.framework === fw)
      if (fwRes.length !== operationNames.length) continue
      let scriptGeo = Math.exp(
        fwRes.reduce((acc, r) => acc + Math.log(Math.max(0.01, r.scripting.median)), 0) /
          fwRes.length,
      )
      let totalGeo = Math.exp(
        fwRes.reduce((acc, r) => acc + Math.log(Math.max(0.01, r.total.median)), 0) / fwRes.length,
      )
      summary[fw] = {
        'Script Geomean (ms)': Number(scriptGeo.toFixed(2)),
        'Script vs remix': remixScriptGeo > 0 ? `${(scriptGeo / remixScriptGeo).toFixed(2)}x` : '-',
        'Total Geomean (ms)': Number(totalGeo.toFixed(2)),
        'Total vs remix': remixTotalGeo > 0 ? `${(totalGeo / remixTotalGeo).toFixed(2)}x` : '-',
      }
    }
    console.log('\nGeometric Mean Across All Measured Operations:')
    console.table(summary)
  }

  if (bundleStats.length > 0) {
    let bundleTable: Record<string, Record<string, number>> = {}
    for (let b of [...bundleStats].sort((a, b) => a.gzipKB - b.gzipKB)) {
      bundleTable[b.framework] = {
        'Raw (KB)': Number(b.rawKB.toFixed(2)),
        'Gzip (KB)': Number(b.gzipKB.toFixed(2)),
        'Brotli (KB)': Number(b.brotliKB.toFixed(2)),
        'Bootup (ms)': Number(b.bootupMs.toFixed(2)),
      }
    }
    console.log('\nBundle Size & Bootup:')
    console.table(bundleTable)
  }

  if (memoryStats.length > 0) {
    let memTable: Record<string, Record<string, number>> = {}
    for (let m of [...memoryStats].sort((a, b) => a.afterCreate1kMB - b.afterCreate1kMB)) {
      memTable[m.framework] = {
        'Ready (MB)': Number(m.readyMB.toFixed(2)),
        'After 1k (MB)': Number(m.afterCreate1kMB.toFixed(2)),
        'After 5x Update (MB)': Number(m.afterUpdate5xMB.toFixed(2)),
        'After Clear (MB)': Number(m.afterClearMB.toFixed(2)),
        'Retained (MB)': Number(m.retainedMB.toFixed(2)),
      }
    }
    console.log('\nPost-GC JS Heap Footprint:')
    console.table(memTable)
  }
}

async function main(): Promise<void> {
  let server: ChildProcess | null = null
  let browser: Browser | null = null

  try {
    let allFrameworks = getFrameworks()
    let frameworks = allFrameworks

    if (frameworkFilter.length > 0) {
      let invalid = frameworkFilter.filter((f) => !allFrameworks.includes(f))
      if (invalid.length > 0) {
        console.error(`Error: Invalid framework(s): ${invalid.join(', ')}`)
        console.error(`Available frameworks: ${allFrameworks.join(', ')}`)
        process.exit(1)
      }
      frameworks = frameworkFilter
    }

    if (showProfile || showAllocProfile) {
      let sampleBundle = fs.readFileSync(
        path.join(import.meta.dirname, 'frameworks', frameworks[0], 'dist', 'index.js'),
        'utf-8',
      )
      if (!sampleBundle.includes('\n') || sampleBundle.split('\n').length < 20) {
        console.warn(
          'Warning: dist/index.js appears minified. For readable function profiles, run `pnpm run build-frameworks:profile` first.',
        )
      }
    }

    let filteredOperations =
      benchmarkFilter.length > 0
        ? operations.filter((op) => benchmarkFilter.some((f) => op.name.includes(f)))
        : operations.filter((op) => include10k || !op.optInOnly)

    console.log('Starting benchmark server...')
    server = await startServer()

    console.log('Launching browser...')
    browser = await chromium.launch({ headless })

    console.log(`Benchmarking ${frameworks.length} frameworks: ${frameworks.join(', ')}`)
    console.log(`${warmupRuns} warmup runs, ${benchmarkRuns} measured runs per operation`)
    console.log(`CPU throttling: ${cpuThrottling}x`)
    console.log('')

    let allResults: BenchmarkResult[] = []
    let allProfiles = new Map<string, FunctionProfile[][]>()
    let allAllocProfiles = new Map<string, AllocationProfile[][]>()

    for (let opIdx = 0; opIdx < filteredOperations.length; opIdx++) {
      let operation = filteredOperations[opIdx]
      // Rotate framework execution order per operation to avoid thermal/background bias
      let offset = opIdx % frameworks.length
      let rotated = [...frameworks.slice(offset), ...frameworks.slice(0, offset)]
      process.stdout.write(`  ${operation.name}: `)

      for (let fw of rotated) {
        let { result, profiles, allocProfiles } = await runFrameworkOperation(
          browser,
          fw,
          operation,
        )
        allResults.push(result)
        if (showProfile && profiles.length > 0) {
          allProfiles.set(`${fw}-${operation.name}`, profiles)
        }
        if (showAllocProfile && allocProfiles.length > 0) {
          allAllocProfiles.set(`${fw}-${operation.name}`, allocProfiles)
        }
        process.stdout.write('.')
      }
      console.log(' done')
    }

    let hasRemix = frameworks.includes('remix')
    let previousRemixResults = hasRemix ? loadPreviousRemixResults() : []
    if (hasRemix) {
      saveRemixResults(allResults)
    }
    if (previousRemixResults.length > 0 && frameworks.length === 1) {
      let measuredOps = new Set(allResults.map((r) => r.operation))
      allResults.push(...previousRemixResults.filter((r) => measuredOps.has(r.operation)))
    }

    let bundleStats: BundleStats[] = []
    let memoryStats: MemoryStats[] = []
    if (benchmarkFilter.length === 0) {
      console.log('\nMeasuring bundle size, bootup, and memory...')
      for (let fw of frameworks) {
        let sizes = measureBundleSizes(fw)
        let bootupMs = await measureBootupMs(browser, fw)
        bundleStats.push({ framework: fw, ...sizes, bootupMs })
        memoryStats.push(await measureMemoryStats(browser, fw))
      }
    }

    if (showProfile && allProfiles.size > 0) {
      for (let [key, runProfiles] of allProfiles.entries()) {
        let aggregated = aggregateProfiles(runProfiles)
        if (aggregated) printProfileTable(aggregated, key)
      }
    }
    if (showAllocProfile && allAllocProfiles.size > 0) {
      for (let [key, runAllocProfiles] of allAllocProfiles.entries()) {
        let aggregated = aggregateAllocationProfiles(runAllocProfiles)
        if (aggregated) printAllocationProfileTable(aggregated, key)
      }
    }

    console.log('')
    if (useTable) {
      printTable(allResults)
    } else {
      printBarGraph(allResults)
    }
    printSummaryTables(allResults, bundleStats, memoryStats)

    if (jsonOut) {
      fs.writeFileSync(
        jsonOut,
        JSON.stringify(
          {
            cpuThrottling,
            runs: benchmarkRuns,
            warmups: warmupRuns,
            results: allResults,
            bundleStats,
            memoryStats,
          },
          null,
          2,
        ),
      )
      console.log(`\nWrote JSON results to ${jsonOut}`)
    }

    console.log('\nBenchmark complete!')
  } finally {
    if (browser) await browser.close()
    if (server) await stopServer(server)
  }
}

main().catch((error) => {
  console.error('Benchmark failed:', error)
  process.exit(1)
})
