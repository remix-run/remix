import { spawn } from 'node:child_process'
import * as assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import * as process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { transformModule } from './lib/transform.ts'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const REMIX_PACKAGE_PATH = path.join(ROOT_DIR, 'packages', 'remix')
const NODE_TSX_PACKAGE_PATH = path.join(ROOT_DIR, 'packages', 'node-tsx')
const CLASSIC_JSX_RUNTIME = [
  'globalThis.jsxRuntime = {',
  '  createElement(type, props, ...children) {',
  '    return {',
  '      type,',
  '      props: {',
  '        ...(props ?? {}),',
  '        children: children.length <= 1 ? children[0] : children,',
  '      },',
  '    }',
  '  },',
  '}',
].join('\n')

let buildNodeTsxPromise: Promise<void> | undefined

describe('transformModule', () => {
  it('rejects invalid jsx tsconfig option values', async () => {
    await withProject(async (projectPath) => {
      await writeProjectFile(
        projectPath,
        'tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            jsx: 'react-jsx',
            jsxImportSource: ['jsx-package'],
            jsxFactory: null,
            jsxFragmentFactory: 123,
          },
        }),
      )
      let filePath = path.join(projectPath, 'server.tsx')

      assert.throws(
        () => transformModule(filePath, 'let element = <div>Hello</div>\n'),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.equal(
            error.message,
            [
              `Invalid tsconfig compilerOptions for ${filePath}.`,
              'remix/node-tsx only supports string values for JSX transform options.',
              '- compilerOptions.jsxFactory: Expected string, received null',
              '- compilerOptions.jsxFragmentFactory: Expected string, received number',
              '- compilerOptions.jsxImportSource: Expected string, received array',
            ].join('\n'),
          )
          return true
        },
      )
    })
  })

  it('rejects preserve and react-native jsx modes', async () => {
    await withProject(async (projectPath) => {
      await writeProjectFile(
        projectPath,
        'preserve/tsconfig.json',
        JSON.stringify({ compilerOptions: { jsx: 'preserve' } }),
      )
      await writeProjectFile(
        projectPath,
        'native/tsconfig.json',
        JSON.stringify({ compilerOptions: { jsx: 'react-native' } }),
      )

      let preserveFile = path.join(projectPath, 'preserve/server.tsx')
      let nativeFile = path.join(projectPath, 'native/server.tsx')

      assert.throws(
        () => transformModule(preserveFile, 'let element = <div>Hello</div>\n'),
        new Error(
          `Unsupported tsconfig compilerOptions.jsx = "preserve" for ${preserveFile}. ` +
            'remix/node-tsx must compile JSX to runnable JavaScript.',
        ),
      )
      assert.throws(
        () => transformModule(nativeFile, 'let element = <div>Hello</div>\n'),
        new Error(
          `Unsupported tsconfig compilerOptions.jsx = "react-native" for ${nativeFile}. ` +
            'remix/node-tsx must compile JSX to runnable JavaScript.',
        ),
      )
    })
  })
})

