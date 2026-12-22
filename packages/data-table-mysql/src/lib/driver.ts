import type {
  ColumnDefinition,
  DataManipulationOperation,
  DataManipulationRequest,
  DataManipulationResult,
  DatabaseDriver,
  SqlStatement,
  TableRef,
  TransactionOptions,
  TransactionToken,
} from '@remix-run/data-table'
import { AsyncLocalStorage } from 'node:async_hooks'

import { getTablePrimaryKey } from '@remix-run/data-table'
import mysql from 'mysql2/promise'
import type {
  Connection as MysqlConnection,
  Pool as MysqlPool,
  PoolConnection as MysqlPoolConnection,
  PoolOptions as MysqlPoolOptions,
  ResultSetHeader,
  RowDataPacket,
} from 'mysql2/promise'

import { compileMysqlOperation, quoteIdentifier } from './sql-compiler.ts'

type TransactionState = {
  connection: MysqlTransactionConnection
  releaseOnClose: boolean
}

type MysqlQueryRows = RowDataPacket[]
type MysqlQueryResultHeader = {
  affectedRows: number
  insertId: unknown
}
type MysqlTransactionConnection = MysqlConnection | MysqlPoolConnection
type MysqlQueryable = MysqlPool | MysqlTransactionConnection

export type MysqlDatabaseInput = string | MysqlPoolOptions | MysqlQueryable

const mysqlCapabilities = Object.freeze({
  returning: false,
  savepoints: true,
  upsert: true,
  transactionalDdl: false,
  migrationLock: true,
  concurrentQueries: false,
})

// Only a pool runs queries on separate connections. A single connection runs one query at a time.
const mysqlPoolCapabilities = Object.freeze({ ...mysqlCapabilities, concurrentQueries: true })

/** Database creation options used when wiping a config-backed MySQL driver. */
export interface MysqlDatabaseDriverOptions {
  /** Character set assigned to the recreated database. */
  characterSet?: string
  /** Collation assigned to the recreated database. */
  collation?: string
}

/**
 * MySQL database driver backed by a mysql-compatible client.
 */
export class MysqlDatabaseDriver implements DatabaseDriver<'mysql'> {
  /**
   * The SQL dialect identifier reported by this database.
   */
  get dialect(): 'mysql' {
    return 'mysql'
  }

