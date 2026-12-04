import { analyze } from '@typescript-eslint/scope-manager'
import { extname } from 'node:path'
import { parseSync, visitorKeys } from 'oxc-parser'
import type { Node, Program } from 'oxc-parser'

export type ModuleFormat = 'esm' | 'cjs'

const commonjsNames = new Set(['module', 'exports', 'require', '__dirname', '__filename'])

export function getModuleFormat(
  file: string,
  source: string,
  packageType?: 'module' | 'commonjs',
): ModuleFormat {
  let parsed = parseSync(file, source, { sourceType: 'unambiguous', astType: 'ts', range: true })
  // Module metadata is available without materialising the full AST. Most ES modules
  // export a value, so they never need the walk or scope analysis below.
  if (parsed.module.staticExports.length > 0) return 'esm'
  let program = parsed.program
  let hasExports = program.body.some(
    (node) =>
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportDefaultDeclaration' ||
      node.type === 'ExportAllDeclaration',
  )
  if (hasExports) return 'esm'
  let hasAwait = false
  let hasReturn = false
  let hasWith = false
  let hasTopLevelThis = false
  let needsScopeAnalysis = false
  let deadRanges: Array<{ start: number; end: number }> = []

  function visit(node: Node | Program, functionDepth: number, thisDepth: number): void {
    if (node.type === 'IfStatement' && node.test.type === 'Literal') {
      let dead = node.test.value ? node.alternate : node.consequent
      let live = node.test.value ? node.consequent : node.alternate
      if (dead) deadRanges.push(dead)
      if (live) visit(live, functionDepth, thisDepth)
      return
    }
    if (node.type === 'ConditionalExpression' && node.test.type === 'Literal') {
      let dead = node.test.value ? node.alternate : node.consequent
      let live = node.test.value ? node.consequent : node.alternate
      deadRanges.push(dead)
      visit(live, functionDepth, thisDepth)
      return
    }
    if (node.type === 'LogicalExpression' && node.left.type === 'Literal') {
      let usesRight =
        node.operator === '&&'
          ? Boolean(node.left.value)
          : node.operator === '||'
            ? !node.left.value
            : node.left.value == null
      if (usesRight) visit(node.right, functionDepth, thisDepth)
      else deadRanges.push(node.right)
      return
    }
    if (node.type === 'Identifier' && commonjsNames.has(node.name)) needsScopeAnalysis = true
    if (node.type === 'PropertyDefinition' || node.type === 'AccessorProperty') {
      if (node.computed) visit(node.key, functionDepth, thisDepth)
      if (node.value) visit(node.value, functionDepth, thisDepth + 1)
      return
    }
    if (node.type === 'StaticBlock') thisDepth++
    if (node.type === 'AwaitExpression' || (node.type === 'ForOfStatement' && node.await)) {
      if (functionDepth === 0) hasAwait = true
    }
    if (node.type === 'ReturnStatement' && functionDepth === 0) hasReturn = true
    if (node.type === 'WithStatement') hasWith = true
    if (node.type === 'ThisExpression' && thisDepth === 0) hasTopLevelThis = true
    if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression'
    ) {
      functionDepth++
      if (node.type !== 'ArrowFunctionExpression') thisDepth++
    }
    for (let key of visitorKeys[node.type] ?? []) {
      let child: unknown = Reflect.get(node, key)
      if (Array.isArray(child)) {
        for (let item of child) if (isNode(item)) visit(item, functionDepth, thisDepth)
      } else if (isNode(child)) visit(child, functionDepth, thisDepth)
    }
  }

  visit(program, 0, 0)
  // Bun gives exports and top-level await precedence over CommonJS references.
  // https://github.com/oven-sh/bun/blob/bun-v1.4.5/src/js_parser/parse/parse_entry.rs
  if (hasAwait) return 'esm'
  if (
    program.body.some(
      (node) =>
        node.type === 'TSExportAssignment' ||
        (node.type === 'TSImportEqualsDeclaration' &&
          node.importKind !== 'type' &&
          node.moduleReference.type === 'TSExternalModuleReference'),
    )
  )
    return 'cjs'
  if (hasReturn || hasWith || (hasTopLevelThis && !parsed.module.hasModuleSyntax)) return 'cjs'

  let commonjsReferences = new Set<string>()
  if (needsScopeAnalysis) {
    // Oxc's TS-ESTree output supplies the node shapes and ranges consumed by scope-manager.
    let manager = analyze(program as unknown as Parameters<typeof analyze>[0], {
      sourceType: 'module',
      childVisitorKeys: visitorKeys,
      lib: [],
      jsxPragma: null,
    })
    for (let scope of manager.scopes) {
      for (let reference of scope.references) {
        if (!reference.isValueReference || !commonjsNames.has(reference.identifier.name)) continue
        if (
          reference.resolved &&
          !reference.resolved.defs.every(
            (definition) =>
              ('declare' in definition.node && definition.node.declare) ||
              (definition.parent && 'declare' in definition.parent && definition.parent.declare),
          )
        )
          continue
        let start = reference.identifier.range[0]
        if (deadRanges.some((range) => range.start <= start && start < range.end)) continue
        commonjsReferences.add(reference.identifier.name)
      }
    }
  }
  if (commonjsReferences.has('module') || commonjsReferences.has('exports')) return 'cjs'

  let extension = extname(file)
  let moduleType =
    extension === '.mjs' || extension === '.mts'
      ? 'module'
      : extension === '.cjs' || extension === '.cts'
        ? 'commonjs'
        : packageType
  if (moduleType === 'module') return 'esm'
  if (moduleType === 'commonjs') return parsed.module.hasModuleSyntax ? 'esm' : 'cjs'
  if (
    program.body.some((node) => node.type === 'ImportDeclaration' && node.importKind !== 'type')
  ) {
    return 'esm'
  }
  if (
    commonjsReferences.has('require') ||
    commonjsReferences.has('__dirname') ||
    commonjsReferences.has('__filename') ||
    program.body.some(
      (node) => node.type === 'ExpressionStatement' && node.directive === 'use strict',
    )
  )
    return 'cjs'
  return 'esm'
}

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && 'type' in value
}
