import * as assert from 'remix/assert'
import type { RemixNode } from 'remix/component'
import { render } from 'remix/component/test'
import type { TestContext } from 'remix/test'

export async function mount(t: TestContext, node: RemixNode): Promise<ReturnType<typeof render>> {
  let result = render(node)
  t.after(result.cleanup)
  return result
}

export function element(container: ParentNode, selector: string): HTMLElement {
  let match = container.querySelector(selector)
  assert.ok(match instanceof HTMLElement, `Missing element matching ${selector}`)
  return match
}

export function input(container: ParentNode, selector = 'input'): HTMLInputElement {
  let match = element(container, selector)
  assert.ok(match instanceof HTMLInputElement)
  return match
}

export function button(container: ParentNode, text: string): HTMLButtonElement {
  let match = [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === text || button.getAttribute('aria-label') === text,
  )
  assert.ok(match, `Missing button ${text}`)
  return match
}

export function key(target: HTMLElement, key: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

export function enterText(target: HTMLInputElement, value: string): void {
  target.value = value
  target.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }),
  )
}

export function frame(): Promise<void> {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

export async function waitFor(check: () => void): Promise<void> {
  let deadline = performance.now() + 3000
  while (true) {
    try {
      check()
      return
    } catch (error) {
      if (performance.now() >= deadline) throw error
    }
    await frame()
  }
}

export async function finishAnimations(target: Element): Promise<void> {
  await finish(target.getAnimations({ subtree: true }))
}

export async function expectAnimation(target: Element, property = 'transform'): Promise<void> {
  let properties =
    property === 'transform'
      ? [
          property,
          '--rmx-animation-base-transform',
          '--rmx-animation-layout-x',
          '--rmx-animation-layout-y',
          '--rmx-animation-layout-scale-x',
          '--rmx-animation-layout-scale-y',
        ]
      : [property]
  let animations: Animation[] = []
  await waitFor(() => {
    let changes = false
    animations = target.getAnimations().filter((animation) => {
      let effect = animation.effect
      if (!(effect instanceof KeyframeEffect) || effect.target !== target) return false
      let frames = effect.getKeyframes()
      let matched = false
      for (let name of properties) {
        let values = frames.map((frame) => frame[name])
        if (!values.some((value) => value !== undefined)) continue
        matched = true
        if (new Set(values).size > 1) changes = true
      }
      return matched
    })
    assert.ok(changes, `${property} animates on the expected element`)
  })
  await finish(animations)
}

// Jump to the end instead of waiting out real durations so slow runners can't change the outcome.
async function finish(animations: Animation[]): Promise<void> {
  for (let animation of animations) animation.finish()
  await Promise.all(animations.map((animation) => animation.finished))
}