describe('node-tsx', { concurrency: true }, () => {
  it('runs ts entrypoints that import tsx and jsx modules through remix/node-tsx', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'server.ts',
        [
          "import { renderTsx } from './view.tsx'",
          "import { renderJsx } from './widget.jsx'",
          'console.log(JSON.stringify([renderTsx(), renderJsx()]))',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'view.tsx',
        ['export function renderTsx() {', '  return <div>Hello</div>', '}', ''].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'widget.jsx',
        ['export function renderJsx() {', '  return <span>World</span>', '}', ''].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.ts'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), [
        { props: { children: 'Hello' }, type: 'div' },
        { props: { children: 'World' }, type: 'span' },
      ])
    })
  })

  it('runs tsx and jsx entrypoints through remix/node-tsx', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'server.tsx',
        ['let element = <div>TSX</div>', 'console.log(JSON.stringify(element))', ''].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'server.jsx',
        ['let element = <main>JSX</main>', 'console.log(JSON.stringify(element))', ''].join('\n'),
      )

      let [tsxResult, jsxResult] = await Promise.all([
        runNode(['--import', 'remix/node-tsx', './server.tsx'], projectPath),
        runNode(['--import', 'remix/node-tsx', './server.jsx'], projectPath),
      ])

      assert.equal(tsxResult.exitCode, 0, tsxResult.stderr)
      assert.equal(tsxResult.stderr, '')
      assert.deepEqual(JSON.parse(tsxResult.stdout.trim()), {
        props: { children: 'TSX' },
        type: 'div',
      })

      assert.equal(jsxResult.exitCode, 0, jsxResult.stderr)
      assert.equal(jsxResult.stderr, '')
      assert.deepEqual(JSON.parse(jsxResult.stdout.trim()), {
        props: { children: 'JSX' },
        type: 'main',
      })
    })
  })

  it('reports syntax errors in tsx files', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'server.tsx',
        ['let element = <div>Hello</span>', 'console.log(JSON.stringify(element))', ''].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.tsx'], projectPath)

      assert.notEqual(result.exitCode, 0)
      assert.equal(
        normalizeNodeError(result.stderr, projectPath),
        [
          'node:internal/modules/run_main:<line>',
          '    triggerUncaughtException(',
          '    ^',
          '',
          '[',
          "  x Expected corresponding JSX closing tag for 'div'.",
          '   ,-[<project>/server.tsx:1:27]',
          ' 1 | let element = <div>Hello</span>',
          '   :                ^|^        ^^|^',
          '   :                 |           `-- Expected `</div>`',
          '   :                 `-- Opened here',
          ' 2 | console.log(JSON.stringify(element))',
          '   `----',
          '',
          "SyntaxError: Expected corresponding JSX closing tag for 'div'.]",
          '',
          'Node.js <version>',
          '',
        ].join('\n'),
      )
    })
  })

  it('maps errors in transformed modules back to the original source', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'server.ts',
        ["import { render } from './view.tsx'", 'render()', ''].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'view.tsx',
        [
          'export function render() {',
          '  let element = <div>Hello</div>',
          '  throw new Error(`render failed for ${element.type}`)',
          '}',
          '',
        ].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.ts'], projectPath)

      assert.notEqual(result.exitCode, 0)
      assert.match(result.stderr, /render failed for div/)
      assert.match(result.stderr, /view\.tsx:3:\d+/)
    })
  })

  it('runs TypeScript files with transform-only syntax through remix/node-tsx', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeProjectFile(
        projectPath,
        'server.ts',
        [
          'enum Status {',
          '  Ready = "ready",',
          '}',
          '',
          'namespace Labels {',
          '  export const status = "status"',
          '}',
          '',
          'class Message {',
          '  constructor(public text: string) {}',
          '}',
          '',
          'let message = new Message(Status.Ready)',
          'console.log(JSON.stringify({ [Labels.status]: message.text }))',
          '',
        ].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.ts'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), { status: 'ready' })
    })
  })

  it('detects module syntax and defaults to CommonJS in TypeScript files outside packages', async () => {
    await withPackageLessProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeProjectFile(
        projectPath,
        'esm.ts',
        [
          'enum Status {',
          '  Ready = "ready",',
          '}',
          '',
          'export const status = Status.Ready',
          'console.log(status)',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'cjs.ts',
        [
          'namespace Labels {',
          '  export const status = "ready"',
          '}',
          '',
          'module.exports = { status: Labels.status }',
          'console.log(module.exports.status)',
          '',
        ].join('\n'),
      )

      let [esmResult, cjsResult] = await Promise.all([
        runNode(['--import', 'remix/node-tsx', './esm.ts'], projectPath),
        runNode(['--import', 'remix/node-tsx', './cjs.ts'], projectPath),
      ])

      assert.equal(esmResult.exitCode, 0, esmResult.stderr)
      assert.equal(esmResult.stderr, '')
      assert.equal(esmResult.stdout.trim(), 'ready')

      assert.equal(cjsResult.exitCode, 0, cjsResult.stderr)
      assert.equal(cjsResult.stderr, '')
      assert.equal(cjsResult.stdout.trim(), 'ready')
    })
  })

  it('loads package-less CommonJS TypeScript files with type-only imports and exports', async () => {
    await withPackageLessProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeProjectFile(
        projectPath,
        'types.ts',
        ['export type Status = "ready"', ''].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'server.ts',
        [
          "import type { Status } from './types.ts'",
          'export type Result = { status: Status }',
          '',
          'let value: Result = { status: "ready" }',
          'module.exports = value',
          'console.log(module.exports.status)',
          '// trailing comment',
          '',
        ].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.ts'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.equal(result.stdout.trim(), 'ready')
    })
  })

  it('loads CommonJS package TypeScript files with type-only imports and exports', async () => {
    await withProject(
      async (projectPath) => {
        await linkRemixPackage(projectPath)
        await writeProjectFile(
          projectPath,
          'types.ts',
          ['export type Status = "ready"', ''].join('\n'),
        )
        await writeProjectFile(
          projectPath,
          'server.ts',
          [
            "import type { Status } from './types.ts'",
            'export type Result = { status: Status }',
            '',
            'let value: Result = { status: "ready" }',
            'module.exports = value',
            'console.log(module.exports.status)',
            '',
          ].join('\n'),
        )

        let result = await runNode(['--import', 'remix/node-tsx', './server.ts'], projectPath)

        assert.equal(result.exitCode, 0, result.stderr)
        assert.equal(result.stderr, '')
        assert.equal(result.stdout.trim(), 'ready')
      },
      { packageType: 'commonjs' },
    )
  })

  it('rejects JSX syntax in ts files', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeProjectFile(
        projectPath,
        'server.ts',
        ['let element = <div>Hello</div>', 'console.log(element)', ''].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.ts'], projectPath)

      assert.notEqual(result.exitCode, 0)
      assert.match(result.stderr, /server\.ts/)
      assert.match(result.stderr, /SyntaxError/)
    })
  })

  it('runs tsx modules from symlinked workspace packages using their own tsconfig', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeJsxPackage(projectPath, 'workspace-jsx', { source: 'workspace' })
      await writeProjectFile(
        projectPath,
        'workspace-package/package.json',
        JSON.stringify({
          name: 'workspace-package',
          type: 'module',
          exports: { './view': './view.tsx' },
        }),
      )
      await writeProjectFile(
        projectPath,
        'workspace-package/tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            jsx: 'react-jsx',
            jsxImportSource: 'workspace-jsx',
          },
        }),
      )
      await writeProjectFile(
        projectPath,
        'workspace-package/view.tsx',
        ['export function render() {', '  return <main>Workspace</main>', '}', ''].join('\n'),
      )
      await fs.symlink(
        path.join(projectPath, 'workspace-package'),
        path.join(projectPath, 'node_modules', 'workspace-package'),
      )
      await writeProjectFile(
        projectPath,
        'server.ts',
        [
          "import { render } from 'workspace-package/view'",
          'console.log(JSON.stringify(render()))',
          '',
        ].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.ts'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        props: { children: 'Workspace' },
        source: 'workspace',
        type: 'main',
      })
    })
  })

  it('only uses jsx tsconfig options from real node_modules paths', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'node_modules/raw-tsx/package.json',
        JSON.stringify({
          name: 'raw-tsx',
          type: 'module',
          exports: { './view': './view.tsx' },
        }),
      )
      await writeProjectFile(
        projectPath,
        'node_modules/raw-tsx/tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            jsx: 'react-jsx',
            jsxImportSource: 'jsx-package',
            module: 'CommonJS',
            paths: {
              'jsx-package/jsx-runtime': ['./missing-jsx-runtime.js'],
            },
          },
        }),
      )
      await writeProjectFile(
        projectPath,
        'node_modules/raw-tsx/view.tsx',
        ['export function render() {', '  return <main>Dependency</main>', '}', ''].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'server.ts',
        ["import { render } from 'raw-tsx/view'", 'console.log(JSON.stringify(render()))', ''].join(
          '\n',
        ),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.ts'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        props: { children: 'Dependency' },
        type: 'main',
      })
    })
  })

  it('supports jsxImportSource pragmas in transformed modules', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeJsxPackage(projectPath, 'jsx-pragma-package', { source: 'pragma' })
      await writeProjectFile(
        projectPath,
        'server.tsx',
        [
          '/** @jsxImportSource jsx-pragma-package */',
          'let element = <div>Hello</div>',
          'console.log(JSON.stringify(element))',
          '',
        ].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.tsx'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        props: { children: 'Hello' },
        source: 'pragma',
        type: 'div',
      })
    })
  })

  it('supports classic jsx factory pragmas in transformed modules', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeProjectFile(
        projectPath,
        'tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            jsx: 'react',
            jsxFactory: 'jsxRuntime.createElement',
            jsxFragmentFactory: 'jsxRuntime.Fragment',
          },
        }),
      )
      await writeProjectFile(
        projectPath,
        'server.tsx',
        [
          '/** @jsx h */',
          '/** @jsxFrag Fragment */',
          'const Fragment = "Fragment"',
          '',
          'function h(type, props, ...children) {',
          '  return {',
          '    source: "pragma",',
          '    type,',
          '    props: {',
          '      ...(props ?? {}),',
          '      children: children.length <= 1 ? children[0] : children,',
          '    },',
          '  }',
          '}',
          '',
          'let element = <>',
          '  <div>Hello</div>',
          '</>',
          'console.log(JSON.stringify(element))',
          '',
        ].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.tsx'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        props: {
          children: {
            props: { children: 'Hello' },
            source: 'pragma',
            type: 'div',
          },
        },
        source: 'pragma',
        type: 'Fragment',
      })
    })
  })

  it('uses the automatic jsx runtime when no jsx tsconfig option is configured', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeProjectFile(
        projectPath,
        'tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            jsxImportSource: 'jsx-package',
          },
        }),
      )
      await writeJsxPackage(projectPath, 'jsx-package', { source: 'jsx-package' })
      await writeProjectFile(
        projectPath,
        'server.tsx',
        ['let element = <div>Hello</div>', 'console.log(JSON.stringify(element))', ''].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.tsx'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        props: { children: 'Hello' },
        source: 'jsx-package',
        type: 'div',
      })
    })
  })

  it('uses the development automatic jsx runtime for jsxdev mode', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeProjectFile(
        projectPath,
        'tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            jsx: 'react-jsxdev',
            jsxImportSource: 'jsx-package',
          },
        }),
      )
      await writeJsxPackage(projectPath, 'jsx-package', { development: true })
      await writeProjectFile(
        projectPath,
        'server.tsx',
        ['let element = <div>Hello</div>', 'console.log(JSON.stringify(element))', ''].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.tsx'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        development: true,
        props: { children: 'Hello' },
        type: 'div',
      })
    })
  })

  it('loads ts entrypoints with transform-only syntax and tsx imports through remix/node-tsx/load-module', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'start.mjs',
        [
          "import { loadModule } from 'remix/node-tsx/load-module'",
          '',
          "let { render } = await loadModule('./server.ts', import.meta.url)",
          'console.log(JSON.stringify(render()))',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'server.ts',
        [
          "import { renderView } from './view.tsx'",
          '',
          'enum Greeting {',
          '  Hello = "Hello",',
          '}',
          '',
          'class Label {',
          '  constructor(public text: Greeting) {}',
          '}',
          '',
          'export function render() {',
          '  return renderView(new Label(Greeting.Hello).text)',
          '}',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'view.tsx',
        ['export function renderView(text: string) {', '  return <div>{text}</div>', '}', ''].join(
          '\n',
        ),
      )

      let result = await runNode(['./start.mjs'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        props: { children: 'Hello' },
        type: 'div',
      })
    })
  })

  it('loads ts entrypoints through the built load-module file', async () => {
    await ensureBuiltNodeTsxPackage()

    await withProject(async (projectPath) => {
      await writeJsxRuntime(projectPath)
      let loadModuleURL = pathToFileURL(path.join(NODE_TSX_PACKAGE_PATH, 'dist', 'load-module.js'))
      await writeProjectFile(
        projectPath,
        'start.mjs',
        [
          `import { loadModule } from ${JSON.stringify(loadModuleURL.href)}`,
          '',
          "let { render } = await loadModule('./server.ts', import.meta.url)",
          'console.log(JSON.stringify(render()))',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'server.ts',
        ["import { render } from './view.tsx'", '', 'export { render }', ''].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'view.tsx',
        ['export function render() {', '  return <div>Built</div>', '}', ''].join('\n'),
      )

      let result = await runNode(['./start.mjs'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        props: { children: 'Built' },
        type: 'div',
      })
    })
  })

  it('loads package export graphs and builtin imports through remix/node-tsx/load-module', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'node_modules/scoped-package/package.json',
        JSON.stringify({
          name: 'scoped-package',
          type: 'module',
          exports: { './view': './view.tsx' },
        }),
      )
      await writeProjectFile(
        projectPath,
        'node_modules/scoped-package/view.tsx',
        [
          "import * as path from 'node:path'",
          "import { createChild } from './child.tsx'",
          '',
          'export function render() {',
          "  return createChild(path.posix.join('scoped', 'package'))",
          '}',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'node_modules/scoped-package/child.tsx',
        [
          'export function createChild(label: string) {',
          '  return <main>{label}</main>',
          '}',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'start.mjs',
        [
          "import { loadModule } from 'remix/node-tsx/load-module'",
          '',
          "let { render } = await loadModule('scoped-package/view', import.meta.url)",
          'console.log(JSON.stringify(render()))',
          '',
        ].join('\n'),
      )

      let result = await runNode(['./start.mjs'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        props: { children: 'scoped/package' },
        type: 'main',
      })
    })
  })

  it('scopes loadModule to the requested import graph', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'start.mjs',
        [
          "import { loadModule } from 'remix/node-tsx/load-module'",
          '',
          "let { render } = await loadModule('./view.tsx', import.meta.url)",
          'console.log(JSON.stringify(render()))',
          '',
          "await import('./view.tsx').then(",
          '  () => console.log(JSON.stringify({ unexpected: true })),',
          '  (error) => console.log(JSON.stringify({ code: error.code, name: error.name }))',
          ')',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'view.tsx',
        ['export function render() {', '  return <div>Hello</div>', '}', ''].join('\n'),
      )

      let result = await runNode(['./start.mjs'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      let [rendered, importError] = result.stdout.trim().split('\n')
      assert.deepEqual(JSON.parse(rendered), {
        props: { children: 'Hello' },
        type: 'div',
      })
      assert.deepEqual(JSON.parse(importError), {
        code: 'ERR_UNKNOWN_FILE_EXTENSION',
        name: 'TypeError',
      })
    })
  })

  it('keeps separate loadModule registrations isolated from each other', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'counter.tsx',
        [
          'let count = 0',
          '',
          'export function increment() {',
          '  count += 1',
          '  return <span>{count}</span>',
          '}',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'start.mjs',
        [
          "import { loadModule } from 'remix/node-tsx/load-module'",
          '',
          "let first = await loadModule('./counter.tsx', import.meta.url)",
          "let second = await loadModule('./counter.tsx', import.meta.url)",
          'console.log(JSON.stringify({',
          '  distinct: first !== second,',
          '  firstA: first.increment(),',
          '  firstB: first.increment(),',
          '  secondA: second.increment(),',
          '}))',
          '',
        ].join('\n'),
      )

      let result = await runNode(['./start.mjs'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        distinct: true,
        firstA: { props: { children: 1 }, type: 'span' },
        firstB: { props: { children: 2 }, type: 'span' },
        secondA: { props: { children: 1 }, type: 'span' },
      })
    })
  })

  it('resolves loadModule requests from URL parents, file path parents, and absolute specifiers', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeJsxRuntime(projectPath)
      await writeProjectFile(
        projectPath,
        'relative.tsx',
        ['export function render() {', '  return <span>Relative</span>', '}', ''].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'absolute.tsx',
        ['export function render() {', '  return <strong>Absolute</strong>', '}', ''].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'start.mjs',
        [
          "import * as path from 'node:path'",
          "import { fileURLToPath } from 'node:url'",
          "import { loadModule } from 'remix/node-tsx/load-module'",
          '',
          'let startFilePath = fileURLToPath(import.meta.url)',
          'let projectDir = path.dirname(startFilePath)',
          "let fromUrl = await loadModule('./relative.tsx', new URL('./start.mjs', import.meta.url))",
          "let fromFilePath = await loadModule('./relative.tsx', path.sep === '/' ? startFilePath : import.meta.url)",
          "let fromAbsolute = await loadModule(path.join(projectDir, 'absolute.tsx'), import.meta.url)",
          'console.log(JSON.stringify([fromUrl.render(), fromFilePath.render(), fromAbsolute.render()]))',
          '',
        ].join('\n'),
      )

      let result = await runNode(['./start.mjs'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), [
        { props: { children: 'Relative' }, type: 'span' },
        { props: { children: 'Relative' }, type: 'span' },
        { props: { children: 'Absolute' }, type: 'strong' },
      ])
    })
  })

  it('uses the nearest package type for nested tsx modules', async () => {
    await withProject(async (projectPath) => {
      await linkRemixPackage(projectPath)
      await writeProjectFile(
        projectPath,
        'tsconfig.json',
        JSON.stringify({
          compilerOptions: {
            jsx: 'react',
            jsxFactory: 'jsxRuntime.createElement',
          },
        }),
      )
      await writeProjectFile(
        projectPath,
        'nested/package.json',
        JSON.stringify({ type: 'commonjs' }),
      )
      await writeProjectFile(
        projectPath,
        'nested/view.tsx',
        [
          'module.exports.render = function render() {',
          '  return <div>Nested CommonJS</div>',
          '}',
          '',
        ].join('\n'),
      )
      await writeProjectFile(
        projectPath,
        'server.ts',
        [
          CLASSIC_JSX_RUNTIME,
          '',
          "let view = await import('./nested/view.tsx')",
          'console.log(JSON.stringify(view.default.render()))',
          '',
        ].join('\n'),
      )

      let result = await runNode(['--import', 'remix/node-tsx', './server.ts'], projectPath)

      assert.equal(result.exitCode, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout.trim()), {
        props: { children: 'Nested CommonJS' },
        type: 'div',
      })
    })
  })

  it('preserves CommonJS format for tsx and jsx modules in CommonJS packages', async () => {
    await withProject(
      async (projectPath) => {
        await linkRemixPackage(projectPath)
        await writeProjectFile(
          projectPath,
          'tsconfig.json',
          JSON.stringify({
            compilerOptions: {
              jsx: 'react',
              jsxFactory: 'jsxRuntime.createElement',
            },
          }),
        )
        await writeProjectFile(
          projectPath,
          'server.tsx',
          [
            CLASSIC_JSX_RUNTIME,
            '',
            "let { renderTsx } = require('./view.tsx')",
            "let { renderJsx } = require('./widget.jsx')",
            'console.log(JSON.stringify([renderTsx(), renderJsx()]))',
            '',
          ].join('\n'),
        )
        await writeProjectFile(
          projectPath,
          'view.tsx',
          [
            'module.exports.renderTsx = function renderTsx() {',
            '  return <div>TSX</div>',
            '}',
            '',
          ].join('\n'),
        )
        await writeProjectFile(
          projectPath,
          'widget.jsx',
          [
            'module.exports.renderJsx = function renderJsx() {',
            '  return <span>JSX</span>',
            '}',
            '',
          ].join('\n'),
        )

        let result = await runNode(['--import', 'remix/node-tsx', './server.tsx'], projectPath)

        assert.equal(result.exitCode, 0, result.stderr)
        assert.equal(result.stderr, '')
        assert.deepEqual(JSON.parse(result.stdout.trim()), [
          { props: { children: 'TSX' }, type: 'div' },
          { props: { children: 'JSX' }, type: 'span' },
        ])
      },
      { packageType: 'commonjs' },
    )
  })
})

