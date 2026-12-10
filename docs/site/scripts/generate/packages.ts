import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as s from 'remix/data-schema'
import {
  getDocsPackagePath,
  hasRemixPackage,
  isExcludedRemixPackage,
  mapToRemixPackage,
} from '../../app/utils/package-manifest.ts'
import { isPrivateModule } from '../../../../scripts/utils/remix-readmes.ts'
import { info, invariant, warn } from './utils.ts'

type PackageOverview = {
  docsPackage: string
  packageDir: string
  readmePath?: string
}

const PackageJsonSchema = s.object({
  name: s.string(),
  exports: s.optional(s.record(s.string(), s.any())),
})

type PackageJson = s.InferOutput<typeof PackageJsonSchema>

const REPO_DIR = path.resolve('..', '..')
const PACKAGES_DIR = path.join(REPO_DIR, 'packages')
const REMIX_PACKAGE_NAME = 'remix'
const JAVASCRIPT_CODE_FENCE_LANGUAGES = new Set(['js', 'jsx', 'ts', 'tsx'])
const SHELL_CODE_FENCE_LANGUAGES = new Set(['', 'bash', 'sh', 'shell'])

export async function discoverPackageOverviews(): Promise<PackageOverview[]> {
  let packageDirs = await fs.readdir(PACKAGES_DIR, { withFileTypes: true })
  let overviews: PackageOverview[] = []

  for (let entry of packageDirs) {
    if (!entry.isDirectory()) continue

    let packageDir = path.join(PACKAGES_DIR, entry.name)
    let packageJsonPath = path.join(packageDir, 'package.json')

    try {
      let packageJson = await readPackageJson(packageJsonPath)
      let packageName = packageJson.name

      let readmePath = path.join(packageDir, 'README.md')
      let hasReadme = await isFile(readmePath)

      if (!hasReadme) {
        warn(`Missing README.md for package: ${packageName}`)
      }

      let overview: PackageOverview = {
        docsPackage: getDocsPackageName(packageName),
        packageDir,
      }
      if (hasReadme) {
        overview.readmePath = readmePath
      }
      overviews.push(overview)

      if (packageJson.name !== REMIX_PACKAGE_NAME) {
        let subpathOverviews = await discoverPackageSubpathOverviews(packageDir, packageJson)
        overviews.push(...subpathOverviews)
      }
    } catch (error) {
      if (!isErrnoException(error) || error.code !== 'ENOENT') {
        throw error
      }
    }
  }

  return overviews.sort((a, b) => a.docsPackage.localeCompare(b.docsPackage))
}

async function discoverPackageSubpathOverviews(
  packageDir: string,
  packageJson: PackageJson,
): Promise<PackageOverview[]> {
  let exports = packageJson.exports
  if (!exports) return []

  let overviews: PackageOverview[] = []
  for (let [exportPath, exportConfig] of Object.entries(exports)) {
    if (!exportPath.startsWith('./') || exportPath === './package.json') continue

    let entryPath = getExportEntryPath(exportConfig)
    if (!entryPath || isPrivateModule(path.join(packageDir, entryPath))) continue

    let exportSubpath = exportPath.slice(2) // e.g. "fetch-router/routes"
    let docsPackage = getDocsPackageName(`${packageJson.name}/${exportSubpath}`)
    let readmePath = await findReadmePath(
      packageDir,
      entryPath,
      shouldUsePackageReadmeForSubpath(packageJson.name, exportSubpath),
    )
    if (!readmePath) continue

    overviews.push({
      docsPackage,
      packageDir,
      readmePath,
    })
  }

  return overviews
}

export async function writePackageOverviewFiles(overviews: PackageOverview[], docsDir: string) {
  for (let overview of overviews) {
    let packagePath = getDocsPackagePath(overview.docsPackage)
    let mdPath = path.join(docsDir, packagePath, 'overview.md')
    await fs.mkdir(path.dirname(mdPath), { recursive: true })
    await fs.rm(path.join(docsDir, packagePath, 'index.md'), { force: true })

    let body: string
    if (overview.readmePath) {
      body = await fs.readFile(overview.readmePath, 'utf-8')
      warnOnInvalidReadmeSyntax(body, overview.readmePath)
      body = normalizeReadmeMarkdown(body, overview.docsPackage, overview.readmePath)
    } else {
      body = getMissingReadmeMarkdown(overview.docsPackage, overview.packageDir)
    }

    info(`Writing package overview file: ${mdPath}`)
    await fs.writeFile(mdPath, [frontmatter(overview), body.trim(), ''].join('\n\n'))
  }
}

async function readPackageJson(packageJsonPath: string): Promise<PackageJson> {
  let packageJson: unknown = JSON.parse(await fs.readFile(packageJsonPath, 'utf-8'))
  let result = s.parseSafe(PackageJsonSchema, packageJson)
  invariant(result.success, `Invalid package.json: ${packageJsonPath}`)
  return result.value
}

const ExportConfigSchema = s.union([
  s.string(),
  s.object({
    default: s.optional(s.string()),
    types: s.optional(s.string()),
  }),
])

function getExportEntryPath(exportConfig: unknown): string | undefined {
  let result = s.parseSafe(ExportConfigSchema, exportConfig)
  if (!result.success) return undefined

  let config = result.value
  return typeof config === 'string' ? config : (config.types ?? config.default)
}

function shouldUsePackageReadmeForSubpath(packageName: string, exportSubpath: string): boolean {
  return hasRemixPackage(packageName) && !exportSubpath.includes('/')
}

