import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseArgs } from 'node:util'

import { chromium, type Browser, type Page } from 'playwright'

const PORT = Number(process.env.PORT || 44100)
const BASE_URL = `http://localhost:${PORT}`
const REMIX_RESULTS_FILE = path.join(import.meta.dirname, '.remix-prev-results.json')
const LAST_ARGS_FILE = path.join(import.meta.dirname, '.last-args.json')

interface SavedArgs {
  cpu: string
  runs: string
  warmups: string
  headless: boolean
  table: boolean
  profile: boolean
  allocProfile: boolean
  framework: string[]
  benchmark: string[]
}

function saveArgs(args: SavedArgs): void {
  fs.writeFileSync(LAST_ARGS_FILE, JSON.stringify(args, null, 2))
}

function loadLastArgs(): SavedArgs | null {
  try {
    if (fs.existsSync(LAST_ARGS_FILE)) {
      return JSON.parse(fs.readFileSync(LAST_ARGS_FILE, 'utf-8'))
    }
  } catch {
    // Ignore errors
  }
  return null
}

// Check for 'repeat' command
let isRepeat = process.argv[2] === 'repeat'

// Parse command line arguments
let { values: args } = parseArgs({
  options: {
    cpu: { type: 'string', default: '4' },
    runs: { type: 'string', default: '5' },
    warmups: { type: 'string', default: '2' },
    headless: { type: 'boolean', default: false },
    table: { type: 'boolean', default: false },
    profile: { type: 'boolean', default: false },
    'alloc-profile': { type: 'boolean', default: false },
    framework: {
      type: 'string',
      multiple: true,
      short: 'f',
      default: ['remix', 'preact'],
    },
    benchmark: { type: 'string', multiple: true, short: 'b' },
  },
  allowPositionals: true,
})

// If repeating, load saved args
if (isRepeat) {
  let savedArgs = loadLastArgs()
  if (savedArgs) {
    args = { ...args, ...savedArgs }
    if ('allocProfile' in savedArgs) {
      args['alloc-profile'] = savedArgs.allocProfile
    }
    console.log('Repeating with saved options:', savedArgs)
  } else {
    console.error('No previous run found. Run a benchmark first.')
    process.exit(1)
  }
} else {
  // Save current args for repeat
  saveArgs({
    cpu: args.cpu!,
    runs: args.runs!,
    warmups: args.warmups!,
    headless: args.headless!,
    table: args.table!,
    profile: args.profile!,
    allocProfile: args['alloc-profile']!,
    framework: args.framework || [],
    benchmark: args.benchmark || [],
  })
}

let cpuThrottling = parseInt(args.cpu!, 10)
let benchmarkRuns = parseInt(args.runs!, 10)
let warmupRuns = parseInt(args.warmups!, 10)
let headless = args.headless!
let useTable = args.table!
let showProfile = args.profile!
let showAllocProfile = args['alloc-profile']!
let frameworkFilter = args.framework || []
let benchmarkFilter = args.benchmark || []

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
  total: number
  profile?: FunctionProfile[]
  allocProfile?: AllocationProfile[]
}

interface BenchmarkResult {
  framework: string
  operation: string
  scripting: { times: number[]; mean: number; median: number; min: number; max: number }
  total: { times: number[]; mean: number; median: number; min: number; max: number }
}

interface Operation {
  name: string
  frameworks?: string[]
  setup?: (page: Page) => Promise<void>
  action: (page: Page) => Promise<TimingResult>
  teardown?: (page: Page) => Promise<void>
}

const MEASUREMENT_TIMEOUT_MS = 5000

// Reuse a single CDP session for profiling. Creating one per click leaks
// sessions (they cannot be detached mid-run without breaking Event Timing
// entries for subsequent measurements).
let profilerSession: Awaited<ReturnType<ReturnType<Page['context']>['newCDPSession']>> | null = null

async function getProfilerSession(page: Page) {
  if (!profilerSession) {
    profilerSession = await page.context().newCDPSession(page)
  }
  return profilerSession
}

