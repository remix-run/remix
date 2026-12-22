import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { runRemixDb } from './cli.ts'
import type { Database } from './lib/database.ts'
import type { Migrations } from './lib/migrations.ts'
import { MemoryMigrationDriver } from '../test/memory-migration-driver.ts'
import { TestDatabase } from '../test/recording-driver.ts'

const migrations: Migrations = [
  {
    id: '20260715123000',
    name: 'create_users',
    up: 'create table users (id integer)',
    down: 'drop table users',
  },
  {
    id: '20260716123000',
    name: 'create_posts',
    up: 'create table posts (id integer)',
    down: 'drop table posts',
  },
]

function createCliDb(journalTable?: string) {
  let driver = new MemoryMigrationDriver()
  if (journalTable) driver.journalTableName = journalTable
  return { driver, db: new TestDatabase(driver) }
}

function assertUntouched(driver: MemoryMigrationDriver) {
  assert.equal(driver.journalTableCreated, false)
  assert.equal(driver.executedScripts.length, 0)
  assert.equal(driver.beginTransactionCount, 0)
}

async function captureLog<result>(
  run: () => Promise<result>,
): Promise<{ value: result; lines: string[] }> {
  let lines: string[] = []
  let originalLog = console.log

  console.log = (...args: unknown[]) => {
    lines.push(args.join(' '))
  }

  try {
    let value = await run()
    return { value, lines }
  } finally {
    console.log = originalLog
  }
}

describe('runRemixDb', () => {
  it('migrates to the requested migration id and prints applied migrations', async () => {
    let { driver, db } = createCliDb()

    let { value: exitCode, lines } = await captureLog(() =>
      runRemixDb({ command: 'migrate', db, migrations, to: '20260715123000_create_users' }),
    )

    assert.equal(exitCode, 0)
    assert.deepEqual(
      driver.journalRows.map((row) => row.id),
      ['20260715123000'],
    )
    assert.deepEqual(lines, ['applied 20260715123000_create_users'])
  })

  it('prints a notice when no migrations are pending', async () => {
    let { db } = createCliDb()
    await db.migrate(migrations)

    let { value: exitCode, lines } = await captureLog(() =>
      runRemixDb({ command: 'migrate', db, migrations }),
    )

    assert.equal(exitCode, 0)
    assert.deepEqual(lines, ['no pending migrations'])
  })

  it('rolls back migrations with dryRun and real bounds and prints reverted migrations', async () => {
    let { driver, db } = createCliDb('app_migrations')
    await db.migrate(migrations, { journalTable: 'app_migrations' })
    driver.executedScripts = []
    let base = { command: 'rollback' as const, db, migrations, journalTable: 'app_migrations' }

    let dryRun = await captureLog(() => runRemixDb({ ...base, step: 2, dryRun: true }))
    assert.equal(dryRun.value, 0)
    assert.deepEqual(dryRun.lines, [
      'would revert 20260716123000_create_posts',
      'would revert 20260715123000_create_users',
    ])
    assert.equal(driver.executedScripts.length, 0)
    assert.equal(driver.journalRows.length, 2)

    let singleStep = await captureLog(() => runRemixDb(base))
    assert.equal(singleStep.value, 0)
    assert.deepEqual(singleStep.lines, ['reverted 20260716123000_create_posts'])
    assert.deepEqual(
      driver.journalRows.map((row) => row.id),
      ['20260715123000'],
    )

    let toTarget = await captureLog(() =>
      runRemixDb({ ...base, to: '20260715123000_create_users' }),
    )
    assert.equal(toTarget.value, 0)
    assert.deepEqual(toTarget.lines, ['reverted 20260715123000_create_users'])
    assert.deepEqual(driver.journalRows, [])

    let nothingLeft = await captureLog(() => runRemixDb(base))
    assert.equal(nothingLeft.value, 0)
    assert.deepEqual(nothingLeft.lines, ['no migrations to revert'])
  })

  it('rejects conflicting rollback bounds without touching the database', async () => {
    let { driver, db } = createCliDb()

    await assert.rejects(
      () =>
        runRemixDb({
          command: 'rollback',
          db,
          migrations,
          to: '20260715123000',
          step: 1,
        } as never),
      /Cannot combine "to" and "step"/,
    )
    assertUntouched(driver)
  })

  it('rejects an empty rollback target without reverting migrations', async () => {
    let { driver, db } = createCliDb()
    await db.migrate(migrations)
    driver.executedScripts = []

    await assert.rejects(
      () => runRemixDb({ command: 'rollback', db, migrations, to: '' }),
      /Unknown migration target/,
    )
    assert.equal(driver.executedScripts.length, 0)
    assert.equal(driver.journalRows.length, 2)
  })

  it('wipes the database', async () => {
    let { driver, db } = createCliDb()
    await db.migrate(migrations)

    let exitCode = await runRemixDb({ command: 'wipe', db })

    assert.equal(exitCode, 0)
    assert.equal(driver.journalTableCreated, false)
    assert.deepEqual(driver.journalRows, [])
    assert.deepEqual(driver.executedScripts, [])
  })

  it('resets with the loaded migrations and seed function', async () => {
    let { driver, db } = createCliDb('app_migrations')
    let seededDatabase: Database | undefined
    let journalCountAtSeed = 0

    let { value: exitCode, lines } = await captureLog(() =>
      runRemixDb({
        command: 'reset',
        db,
        migrations,
        journalTable: 'app_migrations',
        seed(database) {
          seededDatabase = database
          journalCountAtSeed = driver.journalRows.length
        },
      }),
    )

    assert.equal(exitCode, 0)
    assert.equal(seededDatabase, db)
    assert.equal(journalCountAtSeed, 2)
    assert.equal(driver.journalTableCreated, true)
    assert.deepEqual(
      driver.journalRows.map((row) => row.id),
      ['20260715123000', '20260716123000'],
    )
    assert.deepEqual(lines, ['database reset'])
  })

  it('runs the application seed function', async () => {
    let { db } = createCliDb()
    let seededDatabase: Database | undefined

    let { value: exitCode, lines } = await captureLog(() =>
      runRemixDb({
        command: 'seed',
        db,
        seed(database) {
          seededDatabase = database
        },
      }),
    )

    assert.equal(exitCode, 0)
    assert.equal(seededDatabase, db)
    assert.deepEqual(lines, ['database seeded'])
  })

  it('loads and prints migration status', async () => {
    let { db } = createCliDb('app_migrations')
    await db.migrate(migrations, { to: '20260715123000', journalTable: 'app_migrations' })

    let { value: exitCode, lines } = await captureLog(() =>
      runRemixDb({ command: 'status', db, migrations, journalTable: 'app_migrations' }),
    )

    assert.equal(exitCode, 0)
    assert.deepEqual(lines, [
      '20260715123000 create_users applied',
      '20260716123000 create_posts pending',
    ])
  })

  it('rejects unknown commands without touching the database', async () => {
    let { driver, db } = createCliDb()

    await assert.rejects(
      () => runRemixDb({ command: 'drop', db } as never),
      /Unknown database command: drop/,
    )
    assertUntouched(driver)
  })
})