async function runNode(
  argv: string[],
  cwd: string,
): Promise<{ exitCode: number; stderr: string; stdout: string }> {
  return await runProcess(process.execPath, argv, cwd)
}

async function runProcess(
  command: string,
  argv: string[],
  cwd: string,
): Promise<{ exitCode: number; stderr: string; stdout: string }> {
  let child = spawn(command, argv, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  let childStdout = child.stdout
  let childStderr = child.stderr

  if (childStdout == null || childStderr == null) {
    throw new Error('Node process did not expose stdout/stderr pipes')
  }

  childStdout.setEncoding('utf8')
  childStderr.setEncoding('utf8')
  childStdout.on('data', (chunk: string) => {
    stdout += chunk
  })
  childStderr.on('data', (chunk: string) => {
    stderr += chunk
  })

  let result = await waitForClose(child)
  if (result.signal != null) {
    throw new Error(`Node process exited from signal ${result.signal}`)
  }

  return {
    exitCode: result.code ?? 1,
    stderr,
    stdout,
  }
}

function normalizeNodeError(stderr: string, projectPath: string): string {
  return stderr
    .replace(/\r\n/g, '\n')
    .replaceAll(`/private${projectPath}`, '<project>')
    .replaceAll(projectPath, '<project>')
    .replaceAll('<project>\\', '<project>/')
    .replace(/node:internal\/modules\/run_main:\d+/g, 'node:internal/modules/run_main:<line>')
    .replace(/Node\.js v[\d.]+/g, 'Node.js <version>')
}

async function waitForClose(
  child: ReturnType<typeof spawn>,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      resolve({ code, signal })
    })
  })
}

