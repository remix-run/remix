import MagicString from 'magic-string'
import { parseSync } from 'oxc-parser'
import type {
  ArrowFunctionExpression,
  CallExpression,
  Expression,
  Function as OxcFunction,
  JSXAttribute,
  JSXChild,
  JSXElement,
  Node,
  Program,
  Statement,
} from 'oxc-parser'

import {
  camelToKebab,
  isAllowedHostPropName,
  normalizeAttributeName,
  normalizeCssValue,
  processStyleClass,
  sanitizeUrlAttribute,
  shouldStringifyBooleanAttribute,
  type CSSProps,
} from '@remix-run/component/internal/compiler-helpers'

/** Source Map v3 object produced when `sourceMap: true` is passed to `compileRemixBlocks`. */
export interface SourceMap {
  version: 3
  file: string
  sourceRoot: string
  sources: string[]
  sourcesContent: string[]
  names: string[]
  mappings: string
}

/** Options for `compileRemixBlocks`. */
export interface CompileOptions {
  /** Module filename used to infer syntax (`.tsx`, `.jsx`, `.ts`, `.js`) and populate source maps. */
  filename?: string
  /** Compilation target: `'client'` (default) emits Slot-Blocks; `'server'` emits direct SSR HTML writes. */
  target?: 'client' | 'server'
  /** Module specifier for the generated runtime import (defaults to `remix/component/...` or `@remix-run/component/...`). */
  runtimeImport?: string
  /** Generate a Source Map v3 object mapping compiled output back to `source`. */
  sourceMap?: boolean
}

/** Result returned by `compileRemixBlocks`. */
export interface CompileResult {
  /** Compiled module source code, or the original `source` unchanged if nothing was compiled. */
  code: string
  /** Whether any component render function in the module was compiled. */
  changed: boolean
  /** Source Map v3 mapping `code` back to `source` when `sourceMap: true` and `changed` is `true`. */
  map?: SourceMap
}

const wordSet = (s: string) => new Set(s.split(' '))
const VOID_ELEMENTS = wordSet(
  'area base br col embed hr img input link meta param source track wbr',
)
const SKIPPED_HOST_TAGS = wordSet('head html body script style')
const SSR_SKIPPED_HOST_TAGS = wordSet('head html body script style textarea select option optgroup')
const SSR_OMITTED_PROPS = wordSet('children mix key animate innerHTML on')
const RAW_HTML_PROPS = wordSet('innerhtml srcdoc outerhtml')
const NON_REFLECTED_DOM_PROPS = wordSet(
  'indeterminate muted defaultMuted volume playbackRate defaultPlaybackRate preservesPitch',
)
const FORM_SPECIAL_TAGS = wordSet('input textarea select option')
const FORM_SPECIAL_PROPS = wordSet('value checked defaultValue defaultChecked selected')
const TAG_ARG_ELEMENTS = wordSet('select option input textarea output audio video object')
const NAMESPACED_CAMEL_ATTRS = wordSet(
  'xmlLang xmlSpace xlinkTitle xlinkActuate xlinkArcrole xlinkRole xlinkShow xlinkType',
)
const STRING_METHODS = wordSet(
  'toFixed toString toLocaleString toLocaleTimeString toLocaleDateString toUpperCase toLowerCase trim join',
)
const TEXT_BINARY_OPS = new Set(['+', '-', '*', '/', '%', '**', '<<', '>>', '>>>', '&', '|', '^'])
const HOST_TAG_RE = /^[A-Za-z][A-Za-z0-9-]*$/
const VDOM_ONLY_IMPORTS = wordSet(
  'createRangeRoot run attrs link createElement createMixin Portal Frame',
)
const JSX_RUNTIME_FNS = wordSet('jsx jsxs jsxDEV')
const RESERVED_IDENT_RE =
  /\b_(?:s|st|h|p|c|o|n|ap|block|checkHydrateEdit|claimChildCursor|claimTail|cls|comp|compiled|createRoot|css|cssDyn|cssPick|ctrl|def|dyn|each|eachComp|el|empty|initOption|initSelect|kc|kl|mix|on|onBind|refBind|sl|sole|soleMix|sp|styleObj|svg|thunk|ssr[A-Z]\w*|(?:[abcli]|cm|ps)\d+)\b/
const REMIX_COMPONENT_SPECIFIERS = new Set(['@remix-run/component', 'remix/component'])
const REMIX_JSX_RUNTIME_SPECIFIERS = new Set([
  '@remix-run/component/jsx-runtime',
  'remix/component/jsx-runtime',
  '@remix-run/component/jsx-dev-runtime',
  'remix/component/jsx-dev-runtime',
])
const syntheticComponentTags = new WeakSet<Node>()
const syntheticHostTags = new WeakSet<Node>()
const SVG_POSSIBLE_TAGS = wordSet(
  'svg g path circle ellipse line rect polygon polyline defs use symbol marker clipPath mask pattern ' +
    'linearGradient radialGradient stop filter text tspan textPath image foreignObject switch view desc ' +
    'metadata animate animateMotion animateTransform mpath set a title feBlend feColorMatrix ' +
    'feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight ' +
    'feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode ' +
    'feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence',
)

const isNamespacedAttr = (n: string) =>
  n.startsWith('xml:') || n.startsWith('xlink:') || NAMESPACED_CAMEL_ATTRS.has(n)

interface RemixImports {
  bindings: Map<string, string>
  namespaces: Set<string>
  hasJsxRuntime: boolean
  runtimePrefix: 'remix/component' | '@remix-run/component'
}
type StaticCssEntry = { selector: string; rule: string }
type StaticCssBindings = {
  vars: Map<string, StaticCssEntry[]>
  maps: Map<string, Map<string, StaticCssEntry>>
}
type TextEdit = [start: number, end: number, replacement: string]
type CompiledMixin =
  | {
      kind: 'on'
      eventType: string
      eventTypeExpr: string
      handlerNode: Expression
      handlerSource: string
      captureExpr: string | null
      staticType: boolean
      inlineHandler: boolean
      noSignal: boolean
    }
  | { kind: 'ref'; cbSource: string }
  | { kind: 'css-static'; selector: string; rule: string }
  | { kind: 'css-pick'; expr: Expression }
  | { kind: 'css-dyn'; styleSource: string }

class ParsedHostAttrs {
  staticAttrs: string[] = []
  staticClasses: string[] = []
  hasEmptyStaticClass = false
  dynamicClassExprs: string[] = []
  staticStyleStr: string | null = null
  staticStyleParts: string[] = []
  dynamicStyleProps: Array<[string, string]> = []
  dynamicStyleObjExpr: string | null = null
  hasStyleObject = false
  dynamicAttrs: Array<[string, string]> = []
  mixins: CompiledMixin[] = []
  hasCustomMix = false
  customMixProps: Array<[string, string]> = []
  valueExpr: string | null = null
  checkedExpr: string | null = null
  defaultValueExpr: string | null = null

  needsRef(): boolean {
    return (
      this.hasCustomMix ||
      this.dynamicClassExprs.length > 0 ||
      this.dynamicStyleProps.length > 0 ||
      this.dynamicStyleObjExpr !== null ||
      this.dynamicAttrs.length > 0 ||
      this.mixins.some((m) => m.kind !== 'css-static') ||
      this.staticStyleStr !== null ||
      this.valueExpr !== null ||
      this.checkedExpr !== null ||
      this.defaultValueExpr !== null
    )
  }
}

class BlockBuildContext {
  isSvg: boolean
  rootDynamicSvg: boolean
  inLoop: boolean
  htmlParts: string[] = []
  nextNodeId = 0
  nextSlotId = 0
  needsEnv = false
  nextCacheIdx = 0
  nextCssPickIdx = 0
  nextCssDynIdx = 0
  nextMixIdx = 0
  nextUid = 0
  staticCss: string[] = []
  initLines: string[] = []
  patchLines: string[] = []
  disposeLines: string[] = []
  disposableVars: string[] = []
  initFields: string[] = []
  hasCleanup = false
  selectInits: Array<[string, string | null, string | null]> = []
  optionInits: Array<[string, string]> = []

  constructor(isSvg: boolean, rootDynamicSvg: boolean, inLoop: boolean) {
    this.isSvg = isSvg
    this.rootDynamicSvg = rootDynamicSvg
    this.inLoop = inLoop
  }
}

interface MapCallInfo {
  arrayExpr: string
  itemParam: string
  indexParam: string | null
  preambleSource: string
  hasHeaderJsx: boolean
  returnEl: JSXElement
}

type PlannedChild =
  | { kind: 'static-text'; text: string }
  | { kind: 'slot-text'; text: string }
  | { kind: 'static-el'; el: JSXElement; isSvg: boolean }
  | { kind: 'slot'; child: JSXChild }

class FileCompiler {
  source: string
  imports: RemixImports
  staticCss: StaticCssBindings
  p: string
  st: string
  h: string
  s: string
  pr: string
  c: string
  o: string
  hoistedDecls: string[] = []
  usedRuntime = new Set<string>()
  nextBlockId = 0
  cssConstMap = new Map<string, string>()
  cssMapConstMap = new Map<string, string>()
  inlinedCssBindings = new Set<string>()
  edits: TextEdit[] = []
  renderLocals = new Set<string>()
  shadowedNames = new Set<string>()
  target: 'client' | 'server'
  includeFallback: boolean
  usesVdomFallback = false
  nextSsrLoopId = 0

  constructor(
    source: string,
    imports: RemixImports,
    staticCss: StaticCssBindings,
    prefix: string,
    target: 'client' | 'server' = 'client',
    includeFallback = false,
  ) {
    this.source = source
    this.imports = imports
    this.staticCss = staticCss
    this.p = prefix
    this.st = `${prefix}st`
    this.h = `${prefix}h`
    this.s = `${prefix}s`
    this.pr = `${prefix}p`
    this.c = `${prefix}c`
    this.o = `${prefix}o`
    this.target = target
    this.includeFallback = includeFallback
  }

  use(name: string): string {
    this.usedRuntime.add(name)
    return this.p === '_' ? name : `${this.p}${name.slice(1)}`
  }

  slice(node: { start: number; end: number }): string {
    return this.source.slice(node.start, node.end)
  }

  getRemixTagExport(name: string): string | null {
    if (this.shadowedNames.has(name)) return null
    let dot = name.indexOf('.')
    if (dot > 0) {
      let ns = name.slice(0, dot)
      return !this.shadowedNames.has(ns) && this.imports.namespaces.has(ns)
        ? name.slice(dot + 1)
        : null
    }
    return this.imports.bindings.get(name) ?? null
  }

  isSpecialComponent(name: string): boolean {
    let exp = this.getRemixTagExport(name)
    return exp === 'Fragment' || exp === 'Portal' || exp === 'Frame'
  }

  internStaticCss(selector: string, rule: string): string {
    if (!selector) return 'undefined'
    let existing = this.cssConstMap.get(selector)
    if (existing) return existing
    let name = `${this.p}c${this.cssConstMap.size}`
    this.hoistedDecls.push(`const ${name} = [${JSON.stringify(selector)}, ${JSON.stringify(rule)}]`)
    this.cssConstMap.set(selector, name)
    return name
  }

  internCssMap(varName: string): string {
    let existing = this.cssMapConstMap.get(varName)
    if (existing) return existing
    let map = this.staticCss.maps.get(varName)!
    let props: string[] = []
    for (let [k, entry] of map) {
      props.push(`${formatPropKey(k)}: ${this.internStaticCss(entry.selector, entry.rule)}`)
    }
    let name = `${this.p}cm${this.cssMapConstMap.size}`
    this.hoistedDecls.push(`const ${name} = { __proto__: null, ${props.join(', ')} }`)
    this.cssMapConstMap.set(varName, name)
    return name
  }

  resolveStaticCss(expr: Expression, record = false): StaticCssEntry[] | null {
    let u = unwrapParens(expr)
    let direct = tryEvalStaticCssCall(u, this.imports, this.target === 'client', this.shadowedNames)
    if (direct) return [direct]
    if (u.type === 'Identifier' && !this.shadowedNames.has(u.name)) {
      let entries = this.staticCss.vars.get(u.name)
      if (entries) {
        if (record) this.inlinedCssBindings.add(u.name)
        return entries
      }
      return null
    }
    if (
      u.type === 'MemberExpression' &&
      u.object.type === 'Identifier' &&
      !this.shadowedNames.has(u.object.name)
    ) {
      let map = this.staticCss.maps.get(u.object.name)
      if (!map) return null
      let key = getStaticKey(u.property, u.computed)
      if (key !== null) {
        if (record) this.inlinedCssBindings.add(u.object.name)
        let entry = map.get(key)
        return entry ? [entry] : []
      }
    }
    return null
  }

  resolveCssPickPair(expr: Expression, emit: boolean): string | null {
    let u = unwrapParens(expr)
    if (isFalsyLiteral(u)) return 'undefined'
    let stat = this.resolveStaticCss(u, emit)
    if (stat && stat.length <= 1) {
      if (!emit) return ''
      return stat.length === 1 ? this.internStaticCss(stat[0].selector, stat[0].rule) : 'undefined'
    }
    if (
      u.type === 'MemberExpression' &&
      u.computed &&
      u.object.type === 'Identifier' &&
      !this.shadowedNames.has(u.object.name) &&
      this.staticCss.maps.has(u.object.name)
    ) {
      if (!emit) return ''
      this.inlinedCssBindings.add(u.object.name)
      return `${this.internCssMap(u.object.name)}[${this.slice(u.property)}]`
    }
    if (u.type === 'LogicalExpression' && u.operator === '&&') {
      let right = this.resolveCssPickPair(u.right, emit)
      return right === null ? null : emit ? `(${this.slice(u.left)} ? ${right} : undefined)` : ''
    }
    if (u.type === 'ConditionalExpression') {
      let consequent = this.resolveCssPickPair(u.consequent, emit)
      if (consequent === null) return null
      let alternate = this.resolveCssPickPair(u.alternate, emit)
      return alternate === null
        ? null
        : emit
          ? `(${this.slice(u.test)} ? ${consequent} : ${alternate})`
          : ''
    }
    return null
  }

