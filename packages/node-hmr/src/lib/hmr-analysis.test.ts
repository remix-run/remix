import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { analyzeNodeHmrSource } from './hmr-analysis.ts'
import type { NodeHmrAnalysis } from './hmr-analysis.ts'

describe('analyzeNodeHmrSource', () => {
  it('detects self-accepting modules from accept call forms', () => {
    let cases = [
      `if (import.meta.hot) { import.meta.hot.accept() }`,
      `if (import.meta.hot) { import.meta.hot.accept((module) => { void module }) }`,
      `if (import.meta.hot) { import.meta.hot.accept(function (module) { void module }) }`,
      `if (import.meta.hot) { import.meta.hot.accept(undefined) }`,
      `import.meta.hot?.accept()`,
    ]

    for (let source of cases) {
      assert.deepEqual(
        toComparableAnalysis(analyzeNodeHmrSource('file:///app/message.ts', source)),
        {
          acceptedDeps: [],
          selfAccepting: true,
          usesImportMetaHot: true,
        },
      )
    }
  })

  it('detects accepted dependencies and their source offsets', () => {
    let source = [
      `if (import.meta.hot) {`,
      `  import.meta.hot.accept('./message.ts', () => {})`,
      `  import.meta.hot.accept(['./one.ts', '../two.ts'], () => {})`,
      `  import.meta.hot.accept('fixture-package', () => {})`,
      `  import.meta.hot?.accept('./dep.ts', () => {})`,
      `}`,
    ].join('\n')
    let analysis = analyzeNodeHmrSource('file:///app/routes/root.ts', source)

    assert.deepEqual(toComparableAnalysis(analysis), {
      acceptedDeps: ['./message.ts', './one.ts', '../two.ts', 'fixture-package', './dep.ts'],
      selfAccepting: false,
      usesImportMetaHot: true,
    })
    for (let dep of analysis.acceptedDeps) {
      assert.equal(source.slice(dep.start, dep.end), dep.specifier)
    }
  })

  it('detects import.meta.hot usage without treating dispose callbacks as accept boundaries', () => {
    let analysis = analyzeNodeHmrSource(
      'file:///app/message.ts',
      [`if (import.meta.hot) {`, `  import.meta.hot.dispose(() => {})`, `}`].join('\n'),
    )

    assert.deepEqual(toComparableAnalysis(analysis), {
      acceptedDeps: [],
      selfAccepting: false,
      usesImportMetaHot: true,
    })
  })

  it('ignores comments and strings that mention the hot API', () => {
    let analysis = analyzeNodeHmrSource(
      'file:///app/message.ts',
      [
        `// import.meta.hot.accept()`,
        `const text = "import.meta.hot.accept('./dep.ts')"`,
        `export const message = 'hello'`,
      ].join('\n'),
    )

    assert.deepEqual(toComparableAnalysis(analysis), {
      acceptedDeps: [],
      selfAccepting: false,
      usesImportMetaHot: false,
    })
  })

  it('skips parsing source that does not mention the hot API', () => {
    let analysis = analyzeNodeHmrSource('file:///app/message.ts', `export function broken( {`)

    assert.deepEqual(toComparableAnalysis(analysis), {
      acceptedDeps: [],
      selfAccepting: false,
      usesImportMetaHot: false,
    })
  })

  it('fails closed when source cannot be parsed', () => {
    let analysis = analyzeNodeHmrSource(
      'file:///app/message.ts',
      [`const hot = "import.meta.hot"`, `export function broken( {`].join('\n'),
    )

    assert.deepEqual(toComparableAnalysis(analysis), {
      acceptedDeps: [],
      selfAccepting: false,
      usesImportMetaHot: false,
    })
  })

  it('throws a TypeError when accept arguments are not statically analyzable', () => {
    let expectedError = {
      name: 'TypeError',
      message:
        'import.meta.hot.accept() can only accept a callback, a string literal, or an array of string literals.',
    }
    let invalidSources = [
      `let dep = './dep.ts'\nimport.meta.hot.accept(dep, () => {})`,
      `import.meta.hot.accept(123)`,
      `import.meta.hot.accept(null)`,
      `import.meta.hot.accept({})`,
      `let dep = './dep.ts'\nimport.meta.hot.accept(['./one.ts', dep], () => {})`,
      `import.meta.hot.accept(['./one.ts', 123], () => {})`,
      `import.meta.hot.accept(['./one.ts', ...deps], () => {})`,
    ]

    for (let source of invalidSources) {
      assert.throws(() => analyzeNodeHmrSource('file:///app/message.ts', source), expectedError)
    }
  })
})

function toComparableAnalysis(analysis: NodeHmrAnalysis) {
  return {
    acceptedDeps: analysis.acceptedDeps.map((acceptedDep) => acceptedDep.specifier),
    selfAccepting: analysis.selfAccepting,
    usesImportMetaHot: analysis.usesImportMetaHot,
  }
}