async function linkRemixPackage(projectDir: string): Promise<void> {
  await fs.mkdir(path.join(projectDir, 'node_modules'), { recursive: true })
  await fs.symlink(REMIX_PACKAGE_PATH, path.join(projectDir, 'node_modules', 'remix'))
}

async function ensureBuiltNodeTsxPackage(): Promise<void> {
  buildNodeTsxPromise ??= (async () => {
    let npmExecPath = process.env.npm_execpath
    if (npmExecPath == null) {
      throw new Error('Expected npm_execpath to be set while running package tests')
    }

    let result = await runProcess(
      process.execPath,
      [npmExecPath, '--filter', '@remix-run/node-tsx', 'run', 'build'],
      ROOT_DIR,
    )
    assert.equal(result.exitCode, 0, result.stderr)
    assert.equal(result.stderr, '')
  })()

  await buildNodeTsxPromise
}

async function writeJsxRuntime(projectDir: string): Promise<void> {
  await writeProjectFile(
    projectDir,
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        jsx: 'react-jsx',
        jsxImportSource: 'jsx-package',
      },
    }),
  )
  await writeJsxPackage(projectDir, 'jsx-package')
}

async function writeJsxPackage(
  projectDir: string,
  name: string,
  options: { development?: boolean; source?: string } = {},
): Promise<void> {
  let exportPath = options.development ? './jsx-dev-runtime' : './jsx-runtime'
  let fileName = options.development ? 'jsx-dev-runtime.js' : 'jsx-runtime.js'
  let extraFields = [
    options.development ? 'development: true,' : '',
    options.source != null ? `source: ${JSON.stringify(options.source)},` : '',
  ]
    .filter(Boolean)
    .join(' ')

  await writeProjectFile(
    projectDir,
    `node_modules/${name}/package.json`,
    JSON.stringify({
      name,
      type: 'module',
      exports: { [exportPath]: `./${fileName}` },
    }),
  )

  let runtimeCode = options.development
    ? [
        'export const Fragment = "Fragment"',
        '',
        'export function jsxDEV(type, props) {',
        `  return { ${extraFields} type, props: props ?? null }`,
        '}',
        '',
      ].join('\n')
    : [
        'export const Fragment = "Fragment"',
        '',
        'export function jsx(type, props) {',
        `  return { ${extraFields} type, props: props ?? null }`,
        '}',
        '',
        'export { jsx as jsxs }',
        '',
      ].join('\n')

  await writeProjectFile(projectDir, `node_modules/${name}/${fileName}`, runtimeCode)
}

async function writeProjectFile(
  projectDir: string,
  relativePath: string,
  contents: string,
): Promise<void> {
  let filePath = path.join(projectDir, relativePath)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, contents, 'utf8')
}

async function withProject(
  callback: (projectPath: string) => Promise<void>,
  options: { packageType?: 'commonjs' | 'module' } = {},
): Promise<void> {
  let projectPath = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-node-tsx-'))
  await writeProjectFile(
    projectPath,
    'package.json',
    JSON.stringify({ type: options.packageType ?? 'module' }),
  )

  try {
    await callback(projectPath)
  } finally {
    await fs.rm(projectPath, { recursive: true, force: true })
  }
}

async function withPackageLessProject(
  callback: (projectPath: string) => Promise<void>,
): Promise<void> {
  let projectPath = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-node-tsx-'))

  try {
    await callback(projectPath)
  } finally {
    await fs.rm(projectPath, { recursive: true, force: true })
  }
}
