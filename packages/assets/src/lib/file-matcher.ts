import * as fs from 'node:fs'
import picomatch from 'picomatch'

import { normalizeFilePath, resolveFilePath, isSameOrDescendantPath } from './paths.ts'
import { isNoEntityError } from './fs-errors.ts'

export type FileMatcher = (filePath: string) => boolean

export function createFileMatcher(
  pattern: string,
  rootDir: string,
  options: {
    allowDirectories?: boolean
    allowMissing?: boolean
  } = {},
): FileMatcher {
  let resolvedPatternPath = resolveFilePath(rootDir, pattern)
  let allowDirectories = options.allowDirectories ?? true
  let allowMissing = options.allowMissing ?? true

  // Leading path segments shared with `rootDir` name real directories, so glob
  // characters in them (e.g. the parentheses in `app (copy)`) are literal. Only
  // the rest of the pattern is treated as a glob.
  let rootSegments = normalizeFilePath(rootDir).split('/')
  let patternSegments = resolvedPatternPath.split('/')
  let literalSegmentCount = 0
  while (
    literalSegmentCount < rootSegments.length &&
    patternSegments[literalSegmentCount] === rootSegments[literalSegmentCount]
  ) {
    literalSegmentCount++
  }
  let literalPrefix = patternSegments.slice(0, literalSegmentCount).join('/')
  let globPattern = resolvedPatternPath.slice(literalPrefix.length)

  if (!containsGlobSyntax(globPattern)) {
    try {
      resolvedPatternPath = normalizeFilePath(fs.realpathSync(resolvedPatternPath))
    } catch (error) {
      if (!allowMissing || !isNoEntityError(error)) throw error
    }

    if (allowDirectories) {
      try {
        if (fs.statSync(resolveFilePath(rootDir, pattern)).isDirectory()) {
          return (filePath) => isSameOrDescendantPath(filePath, resolvedPatternPath)
        }
      } catch (error) {
        if (!isNoEntityError(error)) throw error
      }
    }

    return (filePath) => filePath === resolvedPatternPath
  }

  // A plain stand-in segment replaces the literal prefix on both sides, so picomatch still sees a
  // directory for the glob to hang off (e.g. `**` keeps matching the shared directory itself).
  let globMatcher = picomatch(`/_${globPattern}`, { dot: true })
  return (filePath) =>
    filePath.startsWith(literalPrefix) && globMatcher(`/_${filePath.slice(literalPrefix.length)}`)
}

function containsGlobSyntax(pattern: string): boolean {
  return /[*?[\]{}()!+@]/.test(pattern)
}
