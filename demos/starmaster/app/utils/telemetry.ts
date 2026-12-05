import * as os from 'node:os'

export type LatencyBucket = 'page' | 'api' | 'static' | 'image' | 'db' | 'sse'

export interface LatencyPercentileRow {
  key: LatencyBucket
  label: string
  n: number
  min: number
  max: number
  p50: number
  p90: number
  p99: number
  p999: number
}

export interface ActiveViewer {
  tabId: string
  label: string
  lat: number
  lng: number
  path: string
  seenAt: number
}

export interface AnalyticsSnapshot {
  activeViewers: number
  totalViews: number
  registeredUsers: number
  processCpuPct: number
  hostRamUsedMb: number
  hostRamTotalMb: number
  hostRamPct: number
  sseConnections: number
  viewers: ActiveViewer[]
  trends: {
    httpP50: number[]
    ramPct: number[]
    sseCount: number[]
  }
  percentiles: LatencyPercentileRow[]
}

const BUCKET_LABELS: Record<LatencyBucket, string> = {
  page: 'Page HTML',
  api: 'API',
  static: 'Static',
  image: 'Images',
  db: 'DB query',
  sse: 'SSE initial',
}

export const WORLD_HUBS: ReadonlyArray<{ slug: string; label: string; lat: number; lng: number }> =
  [
    { slug: 'dublin', label: 'Dublin', lat: 53.3498, lng: -6.2603 },
    { slug: 'london', label: 'London', lat: 51.5074, lng: -0.1278 },
    { slug: 'paris', label: 'Paris', lat: 48.8566, lng: 2.3522 },
    { slug: 'new-york', label: 'New York', lat: 40.7128, lng: -74.006 },
    { slug: 'tokyo', label: 'Tokyo', lat: 35.6762, lng: 139.6503 },
    { slug: 'singapore', label: 'Singapore', lat: 1.3521, lng: 103.8198 },
    { slug: 'sydney', label: 'Sydney', lat: -33.8688, lng: 151.2093 },
    { slug: 'mumbai', label: 'Mumbai', lat: 19.076, lng: 72.8777 },
    { slug: 'sao-paulo', label: 'São Paulo', lat: -23.5505, lng: -46.6333 },
    { slug: 'berlin', label: 'Berlin', lat: 52.52, lng: 13.405 },
    { slug: 'dubai', label: 'Dubai', lat: 25.2048, lng: 55.2708 },
  ]

const MAX_SAMPLES = 20_000
const SERIES_LEN = 60
const VIEWER_TTL_MS = 45_000

