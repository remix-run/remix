import * as assert from '@remix-run/assert'
import type { TestFn, TestMeta } from '../index.ts'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  suite,
  test,
} from '../lib/framework.ts'

// During test execution, currentSuite is null so describe() can be called freely.
// captureRegistration() splices any newly-registered suites back out of __testSuites
// so the executor doesn't run them — we just inspect their shape.
function captureRegistration(fn: () => void): any[] {
  let suites = (globalThis as any).__testSuites as any[]
  let before = suites.length
  try {
    fn()
    return suites.splice(before)
  } catch (error) {
    suites.splice(before)
    throw error
  }
}

describe('describe', () => {
  it('registers suites, nested "Outer > Inner" names, tests, and metadata', () => {
    let [outer, inner, skipped, todo] = captureRegistration(() => {
      describe('outer', () => {
        it('test one', () => {})
        it('test two', () => {})
        describe('inner', () => {})
      })
      describe('skipped', { skip: 'needs credentials' }, () => {})
      describe('todo', { todo: 'needs design' }, () => {})
    })

    assert.equal(outer.name, 'outer')
    assert.deepEqual(
      outer.tests.map((entry: any) => entry.name),
      ['test one', 'test two'],
    )
    assert.equal(inner.name, 'outer > inner')
    assert.equal(skipped.skip, 'needs credentials')
    assert.equal(todo.todo, 'needs design')
  })

  it('rolls back partial registrations when a suite callback throws', () => {
    let suites = (globalThis as any).__testSuites as any[]
    let before = suites.length

    assert.throws(() => {
      describe('broken', () => {
        describe('nested', () => {})
        throw new Error('registration failed')
      })
    }, /registration failed/)

    assert.equal(suites.length, before)
  })

  it('supports describe.skip with optional reasons, nested propagation, and sibling isolation', () => {
    let [plain, withReason, nestedChild, deepChild, sibling] = captureRegistration(() => {
      describe.skip('plain', () => {
        it('test', () => {})
      })
      describe.skip('parent', 'needs credentials', () => {
        describe('child', () => {
          describe('grandchild', () => {
            it('test', () => {})
          })
        })
      })
      describe('sibling', () => {})
    })

    assert.equal(plain.skip, true)
    assert.equal(plain.tests.length, 1)
    assert.equal(withReason.skip, 'needs credentials')
    assert.equal(nestedChild.name, 'parent > child')
    assert.equal(nestedChild.skip, 'needs credentials')
    assert.equal(deepChild.name, 'parent > child > grandchild')
    assert.equal(deepChild.skip, 'needs credentials')
    assert.equal(sibling.skip, undefined)
  })

  it('propagates describe.only to nested describes', () => {
    let [parent, child] = captureRegistration(() =>
      describe.only('parent', () => {
        describe('child', () => {
          it('test', () => {})
        })
      }),
    )

    assert.equal(parent.only, true)
    assert.equal(child.only, true)
  })

  it('registers describe.todo with an optional reason and no tests', () => {
    let [plain, withReason] = captureRegistration(() => {
      describe.todo('plain')
      describe.todo('reasoned', 'needs design')
    })

    assert.equal(plain.todo, true)
    assert.equal(plain.tests.length, 0)
    assert.equal(withReason.todo, 'needs design')
    assert.equal(withReason.tests.length, 0)
  })
})