  /**
   * Feature flags describing the MySQL behaviors supported by this database.
   */
  get capabilities() {
    return isMysqlPool(this.#client) ? mysqlPoolCapabilities : mysqlCapabilities
  }

  #config?: string | MysqlPoolOptions
  #client: MysqlQueryable
  #characterSet?: string
  #collation?: string
  #transactions = new Map<string, TransactionState>()
  #transactionCounter = 0
  #migrationLockQueue = Promise.resolve()
  #migrationLockStore = new AsyncLocalStorage<boolean>()
  #poolClosed = false

  constructor(config: MysqlDatabaseInput, options: MysqlDatabaseDriverOptions = {}) {
    if (isMysqlQueryable(config)) {
      this.#client = config
    } else {
      this.#config = config
      this.#client = createMysqlPool(config)
    }

    this.#characterSet = options.characterSet
    this.#collation = options.collation
  }

  /**
   * Compiles a data-manipulation operation to mysql SQL statements.
   * @param operation Operation to compile.
   * @returns Compiled SQL statements.
   */
  compileSql(operation: DataManipulationOperation): SqlStatement[] {
    let compiled = compileMysqlOperation(operation)
    return [{ text: compiled.text, values: compiled.values }]
  }

  /**
   * Decodes `boolean` columns, which MySQL stores as `tinyint(1)` and mysql2 returns as numbers.
   * @param value Value read from the database.
   * @param column Definition of the column the value was read from.
   * @returns The decoded value.
   */
  decodeValue(value: unknown, column: ColumnDefinition): unknown {
    if (column.type === 'boolean' && (typeof value === 'number' || typeof value === 'bigint')) {
      return Number(value) !== 0
    }

    return value
  }

  /**
   * Executes a mysql data-manipulation request.
   * @param request Request to execute.
   * @returns Execution result.
   */
  async execute(request: DataManipulationRequest): Promise<DataManipulationResult> {
    if (request.operation.kind === 'insertMany' && request.operation.values.length === 0) {
      return {
        affectedRows: 0,
        insertId: undefined,
        rows: request.operation.returning ? [] : undefined,
      }
    }

    let statements = this.compileSql(request.operation)
    let statement = statements[0]
    let client = this.#resolveClient(request.transaction)
    // An empty values array keeps mysql2 from scanning the formatted SQL for named placeholders.
    let [result] = await client.query(formatStatement(client, statement), [])

    if (isRowsResult(result)) {
      let rows = normalizeRows(result)

      if (request.operation.kind === 'count' || request.operation.kind === 'exists') {
        rows = normalizeCountRows(rows)
      }

      return { rows }
    }

    let header = normalizeHeader(result)

    return {
      affectedRows: header.affectedRows,
      insertId: normalizeInsertId(request.operation, header),
    }
  }

  /**
   * Executes a multi-statement mysql SQL script.
   *
   * mysql2 only accepts multi-statement scripts when the underlying connection
   * was created with `multipleStatements: true`.
   * @param sql SQL script to execute.
   * @param transaction Optional transaction token.
   * @returns A promise that resolves once execution completes.
   */
  async executeScript(sql: string, transaction?: TransactionToken): Promise<void> {
    let client = this.#resolveClient(transaction)
    await client.query(sql)
  }

  /**
   * Checks whether a table exists in mysql.
   * @param table Table reference to inspect.
   * @param transaction Optional transaction token.
   * @returns `true` when the table exists.
   */
  async hasTable(table: TableRef, transaction?: TransactionToken): Promise<boolean> {
    let schema = table.schema
    let sql = schema
      ? 'select exists(select 1 from information_schema.tables where table_schema = ? and table_name = ?) as `exists`'
      : 'select exists(select 1 from information_schema.tables where table_schema = database() and table_name = ?) as `exists`'
    let values = schema ? [schema, table.name] : [table.name]
    let client = this.#resolveClient(transaction)
    let [result] = await client.query(sql, values)

    if (!isRowsResult(result)) {
      return false
    }

    return toBooleanExists(result[0]?.exists)
  }

  /**
   * Checks whether a column exists in mysql.
   * @param table Table reference to inspect.
   * @param column Column name to look up.
   * @param transaction Optional transaction token.
   * @returns `true` when the column exists.
   */
  async hasColumn(
    table: TableRef,
    column: string,
    transaction?: TransactionToken,
  ): Promise<boolean> {
    let schema = table.schema
    let sql = schema
      ? 'select exists(select 1 from information_schema.columns where table_schema = ? and table_name = ? and column_name = ?) as `exists`'
      : 'select exists(select 1 from information_schema.columns where table_schema = database() and table_name = ? and column_name = ?) as `exists`'
    let values = schema ? [schema, table.name, column] : [table.name, column]
    let client = this.#resolveClient(transaction)
    let [result] = await client.query(sql, values)

    if (!isRowsResult(result)) {
      return false
    }

    return toBooleanExists(result[0]?.exists)
  }

  /**
   * Starts a mysql transaction.
   * @param options Transaction options.
   * @returns Transaction token.
   */
  async beginTransaction(options?: TransactionOptions): Promise<TransactionToken> {
    let releaseOnClose = false
    let connection: MysqlTransactionConnection

    if (isMysqlPool(this.#client)) {
      connection = await this.#client.getConnection()
      releaseOnClose = true
    } else {
      connection = this.#client
    }

    try {
      if (options?.isolationLevel) {
        await connection.query('set transaction isolation level ' + options.isolationLevel)
      }

      if (options?.readOnly !== undefined) {
        await connection.query(
          options.readOnly ? 'set transaction read only' : 'set transaction read write',
        )
      }

      await connection.beginTransaction()
    } catch (error) {
      if (releaseOnClose) {
        destroyMysqlConnection(connection)
      }
      throw error
    }

    this.#transactionCounter += 1
    let token = { id: 'tx_' + String(this.#transactionCounter) }

    this.#transactions.set(token.id, {
      connection,
      releaseOnClose,
    })

    return token
  }

  /**
   * Commits an open mysql transaction.
   * @param token Transaction token to commit.
   * @returns A promise that resolves when the transaction is committed.
   */
  async commitTransaction(token: TransactionToken): Promise<void> {
    let transaction = this.#transactions.get(token.id)

    if (!transaction) {
      throw new Error('Unknown transaction token: ' + token.id)
    }

    // Remove the token before awaiting COMMIT so no concurrent query can pipeline behind it.
    this.#transactions.delete(token.id)

    let failed = false
    try {
      await transaction.connection.commit()
    } catch (error) {
      failed = true
      throw error
    } finally {
      if (transaction.releaseOnClose) {
        if (failed) {
          destroyMysqlConnection(transaction.connection)
        } else if (isMysqlPoolConnection(transaction.connection)) {
          transaction.connection.release()
        }
      }
    }
  }

  /**
   * Rolls back an open mysql transaction.
   * @param token Transaction token to roll back.
   * @returns A promise that resolves when the transaction is rolled back.
   */
  async rollbackTransaction(token: TransactionToken): Promise<void> {
    let transaction = this.#transactions.get(token.id)

    if (!transaction) {
      throw new Error('Unknown transaction token: ' + token.id)
    }

    // Remove the token before awaiting ROLLBACK so no concurrent query can pipeline behind it.
    this.#transactions.delete(token.id)

    let failed = false
    try {
      await transaction.connection.rollback()
    } catch (error) {
      failed = true
      throw error
    } finally {
      if (transaction.releaseOnClose) {
        if (failed) {
          destroyMysqlConnection(transaction.connection)
        } else if (isMysqlPoolConnection(transaction.connection)) {
          transaction.connection.release()
        }
      }
    }
  }

  /**
   * Creates a savepoint in an open mysql transaction.
   * @param token Transaction token to use.
   * @param name Savepoint name.
   * @returns A promise that resolves when the savepoint is created.
   */
  async createSavepoint(token: TransactionToken, name: string): Promise<void> {
    let connection = this.#transactionConnection(token)
    await connection.query('savepoint ' + quoteIdentifier(name))
  }

  /**
   * Rolls back to a savepoint in an open mysql transaction.
   * @param token Transaction token to use.
   * @param name Savepoint name.
   * @returns A promise that resolves when the rollback completes.
   */
  async rollbackToSavepoint(token: TransactionToken, name: string): Promise<void> {
    let connection = this.#transactionConnection(token)
    await connection.query('rollback to savepoint ' + quoteIdentifier(name))
  }

  /**
   * Releases a savepoint in an open mysql transaction.
   * @param token Transaction token to use.
   * @param name Savepoint name.
   * @returns A promise that resolves when the savepoint is released.
   */
  async releaseSavepoint(token: TransactionToken, name: string): Promise<void> {
    let connection = this.#transactionConnection(token)
    await connection.query('release savepoint ' + quoteIdentifier(name))
  }

  /**
   * Destructively recreates the configured MySQL database.
   * @returns A promise that resolves when the database is ready for use.
   */
  async wipe(): Promise<void> {
    let config = this.#configOrThrow('wipe')
    this.#assertNoOpenTransactions('wipe')
    let database = resolveMysqlDatabaseName(config)
    await this.#closePool()
    let connection: MysqlConnection | undefined

    try {
      connection = await createMysqlConnection(toMysqlServerConfig(config))
      await connection.query('drop database if exists ' + quoteIdentifier(database))

      let sql = 'create database ' + quoteIdentifier(database)

      if (this.#characterSet) {
        sql += ' character set ' + quoteIdentifier(this.#characterSet)
      }

      if (this.#collation) {
        sql += ' collate ' + quoteIdentifier(this.#collation)
      }

      await connection.query(sql)
    } finally {
      try {
        await connection?.end()
      } finally {
        await this.#replacePool()
      }
    }
  }

  /** Closes a pool created from configuration. Supplied connections and pools remain caller-owned. */
  async close(): Promise<void> {
    this.#assertNoOpenTransactions('close')
    if (this.#config) {
      await this.#closePool()
    }
  }

  /**
   * Runs migration work on the mysql connection that owns the named lock.
   *
   * Lock acquisition waits up to 60 seconds and throws when the lock cannot
   * be acquired. Re-entering this method from inside `run` throws instead of
   * deadlocking, and a failed run destroys the reserved connection instead of
   * returning it to the pool.
   * @param name Logical migration lock name.
   * @param run Migration work to run with a connection-bound driver.
   * @returns The callback result.
   */
  async withMigrationLock<result>(
    name: string,
    run: (driver: DatabaseDriver<'mysql'>) => Promise<result>,
  ): Promise<result> {
    if (this.#migrationLockStore.getStore()) {
      throw new Error('MySQL migration lock is already held by this database')
    }

    let waitForPreviousLock = this.#migrationLockQueue
    let releaseQueue: () => void = () => undefined
    this.#migrationLockQueue = new Promise((resolve) => {
      releaseQueue = resolve
    })

    await waitForPreviousLock

    try {
      let releaseOnClose = false
      let connection: MysqlTransactionConnection

      if (isMysqlPool(this.#client)) {
        connection = await this.#client.getConnection()
        releaseOnClose = true
      } else {
        connection = this.#client
      }

      let driver = releaseOnClose ? new MysqlDatabaseDriver(connection) : this

      try {
        let value = await this.#migrationLockStore.run(true, () =>
          runWithMysqlMigrationLock(connection, name, driver, run),
        )

        if (releaseOnClose && isMysqlPoolConnection(connection)) {
          connection.release()
        }

        return value
      } catch (error) {
        // A failed run can leave the reserved connection dirty (open
        // transaction, still-held named lock), so destroy the connection
        // instead of returning it to the pool.
        if (releaseOnClose) {
          destroyMysqlConnection(connection)
        }

        throw error
      }
    } finally {
      releaseQueue()
    }
  }

  async #closePool(): Promise<void> {
    this.#transactions.clear()
    // mysql2 pools error on end() when called twice, so ending must be
    // tracked to keep close() idempotent.
    if (isMysqlPool(this.#client) && !this.#poolClosed) {
      this.#poolClosed = true
      await this.#client.end()
    }
  }

  async #replacePool(): Promise<void> {
    await this.#closePool().catch(() => undefined)

    if (this.#config) {
      this.#client = createMysqlPool(this.#config)
      this.#poolClosed = false
    }
  }

  #configOrThrow(method: string): string | MysqlPoolOptions {
    if (!this.#config) {
      throw new Error('MySQL database ' + method + '() requires config-based construction')
    }

    return this.#config
  }

