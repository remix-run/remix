import type {
  ColumnDefinition,
  DataManipulationOperation,
  DataManipulationResult,
  DatabaseCapabilities,
  DatabaseDriver,
  TableRef,
  TransactionOptions,
  TransactionToken,
} from './driver.ts'
import type { ColumnBuilder } from './column.ts'
import { DataTableDatabaseError, DataTableQueryError } from './errors.ts'
import {
  executeOperation,
  runInTransaction,
  type QueryExecutionContext,
} from './database/execution-context.ts'
import {
  asQueryTableInput,
  getPrimaryKeyWhere,
  getPrimaryKeyWhereFromRow,
  normalizeOrderByInput,
  resolveCreateRowWhere,
  toWriteResult,
} from './database/helpers.ts'
import { decodeResultRows, encodeOperationValues } from './database/column-values.ts'
import { executeQuery } from './database/query-execution.ts'
import type {
  AnyQuery,
  BoundQueryPhase,
  Query as QueryObject,
  QueryExecutionResult,
} from './query.ts'
import { bindQueryRuntime, query as createQuery } from './query.ts'
import type { ColumnInput, NormalizeColumnInput, TableMetadataLike } from './references.ts'
import type {
  DatabaseMigrateOptions,
  DatabaseMigrationStatusOptions,
  DatabaseResetOptions,
  MigrateResult,
  Migrations,
  MigrationStatusEntry,
} from './migrations.ts'
import { createMigrationRunner } from './migrations/runner.ts'
import type { SqlStatement } from './sql.ts'
import { isSqlStatement, rawSql } from './sql.ts'
import type {
  AnyRelation,
  AnyTable,
  LoadedRelationMap,
  OrderDirection,
  PrimaryKeyInput,
  TableName,
  TablePrimaryKey,
  TableRow,
  TableRowWith,
  TableValidate,
  tableMetadataKey,
  TimestampConfig,
} from './table.ts'
import { getTableName } from './table.ts'
import type { Pretty } from './types.ts'
import type { WhereInput } from './operators.ts'

export type TableColumnName<table extends AnyTable> = keyof TableRow<table> & string
export type QualifiedTableColumnName<table extends AnyTable> =
  `${TableName<table>}.${TableColumnName<table>}`
export type QueryColumnName<table extends AnyTable> =
  | TableColumnName<table>
  | QualifiedTableColumnName<table>

type RowColumnName<row extends Record<string, unknown>> = keyof row & string
type QualifiedRowColumnName<
  tableName extends string,
  row extends Record<string, unknown>,
> = `${tableName}.${RowColumnName<row>}`

export type QueryColumnTypeMapFromRow<
  tableName extends string,
  row extends Record<string, unknown>,
> = {
  [column in
    | RowColumnName<row>
    | QualifiedRowColumnName<tableName, row>]: column extends RowColumnName<row>
    ? row[column]
    : column extends `${tableName}.${infer name extends RowColumnName<row>}`
      ? row[name]
      : never
}

export type QueryColumnTypeMap<table extends AnyTable> = Pretty<
  QueryColumnTypeMapFromRow<TableName<table>, TableRow<table>>
>

export type MergeColumnTypeMaps<
  left extends Record<string, unknown>,
  right extends Record<string, unknown>,
> = Pretty<{
  [column in Extract<keyof left | keyof right, string>]: column extends keyof right
    ? column extends keyof left
      ? left[column] | right[column]
      : right[column]
    : column extends keyof left
      ? left[column]
      : never
}>

export type QueryColumns<columnTypes extends Record<string, unknown>> = Extract<
  keyof columnTypes,
  string
>

export type QueryColumnInput<columnTypes extends Record<string, unknown>> = ColumnInput<
  QueryColumns<columnTypes>
>

export type SelectedAliasRow<
  columnTypes extends Record<string, unknown>,
  selection extends Record<string, QueryColumnInput<columnTypes>>,
> = Pretty<{
  [alias in keyof selection]: NormalizeColumnInput<selection[alias]> extends keyof columnTypes
    ? columnTypes[NormalizeColumnInput<selection[alias]>]
    : never
}>

