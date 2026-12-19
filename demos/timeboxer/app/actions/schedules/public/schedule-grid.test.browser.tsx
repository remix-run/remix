import * as assert from 'remix/assert'
import { describe, it, type TestContext } from 'remix/test'
import { render as renderComponent } from 'remix/component/test'

import { ScheduleGrid, type GridScheduleDocument } from './schedule-grid.tsx'

type ScheduleBlockDocument = GridScheduleDocument['blocks'][number]

type SavePayload = {
  baseRevision: number
  blocks: ScheduleBlockDocument[]
  name: string
}

type SaveCall = {
  body: SavePayload
  headers: Headers
  method: string | undefined
  url: string
}

type SaveRecorder = SaveCall[] & {
  next: () => Promise<SaveCall>
}

describe('ScheduleGrid', () => {
  it('renders a weekly grid with time cells and scheduled blocks', (t) => {
    let { container } = renderScheduleGrid(t)

    assert.ok(container.textContent?.includes('Family Week'))
    for (let day of [
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ]) {
      assert.ok(container.textContent?.includes(day))
    }

    assert.ok(getByLabel(container, 'Monday 9:00am'))
    assert.ok(getByLabel(container, 'Sunday 11:45pm'))
    assert.equal(getByLabel(container, 'Morning focus').dataset.scheduleBlock, 'true')
  })

  it('starts a focused draft on an empty cell and cancels it with Escape', async (t) => {
    let { act, container } = renderScheduleGrid(t, scheduleDocument([]))

    await act(() => getByLabel(container, 'Tuesday 9:00am').click())

    let input = getInputByLabel(container, 'New block name')
    assert.equal(document.activeElement, input)
    assert.equal(input.readOnly, false)
    assert.equal(input.value, '')
    assert.equal(container.querySelectorAll('[data-schedule-block="true"]').length, 1)

    await act(() => {
      input.dispatchEvent(keydown('Escape'))
    })

    assert.equal(queryByLabel(container, 'New block name'), null)
    assert.equal(container.querySelectorAll('[data-schedule-block="true"]').length, 0)
  })

  it('commits a named draft with Enter and saves the schedule', async (t) => {
    let saves = captureScheduleSaves(t)
    let { act, container } = renderScheduleGrid(t, scheduleDocument([]))

    await act(() => getByLabel(container, 'Wednesday 10:00am').click())
    await act(async () => {
      let input = getInputByLabel(container, 'New block name')
      input.value = 'Deep work'
      input.dispatchEvent(inputEvent())
      input.dispatchEvent(keydown('Enter'))
      await saves.next()
    })

    assert.equal(saves.length, 1)
    assert.equal(saves[0]!.url, '/schedules/7')
    assert.equal(saves[0]!.method, 'PUT')
    assert.equal(saves[0]!.headers.get('X-Csrf-Token'), 'csrf-token')
    assert.equal(saves[0]!.body.baseRevision, 3)
    assert.deepEqual(blockSummaries(saves[0]!.body.blocks), [
      {
        dayOfWeek: 2,
        endMinute: 615,
        name: 'Deep work',
        startMinute: 600,
      },
    ])
    assert.equal(document.activeElement, getByLabel(container, 'Deep work'))
  })

  it('deletes the selected block with the Delete key and saves the schedule', async (t) => {
    let saves = captureScheduleSaves(t)
    let { act, container } = renderScheduleGrid(t)

    await act(() => getByLabel(container, 'Morning focus').click())
    assert.equal(getByLabel(container, 'Morning focus').dataset.selected, 'true')

    await act(async () => {
      getByLabel(container, 'Morning focus').dispatchEvent(keydown('Delete'))
      await saves.next()
    })

    assert.equal(queryByLabel(container, 'Morning focus'), null)
    assert.ok(getByLabel(container, 'Lunch'))
    assert.equal(saves.length, 1)
    assert.deepEqual(
      saves[0]!.body.blocks.map((block) => block.id),
      ['lunch'],
    )
  })

  it('renames an existing block on blur and saves the schedule', async (t) => {
    let saves = captureScheduleSaves(t)
    let { act, container } = renderScheduleGrid(t)

    await act(() => {
      getByLabel(container, 'Morning focus').dispatchEvent(
        new MouseEvent('dblclick', { bubbles: true }),
      )
    })

    let input = getInputByLabel(container, 'Morning focus name')
    assert.equal(document.activeElement, input)
    assert.equal(input.readOnly, false)

    await act(async () => {
      input.value = 'Planning'
      input.dispatchEvent(inputEvent())
      input.blur()
      await saves.next()
    })

    assert.equal(queryByLabel(container, 'Morning focus'), null)
    assert.ok(getByLabel(container, 'Planning'))
    assert.equal(saves.length, 1)
    assert.deepEqual(blockSummaries(saves[0]!.body.blocks), [
      {
        dayOfWeek: 0,
        endMinute: 570,
        name: 'Planning',
        startMinute: 540,
      },
      {
        dayOfWeek: 0,
        endMinute: 750,
        name: 'Lunch',
        startMinute: 720,
      },
    ])
  })
})

