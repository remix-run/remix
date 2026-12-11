import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

type ClauseLevel = 'MUST' | 'MUST NOT' | 'REQUIRED' | 'SHOULD' | 'SHOULD NOT' | 'MAY' | 'NORMATIVE'
type ClauseStatus = 'covered' | 'partial' | 'uncovered' | 'out-of-scope'

interface RatchetBounds {
  minCovered: number
  maxUncovered: number
  maxOpenGaps: number
  maxOutOfScope: number
}

interface Clause {
  id: string
  section: string
  level: ClauseLevel
  summary: string
  specQuote: string
  status: ClauseStatus
  tests: number[]
  gap?: string
  reason?: string
}

interface ClausesDocument {
  specVersion: string
  specFile: string
  testFile: string
  ratchet: RatchetBounds
  clauses: Clause[]
}

interface SectionBlock {
  id: string
  title: string
  lines: Array<{ lineNumber: number; text: string; inCodeBlock: boolean }>
}

interface SectionStats {
  section: string
  title: string
  total: number
  testable: number
  covered: number
  partial: number
  uncovered: number
  outOfScope: number
}

const VALID_LEVELS = new Set<ClauseLevel>([
  'MUST',
  'MUST NOT',
  'REQUIRED',
  'SHOULD',
  'SHOULD NOT',
  'MAY',
  'NORMATIVE',
])

const VALID_STATUSES = new Set<ClauseStatus>(['covered', 'partial', 'uncovered', 'out-of-scope'])

const NORMATIVE_KEYWORD_RE = /\*\*(?:MUST NOT|MUST|REQUIRED|SHOULD NOT|SHOULD|NEVER|MAY)\.?\*\*/g

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '../..')
const CLAUSES_PATH = path.join(HERE, 'clauses.json')

function normalizeWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim()
}

function parseSectionHeading(line: string): { id: string; title: string } | undefined {
  let numbered = line.match(/^#{2,3}\s+(\d+(?:\.\d+)?)\.?\s+(.+)$/)
  if (numbered) {
    return { id: numbered[1], title: numbered[2].trim() }
  }
  let appendix = line.match(/^##\s+Appendix\s+([A-Z]):\s+(.+)$/)
  if (appendix) {
    return { id: appendix[1], title: `Appendix ${appendix[1]}: ${appendix[2].trim()}` }
  }
  return undefined
}

function parseSpecSections(specText: string): Map<string, SectionBlock> {
  let sections = new Map<string, SectionBlock>()
  let current: SectionBlock | undefined
  let inCodeBlock = false
  let rawLines = specText.split(/\r?\n/)

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i]
    let trimmed = line.trim()
    if (trimmed.startsWith('```')) {
      inCodeBlock = !inCodeBlock
      if (current) {
        current.lines.push({ lineNumber: i + 1, text: line, inCodeBlock: true })
      }
      continue
    }

    if (!inCodeBlock) {
      let heading = parseSectionHeading(line)
      if (heading) {
        current = { id: heading.id, title: heading.title, lines: [] }
        if (sections.has(heading.id)) throw new Error(`Duplicate section §${heading.id}`)
        sections.set(heading.id, current)
        continue
      }
    }

    if (current) {
      current.lines.push({ lineNumber: i + 1, text: line, inCodeBlock })
    }
  }

  return sections
}

function buildSectionIndex(section: SectionBlock): {
  normalizedText: string
  lineSpans: Array<{
    lineNumber: number
    text: string
    start: number
    end: number
    inCodeBlock: boolean
  }>
} {
  let parts: string[] = []
  let lineSpans: Array<{
    lineNumber: number
    text: string
    start: number
    end: number
    inCodeBlock: boolean
  }> = []
  let offset = 0

  for (let entry of section.lines) {
    let norm = normalizeWhitespace(entry.text)
    if (!norm) continue
    if (parts.length > 0) {
      parts.push(' ')
      offset += 1
    }
    let start = offset
    parts.push(norm)
    offset += norm.length
    lineSpans.push({
      lineNumber: entry.lineNumber,
      text: norm,
      start,
      end: offset,
      inCodeBlock: entry.inCodeBlock,
    })
  }

  return { normalizedText: parts.join(''), lineSpans }
}