export type RelationMapForSourceName<tableName extends string> = Record<
  string,
  AnyRelation & {
    sourceTable: {
      [tableMetadataKey]: {
        name: tableName
      }
    }
  }
>

export type PrimaryKeyInputForRow<
  row extends Record<string, unknown>,
  primaryKey extends readonly string[],
> = primaryKey extends readonly [infer column extends keyof row & string]
  ? row[column]
  : {
      [column in primaryKey[number] & keyof row]: row[column]
    }

export type ReturningInput<row extends Record<string, unknown>> = '*' | (keyof row & string)[]

/**
 * Table-like metadata accepted by `database.query()`.
 */
export type QueryTableInput<
  tableName extends string,
  row extends Record<string, unknown>,
  primaryKey extends readonly (keyof row & string)[],
> = TableMetadataLike<
  tableName,
  {
    [column in keyof row & string]: ColumnBuilder<row[column]>
  },
  primaryKey,
  TimestampConfig | null
> & {
  [tableMetadataKey]: {
    name: tableName
    columns: {
      [column in keyof row & string]: ColumnBuilder<row[column]>
    }
    primaryKey: primaryKey
    timestamps: TimestampConfig | null
    columnDefinitions: Record<string, ColumnDefinition>
    validate?: TableValidate<Record<string, unknown>>
  }
} & Record<string, unknown>

/**
 * Result metadata for write operations that do not return rows.
 */
export type WriteResult = {
  affectedRows: number
  insertId?: unknown
}

/**
 * Result metadata for write operations that return multiple rows.
 */
export type WriteRowsResult<row> = {
  affectedRows: number
  insertId?: unknown
  rows: row[]
}

/**
 * Result metadata for write operations that return a single row.
 */
export type WriteRowResult<row> = {
  affectedRows: number
  insertId?: unknown
  row: row | null
}

/**
 * Queryable column type map for a concrete table.
 */
export type QueryColumnTypesForTable<table extends AnyTable> = QueryColumnTypeMap<table>

/**
 * Query type produced for a concrete table.
 */
export type QueryForTable<
  table extends AnyTable,
  loaded extends Record<string, unknown> = {},
> = QueryObject<
  QueryTableInput<TableName<table>, TableRow<table>, TablePrimaryKey<table>>,
  QueryColumnTypesForTable<table>,
  TableRow<table>,
  loaded,
  BoundQueryPhase<'all'>
>

/**
 * Column names accepted in single-table queries.
 */
export type SingleTableColumn<table extends AnyTable> = QueryColumns<QueryColumnTypeMap<table>>

/**
 * `where` input accepted in single-table queries.
 */
export type SingleTableWhere<table extends AnyTable> = WhereInput<SingleTableColumn<table>>

/**
 * Tuple form accepted by `orderBy` for a single table.
 */
export type OrderByTuple<table extends AnyTable> = [
  column: SingleTableColumn<table>,
  direction?: OrderDirection,
]

/**
 * `orderBy` input accepted in single-table queries.
 */
export type OrderByInput<table extends AnyTable> = OrderByTuple<table> | OrderByTuple<table>[]

/**
 * Options for loading many rows from a table.
 */
export type FindManyOptions<
  table extends AnyTable,
  relations extends RelationMapForSourceName<TableName<table>> = {},
> = {
  where?: SingleTableWhere<table>
  orderBy?: OrderByInput<table>
  limit?: number
  offset?: number
  with?: relations
}

/**
 * Options for loading a single row from a table.
 */
export type FindOneOptions<
  table extends AnyTable,
  relations extends RelationMapForSourceName<TableName<table>> = {},
> = Omit<FindManyOptions<table, relations>, 'limit' | 'offset'> & {
  where: SingleTableWhere<table>
}

/**
 * Options for updating a single row.
 */
export type UpdateOptions<
  table extends AnyTable,
  relations extends RelationMapForSourceName<TableName<table>> = {},
> = {
  touch?: boolean
  with?: relations
}

/**
 * Options for updating many rows.
 */
export type UpdateManyOptions<table extends AnyTable> = {
  where: SingleTableWhere<table>
  orderBy?: OrderByInput<table>
  limit?: number
  offset?: number
  touch?: boolean
}

/**
 * Options for deleting many rows.
 */