async function findReadmePath(
  packageDir: string,
  entryPath: string,
  fallbackToPackageReadme = false,
): Promise<string | undefined> {
  let colocatedReadmePath = path.join(packageDir, path.dirname(entryPath), 'README.md')
  if (await isFile(colocatedReadmePath)) {
    return colocatedReadmePath
  }

  let nestedReadmePath = path.join(
    packageDir,
    path.dirname(entryPath),
    path.basename(entryPath, path.extname(entryPath)),
    'README.md',
  )
  if (await isFile(nestedReadmePath)) {
    return nestedReadmePath
  }

  if (fallbackToPackageReadme) {
    let packageReadmePath = path.join(packageDir, 'README.md')
    if (await isFile(packageReadmePath)) {
      return packageReadmePath
    }
  }

  return undefined
}

function normalizeReadmeMarkdown(
  markdown: string,
  docsPackage: string,
  readmePath: string,
): string {
  return markdown
    .replace(/^# .*(?:\r?\n|$)/, `# ${docsPackage}\n`)
    .replace(
      /\]\((?:\.\/)?README\.md(#[^)]+)?\)/g,
      (_, hash: string | undefined) => `](${hash ?? './'})`,
    )
    .replace(
      /\]\((\.{1,2}\/[^)#?]*\/)(#[^)]*)?\)/g,
      (_, relativePath: string, hash: string | undefined) => {
        let targetPath = path.resolve(path.dirname(readmePath), relativePath)
        let repoPath = path.relative(REPO_DIR, targetPath)
        if (repoPath.startsWith('..') || path.isAbsolute(repoPath)) {
          return `](${relativePath}${hash ?? ''})`
        }

        return `](https://github.com/remix-run/remix/tree/main/${repoPath.replaceAll(path.sep, '/')}${hash ?? ''})`
      },
    )
}

function warnOnInvalidReadmeSyntax(markdown: string, readmePath: string) {
  let lines = markdown.split('\n')
  let codeFence: { lang: string; line: number } | undefined
  let codeLines: string[] = []

  for (let [index, line] of lines.entries()) {
    let fenceMatch = line.match(/^```\s*([\w-]*)/)

    if (fenceMatch) {
      if (codeFence) {
        warnOnInvalidReadmeCodeFenceSyntax(codeLines.join('\n'), codeFence, readmePath)
        codeFence = undefined
        codeLines = []
      } else {
        codeFence = { lang: fenceMatch[1]?.toLowerCase() ?? '', line: index + 1 }
      }
      continue
    }

    if (codeFence) {
      codeLines.push(line)
    }
  }

  if (codeFence) {
    warnOnInvalidReadmeCodeFenceSyntax(codeLines.join('\n'), codeFence, readmePath)
  }
}

function warnOnInvalidReadmeCodeFenceSyntax(
  code: string,
  codeFence: { lang: string; line: number },
  readmePath: string,
) {
  let relativeReadmePath = path.relative(process.cwd(), readmePath)

  if (JAVASCRIPT_CODE_FENCE_LANGUAGES.has(codeFence.lang) && hasUmbrellaImportSpecifier(code)) {
    warn(
      `Potential invalid import syntax in ${relativeReadmePath}:${codeFence.line}. ` +
        `Prefer importing from \`remix/*\` instead of \`@remix-run/*\`.`,
    )
  }

  if (SHELL_CODE_FENCE_LANGUAGES.has(codeFence.lang) && hasUmbrellaInstallSpecifier(code)) {
    warn(
      `Potential invalid install syntax in ${relativeReadmePath}:${codeFence.line}. ` +
        `Prefer installing \`remix\` instead of \`@remix-run/*\`.`,
    )
  }
}

function hasUmbrellaImportSpecifier(code: string): boolean {
  let imports = code.matchAll(
    /\b(?:from\s+|import\s*\(\s*|import\s+)['"](@remix-run\/[\w-]+(?:\/[\w./-]+)?)['"]/g,
  )
  for (let [, specifier] of imports) {
    if (!isExcludedRemixPackage(specifier)) return true
  }
  return false
}

function hasUmbrellaInstallSpecifier(code: string): boolean {
  let commands = code.matchAll(
    /\b(?:npm\s+(?:i|install)|pnpm\s+add|yarn\s+add|bun\s+add)\s+([^\n]*)/g,
  )
  for (let [, packages] of commands) {
    let specifiers = packages.match(/@remix-run\/[\w-]+(?:\/[\w./-]+)?/g) ?? []
    if (specifiers.some((specifier) => !isExcludedRemixPackage(specifier))) return true
  }
  return false
}

function getDocsPackageName(packageName: string): string {
  if (packageName === 'remix') {
    return 'remix'
  }

  invariant(packageName.startsWith('@remix-run/'), `Unexpected package name: ${packageName}`)
  return mapToRemixPackage(packageName)
}

function frontmatter(overview: PackageOverview): string {
  return ['---', 'type: "package"', `title: ${JSON.stringify(overview.docsPackage)}`, '---'].join(
    '\n',
  )
}

function getMissingReadmeMarkdown(docsPackage: string, packageDir: string): string {
  let relativePackageDir = path.relative(REPO_DIR, packageDir)
  return [
    `# ${docsPackage}`,
    '',
    `This package does not have a README yet. Add one at \`${relativePackageDir}/README.md\`.`,
  ].join('\n')
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    let stat = await fs.stat(filePath)
    return stat.isFile()
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}
