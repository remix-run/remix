import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import sharp from 'sharp'

import { sqlite, timedSync } from '../db.ts'

export type ImageSize = 40 | 48 | 96 | 256

const IMAGE_QUALITY: Record<ImageSize, number> = {
  40: 65,
  48: 65,
  96: 75,
  256: 80,
}

const DEMO_ROOT = path.resolve(import.meta.dirname, '../..')
const ORIGINALS_DIR = path.join(DEMO_ROOT, 'tmp/originals')
const CACHE_DIR = path.join(DEMO_ROOT, 'tmp/img-cache')

const PALETTES: ReadonlyArray<[string, string, string, string]> = [
  ['#e9e4d9', '#1a5552', '#c78a4b', '#2c3e3c'],
  ['#eae6dd', '#3c5a6c', '#b56e4c', '#1f2f38'],
  ['#ebe3d8', '#7d4431', '#3b6a64', '#33241e'],
  ['#e8e6dc', '#5b4d78', '#c4833e', '#2b2438'],
  ['#e4e8ea', '#1e506b', '#4d9b8f', '#192a35'],
  ['#ede9e0', '#3d4849', '#b85c38', '#232829'],
  ['#e7e4dd', '#6c5236', '#2e6b62', '#2d231a'],
  ['#e6e8e6', '#234a52', '#a64d4d', '#1c2b2e'],
  ['#eee7dc', '#7a582b', '#2c6864', '#362714'],
  ['#e9e5de', '#5d4766', '#2b7369', '#2b2130'],
  ['#e5e9e7', '#1f6473', '#c27942', '#17343b'],
  ['#ece6dc', '#8c3d34', '#2a6b63', '#381c18'],
  ['#f0ece2', '#4c5e4e', '#b26f3e', '#242d25'],
  ['#e5e6e8', '#2d3b4e', '#b56a3b', '#1b222c'],
  ['#eae4dc', '#6b3e4f', '#2f6d65', '#301c24'],
  ['#e9e5dd', '#5b5143', '#27685f', '#29241d'],
  ['#ebe6df', '#4d5d73', '#b35c47', '#232b36'],
  ['#e6e7e4', '#35544a', '#b87638', '#1d2e28'],
  ['#ece4d8', '#6e492b', '#28645d', '#332215'],
]

const memoryCache = new Map<string, Uint8Array>()
const inFlight = new Map<string, Promise<Uint8Array>>()
const MAX_MEMORY_ENTRIES = 1200

export function imageKeyFromUrl(url: string): string {
  let hashHex = createHash('sha256').update(url).digest('hex').slice(0, 16)
  let cleanPath = url.split('?')[0] ?? ''
  let ext = path.extname(cleanPath).toLowerCase()
  if (ext !== '.jpg' && ext !== '.jpeg' && ext !== '.png' && ext !== '.webp') {
    ext = '.jpg'
  }
  return `${hashHex}${ext}`
}

export function parseImageSize(raw: string): ImageSize | null {
  if (raw === '40') return 40
  if (raw === '48') return 48
  if (raw === '96') return 96
  if (raw === '256') return 256
  return null
}