  compileRenderExpression(expr: Expression, slotVar: string): string {
    let u = unwrapParens(expr)
    if (
      (u.type === 'Literal' && (u.value === null || typeof u.value === 'boolean')) ||
      (u.type === 'Identifier' && u.name === 'undefined')
    ) {
      return `${this.use('_empty')}(${slotVar})`
    }
    if (u.type === 'ConditionalExpression') {
      if (containsJsx(u.test)) this.usesVdomFallback = true
      return `if (${this.slice(u.test)}) { ${this.compileRenderExpression(u.consequent, slotVar)} } else { ${this.compileRenderExpression(u.alternate, slotVar)} }`
    }
    if (u.type === 'LogicalExpression' && u.operator === '&&') {
      if (containsJsx(u.left)) this.usesVdomFallback = true
      return `if (${this.slice(u.left)}) { ${this.compileRenderExpression(u.right, slotVar)} } else { ${this.use('_empty')}(${slotVar}) }`
    }
    if (u.type === 'JSXElement') return this.compileJsxElementIntoSlot(u, slotVar, false)
    if (u.type === 'JSXFragment') {
      let sig = filterSignificantChildren(u.children)
      if (sig.length === 0) return `${this.use('_empty')}(${slotVar})`
      if (sig.length === 1) {
        let only = sig[0]
        if (only.type === 'JSXElement') return this.compileJsxElementIntoSlot(only, slotVar, false)
        if (
          only.type === 'JSXExpressionContainer' &&
          only.expression.type !== 'JSXEmptyExpression'
        ) {
          return this.compileRenderExpression(only.expression, slotVar)
        }
      }
      this.usesVdomFallback = true
    }
    if (containsJsx(expr)) this.usesVdomFallback = true
    return `${this.use('_dyn')}(${slotVar}, ${this.slice(expr)})`
  }

  compileJsxElementIntoSlot(el: JSXElement, slotVar: string, isSvg: boolean): string {
    let tagInfo = getJsxTagInfo(el)
    if (!tagInfo) {
      this.usesVdomFallback = true
      return `${this.use('_dyn')}(${slotVar}, ${this.slice(el)})`
    }
    if (tagInfo.isComponent) {
      if (this.isSpecialComponent(tagInfo.name)) {
        this.usesVdomFallback = true
        return `${this.use('_dyn')}(${slotVar}, ${this.slice(el)})`
      }
      let { hasSpread, propsEntries, spreadParts, keyExpr } = this.extractComponentProps(el, true)
      if (hasSpread) {
        return `${this.use('_comp')}(${slotVar}, ${tagInfo.name}, { ${spreadParts.join(', ')} }, ${keyExpr ?? 'undefined'}, true)`
      }
      if (propsEntries.length === 0) {
        return keyExpr
          ? `${this.use('_comp')}(${slotVar}, ${tagInfo.name}, undefined, ${keyExpr})`
          : `${this.use('_comp')}(${slotVar}, ${tagInfo.name})`
      }
      let setters = propsEntries
        .map(([k, v]) => `${this.pr}${formatPropAccess(k)} = ${v}`)
        .join('; ')
      return `${this.use('_comp')}(${slotVar}, ${tagInfo.name}, (${this.pr}) => { ${setters} }${keyExpr ? `, ${keyExpr}` : ''})`
    }
    if (!this.canCompileHostElement(el)) {
      this.usesVdomFallback = true
      return `${this.use('_dyn')}(${slotVar}, ${this.slice(el)})`
    }
    let compiled = this.compileHostBlock(el, isSvg || tagInfo.name === 'svg', false)
    let keyExpr = this.getKeyAttrExpr(el)
    if (!compiled.patchBody) {
      return `${this.use('_block')}(${slotVar}, ${compiled.defName}${keyExpr ? `, 0, ${keyExpr}` : ''})`
    }
    let patchParams = compiled.patchBody.includes(this.h)
      ? `(${this.st}, ${this.h})`
      : `(${this.st})`
    return `${this.use('_block')}(${slotVar}, ${compiled.defName}, ${patchParams} => {\n${compiled.patchBody}\n}${keyExpr ? `, ${keyExpr}` : ''})`
  }

  extractComponentProps(el: JSXElement, compileJsx: boolean) {
    let hasSpread = false
    let propsEntries: Array<[string, string]> = []
    let spreadParts: string[] = []
    let keyExpr: string | null = null

    for (let attr of el.openingElement.attributes) {
      if (attr.type === 'JSXSpreadAttribute') {
        hasSpread = true
        if (compileJsx && containsJsx(attr.argument)) this.usesVdomFallback = true
        spreadParts.push(`...${this.slice(attr.argument)}`)
        continue
      }
      let name = getJsxAttrName(attr)
      if (!name) continue
      if (compileJsx && attr.value && containsJsx(attr.value)) this.usesVdomFallback = true
      let valExpr = this.getJsxAttrValueExpr(attr)
      if (name === 'key') keyExpr = valExpr
      else {
        propsEntries.push([name, valExpr])
        spreadParts.push(`${formatPropKey(name)}: ${valExpr}`)
      }
    }

    let childrenExpr = this.compileChildrenExpr(el, compileJsx)
    if (childrenExpr !== null) {
      propsEntries.push(['children', childrenExpr])
      spreadParts.push(`children: ${childrenExpr}`)
    }
    return { hasSpread, propsEntries, spreadParts, keyExpr }
  }

  compileChildrenExpr(el: JSXElement, compileJsx: boolean): string | null {
    let parts: string[] = []
    for (let child of filterSignificantChildren(el.children)) {
      if (child.type === 'JSXText') {
        let cleaned = cleanJsxText(child.value)
        if (cleaned) parts.push(JSON.stringify(cleaned))
      } else if (child.type === 'JSXExpressionContainer') {
        if (child.expression.type !== 'JSXEmptyExpression') {
          if (compileJsx && containsJsx(child.expression)) this.usesVdomFallback = true
          parts.push(this.slice(child.expression))
        }
      } else if (compileJsx && child.type === 'JSXElement') {
        let tagInfo = getJsxTagInfo(child)
        if (tagInfo && !tagInfo.isComponent && this.canCompileHostElement(child)) {
          let compiled = this.compileHostBlock(child, tagInfo.name === 'svg', false)
          let keyExpr = this.getKeyAttrExpr(child)
          if (!compiled.patchBody) {
            parts.push(
              `${this.use('_thunk')}(${compiled.defName}${keyExpr ? `, 0, ${keyExpr}` : ''})`,
            )
          } else {
            let patchParams = compiled.patchBody.includes(this.h)
              ? `(${this.st}, ${this.h})`
              : `(${this.st})`
            parts.push(
              `${this.use('_thunk')}(${compiled.defName}, ${patchParams} => {\n${compiled.patchBody}\n}${keyExpr ? `, ${keyExpr}` : ''})`,
            )
          }
        } else if (tagInfo && tagInfo.isComponent && !this.isSpecialComponent(tagInfo.name)) {
          let { spreadParts, keyExpr } = this.extractComponentProps(child, true)
          parts.push(
            `${this.use('_el')}(${tagInfo.name}, { ${spreadParts.join(', ')} }${keyExpr ? `, ${keyExpr}` : ''})`,
          )
        } else {
          this.usesVdomFallback = true
          parts.push(this.slice(child))
        }
      } else {
        if (compileJsx && containsJsx(child)) this.usesVdomFallback = true
        parts.push(this.slice(child))
      }
    }
    return parts.length === 0 ? null : parts.length === 1 ? parts[0] : `[${parts.join(', ')}]`
  }

  getKeyAttrExpr(el: JSXElement): string | null {
    let result: string | null = null
    for (let attr of el.openingElement.attributes) {
      if (attr.type === 'JSXAttribute' && getJsxAttrName(attr) === 'key') {
        result = this.getJsxAttrValueExpr(attr)
      }
    }
    return result
  }

  getJsxAttrValueExpr(attr: JSXAttribute): string {
    if (attr.value === null) return 'true'
    if (attr.value.type === 'Literal') return JSON.stringify(attr.value.value)
    if (attr.value.type === 'JSXExpressionContainer') {
      return attr.value.expression.type === 'JSXEmptyExpression'
        ? 'undefined'
        : this.slice(attr.value.expression)
    }
    return this.slice(attr.value)
  }

  canCompileHostElement(el: JSXElement, isSsr = false): boolean {
    let tagInfo = getJsxTagInfo(el)
    if (!tagInfo || tagInfo.isComponent) return false
    if ((isSsr ? SSR_SKIPPED_HOST_TAGS : SKIPPED_HOST_TAGS).has(tagInfo.name.toLowerCase())) {
      return false
    }
    for (let attr of el.openingElement.attributes) {
      if (attr.type === 'JSXSpreadAttribute') return false
      let name = getJsxAttrName(attr)
      if (!name || RAW_HTML_PROPS.has(name.toLowerCase())) return false
      if (isSsr && name === 'mix' && !this.parseStaticMixAttr(attr, false)) return false
      if (
        isSsr &&
        tagInfo.name === 'input' &&
        (name === 'defaultValue' || name === 'defaultChecked')
      ) {
        return false
      }
    }
    return true
  }

  parseStaticMixAttr(attr: JSXAttribute, record: boolean): CompiledMixin[] | null {
    if (attr.value?.type !== 'JSXExpressionContainer') return null
    let expr = attr.value.expression
    if (expr.type === 'JSXEmptyExpression') return []
    let items: Expression[]
    if (expr.type === 'ArrayExpression') {
      if (expr.elements.some((item) => !item || item.type === 'SpreadElement')) return null
      items = expr.elements as Expression[]
    } else {
      items = [expr]
    }

    let compiled: CompiledMixin[] = []
    for (let item of items) {
      let u = unwrapParens(item)
      if (isFalsyLiteral(u)) continue

      let staticEntries = this.resolveStaticCss(u, record)
      if (staticEntries !== null) {
        for (let entry of staticEntries) {
          if (entry.selector) {
            compiled.push({ kind: 'css-static', selector: entry.selector, rule: entry.rule })
          }
        }
        continue
      }

      if (this.resolveCssPickPair(u, false) !== null) {
        compiled.push({ kind: 'css-pick', expr: u })
        continue
      }

      if (u.type !== 'CallExpression') return null
      let remixFn = getRemixExport(u.callee, this.imports, this.shadowedNames)
      let args = u.arguments

      if (remixFn === 'on') {
        if (args.length < 2 || args.length > 3 || args.some((a) => a.type === 'SpreadElement')) {
          return null
        }
        let [typeArg, handlerArg, captureArg] = args as Expression[]
        let staticType = typeArg.type === 'Literal' && typeof typeArg.value === 'string'
        let isFn =
          handlerArg.type === 'ArrowFunctionExpression' || handlerArg.type === 'FunctionExpression'
        compiled.push({
          kind: 'on',
          eventType:
            typeArg.type === 'Literal' && typeof typeArg.value === 'string' ? typeArg.value : '',
          eventTypeExpr: this.slice(typeArg),
          handlerNode: handlerArg,
          handlerSource: this.slice(handlerArg),
          captureExpr: captureArg ? this.slice(captureArg) : null,
          staticType,
          inlineHandler: isFn,
          noSignal:
            (handlerArg.type === 'ArrowFunctionExpression' ||
              handlerArg.type === 'FunctionExpression') &&
            handlerArg.params.length < 2 &&
            !handlerArg.params.some((p) => p.type === 'RestElement'),
        })
      } else if (remixFn === 'ref') {
        if (args.length !== 1 || args[0].type === 'SpreadElement') return null
        compiled.push({ kind: 'ref', cbSource: this.slice(args[0]) })
      } else if (remixFn === 'css') {
        if (args.length !== 1 || args[0].type === 'SpreadElement') return null
        compiled.push({ kind: 'css-dyn', styleSource: this.slice(args[0]) })
      } else {
        return null
      }
    }
    return compiled
  }

