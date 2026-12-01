import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import { getRemixGuideCopies } from './remix-guides.ts'
import { readRemixManifest } from './manifest.ts'
import { getRemixReadmeMappings } from './remix-readmes.ts'

const packagesDir = path.resolve(import.meta.dirname, '..', '..', 'packages')
const remixDir = path.join(packagesDir, 'remix')

export const remixIndexPath = path.join(remixDir, 'INDEX.md')

export interface RemixIndexEntry {
  exportNames: string[]
  description: string
  docsPath: string
}

export function getRemixIndexEntries(): RemixIndexEntry[] {
  let manifest = readRemixManifest(packagesDir).exports
  let packageDescriptions = readPackageDescriptions()
  let readmePaths = new Map(
    getRemixReadmeMappings().map((copy) => [
      copy.specifier,
      toPosixPath(path.relative(remixDir, copy.remixReadmePath)),
    ]),
  )
  let entriesByDocsPath = new Map<string, RemixIndexEntry>()

  for (let [exportName, specifier] of Object.entries(manifest)) {
    let packageName = getPackageName(specifier)
    let description = packageDescriptions.get(packageName)
    if (!description) {
      throw new Error(`${packageName} must have a non-empty package.json description`)
    }

    let docsPath = readmePaths.get(specifier)
    if (!docsPath) {
      throw new Error(`Could not find README documentation for ${exportName}`)
    }

    let existing = entriesByDocsPath.get(docsPath)
    if (existing) {
      if (existing.description !== description) {
        throw new Error(`Exports with different package descriptions link to ${docsPath}`)
      }
      existing.exportNames.push(exportName)
    } else {
      entriesByDocsPath.set(docsPath, { exportNames: [exportName], description, docsPath })
    }
  }

  return [...entriesByDocsPath.values()].sort((a, b) =>
    a.exportNames[0].localeCompare(b.exportNames[0]),
  )
}

export function createRemixIndex(): string {
  let guideRows = getRemixGuideCopies().map((guide) => {
    let guidePath = toPosixPath(path.relative(remixDir, guide.remixGuidePath))
    let sections = readGuideSections(guide.remixGuidePath)
      .map(
        (section) => `${escapeTableCell(section.title)} (L${section.startLine}-${section.endLine})`,
      )
      .join('<br>')
    return `| [${escapeTableCell(guide.title)}](${guidePath}) | ${escapeTableCell(guide.description)} | ${sections} |`
  })
  let apiRows = getRemixIndexEntries().map((entry) => {
    let exportNames = entry.exportNames.map((exportName) => `\`${exportName}\``).join('<br>')
    return `| ${exportNames} | ${escapeTableCell(entry.description)} | ${formatDocsLink(entry.docsPath)} |`
  })

  return [
    '# Remix Documentation Index',
    '',
    'Search this generated index by task, export name, or description. Use the guides for app workflows and the package READMEs for API details that match the installed Remix version.',
    '',
    '## Guides',
    '',
    '| Guide | Description | Sections |',
    '| --- | --- | --- |',
    ...guideRows,
    '',
    '## Package APIs',
    '',
    'Exports covered by the same README are grouped together.',
    '',
    '| Exports | Description | Docs |',
    '| --- | --- | --- |',
    ...apiRows,
    '',
  ].join('\n')
}

export async function syncRemixIndex(): Promise<void> {
  await fsp.writeFile(remixIndexPath, createRemixIndex())
}

interface GuideSection {
  title: string
  startLine: number
  endLine: number
}

function readGuideSections(guidePath: string): GuideSection[] {
  if (!fs.existsSync(guidePath)) return []

  let lines = fs.readFileSync(guidePath, 'utf-8').split(/\r?\n/)
  let headings: Array<{ title: string; startLine: number }> = []
  let inFence = false

  for (let index = 0; index < lines.length; index++) {
    let line = lines[index] ?? ''
    if (/^```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    let match = /^##\s+(.+?)\s*$/.exec(line)
    if (!match) continue

    let title = match[1].replace(/\s*\{#[^}]+\}\s*$/, '').trim()
    if (title) {
      headings.push({ title, startLine: index + 1 })
    }
  }

  let totalLines =
    lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
  return headings.map((heading, index) => ({
    title: heading.title,
    startLine: heading.startLine,
    endLine: index + 1 < headings.length ? headings[index + 1].startLine - 1 : totalLines,
  }))
}

function readPackageDescriptions(): Map<string, string> {
  let descriptions = new Map<string, string>()

  for (let entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue

    let packageJsonPath = path.join(packagesDir, entry.name, 'package.json')
    if (!fs.existsSync(packageJsonPath)) continue

    let packageJson: unknown = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'))
    if (!isRecord(packageJson)) continue

    let { name, description } = packageJson
    if (typeof name === 'string' && typeof description === 'string' && description.trim()) {
      descriptions.set(name, description.trim())
    }
  }

  return descriptions
}

function getPackageName(specifier: string): string {
  let parts = specifier.split('/')
  if (specifier.startsWith('@')) {
    let scope = parts[0]
    let name = parts[1]
    if (!scope || !name) {
      throw new Error(`Invalid package specifier: ${specifier}`)
    }
    return `${scope}/${name}`
  }

  let name = parts[0]
  if (!name) {
    throw new Error(`Invalid package specifier: ${specifier}`)
  }
  return name
}

function formatDocsLink(docsPath: string): string {
  return `[README](${docsPath})`
}

function escapeTableCell(value: string): string {
  return value.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ')
}

function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join('/')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