export type DeleteManyOptions<table extends AnyTable> = {
  where: SingleTableWhere<table>
  orderBy?: OrderByInput<table>
  limit?: number
  offset?: number
}

/**
 * Options for counting rows.
 */
export type CountOptions<table extends AnyTable> = {
  where?: SingleTableWhere<table>
}

/**
 * Options for create operations that return only write metadata.
 */
export type CreateResultOptions = {
  touch?: boolean
  returnRow?: false
}

/**
 * Options for create operations that return the inserted row.
 */
export type CreateRowOptions<
  table extends AnyTable,
  relations extends RelationMapForSourceName<TableName<table>> = {},
> = {
  touch?: boolean
  with?: relations
  returnRow: true
}

/**
 * Options for bulk-create operations that return only write metadata.
 */
export type CreateManyResultOptions = {
  touch?: boolean
  returnRows?: false
}

/**
 * Options for bulk-create operations that return inserted rows.
 */
export type CreateManyRowsOptions = {
  touch?: boolean
  returnRows: true
}

type SavepointCounter = {
  value: number
}

type TransactionLifecycle = {
  closed: boolean
}

type TransactionScopeStore = {
  getStore(): Map<TransactionToken, Database<any>> | undefined
  run<result>(
    store: Map<TransactionToken, Database<any>>,
    callback: () => Promise<result>,
  ): Promise<result>
}

let transactionScopeStore: TransactionScopeStore | null | undefined
let loadingTransactionScopeStore: Promise<TransactionScopeStore | null> | undefined

async function loadTransactionScopeStore(): Promise<TransactionScopeStore | null> {
  if (transactionScopeStore !== undefined) return transactionScopeStore
  if (!loadingTransactionScopeStore) {
    loadingTransactionScopeStore = import('node:async_hooks')
      .then((mod) => {
        transactionScopeStore = new mod.AsyncLocalStorage<Map<TransactionToken, Database<any>>>()
        return transactionScopeStore
      })
      .catch(() => {
        transactionScopeStore = null
        return null
      })
  }
  return loadingTransactionScopeStore
}

function runWithTransactionScope<result>(
  store: TransactionScopeStore | null,
  token: TransactionToken,
  database: Database<any>,
  callback: () => Promise<result>,
): Promise<result> {
  if (!store) return callback()
  let next = new Map(store.getStore())
  next.set(token, database)
  return store.run(next, callback)
}

/** Options shared by database instances. */
export interface DatabaseOptions {
  /** Clock function used for auto-managed timestamps. */
  now?: () => unknown
}

type DatabaseInternalState = {
  token?: TransactionToken
  savepointCounter: SavepointCounter
  lifecycle?: TransactionLifecycle
}

/**
 * High-level database runtime used to query and manage a database.
 *
 * Database dialects extend this class and provide a {@link DatabaseDriver} to the constructor.
 * The driver owns SQL execution, transactions, and connection lifecycle while this class provides
 * the shared query, persistence, and migration APIs.
 */
export class Database<dialect extends string = string> {
  #driver: DatabaseDriver<dialect>
  #executionContext: QueryExecutionContext<dialect>
  #token?: TransactionToken
  #now: () => unknown
  #savepointCounter: SavepointCounter
  #lifecycle?: TransactionLifecycle
  #closed = false
  #savepointQueue: Promise<void> = Promise.resolve()