  parseHostAttrs(
    el: JSXElement,
    tag: string,
    isSvg: boolean,
    dynamicSvg: boolean,
    isSsr: boolean,
    record = true,
  ): ParsedHostAttrs {
    let out = new ParsedHostAttrs()

    if (!isSsr) {
      let hasCustomMix = el.openingElement.attributes.some(
        (attr) =>
          attr.type === 'JSXAttribute' &&
          getJsxAttrName(attr) === 'mix' &&
          !this.parseStaticMixAttr(attr, false),
      )
      if (hasCustomMix) {
        out.hasCustomMix = true
        for (let attr of el.openingElement.attributes) {
          if (attr.type !== 'JSXAttribute') continue
          let name = getJsxAttrName(attr)
          if (!name || name === 'key') continue
          if (name !== 'mix' && !isAllowedHostPropName(name)) continue
          if (record && attr.value && containsJsx(attr.value)) this.usesVdomFallback = true
          out.customMixProps.push([name, this.getJsxAttrValueExpr(attr)])
        }
        return out
      }
    }

    for (let attr of el.openingElement.attributes) {
      if (attr.type !== 'JSXAttribute') continue
      let name = getJsxAttrName(attr)
      if (!name || name === 'key') continue
      if (record && !isSsr && attr.value && containsJsx(attr.value)) this.usesVdomFallback = true

      if (name === 'mix') {
        let parsed = this.parseStaticMixAttr(attr, record)
        if (parsed) out.mixins.push(...parsed)
        continue
      }
      if (!isAllowedHostPropName(name) || (isSsr && SSR_OMITTED_PROPS.has(name))) continue

      if (name === 'class' || name === 'className') {
        if (attr.value?.type === 'Literal' && typeof attr.value.value === 'string') {
          if (attr.value.value) out.staticClasses.push(attr.value.value)
          else out.hasEmptyStaticClass = true
        } else {
          out.dynamicClassExprs.push(this.getJsxAttrValueExpr(attr))
        }
        continue
      }

      if (name === 'style') {
        if (attr.value?.type === 'Literal' && typeof attr.value.value === 'string') {
          out.staticStyleStr = attr.value.value
          out.staticStyleParts.push(attr.value.value)
        } else if (
          attr.value?.type === 'JSXExpressionContainer' &&
          attr.value.expression.type === 'ObjectExpression' &&
          !attr.value.expression.properties.some((p) => p.type === 'SpreadElement')
        ) {
          out.hasStyleObject = true
          let obj = attr.value.expression
          let seenStyleKeys = new Set<string>()
          let dynamicKebabKeys: string[] = []
          for (let prop of obj.properties) {
            if (prop.type !== 'Property' || prop.kind !== 'init' || prop.method) {
              out.dynamicStyleObjExpr = this.slice(obj)
              out.staticStyleParts.length = out.dynamicStyleProps.length = 0
              out.hasStyleObject = false
              break
            }
            let keyName = getStaticKey(prop.key, prop.computed)
            if (keyName === null || seenStyleKeys.has(keyName)) {
              out.dynamicStyleObjExpr = this.slice(obj)
              out.staticStyleParts.length = out.dynamicStyleProps.length = 0
              out.hasStyleObject = false
              break
            }
            seenStyleKeys.add(keyName)
            let kebab = camelToKebab(keyName)
            let sv = tryEvalStaticPrimitive(prop.value)
            if (sv === NOT_STATIC) {
              out.dynamicStyleProps.push([keyName, this.slice(prop.value)])
              dynamicKebabKeys.push(kebab)
            } else if (sv != null && typeof sv !== 'boolean') {
              if (dynamicKebabKeys.some((dk) => mayConflictCssProp(dk, kebab))) {
                out.dynamicStyleObjExpr = this.slice(obj)
                out.staticStyleParts.length = out.dynamicStyleProps.length = 0
                out.hasStyleObject = false
                break
              }
              let norm = normalizeCssValue(keyName, sv)
              if (norm !== undefined) {
                out.staticStyleParts.push(isSsr ? `${kebab}: ${norm};` : `${kebab}:${norm}`)
              }
            }
          }
        } else {
          out.dynamicStyleObjExpr = this.getJsxAttrValueExpr(attr)
        }
        continue
      }

      if (!isSsr && FORM_SPECIAL_TAGS.has(tag)) {
        if (name === 'value' && tag !== 'option') out.valueExpr = this.getJsxAttrValueExpr(attr)
        else if (name === 'checked' && tag === 'input')
          out.checkedExpr = this.getJsxAttrValueExpr(attr)
        else if (name === 'defaultValue' && tag !== 'option') {
          out.defaultValueExpr = this.getJsxAttrValueExpr(attr)
        }
      }

      let canBake =
        (!dynamicSvg || (name === name.toLowerCase() && !name.includes(':'))) &&
        (isSsr ||
          (!(FORM_SPECIAL_TAGS.has(tag) && FORM_SPECIAL_PROPS.has(name)) &&
            !NON_REFLECTED_DOM_PROPS.has(name) &&
            !isNamespacedAttr(name)))

      if (canBake) {
        let sv =
          attr.value === null
            ? true
            : attr.value.type === 'Literal' && typeof attr.value.value === 'string'
              ? attr.value.value
              : attr.value.type === 'JSXExpressionContainer' &&
                  attr.value.expression.type !== 'JSXEmptyExpression'
                ? tryEvalStaticPrimitive(attr.value.expression)
                : NOT_STATIC

        if (sv !== NOT_STATIC) {
          if (sv == null) continue
          let attrName = normalizeAttributeName(name, isSvg)
          if (typeof sv === 'boolean') {
            if (shouldStringifyBooleanAttribute(attrName)) {
              out.staticAttrs.push(` ${attrName}="${sv}"`)
            } else if (sv) {
              out.staticAttrs.push(` ${attrName}`)
            } else if (!isSsr) {
              out.dynamicAttrs.push([name, 'false'])
            }
          } else {
            let valStr = String(sanitizeUrlAttribute(tag, attrName, String(sv)))
            out.staticAttrs.push(` ${attrName}="${escapeAttr(valStr)}"`)
          }
          continue
        }
      }

      out.dynamicAttrs.push([name, this.getJsxAttrValueExpr(attr)])
    }
    return out
  }

  emitNodeRef(
    ctx: BlockBuildContext,
    varName: string,
    parentVar: string,
    pathSteps: Array<'c' | 'n'>,
    hydrateExpr?: string,
  ): void {
    let expr = pathSteps.reduce((e, s) => `${this.use(s === 'c' ? '_c' : '_n')}(${e})`, parentVar)
    ctx.initLines.push(
      hydrateExpr
        ? `let ${varName} = _h ? ${hydrateExpr} : ${expr}; if (!${varName}) return null`
        : `let ${varName} = ${expr}`,
    )
  }

  compileHostBlock(
    rootEl: JSXElement,
    isSvg: boolean,
    inLoop: boolean,
  ): { defName: string; patchBody: string; clean: boolean } {
    let rootTag = getJsxTagInfo(rootEl)!.name
    let rootDynamicSvg = !isSvg && SVG_POSSIBLE_TAGS.has(rootTag)
    let ctx = new BlockBuildContext(isSvg, rootDynamicSvg, inLoop)

    this.buildHostElement(ctx, rootEl, null, [], isSvg, !isSvg, undefined, true)

    let defName = `${this.p}b${this.nextBlockId++}`
    let initBody = ctx.initLines
    let disposeBody = ctx.disposeLines
    let { st, h } = this

    let patchBody = [
      ...ctx.patchLines,
      ...ctx.optionInits.map(
        ([nv, sel]) =>
          `${this.use('_initOption')}(${st}, ${st}.${nv}, ${sel}, ${h}, ${ctx.nextCacheIdx++})`,
      ),
      ...ctx.selectInits.map(
        ([nv, v, dv]) =>
          `${this.use('_initSelect')}(${st}, ${st}.${nv}, ${v ?? 'undefined'}, ${dv ?? 'undefined'}, ${h}, ${ctx.nextCacheIdx++})`,
      ),
    ].join('\n')
    let disposeStr = disposeBody.join('; ')
    let stFieldRe = new RegExp(`\\b${st.replace(/\$/g, '\\$')}\\.(\\w+)\\b`, 'g')
    let used = new Set(Array.from(`${patchBody}\n${disposeStr}`.matchAll(stFieldRe), (m) => m[1]))

    let hasStaticCss = ctx.staticCss.length > 0
    let needsEnv = used.has('_env') || ctx.needsEnv
    let objFields = ['n0', ...ctx.initFields.filter((f) => !/^n\d+$/.test(f) || used.has(f))]
    if (ctx.disposableVars.length > 0) objFields.push(`_d: [${ctx.disposableVars.join(', ')}]`)
    if (needsEnv) objFields.push('_env')

    let clean = !ctx.hasCleanup && !hasStaticCss
    let flags = (clean ? 1 : 0) | (isSvg ? 2 : 0) | (rootDynamicSvg ? 4 : 0)
    let initParams = initBody.some((l) => l.includes('_h'))
      ? '(n0, _env, _h)'
      : hasStaticCss || needsEnv || initBody.some((l) => l.includes('_env'))
        ? '(n0, _env)'
        : '(n0)'
    let trivialInit =
      !hasStaticCss &&
      initBody.length === 0 &&
      (objFields.length === 1 || (objFields.length === 2 && objFields[1] === '_env')) &&
      objFields[0] === 'n0'
    let retObj = `{ ${objFields.join(', ')} }`
    let retExpr = hasStaticCss
      ? `${this.use('_css')}(${retObj}, _env, [${ctx.staticCss.join(', ')}])`
      : retObj
    let initFn = trivialInit
      ? '0'
      : initBody.length === 0
        ? `${initParams} => (${retExpr})`
        : `${initParams} => {\n  ${initBody.join('\n  ')}\n  return ${retExpr}\n}`
    let disposeArg = disposeBody.length > 0 ? `(${st}) => { ${disposeStr} }` : '0'
    let tailArgs =
      flags !== 0 ? `, ${disposeArg}, ${flags}` : disposeBody.length > 0 ? `, ${disposeArg}` : ''
    let argsStr =
      trivialInit && !tailArgs
        ? JSON.stringify(ctx.htmlParts.join(''))
        : `${JSON.stringify(ctx.htmlParts.join(''))}, ${initFn}${tailArgs}`

    this.hoistedDecls.push(`const ${defName} = ${this.use('_def')}(${argsStr})`)
    return { defName, patchBody, clean }
  }

  buildHostElement(
    ctx: BlockBuildContext,
    el: JSXElement,
    parentVar: string | null,
    pathFromParent: Array<'c' | 'n'>,
    parentIsSvg: boolean,
    parentMayBeSvg: boolean,
    hydrateExpr?: string,
    isRoot = false,
  ): string | null {
    let { st, h } = this
    let tag = getJsxTagInfo(el)!.name
    let isSvg = tag === 'svg' ? true : tag === 'foreignObject' ? false : parentIsSvg
    let dynamicSvg = !isSvg && parentMayBeSvg && SVG_POSSIBLE_TAGS.has(tag)
    let isSvgExpr = isSvg ? 'true' : dynamicSvg ? `${st}._env.svg` : 'false'
    let isVoid = !isSvg && !dynamicSvg && VOID_ELEMENTS.has(tag)

    let attrs = this.parseHostAttrs(el, tag, isSvg, dynamicSvg, false)
    let bakedStaticClasses = [...attrs.staticClasses]
    let dynClassParts = [...attrs.dynamicClassExprs]
    let seenDynamicClass = dynClassParts.length > 0
    for (let m of attrs.mixins) {
      if (m.kind === 'css-static') {
        let cssName = this.internStaticCss(m.selector, m.rule)
        if (!ctx.staticCss.includes(cssName)) ctx.staticCss.push(cssName)
        if (!seenDynamicClass) bakedStaticClasses.push(m.selector)
        else dynClassParts.push(JSON.stringify(m.selector))
      } else if (m.kind === 'css-pick') {
        seenDynamicClass = true
        ctx.hasCleanup = ctx.needsEnv = true
        dynClassParts.push(
          `${this.use('_cssPick')}(${st}, ${this.resolveCssPickPair(m.expr, true)!}, ${ctx.nextCssPickIdx++})`,
        )
      } else if (m.kind === 'css-dyn') {
        seenDynamicClass = true
        ctx.hasCleanup = ctx.needsEnv = true
        dynClassParts.push(
          `${this.use('_cssDyn')}(${st}, ${m.styleSource}, ${ctx.nextCssDynIdx++})`,
        )
      }
    }

    let staticClassStr = bakedStaticClasses.join(' ')
    if (staticClassStr) attrs.staticAttrs.push(` class="${escapeAttr(staticClassStr)}"`)
    if (attrs.staticStyleParts.length > 0 && attrs.dynamicStyleObjExpr === null) {
      attrs.staticAttrs.push(` style="${escapeAttr(attrs.staticStyleParts.join(';'))}"`)
    }

    let sigChildren = isVoid ? [] : filterSignificantChildren(el.children)
    let isControlledForm =
      !isSvg &&
      (tag === 'input' || tag === 'textarea' || tag === 'select') &&
      (attrs.valueExpr !== null || attrs.checkedExpr !== null)
    let childPlan = this.planChildren(sigChildren, isSvg)

    let nodeVar: string | null = null
    if (isRoot) {
      nodeVar = 'n0'
    } else if (parentVar !== null && (attrs.needsRef() || childPlan.needsParentRef)) {
      nodeVar = `n${++ctx.nextNodeId}`
      this.emitNodeRef(ctx, nodeVar, parentVar, pathFromParent, hydrateExpr)
      ctx.initFields.push(nodeVar)
    }

    ctx.htmlParts.push(`<${tag}${attrs.staticAttrs.join('')}>`)

    if (nodeVar && attrs.hasCustomMix) {
      ctx.hasCleanup = ctx.needsEnv = true
      let propsLit = `{ ${attrs.customMixProps.map(([k, v]) => `${formatPropKey(k)}: ${v}`).join(', ')} }`
      let svgTail = isSvg || dynamicSvg ? `, ${isSvgExpr}` : ''
      ctx.patchLines.push(
        `${this.use('_mix')}(${st}, ${st}.${nodeVar}, ${JSON.stringify(tag)}, ${propsLit}, ${h}, ${ctx.nextMixIdx++}${svgTail})`,
      )
    } else if (nodeVar) {
      let hydrateEditVar: string | null = null
      if (isControlledForm && tag !== 'select') {
        hydrateEditVar = `he${ctx.nextUid++}`
        ctx.initFields.push(hydrateEditVar)
        ctx.initLines.push(
          `let ${hydrateEditVar} = _h ? ${this.use('_checkHydrateEdit')}(${nodeVar}, ${JSON.stringify(tag)}) : undefined`,
        )
      }

      if (dynClassParts.length > 0) {
        let expr =
          dynClassParts.length === 1
            ? dynClassParts[0]
            : `[${dynClassParts.join(', ')}].filter(Boolean).join(' ')`
        let tail =
          isSvg || dynamicSvg
            ? `, ${JSON.stringify(staticClassStr)}, ${isSvgExpr}`
            : staticClassStr
              ? `, ${JSON.stringify(staticClassStr)}`
              : ''
        ctx.patchLines.push(
          `${this.use('_cls')}(${st}, ${st}.${nodeVar}, ${expr}, ${h}, ${ctx.nextCacheIdx++}${tail})`,
        )
      }

      for (let [propName, exprSource] of attrs.dynamicStyleProps) {
        ctx.patchLines.push(
          `${this.use('_sp')}(${st}, ${st}.${nodeVar}, ${JSON.stringify(propName)}, ${exprSource}, ${h}, ${ctx.nextCacheIdx++})`,
        )
      }
      if (attrs.dynamicStyleObjExpr !== null) {
        ctx.patchLines.push(
          `${this.use('_styleObj')}(${st}, ${st}.${nodeVar}, ${attrs.dynamicStyleObjExpr}, ${h}, ${ctx.nextCacheIdx++})`,
        )
      }

      let attrTail =
        isSvg || dynamicSvg
          ? `, ${JSON.stringify(tag)}, ${isSvgExpr}`
          : TAG_ARG_ELEMENTS.has(tag) || tag.includes('-')
            ? `, ${JSON.stringify(tag)}`
            : ''

      for (let [propName, exprSource] of attrs.dynamicAttrs) {
        if (tag === 'select' && (propName === 'defaultValue' || propName === 'value')) {
          if (propName === 'value') {
            ctx.patchLines.push(
              `${this.use('_ap')}(${st}, ${st}.${nodeVar}, "value", ${exprSource}, ${h}, ${ctx.nextCacheIdx++}, "select")`,
            )
          }
          continue
        }
        if (tag === 'option' && propName === 'selected') {
          ctx.optionInits.push([nodeVar, exprSource])
          ctx.patchLines.push(
            `if (!${h}) ${this.use('_ap')}(${st}, ${st}.${nodeVar}, "selected", ${exprSource}, false, ${ctx.nextCacheIdx++}, "option")`,
          )
          continue
        }
        let call = `${this.use('_ap')}(${st}, ${st}.${nodeVar}, ${JSON.stringify(propName)}, ${exprSource}, ${h}, ${ctx.nextCacheIdx++}${attrTail})`
        ctx.patchLines.push(
          hydrateEditVar && (propName === 'value' || propName === 'checked')
            ? `if (!(${h} && ${st}.${hydrateEditVar} === ${JSON.stringify(propName)})) ${call}`
            : call,
        )
      }

      for (let m of attrs.mixins) {
        if (m.kind === 'on') {
          let ev = `e${ctx.nextUid++}`
          if (!m.noSignal) {
            ctx.hasCleanup = true
            ctx.disposeLines.push(`${st}.${ev}?.abort()`)
          }
          let capArg = m.captureExpr ? `, ${m.captureExpr}` : ''
          let stable =
            !ctx.inLoop &&
            m.staticType &&
            !m.captureExpr &&
            m.inlineHandler &&
            !referencesAnyIdentifier(m.handlerNode, this.renderLocals)
          ctx.patchLines.push(
            stable
              ? `if (!${st}.${ev}) ${st}.${ev} = ${this.use('_on')}(${st}.${nodeVar}, ${JSON.stringify(m.eventType)}, ${m.handlerSource})`
              : `${st}.${ev} = ${this.use('_onBind')}(${st}.${ev}, ${st}.${nodeVar}, ${m.staticType ? JSON.stringify(m.eventType) : m.eventTypeExpr}, ${m.handlerSource}${capArg})`,
          )
        } else if (m.kind === 'ref') {
          let rv = `r${ctx.nextUid++}`
          ctx.hasCleanup = true
          ctx.patchLines.push(
            `${st}.${rv} = ${this.use('_refBind')}(${st}.${rv}, ${st}.${nodeVar}, ${m.cbSource}, ${st}._env)`,
          )
          ctx.disposeLines.push(`${st}.${rv}?.dispose()`)
        }
      }

      if (isControlledForm) {
        let kv = `k${ctx.nextUid++}`
        ctx.hasCleanup = true
        let hydrateArg = hydrateEditVar ? `, ${h} ? ${st}.${hydrateEditVar} : undefined` : ''
        ctx.patchLines.push(
          `${st}.${kv} = ${this.use('_ctrl')}(${st}.${nodeVar}, ${JSON.stringify(tag)}, ${st}.${kv}, ${attrs.valueExpr ?? 'undefined'}, ${attrs.checkedExpr ?? 'undefined'}, ${st}._env${hydrateArg})`,
        )
        ctx.disposeLines.push(`if (${st}.${kv}) ${st}.${kv}.dispose(false)`)
      }
      if (tag === 'select' && (attrs.valueExpr !== null || attrs.defaultValueExpr !== null)) {
        ctx.selectInits.push([nodeVar, attrs.valueExpr, attrs.defaultValueExpr])
      }
    }

    if (!isVoid) {
      this.emitPlannedChildren(ctx, childPlan, nodeVar, isSvg, dynamicSvg)
      ctx.htmlParts.push(`</${tag}>`)
    }
    return nodeVar
  }