  #assertNoOpenTransactions(method: string): void {
    if (this.#transactions.size > 0) {
      throw new Error('MySQL database cannot ' + method + ' while transactions are open')
    }
  }

  #resolveClient(token: TransactionToken | undefined): MysqlQueryable {
    if (!token) {
      return this.#client
    }

    return this.#transactionConnection(token)
  }

  #transactionConnection(token: TransactionToken): MysqlTransactionConnection {
    let transaction = this.#transactions.get(token.id)

    if (!transaction) {
      throw new Error('Unknown transaction token: ' + token.id)
    }

    return transaction.connection
  }
}

function isMysqlQueryable(value: unknown): value is MysqlQueryable {
  return typeof value === 'object' && value !== null && 'query' in value
}

function createMysqlPool(config: string | MysqlPoolOptions): MysqlPool {
  return typeof config === 'string' ? mysql.createPool(config) : mysql.createPool(config)
}

function createMysqlConnection(config: string | MysqlPoolOptions): Promise<MysqlConnection> {
  return typeof config === 'string'
    ? mysql.createConnection(config)
    : mysql.createConnection(config)
}

function isMysqlPool(client: MysqlQueryable): client is MysqlPool {
  return 'getConnection' in client && typeof client.getConnection === 'function'
}

function resolveMysqlDatabaseName(config: string | MysqlPoolOptions): string {
  let database =
    typeof config === 'string'
      ? resolveDatabaseNameFromUrl(config)
      : (config.database ?? resolveDatabaseNameFromUrl(config.uri ?? ''))

  if (!database) {
    throw new Error('MySQL database config requires a database name')
  }

  return database
}