function renderScheduleGrid(t: TestContext, schedule = scheduleDocument()) {
  let rendered = renderComponent(
    <ScheduleGrid csrfToken="csrf-token" downloadIcsHref="/schedules/7.ics" schedule={schedule} />,
  )
  t.after(rendered.cleanup)
  return rendered
}

function captureScheduleSaves(t: TestContext): SaveRecorder {
  let calls: SaveCall[] = []
  let nextCallIndex = 0
  let pendingNextCalls: Array<(call: SaveCall) => void> = []

  let recorder = Object.assign(calls, {
    next() {
      if (nextCallIndex < calls.length) {
        return Promise.resolve(calls[nextCallIndex++]!)
      }

      return new Promise<SaveCall>((resolve) => {
        pendingNextCalls.push((call) => {
          nextCallIndex++
          resolve(call)
        })
      })
    },
  })

  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    let body = parseSaveBody(init?.body)
    let call = {
      body,
      headers: new Headers(init?.headers),
      method: init?.method,
      url: String(input),
    }
    calls.push(call)
    pendingNextCalls.shift()?.(call)

    let scheduleId = Number(new URL(String(input), window.location.href).pathname.split('/').pop())
    return new Response(
      JSON.stringify({
        schedule: {
          blocks: body.blocks,
          id: scheduleId,
          name: body.name,
          revision: body.baseRevision + 1,
          updatedAt: 2000,
        },
      }),
      {
        headers: {
          'Content-Type': 'application/json',
        },
        status: 200,
      },
    )
  })

  return recorder
}

function scheduleDocument(blocks = defaultBlocks()): GridScheduleDocument {
  return {
    blocks: blocks.map((block) => ({ ...block })),
    id: 7,
    name: 'Family Week',
    revision: 3,
    updatedAt: 1000,
  }
}

function defaultBlocks() {
  return [
    block('morning-focus', 'Morning focus', 0, 540, 570),
    block('lunch', 'Lunch', 0, 720, 750),
  ]
}

function block(
  id: string,
  name: string,
  dayOfWeek: number,
  startMinute: number,
  endMinute: number,
): ScheduleBlockDocument {
  return {
    color: null,
    dayOfWeek,
    endMinute,
    id,
    name,
    startMinute,
  }
}

function getByLabel(container: HTMLElement, label: string) {
  let element = queryByLabel(container, label)
  assert.ok(element, `Expected an element labelled "${label}"`)
  return element
}

function queryByLabel(container: HTMLElement, label: string) {
  for (let element of container.querySelectorAll<HTMLElement>('[aria-label]')) {
    if (element.getAttribute('aria-label') === label) return element
  }

  return null
}

function getInputByLabel(container: HTMLElement, label: string) {
  let element = getByLabel(container, label)
  assert.ok(element instanceof HTMLInputElement, `Expected "${label}" to label an input`)
  return element
}

function inputEvent() {
  return new Event('input', { bubbles: true })
}

function keydown(key: string) {
  return new KeyboardEvent('keydown', { bubbles: true, key })
}

function parseSaveBody(body: BodyInit | null | undefined): SavePayload {
  if (typeof body !== 'string') {
    throw new Error('Expected schedule save body to be a JSON string.')
  }

  return JSON.parse(body) as SavePayload
}

function blockSummaries(blocks: ScheduleBlockDocument[]) {
  return blocks.map((block) => ({
    dayOfWeek: block.dayOfWeek,
    endMinute: block.endMinute,
    name: block.name,
    startMinute: block.startMinute,
  }))
}