  /**
   * Creates a database backed by a driver.
   * @param driver Low-level database engine integration.
   * @param options Database runtime options.
   */
  constructor(driver: DatabaseDriver<dialect>, options?: DatabaseOptions) {
    this.#driver = driver
    this.#now = options?.now ?? defaultNow
    this.#savepointCounter = { value: 0 }

    let database = this
    this.#executionContext = {
      get capabilities() {
        return database.capabilities
      },
      get inTransaction() {
        return database.#token !== undefined
      },
      now() {
        return database.now()
      },
      [executeOperation](operation) {
        return database.#executeOperation(operation)
      },
      [runInTransaction](callback, transactionOptions) {
        return database.#runInTransaction(
          (transactionDatabase) => callback(transactionDatabase.#executionContext),
          transactionOptions,
        )
      },
    }
  }

  static #createInternalDatabase<dialect extends string>(
    driver: DatabaseDriver<dialect>,
    options: DatabaseOptions | undefined,
    internal: DatabaseInternalState,
  ): Database<dialect> {
    let database = new Database(driver, options)
    database.#token = internal.token
    database.#savepointCounter = internal.savepointCounter
    database.#lifecycle = internal.lifecycle
    return database
  }

  /** Stable identifier for the SQL dialect. */
  get dialect(): dialect {
    return this.#driver.dialect
  }

  /** Immutable feature flags used by shared query and migration behavior. */
  get capabilities(): DatabaseCapabilities {
    return this.#driver.capabilities
  }

  /**
   * Executes a migration or raw multi-statement SQL script.
   *
   * The script text is executed as supplied without escaping; do not pass or concatenate
   * untrusted input into `sql`.
   *
   * @param sql SQL script to execute.
   * @returns A promise that resolves when execution completes.
   */
  executeScript(sql: string): Promise<void> {
    this.#assertTransactionOpen()
    return this.#driver.executeScript(sql, this.#token)
  }

  /**
   * Reports whether a table exists.
   * @param table Table to inspect.
   * @returns A promise that resolves to `true` when the table exists.
   */
  hasTable(table: TableRef): Promise<boolean> {
    this.#assertTransactionOpen()
    return this.#driver.hasTable(table, this.#token)
  }

  /**
   * Reports whether a column exists on a table.
   * @param table Table to inspect.
   * @param column Column name to inspect.
   * @returns A promise that resolves to `true` when the column exists.
   */
  hasColumn(table: TableRef, column: string): Promise<boolean> {
    this.#assertTransactionOpen()
    return this.#driver.hasColumn(table, column, this.#token)
  }

  /**
   * Closes resources owned by this database.
   * @returns A promise that resolves when owned resources have been released.
   */
  async close(): Promise<void> {
    this.#assertLifecycleOperationAllowed('close')
    await this.#driver.close()
  }

  /**
   * Destructively recreates the configured database.
   * @returns A promise that resolves when the database is ready for use.
   */
  async wipe(): Promise<void> {
    this.#assertLifecycleOperationAllowed('wipe')
    await this.#driver.wipe()
  }

  /**
   * Applies or reverts migrations in order.
   *
   * @param migrations Migration descriptors or registry to apply.
   * @param options Migration direction, bound, dry-run, and journal configuration.
   * @returns The migrations applied or reverted by this run and their SQL scripts.
   */
  async migrate(migrations: Migrations, options?: DatabaseMigrateOptions): Promise<MigrateResult> {
    this.#assertLifecycleOperationAllowed('migrate')
    let { direction = 'up', journalTable, ...migrateOptions } = options ?? {}
    let runner = createMigrationRunner(this.#driver, migrations, { journalTable })
    return direction === 'up' ? runner.up(migrateOptions) : runner.down(migrateOptions)
  }

  /**
   * Reports the current state of the provided migrations.
   *
   * @param migrations Migration descriptors or registry to inspect.
   * @param options Migration journal configuration.
   * @returns Status entries for the provided migrations.
   */
  async migrationStatus(
    migrations: Migrations,
    options: DatabaseMigrationStatusOptions = {},
  ): Promise<MigrationStatusEntry[]> {
    this.#assertLifecycleOperationAllowed('migrationStatus')
    let runner = createMigrationRunner(this.#driver, migrations, options)
    return runner.status()
  }

  /**
   * Wipes the database, applies migrations, and optionally seeds data.
   *
   * @param options Migrations and optional seed function used to rebuild the database.
   * @returns A promise that resolves when the database has been rebuilt.
   */
  async reset(options: DatabaseResetOptions): Promise<void> {
    this.#assertLifecycleOperationAllowed('reset')
    await this.wipe()
    await this.migrate(options.migrations, { journalTable: options.journalTable })
    await options.seed?.(this)
  }

  #assertLifecycleOperationAllowed(
    method: 'close' | 'migrate' | 'migrationStatus' | 'reset' | 'wipe',
  ): void {
    if (this.#token) {
      throw new DataTableQueryError(
        'Cannot call ' + method + '() from a transaction-scoped database',
      )
    }
  }

  now(): unknown {
    return this.#now()
  }

  query<
    tableName extends string,
    row extends Record<string, unknown>,
    primaryKey extends readonly (keyof row & string)[],
  >(
    table: QueryTableInput<tableName, row, primaryKey>,
  ): QueryObject<
    QueryTableInput<tableName, row, primaryKey>,
    Pretty<QueryColumnTypeMapFromRow<tableName, row>>,
    row,
    {},
    BoundQueryPhase<'all'>
  > {
    return createQuery(table)[bindQueryRuntime](this) as QueryObject<
      QueryTableInput<tableName, row, primaryKey>,
      Pretty<QueryColumnTypeMapFromRow<tableName, row>>,
      row,
      {},
      BoundQueryPhase<'all'>
    >
  }

  create<table extends AnyTable>(
    table: table,
    values: Partial<TableRow<table>>,
    options?: CreateResultOptions,
  ): Promise<WriteResult>
  create<table extends AnyTable, relations extends RelationMapForSourceName<TableName<table>> = {}>(
    table: table,
    values: Partial<TableRow<table>>,
    options: CreateRowOptions<table, relations>,
  ): Promise<TableRowWith<table, LoadedRelationMap<relations>>>
  async create<
    table extends AnyTable,
    relations extends RelationMapForSourceName<TableName<table>> = {},
  >(
    table: table,
    values: Partial<TableRow<table>>,
    options?: CreateResultOptions | CreateRowOptions<table, relations>,
  ): Promise<WriteResult | TableRowWith<table, LoadedRelationMap<relations>>> {
    let touch = options?.touch
    let query: QueryForTable<table> = this.query(asQueryTableInput(table))

    if (options?.returnRow !== true) {
      let result = await query.insert(values, { touch })
      return toWriteResult(result)
    }

    if (this.capabilities.returning) {
      let result = (await query.insert(values, {
        returning: '*',
        touch,
      })) as { row: TableRow<table> | null }
      let row = result.row

      if (!row) {
        throw new DataTableQueryError(
          'create({ returnRow: true }) failed to return an inserted row',
        )
      }

      if (!options.with) {
        return row as TableRowWith<table, LoadedRelationMap<relations>>
      }

      let where = getPrimaryKeyWhereFromRow(table, row)
      let loaded = await this.findOne(table, {
        where,
        with: options.with,
      })

      if (!loaded) {
        throw new DataTableQueryError('create({ returnRow: true }) failed to load inserted row')
      }

      return loaded
    }

    let insertResult = await query.insert(values, { touch })
    let where = resolveCreateRowWhere(table, values, toWriteResult(insertResult).insertId)
    let loaded = await this.findOne(table, {
      where,
      with: options.with,
    })

    if (!loaded) {
      throw new DataTableQueryError('create({ returnRow: true }) failed to load inserted row')
    }

    return loaded
  }

  createMany<table extends AnyTable>(
    table: table,
    values: Array<Partial<TableRow<table>>>,
    options?: CreateManyResultOptions,
  ): Promise<WriteResult>
  createMany<table extends AnyTable>(
    table: table,
    values: Array<Partial<TableRow<table>>>,
    options: CreateManyRowsOptions,
  ): Promise<TableRow<table>[]>
  async createMany<table extends AnyTable>(
    table: table,
    values: Array<Partial<TableRow<table>>>,
    options?: CreateManyResultOptions | CreateManyRowsOptions,
  ): Promise<WriteResult | TableRow<table>[]> {
    let query: QueryForTable<table> = this.query(asQueryTableInput(table))

    if (options?.returnRows === true) {
      if (!this.capabilities.returning) {
        throw new DataTableQueryError(
          'createMany({ returnRows: true }) is not supported by this database',
        )
      }

      let result = (await query.insertMany(values, {
        returning: '*',
        touch: options.touch,
      })) as { rows: TableRow<table>[] }

      return result.rows
    }

    let result = await query.insertMany(values, {
      touch: options?.touch,
    })

    return toWriteResult(result)
  }

  async find<
    table extends AnyTable,
    relations extends RelationMapForSourceName<TableName<table>> = {},
  >(
    table: table,
    value: PrimaryKeyInput<table>,
    options?: { with?: relations },
  ): Promise<TableRowWith<table, LoadedRelationMap<relations>> | null> {
    if (value == null) {
      return null
    }

    let query: QueryForTable<table> = this.query(asQueryTableInput(table))

    if (options?.with) {
      return query.with(options.with).find(value as any) as Promise<TableRowWith<
        table,
        LoadedRelationMap<relations>
      > | null>
    }

    return query.find(value as any) as Promise<TableRowWith<
      table,
      LoadedRelationMap<relations>
    > | null>
  }

  async findOne<
    table extends AnyTable,
    relations extends RelationMapForSourceName<TableName<table>> = {},
  >(
    table: table,
    options: FindOneOptions<table, relations>,
  ): Promise<TableRowWith<table, LoadedRelationMap<relations>> | null> {
    let query: QueryForTable<table> = this.query(asQueryTableInput(table)).where(options.where)
    let orderBy = normalizeOrderByInput(options.orderBy)

    for (let [column, direction] of orderBy) {
      query = query.orderBy(column, direction)
    }

    if (options.with) {
      return query.with(options.with).first() as Promise<TableRowWith<
        table,
        LoadedRelationMap<relations>
      > | null>
    }

    return query.first() as Promise<TableRowWith<table, LoadedRelationMap<relations>> | null>
  }

  async findMany<
    table extends AnyTable,
    relations extends RelationMapForSourceName<TableName<table>> = {},
  >(
    table: table,
    options?: FindManyOptions<table, relations>,
  ): Promise<Array<TableRowWith<table, LoadedRelationMap<relations>>>> {
    let query: QueryForTable<table> = this.query(asQueryTableInput(table))

    if (options?.where !== undefined) {
      query = query.where(options.where)
    }

    let orderBy = normalizeOrderByInput(options?.orderBy)
    for (let [column, direction] of orderBy) {
      query = query.orderBy(column, direction)
    }

    if (options?.limit !== undefined) {
      query = query.limit(options.limit)
    }

    if (options?.offset !== undefined) {
      query = query.offset(options.offset)
    }

    if (options?.with) {
      return query.with(options.with).all() as Promise<
        Array<TableRowWith<table, LoadedRelationMap<relations>>>
      >
    }

    return query.all() as Promise<Array<TableRowWith<table, LoadedRelationMap<relations>>>>
  }

  async count<table extends AnyTable>(
    table: table,
    options?: CountOptions<table>,
  ): Promise<number> {
    let query: QueryForTable<table> = this.query(asQueryTableInput(table))

    if (options?.where !== undefined) {
      query = query.where(options.where)
    }

    return query.count()
  }

  async update<
    table extends AnyTable,
    relations extends RelationMapForSourceName<TableName<table>> = {},
  >(
    table: table,
    value: PrimaryKeyInput<table>,
    changes: Partial<TableRow<table>>,
    options?: UpdateOptions<table, relations>,
  ): Promise<TableRowWith<table, LoadedRelationMap<relations>>> {
    let where = getPrimaryKeyWhere(table, value)

    if (this.capabilities.returning) {
      let updateResult = (await this.query(asQueryTableInput(table)).where(where).update(changes, {
        touch: options?.touch,
        returning: '*',
      })) as { rows: TableRow<table>[] }
      let updatedRow = updateResult.rows[0]

      if (!updatedRow) {
        throw new DataTableQueryError(
          'update() failed to find row for table "' + getTableName(table) + '"',
        )
      }

      if (!options?.with) {
        return updatedRow as TableRowWith<table, LoadedRelationMap<relations>>
      }

      let loaded = await this.findOne(table, {
        where: getPrimaryKeyWhereFromRow(table, updatedRow),
        with: options.with,
      })

      if (!loaded) {
        throw new DataTableQueryError(
          'update() failed to find row for table "' + getTableName(table) + '"',
        )
      }

      return loaded
    }

    await this.query(asQueryTableInput(table)).where(where).update(changes, {
      touch: options?.touch,
    })

    let loaded = await this.find(table, value, { with: options?.with })

    if (!loaded) {
      throw new DataTableQueryError(
        'update() failed to find row for table "' + getTableName(table) + '"',
      )
    }

    return loaded
  }

  async updateMany<table extends AnyTable>(
    table: table,
    changes: Partial<TableRow<table>>,
    options: UpdateManyOptions<table>,
  ): Promise<WriteResult> {
    let query: QueryForTable<table> = this.query(asQueryTableInput(table)).where(options.where)
    let orderBy = normalizeOrderByInput(options.orderBy)

    for (let [column, direction] of orderBy) {
      query = query.orderBy(column, direction)
    }

    if (options.limit !== undefined) {
      query = query.limit(options.limit)
    }

    if (options.offset !== undefined) {
      query = query.offset(options.offset)
    }

    let result = await query.update(changes, { touch: options.touch })
    return toWriteResult(result)
  }

  async delete<table extends AnyTable>(
    table: table,
    value: PrimaryKeyInput<table>,
  ): Promise<boolean> {
    let where = getPrimaryKeyWhere(table, value)
    let result = await this.query(asQueryTableInput(table)).where(where).delete()
    return toWriteResult(result).affectedRows > 0
  }

  async deleteMany<table extends AnyTable>(
    table: table,
    options: DeleteManyOptions<table>,
  ): Promise<WriteResult> {
    let query: QueryForTable<table> = this.query(asQueryTableInput(table)).where(options.where)
    let orderBy = normalizeOrderByInput(options.orderBy)

    for (let [column, direction] of orderBy) {
      query = query.orderBy(column, direction)
    }

    if (options.limit !== undefined) {
      query = query.limit(options.limit)
    }

    if (options.offset !== undefined) {
      query = query.offset(options.offset)
    }

    let result = await query.delete()
    return toWriteResult(result)
  }

  /**
   * Executes SQL text or a {@link SqlStatement} with bound parameter values.
   *
   * SQL text is executed as supplied without escaping. Do not pass or concatenate
   * untrusted input into `statement`; pass dynamic data through `values` or use
   * `sql` to compose statements with interpolated parameters.
   *
   * @param statement SQL text or statement to execute.
   * @param values Values to bind when `statement` is a string.
   * @returns The SQL execution result.
   */
  async exec(statement: string | SqlStatement, values?: unknown[]): Promise<DataManipulationResult>
  /**
   * Executes a query and returns its result.
   * @param input Query to execute.
   * @returns The result for the query's execution mode.
   */
  async exec<input extends AnyQuery>(input: input): Promise<QueryExecutionResult<input>>
  async exec<input extends AnyQuery>(
    statementOrInput: string | SqlStatement | input,
    values: unknown[] = [],
  ): Promise<DataManipulationResult | QueryExecutionResult<input>> {
    if (typeof statementOrInput === 'string' || isSqlStatement(statementOrInput)) {
      let sqlStatement = isSqlStatement(statementOrInput)
        ? statementOrInput
        : rawSql(statementOrInput, values)

      return this.#executeOperation({
        kind: 'raw',
        sql: sqlStatement,
      })
    }

    return executeQuery(this.#executionContext, statementOrInput)
  }

  /**
   * Executes `callback` inside a database transaction (or a nested savepoint when called on a
   * transaction-scoped `Database` handle).
   *
   * Concurrent sibling nested transactions on the same scope are serialized to preserve SQL's
   * strict LIFO savepoint stack. Direct writes on a parent transaction handle share the same
   * underlying connection and should run sequentially or inside their own nested transaction.
   *
   * @param callback Async work to run within the transaction scope.
   * @param options Optional driver transaction hints (applied on outer transactions).
   * @returns The value returned by `callback`.
   */
  transaction<result>(
    callback: (database: Database<dialect>) => Promise<result>,
    options?: TransactionOptions,
  ): Promise<result> {
    return this.#runInTransaction(callback, options)
  }

  #assertTransactionOpen(): void {
    if (this.#closed || this.#lifecycle?.closed) {
      throw new DataTableQueryError('Transaction is already closed')
    }
  }

  async #runInTransaction<result>(
    callback: (database: Database<dialect>) => Promise<result>,
    options?: TransactionOptions,
  ): Promise<result> {
    if (!this.#token) {
      let token = await this.#driver.beginTransaction(options)
      let store = await loadTransactionScopeStore()
      let lifecycle: TransactionLifecycle = { closed: false }
      let tx = Database.#createInternalDatabase(
        this.#driver,
        { now: this.#now },
        {
          token,
          savepointCounter: this.#savepointCounter,
          lifecycle,
        },
      )

      let result: result
      try {
        result = await runWithTransactionScope(store, token, tx, () => callback(tx))
      } catch (error) {
        lifecycle.closed = true
        try {
          await this.#driver.rollbackTransaction(token)
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            'Database transaction and rollback both failed',
            { cause: error },
          )
        }
        throw error
      }

      lifecycle.closed = true
      await this.#driver.commitTransaction(token)
      return result
    }

    this.#assertTransactionOpen()

    // When a nested callback reuses an ancestor transaction handle (including via internal
    // savepoints such as scoped updateMany/deleteMany), delegate to the active nested scope
    // instead of waiting on the ancestor's savepoint queue and deadlocking.
    let store = transactionScopeStore ?? (await loadTransactionScopeStore())
    let activeScope = store?.getStore()?.get(this.#token)
    if (activeScope !== undefined && activeScope !== this && !activeScope.#closed) {
      return activeScope.#runInTransaction(callback, options)
    }

    if (!this.capabilities.savepoints) {
      throw new DataTableQueryError('Nested transactions require database savepoint support')
    }

    // Serialize sibling savepoints on this transaction scope so SQL's LIFO savepoint stack
    // cannot be corrupted by concurrent nested transactions (e.g. Promise.all).
    let previous = this.#savepointQueue
    let releaseQueue = () => {}
    this.#savepointQueue = new Promise<void>((resolve) => {
      releaseQueue = resolve
    })

    await previous

    let failed = false
    try {
      this.#assertTransactionOpen()

      let savepointName = 'sp_' + String(this.#savepointCounter.value)
      this.#savepointCounter.value += 1

      await this.#driver.createSavepoint(this.#token, savepointName)
      this.#assertTransactionOpen()

      let nestedTx = Database.#createInternalDatabase(
        this.#driver,
        { now: this.#now },
        {
          token: this.#token,
          savepointCounter: this.#savepointCounter,
          lifecycle: this.#lifecycle,
        },
      )

      let result: result
      try {
        result = await runWithTransactionScope(store, this.#token, nestedTx, () =>
          callback(nestedTx),
        )
      } catch (error) {
        failed = true
        nestedTx.#closed = true
        let failures: unknown[] = [error]
        try {
          await this.#driver.rollbackToSavepoint(this.#token, savepointName)
        } catch (rollbackError) {
          failures.push(rollbackError)
        }
        try {
          await this.#driver.releaseSavepoint(this.#token, savepointName)
        } catch (releaseError) {
          failures.push(releaseError)
        }
        if (failures.length > 1) {
          throw new AggregateError(failures, 'Nested transaction cleanup failed', { cause: error })
        }
        throw error
      } finally {
        nestedTx.#closed = true
      }

      this.#assertTransactionOpen()
      await this.#driver.releaseSavepoint(this.#token, savepointName)
      return result
    } finally {
      if (failed) {
        // Yield past Promise.all + outer callback rejection hops so db.transaction()'s catch block
        // marks lifecycle.closed before any queued sibling wakes up.
        queueMicrotask(() => queueMicrotask(() => queueMicrotask(releaseQueue)))
      } else {
        releaseQueue()
      }
    }
  }

  async #executeOperation(operation: DataManipulationOperation): Promise<DataManipulationResult> {
    this.#assertTransactionOpen()
    // Encode outside the driver error wrapper so values JSON cannot represent report directly.
    let driverOperation = encodeOperationValues(operation)

    try {
      let result = await this.#driver.execute({
        operation: driverOperation,
        transaction: this.#token,
      })

      return decodeResultRows(this.#driver, operation, result)
    } catch (error) {
      throw new DataTableDatabaseError('Database execution failed', {
        cause: error,
        metadata: {
          dialect: this.dialect,
          operationKind: operation.kind,
        },
      })
    }
  }
}

function defaultNow(): Date {
  return new Date()
}