  planChildren(children: JSXChild[], isSvg: boolean) {
    if (children.length === 0) return { mode: 'empty' as const, needsParentRef: false }

    let allTextOrExpr = true
    let allGuaranteedText = true
    let hasDynamic = false
    let templateParts: string[] = []
    let mixParts: Array<[isExpr: boolean, value: string]> = []
    let staticText = ''

    for (let child of children) {
      if (child.type === 'JSXText') {
        let cleaned = cleanJsxText(child.value)
        if (!cleaned) continue
        staticText += cleaned
        templateParts.push(escapeTemplateLiteral(cleaned))
        mixParts.push([false, cleaned])
      } else if (child.type === 'JSXExpressionContainer') {
        if (child.expression.type === 'JSXEmptyExpression') continue
        if (this.tryParseMapCall(child.expression) || containsJsx(child.expression)) {
          allTextOrExpr = allGuaranteedText = false
          break
        }
        hasDynamic = true
        let exprSrc = this.slice(child.expression)
        mixParts.push([true, exprSrc])
        if (isLikelyTextExpression(child.expression)) templateParts.push(`\${${exprSrc}}`)
        else allGuaranteedText = false
      } else {
        allTextOrExpr = allGuaranteedText = false
        break
      }
    }

    if (allGuaranteedText) {
      if (!hasDynamic)
        return { mode: 'static-text' as const, needsParentRef: false, textExpr: staticText }
      let expr =
        children.length === 1 &&
        children[0].type === 'JSXExpressionContainer' &&
        children[0].expression.type !== 'JSXEmptyExpression'
          ? this.slice(children[0].expression)
          : `\`${templateParts.join('')}\``
      return { mode: 'sole-text' as const, needsParentRef: true, textExpr: expr }
    }
    if (allTextOrExpr && mixParts.length === 1 && mixParts[0][0]) {
      return { mode: 'sole-text' as const, needsParentRef: true, textExpr: mixParts[0][1] }
    }
    if (allTextOrExpr && mixParts.length > 1) {
      return { mode: 'sole-text-mix' as const, needsParentRef: true, mixParts }
    }

    if (children.length === 1) {
      let only = children[0]
      let tagInfo = only.type === 'JSXElement' ? getJsxTagInfo(only) : null
      if (
        (only.type === 'JSXExpressionContainer' && only.expression.type !== 'JSXEmptyExpression') ||
        (only.type === 'JSXElement' &&
          (!tagInfo || tagInfo.isComponent || !this.canCompileHostElement(only)))
      ) {
        return { mode: 'sole-slot' as const, needsParentRef: true, soleChild: only }
      }
    }

    let planned: PlannedChild[] = []
    let needsParentRef = false
    for (let child of children) {
      if (child.type === 'JSXText') {
        let cleaned = cleanJsxText(child.value)
        if (cleaned) planned.push({ kind: 'static-text', text: cleaned })
      } else if (child.type === 'JSXElement') {
        let info = getJsxTagInfo(child)
        if (info && !info.isComponent && this.canCompileHostElement(child)) {
          planned.push({ kind: 'static-el', el: child, isSvg })
          if (this.subtreeNeedsRef(child)) needsParentRef = true
        } else {
          planned.push({ kind: 'slot', child })
          needsParentRef = true
        }
      } else {
        planned.push({ kind: 'slot', child })
        needsParentRef = true
      }
    }
    return { mode: 'mixed' as const, needsParentRef, items: planned }
  }

  subtreeNeedsRef(el: JSXElement): boolean {
    if (!this.canCompileHostElement(el)) return true
    if (this.parseHostAttrs(el, getJsxTagInfo(el)!.name, false, false, false, false).needsRef()) {
      return true
    }
    return filterSignificantChildren(el.children).some(
      (c) => c.type !== 'JSXText' && (c.type !== 'JSXElement' || this.subtreeNeedsRef(c)),
    )
  }

  emitPlannedChildren(
    ctx: BlockBuildContext,
    plan: ReturnType<FileCompiler['planChildren']>,
    parentVar: string | null,
    isSvg: boolean,
    parentMayBeSvg: boolean,
  ): void {
    if (plan.mode === 'empty') return
    if (plan.mode === 'static-text') {
      ctx.htmlParts.push(escapeHtmlText(plan.textExpr!))
      return
    }
    if (plan.mode === 'sole-text' || plan.mode === 'sole-text-mix') {
      ctx.htmlParts.push(' ')
      ctx.needsEnv = true
      let arg =
        plan.mode === 'sole-text'
          ? plan.textExpr!
          : `[${plan.mixParts!.map(([isExpr, v]) => (isExpr ? v : JSON.stringify(v))).join(', ')}]`
      ctx.patchLines.push(
        `${this.use(plan.mode === 'sole-text' ? '_sole' : '_soleMix')}(${this.st}, ${this.st}.${parentVar}, ${arg}, ${this.h}, ${ctx.nextCacheIdx++})`,
      )
      return
    }
    if (plan.mode === 'sole-slot') {
      this.emitChildSlot(ctx, plan.soleChild!, parentVar!, true, isSvg, parentMayBeSvg, false)
      return
    }

    let rawItems = plan.items!
    let firstSlotIdx = rawItems.findIndex((n) => n.kind === 'slot')
    let promotedText: PlannedChild[] =
      firstSlotIdx >= 0
        ? rawItems.map((item, idx) =>
            item.kind === 'static-text' && idx > firstSlotIdx
              ? { kind: 'slot-text', text: item.text }
              : item,
          )
        : rawItems
    let lastSlotIdx = promotedText.findLastIndex((n) => n.kind === 'slot' || n.kind === 'slot-text')
    let items: PlannedChild[] = promotedText.map((item, idx) =>
      item.kind === 'static-el' && firstSlotIdx >= 0 && idx > firstSlotIdx && idx < lastSlotIdx
        ? { kind: 'slot', child: item.el }
        : item,
    )

    let childCursorVar = firstSlotIdx >= 0 ? `_cc${ctx.nextUid++}` : null
    let childCursorEmitted = false
    let domIndex = 0
    let prevRefVar: string | null = null
    let prevDomIndex = -1
    let sawSlot = false
    let lastLeadingStaticVar: string | null = null
    let entries: Array<
      { kind: 'static'; refVar: string | null } | { kind: 'dyn'; varName: string }
    > = []

    let getPath = (target: number): [string, Array<'c' | 'n'>] =>
      prevRefVar !== null && prevDomIndex >= 0
        ? [prevRefVar, Array(target - prevDomIndex).fill('n')]
        : [parentVar!, ['c', ...Array(target).fill('n')]]

    let ensureChildCursor = () => {
      if (!childCursorEmitted && childCursorVar) {
        childCursorEmitted = true
        ctx.initLines.push(
          lastLeadingStaticVar
            ? `let ${childCursorVar} = _h ? { current: ${lastLeadingStaticVar} ? ${lastLeadingStaticVar}.nextSibling : null } : undefined`
            : `let ${childCursorVar} = _h ? ${this.use('_claimChildCursor')}(${parentVar}) : undefined`,
        )
      }
    }

    for (let i = 0; i < items.length; i++) {
      let item = items[i]
      let followedByFirstSlot =
        !sawSlot &&
        i + 1 < items.length &&
        (items[i + 1].kind === 'slot' || items[i + 1].kind === 'slot-text')

      if (item.kind === 'static-text') {
        ctx.htmlParts.push(escapeHtmlText(item.text))
        let refVar: string | null = null
        if (followedByFirstSlot) {
          let [baseVar, steps] = getPath(domIndex)
          refVar = `n${++ctx.nextNodeId}`
          ctx.initFields.push(refVar)
          this.emitNodeRef(ctx, refVar, baseVar, steps)
          lastLeadingStaticVar = refVar
          prevRefVar = refVar
          prevDomIndex = domIndex
        }
        entries.push({ kind: 'static', refVar })
        domIndex++
      } else if (item.kind === 'static-el') {
        let [baseVar, steps] = getPath(domIndex)
        let tag = getJsxTagInfo(item.el)!.name
        let tailHydrateExpr = sawSlot
          ? `${this.use('_claimTail')}(${parentVar}, ${items.length - 1 - i}, ${JSON.stringify(tag)})`
          : undefined
        let refVar = this.buildHostElement(
          ctx,
          item.el,
          baseVar,
          steps,
          item.isSvg,
          parentMayBeSvg,
          tailHydrateExpr,
        )
        if (!refVar && (sawSlot || followedByFirstSlot)) {
          refVar = `n${++ctx.nextNodeId}`
          this.emitNodeRef(ctx, refVar, baseVar, steps, tailHydrateExpr)
          ctx.initFields.push(refVar)
        }
        if (refVar) {
          prevRefVar = refVar
          prevDomIndex = domIndex
          if (!sawSlot) lastLeadingStaticVar = refVar
        }
        entries.push({ kind: 'static', refVar })
        domIndex++
      } else if (item.kind === 'slot-text') {
        ensureChildCursor()
        sawSlot = true
        let slotVar = `s${ctx.nextSlotId++}`
        ctx.initFields.push(slotVar)
        ctx.hasCleanup = true
        ctx.initLines.push(
          `let ${slotVar} = ${this.use('_sl')}(${parentVar}, _env, ${childCursorVar})`,
        )
        ctx.disposableVars.push(slotVar)
        ctx.patchLines.push(
          `${this.use('_dyn')}(${this.st}.${slotVar}, ${JSON.stringify(item.text)})`,
        )
        entries.push({ kind: 'dyn', varName: slotVar })
      } else {
        ensureChildCursor()
        sawSlot = true
        entries.push({
          kind: 'dyn',
          varName: this.emitChildSlot(
            ctx,
            item.child,
            parentVar!,
            false,
            isSvg,
            parentMayBeSvg,
            childCursorVar,
          ),
        })
      }
    }

    for (let i = 0; i < entries.length; i++) {
      let entry = entries[i]
      if (entry.kind !== 'dyn') continue
      let nextDynVars: string[] = []
      let staticAnchor: string | null = null
      for (let j = i + 1; j < entries.length; j++) {
        let next = entries[j]
        if (next.kind === 'dyn') nextDynVars.push(next.varName)
        else {
          staticAnchor = next.refVar
          break
        }
      }
      if (nextDynVars.length === 0) {
        if (staticAnchor !== null) ctx.initLines.push(`${entry.varName}.anchor = ${staticAnchor}`)
      } else {
        let chain = [
          ...nextDynVars.map((v) => `${v}.edge()`),
          ...(staticAnchor !== null ? [staticAnchor] : []),
        ].join(' ?? ')
        ctx.initLines.push(`${entry.varName}.anchorFn = () => ${chain}`)
      }
    }
  }