function resolveDatabaseNameFromUrl(value: string): string | undefined {
  try {
    let url = new URL(value)
    let database = decodeURIComponent(url.pathname.replace(/^\//, ''))
    return database || undefined
  } catch {
    return undefined
  }
}

function toMysqlServerConfig(config: string | MysqlPoolOptions): string | MysqlPoolOptions {
  if (typeof config === 'string') {
    try {
      let url = new URL(config)
      url.pathname = '/'
      return url.toString()
    } catch {
      return config
    }
  }

  // Pool-only options make mysql2's createConnection() log "Ignoring invalid
  // configuration option" warnings, so strip them from the maintenance
  // connection config.
  let {
    database: _database,
    uri,
    connectionLimit: _connectionLimit,
    maxIdle: _maxIdle,
    idleTimeout: _idleTimeout,
    queueLimit: _queueLimit,
    waitForConnections: _waitForConnections,
    ...serverConfig
  } = config

  if (uri === undefined) {
    return serverConfig
  }

  return { ...serverConfig, uri: removeDatabaseFromUrl(uri) }
}

function removeDatabaseFromUrl(value: string): string {
  try {
    let url = new URL(value)
    url.pathname = '/'
    return url.toString()
  } catch {
    return value
  }
}

function isMysqlPoolConnection(
  connection: MysqlTransactionConnection,
): connection is MysqlPoolConnection {
  return 'release' in connection && typeof connection.release === 'function'
}

function destroyMysqlConnection(connection: MysqlTransactionConnection): void {
  let destroy = (connection as { destroy?: () => void }).destroy

  if (typeof destroy === 'function') {
    destroy.call(connection)
    return
  }

  void connection.end().catch(() => undefined)
}

// mysql2 replaces every `?` in the text, including ones inside quoted strings and comments, and
// expands arrays and plain objects into SQL. Bind each placeholder outside quotes and comments as
// exactly one escaped value instead.
function formatStatement(client: MysqlQueryable, statement: SqlStatement): string {
  let { text, values } = statement
  let output = ''
  let index = 0
  let valueIndex = 0

  while (index < text.length) {
    let char = text[index]

    if (char === '?') {
      if (valueIndex >= values.length) {
        throw new TypeError('MySQL statement has more placeholders than values')
      }

      let value = values[valueIndex]

      // mysql2 escapes Buffers as bytes but expands other typed arrays like plain objects.
      if (ArrayBuffer.isView(value) && !Buffer.isBuffer(value)) {
        value = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      } else if (
        value !== null &&
        typeof value === 'object' &&
        !(value instanceof Date) &&
        !Buffer.isBuffer(value)
      ) {
        throw new TypeError('MySQL object parameters must be Date or typed array instances')
      } else if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new TypeError('MySQL number parameters must be finite')
      }

      // mysql2 quotes bigints as strings, which MySQL compares to integers as doubles.
      output += typeof value === 'bigint' ? value.toString() : client.escape(value)
      valueIndex += 1
      index += 1
      continue
    }

    let end = index + 1

    if (char === "'" || char === '"' || char === '`') {
      end = scanQuoted(text, index, char)
    } else if (
      // `--` starts a comment only before a space, a control character, or the end of the text.
      char === '#' ||
      (text.startsWith('--', index) && !(text.charCodeAt(index + 2) > 32))
    ) {
      let lineEnd = text.indexOf('\n', index)
      end = lineEnd === -1 ? text.length : lineEnd
    } else if (text.startsWith('/*!', index)) {
      // MySQL runs the contents of executable comments, so keep scanning them as SQL.
      end = index + 3
    } else if (text.startsWith('/*', index)) {
      let commentEnd = text.indexOf('*/', index + 2)
      end = commentEnd === -1 ? text.length : commentEnd + 2
    }

    output += text.slice(index, end)
    index = end
  }

  if (valueIndex !== values.length) {
    throw new TypeError('MySQL statement has more values than placeholders')
  }

  return output
}

function scanQuoted(text: string, start: number, quote: string): number {
  let index = start + 1

  while (index < text.length) {
    let char = text[index]

    // Backticked identifiers have no backslash escapes.
    if (char === '\\' && quote !== '`') {
      index += 2
      continue
    }

    if (char === quote) {
      if (text[index + 1] === quote) {
        index += 2
        continue
      }

      return index + 1
    }

    index += 1
  }

  return text.length
}

async function runWithMysqlMigrationLock<result>(
  connection: MysqlTransactionConnection,
  name: string,
  driver: MysqlDatabaseDriver,
  run: (driver: DatabaseDriver<'mysql'>) => Promise<result>,
): Promise<result> {
  // sha2(..., 256) yields 64 hex characters, exactly GET_LOCK's 64-character
  // lock name limit, so any additional prefix must go inside the hash input.
  let [lockRows] = await connection.query(
    "select lock_name, get_lock(lock_name, 60) as `acquired` from (select sha2(concat(coalesce(database(), ''), ':', ?), 256) as lock_name) as migration_lock",
    [name],
  )

  let lockRow = isRowsResult(lockRows) ? lockRows[0] : undefined
  let lockName = lockRow?.lock_name

  if (typeof lockName !== 'string' || !toBooleanExists(lockRow?.acquired)) {
    throw new Error('MySQL migration lock could not be acquired')
  }

  let outcome: { status: 'success'; value: result } | { status: 'failure'; error: unknown }

  try {
    outcome = { status: 'success', value: await run(driver) }
  } catch (error) {
    outcome = { status: 'failure', error }
  }

  let unlockFailed = false
  let unlockError: unknown

  try {
    let [unlockRows] = await connection.query('select release_lock(?) as `released`', [lockName])

    if (!isRowsResult(unlockRows) || !toBooleanExists(unlockRows[0]?.released)) {
      throw new Error('MySQL migration lock was not held by the reserved connection')
    }
  } catch (error) {
    unlockFailed = true
    unlockError = error
  }

  if (outcome.status === 'failure') {
    throw outcome.error
  }

  if (unlockFailed) {
    throw unlockError
  }

  return outcome.value
}

function isRowsResult(result: unknown): result is MysqlQueryRows {
  return Array.isArray(result) && (result.length === 0 || !Array.isArray(result[0]))
}

function toBooleanExists(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'number') {
    return value > 0
  }

  if (typeof value === 'bigint') {
    return value > 0n
  }

  if (typeof value === 'string') {
    return value === '1' || value.toLowerCase() === 'true'
  }

  return false
}

