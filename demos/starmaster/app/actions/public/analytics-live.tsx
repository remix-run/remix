import { clientEntry, on, type Handle } from 'remix/component'

import type { AnalyticsSnapshot } from '../../utils/telemetry.ts'

const HUBS: ReadonlyArray<{ slug: string; label: string; lat: number; lng: number }> = [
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

// Fibonacci sphere lattice (~420 points) for crisp zero-dependency dotted 3D globe
const SPHERE_DOTS: ReadonlyArray<[number, number, number]> = (() => {
  let pts: Array<[number, number, number]> = []
  let n = 420
  let golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    let y = 1 - (i / (n - 1)) * 2
    let r = Math.sqrt(Math.max(0, 1 - y * y))
    let theta = golden * i
    pts.push([Math.cos(theta) * r, y, Math.sin(theta) * r])
  }
  return pts
})()

function latLngToVec(lat: number, lng: number): [number, number, number] {
  let phi = (90 - lat) * (Math.PI / 180)
  let theta = (lng + 180) * (Math.PI / 180)
  return [-Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)]
}

function projectPoint(
  vec: [number, number, number],
  rotY: number,
  rotX: number,
): { x: number; y: number; z: number } {
  let [x, y, z] = vec
  let cosY = Math.cos(rotY)
  let sinY = Math.sin(rotY)
  let x1 = x * cosY - z * sinY
  let z1 = x * sinY + z * cosY
  let cosX = Math.cos(rotX)
  let sinX = Math.sin(rotX)
  let y2 = y * cosX - z1 * sinX
  let z2 = y * sinX + z1 * cosX
  return { x: x1, y: -y2, z: z2 }
}

function formatRam(mb: number): { value: string; unit: string } {
  if (mb >= 1024) {
    return { value: (mb / 1024).toFixed(1), unit: 'GB' }
  }
  return { value: mb.toFixed(1), unit: 'MB' }
}

function sparklinePoints(values: number[]): { line: string; area: string } {
  let pts = values.length > 0 ? values : [0]
  let min = Math.min(...pts)
  let max = Math.max(...pts)
  let range = max - min || 1
  let width = 240
  let height = 48
  let step = pts.length > 1 ? width / (pts.length - 1) : width

  let coords = pts.map((v, i) => {
    let x = Math.round(i * step * 10) / 10
    let norm = pts.length === 1 ? 0.5 : (v - min) / range
    let y = Math.round((height - 5 - norm * (height - 10)) * 10) / 10
    return `${x},${y}`
  })

  let line = coords.join(' ')
  let area = `0,${height} ${line} ${width},${height}`
  return { line, area }
}