  emitChildSlot(
    ctx: BlockBuildContext,
    child: JSXChild,
    parentVar: string,
    soleChild: boolean,
    isSvg: boolean,
    parentMayBeSvg: boolean,
    childCursorVar: string | false | null,
  ): string {
    let envExpr =
      isSvg !== ctx.isSvg
        ? `${this.use('_svg')}(_env, ${isSvg})`
        : !isSvg && !parentMayBeSvg && ctx.rootDynamicSvg
          ? `${this.use('_svg')}(_env, false)`
          : '_env'

    if (child.type === 'JSXExpressionContainer' && child.expression.type !== 'JSXEmptyExpression') {
      let mapInfo = this.tryParseMapCall(child.expression)
      if (mapInfo) {
        let listVar = this.emitMapList(
          ctx,
          mapInfo,
          parentVar,
          soleChild,
          envExpr,
          isSvg,
          childCursorVar,
        )
        if (listVar) return listVar
      }
    }

    let slotVar = `s${ctx.nextSlotId++}`
    ctx.initFields.push(slotVar)
    ctx.hasCleanup = true
    let curArg = soleChild ? ', _h' : childCursorVar ? `, ${childCursorVar}` : ''
    ctx.initLines.push(`let ${slotVar} = ${this.use('_sl')}(${parentVar}, ${envExpr}${curArg})`)
    ctx.disposableVars.push(slotVar)
    let patchCode: string
    if (child.type === 'JSXElement') {
      patchCode = this.compileJsxElementIntoSlot(child, `${this.st}.${slotVar}`, isSvg)
    } else if (
      child.type === 'JSXExpressionContainer' &&
      child.expression.type !== 'JSXEmptyExpression'
    ) {
      patchCode = this.compileRenderExpression(child.expression, `${this.st}.${slotVar}`)
    } else {
      if (containsJsx(child)) this.usesVdomFallback = true
      patchCode = `${this.use('_dyn')}(${this.st}.${slotVar}, ${this.slice(child)})`
    }
    ctx.patchLines.push(patchCode)
    return slotVar
  }

  tryParseMapCall(expr: Expression): MapCallInfo | null {
    let u = unwrapParens(expr)
    if (
      u.type !== 'CallExpression' ||
      u.callee.type !== 'MemberExpression' ||
      u.callee.computed ||
      u.callee.property.type !== 'Identifier' ||
      u.callee.property.name !== 'map' ||
      u.arguments.length !== 1
    ) {
      return null
    }
    let cb = u.arguments[0]
    if (
      (cb.type !== 'ArrowFunctionExpression' && cb.type !== 'FunctionExpression') ||
      cb.async ||
      (cb.type === 'FunctionExpression' && cb.generator) ||
      cb.params.length < 1 ||
      cb.params.length > 2 ||
      !cb.body ||
      cb.params[0].type !== 'Identifier' ||
      (cb.params[1] && cb.params[1].type !== 'Identifier')
    ) {
      return null
    }

    let returnEl: JSXElement | null = null
    let preambleSource = ''
    let hasPreambleJsx = false
    if (cb.body.type === 'BlockStatement' && cb.body.body.length > 0) {
      let last = cb.body.body[cb.body.body.length - 1]
      let preambleStmts = cb.body.body.slice(0, -1)
      if (
        last.type === 'ReturnStatement' &&
        last.argument &&
        preambleStmts.every((s) => s.type === 'VariableDeclaration')
      ) {
        let ret = unwrapParens(last.argument)
        if (ret.type === 'JSXElement') {
          returnEl = ret
          preambleSource = preambleStmts.map((s) => this.slice(s)).join('; ')
          hasPreambleJsx = preambleStmts.some(containsJsx)
        }
      }
    } else if (cb.body.type !== 'BlockStatement') {
      let bodyExpr = unwrapParens(cb.body)
      if (bodyExpr.type === 'JSXElement') returnEl = bodyExpr
    }

    return returnEl
      ? {
          arrayExpr: this.slice(u.callee.object),
          itemParam: cb.params[0].name,
          indexParam: cb.params[1]?.type === 'Identifier' ? cb.params[1].name : null,
          preambleSource,
          hasHeaderJsx: hasPreambleJsx || containsJsx(u.callee.object),
          returnEl,
        }
      : null
  }

  emitMapList(
    ctx: BlockBuildContext,
    mapInfo: MapCallInfo,
    parentVar: string,
    soleChild: boolean,
    envExpr: string,
    isSvg: boolean,
    childCursorVar: string | false | null,
  ): string | null {
    let tagInfo = getJsxTagInfo(mapInfo.returnEl)
    if (!tagInfo) return null

    let keyExpr = this.getKeyAttrExpr(mapInfo.returnEl)
    let params = mapInfo.indexParam
      ? `${mapInfo.itemParam}, ${mapInfo.indexParam}`
      : mapInfo.itemParam
    let preamble = mapInfo.preambleSource ? `${mapInfo.preambleSource}; ` : ''
    let keyFnExpr =
      keyExpr !== null
        ? mapInfo.preambleSource
          ? `(${params}) => { ${preamble}return ${keyExpr} }`
          : `(${params}) => ${keyExpr}`
        : null
    let { st, h, pr } = this
    let hydrateCursorArg = soleChild
      ? h
      : childCursorVar
        ? `${h} ? ${st}.${childCursorVar} : undefined`
        : 'undefined'
    if (!soleChild && childCursorVar && !ctx.initFields.includes(childCursorVar)) {
      ctx.initFields.push(childCursorVar)
    }

    if (tagInfo.isComponent) {
      if (keyFnExpr === null || this.isSpecialComponent(tagInfo.name)) return null
      if (mapInfo.hasHeaderJsx) this.usesVdomFallback = true
      let { hasSpread, propsEntries, spreadParts } = this.extractComponentProps(
        mapInfo.returnEl,
        true,
      )
      let listVar = `l${ctx.nextSlotId++}`
      ctx.initFields.push(listVar)
      ctx.hasCleanup = true
      ctx.initLines.push(
        `let ${listVar} = ${this.use('_kc')}(${parentVar}, ${soleChild}, ${envExpr})`,
      )
      ctx.disposableVars.push(listVar)
      let setPropsFn = hasSpread
        ? `(${pr}, ${params}) => { ${preamble}Object.assign(${pr}, { ${spreadParts.join(', ')} }) }`
        : `(${pr}, ${params}) => { ${preamble}${propsEntries.map(([k, v]) => `${pr}${formatPropAccess(k)} = ${v}`).join('; ')} }`
      ctx.patchLines.push(
        `${this.use('_eachComp')}(${st}.${listVar}, ${tagInfo.name}, ${mapInfo.arrayExpr}, ${keyFnExpr}, ${setPropsFn}, ${hydrateCursorArg}${hasSpread ? ', true' : ''})`,
      )
      return listVar
    }

    if (!this.canCompileHostElement(mapInfo.returnEl)) return null
    if (mapInfo.hasHeaderJsx) this.usesVdomFallback = true
    let itemBlock = this.compileHostBlock(mapInfo.returnEl, isSvg, true)
    let listVar = `l${ctx.nextSlotId++}`
    ctx.initFields.push(listVar)
    ctx.hasCleanup = true
    ctx.disposableVars.push(listVar)
    ctx.initLines.push(
      `let ${listVar} = ${this.use('_kl')}(${parentVar}, ${soleChild}, ${envExpr}, ${itemBlock.defName})`,
    )
    let patchItemFn = `(${st}, ${params}, ${h}) => {\n${preamble ? `  ${preamble}\n` : ''}${itemBlock.patchBody}\n}`
    ctx.patchLines.push(
      `${this.use('_each')}(${st}.${listVar}, ${mapInfo.arrayExpr}, ${keyFnExpr ?? '0'}, ${patchItemFn}, ${hydrateCursorArg})`,
    )
    return listVar
  }

  compileSsrRenderExpression(
    expr: Expression,
    initialIsSvg = false,
    initialMayBeSvg = !initialIsSvg,
    initialDepthBumped = false,
  ): string {
    let { c, o, p } = this
    let stmts: string[] = []
    let exprParts: string[] = []
    let staticBuf = ''
    let staticPlainText = ''

    let flushHtml = () => {
      if (staticBuf) {
        exprParts.push(JSON.stringify(staticBuf))
        staticBuf = ''
      }
      if (exprParts.length > 0) {
        stmts.push(`${o}.html += ${exprParts.join(' + ')}`)
        exprParts.length = 0
      }
      if (staticPlainText) {
        stmts.push(
          `if (${c}.optionText !== undefined) ${c}.optionText += ${JSON.stringify(staticPlainText)}`,
        )
        staticPlainText = ''
      }
    }
    let pushHtmlExpr = (code: string) => {
      if (staticBuf) {
        exprParts.push(JSON.stringify(staticBuf))
        staticBuf = ''
      }
      exprParts.push(code)
    }
    let emitStmt = (code: string) => {
      flushHtml()
      stmts.push(code)
    }

    let emitExpr = (
      node: Expression,
      isSvg: boolean,
      mayBeSvg: boolean,
      depthBumped: boolean,
    ): void => {
      let u = unwrapParens(node)
      if (u.type === 'Literal') {
        if (u.value === null || typeof u.value === 'boolean') return
        if (typeof u.value === 'string') {
          if (u.value) {
            staticBuf += escapeHtmlText(u.value)
            staticPlainText += u.value
          }
          return
        }
        if (typeof u.value === 'number' || typeof u.value === 'bigint') {
          let s = String(u.value)
          staticBuf += s
          staticPlainText += s
          return
        }
      }
      if (u.type === 'Identifier' && u.name === 'undefined') return
      if (u.type === 'ConditionalExpression') {
        flushHtml()
        stmts.push(
          `if (${this.slice(u.test)}) {\n${this.compileSsrRenderExpression(u.consequent, isSvg, mayBeSvg, depthBumped)}\n} else {\n${this.compileSsrRenderExpression(u.alternate, isSvg, mayBeSvg, depthBumped)}\n}`,
        )
        return
      }
      if (u.type === 'LogicalExpression' && u.operator === '&&') {
        flushHtml()
        stmts.push(
          `if (${this.slice(u.left)}) {\n${this.compileSsrRenderExpression(u.right, isSvg, mayBeSvg, depthBumped)}\n}`,
        )
        return
      }
      if (u.type === 'JSXElement') return emitJsxElement(u, isSvg, mayBeSvg, depthBumped)
      if (u.type === 'JSXFragment') {
        return emitChildren(filterSignificantChildren(u.children), isSvg, mayBeSvg, depthBumped)
      }
      let mapInfo = this.tryParseMapCall(u)
      if (mapInfo) {
        flushHtml()
        let lid = this.nextSsrLoopId++
        let [a, i, l] = [`${p}a${lid}`, `${p}i${lid}`, `${p}l${lid}`]
        let idxBind = mapInfo.indexParam ? ` let ${mapInfo.indexParam} = ${i};` : ''
        let preamble = mapInfo.preambleSource ? ` ${mapInfo.preambleSource};` : ''
        stmts.push(
          `{ let ${a} = ${mapInfo.arrayExpr}; if (Array.isArray(${a})) { for (let ${i} = 0, ${l} = ${a}.length; ${i} < ${l}; ${i}++) { let ${mapInfo.itemParam} = ${a}[${i}];${idxBind}${preamble}\n${this.compileSsrRenderExpression(mapInfo.returnEl, isSvg, mayBeSvg, depthBumped)}\n} } else { ${this.use('_ssrNode')}(${c}, ${o}, ${a}.map(${this.slice((u as CallExpression).arguments[0])})) } }`,
        )
        return
      }
      emitStmt(`${this.use('_ssrNode')}(${c}, ${o}, ${this.slice(node)})`)
    }

    let emitChildren = (
      children: JSXChild[],
      isSvg: boolean,
      mayBeSvg: boolean,
      depthBumped: boolean,
    ): void => {
      for (let child of children) {
        if (child.type === 'JSXText') {
          let cleaned = cleanJsxText(child.value)
          if (cleaned) {
            staticBuf += escapeHtmlText(cleaned)
            staticPlainText += cleaned
          }
        } else if (child.type === 'JSXElement') emitJsxElement(child, isSvg, mayBeSvg, depthBumped)
        else if (child.type === 'JSXExpressionContainer') {
          if (child.expression.type !== 'JSXEmptyExpression')
            emitExpr(child.expression, isSvg, mayBeSvg, depthBumped)
        } else if (child.type === 'JSXFragment') {
          emitChildren(filterSignificantChildren(child.children), isSvg, mayBeSvg, depthBumped)
        } else {
          emitStmt(`${this.use('_ssrNode')}(${c}, ${o}, ${this.slice(child)})`)
        }
      }
    }

    let emitJsxElement = (
      el: JSXElement,
      parentIsSvg: boolean,
      parentMayBeSvg: boolean,
      depthBumped: boolean,
    ): void => {
      let tagInfo = getJsxTagInfo(el)
      if (!tagInfo) return emitStmt(`${this.use('_ssrNode')}(${c}, ${o}, ${this.slice(el)})`)
      if (tagInfo.isComponent) {
        let exp = this.getRemixTagExport(tagInfo.name)
        if (exp === 'Fragment') {
          return emitChildren(
            filterSignificantChildren(el.children),
            parentIsSvg,
            parentMayBeSvg,
            depthBumped,
          )
        }
        if (exp === 'Portal' || exp === 'Frame') {
          return emitStmt(`${this.use('_ssrNode')}(${c}, ${o}, ${this.slice(el)})`)
        }
        let { spreadParts, keyExpr } = this.extractComponentProps(el, false)
        return emitStmt(
          `${this.use('_ssrComp')}(${c}, ${o}, ${tagInfo.name}, { ${spreadParts.join(', ')} }${keyExpr ? `, ${keyExpr}` : ''})`,
        )
      }

      let tag = tagInfo.name
      if (!this.canCompileHostElement(el, true)) {
        return emitStmt(`${this.use('_ssrNode')}(${c}, ${o}, ${this.slice(el)})`)
      }

      let isSvg = tag === 'svg' ? true : tag === 'foreignObject' ? false : parentIsSvg
      let dynamicSvg = !isSvg && parentMayBeSvg && SVG_POSSIBLE_TAGS.has(tag)
      let isVoid = !isSvg && !dynamicSvg && VOID_ELEMENTS.has(tag)
      let attrs = this.parseHostAttrs(el, tag, isSvg, dynamicSvg, true)

      let staticCssClasses: string[] = []
      let cssClassExprs: string[] = []
      let hasDynamicCss = false
      for (let m of attrs.mixins) {
        if (m.kind === 'css-static') {
          staticCssClasses.push(m.selector)
          cssClassExprs.push(JSON.stringify(m.selector))
          emitStmt(`${this.use('_ssrCssPick')}(${c}, ${this.internStaticCss(m.selector, m.rule)})`)
        } else if (m.kind === 'css-pick') {
          hasDynamicCss = true
          cssClassExprs.push(
            `${this.use('_ssrCssPick')}(${c}, ${this.resolveCssPickPair(m.expr, true)!})`,
          )
        } else if (m.kind === 'css-dyn') {
          hasDynamicCss = true
          cssClassExprs.push(`${this.use('_ssrCssDyn')}(${c}, ${m.styleSource})`)
        }
      }

      let staticUserClass = attrs.staticClasses.join(' ')
      staticBuf += `<${tag}`

      let joinExprs = (xs: string[]) =>
        xs.length === 1 ? xs[0] : `([${xs.join(', ')}].filter(Boolean).join(' ') || undefined)`
      if (attrs.dynamicClassExprs.length === 0 && !hasDynamicCss) {
        let allStatic = [...attrs.staticClasses, ...staticCssClasses].join(' ')
        if (allStatic || attrs.hasEmptyStaticClass) staticBuf += ` class="${escapeAttr(allStatic)}"`
      } else {
        let dynUserArg =
          attrs.dynamicClassExprs.length > 0
            ? joinExprs(attrs.dynamicClassExprs)
            : attrs.hasEmptyStaticClass
              ? '""'
              : 'undefined'
        let cssArg =
          cssClassExprs.length === 0
            ? ''
            : !hasDynamicCss
              ? `, ${JSON.stringify(staticCssClasses.join(' '))}`
              : `, ${joinExprs(cssClassExprs)}`
        pushHtmlExpr(
          `${this.use('_ssrClass')}(${JSON.stringify(staticUserClass)}, ${dynUserArg}${cssArg})`,
        )
      }

      if (attrs.staticAttrs.length > 0) staticBuf += attrs.staticAttrs.join('')

      if (attrs.dynamicStyleObjExpr !== null) {
        pushHtmlExpr(`${this.use('_ssrStyleAttr')}(${attrs.dynamicStyleObjExpr})`)
      } else if (attrs.staticStyleStr !== null) {
        staticBuf += ` style="${escapeAttr(attrs.staticStyleStr)}"`
      } else if (attrs.hasStyleObject) {
        let joined = attrs.staticStyleParts.join(' ')
        if (attrs.dynamicStyleProps.length === 0) {
          staticBuf += ` style="${escapeAttr(joined)}"`
        } else {
          let mixArgs = attrs.dynamicStyleProps
            .map(([prop, e]) => `${JSON.stringify(camelToKebab(prop))}, ${e}`)
            .join(', ')
          pushHtmlExpr(`${this.use('_ssrStyleMix')}(${JSON.stringify(joined)}, ${mixArgs})`)
        }
      }

      for (let [propName, exprSource] of attrs.dynamicAttrs) {
        let svgArg = isSvg ? ', true' : dynamicSvg ? `, ${c}.insideSvg` : ''
        pushHtmlExpr(
          `${this.use('_ssrAttr')}(${JSON.stringify(tag)}, ${JSON.stringify(propName)}, ${exprSource}${svgArg})`,
        )
      }

      if (isVoid) {
        staticBuf += ' />'
        return
      }
      staticBuf += '>'

      let sigChildren = filterSignificantChildren(el.children)
      if (sigChildren.length > 0) {
        let switchesSvg = tag === 'svg' || tag === 'foreignObject'
        let bumpDepth = !depthBumped && sigChildren.some((ch) => ch.type !== 'JSXText')
        let prevSvgVar = switchesSvg ? `${p}ps${this.nextSsrLoopId++}` : null
        if (prevSvgVar || bumpDepth) {
          if (prevSvgVar) emitStmt(`let ${prevSvgVar} = ${c}.insideSvg`)
          emitStmt('try {')
          if (prevSvgVar) emitStmt(`${c}.insideSvg = ${tag === 'svg'}`)
          if (bumpDepth)
            emitStmt(`if (${c}.documentSegments.depth !== undefined) ${c}.elementDepth++`)
          emitChildren(sigChildren, isSvg, dynamicSvg, depthBumped || bumpDepth || switchesSvg)
          emitStmt('} finally {')
          if (bumpDepth)
            emitStmt(`if (${c}.documentSegments.depth !== undefined) ${c}.elementDepth--`)
          if (prevSvgVar) emitStmt(`${c}.insideSvg = ${prevSvgVar}`)
          emitStmt('}')
        } else {
          emitChildren(sigChildren, isSvg, dynamicSvg, depthBumped)
        }
      }
      staticBuf += `</${tag}>`
    }

    emitExpr(expr, initialIsSvg, initialMayBeSvg, initialDepthBumped)
    flushHtml()
    return stmts.join('\n')
  }

