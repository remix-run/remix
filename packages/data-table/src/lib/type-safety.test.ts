import { describe, it } from '@remix-run/test'

import { column } from './column.ts'
import type { WriteRowResult, WriteRowsResult } from './database.ts'
import type {
  QueryColumnTypesForTable,
  QueryForTable,
  QueryTableInput,
  WriteResult,
} from './database.ts'
import type { AnyQuery, Query } from './query.ts'
import { query } from './query.ts'
import type { executeOperation, runInTransaction } from './database/execution-context.ts'
import {
  Database,
  type AnyQuery as PublicAnyQuery,
  type DataManipulationRequest,
  type DatabaseDriver,
} from '../index.ts'
import { compileOrderByDirection } from '../sql-helpers.ts'
import type { SqlCompileContext } from '../sql-helpers.ts'
import { table, hasMany } from './table.ts'
import type { TableReference, TableRow } from './table.ts'
import { eq } from './operators.ts'

type Equal<left, right> =
  (<value>() => value extends left ? 1 : 2) extends <value>() => value extends right ? 1 : 2
    ? true
    : false

function expectType<condition extends true>(_value?: condition): void {}

declare const db: Database
declare const adapterContextKey: unique symbol

declare module '../sql-helpers.ts' {
  export function compileOrderByDirection(direction: 'asc'): 'ASC'

  interface SqlCompileContext {
    [adapterContextKey]?: true
  }
}

const customDriver = {
  dialect: 'custom',
  capabilities: {
    returning: true,
    savepoints: true,
    upsert: true,
    transactionalDdl: true,
    migrationLock: false,
  } as const,
  async execute() {
    return {}
  },
  async executeScript() {},
  async beginTransaction() {
    return { id: 'custom' }
  },
  async commitTransaction() {},
  async rollbackTransaction() {},
  async hasTable() {
    return false
  },
  async hasColumn() {
    return false
  },
  async createSavepoint() {},
  async rollbackToSavepoint() {},
  async releaseSavepoint() {},
  async wipe() {},
  close() {},
} satisfies DatabaseDriver<'custom'>

class CustomDatabase extends Database<'custom'> {
  constructor() {
    super(customDriver)
  }

  customMethod(): void {}
}

const accounts = table({
  name: 'accounts',
  columns: {
    id: column.integer(),
    email: column.text(),
    status: column.text(),
  },
})

const projects = table({
  name: 'projects',
  columns: {
    id: column.integer(),
    account_id: column.integer(),
    archived: column.boolean(),
  },
})

const tasks = table({
  name: 'tasks',
  columns: {
    id: column.integer(),
  },
})

const accountProjects = hasMany(accounts, projects)

const inferredColumns = table({
  name: 'inferred_columns',
  columns: {
    id: column.integer(),
    title: column.text(),
    is_active: column.boolean(),
    amount: column.decimal(10, 2),
    status: column.enum(['draft', 'published'] as const),
    metadata: column.json(),
    happened_at: column.timestamp(),
    big_counter: column.bigint(),
    validated_payload: column.json(),
  },
})