export const AnalyticsLive = clientEntry(
  import.meta.url,
  function AnalyticsLive(handle: Handle<{ initial: AnalyticsSnapshot }>) {
    let data = handle.props.initial
    let status: 'connecting' | 'live' | 'reconnecting' | 'offline' = 'connecting'
    let mounted = false

    // Interactive 3D globe state
    let phi = 0.45
    let theta = 0.28
    let scale = 1
    let dragging = false
    let lastX = 0
    let lastY = 0
    let pausedUntil = 0
    let isVisible = true
    let rafId = 0

    function drawGlobe() {
      let canvas = document.getElementById('analytics-globe') as HTMLCanvasElement | null
      if (!canvas) return
      let ctx = canvas.getContext('2d')
      if (!ctx) return

      let styles = getComputedStyle(document.documentElement)
      let accent = styles.getPropertyValue('--accent1').trim() || '#1a5552'
      let fg = styles.getPropertyValue('--fg').trim() || '#141312'
      let muted = styles.getPropertyValue('--muted').trim() || '#6b6660'
      let surface = styles.getPropertyValue('--surface').trim() || '#f3f1ec'

      let dpr = Math.min(2, window.devicePixelRatio || 1)
      let cssSize = canvas.clientWidth || 340
      let px = Math.round(cssSize * dpr)
      if (canvas.width !== px || canvas.height !== px) {
        canvas.width = px
        canvas.height = px
      }

      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, cssSize, cssSize)

      let cx = cssSize / 2
      let cy = cssSize / 2
      let radius = cssSize * 0.42 * scale

      // Sphere base & rim
      ctx.beginPath()
      ctx.arc(cx, cy, radius, 0, Math.PI * 2)
      ctx.fillStyle = surface
      ctx.globalAlpha = 0.85
      ctx.fill()
      ctx.globalAlpha = 0.35
      ctx.strokeStyle = accent
      ctx.lineWidth = 1.25
      ctx.stroke()

      // Dotted globe surface
      ctx.fillStyle = muted
      for (let dot of SPHERE_DOTS) {
        let p = projectPoint(dot, phi, theta)
        if (p.z < -0.1) continue
        ctx.globalAlpha = Math.max(0.08, p.z * 0.45)
        ctx.beginPath()
        ctx.arc(cx + p.x * radius, cy + p.y * radius, 1.35, 0, Math.PI * 2)
        ctx.fill()
      }

      // Count active viewers per hub
      let viewerCounts = new Map<string, number>()
      for (let v of data.viewers) {
        viewerCounts.set(v.label, (viewerCounts.get(v.label) ?? 0) + 1)
      }

      // Arcs into Dublin hub
      let dublinVec = latLngToVec(HUBS[0].lat, HUBS[0].lng)
      let dublinProj = projectPoint(dublinVec, phi, theta)

      for (let i = 1; i < HUBS.length; i++) {
        let hub = HUBS[i]
        let vec = latLngToVec(hub.lat, hub.lng)
        let p = projectPoint(vec, phi, theta)
        if (p.z > -0.15 && dublinProj.z > -0.15) {
          let mx = (p.x + dublinProj.x) * 0.5
          let my = (p.y + dublinProj.y) * 0.5 - 0.24
          ctx.beginPath()
          ctx.moveTo(cx + p.x * radius, cy + p.y * radius)
          ctx.quadraticCurveTo(
            cx + mx * radius,
            cy + my * radius,
            cx + dublinProj.x * radius,
            cy + dublinProj.y * radius,
          )
          ctx.strokeStyle = accent
          ctx.globalAlpha = viewerCounts.has(hub.label) ? 0.65 : 0.24
          ctx.lineWidth = viewerCounts.has(hub.label) ? 1.5 : 0.9
          ctx.stroke()
        }
      }

      // Hub markers & floating city labels
      ctx.font = '600 9px ui-monospace, Menlo, monospace'
      for (let hub of HUBS) {
        let p = projectPoint(latLngToVec(hub.lat, hub.lng), phi, theta)
        if (p.z <= 0.05) continue
        let x = cx + p.x * radius
        let y = cy + p.y * radius
        let count = viewerCounts.get(hub.label) ?? 0

        ctx.globalAlpha = Math.min(1, p.z + 0.25)
        ctx.fillStyle = accent
        ctx.beginPath()
        ctx.arc(x, y, count > 0 ? 4.5 : 2.6, 0, Math.PI * 2)
        ctx.fill()

        if (count > 0 || p.z > 0.45) {
          let text = count >= 2 ? `${hub.label.toUpperCase()} ×${count}` : hub.label.toUpperCase()
          let tw = ctx.measureText(text).width + 8
          ctx.fillStyle = count > 0 ? accent : surface
          ctx.fillRect(x + 6, y - 9, tw, 14)
          ctx.strokeStyle = accent
          ctx.lineWidth = 0.75
          ctx.strokeRect(x + 6, y - 9, tw, 14)
          ctx.fillStyle = count > 0 ? '#ffffff' : fg
          ctx.fillText(text, x + 10, y + 1)
        }
      }

      ctx.restore()
    }

    handle.queueTask(() => {
      if (mounted) return
      mounted = true

      let es = new EventSource('/analytics/stream')
      es.addEventListener(
        'open',
        () => {
          status = 'live'
          handle.update()
        },
        { signal: handle.signal },
      )
      es.addEventListener(
        'snapshot',
        (event) => {
          try {
            data = JSON.parse(event.data) as AnalyticsSnapshot
            status = 'live'
            handle.update()
          } catch {
            // Ignore malformed events
          }
        },
        { signal: handle.signal },
      )
      es.addEventListener(
        'error',
        () => {
          status = navigator.onLine ? 'reconnecting' : 'offline'
          handle.update()
        },
        { signal: handle.signal },
      )

      window.addEventListener(
        'offline',
        () => {
          status = 'offline'
          handle.update()
        },
        { signal: handle.signal },
      )
      window.addEventListener(
        'online',
        () => {
          status = 'reconnecting'
          handle.update()
        },
        { signal: handle.signal },
      )

      let reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      let canvasEl = document.getElementById('analytics-globe')
      let observer: IntersectionObserver | null = null
      if (canvasEl && 'IntersectionObserver' in window) {
        observer = new IntersectionObserver((entries) => {
          isVisible = entries[0]?.isIntersecting ?? true
        })
        observer.observe(canvasEl)
      }

      let tick = () => {
        if (handle.signal.aborted) return
        if (isVisible) {
          if (!reducedMotion && !dragging && Date.now() > pausedUntil) {
            phi += 0.004
          }
          drawGlobe()
        }
        rafId = requestAnimationFrame(tick)
      }
      rafId = requestAnimationFrame(tick)

      handle.signal.addEventListener('abort', () => {
        es.close()
        observer?.disconnect()
        cancelAnimationFrame(rafId)
      })
    })

    return () => {
      let httpChart = sparklinePoints(data.trends.httpP50)
      let ramChart = sparklinePoints(data.trends.ramPct)
      let sseChart = sparklinePoints(data.trends.sseCount)
      let latestHttp = data.trends.httpP50.at(-1) ?? 0
      let usedRam = formatRam(data.hostRamUsedMb)
      let totalRam = formatRam(data.hostRamTotalMb)
      let statusLabel =
        status === 'live'
          ? 'Streaming'
          : status === 'reconnecting'
            ? 'Reconnecting…'
            : status === 'offline'
              ? 'Offline'
              : 'Connecting…'

      return (
        <div id="analytics-dashboard">
          <header class="analytics-hero">
            <div>
              <p class="hero-eyebrow">Operations</p>
              <h1
                id="main-heading"
                class="count-heading"
                tabIndex={-1}
                style={{ marginBottom: '.4rem' }}
              >
                Live analytics
              </h1>
              <p class="hero-lede">
                Single-process health, traffic, and latency from an in-memory feed. Every dashboard
                tab shares one <code>/analytics/stream</code> hub—patches arrive every 2 seconds.
              </p>
            </div>
            <div class={`status-pill status-pill--${status}`} role="status" aria-live="polite">
              <span class="status-dot" aria-hidden="true" />
              <span>{statusLabel}</span>
            </div>
          </header>

          <section class="kpi-grid" aria-label="Key metrics">
            <article class="kpi-card kpi-card--lead">
              <div class="kpi-eyebrow">Audience</div>
              <h2 class="kpi-title">Active viewers</h2>
              <p class="kpi-sub">HTML pageviews in the last 45s</p>
              <div class="kpi-val">{data.activeViewers.toLocaleString('en-US')}</div>
            </article>
            <article class="kpi-card kpi-card--lead">
              <div class="kpi-eyebrow">Traffic</div>
              <h2 class="kpi-title">Total views</h2>
              <p class="kpi-sub">All-time HTML responses (excludes /analytics)</p>
              <div class="kpi-val">{data.totalViews.toLocaleString('en-US')}</div>
            </article>
            <article class="kpi-card kpi-card--lead">
              <div class="kpi-eyebrow">Accounts</div>
              <h2 class="kpi-title">Registered users</h2>
              <p class="kpi-sub">Accounts with password (non-guest)</p>
              <div class="kpi-val">{data.registeredUsers.toLocaleString('en-US')}</div>
            </article>
            <article class="kpi-card">
              <div class="kpi-eyebrow">Compute</div>
              <h2 class="kpi-title">Process CPU</h2>
              <p class="kpi-sub">Since last tick</p>
              <div class="kpi-val">
                {data.processCpuPct.toFixed(1)}
                <span class="kpi-unit">%</span>
              </div>
            </article>
            <article class="kpi-card">
              <div class="kpi-eyebrow">Memory</div>
              <h2 class="kpi-title">Host RAM</h2>
              <p class="kpi-sub">Used / total system memory</p>
              <div class="kpi-val">
                {usedRam.value}
                <span class="kpi-unit">{usedRam.unit}</span>
                <span class="muted" style={{ fontSize: '.78rem', display: 'block' }}>
                  / {totalRam.value} {totalRam.unit}
                </span>
              </div>
            </article>
            <article class="kpi-card">
              <div class="kpi-eyebrow">Realtime</div>
              <h2 class="kpi-title">SSE connections</h2>
              <p class="kpi-sub">Cart live + dashboard</p>
              <div class="kpi-val">{data.sseConnections}</div>
            </article>
          </section>

          <section class="panel-card">
            <h2>Trends</h2>
            <p class="muted">
              Rolling 60-sample sparklines from the same buffers as <code>/healthz/perf</code>.
            </p>
            <div class="chart-grid">
              <div class="chart-card">
                <div class="chart-head">
                  <span>HTTP page p50</span>
                  <span>{latestHttp.toFixed(2)} ms</span>
                </div>
                <svg
                  class="chart-canvas"
                  viewBox="0 0 240 48"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`HTTP page p50 latency trend, latest ${latestHttp.toFixed(2)} ms`}
                >
                  <defs>
                    <linearGradient id="grad-http" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stop-color="var(--accent1)" stop-opacity="0.35" />
                      <stop offset="100%" stop-color="var(--accent1)" stop-opacity="0" />
                    </linearGradient>
                  </defs>
                  <polygon points={httpChart.area} fill="url(#grad-http)" />
                  <polyline
                    points={httpChart.line}
                    fill="none"
                    stroke="var(--accent1)"
                    strokeWidth="2"
                  />
                </svg>
              </div>
              <div class="chart-card">
                <div class="chart-head">
                  <span>Host RAM used</span>
                  <span>{data.hostRamPct.toFixed(1)}%</span>
                </div>
                <svg
                  class="chart-canvas"
                  viewBox="0 0 240 48"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`Host RAM utilization trend, latest ${data.hostRamPct.toFixed(1)}%`}
                >
                  <defs>
                    <linearGradient id="grad-ram" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stop-color="var(--accent1)" stop-opacity="0.35" />
                      <stop offset="100%" stop-color="var(--accent1)" stop-opacity="0" />
                    </linearGradient>
                  </defs>
                  <polygon points={ramChart.area} fill="url(#grad-ram)" />
                  <polyline
                    points={ramChart.line}
                    fill="none"
                    stroke="var(--accent1)"
                    strokeWidth="2"
                  />
                </svg>
              </div>
              <div class="chart-card">
                <div class="chart-head">
                  <span>SSE connections</span>
                  <span>{data.sseConnections}</span>
                </div>
                <svg
                  class="chart-canvas"
                  viewBox="0 0 240 48"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`Active SSE connections trend, latest ${data.sseConnections}`}
                >
                  <defs>
                    <linearGradient id="grad-sse" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stop-color="var(--accent1)" stop-opacity="0.35" />
                      <stop offset="100%" stop-color="var(--accent1)" stop-opacity="0" />
                    </linearGradient>
                  </defs>
                  <polygon points={sseChart.area} fill="url(#grad-sse)" />
                  <polyline
                    points={sseChart.line}
                    fill="none"
                    stroke="var(--accent1)"
                    strokeWidth="2"
                  />
                </svg>
              </div>
            </div>
          </section>

          <section class="panel-card">
            <h2>Live map</h2>
            <p class="muted">
              Active browser sessions mapped deterministically across 11 global hubs routing into
              Dublin. Drag to rotate, scroll to zoom, or use arrow keys.
            </p>
            <div class="analytics-globe-split">
              <div class="analytics-globe-stage">
                <canvas
                  id="analytics-globe"
                  class={dragging ? 'analytics-globe-canvas is-dragging' : 'analytics-globe-canvas'}
                  width={512}
                  height={512}
                  tabIndex={0}
                  role="img"
                  aria-label="Interactive globe. Drag to rotate or scroll to zoom."
                  mix={[
                    on('pointerdown', (event) => {
                      dragging = true
                      lastX = event.clientX
                      lastY = event.clientY
                      ;(event.currentTarget as HTMLCanvasElement).setPointerCapture(event.pointerId)
                      handle.update()
                    }),
                    on('pointermove', (event) => {
                      if (!dragging) return
                      phi += (event.clientX - lastX) * 0.008
                      theta = Math.max(
                        -0.55,
                        Math.min(0.55, theta + (event.clientY - lastY) * 0.006),
                      )
                      lastX = event.clientX
                      lastY = event.clientY
                      pausedUntil = Date.now() + 2800
                      drawGlobe()
                    }),
                    on('pointerup', () => {
                      dragging = false
                      pausedUntil = Date.now() + 2800
                      handle.update()
                    }),
                    on('wheel', (event) => {
                      event.preventDefault()
                      scale = Math.max(0.55, Math.min(2.2, scale - event.deltaY * 0.001))
                      pausedUntil = Date.now() + 2800
                      drawGlobe()
                    }),
                    on('keydown', (event) => {
                      let step = event.shiftKey ? 0.25 : 0.1
                      if (event.key === 'ArrowLeft') {
                        event.preventDefault()
                        phi -= step
                      } else if (event.key === 'ArrowRight') {
                        event.preventDefault()
                        phi += step
                      } else if (event.key === 'ArrowUp') {
                        event.preventDefault()
                        theta = Math.max(-0.55, theta - step)
                      } else if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        theta = Math.min(0.55, theta + step)
                      } else if (event.key === '+' || event.key === '=') {
                        event.preventDefault()
                        scale = Math.min(2.2, scale + 0.15)
                      } else if (event.key === '-' || event.key === '_') {
                        event.preventDefault()
                        scale = Math.max(0.55, scale - 0.15)
                      } else if (event.key === '0') {
                        event.preventDefault()
                        phi = 0.45
                        theta = 0.28
                        scale = 1
                      }
                      pausedUntil = Date.now() + 2800
                      drawGlobe()
                    }),
                  ]}
                />
                <button
                  type="button"
                  class="btn-outline analytics-globe-reset"
                  mix={on('click', () => {
                    phi = 0.45
                    theta = 0.28
                    scale = 1
                    drawGlobe()
                  })}
                >
                  Reset view
                </button>
              </div>

              <aside class="analytics-viewers-panel" aria-label="Active viewers">
                <h3 style={{ fontSize: '.9rem', marginBottom: '.2rem' }}>Viewers</h3>
                <p class="muted" style={{ fontSize: '.78rem' }}>
                  Active HTML sessions in the last 45s.
                </p>
                <ul id="analytics-viewer-list" class="analytics-viewer-list">
                  {data.viewers.length === 0 ? (
                    <li class="muted" style={{ fontSize: '.82rem', padding: '.5rem 0' }}>
                      No recent HTML pageviews in the last 45s.
                    </li>
                  ) : (
                    data.viewers.map((v) => (
                      <li key={v.tabId} class="analytics-viewer-row">
                        <span>{v.label}</span>
                        <span class="analytics-viewer-tab">{v.tabId.slice(0, 8)}…</span>
                      </li>
                    ))
                  )}
                </ul>
              </aside>
            </div>
          </section>

          <section class="panel-card">
            <h2>Latency percentiles</h2>
            <p class="muted">
              In-process latency distribution in milliseconds (mirrors <code>/healthz/perf</code>).
            </p>
            <div class="table-scroll">
              <table class="perf-table">
                <caption class="sr-only">In-process latency percentiles</caption>
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    <th scope="col">n</th>
                    <th scope="col">p50 (ms)</th>
                    <th scope="col">p90 (ms)</th>
                    <th scope="col">p99 (ms)</th>
                  </tr>
                </thead>
                <tbody id="analytics-perf-tbody">
                  {data.percentiles.map((row) => (
                    <tr key={row.key}>
                      <th scope="row">{row.label}</th>
                      <td>{row.n.toLocaleString('en-US')}</td>
                      <td>{row.p50.toFixed(2)}</td>
                      <td>{row.p90.toFixed(2)}</td>
                      <td>{row.p99.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )
    }
  },
)