describe('it', () => {
  it('registers tests with metadata, implicit root fallback, and validates timeouts', () => {
    let orphanFn: TestFn = () => {}
    let fn: TestFn = () => {}
    let signal = new AbortController().signal
    let meta: TestMeta = { timeout: 100, signal }

    let captured = captureRegistration(() => {
      it('orphan', orphanFn)
      describe('suite', () => {
        it('with options', meta, fn)
        it('skipped', { skip: 'needs credentials' }, () => {})
        it('todo', { todo: 'needs design' }, () => {})
      })
    })

    let root = captured.find((s) => s.name === '')
    assert.equal(root?.tests[0]?.name, 'orphan')
    assert.equal(root?.tests[0]?.fn, orphanFn)

    let named = captured.find((s) => s.name === 'suite')
    assert.equal(named.tests[0].name, 'with options')
    assert.equal(named.tests[0].fn, fn)
    assert.equal(named.tests[0].timeout, 100)
    assert.equal(named.tests[0].signal, signal)
    assert.equal(named.tests[1].skip, 'needs credentials')
    assert.equal(named.tests[2].todo, 'needs design')

    assert.throws(
      () =>
        captureRegistration(() =>
          describe('invalid timeout', () => {
            it('my test', { timeout: -1 }, () => {})
          }),
        ),
      /Test timeout must be a non-negative finite number/,
    )
  })

  it('supports it.skip, it.only, and it.todo modifiers with optional reasons', () => {
    let captured = captureRegistration(() => {
      it.todo('orphan todo')
      describe('suite', () => {
        it.skip('skipped with fn', () => {})
        it.skip('skipped without fn')
        it.skip('skipped with reason and fn', 'needs credentials', () => {})
        it.skip('skipped with reason only', 'blocked')
        it.only('focused', () => {})
        it.todo('planned')
        it.todo('planned with reason', 'needs design')
      })
    })

    let root = captured.find((s) => s.name === '')
    assert.equal(root?.tests[0]?.name, 'orphan todo')
    assert.equal(root?.tests[0]?.todo, true)

    let named = captured.find((s) => s.name === 'suite')
    assert.equal(named.tests[0].skip, true)
    assert.equal(named.tests[1].skip, true)
    assert.equal(typeof named.tests[1].fn, 'function')
    assert.equal(named.tests[2].skip, 'needs credentials')
    assert.equal(named.tests[3].skip, 'blocked')
    assert.equal(typeof named.tests[3].fn, 'function')
    assert.equal(named.tests[4].only, true)
    assert.equal(named.tests[5].todo, true)
    assert.equal(named.tests[6].todo, 'needs design')
  })

  it('exposes suite and test aliases', () => {
    assert.equal(suite, describe)
    assert.equal(test, it)
  })
})

describe('duplicate detection', () => {
  it('throws on duplicate suite and describe.todo names', () => {
    assert.throws(
      () =>
        captureRegistration(() => {
          describe('__dup-suite__', () => {})
          describe('__dup-suite__', () => {})
        }),
      /Duplicate suite name: "__dup-suite__"/,
    )
    assert.throws(
      () =>
        captureRegistration(() => {
          describe.todo('__dup-todo-suite__')
          describe.todo('__dup-todo-suite__')
        }),
      /Duplicate suite name: "__dup-todo-suite__"/,
    )
  })

  it('throws on duplicate test and it.todo names within a suite', () => {
    assert.throws(
      () =>
        captureRegistration(() =>
          describe('suite', () => {
            it('same name', () => {})
            it('same name', () => {})
          }),
        ),
      /Duplicate test name: "same name" in suite "suite"/,
    )
    assert.throws(
      () =>
        captureRegistration(() =>
          describe('suite', () => {
            it.todo('same name')
            it.todo('same name')
          }),
        ),
      /Duplicate test name: "same name" in suite "suite"/,
    )
  })
})

describe('lifecycle hooks', () => {
  it('registers hooks and options on the current suite and validates hook timeouts', () => {
    let beforeEachFn = () => {}
    let afterEachFn = () => {}
    let beforeAllFn = () => {}
    let afterAllFn = () => {}
    let signal = new AbortController().signal

    let [s] = captureRegistration(() =>
      describe('suite', () => {
        beforeEach(beforeEachFn, { timeout: 50, signal })
        afterEach(afterEachFn)
        beforeAll(beforeAllFn)
        afterAll(afterAllFn)
      }),
    )

    assert.equal(s.beforeEach[0].fn, beforeEachFn)
    assert.equal(s.beforeEach[0].timeout, 50)
    assert.equal(s.beforeEach[0].signal, signal)
    assert.equal(s.afterEach[0].fn, afterEachFn)
    assert.equal(s.beforeAll[0].fn, beforeAllFn)
    assert.equal(s.afterAll[0].fn, afterAllFn)

    assert.throws(
      () =>
        captureRegistration(() =>
          describe('invalid hook timeout', () => {
            beforeEach(() => {}, { timeout: -1 })
          }),
        ),
      /Test timeout must be a non-negative finite number/,
    )
  })

  it('inherits root-level hooks registered outside describe', () => {
    let beforeEachFn = () => {}
    let afterEachFn = () => {}
    let beforeAllFn = () => {}
    let afterAllFn = () => {}

    let [s] = captureRegistration(() => {
      beforeEach(beforeEachFn)
      afterEach(afterEachFn)
      beforeAll(beforeAllFn)
      afterAll(afterAllFn)
      describe('suite', () => {})
    })

    assert.equal(s.beforeEach.at(-1)?.fn, beforeEachFn)
    assert.equal(s.afterEach.at(-1)?.fn, afterEachFn)
    assert.equal(s.beforeAll.at(-1)?.fn, beforeAllFn)
    assert.equal(s.afterAll.at(-1)?.fn, afterAllFn)
  })
})