describe('type safety', () => {
  it.skip('preserves declaration merging through the legacy SQL helpers entry point', () => {
    let direction = compileOrderByDirection('asc')

    expectType<Equal<typeof direction, 'ASC'>>()
    expectType<Equal<SqlCompileContext[typeof adapterContextKey], true | undefined>>()
  })

  it.skip('infers unvalidated column types from physical types and falls back to unknown', () => {
    type Row = TableRow<typeof inferredColumns>

    expectType<Equal<Row['title'], string>>()
    expectType<Equal<Row['is_active'], boolean>>()
    expectType<Equal<Row['amount'], number>>()
    expectType<Equal<Row['status'], 'draft' | 'published'>>()
    expectType<Equal<Row['metadata'], unknown>>()
    expectType<Equal<Row['happened_at'], unknown>>()
    expectType<Equal<Row['big_counter'], unknown>>()
    expectType<Equal<Row['validated_payload'], unknown>>()
  })

  it.skip('types transaction callbacks as Database', async () => {
    await db.transaction(async (transactionDatabase) => {
      expectType<Equal<typeof transactionDatabase, Database>>()
    })
  })

  it.skip('uses Database as both the public class and instance type', async () => {
    let customDatabase = new CustomDatabase()

    expectType<Equal<typeof customDatabase.dialect, 'custom'>>()
    expectType<Equal<InstanceType<typeof CustomDatabase> extends Database ? true : false, true>>()
    expectType<
      Equal<Extract<keyof Database, 'beginTransaction' | 'compileSql' | 'execute'>, never>
    >()
    expectType<Equal<typeof executeOperation extends keyof Database ? true : false, false>>()
    expectType<Equal<typeof runInTransaction extends keyof Database ? true : false, false>>()

    await customDatabase.transaction(async (transactionDatabase) => {
      expectType<Equal<typeof transactionDatabase, Database<'custom'>>>()
      expectType<
        Equal<'customMethod' extends keyof typeof transactionDatabase ? true : false, false>
      >()
    })

    let request: DataManipulationRequest = {
      operation: { kind: 'raw', sql: { text: 'select 1', values: [] } },
    }
    void request
  })

  it.skip('exposes Query generics as column and row output maps', () => {
    let accountQuery = db.query(accounts)

    type QueryType = typeof accountQuery
    type QuerySource = QueryType extends Query<infer source, any, any, any, any> ? source : never
    type QueryColumns =
      QueryType extends Query<any, infer columnTypes, any, any, any> ? columnTypes : never
    type QueryRow = QueryType extends Query<any, any, infer row, any, any> ? row : never
    type QueryTableName = QuerySource extends QueryTableInput<infer name, any, any> ? name : never
    type QueryPrimaryKey = QuerySource extends QueryTableInput<any, any, infer key> ? key : never
    type QueryBinding =
      QueryType extends Query<any, any, any, any, infer queryPhase>
        ? queryPhase extends { binding: infer binding }
          ? binding
          : never
        : never
    type DatabaseQueryMethod = Database['query']
    type QueryFromTableAlias = QueryForTable<typeof accounts>
    type QueryMethodReturnsBoundQuery = DatabaseQueryMethod extends (
      ...args: any[]
    ) => Query<any, any, any, any, { binding: 'bound'; mode: 'all' }>
      ? true
      : false
    type QueryColumnsFromAlias = QueryColumnTypesForTable<typeof accounts>
    type AccountsReference = TableReference<typeof accounts>
    type AccountsReferenceColumns = keyof AccountsReference['columns'] & string

    type ExpectedColumns = {
      id: number
      email: string
      status: string
      'accounts.id': number
      'accounts.email': string
      'accounts.status': string
    }
    type ExpectedRow = {
      id: number
      email: string
      status: string
    }

    expectType<Equal<QueryColumns, ExpectedColumns>>()
    expectType<Equal<QueryRow, ExpectedRow>>()
    expectType<Equal<QueryTableName, 'accounts'>>()
    expectType<Equal<QueryPrimaryKey, readonly ['id']>>()
    expectType<Equal<QueryType, QueryFromTableAlias>>()
    expectType<Equal<PublicAnyQuery, AnyQuery>>()
    expectType<Equal<QueryMethodReturnsBoundQuery, true>>()
    expectType<Equal<QueryBinding, 'bound'>>()
    expectType<Equal<QueryColumns, QueryColumnsFromAlias>>()
    expectType<Equal<AccountsReference['kind'], 'table'>>()
    expectType<Equal<AccountsReference['name'], 'accounts'>>()
    expectType<Equal<AccountsReference['primaryKey'], readonly ['id']>>()
    expectType<Equal<AccountsReferenceColumns, 'email' | 'id' | 'status'>>()
  })

  it.skip('types query(table) and db.exec(...) for unbound queries in every execution mode', async () => {
    let unbound = query(accounts).where({ status: 'active' })
    let firstQuery = query(accounts).first()
    let updateQuery = query(accounts).where({ status: 'inactive' }).update({ status: 'active' })
    let rows = await db.exec(unbound)
    let first = await db.exec(firstQuery)
    let found = await db.exec(query(accounts).find(1))
    let count = await db.exec(query(accounts).count())
    let exists = await db.exec(query(accounts).where({ status: 'active' }).exists())
    let insertResult = await db.exec(
      query(accounts).insert({ id: 3, email: 'c@example.com', status: 'inactive' }),
    )
    let insertManyResult = await db.exec(
      query(accounts).insertMany([
        { id: 4, email: 'd@example.com', status: 'archived' },
        { id: 5, email: 'e@example.com', status: 'active' },
      ]),
    )
    let updateResult = await db.exec(updateQuery)
    let deleteResult = await db.exec(query(accounts).where({ id: 4 }).delete())
    let upsertResult = await db.exec(
      query(accounts).upsert(
        { id: 6, email: 'f@example.com', status: 'active' },
        { conflictTarget: ['id'] },
      ),
    )

    type Unbound = typeof unbound
    type FirstQuery = typeof firstQuery
    type UpdateQuery = typeof updateQuery
    type UnboundBinding =
      Unbound extends Query<any, any, any, any, infer queryPhase>
        ? queryPhase extends { binding: infer binding }
          ? binding
          : never
        : never
    type FirstMode =
      FirstQuery extends Query<any, any, any, any, infer queryPhase>
        ? queryPhase extends { mode: infer mode }
          ? mode
          : never
        : never
    type UpdateMode =
      UpdateQuery extends Query<any, any, any, any, infer queryPhase>
        ? queryPhase extends { mode: infer mode }
          ? mode
          : never
        : never
    type Row = (typeof rows)[number]

    expectType<Equal<typeof first, { id: number; email: string; status: string } | null>>()
    expectType<Equal<typeof found, { id: number; email: string; status: string } | null>>()
    expectType<Equal<typeof count, number>>()
    expectType<Equal<typeof exists, boolean>>()
    expectType<
      Equal<
        typeof insertResult,
        | WriteResult
        | WriteRowResult<{
            id: number
            email: string
            status: string
          }>
      >
    >()
    expectType<
      Equal<
        typeof insertManyResult,
        | WriteResult
        | WriteRowsResult<{
            id: number
            email: string
            status: string
          }>
      >
    >()
    expectType<
      Equal<
        typeof updateResult,
        | WriteResult
        | WriteRowsResult<{
            id: number
            email: string
            status: string
          }>
      >
    >()
    expectType<
      Equal<
        typeof deleteResult,
        | WriteResult
        | WriteRowsResult<{
            id: number
            email: string
            status: string
          }>
      >
    >()
    expectType<
      Equal<
        typeof upsertResult,
        | WriteResult
        | WriteRowResult<{
            id: number
            email: string
            status: string
          }>
      >
    >()
    expectType<Equal<UnboundBinding, 'unbound'>>()
    expectType<Equal<FirstMode, 'first'>>()
    expectType<Equal<UpdateMode, 'update'>>()
    expectType<Equal<Row['id'], number>>()
    expectType<Equal<Row['email'], string>>()

    // @ts-expect-error unbound queries do not expose all()
    query(accounts).all()
    // @ts-expect-error terminal queries do not expose builder methods
    query(accounts).first().where({ id: 1 })
    // @ts-expect-error terminal queries do not expose builder methods
    query(accounts).update({ status: 'active' }).limit(1)
    // @ts-expect-error values are only accepted for raw SQL exec()
    db.exec(query(accounts), [])
    // @ts-expect-error db.exec only accepts Query values or raw SQL
    db.exec({ kind: 'count' })
  })

  it.skip('narrows select() result types while preserving relation types', async () => {
    let rows = await db.query(accounts).select('id').with({ projects: accountProjects }).all()

    type Row = (typeof rows)[number]
    expectType<Equal<Row['id'], number>>()
    expectType<Equal<Row['projects'][number]['id'], number>>()
    expectType<Equal<Row['projects'][number]['account_id'], number>>()
    expectType<Equal<Row['projects'][number]['archived'], boolean>>()

    // @ts-expect-error select('id') should not expose non-selected account columns
    void rows[0].email
  })

  it.skip('supports typed alias select() and joined order/group columns', async () => {
    let rows = await db
      .query(accounts)
      .join(projects, eq(accounts.id, projects.account_id))
      .select({
        accountId: accounts.id,
        accountEmail: accounts.email,
        projectId: projects.id,
        projectArchived: projects.archived,
      })
      .orderBy(projects.id, 'asc')
      .all()

    let groupedCount = await db
      .query(accounts)
      .join(projects, eq(accounts.id, projects.account_id))
      .groupBy(projects.account_id)
      .having(eq(projects.account_id, 1))
      .count()

    type Row = (typeof rows)[number]
    expectType<Equal<Row['accountId'], number>>()
    expectType<Equal<Row['accountEmail'], string>>()
    expectType<Equal<Row['projectId'], number>>()
    expectType<Equal<Row['projectArchived'], boolean>>()
    expectType<Equal<typeof groupedCount, number>>()

    // @ts-expect-error alias select should not expose original source column names
    void rows[0].email

    db.query(accounts)
      .join(projects, eq(accounts.id, projects.account_id))
      // @ts-expect-error unknown joined column for orderBy
      .orderBy(projects.nope)
    db.query(accounts)
      .join(projects, eq(accounts.id, projects.account_id))
      // @ts-expect-error unknown joined column for groupBy
      .groupBy(projects.nope)
    db.query(accounts)
      .join(projects, eq(accounts.id, projects.account_id))
      // @ts-expect-error unknown source column in alias selection
      .select({ bad: projects.nope })
  })

  it.skip('enforces typed keys for where/having/join/relation filters', async () => {
    let filtered = await db.query(accounts).where({ status: 'active' }).all()
    let groupedCount = await db
      .query(accounts)
      .groupBy('status')
      .having({ status: 'active' })
      .count()
    let joined = await db
      .query(accounts)
      .join(projects, eq(accounts.id, projects.account_id))
      .where(eq(projects.archived, false))
      .all()
    let withRelations = await db
      .query(accounts)
      .with({ projects: accountProjects.where({ archived: false }) })
      .all()

    expectType<Equal<(typeof filtered)[number]['status'], string>>()
    expectType<Equal<typeof groupedCount, number>>()
    expectType<Equal<(typeof joined)[number]['id'], number>>()
    expectType<Equal<(typeof withRelations)[number]['projects'][number]['archived'], boolean>>()

    // @ts-expect-error unknown predicate key
    db.query(accounts).where({ not_a_column: 'active' })
    // @ts-expect-error unknown predicate key
    db.query(accounts).having({ not_a_column: 'active' })
    // @ts-expect-error join predicate key must be from source or target table
    db.query(accounts).join(projects, eq('not_a_column', true))
    // @ts-expect-error right-hand column reference must be from source or target table
    db.query(accounts).join(projects, eq(accounts.id, tasks.id))
    // @ts-expect-error relation predicate key must be from relation target table
    accountProjects.where({ not_a_column: true })
  })

  it.skip('keeps findOne/findMany where and orderBy typing symmetric for single-table queries', async () => {
    let first = await db.find(accounts, 1)
    let active = await db.findOne(accounts, {
      where: { status: 'active' },
      orderBy: ['accounts.id', 'asc'],
    })
    let rows = await db.findMany(accounts, {
      where: eq('status', 'active'),
      orderBy: [
        ['status', 'asc'],
        ['id', 'desc'],
      ],
      with: { projects: accountProjects },
    })
    let count = await db.count(accounts, { where: { status: 'active' } })

    expectType<Equal<typeof first, { id: number; email: string; status: string } | null>>()
    expectType<Equal<typeof active, { id: number; email: string; status: string } | null>>()
    expectType<Equal<typeof count, number>>()

    type Row = (typeof rows)[number]
    expectType<Equal<Row['projects'][number]['id'], number>>()
    expectType<Equal<Row['projects'][number]['account_id'], number>>()
    expectType<Equal<Row['projects'][number]['archived'], boolean>>()

    // @ts-expect-error unknown where key
    db.findOne(accounts, { where: { not_a_column: 'active' } })
    // @ts-expect-error unknown orderBy column
    db.findMany(accounts, { orderBy: ['not_a_column', 'asc'] })
    db.findMany(accounts, {
      orderBy: [
        ['id', 'asc'],
        // @ts-expect-error unknown orderBy column in tuple list
        ['not_a_column', 'desc'],
      ],
    })
    // @ts-expect-error unknown where key
    db.count(accounts, { where: { not_a_column: 'active' } })
    // @ts-expect-error orderBy is not supported by db.count()
    db.count(accounts, { orderBy: ['id', 'asc'] })
    // @ts-expect-error limit is not supported by db.count()
    db.count(accounts, { limit: 1 })
    // @ts-expect-error offset is not supported by db.count()
    db.count(accounts, { offset: 1 })
  })

  it.skip('keeps update/delete helper typing symmetric for single-table queries', async () => {
    let updated = await db.update(
      accounts,
      1,
      { status: 'inactive' },
      { with: { projects: accountProjects } },
    )
    let updateManyResult = await db.updateMany(
      accounts,
      { status: 'active' },
      {
        where: { status: 'inactive' },
        orderBy: ['id', 'asc'],
        limit: 1,
      },
    )
    let deleted = await db.delete(accounts, 2)
    let deleteManyResult = await db.deleteMany(accounts, {
      where: eq('status', 'active'),
      orderBy: [['id', 'desc']],
      limit: 1,
    })

    expectType<Equal<(typeof updated)['id'], number>>()
    expectType<Equal<(typeof updated)['projects'][number]['id'], number>>()
    expectType<Equal<typeof updateManyResult, WriteResult>>()
    expectType<Equal<typeof deleted, boolean>>()
    expectType<Equal<typeof deleteManyResult, WriteResult>>()

    // @ts-expect-error unknown update key
    db.update(accounts, 1, { not_a_column: 'x' })
    // @ts-expect-error unknown where key
    db.updateMany(accounts, { status: 'active' }, { where: { not_a_column: 'x' } })
    db.updateMany(
      accounts,
      { status: 'active' },
      {
        where: { status: 'active' },
        // @ts-expect-error unknown orderBy key
        orderBy: ['nope', 'asc'],
      },
    )
    // @ts-expect-error unknown where key
    db.deleteMany(accounts, { where: { not_a_column: 'x' } })
    // @ts-expect-error unknown orderBy key
    db.deleteMany(accounts, { where: { status: 'active' }, orderBy: [['nope', 'asc']] })
  })

  it.skip('supports typed create/createMany helper return modes', async () => {
    let createResult = await db.create(accounts, {
      id: 2,
      email: 'b@example.com',
      status: 'active',
    })
    let created = await db.create(
      accounts,
      {
        id: 3,
        email: 'c@example.com',
        status: 'inactive',
      },
      {
        returnRow: true,
        with: { projects: accountProjects },
      },
    )
    let createManyResult = await db.createMany(accounts, [
      { id: 4, email: 'd@example.com', status: 'active' },
      { id: 5, email: 'e@example.com', status: 'inactive' },
    ])
    let createdRows = await db.createMany(
      accounts,
      [{ id: 6, email: 'f@example.com', status: 'active' }],
      { returnRows: true },
    )

    expectType<Equal<typeof createResult, WriteResult>>()
    expectType<Equal<typeof createManyResult, WriteResult>>()
    expectType<Equal<(typeof created)['id'], number>>()
    expectType<Equal<(typeof created)['projects'][number]['id'], number>>()
    expectType<Equal<(typeof createdRows)[number]['id'], number>>()
    expectType<Equal<(typeof createdRows)[number]['email'], string>>()

    // @ts-expect-error unknown insert key
    db.create(accounts, { not_a_column: 'x' })
    db.create(
      accounts,
      { id: 7, email: 'g@example.com', status: 'active' },
      // @ts-expect-error with is only supported when returnRow: true
      { with: { projects: accountProjects } },
    )
    // @ts-expect-error unknown createMany insert key
    db.createMany(accounts, [{ not_a_column: 'x' }])
    db.createMany(
      accounts,
      [{ id: 8, email: 'h@example.com', status: 'active' }],
      // @ts-expect-error invalid createMany option key
      { returnRow: true },
    )
  })
})