  transformComponentRenderFn(
    renderFn: ArrowFunctionExpression | OxcFunction,
    outerFn?: OxcFunction | ArrowFunctionExpression,
  ): boolean {
    let body = renderFn.body
    if (!body) return false
    let prevLocals = this.renderLocals
    let prevShadowed = this.shadowedNames
    let locals =
      body.type === 'BlockStatement' ? collectDeclaredNames(body.body) : new Set<string>()
    this.renderLocals = locals
    let shadowed = new Set(prevShadowed)
    for (let name of locals) shadowed.add(name)
    if (outerFn) {
      for (let param of outerFn.params) addPatternNames(param, shadowed)
      if (outerFn.body?.type === 'BlockStatement') {
        for (let name of collectDeclaredNames(outerFn.body.body)) shadowed.add(name)
      }
    }
    this.shadowedNames = shadowed

    let prevBlockId = this.nextBlockId
    let prevHoistedLen = this.hoistedDecls.length
    let prevRuntime = new Set(this.usedRuntime)
    let prevInlinedCss = new Set(this.inlinedCssBindings)
    let rollback = () => {
      this.nextBlockId = prevBlockId
      this.hoistedDecls.length = prevHoistedLen
      this.usedRuntime = prevRuntime
      this.usesVdomFallback = true
      this.inlinedCssBindings = prevInlinedCss
      return false
    }

    try {
      let isServer = this.target === 'server'
      let wrapName = isServer ? '_ssrCompiled' : '_compiled'
      let params = isServer ? `(${this.c}, ${this.o})` : `(${this.s})`
      let fallbackArg = this.includeFallback ? `, ${this.slice(renderFn)}` : ''
      let compileExpr = (e: Expression) =>
        isServer ? this.compileSsrRenderExpression(e) : this.compileRenderExpression(e, this.s)
      let hasCompiledWork = (code: string) =>
        isServer
          ? code.includes(`${this.o}.html +=`) ||
            code.includes(`${this.p}ssrComp(`) ||
            code.includes(`${this.p}ssrCssPick(`)
          : this.nextBlockId > prevBlockId ||
            code.includes(`${this.p}comp(`) ||
            code.includes(`${this.p}empty(`)

      if (body.type !== 'BlockStatement') {
        if (!containsJsx(body)) return false
        let compiled = compileExpr(body)
        if (!hasCompiledWork(compiled)) return rollback()
        this.edits.push([
          renderFn.start,
          renderFn.end,
          `${this.use(wrapName)}(${params} => {\n${compiled}\n}${fallbackArg})`,
        ])
        return true
      }

      let returns: Array<Statement & { type: 'ReturnStatement' }> = []
      collectDirectReturns(body.body, returns)
      if (!returns.some((r) => r.argument && containsJsx(r.argument))) return false

      let anyWork = false
      let subEdits: TextEdit[] = returns.map((node) => {
        if (!node.argument) {
          return [
            node.start,
            node.end,
            isServer ? 'return' : `{ ${this.use('_empty')}(${this.s}); return }`,
          ]
        }
        let compiled = compileExpr(node.argument)
        if (hasCompiledWork(compiled)) anyWork = true
        return [node.start, node.end, `{ ${compiled}; return }`]
      })
      if (!anyWork) return rollback()
      let endsWithReturn =
        body.body.length > 0 && body.body[body.body.length - 1].type === 'ReturnStatement'
      let fallthroughEdit: TextEdit[] =
        !isServer && !endsWithReturn
          ? [[body.end - 1, body.end - 1, `\n${this.use('_empty')}(${this.s})\n`]]
          : []
      this.edits.push(
        [renderFn.start, body.start, `${this.use(wrapName)}(${params} => `],
        ...subEdits,
        ...fallthroughEdit,
        [body.end, renderFn.end, `${fallbackArg})`],
      )
      return true
    } finally {
      this.renderLocals = prevLocals
      this.shadowedNames = prevShadowed
    }
  }
}

/**
 * Compiles Remix component render functions in a TSX/JSX or transpiled JS module (including
 * `jsx`/`jsxs`/`jsxDEV` calls imported from the Remix automatic JSX runtime) into zero-VDOM
 * Slot-Blocks (client) or direct HTML writes (server).
 * Unrecognized or dynamic patterns seamlessly fall back to the standard JSX runtime.
 *
 * @param source Module source code to transform.
 * @param options Optional filename, target, runtime import, and source map settings.
 * @returns Transformed source code, whether any component was compiled, and an optional source map.
 */
export function compileRemixBlocks(source: string, options: CompileOptions = {}): CompileResult {
  let target = options.target ?? 'client'
  let filename = options.filename ?? 'module.tsx'
  let includeFallback = target === 'server'
  let lang: 'tsx' | 'jsx' | 'ts' | 'js' = filename.endsWith('.tsx')
    ? 'tsx'
    : filename.endsWith('.jsx')
      ? 'jsx'
      : /\.[cm]?ts$/.test(filename)
        ? 'ts'
        : /\.[cm]?js$/.test(filename)
          ? 'js'
          : 'tsx'
  let parsed = parseSync(filename, source, { lang, sourceType: 'module' })
  if (parsed.errors.length > 0) return { code: source, changed: false }

  let imports = collectRemixImports(parsed.program)
  let runtimeImport =
    options.runtimeImport ??
    `${imports.runtimePrefix}/${target === 'server' ? 'ssr-runtime' : 'block-runtime'}`
  if (imports.hasJsxRuntime) {
    lowerJsxRuntimeCalls(parsed.program, imports, source)
  }
  let staticCss = collectStaticCssBindings(parsed.program, imports, target === 'client')
  let prefix = pickCompilerPrefix(source)
  let compiler = new FileCompiler(source, imports, staticCss, prefix, target, includeFallback)

  let mixinSetupNames = new Set<string>()
  walkAst(parsed.program, (node) => {
    if (
      node.type === 'CallExpression' &&
      getRemixExport((node as CallExpression).callee, imports) === 'createMixin'
    ) {
      let arg = (node as CallExpression).arguments[0]
      if (arg?.type === 'Identifier') mixinSetupNames.add(arg.name)
    }
  })

  let compiledAny = false
  walkAst(parsed.program, (node, parent) => {
    if (node.type === 'CallExpression') {
      let call = node as unknown as CallExpression
      if (
        call.callee.type === 'MemberExpression' &&
        !call.callee.computed &&
        call.callee.property.type === 'Identifier' &&
        call.callee.property.name === 'registerComponentRenderForHmr'
      ) {
        let arg = call.arguments[4]
        if (arg && arg.type !== 'SpreadElement') {
          let renderArg = unwrapParens(arg)
          if (
            (renderArg.type === 'ArrowFunctionExpression' ||
              renderArg.type === 'FunctionExpression') &&
            !renderArg.async &&
            !(renderArg.type === 'FunctionExpression' && renderArg.generator) &&
            renderArg.params.length === 0 &&
            !compiler.edits.some(([s, e]) => s < e && renderArg.start >= s && renderArg.end <= e) &&
            compiler.transformComponentRenderFn(renderArg)
          ) {
            compiledAny = true
          }
        }
      }
      return
    }
    if (
      (node.type !== 'FunctionDeclaration' &&
        node.type !== 'FunctionExpression' &&
        node.type !== 'ArrowFunctionExpression') ||
      (parent?.type === 'CallExpression' &&
        getRemixExport((parent as CallExpression).callee, imports) === 'createMixin')
    ) {
      return
    }
    let fn = node as OxcFunction | ArrowFunctionExpression
    let varInitId =
      parent?.type === 'VariableDeclarator' &&
      (parent as { id?: { type?: string; name?: string } }).id?.type === 'Identifier'
        ? (parent as { id: { name: string } }).id.name
        : null
    if (
      (fn.type === 'FunctionDeclaration' && fn.id && mixinSetupNames.has(fn.id.name)) ||
      (varInitId !== null && mixinSetupNames.has(varInitId)) ||
      (fn.type !== 'ArrowFunctionExpression' && fn.generator) ||
      fn.params.length > 1 ||
      fn.async
    ) {
      return
    }
    let renderFn = findReturnedRenderFn(fn)
    if (
      renderFn &&
      !compiler.edits.some(([s, e]) => s < e && renderFn.start >= s && renderFn.end <= e) &&
      compiler.transformComponentRenderFn(renderFn, fn)
    ) {
      compiledAny = true
    }
  })

  if (!compiledAny) return { code: source, changed: false }

  if (target === 'client' && !includeFallback && compiler.inlinedCssBindings.size > 0) {
    pruneUnusedStaticCssDecls(
      parsed.program,
      staticCss,
      compiler.inlinedCssBindings,
      compiler.edits,
    )
  }

  let rootAliases: string[] = []
  let importedNames = Array.from(imports.bindings.values())
  if (
    target === 'client' &&
    !includeFallback &&
    !compiler.usesVdomFallback &&
    imports.namespaces.size === 0 &&
    !importedNames.some((n) => VDOM_ONLY_IMPORTS.has(n)) &&
    importedNames.includes('createRoot') &&
    !hasUncompiledNonRootJsx(parsed.program, compiler.edits)
  ) {
    for (let stmt of parsed.program.body) {
      if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') continue
      if (!REMIX_COMPONENT_SPECIFIERS.has(stmt.source.value)) continue
      if (stmt.specifiers.some((s) => s.type !== 'ImportSpecifier')) continue
      let remaining: string[] = []
      let removedAny = false
      for (let spec of stmt.specifiers) {
        if (spec.type === 'ImportSpecifier' && spec.importKind !== 'type') {
          let imported =
            spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value
          if (imported === 'createRoot') {
            removedAny = true
            rootAliases.push(`_createRoot as ${spec.local.name}`)
            continue
          }
        }
        remaining.push(source.slice(spec.start, spec.end))
      }
      if (removedAny) {
        compiler.edits.push([
          stmt.start,
          stmt.end,
          remaining.length > 0
            ? `import { ${remaining.join(', ')} } from ${source.slice(stmt.source.start, stmt.source.end)}`
            : '',
        ])
      }
    }
  }

  let insertPos = 0
  for (let stmt of parsed.program.body) {
    if (stmt.type === 'ImportDeclaration') insertPos = stmt.end
  }
  let runtimeSpecs = [
    ...Array.from(compiler.usedRuntime)
      .sort()
      .map((name) => (prefix === '_' ? name : `${name} as ${prefix}${name.slice(1)}`)),
    ...rootAliases,
  ]
  let header = `import { ${runtimeSpecs.join(', ')} } from ${JSON.stringify(runtimeImport)}\n`
  let hoisted = compiler.hoistedDecls.length > 0 ? `${compiler.hoistedDecls.join('\n')}\n` : ''
  let { code, map } = buildOutput(
    source,
    compiler.edits,
    header,
    insertPos,
    hoisted,
    filename,
    Boolean(options.sourceMap),
  )

  return map ? { code, changed: true, map } : { code, changed: true }
}