function parsePlaywrightTests(testSource: string): Map<number, { id: number; title: string }> {
  let tests = new Map<number, { id: number; title: string }>()
  for (let call of testSource.matchAll(/^\s*test\(\s*([^\n]*)/gm)) {
    let match = call[1].match(/^(['"`])(\d+)\.\s*(.+)\1\s*,/)
    if (!match) throw new Error(`Expected a numbered test title: ${call[1]}`)
    let id = Number(match[2])
    let title = normalizeWhitespace(match[3])
    if (tests.has(id)) throw new Error(`Duplicate test #${id}`)
    tests.set(id, { id, title })
  }

  return tests
}

function formatPct(numerator: number, denominator: number): string {
  if (denominator === 0) return 'n/a'
  return `${((numerator / denominator) * 100).toFixed(1)}%`
}

function padRight(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length)
}

function padLeft(value: string, width: number): string {
  return value.length >= width ? value : ' '.repeat(width - value.length) + value
}

function main(): void {
  let args = new Set(process.argv.slice(2))
  let showGaps = args.has('--gaps')
  let showAll = args.has('--all')
  let jsonOutput = args.has('--json')
  let tighten = args.has('--tighten')

  let doc: ClausesDocument = JSON.parse(fs.readFileSync(CLAUSES_PATH, 'utf8'))
  let specPath = path.resolve(REPO_ROOT, doc.specFile)
  let testPath = path.resolve(REPO_ROOT, doc.testFile)

  let specText = fs.readFileSync(specPath, 'utf8')
  let testSource = fs.readFileSync(testPath, 'utf8')

  let sections = parseSpecSections(specText)
  let sectionIndices = new Map<string, ReturnType<typeof buildSectionIndex>>()
  for (let [id, block] of sections) {
    sectionIndices.set(id, buildSectionIndex(block))
  }

  let tests = parsePlaywrightTests(testSource)
  let errors: string[] = []
  // Whitespace before </template> changes the wire bytes and breaks incremental delivery.
  for (let block of specText.matchAll(/^ *`{3}html\s*\n([\s\S]*?)^ *`{3}/gm)) {
    let html = block[1]
    let templates = html.match(/<template\s+data-rmx-frame\b/g) ?? []
    let ends = html.match(/<!--rmx:template-end--><\/template>/g) ?? []
    if (templates.length !== ends.length) {
      errors.push('Each streamed HTML example needs an exact <!--rmx:template-end--></template>')
    }
    for (let script of html.matchAll(
      /<script\b[^>]*\bdata-rmx-(?:data|import-map)\b[^>]*>([\s\S]*?)<\/script>/g,
    )) {
      try {
        JSON.parse(script[1])
      } catch {
        errors.push(`Invalid JSON in HTML example: ${script[1]}`)
      }
    }
  }

  let seenIds = new Set<string>()
  let referencedTests = new Set<number>()
  let coveredSpansBySection = new Map<string, Array<{ start: number; end: number }>>()

  for (let clause of doc.clauses) {
    if (!clause.id || seenIds.has(clause.id)) {
      errors.push(`Duplicate or empty clause id: "${clause.id}"`)
    }
    seenIds.add(clause.id)

    if (!VALID_LEVELS.has(clause.level)) {
      errors.push(`Clause "${clause.id}" has invalid level "${clause.level}"`)
    }
    if (!VALID_STATUSES.has(clause.status)) {
      errors.push(`Clause "${clause.id}" has invalid status "${clause.status}"`)
    }

    let sectionIndex = sectionIndices.get(clause.section)
    if (!sectionIndex) {
      errors.push(`Clause "${clause.id}" references unknown spec section "${clause.section}"`)
    } else {
      let normQuote = normalizeWhitespace(clause.specQuote)
      if (!normQuote) {
        errors.push(`Clause "${clause.id}" has an empty specQuote`)
      } else {
        let idx = sectionIndex.normalizedText.indexOf(normQuote)
        if (idx === -1) {
          errors.push(
            `Clause "${clause.id}" specQuote not found in §${clause.section}: ${JSON.stringify(clause.specQuote)}`,
          )
        } else {
          let list = coveredSpansBySection.get(clause.section) ?? []
          list.push({ start: idx, end: idx + normQuote.length })
          coveredSpansBySection.set(clause.section, list)
        }
      }
    }

    for (let testId of clause.tests) {
      if (!tests.has(testId)) {
        errors.push(`Clause "${clause.id}" references missing test #${testId} in ${doc.testFile}`)
      }
      referencedTests.add(testId)
    }

    if (clause.status === 'covered') {
      if (clause.tests.length === 0) {
        errors.push(`Covered clause "${clause.id}" must reference at least one test`)
      }
      if (clause.gap) {
        errors.push(`Covered clause "${clause.id}" must not carry a "gap" field`)
      }
    } else if (clause.status === 'partial') {
      if (clause.tests.length === 0) {
        errors.push(`Partial clause "${clause.id}" must reference at least one test`)
      }
      if (!clause.gap?.trim()) {
        errors.push(`Partial clause "${clause.id}" must explain what is missing in "gap"`)
      }
    } else if (clause.status === 'uncovered') {
      if (clause.tests.length > 0) {
        errors.push(
          `Uncovered clause "${clause.id}" must have empty tests (use "partial" if partially tested)`,
        )
      }
      if (!clause.gap?.trim()) {
        errors.push(`Uncovered clause "${clause.id}" must explain what is missing in "gap"`)
      }
    } else if (clause.status === 'out-of-scope') {
      if (clause.tests.length > 0) {
        errors.push(`Out-of-scope clause "${clause.id}" must have empty tests`)
      }
      if (!clause.reason?.trim()) {
        errors.push(`Out-of-scope clause "${clause.id}" must include a "reason"`)
      }
    }
  }

  // Every Playwright test must map to at least one spec clause
  for (let [testId, info] of tests) {
    if (!referencedTests.has(testId)) {
      errors.push(`Test #${testId} ("${info.title}") is not mapped to any clause in clauses.json`)
    }
  }

  // Check each keyword, even when several requirements share a line.
  for (let [sectionId, sectionIndex] of sectionIndices) {
    if (sectionId === 'B' || sectionId === 'C') continue
    let spans = coveredSpansBySection.get(sectionId) ?? []
    for (let line of sectionIndex.lineSpans) {
      if (line.inCodeBlock) continue
      for (let match of line.text.matchAll(NORMATIVE_KEYWORD_RE)) {
        let start = line.start + match.index
        let end = start + match[0].length
        if (!spans.some((span) => span.start <= start && span.end >= end)) {
          errors.push(
            `Untracked ${match[0]} in §${sectionId} (${doc.specFile}:${line.lineNumber}): ${line.text}`,
          )
        }
      }
    }
  }

  // Aggregate stats by section and by requirement level
  let statsBySection = new Map<string, SectionStats>()
  let strictMust = { testable: 0, covered: 0, partial: 0, uncovered: 0, outOfScope: 0 }
  let shouldLevel = { testable: 0, covered: 0, partial: 0, uncovered: 0, outOfScope: 0 }
  let otherLevel = { testable: 0, covered: 0, partial: 0, uncovered: 0, outOfScope: 0 }

  let totals = {
    total: doc.clauses.length,
    testable: 0,
    covered: 0,
    partial: 0,
    uncovered: 0,
    outOfScope: 0,
  }

  for (let clause of doc.clauses) {
    let sec = statsBySection.get(clause.section)
    if (!sec) {
      let block = sections.get(clause.section)
      sec = {
        section: clause.section,
        title: block?.title ?? clause.section,
        total: 0,
        testable: 0,
        covered: 0,
        partial: 0,
        uncovered: 0,
        outOfScope: 0,
      }
      statsBySection.set(clause.section, sec)
    }

    let bucket =
      clause.level === 'MUST' || clause.level === 'MUST NOT' || clause.level === 'REQUIRED'
        ? strictMust
        : clause.level === 'SHOULD' || clause.level === 'SHOULD NOT'
          ? shouldLevel
          : otherLevel

    sec.total += 1
    if (clause.status === 'out-of-scope') {
      sec.outOfScope += 1
      totals.outOfScope += 1
      bucket.outOfScope += 1
    } else {
      sec.testable += 1
      totals.testable += 1
      bucket.testable += 1
      if (clause.status === 'covered') {
        sec.covered += 1
        totals.covered += 1
        bucket.covered += 1
      } else if (clause.status === 'partial') {
        sec.partial += 1
        totals.partial += 1
        bucket.partial += 1
      } else {
        sec.uncovered += 1
        totals.uncovered += 1
        bucket.uncovered += 1
      }
    }
  }

  let openGaps = totals.uncovered + totals.partial
  let ratchet = doc.ratchet

  if (totals.covered < ratchet.minCovered) {
    errors.push(
      `Ratchet regression: covered clauses dropped to ${totals.covered} (minCovered=${ratchet.minCovered})`,
    )
  }
  if (totals.uncovered > ratchet.maxUncovered) {
    errors.push(
      `Ratchet regression: uncovered clauses rose to ${totals.uncovered} (maxUncovered=${ratchet.maxUncovered})`,
    )
  }
  if (openGaps > ratchet.maxOpenGaps) {
    errors.push(
      `Ratchet regression: open gaps (partial + uncovered) rose to ${openGaps} (maxOpenGaps=${ratchet.maxOpenGaps})`,
    )
  }
  if (totals.outOfScope > ratchet.maxOutOfScope) {
    errors.push(
      `Ratchet regression: out-of-scope clauses rose to ${totals.outOfScope} (maxOutOfScope=${ratchet.maxOutOfScope})`,
    )
  }

  let canTighten =
    errors.length === 0 &&
    (totals.covered > ratchet.minCovered ||
      totals.uncovered < ratchet.maxUncovered ||
      openGaps < ratchet.maxOpenGaps ||
      totals.outOfScope < ratchet.maxOutOfScope)

  if (tighten && errors.length === 0) {
    doc.ratchet = {
      minCovered: totals.covered,
      maxUncovered: totals.uncovered,
      maxOpenGaps: openGaps,
      maxOutOfScope: totals.outOfScope,
    }
    fs.writeFileSync(CLAUSES_PATH, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
  }

  if (jsonOutput) {
    let touched = totals.covered + totals.partial
    let payload = {
      ok: errors.length === 0,
      specVersion: doc.specVersion,
      testsTotal: tests.size,
      totals: {
        ...totals,
        touched,
        openGaps,
        strictCompletePct: Number(
          ((totals.covered / Math.max(totals.testable, 1)) * 100).toFixed(1),
        ),
        touchedPct: Number(((touched / Math.max(totals.testable, 1)) * 100).toFixed(1)),
      },
      byLevel: {
        mustRequired: strictMust,
        should: shouldLevel,
        normativeMay: otherLevel,
      },
      ratchet: doc.ratchet,
      canTighten,
      sections: [...statsBySection.values()],
      errors,
      gaps: showGaps
        ? doc.clauses.filter((c) => c.status === 'partial' || c.status === 'uncovered')
        : undefined,
    }
    console.log(JSON.stringify(payload, null, 2))
    if (errors.length > 0) process.exit(1)
    return
  }

  let touched = totals.covered + totals.partial
  console.log(`Remix Wire Protocol v${doc.specVersion} — Clause registry (static checks only)`)
  console.log(
    `Tests mapped: ${referencedTests.size}/${tests.size} | Clauses: ${totals.total} (${totals.testable} testable, ${totals.outOfScope} out-of-scope)`,
  )
  console.log(
    `Registry: ${totals.covered}/${totals.testable} marked covered (${formatPct(totals.covered, totals.testable)}) | ${touched}/${totals.testable} touched (${formatPct(touched, totals.testable)}) | ${openGaps} open gaps (${totals.partial} partial, ${totals.uncovered} uncovered)`,
  )
  console.log('')

  let header = `${padRight('Section', 42)} ${padLeft('Total', 5)} ${padLeft('Cov', 5)} ${padLeft('Part', 5)} ${padLeft('Uncov', 5)} ${padLeft('OOS', 4)} ${padLeft('Complete', 8)}`
  console.log(header)
  console.log('-'.repeat(header.length))

  for (let sec of statsBySection.values()) {
    let label = `§${sec.section} ${sec.title}`
    if (label.length > 42) label = `${label.slice(0, 39)}...`
    console.log(
      `${padRight(label, 42)} ${padLeft(String(sec.total), 5)} ${padLeft(String(sec.covered), 5)} ${padLeft(String(sec.partial), 5)} ${padLeft(String(sec.uncovered), 5)} ${padLeft(String(sec.outOfScope), 4)} ${padLeft(formatPct(sec.covered, sec.testable), 8)}`,
    )
  }

  console.log('-'.repeat(header.length))
  console.log(
    `${padRight('TOTAL (testable)', 42)} ${padLeft(String(totals.total), 5)} ${padLeft(String(totals.covered), 5)} ${padLeft(String(totals.partial), 5)} ${padLeft(String(totals.uncovered), 5)} ${padLeft(String(totals.outOfScope), 4)} ${padLeft(formatPct(totals.covered, totals.testable), 8)}`,
  )
  console.log('')
  console.log(
    `By level: MUST/REQUIRED ${strictMust.covered}/${strictMust.testable} (${formatPct(strictMust.covered, strictMust.testable)}) | SHOULD ${shouldLevel.covered}/${shouldLevel.testable} (${formatPct(shouldLevel.covered, shouldLevel.testable)}) | NORMATIVE/MAY ${otherLevel.covered}/${otherLevel.testable} (${formatPct(otherLevel.covered, otherLevel.testable)})`,
  )
  console.log(
    `Ratchet:  minCovered=${doc.ratchet.minCovered} | maxUncovered=${doc.ratchet.maxUncovered} | maxOpenGaps=${doc.ratchet.maxOpenGaps} | maxOutOfScope=${doc.ratchet.maxOutOfScope}`,
  )

  if (showAll) {
    console.log('\nAll Clauses:')
    for (let clause of doc.clauses) {
      let tag = `[${clause.status.toUpperCase()}]`
      let testStr = clause.tests.length > 0 ? ` (tests: ${clause.tests.join(', ')})` : ''
      console.log(
        `  ${padRight(tag, 14)} ${clause.id} (§${clause.section}, ${clause.level})${testStr}`,
      )
      console.log(`                 ${clause.summary}`)
      if (clause.gap) console.log(`                 gap: ${clause.gap}`)
      if (clause.reason) console.log(`                 reason: ${clause.reason}`)
    }
  } else if (showGaps) {
    let gaps = doc.clauses.filter((c) => c.status === 'partial' || c.status === 'uncovered')
    console.log(`\nOpen Gaps (${gaps.length}):`)
    for (let clause of gaps) {
      let tag = clause.status === 'uncovered' ? '[UNCOVERED]' : '[PARTIAL]  '
      let testStr = clause.tests.length > 0 ? ` (tests: ${clause.tests.join(', ')})` : ''
      console.log(`  ${tag} ${clause.id} (§${clause.section}, ${clause.level})${testStr}`)
      console.log(`              ${clause.summary}`)
      if (clause.gap) console.log(`              gap: ${clause.gap}`)
    }
  }

  if (canTighten && !tighten) {
    console.log(
      `\nCoverage improved past ratchet bounds! Run with --tighten to lock in: minCovered=${totals.covered}, maxUncovered=${totals.uncovered}, maxOpenGaps=${openGaps}, maxOutOfScope=${totals.outOfScope}`,
    )
  } else if (tighten && errors.length === 0) {
    console.log('\nRatchet bounds tightened in clauses.json.')
  }

  if (errors.length > 0) {
    console.error(`\nRatchet check FAILED with ${errors.length} error(s):`)
    for (let err of errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }

  console.log('\nRatchet check PASSED.')
}

main()
