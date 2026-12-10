import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './async.example.tsx'
import { element, enterText, input, key, mount, waitFor } from '../test-helpers.ts'

describe('Autocomplete async example', () => {
  it('shows an inline input spinner, cancels superseded searches, highlights matches, and commits on Enter', async (t) => {
    let timers = t.useFakeTimers()
    let result = await mount(t, <Example />)
    let search = input(document.body, '[role="combobox"]')

    await result.act(() => {
      search.focus()
      enterText(search, 'Aus')
    })

    // Spinner appears inside the input while the popup stays closed until results arrive
    assert.equal(search.getAttribute('aria-expanded'), 'false')
    assert.ok(document.body.querySelector('[data-testid="spinner"]'))
    assert.equal(element(document.body, '[role="status"]').textContent, 'Searching…')

    // Advance past debounce (200ms) so the "Aus" request is in-flight, then supersede it
    await result.act(() => timers.advance(200))
    await Promise.resolve()
    await result.act(() => timers.advance(200))
    assert.ok(document.body.querySelector('[data-testid="spinner"]'))

    await result.act(() => enterText(search, 'Japan'))
    await result.act(() => timers.advance(200))
    await Promise.resolve()
    await result.act(() => timers.advance(450))
    await Promise.resolve()
    assert.ok(document.body.querySelector('[data-testid="spinner"]'))
    assert.equal(document.body.querySelectorAll('[role="option"]').length, 0)

    // Finish the remaining network time for "Japan" (600ms total)
    await result.act(() => timers.advance(200))
    await Promise.resolve()
    await waitFor(() => assert.equal(document.body.querySelectorAll('[role="option"]').length, 2))

    assert.equal(search.getAttribute('aria-expanded'), 'true')
    assert.equal(document.body.querySelector('[data-testid="spinner"]'), null)
    assert.equal(element(document.body, '[role="status"]').textContent, '2 cities found')

    let firstOption = document.body.querySelector('[role="option"]') as HTMLElement | null
    assert.ok(firstOption)
    assert.equal(search.getAttribute('aria-activedescendant'), null)
    assert.equal(element(firstOption, 'mark').textContent, 'Japan')

    await result.act(() => key(search, 'ArrowDown'))
    assert.equal(search.getAttribute('aria-activedescendant'), firstOption.id)

    await result.act(() => key(search, 'Enter'))
    assert.equal(search.value, 'Tokyo, Japan')
    assert.equal(search.getAttribute('aria-expanded'), 'false')
  })

  it('disables stale rows while a newer search is loading', async (t) => {
    let timers = t.useFakeTimers()
    let result = await mount(t, <Example />)
    let search = input(document.body, '[role="combobox"]')

    await result.act(() => {
      search.focus()
      enterText(search, 'Australia')
    })
    await result.act(() => timers.advance(200))
    await Promise.resolve()
    await result.act(() => timers.advance(600))
    await Promise.resolve()
    await waitFor(() => assert.equal(document.body.querySelectorAll('[role="option"]').length, 2))

    // Start a newer search: stale rows stay visible but disabled until new results arrive
    await result.act(() => enterText(search, 'Japan'))
    let staleOptions = Array.from(document.body.querySelectorAll('[role="option"]'))
    assert.equal(staleOptions.length, 2)
    assert.equal(staleOptions[0].getAttribute('aria-disabled'), 'true')
    assert.ok(document.body.querySelector('[data-testid="spinner"]'))

    await result.act(() => timers.advance(200))
    await Promise.resolve()
    await result.act(() => timers.advance(600))
    await Promise.resolve()
    await waitFor(() =>
      assert.equal(
        document.body.querySelector('[role="option"]')?.getAttribute('aria-disabled'),
        'false',
      ),
    )
    assert.equal(document.body.querySelector('[data-testid="spinner"]'), null)
  })
})