// -- AST Utilities --

function pickCompilerPrefix(source: string): string {
  if (!RESERVED_IDENT_RE.test(source)) return '_'
  let p = '_$'
  while (source.includes(p)) p += '$'
  return p
}

function collectRemixImports(program: Program): RemixImports {
  let bindings = new Map<string, string>()
  let namespaces = new Set<string>()
  let hasJsxRuntime = false
  let usesRemixPackage = false
  let usesScopedPackage = false

  for (let stmt of program.body) {
    if (stmt.type !== 'ImportDeclaration') continue
    let specVal = stmt.source.value
    if (specVal === 'remix/component' || specVal.startsWith('remix/component/')) {
      usesRemixPackage = true
    } else if (specVal === '@remix-run/component' || specVal.startsWith('@remix-run/component/')) {
      usesScopedPackage = true
    }
    if (stmt.importKind === 'type') continue
    let isJsx = REMIX_JSX_RUNTIME_SPECIFIERS.has(specVal)
    if (!isJsx && !REMIX_COMPONENT_SPECIFIERS.has(specVal)) continue
    if (isJsx) hasJsxRuntime = true
    for (let spec of stmt.specifiers) {
      if (spec.type === 'ImportNamespaceSpecifier') {
        namespaces.add(spec.local.name)
      } else if (spec.type === 'ImportSpecifier' && spec.importKind !== 'type') {
        let imported =
          spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value
        bindings.set(spec.local.name, imported)
      }
    }
  }

  return {
    bindings,
    namespaces,
    hasJsxRuntime,
    runtimePrefix:
      usesRemixPackage && !usesScopedPackage ? 'remix/component' : '@remix-run/component',
  }
}

function getRemixExport(
  node: Expression,
  imports: RemixImports,
  shadowed?: Set<string>,
): string | null {
  if (node.type === 'Identifier') {
    return shadowed?.has(node.name) ? null : (imports.bindings.get(node.name) ?? null)
  }
  if (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.object.type === 'Identifier' &&
    !shadowed?.has(node.object.name) &&
    imports.namespaces.has(node.object.name) &&
    node.property.type === 'Identifier'
  ) {
    return node.property.name
  }
  return null
}

function tryEvalStaticCssCall(
  node: Expression,
  imports: RemixImports,
  compact: boolean,
  shadowed?: Set<string>,
): StaticCssEntry | null {
  let u = unwrapParens(node)
  if (
    u.type !== 'CallExpression' ||
    getRemixExport(u.callee, imports, shadowed) !== 'css' ||
    u.arguments.length !== 1 ||
    u.arguments[0].type === 'SpreadElement'
  ) {
    return null
  }
  let staticObj = tryEvalStaticStyleObject(u.arguments[0])
  if (staticObj === null) return null
  let entry = processStyleClass(staticObj as CSSProps, new Map(), compact)
  return { selector: entry.selector, rule: entry.css }
}

function collectStaticCssBindings(
  program: Program,
  imports: RemixImports,
  compact: boolean,
): StaticCssBindings {
  let vars = new Map<string, StaticCssEntry[]>()
  let maps = new Map<string, Map<string, StaticCssEntry>>()
  if (imports.namespaces.size === 0 && !Array.from(imports.bindings.values()).includes('css')) {
    return { vars, maps }
  }

  let resolveInit = (expr: Expression): StaticCssEntry[] | null => {
    let u = unwrapParens(expr)
    let direct = tryEvalStaticCssCall(u, imports, compact)
    if (direct) return [direct]
    if (u.type === 'Identifier') return vars.get(u.name) ?? null
    if (u.type === 'ArrayExpression') {
      let out: StaticCssEntry[] = []
      for (let el of u.elements) {
        if (!el || el.type === 'SpreadElement') return null
        if (isFalsyLiteral(unwrapParens(el))) continue
        let resolved = resolveInit(el)
        if (!resolved) return null
        out.push(...resolved)
      }
      return out
    }
    return null
  }

  for (let stmt of program.body) {
    let decl =
      stmt.type === 'VariableDeclaration'
        ? stmt
        : stmt.type === 'ExportNamedDeclaration' && stmt.declaration?.type === 'VariableDeclaration'
          ? stmt.declaration
          : null
    if (!decl || decl.kind !== 'const') continue
    for (let d of decl.declarations) {
      if (d.id.type !== 'Identifier' || !d.init) continue
      let resolved = resolveInit(d.init)
      if (resolved) {
        vars.set(d.id.name, resolved)
        continue
      }
      let init = unwrapParens(d.init)
      if (init.type === 'ObjectExpression' && init.properties.length > 0) {
        let map = new Map<string, StaticCssEntry>()
        let allStatic = true
        for (let prop of init.properties) {
          if (prop.type !== 'Property' || prop.kind !== 'init' || prop.computed) {
            allStatic = false
            break
          }
          let key = getStaticKey(prop.key, prop.computed)
          let val = key !== null && key !== '__proto__' ? resolveInit(prop.value) : null
          if (key === null || key === '__proto__' || !val || val.length !== 1) {
            allStatic = false
            break
          }
          map.set(key, val[0])
        }
        if (allStatic) maps.set(d.id.name, map)
      }
    }
  }
  return { vars, maps }
}

function hasUncompiledNonRootJsx(program: Program, edits: TextEdit[]): boolean {
  let ranges = edits.filter(([s, e]) => s < e)
  return walkAst(program, (node, parent, key) => {
    if (node.type !== 'JSXElement' && node.type !== 'JSXFragment') return
    if (ranges.some(([s, e]) => node.start >= s && node.end <= e)) return
    if (node.type === 'JSXElement' && parent?.type === 'CallExpression' && key === 'arguments') {
      let callee = (parent as unknown as CallExpression).callee
      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'render'
      ) {
        let info = getJsxTagInfo(node as unknown as JSXElement)
        if (info?.isComponent) return
      }
    }
    return true
  })
}

function isFalsyLiteral(node: Expression): boolean {
  return (
    (node.type === 'Identifier' && node.name === 'undefined') ||
    (node.type === 'Literal' &&
      (node.value === null || node.value === false || node.value === '')) ||
    (node.type === 'UnaryExpression' && node.operator === 'void')
  )
}

function isStaticMemberChain(node: Expression): boolean {
  if (node.type === 'Identifier') return true
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier' &&
    isStaticMemberChain(node.object)
  )
}

function lowerJsxRuntimeCalls(node: unknown, imports: RemixImports, source: string): unknown {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) node[i] = lowerJsxRuntimeCalls(node[i], imports, source)
    return node
  }
  let n = node as Node & Record<string, unknown>
  for (let key in n) {
    if (key === 'type' || key === 'start' || key === 'end') continue
    let val = n[key]
    if (val && typeof val === 'object') n[key] = lowerJsxRuntimeCalls(val, imports, source)
  }
  if (n.type !== 'CallExpression') return n

  let call = n as unknown as CallExpression
  let { callee, arguments: args } = call
  let calleeExp = getRemixExport(callee, imports)
  if (!calleeExp || !JSX_RUNTIME_FNS.has(calleeExp) || args.length < 2) return n
  let [rawTag, rawProps, rawKey] = args
  if (
    rawTag.type === 'SpreadElement' ||
    rawProps.type === 'SpreadElement' ||
    rawKey?.type === 'SpreadElement'
  ) {
    return n
  }

  let propsArg = unwrapParens(rawProps)
  if (propsArg.type !== 'ObjectExpression') return n
  let keyArg =
    rawKey &&
    !(rawKey.type === 'Identifier' && rawKey.name === 'undefined') &&
    !(rawKey.type === 'UnaryExpression' && rawKey.operator === 'void')
      ? rawKey
      : null

  let tagArg = unwrapParens(rawTag)
  let isFragment = getRemixExport(tagArg, imports) === 'Fragment'
  if (isFragment && keyArg) return n

  let isHost =
    tagArg.type === 'Literal' && typeof tagArg.value === 'string' && HOST_TAG_RE.test(tagArg.value)
  let isComp = !isFragment && !isHost && isStaticMemberChain(tagArg)
  if (!isFragment && !isHost && !isComp) return n

  let idNode = (name: string, span: { start: number; end: number }) => ({
    type: 'JSXIdentifier',
    name,
    start: span.start,
    end: span.end,
  })
  let attrVal = (e: Expression) =>
    e.type === 'Literal' && typeof e.value === 'string'
      ? e
      : { type: 'JSXExpressionContainer', expression: e, start: e.start, end: e.end }

  let attrs: unknown[] = []
  let childrenProp: Expression | null = null
  let sawChildren = false

  for (let prop of propsArg.properties) {
    if (prop.type === 'SpreadElement') {
      if (sawChildren) return n
      attrs.push({
        type: 'JSXSpreadAttribute',
        argument: prop.argument,
        start: prop.start,
        end: prop.end,
      })
      continue
    }
    if (prop.kind !== 'init' || prop.computed) return n
    let keyName = getStaticKey(prop.key, prop.computed)
    if (keyName === null) return n
    if (keyName === 'children') {
      if (sawChildren) return n
      sawChildren = true
      childrenProp = prop.value
      continue
    }
    let colon = keyName.indexOf(':')
    let name =
      colon > 0
        ? {
            type: 'JSXNamespacedName',
            namespace: idNode(keyName.slice(0, colon), prop.key),
            name: idNode(keyName.slice(colon + 1), prop.key),
            start: prop.key.start,
            end: prop.key.end,
          }
        : idNode(keyName, prop.key)
    attrs.push({
      type: 'JSXAttribute',
      name,
      value: attrVal(prop.value),
      start: prop.start,
      end: prop.end,
    })
  }
  if (keyArg) {
    attrs.push({
      type: 'JSXAttribute',
      name: idNode('key', keyArg),
      value: attrVal(keyArg),
      start: keyArg.start,
      end: keyArg.end,
    })
  }

  let exprToChild = (e: Expression): unknown => {
    let t = (e as unknown as { type: string }).type
    if (t === 'JSXElement' || t === 'JSXFragment') return e
    if (
      e.type === 'Literal' &&
      typeof e.value === 'string' &&
      !e.value.includes('\n') &&
      !e.value.includes('\r')
    ) {
      return { type: 'JSXText', value: e.value, raw: e.raw ?? '', start: e.start, end: e.end }
    }
    return { type: 'JSXExpressionContainer', expression: e, start: e.start, end: e.end }
  }

  let children =
    childrenProp === null
      ? []
      : childrenProp.type === 'ArrayExpression' &&
          (!isComp || childrenProp.elements.length >= 2) &&
          !childrenProp.elements.some((el) => !el || el.type === 'SpreadElement')
        ? (childrenProp.elements as Expression[]).map(exprToChild)
        : [exprToChild(childrenProp)]

  if (isFragment) {
    if (attrs.length > 0) return n
    return {
      type: 'JSXFragment',
      openingFragment: { type: 'JSXOpeningFragment', start: call.start, end: call.start },
      closingFragment: { type: 'JSXClosingFragment', start: call.end, end: call.end },
      children,
      start: call.start,
      end: call.end,
    }
  }

  let tagNameNode = idNode(
    isHost ? (tagArg as { value: string }).value : source.slice(tagArg.start, tagArg.end),
    tagArg,
  ) as unknown as Node
  ;(isComp ? syntheticComponentTags : syntheticHostTags).add(tagNameNode)
  return {
    type: 'JSXElement',
    openingElement: {
      type: 'JSXOpeningElement',
      name: tagNameNode,
      attributes: attrs,
      selfClosing: children.length === 0,
      start: call.start,
      end: call.end,
    },
    closingElement: null,
    children,
    start: call.start,
    end: call.end,
  }
}