function fnv1a(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function interpolatePercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  if (sorted.length === 1) return sorted[0]
  let idx = p * (sorted.length - 1)
  let lo = Math.floor(idx)
  let hi = Math.ceil(idx)
  let frac = idx - lo
  return sorted[lo] * (1 - frac) + sorted[hi] * frac
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function pushBounded(arr: number[], value: number, max: number): void {
  if (arr.length >= max) arr.shift()
  arr.push(value)
}

function safeCpuUsage(prev?: NodeJS.CpuUsage): NodeJS.CpuUsage | null {
  try {
    return typeof process !== 'undefined' && typeof process.cpuUsage === 'function'
      ? process.cpuUsage(prev)
      : null
  } catch {
    return null
  }
}

function safeHostMemory(): { total: number; free: number } {
  try {
    let total = typeof os.totalmem === 'function' ? os.totalmem() : 0
    let free = typeof os.freemem === 'function' ? os.freemem() : 0
    if (total > 0) return { total, free }
  } catch {
    // Workerd / sandboxed runtime without host memory APIs
  }
  return { total: 128 * 1024 * 1024, free: 112 * 1024 * 1024 }
}

class TelemetryStore {
  #samples: Record<LatencyBucket, number[]> = {
    page: [],
    api: [],
    static: [],
    image: [],
    db: [],
    sse: [],
  }
  #counts: Record<LatencyBucket, number> = {
    page: 0,
    api: 0,
    static: 0,
    image: 0,
    db: 0,
    sse: 0,
  }
  #viewers = new Map<string, ActiveViewer>()
  #totalViews = 0
  #sseConnections = 0
  #lastCpu: NodeJS.CpuUsage | null = safeCpuUsage()
  #lastCpuTime = performance.now()
  #lastCpuPct = 0
  #trends = {
    httpP50: [] as number[],
    ramPct: [] as number[],
    sseCount: [] as number[],
  }

  recordLatency(bucket: LatencyBucket, durationMs: number): void {
    let arr = this.#samples[bucket]
    if (arr.length >= MAX_SAMPLES) {
      arr.shift()
    }
    arr.push(Math.max(0, durationMs))
    this.#counts[bucket]++
  }

  recordPageView(tabId: string, pathname: string): void {
    if (pathname.startsWith('/analytics')) return
    this.#totalViews++
    let h = fnv1a(tabId)
    let hub = WORLD_HUBS[h % WORLD_HUBS.length]
    let latJitter = (((h >>> 8) % 200) - 100) / 1000
    let lngJitter = (((h >>> 16) % 200) - 100) / 1000
    this.#viewers.set(tabId, {
      tabId,
      label: hub.label,
      lat: hub.lat + latJitter,
      lng: hub.lng + lngJitter,
      path: pathname,
      seenAt: Date.now(),
    })
  }

  setInitialTotalViews(value: number): void {
    if (value > this.#totalViews) {
      this.#totalViews = value
    }
  }

  getTotalViews(): number {
    return this.#totalViews
  }

  incrementSse(): void {
    this.#sseConnections++
  }

  decrementSse(): void {
    this.#sseConnections = Math.max(0, this.#sseConnections - 1)
  }

  getPercentiles(): LatencyPercentileRow[] {
    return (['page', 'api', 'static', 'image', 'db', 'sse'] as const).map((key) => {
      let arr = this.#samples[key]
      if (arr.length === 0) {
        return {
          key,
          label: BUCKET_LABELS[key],
          n: this.#counts[key],
          min: 0,
          max: 0,
          p50: 0,
          p90: 0,
          p99: 0,
          p999: 0,
        }
      }
      let sorted = [...arr].sort((a, b) => a - b)
      return {
        key,
        label: BUCKET_LABELS[key],
        n: this.#counts[key],
        min: round2(sorted[0]),
        max: round2(sorted[sorted.length - 1]),
        p50: round2(interpolatePercentile(sorted, 0.5)),
        p90: round2(interpolatePercentile(sorted, 0.9)),
        p99: round2(interpolatePercentile(sorted, 0.99)),
        p999: round2(interpolatePercentile(sorted, 0.999)),
      }
    })
  }

  snapshot(registeredUsers: number, options?: { recordSample?: boolean }): AnalyticsSnapshot {
    let recordSample = options?.recordSample ?? false
    let now = Date.now()
    for (let [id, viewer] of this.#viewers) {
      if (now - viewer.seenAt > VIEWER_TTL_MS) {
        this.#viewers.delete(id)
      }
    }

    let elapsedMs = Math.max(1, performance.now() - this.#lastCpuTime)
    if (recordSample || elapsedMs >= 500) {
      let delta = this.#lastCpu ? safeCpuUsage(this.#lastCpu) : null
      if (delta) {
        let cpuMs = (delta.user + delta.system) / 1000
        this.#lastCpuPct = Math.min(100, Math.round((cpuMs / elapsedMs) * 1000) / 10)
        this.#lastCpu = safeCpuUsage()
      } else {
        this.#lastCpuPct = 0
      }
      this.#lastCpuTime = performance.now()
    }

    let { total: totalMem, free: freeMem } = safeHostMemory()
    let usedMem = Math.max(0, totalMem - freeMem)
    let hostRamUsedMb = Math.round((usedMem / (1024 * 1024)) * 10) / 10
    let hostRamTotalMb = Math.round((totalMem / (1024 * 1024)) * 10) / 10
    let hostRamPct = totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0

    let percentiles = this.getPercentiles()
    let pageP50 = percentiles[0].p50

    if (recordSample || this.#trends.httpP50.length === 0) {
      pushBounded(this.#trends.httpP50, pageP50, SERIES_LEN)
      pushBounded(this.#trends.ramPct, hostRamPct, SERIES_LEN)
      pushBounded(this.#trends.sseCount, this.#sseConnections, SERIES_LEN)
    }

    return {
      activeViewers: this.#viewers.size,
      totalViews: this.#totalViews,
      registeredUsers,
      processCpuPct: this.#lastCpuPct,
      hostRamUsedMb,
      hostRamTotalMb,
      hostRamPct,
      sseConnections: this.#sseConnections,
      viewers: [...this.#viewers.values()].slice(0, 30),
      trends: {
        httpP50: [...this.#trends.httpP50],
        ramPct: [...this.#trends.ramPct],
        sseCount: [...this.#trends.sseCount],
      },
      percentiles,
    }
  }
}

export const telemetry = new TelemetryStore()

type AnalyticsListener = (snapshot: AnalyticsSnapshot) => void

class AnalyticsStreamHub {
  #listeners = new Set<AnalyticsListener>()
  #timer: ReturnType<typeof setInterval> | null = null
  #getUserCount: (() => Promise<number>) | null = null

  subscribe(getUserCount: () => Promise<number>, listener: AnalyticsListener): () => void {
    this.#getUserCount = getUserCount
    this.#listeners.add(listener)
    telemetry.incrementSse()

    if (!this.#timer) {
      this.#timer = setInterval(() => {
        void this.#tick()
      }, 2000)
      if (typeof this.#timer === 'object' && 'unref' in this.#timer) {
        this.#timer.unref()
      }
    }

    return () => {
      this.#listeners.delete(listener)
      telemetry.decrementSse()
      if (this.#listeners.size === 0 && this.#timer) {
        clearInterval(this.#timer)
        this.#timer = null
      }
    }
  }

  async #tick(): Promise<void> {
    if (this.#listeners.size === 0 || !this.#getUserCount) return
    let count = await this.#getUserCount().catch(() => 0)
    let snap = telemetry.snapshot(count, { recordSample: true })
    for (let listener of this.#listeners) {
      listener(snap)
    }
  }
}

export const analyticsHub = new AnalyticsStreamHub()
