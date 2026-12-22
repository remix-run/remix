import * as assert from 'remix/assert'
import { beforeEach, describe, it } from 'remix/test'

import {
  createSchedule,
  deleteSchedule,
  getScheduleDocument,
  listSchedules,
  replaceScheduleDocument,
  type ScheduleBlockInput,
} from './schedules.ts'
import { db, loadAppMigrations } from '../db.ts'
import { scheduleBlocks, schedules, users } from './schema.ts'

const migrations = await loadAppMigrations()

describe('schedule persistence lifecycle', () => {
  beforeEach(async () => {
    await db.reset({ migrations })
  })

  it('excludes soft-deleted schedules from list, get, and export lookup paths', async () => {
    let user = await createUser()
    let schedule = await createSchedule(db, user.id, 'temporary schedule')

    await replaceScheduleDocument(db, user.id, schedule.id, {
      name: schedule.name,
      baseRevision: schedule.revision,
      blocks: [block('read', 0, 540, 600)],
    })
    await deleteSchedule(db, user.id, schedule.id)

    assert.deepEqual(await listSchedules(db, user.id), [])
    await assert.rejects(() => getScheduleDocument(db, user.id, schedule.id), {
      message: 'Schedule not found.',
      status: 404,
    })

    let deletedScheduleRow = await db.find(schedules, schedule.id)
    assert.ok(deletedScheduleRow)
    assert.equal(deletedScheduleRow.status, 'deleted')
    assert.equal(deletedScheduleRow.revision, 2)
  })

  it('keeps deleted schedule names reserved for the same user', async () => {
    let user = await createUser()
    let otherUser = await createUser('other-user')
    let schedule = await createSchedule(db, user.id, 'morning routine')

    await deleteSchedule(db, user.id, schedule.id)

    await assert.rejects(() => createSchedule(db, user.id, schedule.name), {
      message: 'Name must be unique.',
      status: 409,
    })

    let reusedByOtherUser = await createSchedule(db, otherUser.id, schedule.name)
    assert.equal(reusedByOtherUser.name, schedule.name)
  })

  it('cascades schedules and blocks when deleting a user', async () => {
    let user = await createUser()
    let schedule = await createSchedule(db, user.id, 'weekday routine')
    await replaceScheduleDocument(db, user.id, schedule.id, {
      name: schedule.name,
      baseRevision: schedule.revision,
      blocks: [block('breakfast', 0, 480, 510), block('commute', 0, 510, 540)],
    })

    await db.delete(users, user.id)

    assert.deepEqual(await db.findMany(schedules), [])
    assert.deepEqual(await db.findMany(scheduleBlocks), [])
  })

  it('replaces schedule blocks by client id and deletes omitted blocks', async (t) => {
    let now = 1000
    t.mock.method(Date, 'now', () => now)

    let user = await createUser()
    let schedule = await createSchedule(db, user.id, 'weekday routine')

    now = 2000
    let firstSave = await replaceScheduleDocument(db, user.id, schedule.id, {
      name: schedule.name,
      baseRevision: schedule.revision,
      blocks: [block('focus', 0, 540, 600), block('admin', 0, 600, 630)],
    })

    let initialRows = await listBlockRows(schedule.id)
    let initialAdminBlock = initialRows.find((row) => row.client_id === 'admin')
    let initialFocusBlock = initialRows.find((row) => row.client_id === 'focus')
    assert.ok(initialAdminBlock)
    assert.ok(initialFocusBlock)

    now = 3000
    let secondSave = await replaceScheduleDocument(db, user.id, schedule.id, {
      name: 'updated routine',
      baseRevision: firstSave.revision,
      blocks: [
        {
          id: 'focus',
          name: 'deep focus',
          color: 'blue',
          dayOfWeek: 1,
          startMinute: 570,
          endMinute: 660,
        },
      ],
    })

    assert.equal(secondSave.name, 'updated routine')
    assert.equal(secondSave.revision, 2)
    assert.deepEqual(secondSave.blocks, [
      {
        id: 'focus',
        name: 'deep focus',
        color: 'blue',
        dayOfWeek: 1,
        startMinute: 570,
        endMinute: 660,
      },
    ])

    let finalRows = await listBlockRows(schedule.id)
    assert.equal(finalRows.length, 1)

    let finalFocusBlock = finalRows[0]!
    assert.equal(finalFocusBlock.id, initialFocusBlock.id)
    assert.equal(finalFocusBlock.client_id, 'focus')
    assert.equal(finalFocusBlock.name, 'deep focus')
    assert.equal(finalFocusBlock.day_of_week, 1)
    assert.equal(finalFocusBlock.start_minute, 570)
    assert.equal(finalFocusBlock.end_minute, 660)
    assert.equal(finalFocusBlock.created_at, initialFocusBlock.created_at)
    assert.equal(finalFocusBlock.updated_at, 3000)

    assert.equal(await db.find(scheduleBlocks, initialAdminBlock.id), null)
  })
})

async function createUser(username = 'test-user') {
  return await db.create(
    users,
    {
      username,
      created_at: Date.now(),
    },
    { returnRow: true },
  )
}

async function listBlockRows(scheduleId: number) {
  return await db.findMany(scheduleBlocks, {
    where: { schedule_id: scheduleId },
    orderBy: [['client_id', 'asc']],
  })
}

function block(
  id: string,
  dayOfWeek: number,
  startMinute: number,
  endMinute: number,
): ScheduleBlockInput {
  return {
    id,
    name: id,
    color: null,
    dayOfWeek,
    startMinute,
    endMinute,
  }
}