// Click an element and measure time until next paint using Event Timing API
// Also captures Chrome DevTools Profiler data for detailed function-level analysis
async function clickAndMeasure(
  page: Page,
  selector: string,
  operationName?: string,
): Promise<TimingResult> {
  // Set up in-page instrumentation before clicking (using a string to avoid
  // tsx transformation issues).
  //
  // We measure with window click listeners instead of the Event Timing API:
  // Event Timing never reports clicks faster than 16ms (the spec clamps
  // durationThreshold) and quantizes durations to 8ms buckets, so fast
  // frameworks would be measured on a different, coarser scale than slow ones.
  //
  // - scripting: capture-phase listener records the start; a microtask queued
  //   from the bubble listener runs after the framework's flush microtask
  //   (which was queued earlier, during target dispatch).
  // - total: rAF fires before style/layout/paint, so a task scheduled from
  //   within it runs right after the frame is produced, including that
  //   rendering work like Event Timing's duration did.
  await page.evaluate(`
    window.__benchResult = null;
    (function() {
      var start = null;
      var captureListener = function(event) {
        if (!event.isTrusted) return;
        start = performance.now();
      };
      var bubbleListener = function(event) {
        if (!event.isTrusted || start === null) return;
        var t0 = start;
        start = null;
        queueMicrotask(function() {
          var scripting = performance.now() - t0;
          requestAnimationFrame(function() {
            setTimeout(function() {
              window.__benchResult = {
                scripting: scripting,
                total: performance.now() - t0
              };
            }, 0);
          });
        });
      };
      window.addEventListener('click', captureListener, true);
      window.addEventListener('click', bubbleListener, false);
      window.__benchCleanup = function() {
        window.removeEventListener('click', captureListener, true);
        window.removeEventListener('click', bubbleListener, false);
      };
    })();
  `)

  // Start Chrome DevTools Profiler (only open a CDP session when profiling)
  let cdp = showProfile || showAllocProfile ? await getProfilerSession(page) : null
  if (cdp && showProfile) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.start')
  }
  if (cdp && showAllocProfile) {
    await cdp.send('HeapProfiler.enable')
    await cdp.send('HeapProfiler.startSampling', {
      samplingInterval: 32768,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    })
  }

  // Use Playwright's click which fires real pointer events
  await page.click(selector)

  let timing: TimingResult
  let cpuProfileResult: any
  let allocProfileResult: any
  try {
    let operationLabel = operationName ?? 'unknown'
    timing = (await page.evaluate(`
      new Promise(function(resolve, reject) {
        var timeoutMs = ${MEASUREMENT_TIMEOUT_MS}
        var selector = ${JSON.stringify(selector)}
        var operationName = ${JSON.stringify(operationLabel)}
        var start = performance.now()

        function cleanup() {
          if (window.__benchCleanup) {
            window.__benchCleanup()
            window.__benchCleanup = null
          }
        }

        function check() {
          if (window.__benchResult !== null) {
            cleanup()
            resolve(window.__benchResult)
            return
          }
          if (performance.now() - start > timeoutMs) {
            cleanup()
            reject(new Error(
              'Timed out waiting for click measurement after ' +
              timeoutMs +
              'ms (selector="' +
              selector +
              '", operation="' +
              operationName +
              '")'
            ))
            return
          }
          requestAnimationFrame(check)
        }

        requestAnimationFrame(check)
      })
    `)) as TimingResult
  } finally {
    if (cdp) {
      if (showProfile) {
        cpuProfileResult = await cdp.send('Profiler.stop').catch(() => null)
        await cdp.send('Profiler.disable').catch(() => undefined)
      }
      if (showAllocProfile) {
        allocProfileResult = await cdp.send('HeapProfiler.stopSampling').catch(() => null)
        await cdp.send('HeapProfiler.disable').catch(() => undefined)
      }
    }
  }

  // Process profiling data
  let profileData: FunctionProfile[] | undefined
  if (showProfile && cpuProfileResult && cpuProfileResult.profile) {
    let profile = cpuProfileResult.profile as any
    let nodes = profile.nodes || []
    let samples = profile.samples || []
    let timeDeltas = profile.timeDeltas || []

    // Calculate self time for each function
    let functionTimes = new Map<number, number>()
    let functionNames = new Map<number, string>()

    // Build function name map
    for (let node of nodes) {
      let name = node.callFrame?.functionName || node.callFrame?.url || 'unknown'
      if (name.includes('node_modules')) continue // Skip node_modules
      functionNames.set(node.id, name)
    }

    // Calculate time spent in each function (self time = time when this function is on top of stack)
    let totalTime = 0
    for (let i = 0; i < samples.length; i++) {
      let sampleId = samples[i]
      let delta = timeDeltas[i] || 0
      totalTime += delta

      // Self time is when this function is the top of the stack
      let current = functionTimes.get(sampleId) || 0
      functionTimes.set(sampleId, current + delta)
    }

    // Sort by self time and get top 30
    profileData = Array.from(functionTimes.entries())
      .map(([id, time]) => ({
        name: functionNames.get(id) || 'unknown',
        time: time / 1000, // Convert to ms
        percentage: totalTime > 0 ? (time / totalTime) * 100 : 0,
      }))
      .filter((item) => !item.name.includes('node_modules'))
      .sort((a, b) => b.time - a.time)
      .slice(0, 30)
  }

  let allocProfileData: AllocationProfile[] | undefined
  if (showAllocProfile && allocProfileResult && allocProfileResult.profile) {
    allocProfileData = buildAllocationProfile(allocProfileResult.profile as any)
  }

  return { ...timing, profile: profileData, allocProfile: allocProfileData }
}

