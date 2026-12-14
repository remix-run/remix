import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import { parseSync } from 'oxc-parser'
import { rewriteMarkdownLinkDestinations } from 'remix-docs-shared/markdown/parser'
import { readRemixManifest } from './manifest.ts'

const packagesDir = path.resolve(import.meta.dirname, '..', '..', 'packages')
const remixDir = path.join(packagesDir, 'remix')
const remixSrcDir = path.join(remixDir, 'src')
const cliPackageName = '@remix-run/cli'

export interface RemixReadmeCopy {
  remixPath: string
  specifier: string
  sourceReadmePath: string
  remixReadmePath: string
}

type PackageJson = {
  exports?: Record<string, unknown>
}

export function getRemixReadmeMappings(): RemixReadmeCopy[] {
  let manifest = readRemixManifest(packagesDir).exports
  let packageJsonByName = readPackageJsonByName()
  let mappings: RemixReadmeCopy[] = []

  for (let [remixPath, specifier] of Object.entries(manifest)) {
    let mapping = getRemixReadmeMapping(remixPath, specifier, packageJsonByName)
    if (mapping) {
      mappings.push(mapping)
    }
  }

  let cliReadmePath = findReadmePath('cli')
  if (cliReadmePath) {
    mappings.push({
      remixPath: 'remix/cli',
      specifier: cliPackageName,
      sourceReadmePath: cliReadmePath,
      remixReadmePath: getRemixReadmePath(cliPackageName, cliReadmePath),
    })
  }

  return mappings
}

export function getRemixReadmeCopies(): RemixReadmeCopy[] {
  let copiesByPath = new Map<string, RemixReadmeCopy>()

  for (let mapping of getRemixReadmeMappings()) {
    if (!copiesByPath.has(mapping.remixReadmePath)) {
      copiesByPath.set(mapping.remixReadmePath, mapping)
    }
  }

  return [...copiesByPath.values()]
}

export async function syncRemixReadmes(): Promise<RemixReadmeCopy[]> {
  await removeRemixReadmes()

  let mappings = getRemixReadmeMappings()
  let copies = getRemixReadmeCopies()
  for (let copy of copies) {
    let markdown = await fsp.readFile(copy.sourceReadmePath, 'utf-8')
    let installedMarkdown = rewriteLinksToRemixReadmes(markdown, copy.remixReadmePath, mappings)

    await fsp.mkdir(path.dirname(copy.remixReadmePath), { recursive: true })
    await fsp.writeFile(copy.remixReadmePath, installedMarkdown)
  }

  return copies
}

export function rewriteLinksToRemixReadmes(
  markdown: string,
  outputPath: string,
  mappings: RemixReadmeCopy[] = getRemixReadmeMappings(),
): string {
  let readmePaths = getReadmePathsByUrlPath(mappings)

  return rewriteMarkdownLinkDestinations(markdown, (href) => {
    // Guides link to API pages on the same docs site with root-relative paths like `/api/router/`.
    let isRootRelative = href.startsWith('/') && !href.startsWith('//')
    let url = isRootRelative ? parseUrl(href, 'https://docs.remix.run') : parseUrl(href)
    if (!url || url.protocol !== 'https:' || url.port) return

    let readmePath: string | undefined
    if (url.hostname === 'docs.remix.run') {
      let apiPath = url.pathname.replace(/^\/api(?=\/)/, '')
      readmePath = readmePaths.api.get(withoutTrailingSlash(apiPath))
    } else if (url.hostname === 'github.com') {
      readmePath = readmePaths.github.get(withoutTrailingSlash(url.pathname))
    }
    // A README's link to its own API docs stays external rather than pointing at itself.
    if (!readmePath || path.resolve(readmePath) === path.resolve(outputPath)) return

    let relativePath = toPosixPath(path.relative(path.dirname(outputPath), readmePath))
    let localHref = relativePath.startsWith('.') ? relativePath : `./${relativePath}`
    return `${localHref}${url.search}${url.hash}`
  })
}

function getReadmePathsByUrlPath(mappings: RemixReadmeCopy[]): {
  api: Map<string, string>
  github: Map<string, string>
} {
  let api = new Map<string, string>()
  let github = new Map<string, string>()

  for (let mapping of mappings) {
    // API docs URLs drop the `remix/` scope: `remix/router` is at `/api/router/`.
    api.set(`/${mapping.remixPath.replace(/^remix\//, '')}`, mapping.remixReadmePath)

    let sourcePath = toPosixPath(path.relative(packagesDir, mapping.sourceReadmePath))
    let readmePath = `packages/${sourcePath}`
    let directoryPath = path.posix.dirname(readmePath)
    for (let repositoryPath of [readmePath, directoryPath]) {
      github.set(`/remix-run/remix/blob/main/${repositoryPath}`, mapping.remixReadmePath)
      github.set(`/remix-run/remix/tree/main/${repositoryPath}`, mapping.remixReadmePath)
    }
  }

  return { api, github }
}

function parseUrl(href: string, base?: string): URL | undefined {
  try {
    return new URL(href, base)
  } catch {
    return undefined
  }
}

function withoutTrailingSlash(pathname: string): string {
  return pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
}

async function removeRemixReadmes(): Promise<void> {
  let readmePaths = await findReadmePaths(remixSrcDir)
  await Promise.all(readmePaths.map((readmePath) => fsp.rm(readmePath, { force: true })))
}