function findReturnedRenderFn(
  outer: OxcFunction | ArrowFunctionExpression,
): ArrowFunctionExpression | OxcFunction | null {
  let body = outer.body
  if (!body) return null
  let isRender = (n: Expression): n is ArrowFunctionExpression | OxcFunction =>
    (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') &&
    !n.async &&
    !(n.type === 'FunctionExpression' && n.generator) &&
    n.params.length === 0
  if (body.type !== 'BlockStatement') {
    let expr = unwrapParens(body)
    return isRender(expr) ? expr : null
  }
  let returns: Array<Statement & { type: 'ReturnStatement' }> = []
  collectDirectReturns(body.body, returns)
  if (returns.length !== 1 || !returns[0].argument) return null
  let unwrapped = unwrapParens(returns[0].argument)
  return isRender(unwrapped) ? unwrapped : null
}

function collectDirectReturns(
  stmts: Statement[],
  out: Array<Statement & { type: 'ReturnStatement' }>,
): void {
  for (let stmt of stmts) {
    if (stmt.type === 'ReturnStatement') out.push(stmt)
    else if (stmt.type === 'BlockStatement') collectDirectReturns(stmt.body, out)
    else if (stmt.type === 'IfStatement') {
      collectDirectReturns([stmt.consequent], out)
      if (stmt.alternate) collectDirectReturns([stmt.alternate], out)
    } else if (stmt.type === 'SwitchStatement') {
      for (let c of stmt.cases) collectDirectReturns(c.consequent, out)
    } else if (stmt.type === 'TryStatement') {
      collectDirectReturns(stmt.block.body, out)
      if (stmt.handler) collectDirectReturns(stmt.handler.body.body, out)
      if (stmt.finalizer) collectDirectReturns(stmt.finalizer.body, out)
    } else if (
      stmt.type === 'ForStatement' ||
      stmt.type === 'ForInStatement' ||
      stmt.type === 'ForOfStatement' ||
      stmt.type === 'WhileStatement' ||
      stmt.type === 'DoWhileStatement' ||
      stmt.type === 'LabeledStatement'
    ) {
      collectDirectReturns([stmt.body], out)
    }
  }
}

function walkAst(
  node: unknown,
  visit: (
    node: Node & Record<string, unknown>,
    parent: (Node & Record<string, unknown>) | null,
    key: string,
  ) => boolean | void,
  parent: (Node & Record<string, unknown>) | null = null,
  parentKey = '',
): boolean {
  if (!node || typeof node !== 'object') return false
  if (Array.isArray(node)) {
    for (let item of node) if (walkAst(item, visit, parent, parentKey)) return true
    return false
  }
  let n = node as Node & Record<string, unknown>
  if (typeof n.type === 'string' && visit(n, parent, parentKey) === true) return true
  for (let key in n) {
    if (key === 'type' || key === 'start' || key === 'end') continue
    let val = n[key]
    if (val && typeof val === 'object' && walkAst(val, visit, n, key)) return true
  }
  return false
}

function addPatternNames(pat: unknown, names: Set<string>): void {
  if (!pat || typeof pat !== 'object') return
  let p = pat as Node & Record<string, unknown>
  if (p.type === 'Identifier' && typeof p.name === 'string') names.add(p.name)
  else if (p.type === 'ObjectPattern' && Array.isArray(p.properties)) {
    for (let prop of p.properties) {
      let pr = prop as unknown as Record<string, unknown>
      addPatternNames(pr.type === 'RestElement' ? pr.argument : pr.value, names)
    }
  } else if (p.type === 'ArrayPattern' && Array.isArray(p.elements)) {
    for (let el of p.elements) addPatternNames(el, names)
  } else if (p.type === 'AssignmentPattern') addPatternNames(p.left, names)
  else if (p.type === 'RestElement') addPatternNames(p.argument, names)
}

function collectDeclaredNames(stmts: Statement[], names = new Set<string>()): Set<string> {
  for (let stmt of stmts) {
    if (stmt.type === 'VariableDeclaration') {
      for (let decl of stmt.declarations) addPatternNames(decl.id, names)
    } else if (
      (stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') &&
      stmt.id
    ) {
      names.add(stmt.id.name)
    } else if (stmt.type === 'BlockStatement') {
      collectDeclaredNames(stmt.body, names)
    } else if (stmt.type === 'IfStatement') {
      collectDeclaredNames([stmt.consequent], names)
      if (stmt.alternate) collectDeclaredNames([stmt.alternate], names)
    } else if (stmt.type === 'SwitchStatement') {
      for (let c of stmt.cases) collectDeclaredNames(c.consequent, names)
    } else if (stmt.type === 'TryStatement') {
      collectDeclaredNames(stmt.block.body, names)
      if (stmt.handler) {
        if (stmt.handler.param) addPatternNames(stmt.handler.param, names)
        collectDeclaredNames(stmt.handler.body.body, names)
      }
      if (stmt.finalizer) collectDeclaredNames(stmt.finalizer.body, names)
    } else if (stmt.type === 'ForStatement') {
      if (stmt.init?.type === 'VariableDeclaration') {
        for (let decl of stmt.init.declarations) addPatternNames(decl.id, names)
      }
      collectDeclaredNames([stmt.body], names)
    } else if (stmt.type === 'ForInStatement' || stmt.type === 'ForOfStatement') {
      if (stmt.left.type === 'VariableDeclaration') {
        for (let decl of stmt.left.declarations) addPatternNames(decl.id, names)
      }
      collectDeclaredNames([stmt.body], names)
    } else if (
      stmt.type === 'WhileStatement' ||
      stmt.type === 'DoWhileStatement' ||
      stmt.type === 'LabeledStatement'
    ) {
      collectDeclaredNames([stmt.body], names)
    }
  }
  return names
}

function isNonValueIdentifier(
  parent: (Node & Record<string, unknown>) | null,
  key: string,
): boolean {
  if (!parent) return false
  if (parent.type === 'MemberExpression' && key === 'property' && !parent.computed) return true
  if (parent.type === 'Property' && key === 'key' && !parent.computed && !parent.shorthand)
    return true
  if (parent.type === 'ImportSpecifier' && key === 'imported') return true
  if (parent.type === 'ExportSpecifier' && key === 'exported') return true
  return false
}

function pruneUnusedStaticCssDecls(
  program: Program,
  staticCss: StaticCssBindings,
  inlined: Set<string>,
  edits: TextEdit[],
): void {
  let decls = new Map<string, { stmt: Statement; init: Expression }>()
  for (let stmt of program.body) {
    if (
      stmt.type !== 'VariableDeclaration' ||
      stmt.kind !== 'const' ||
      stmt.declarations.length !== 1
    )
      continue
    let d = stmt.declarations[0]
    if (d.id.type !== 'Identifier' || !d.init) continue
    if (staticCss.vars.has(d.id.name) || staticCss.maps.has(d.id.name)) {
      decls.set(d.id.name, { stmt, init: d.init })
    }
  }
  if (decls.size === 0) return

  let removable = new Set<string>()
  let queue = Array.from(inlined)
  while (queue.length > 0) {
    let name = queue.pop()!
    if (removable.has(name) || !decls.has(name)) continue
    removable.add(name)
    walkAst(decls.get(name)!.init, (n, parent, key) => {
      if (
        n.type === 'Identifier' &&
        typeof n.name === 'string' &&
        decls.has(n.name) &&
        !removable.has(n.name) &&
        !isNonValueIdentifier(parent, key)
      ) {
        queue.push(n.name)
      }
    })
  }
  if (removable.size === 0) return

  let editRanges = edits.map(([s, e]) => [s, e] as const)
  for (let name of Array.from(removable)) {
    let esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    let re = new RegExp(`(?<![A-Za-z0-9_$])${esc}(?![A-Za-z0-9_$])`)
    if (edits.some(([, , rep]) => re.test(rep))) removable.delete(name)
  }

  let changed = true
  while (changed && removable.size > 0) {
    changed = false
    let removableStmts = new Set<Statement>()
    for (let name of removable) removableStmts.add(decls.get(name)!.stmt)
    for (let stmt of program.body) {
      if (removableStmts.has(stmt)) continue
      walkAst(stmt, (n, parent, key) => {
        if (n.type !== 'Identifier' || typeof n.name !== 'string' || !removable.has(n.name)) return
        if (isNonValueIdentifier(parent, key)) return
        if (editRanges.some(([es, ee]) => n.start >= es && n.end <= ee)) return
        removable.delete(n.name)
        changed = true
      })
    }
  }

  for (let name of removable) {
    let { stmt } = decls.get(name)!
    edits.push([stmt.start, stmt.end, ''])
  }
}

function referencesAnyIdentifier(node: unknown, names: Set<string>): boolean {
  if (names.size === 0) return false
  return walkAst(node, (n, parent, key) => {
    if (n.type !== 'Identifier' || typeof n.name !== 'string' || !names.has(n.name)) return
    if (isNonValueIdentifier(parent, key)) return
    return true
  })
}

const containsJsx = (node: unknown) =>
  walkAst(node, (n) => n.type === 'JSXElement' || n.type === 'JSXFragment')

function unwrapParens(expr: Expression): Expression {
  let cur = expr
  while (cur.type === 'ParenthesizedExpression') cur = cur.expression
  return cur
}

function getJsxMemberName(node: Node): string | null {
  if (node.type === 'JSXIdentifier') return node.name
  if (node.type === 'JSXMemberExpression') {
    let obj = getJsxMemberName(node.object)
    return obj ? `${obj}.${node.property.name}` : null
  }
  return null
}

function getJsxTagInfo(el: JSXElement): { name: string; isComponent: boolean } | null {
  let nameNode = el.openingElement.name
  if (nameNode.type === 'JSXMemberExpression') {
    let name = getJsxMemberName(nameNode)
    return name ? { name, isComponent: true } : null
  }
  if (nameNode.type !== 'JSXIdentifier') return null
  let name = nameNode.name
  if (syntheticComponentTags.has(nameNode)) return { name, isComponent: true }
  if (syntheticHostTags.has(nameNode)) return { name, isComponent: false }
  let first = name.charCodeAt(0)
  return { name, isComponent: (first >= 65 && first <= 90) || name === '_' || name === '$' }
}

function getJsxAttrName(attr: JSXAttribute): string | null {
  if (attr.name.type === 'JSXIdentifier') return attr.name.name
  if (attr.name.type === 'JSXNamespacedName') {
    return `${attr.name.namespace.name}:${attr.name.name.name}`
  }
  return null
}

function getStaticKey(key: Expression | Node, computed: boolean): string | null {
  if (!computed && key.type === 'Identifier') return key.name
  if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number')) {
    return String(key.value)
  }
  return null
}

function mayConflictCssProp(a: string, b: string): boolean {
  if (a === b || a === 'all' || b === 'all') return true
  if (a.startsWith(`${b}-`) || b.startsWith(`${a}-`)) return true
  return (
    (a === 'gap' && (b === 'row-gap' || b === 'column-gap')) ||
    (b === 'gap' && (a === 'row-gap' || a === 'column-gap')) ||
    (a === 'inset' && /^(?:top|right|bottom|left)$/.test(b)) ||
    (b === 'inset' && /^(?:top|right|bottom|left)$/.test(a))
  )
}

const NOT_STATIC = Symbol('NOT_STATIC')

function tryEvalStaticPrimitive(
  node: Node,
): string | number | boolean | null | undefined | typeof NOT_STATIC {
  if (node.type === 'Literal') {
    let v = node.value
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
      return v
    }
  }
  if (node.type === 'Identifier' && node.name === 'undefined') return undefined
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    node.argument.type === 'Literal' &&
    typeof node.argument.value === 'number'
  ) {
    return -node.argument.value
  }
  if (
    node.type === 'TemplateLiteral' &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw
  }
  return NOT_STATIC
}

function tryEvalStaticStyleObject(node: Node): Record<string, unknown> | null {
  if (node.type !== 'ObjectExpression') return null
  let out: Record<string, unknown> = {}
  for (let prop of node.properties) {
    if (prop.type !== 'Property' || prop.kind !== 'init' || prop.method) return null
    let key = getStaticKey(prop.key, prop.computed)
    if (key === null) return null
    let prim = tryEvalStaticPrimitive(prop.value)
    if (prim !== NOT_STATIC) out[key] = prim
    else {
      let nested = tryEvalStaticStyleObject(prop.value)
      if (nested === null) return null
      out[key] = nested
    }
  }
  return out
}

function isLikelyTextExpression(expr: Expression): boolean {
  let e = unwrapParens(expr)
  return (
    e.type === 'TemplateLiteral' ||
    (e.type === 'Literal' &&
      (typeof e.value === 'string' ||
        typeof e.value === 'number' ||
        typeof e.value === 'bigint')) ||
    (e.type === 'BinaryExpression' && TEXT_BINARY_OPS.has(e.operator)) ||
    (e.type === 'CallExpression' &&
      e.callee.type === 'MemberExpression' &&
      !e.callee.computed &&
      e.callee.property.type === 'Identifier' &&
      STRING_METHODS.has(e.callee.property.name))
  )
}

const filterSignificantChildren = (children: JSXChild[]) =>
  children.filter((child) =>
    child.type === 'JSXText'
      ? cleanJsxText(child.value) !== ''
      : child.type !== 'JSXExpressionContainer' || child.expression.type !== 'JSXEmptyExpression',
  )

function cleanJsxText(raw: string): string {
  if (!raw.includes('\n') && !raw.includes('\r')) return raw
  let lines = raw.split(/\r\n|\n|\r/)
  let lastNonEmpty = 0
  for (let i = 0; i < lines.length; i++) if (/[^ \t]/.test(lines[i])) lastNonEmpty = i
  let out = ''
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/\t/g, ' ')
    if (i !== 0) line = line.replace(/^ +/, '')
    if (i !== lines.length - 1) line = line.replace(/ +$/, '')
    if (line) out += i !== lastNonEmpty ? `${line} ` : line
  }
  return out
}

const escapeHtmlText = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttr = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
const escapeTemplateLiteral = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
const isIdent = (k: string) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)
const formatPropKey = (k: string) => (isIdent(k) ? k : JSON.stringify(k))
const formatPropAccess = (k: string) => (isIdent(k) ? `.${k}` : `[${JSON.stringify(k)}]`)

function buildOutput(
  source: string,
  edits: TextEdit[],
  header: string,
  insertPos: number,
  hoisted: string,
  filename: string,
  includeMap: boolean,
): { code: string; map?: SourceMap } {
  let ms = new MagicString(source)
  let shebangEnd = 0
  if (source.startsWith('#!')) {
    let nl = source.indexOf('\n')
    shebangEnd = nl === -1 ? source.length : nl + 1
  }
  if (insertPos === 0) {
    if (shebangEnd > 0) ms.appendLeft(shebangEnd, `${header}\n${hoisted}`)
    else ms.prepend(`${header}\n${hoisted}`)
  } else {
    if (shebangEnd > 0) ms.appendLeft(shebangEnd, header)
    else ms.prepend(header)
    ms.appendRight(insertPos, `\n${hoisted}`)
  }
  let pos = 0
  for (let [start, end, rep] of [...edits].sort((a, b) => a[0] - b[0])) {
    if (start < pos) continue
    if (start === end) {
      if (rep) ms.appendLeft(start, rep)
    } else if (rep) {
      ms.overwrite(start, end, rep)
    } else {
      ms.remove(start, end)
    }
    pos = end
  }
  let code = ms.toString()
  if (!includeMap) return { code }
  let raw = ms.generateMap({ file: filename, source: filename, includeContent: true })
  return {
    code,
    map: {
      version: 3,
      file: filename,
      sourceRoot: '',
      sources: raw.sources,
      sourcesContent: [source],
      names: raw.names,
      mappings: raw.mappings,
    },
  }
}