function hash(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function buildFallbackSvg(key: string, size: ImageSize): string {
  let h = hash(key)
  let palette = PALETTES[h % PALETTES.length]
  let [bg, primary, accent, ink] = palette
  let motif = (h >>> 3) % 6
  let angle = (h >>> 6) % 45

  let shapes = ''
  if (motif === 0) {
    shapes = `
      <rect x="44" y="42" width="168" height="172" rx="14" fill="${primary}" opacity="0.14"/>
      <rect x="58" y="54" width="66" height="148" rx="10" fill="${primary}"/>
      <rect x="132" y="54" width="66" height="92" rx="10" fill="${accent}"/>
      <rect x="132" y="156" width="66" height="46" rx="10" fill="${ink}"/>
    `
  } else if (motif === 1) {
    shapes = `
      <circle cx="128" cy="128" r="74" fill="${primary}" opacity="0.16"/>
      <circle cx="128" cy="128" r="52" fill="${primary}"/>
      <circle cx="152" cy="104" r="24" fill="${accent}"/>
      <line x1="62" y1="194" x2="194" y2="62" stroke="${ink}" stroke-width="10" stroke-linecap="round"/>
    `
  } else if (motif === 2) {
    shapes = `
      <rect x="48" y="64" width="160" height="36" rx="8" fill="${ink}"/>
      <rect x="58" y="110" width="150" height="36" rx="8" fill="${primary}"/>
      <rect x="44" y="156" width="164" height="36" rx="8" fill="${accent}"/>
      <circle cx="76" cy="82" r="6" fill="${bg}"/>
      <circle cx="86" cy="128" r="6" fill="${bg}"/>
    `
  } else if (motif === 3) {
    shapes = `
      <ellipse cx="128" cy="196" rx="64" ry="16" fill="${ink}" opacity="0.2"/>
      <path d="M92 66h72l-10 38c26 16 32 48 18 76-10 18-78 18-88 0-14-28-8-60 18-76z" fill="${primary}"/>
      <rect x="88" y="56" width="80" height="16" rx="8" fill="${accent}"/>
      <path d="M110 116c18 10 34 10 48 0" stroke="${bg}" stroke-width="8" fill="none" stroke-linecap="round"/>
    `
  } else if (motif === 4) {
    shapes = `
      <rect x="54" y="54" width="26" height="148" rx="13" fill="${primary}"/>
      <rect x="96" y="72" width="26" height="130" rx="13" fill="${accent}"/>
      <rect x="138" y="46" width="26" height="156" rx="13" fill="${ink}"/>
      <rect x="180" y="84" width="26" height="118" rx="13" fill="${primary}" opacity="0.72"/>
      <rect x="44" y="154" width="168" height="14" rx="7" fill="${bg}" opacity="0.88"/>
    `
  } else {
    shapes = `
      <polygon points="128,46 206,90 128,134 50,90" fill="${accent}"/>
      <polygon points="50,90 128,134 128,210 50,166" fill="${primary}"/>
      <polygon points="206,90 128,134 128,210 206,166" fill="${ink}"/>
    `
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1" gradientTransform="rotate(${angle})">
      <stop offset="0%" stop-color="${bg}"/>
      <stop offset="100%" stop-color="${bg}" stop-opacity="0.72"/>
    </linearGradient>
  </defs>
  <rect width="256" height="256" rx="0" fill="#f7f5f0"/>
  <rect width="256" height="256" rx="0" fill="url(#g)"/>
  <g opacity="0.22" stroke="${ink}" stroke-width="1">
    <line x1="0" y1="64" x2="256" y2="64"/>
    <line x1="0" y1="128" x2="256" y2="128"/>
    <line x1="0" y1="192" x2="256" y2="192"/>
    <line x1="64" y1="0" x2="64" y2="256"/>
    <line x1="128" y1="0" x2="128" y2="256"/>
    <line x1="192" y1="0" x2="192" y2="256"/>
  </g>
  ${shapes}
</svg>`
}

function sanitizeFileKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]/g, '_')
}

function lookupImageSourceUrl(key: string): string | null {
  try {
    let row = timedSync(
      () =>
        sqlite.prepare('SELECT url FROM image_sources WHERE key = ?').get(key) as
          | { url?: string }
          | undefined,
    )
    return row?.url ?? null
  } catch {
    return null
  }
}

async function fetchOriginalBytes(key: string): Promise<Buffer | null> {
  if (process.env.NODE_ENV === 'test') return null
  let safeKey = sanitizeFileKey(key)
  let originalPath = path.join(ORIGINALS_DIR, safeKey)
  try {
    if (fs.existsSync(originalPath)) {
      let bytes = await fs.promises.readFile(originalPath)
      if (bytes.length > 0) return bytes
    }
  } catch {
    // Fall through to remote fetch
  }

  let remoteUrl = lookupImageSourceUrl(key)
  if (!remoteUrl) return null

  try {
    let res = await fetch(remoteUrl, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    let buf = Buffer.from(await res.arrayBuffer())
    if (buf.length === 0) return null
    await fs.promises.mkdir(ORIGINALS_DIR, { recursive: true })
    await fs.promises.writeFile(originalPath, buf).catch(() => {})
    return buf
  } catch {
    return null
  }
}

function putMemoryCache(cacheKey: string, bytes: Uint8Array): void {
  if (memoryCache.has(cacheKey)) {
    memoryCache.delete(cacheKey)
  } else if (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    let oldest = memoryCache.keys().next().value
    if (oldest !== undefined) memoryCache.delete(oldest)
  }
  memoryCache.set(cacheKey, bytes)
}

export async function renderCatalogImageWebp(key: string, size: ImageSize): Promise<Uint8Array> {
  let cacheKey = `${size}:${key}`
  let mem = memoryCache.get(cacheKey)
  if (mem) {
    memoryCache.delete(cacheKey)
    memoryCache.set(cacheKey, mem)
    return mem
  }

  let pending = inFlight.get(cacheKey)
  if (pending) return pending

  let task = (async () => {
    let safeKey = sanitizeFileKey(key)
    let diskPath = path.join(CACHE_DIR, String(size), `${safeKey}.webp`)

    if (process.env.NODE_ENV !== 'test') {
      try {
        if (fs.existsSync(diskPath)) {
          let diskBytes = new Uint8Array(await fs.promises.readFile(diskPath))
          if (diskBytes.length > 0) {
            putMemoryCache(cacheKey, diskBytes)
            return diskBytes
          }
        }
      } catch {
        // Re-generate below
      }
    }

    let original = await fetchOriginalBytes(key)
    let quality = IMAGE_QUALITY[size]
    let webpBuffer: Buffer

    if (original) {
      webpBuffer = await sharp(original)
        .resize(size, size, { fit: 'cover' })
        .webp({ quality })
        .toBuffer()
    } else {
      let svg = buildFallbackSvg(key, size)
      webpBuffer = await sharp(Buffer.from(svg)).resize(size, size).webp({ quality }).toBuffer()
    }

    let bytes = new Uint8Array(webpBuffer)
    putMemoryCache(cacheKey, bytes)

    if (process.env.NODE_ENV !== 'test') {
      await fs.promises.mkdir(path.dirname(diskPath), { recursive: true }).catch(() => {})
      await fs.promises.writeFile(diskPath, bytes).catch(() => {})
    }

    return bytes
  })().finally(() => {
    inFlight.delete(cacheKey)
  })

  inFlight.set(cacheKey, task)
  return task
}