// Wait for the main thread to be idle (no pending tasks)
async function waitForIdle(page: Page): Promise<void> {
  await page.evaluate(`
    new Promise(function(resolve) {
      // First wait for paint to complete
      requestAnimationFrame(function() {
        requestAnimationFrame(function() {
          // Then wait for the main thread to be idle
          requestIdleCallback(function() {
            // Double-check with another idle callback to ensure cleanup is done
            requestIdleCallback(resolve, { timeout: 100 });
          }, { timeout: 100 });
        });
      });
    })
  `)
}

// Click without measuring (for setup/teardown)
async function click(page: Page, selector: string): Promise<void> {
  await page.click(selector)
  // Wait for paint and idle to complete before continuing
  await waitForIdle(page)
}

// Clear all rows
async function clear(page: Page): Promise<void> {
  await click(page, '#clear')
}

// Create 1000 rows
async function create1k(page: Page): Promise<void> {
  await click(page, '#run')
}

// Define all benchmark operations
const operations: Operation[] = [
  {
    name: 'create1k',
    setup: clear,
    action: (page) => clickAndMeasure(page, '#run', 'create1k'),
  },
  // {
  //   name: 'create10k',
  //   setup: clear,
  //   action: (page) => clickAndMeasure(page, '#runlots', 'create10k'),
  // },
  {
    name: 'append1k',
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#add', 'append1k'),
    teardown: clear,
  },
  {
    name: 'update',
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#update', 'update'),
    teardown: clear,
  },
  {
    name: 'clear',
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#clear', 'clear'),
  },
  {
    name: 'swapRows',
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#swaprows', 'swapRows'),
    teardown: clear,
  },
  {
    name: 'selectRow',
    setup: create1k,
    action: (page) => clickAndMeasure(page, 'tbody tr:first-child td.col-md-4 a', 'selectRow'),
    teardown: clear,
  },
  {
    name: 'removeRow',
    setup: create1k,
    action: (page) => clickAndMeasure(page, 'tbody tr:first-child td.col-md-1 a', 'removeRow'),
    teardown: clear,
  },
  {
    name: 'replace1k',
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#run', 'replace1k'),
    teardown: clear,
  },
  {
    name: 'sortAsc',
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#sortasc', 'sortAsc'),
    teardown: clear,
  },
  {
    name: 'sortDesc',
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#sortdesc', 'sortDesc'),
    teardown: clear,
  },
  {
    name: 'switchToDashboard',
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#switchToDashboard', 'switchToDashboard'),
    teardown: async (page) => {
      await click(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'renderDashboard',
    setup: clear,
    action: (page) => clickAndMeasure(page, '#switchToDashboard', 'renderDashboard'),
    teardown: async (page) => {
      await click(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'teardownDashboard',
    setup: async (page) => {
      await clear(page)
      await click(page, '#switchToDashboard')
    },
    action: (page) => clickAndMeasure(page, '#switchToTable', 'teardownDashboard'),
    teardown: clear,
  },
  {
    name: 'sortDashboardAsc',
    setup: async (page) => {
      await clear(page)
      await click(page, '#switchToDashboard')
    },
    action: (page) => clickAndMeasure(page, '#sortDashboardAsc', 'sortDashboardAsc'),
    teardown: async (page) => {
      await click(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'sortDashboardDesc',
    setup: async (page) => {
      await clear(page)
      await click(page, '#switchToDashboard')
    },
    action: (page) => clickAndMeasure(page, '#sortDashboardDesc', 'sortDashboardDesc'),
    teardown: async (page) => {
      await click(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'toggleDashboardRow',
    setup: async (page) => {
      await clear(page)
      await click(page, '#switchToDashboard')
    },
    action: (page) => clickAndMeasure(page, 'tbody tr:first-child', 'toggleDashboardRow'),
    teardown: async (page) => {
      await click(page, '#switchToTable')
      await clear(page)
    },
  },
  {
    name: 'prepend100',
    frameworks: ['remix', 'react', 'solid'],
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#prepend100', 'prepend100'),
    teardown: clear,
  },
  {
    name: 'filterHalf',
    frameworks: ['remix', 'react', 'solid'],
    setup: create1k,
    action: (page) => clickAndMeasure(page, '#filterHalf', 'filterHalf'),
    teardown: clear,
  },
  {
    name: 'createComponents1k',
    frameworks: ['remix', 'react', 'solid'],
    setup: async (page) => {
      await click(page, '#switchToComponents')
      await click(page, '#clearComp1k')
    },
    action: (page) => clickAndMeasure(page, '#createComp1k', 'createComponents1k'),
    teardown: async (page) => {
      await click(page, '#clearComp1k')
      await click(page, '#switchToTable')
    },
  },
  {
    name: 'updateComponents1k',
    frameworks: ['remix', 'react', 'solid'],
    setup: async (page) => {
      await click(page, '#switchToComponents')
      await click(page, '#createComp1k')
    },
    action: (page) => clickAndMeasure(page, '#updateComp1k', 'updateComponents1k'),
    teardown: async (page) => {
      await click(page, '#clearComp1k')
      await click(page, '#switchToTable')
    },
  },
  {
    name: 'clearComponents1k',
    frameworks: ['remix', 'react', 'solid'],
    setup: async (page) => {
      await click(page, '#switchToComponents')
      await click(page, '#createComp1k')
    },
    action: (page) => clickAndMeasure(page, '#clearComp1k', 'clearComponents1k'),
    teardown: async (page) => {
      await click(page, '#switchToTable')
    },
  },
  {
    name: 'createMixins1k',
    frameworks: ['remix', 'react', 'solid'],
    setup: async (page) => {
      await click(page, '#switchToMixins')
      await click(page, '#clearMix1k')
    },
    action: (page) => clickAndMeasure(page, '#createMix1k', 'createMixins1k'),
    teardown: async (page) => {
      await click(page, '#clearMix1k')
      await click(page, '#switchToTable')
    },
  },
  {
    name: 'updateMixins1k',
    frameworks: ['remix', 'react', 'solid'],
    setup: async (page) => {
      await click(page, '#switchToMixins')
      await click(page, '#createMix1k')
    },
    action: (page) => clickAndMeasure(page, '#updateMix1k', 'updateMixins1k'),
    teardown: async (page) => {
      await click(page, '#clearMix1k')
      await click(page, '#switchToTable')
    },
  },
  {
    name: 'clearMixins1k',
    frameworks: ['remix', 'react', 'solid'],
    setup: async (page) => {
      await click(page, '#switchToMixins')
      await click(page, '#createMix1k')
    },
    action: (page) => clickAndMeasure(page, '#clearMix1k', 'clearMixins1k'),
    teardown: async (page) => {
      await click(page, '#switchToTable')
    },
  },
  {
    name: 'updateContext',
    frameworks: ['remix', 'react', 'solid'],
    setup: async (page) => {
      await click(page, '#switchToContext')
    },
    action: (page) => clickAndMeasure(page, '#toggleTheme', 'updateContext'),
    teardown: async (page) => {
      await click(page, '#switchToTable')
    },
  },
  {
    name: 'hydrate1k',
    frameworks: ['remix', 'react'],
    setup: async (page) => {
      await click(page, '#switchToHydrate')
      await click(page, '#prepareHydrate')
    },
    action: (page) => clickAndMeasure(page, '#runHydrate', 'hydrate1k'),
    teardown: async (page) => {
      await click(page, '#clearHydrate')
      await click(page, '#switchToTable')
    },
  },
]

// Start the benchmark server
function startServer(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    let server = spawn(process.execPath, ['--import', 'remix/node-tsx', 'server.ts'], {
      cwd: import.meta.dirname,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let started = false

    server.stdout?.on('data', (data: Buffer) => {
      let output = data.toString()
      if (output.includes('Benchmark server running') && !started) {
        started = true
        resolve(server)
      }
    })

    server.stderr?.on('data', (data: Buffer) => {
      if (!started) {
        reject(new Error(`Server error: ${data.toString()}`))
      }
    })

    server.on('error', reject)

    // Timeout if server doesn't start
    setTimeout(() => {
      if (!started) {
        server.kill()
        reject(new Error('Server failed to start within timeout'))
      }
    }, 10000)
  })
}

// Stop the server
function stopServer(server: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    server.on('close', () => resolve())
    server.kill('SIGTERM')
  })
}

// Get list of frameworks
function getFrameworks(): string[] {
  let frameworksDir = path.join(import.meta.dirname, 'frameworks')
  let entries = fs.readdirSync(frameworksDir, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

// Save remix results to file for comparison with next run. Merge by
// operation so a filtered run (-b create1k) doesn't wipe out saved results
// for the operations it didn't measure.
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

// Load previous remix results if they exist
function loadPreviousRemixResults(): BenchmarkResult[] {
  try {
    if (fs.existsSync(REMIX_RESULTS_FILE)) {
      let data = fs.readFileSync(REMIX_RESULTS_FILE, 'utf-8')
      let results: BenchmarkResult[] = JSON.parse(data)
      // Rename framework to "remix (prev)"
      return results.map((r) => ({ ...r, framework: 'remix (prev)' }))
    }
  } catch {
    // Ignore errors loading previous results
  }
  return []
}

// Run a single operation and measure time
async function measureOperation(page: Page, operation: Operation): Promise<TimingResult> {
  // Run setup if defined
  if (operation.setup) {
    await operation.setup(page)
  }

  // Wait for idle before measuring to ensure no pending work from setup
  await waitForIdle(page)

  // Measure the action (returns timing from Event Timing API)
  let timing = await operation.action(page)

  // Run teardown if defined
  if (operation.teardown) {
    await operation.teardown(page)
  }

  // Wait for idle after teardown to ensure cleanup is complete before next operation
  await waitForIdle(page)

  return timing
}

// Calculate statistics for an array of numbers
function calcStats(times: number[]) {
  let sorted = [...times].sort((a, b) => a - b)
  return {
    times,
    mean: times.reduce((a, b) => a + b, 0) / times.length,
    median: medianOfSorted(sorted),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  }
}

function medianOfSorted(sorted: number[]): number {
  let mid = sorted.length >> 1
  if (sorted.length % 2 === 1) return sorted[mid]
  return (sorted[mid - 1] + sorted[mid]) / 2
}

// Aggregate profiling data and calculate medians
function aggregateProfiles(
  profiles: FunctionProfile[][],
  operationName: string,
): FunctionProfile[] | null {
  if (profiles.length === 0) return null

  // Collect all function names across all runs
  let functionMap = new Map<string, number[]>()
  for (let profile of profiles) {
    for (let func of profile) {
      if (!functionMap.has(func.name)) {
        functionMap.set(func.name, [])
      }
      functionMap.get(func.name)!.push(func.time)
    }
  }

  // Calculate median time for each function
  // Also calculate average percentage across runs
  let aggregated: FunctionProfile[] = []
  for (let [name, times] of functionMap.entries()) {
    let sorted = [...times].sort((a, b) => a - b)
    let median = sorted[Math.floor(sorted.length / 2)]

    // Calculate average percentage across all runs
    let percentages: number[] = []
    for (let profile of profiles) {
      let func = profile.find((f) => f.name === name)
      if (func) {
        percentages.push(func.percentage)
      }
    }
    let avgPercentage =
      percentages.length > 0 ? percentages.reduce((a, b) => a + b, 0) / percentages.length : 0

    aggregated.push({
      name,
      time: median,
      percentage: avgPercentage,
    })
  }

  // Sort by median time and return top 30
  return aggregated.sort((a, b) => b.time - a.time).slice(0, 30)
}

function aggregateAllocationProfiles(profiles: AllocationProfile[][]): AllocationProfile[] | null {
  if (profiles.length === 0) return null

  let functionMap = new Map<string, number[]>()
  for (let profile of profiles) {
    for (let func of profile) {
      if (!functionMap.has(func.name)) {
        functionMap.set(func.name, [])
      }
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
      if (func) {
        percentages.push(func.percentage)
      }
    }
    let avgPercentage =
      percentages.length > 0 ? percentages.reduce((a, b) => a + b, 0) / percentages.length : 0

    aggregated.push({
      name,
      bytes: median,
      percentage: avgPercentage,
    })
  }

  return aggregated.sort((a, b) => b.bytes - a.bytes).slice(0, 30)
}

// Print profiling table
function printProfileTable(profile: FunctionProfile[], operationName: string): void {
  if (profile.length === 0) return

  console.log(`\n${operationName}`)
  console.log('📊 Top functions by self time (median):')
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
  console.log('🧠 Top functions by allocated heap (median):')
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

// Run benchmark for a single framework
async function benchmarkFramework(
  page: Page,
  framework: string,
): Promise<{
  results: BenchmarkResult[]
  profiles: Map<string, FunctionProfile[][]>
  allocProfiles: Map<string, AllocationProfile[][]>
}> {
  let results: BenchmarkResult[] = []
  let profiles = new Map<string, FunctionProfile[][]>()
  let allocProfiles = new Map<string, AllocationProfile[][]>()

  let url = `${BASE_URL}/${framework}/index.html`

  // Filter operations if benchmark filter is specified
  let filteredOperations = (
    benchmarkFilter.length > 0
      ? operations.filter((op) => benchmarkFilter.some((filter) => op.name.includes(filter)))
      : operations
  ).filter((op) => !op.frameworks || op.frameworks.includes(framework))

  for (let operation of filteredOperations) {
    let scriptingTimes: number[] = []
    let totalTimes: number[] = []
    let runProfiles: FunctionProfile[][] = []
    let runAllocProfiles: AllocationProfile[][] = []

    // Reload page before each operation to reset all JS state (idCounter, etc.)
    await page.goto(url)
    await page.waitForSelector('#run')

    // Warmup runs (not recorded)
    for (let i = 0; i < warmupRuns; i++) {
      await measureOperation(page, operation)
    }

    // Benchmark runs
    for (let i = 0; i < benchmarkRuns; i++) {
      let timing = await measureOperation(page, operation)
      scriptingTimes.push(timing.scripting)
      totalTimes.push(timing.total)
      if (showProfile && timing.profile) {
        runProfiles.push(timing.profile)
      }
      if (showAllocProfile && timing.allocProfile) {
        runAllocProfiles.push(timing.allocProfile)
      }
    }

    results.push({
      framework,
      operation: operation.name,
      scripting: calcStats(scriptingTimes),
      total: calcStats(totalTimes),
    })

    if (showProfile && runProfiles.length > 0) {
      profiles.set(operation.name, runProfiles)
    }
    if (showAllocProfile && runAllocProfiles.length > 0) {
      allocProfiles.set(operation.name, runAllocProfiles)
    }

    process.stdout.write('.')
  }

  return { results, profiles, allocProfiles }
}

// ANSI color codes
const RESET = '\x1b[0m'
const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const WHITE = '\x1b[97m'
const BG_GRAY = '\x1b[48;5;240m'
const BOLD = '\x1b[1m'
const DIM = '\x1b[2m'

// Print combined bar graph with scripting (yellow) and total bars
function printBarGraph(allResults: BenchmarkResult[]): void {
  let operationNames = [...new Set(allResults.map((r) => r.operation))]
  let frameworks = [...new Set(allResults.map((r) => r.framework))]
  let hasRemix = frameworks.includes('remix')

  // Put remix first if it exists
  if (hasRemix) {
    frameworks = ['remix', ...frameworks.filter((f) => f !== 'remix')]
  }

  // Get terminal width (default to 100, max 120)
  let termWidth = Math.min(process.stdout.columns || 100, 120)

  // Find max framework name length for label padding
  let maxNameLen = Math.max(...frameworks.map((f) => f.length))
  let labelWidth = maxNameLen + 4 // "  name: "

  // Reserve space for label + bar + " scripting_value " + " total_value (ratio)"
  let suffixWidth = 25
  let barMaxWidth = termWidth - labelWidth - suffixWidth

  // Calculate global max value across all operations (use total since it's always >= scripting)
  let globalMax = Math.max(...allResults.map((r) => r.total.median))

  for (let opName of operationNames) {
    console.log(`${DIM}${opName}${RESET}`)

    let remixResult = hasRemix
      ? allResults.find((r) => r.framework === 'remix' && r.operation === opName)
      : null
    let remixTotal = remixResult ? remixResult.total.median : null

    for (let fw of frameworks) {
      let result = allResults.find((r) => r.framework === fw && r.operation === opName)
      let scriptingValue = result ? result.scripting.median : 0
      let totalValue = result ? result.total.median : 0
      let scriptingRounded = Math.round(scriptingValue * 10) / 10
      let totalRounded = Math.round(totalValue * 10) / 10

      // Calculate bar lengths (scaled to global max)
      let scriptingBarLen = Math.round((scriptingValue / globalMax) * barMaxWidth)
      let totalBarLen = Math.round((totalValue / globalMax) * barMaxWidth)
      let remainingBarLen = totalBarLen - scriptingBarLen

      // Build the scripting bar (yellow)
      let scriptingBar = '█'.repeat(scriptingBarLen)
      // Build the remaining bar (default color, total - scripting)
      let remainingBar = '█'.repeat(Math.max(0, remainingBarLen))

      // Scripting value with gray background and white text (fixed width for alignment)
      let scriptingText = ` ${String(scriptingRounded).padStart(5)} `

      // Build total suffix with ratio
      let totalSuffix = String(totalRounded)
      if (fw !== 'remix' && remixTotal !== null && remixTotal > 0) {
        let ratio = Math.round((totalValue / remixTotal) * 10) / 10
        let color = ratio < 1 ? RED : ratio > 1 ? GREEN : ''
        totalSuffix += ` ${color}(${ratio}x)${color ? RESET : ''}`
      }

      // Print single combined line: label + yellow bars + scripting value (gray bg) + remaining bars + total
      let label = ('  ' + fw + ':').padEnd(labelWidth)
      console.log(
        `${label}${YELLOW}${scriptingBar}${RESET}${BG_GRAY}${WHITE}${scriptingText}${RESET}${remainingBar} ${totalSuffix}`,
      )
    }
    console.log('')
  }
}

// Print results as two tables (scripting and total)
function printTable(allResults: BenchmarkResult[]): void {
  let operationNames = [...new Set(allResults.map((r) => r.operation))]
  let frameworks = [...new Set(allResults.map((r) => r.framework))]

  // Put remix first if it exists
  if (frameworks.includes('remix')) {
    frameworks = ['remix', ...frameworks.filter((f) => f !== 'remix')]
  }

  // Build scripting table with flags for slow operations
  let scriptingData: Record<string, Record<string, number>> = {}
  for (let opName of operationNames) {
    let remixResult = allResults.find((r) => r.framework === 'remix' && r.operation === opName)
    let remixValue = remixResult ? remixResult.scripting.median : 0
    let otherValues = frameworks
      .filter((fw) => fw !== 'remix')
      .map((fw) => {
        let result = allResults.find((r) => r.framework === fw && r.operation === opName)
        return result ? result.scripting.median : 0
      })
      .filter((v) => v > 0)

    // Check if remix is significantly slower (2x longer than fastest other)
    let isSlow = false
    if (remixValue && otherValues.length > 0) {
      let fastestOther = Math.min(...otherValues)
      isSlow = remixValue > fastestOther * 2.0
    }

    let displayName = isSlow ? `${opName} 🚩` : opName
    scriptingData[displayName] = {}
    for (let fw of frameworks) {
      let result = allResults.find((r) => r.framework === fw && r.operation === opName)
      scriptingData[displayName][fw] = result ? Math.round(result.scripting.median * 10) / 10 : 0
    }
  }

  // Build total table with flags for slow operations
  let totalData: Record<string, Record<string, number>> = {}
  for (let opName of operationNames) {
    let remixResult = allResults.find((r) => r.framework === 'remix' && r.operation === opName)
    let remixValue = remixResult ? remixResult.total.median : 0
    let otherValues = frameworks
      .filter((fw) => fw !== 'remix')
      .map((fw) => {
        let result = allResults.find((r) => r.framework === fw && r.operation === opName)
        return result ? result.total.median : 0
      })
      .filter((v) => v > 0)

    // Check if remix is significantly slower (>20% slower than fastest other)
    let isSlow = false
    if (remixValue && otherValues.length > 0) {
      let fastestOther = Math.min(...otherValues)
      isSlow = remixValue > fastestOther * 1.2
    }

    let displayName = isSlow ? `${opName} 🚩` : opName
    totalData[displayName] = {}
    for (let fw of frameworks) {
      let result = allResults.find((r) => r.framework === fw && r.operation === opName)
      totalData[displayName][fw] = result ? Math.round(result.total.median * 10) / 10 : 0
    }
  }

  console.log('Scripting Time (ms):')
  console.table(scriptingData)
  console.log('')
  console.log('Total Time (ms):')
  console.table(totalData)
}

// Print results as bar graphs or tables
function printResults(allResults: BenchmarkResult[]): void {
  if (useTable) {
    printTable(allResults)
  } else {
    printBarGraph(allResults)
  }
}

// Main benchmark runner
async function main(): Promise<void> {
  let server: ChildProcess | null = null
  let browser: Browser | null = null

  try {
    console.log('Starting benchmark server...')
    server = await startServer()

    console.log('Launching browser...')
    browser = await chromium.launch({ headless })
    let page = await browser.newPage()

    // Enable CPU throttling via CDP
    let client = await page.context().newCDPSession(page)
    await client.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottling })

    let allFrameworks = getFrameworks()
    let frameworks = allFrameworks

    // Filter frameworks if specified
    if (frameworkFilter.length > 0) {
      let invalidFrameworks = frameworkFilter.filter((f) => !allFrameworks.includes(f))
      if (invalidFrameworks.length > 0) {
        console.error(`Error: Invalid framework(s): ${invalidFrameworks.join(', ')}`)
        console.error(`Available frameworks: ${allFrameworks.join(', ')}`)
        process.exit(1)
      }
      frameworks = frameworkFilter
    }

    let allResults: BenchmarkResult[] = []
    let allProfiles = new Map<string, FunctionProfile[][]>()
    let allAllocProfiles = new Map<string, AllocationProfile[][]>()

    // Load previous remix results if remix is being benchmarked
    let hasRemix = frameworks.includes('remix')
    let previousRemixResults: BenchmarkResult[] = []
    if (hasRemix) {
      previousRemixResults = loadPreviousRemixResults()
      if (previousRemixResults.length > 0) {
        console.log('Loaded previous remix results for comparison')
      }
    }

    console.log(`Benchmarking ${frameworks.length} frameworks: ${frameworks.join(', ')}`)
    console.log(`${warmupRuns} warmup runs, ${benchmarkRuns} benchmark runs per operation`)
    console.log(`CPU throttling: ${cpuThrottling}x`)
    console.log('')

    for (let framework of frameworks) {
      process.stdout.write(`  ${framework}: `)
      let { results, profiles, allocProfiles } = await benchmarkFramework(page, framework)
      allResults.push(...results)
      // Store profiles keyed by framework-operation name
      for (let [operationName, runProfiles] of profiles.entries()) {
        let key = `${framework}-${operationName}`
        allProfiles.set(key, runProfiles)
      }
      for (let [operationName, runAllocProfiles] of allocProfiles.entries()) {
        let key = `${framework}-${operationName}`
        allAllocProfiles.set(key, runAllocProfiles)
      }
      console.log(' done')
    }

    // Save current remix results for next run
    if (hasRemix) {
      saveRemixResults(allResults)
    }

    // Add previous remix results to display only when remix is the only framework
    // (When comparing against other frameworks, we don't need to show previous remix)
    // Only show previous results for operations measured in this run.
    if (previousRemixResults.length > 0 && frameworks.length === 1) {
      let measuredOps = new Set(allResults.map((r) => r.operation))
      allResults.push(...previousRemixResults.filter((r) => measuredOps.has(r.operation)))
    }

    // Print aggregated profiling tables first
    if (showProfile && allProfiles.size > 0) {
      for (let [key, runProfiles] of allProfiles.entries()) {
        let aggregated = aggregateProfiles(runProfiles, key)
        if (aggregated) {
          printProfileTable(aggregated, key)
        }
      }
    }
    if (showAllocProfile && allAllocProfiles.size > 0) {
      for (let [key, runAllocProfiles] of allAllocProfiles.entries()) {
        let aggregated = aggregateAllocationProfiles(runAllocProfiles)
        if (aggregated) {
          printAllocationProfileTable(aggregated, key)
        }
      }
    }

    // Print benchmark results after profiles
    printResults(allResults)

    console.log('Benchmark complete!')
  } finally {
    console.log('Cleaning up...')
    if (browser) {
      await browser.close()
    }
    if (server) {
      await stopServer(server)
    }
  }
}

main().catch((error) => {
  console.error('Benchmark failed:', error)
  process.exit(1)
})

function buildAllocationProfile(rawProfile: any): AllocationProfile[] {
  let bytesByName = new Map<string, number>()
  let totalBytes = 0

  function walk(node: any) {
    if (!node || typeof node !== 'object') return

    let selfSize = Number(node.selfSize || 0)
    let name =
      node.callFrame?.functionName || node.callFrame?.url || node.callFrame?.scriptId || 'unknown'
    if (!name.includes('node_modules')) {
      let current = bytesByName.get(name) || 0
      bytesByName.set(name, current + selfSize)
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
