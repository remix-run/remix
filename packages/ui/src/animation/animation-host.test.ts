import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { retainAnimationHost } from './animation-host.ts'

describe('Animation ownership', () => {
  it('keeps pause, resume, takeover and stale completion as explicit owner transitions', async (t) => {
    let node = document.createElement('div')
    let scope = retainAnimationHost(node)
    let other = retainAnimationHost(node)
    t.after(() => {
      scope.dispose()
      other.dispose()
    })
    scope.host.defineValues({ layoutX: 0 }, () => {})
    let owner = scope.claim('layoutX', 'animation')
    assert.ok(owner)
    let complete: (() => void) | undefined
    let finished = new Promise<void>((resolve) => {
      complete = resolve
    })
    let transitions: string[] = []
    owner.start({
      sample: () => 42,
      stop() {
        transitions.push('stop')
      },
      pause() {
        transitions.push('pause')
      },
      resume() {
        transitions.push('resume')
      },
      finished,
    })
    scope.pause()
    scope.pause()
    scope.resume()
    scope.resume()
    assert.deepEqual(transitions, ['pause', 'resume'])
    let replacement = other.claim('layoutX', 'gesture')
    assert.ok(replacement)
    assert.equal(replacement.read(), 42)
    replacement.set(90)
    assert.equal(scope.claim('layoutX', 'animation'), undefined)
    assert.ok(complete)
    complete()
    await finished
    assert.equal(replacement.read(), 90)
    assert.deepEqual(transitions, ['pause', 'resume', 'stop'])
  })
})