function normalizeRows(rows: MysqlQueryRows): Record<string, unknown>[] {
  return rows.map((row) => ({ ...row }))
}

function normalizeHeader(result: unknown): MysqlQueryResultHeader {
  if (typeof result === 'object' && result !== null) {
    let header = result as Partial<ResultSetHeader>

    return {
      affectedRows: typeof header.affectedRows === 'number' ? header.affectedRows : 0,
      insertId: header.insertId,
    }
  }

  return {
    affectedRows: 0,
    insertId: undefined,
  }
}

function normalizeCountRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) => {
    let count = row.count

    if (typeof count === 'string') {
      let numeric = Number(count)

      if (!Number.isNaN(numeric)) {
        return {
          ...row,
          count: numeric,
        }
      }
    }

    if (typeof count === 'bigint') {
      return {
        ...row,
        count: Number(count),
      }
    }

    return row
  })
}

function normalizeInsertId(
  operation: DataManipulationRequest['operation'],
  header: MysqlQueryResultHeader,
): unknown {
  if (!isInsertOperation(operation)) {
    return undefined
  }

  if (getTablePrimaryKey(operation.table).length !== 1) {
    return undefined
  }

  return header.insertId
}

function isInsertOperation(
  operation: DataManipulationRequest['operation'],
): operation is Extract<
  DataManipulationRequest['operation'],
  { kind: 'insert' | 'insertMany' | 'upsert' }
> {
  return (
    operation.kind === 'insert' || operation.kind === 'insertMany' || operation.kind === 'upsert'
  )
}