export function isPrivateModule(entryPath: string): boolean {
  if (!isFile(entryPath)) return false

  let source = fs.readFileSync(entryPath, 'utf-8')
  if (!source.includes('@module') || !source.includes('@private')) return false

  return parseSync(entryPath, source).comments.some(
    (comment) =>
      comment.type === 'Block' &&
      comment.value.startsWith('*') &&
      /^\s*\*\s*@module(?:\s|$)/m.test(comment.value) &&
      /^\s*\*\s*@private(?:\s|$)/m.test(comment.value),
  )
}

function getRemixReadmeMapping(
  remixPath: string,
  specifier: string,
  packageJsonByName: Map<string, PackageJson>,
): RemixReadmeCopy | undefined {
  let { packageName, packageDirName, subPath } = parseSpecifier(specifier)
  let exportConfig = packageJsonByName.get(packageName)?.exports?.[subPath ? `./${subPath}` : '.']
  let sourceEntryPath = getSourceEntryPath(exportConfig)
  if (sourceEntryPath && isPrivateModule(path.join(packagesDir, packageDirName, sourceEntryPath))) {
    return undefined
  }

  let subpathReadme =
    subPath && sourceEntryPath ? findReadmePath(packageDirName, sourceEntryPath) : undefined
  let sourceReadmePath = subpathReadme ?? findReadmePath(packageDirName)
  if (!sourceReadmePath) {
    throw new Error(`Could not find README documentation for ${remixPath}`)
  }

  return {
    remixPath,
    specifier,
    sourceReadmePath,
    remixReadmePath: getRemixReadmePath(specifier, sourceReadmePath),
  }
}

function getRemixReadmePath(specifier: string, sourceReadmePath: string): string {
  let { packageDirName } = parseSpecifier(specifier)
  let packageDir = path.join(packagesDir, packageDirName)
  let sourceDirectory = path.relative(packageDir, path.dirname(sourceReadmePath))
  let sourceParts = sourceDirectory ? sourceDirectory.split(path.sep) : []
  if (sourceParts[0] === 'src') {
    sourceParts.shift()
  }

  return path.join(remixSrcDir, packageDirName, ...sourceParts, 'README.md')
}

function readPackageJsonByName(): Map<string, PackageJson> {
  let packageJsonByName = new Map<string, PackageJson>()

  for (let entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue

    let packageJsonPath = path.join(packagesDir, entry.name, 'package.json')
    if (!isFile(packageJsonPath)) continue

    let packageJson: unknown = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'))
    if (!isPackageJson(packageJson)) continue

    packageJsonByName.set(packageJson.name, packageJson)
  }

  return packageJsonByName
}

function isPackageJson(value: unknown): value is PackageJson & { name: string } {
  return (
    value !== null && typeof value === 'object' && 'name' in value && typeof value.name === 'string'
  )
}

function parseSpecifier(specifier: string): {
  packageName: string
  packageDirName: string
  subPath: string
} {
  let parts = specifier.split('/')
  let firstPart = parts[0]
  if (!firstPart) {
    throw new Error(`Invalid package specifier: ${specifier}`)
  }

  let packageName: string
  let subPathParts: string[]
  if (firstPart.startsWith('@')) {
    let secondPart = parts[1]
    if (!secondPart) {
      throw new Error(`Invalid scoped package specifier: ${specifier}`)
    }
    packageName = `${firstPart}/${secondPart}`
    subPathParts = parts.slice(2)
  } else {
    packageName = firstPart
    subPathParts = parts.slice(1)
  }

  return {
    packageName,
    packageDirName: packageName.replace('@remix-run/', ''),
    subPath: subPathParts.join('/'),
  }
}

function getSourceEntryPath(exportConfig: unknown): string | undefined {
  if (typeof exportConfig === 'string') {
    return exportConfig
  }

  if (exportConfig === null || typeof exportConfig !== 'object' || Array.isArray(exportConfig)) {
    return undefined
  }

  if ('types' in exportConfig && typeof exportConfig.types === 'string') {
    return exportConfig.types
  }

  if ('default' in exportConfig && typeof exportConfig.default === 'string') {
    return exportConfig.default
  }

  return undefined
}

function findReadmePath(packageDirName: string, sourceEntryPath?: string): string | undefined {
  let packageDir = path.join(packagesDir, packageDirName)
  if (sourceEntryPath) {
    let colocatedReadmePath = path.join(packageDir, path.dirname(sourceEntryPath), 'README.md')
    if (isFile(colocatedReadmePath)) {
      return colocatedReadmePath
    }

    let nestedReadmePath = path.join(
      packageDir,
      path.dirname(sourceEntryPath),
      path.basename(sourceEntryPath, path.extname(sourceEntryPath)),
      'README.md',
    )
    return isFile(nestedReadmePath) ? nestedReadmePath : undefined
  }

  let readmePath = path.join(packageDir, 'README.md')
  return isFile(readmePath) ? readmePath : undefined
}

async function findReadmePaths(directory: string): Promise<string[]> {
  let entries = await fsp.readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return []
    }
    throw error
  })

  let readmePaths: string[] = []
  for (let entry of entries) {
    let entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      readmePaths.push(...(await findReadmePaths(entryPath)))
    } else if (entry.name === 'README.md') {
      readmePaths.push(entryPath)
    }
  }

  return readmePaths
}

function isFile(filePath: string): boolean {
  return fs.statSync(filePath, { throwIfNoEntry: false })?.isFile() ?? false
}

function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join('/')
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}
