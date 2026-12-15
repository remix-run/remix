import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { transformSync } from 'oxc-transform'
import { isCommonJS, mayContainCommonJSModuleGlobals } from './cjs-check.ts'

function compile(source: string, loader: 'js' | 'ts' | 'tsx' = 'js'): string {
  let result = transformSync(`test.${loader}`, source, { lang: loader, sourceType: 'module' })

  return result.code.trim()
}

describe('mayContainCommonJSModuleGlobals', () => {
  it('skips comments that only mention require, module, and exports as words', () => {
    let source = `
      // require module exports
      /* exports module require */
    `
    assert.equal(mayContainCommonJSModuleGlobals(source), false)
  })

  it('skips function and variable names that only contain those words', () => {
    let source = `
      function requireFactory() {}
      let moduleCount = 1
      let exportsValue = 2
    `
    assert.equal(mayContainCommonJSModuleGlobals(source), false)
  })

  it('detects require calls, member access, and bracket access with varying whitespace', () => {
    assert.equal(mayContainCommonJSModuleGlobals('let fs = require     ("node:fs")'), true)
    assert.equal(mayContainCommonJSModuleGlobals('let x = require   .   resolve("pkg")'), true)
    assert.equal(mayContainCommonJSModuleGlobals('let x = require["resolve"]("pkg")'), true)
  })

  it('detects module.exports and exports access with varying whitespace and quote types', () => {
    assert.equal(mayContainCommonJSModuleGlobals('module   .   exports = {}'), true)
    assert.equal(mayContainCommonJSModuleGlobals('module["exports"] = {}'), true)
    assert.equal(mayContainCommonJSModuleGlobals("module['exports'] = {}"), true)
    assert.equal(mayContainCommonJSModuleGlobals('module[`exports`] = {}'), true)
    assert.equal(mayContainCommonJSModuleGlobals('exports    = {}'), true)
    assert.equal(mayContainCommonJSModuleGlobals('exports   .   foo = 1'), true)
    assert.equal(mayContainCommonJSModuleGlobals('exports   ["foo"] = 1'), true)
    assert.equal(mayContainCommonJSModuleGlobals('exports   [`foo`] = 1'), true)
  })
})

describe('isCommonJS', () => {
  describe('module globals', () => {
    it('detects module.exports assignment, member access, and bracket notation', () => {
      assert.equal(isCommonJS(compile('module.exports = { foo: 1 }')), true)
      assert.equal(isCommonJS(compile('module.exports.foo = function() {}')), true)
      assert.equal(isCommonJS(compile('module["exports"] = { foo: 1 }')), true)
      assert.equal(isCommonJS(compile("module['exports'] = { foo: 1 }")), true)
      assert.equal(isCommonJS(compile('module[`exports`] = { foo: 1 }')), true)
    })

    it('detects exports assignment and property access with dot and bracket notation', () => {
      assert.equal(isCommonJS(compile('exports        = { foo: 1 }')), true)
      assert.equal(isCommonJS(compile('exports.foo = 42')), true)
      assert.equal(isCommonJS(compile('exports["foo"] = 42')), true)
      assert.equal(isCommonJS(compile("exports['foo'] = 42")), true)
      assert.equal(isCommonJS(compile('exports[`foo`] = 42')), true)
    })

    it('detects require calls and member access with varying whitespace', () => {
      assert.equal(isCommonJS(compile('let fs = require     ("node:fs")')), true)
      assert.equal(isCommonJS(compile('let x = require   .   resolve("pkg")')), true)
      assert.equal(isCommonJS(compile('let x = require["resolve"]("pkg")')), true)
    })
  })

  describe('scope awareness', () => {
    it('does not flag shadowed require, module, or exports bindings', () => {
      assert.equal(isCommonJS(compile('function load(require) { return require("pkg") }')), false)
      assert.equal(isCommonJS(compile('let module = {}; module.exports = { foo: 1 }')), false)
      assert.equal(isCommonJS(compile('let exports = {}; exports.foo = 1; exports = {}')), false)
    })
  })

  describe('compiled output behavior', () => {
    it('flags CommonJS even when ESM syntax is also present', () => {
      let source = compile('import fs from "node:fs"\nlet x = require("pkg")')
      assert.equal(isCommonJS(source), true)
    })

    it('does not flag suspicious text in strings and comments', () => {
      let source = compile(`
        let a = "require('pkg')"
        let b = 'module.exports = {}'
        let c = \`exports.foo = 1\`
        // require.resolve('pkg')
        /* module["exports"] = {} */
        export { a, b, c }
      `)
      assert.equal(isCommonJS(source), false)
    })

    it('does not flag valid ESM output', () => {
      let source = compile('export function foo() { return 1 }')
      assert.equal(isCommonJS(source), false)
    })

    it('does not flag transformed TypeScript without CommonJS globals', () => {
      let source = compile(
        'import type { Foo } from "./foo.ts"\nexport function bar(value: Foo): Foo { return value }',
        'ts',
      )
      assert.equal(isCommonJS(source), false)
    })

    it('does not flag transformed TSX without CommonJS globals', () => {
      let source = compile('export function Button() { return <button>Hello</button> }', 'tsx')
      assert.equal(isCommonJS(source), false)
    })
  })
})
