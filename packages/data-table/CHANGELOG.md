# `data-table` CHANGELOG

This is the changelog for [`data-table`](https://github.com/remix-run/remix/tree/main/packages/data-table). It follows [semantic versioning](https://semver.org/).

## v1.2.1

### Patch Changes

- Predicates passed to `where()`, `having()`, `join()`, `leftJoin()`, `rightJoin()`, `and()`, `or()`, and relation `where()` modifiers now require values created by the operator helpers (such as `eq()`, `and()`, `or()`, `isNull()`, and `notNull()`) from the same loaded copy of the package, and operator-created predicates are frozen. Plain objects (including copied or deserialized predicates and objects with a `type` property) are treated as column equality filters, non-plain-object `where` inputs throw `DataTableQueryError`, and `join()`/`leftJoin()`/`rightJoin()` reject non-predicate objects. ([#12508](https://github.com/remix-run/remix/pull/12508))

  ```diff
  -await db.findMany(users, { where: { ...eq('status', 'active') } })
  +await db.findMany(users, { where: eq('status', 'active') })
  ```

- Serialize concurrent sibling nested `transaction()` calls on the same transaction scope so SQL savepoints are always created, rolled back, and released in strict LIFO order. Each nested callback receives a scoped `Database` handle invalidated on exit, re-entrant calls on an ancestor transaction handle delegate to the active nested scope without deadlocking, and closed outer/nested transaction handles reject late operations instead of corrupting sibling savepoints or outer rollbacks. ([#12534](https://github.com/remix-run/remix/pull/12534))

## v1.2.0

### Minor Changes

- Deprecated `@remix-run/data-table/sql-helpers`. Custom adapters can continue importing from this path until Data Table removes it in its next major release. The new `@remix-run/data-table/internal/sql-helpers` entry point is reserved for the built-in adapters. ([#12497](https://github.com/remix-run/remix/pull/12497))

## v1.1.0

### Minor Changes

- Query builder reads and writes now convert values by column type, so rows have the same JavaScript shape on every adapter. `column.json()` values are written with `JSON.stringify()`, including strings, and values compared with `eq()`, `inList()`, and the other value operators on a `json` column are serialized the same way. Drivers can implement the new optional `DatabaseDriver.decodeValue(value, column)` hook to convert values their database returns in a storage format; `Database` calls it for table query and `returning` rows, while `db.exec()` results are returned unchanged. ([#12337](https://github.com/remix-run/remix/pull/12337))

  Code that wrote already-serialized JSON text to a `json()` column through the query builder now stores a JSON string instead of the encoded value. Pass the value itself:

  ```diff
  -await db.create(settings, { id: 1, data: JSON.stringify({ theme: 'dark' }) })
  +await db.create(settings, { id: 1, data: { theme: 'dark' } })
  ```

  Arrays interpolated into `sql` now expand into a parenthesized list with one parameter per item, and an empty array throws. To bind an array as a single parameter, such as a PostgreSQL array, wrap it in `rawSql`:

  ```ts
  let byIds = sql`select * from users where id in ${['u_001', 'u_002']}`
  // select * from users where id in (?, ?)

  let byArray = sql`select * from users where id = any(${rawSql('?', [['u_001', 'u_002']])})`
  ```

- Add shared SQL clause compilers to `@remix-run/data-table/sql-helpers` so adapters no longer need their own copies of predicate and clause compilation. `compilePredicate()`, `compileFromClause()`, `compileWhereClause()`, `compileHavingClause()`, `compileGroupByClause()`, `compileOrderByClause()`, `compileLimitOffsetClause()`, and `compileReturningClause()` take a `SqlCompileContext` that supplies the dialect's `quoteIdentifier()`, a `bindValue()` hook that records a value and returns its placeholder, and an optional `ilike` mode (`'ilike'` for native support, `'lower-like'` by default). ([#12276](https://github.com/remix-run/remix/pull/12276))

  ```ts
  import { compileWhereClause } from 'remix/data-table/sql-helpers'

  let values: unknown[] = []
  let where = compileWhereClause(operation.where, {
    quoteIdentifier: (name) => '"' + name.replace(/"/g, '""') + '"',
    bindValue(value) {
      values.push(value)
      return '$' + values.length
    },
  })
  ```

  The `JoinClause`, `JoinType`, and `ReturningSelection` types used by these helpers are now exported from `@remix-run/data-table`.

### Patch Changes

- Nested `sql` composition now requires statements created by `sql` or `rawSql` from the same loaded copy of the package. Other statement objects are passed as parameter values. Direct `db.exec()` calls continue to accept structural `SqlStatement` objects. ([#12332](https://github.com/remix-run/remix/pull/12332))

  Queries that compose hand-built, copied, deserialized, or separately loaded statements may now return different results or raise driver errors. Use the local `rawSql` helper to create composable fragments:

  ```diff
  -let condition = { text: 'status = ?', values: ['active'] }
  +let condition = rawSql('status = ?', ['active'])
   let statement = sql`select * from users where ${condition}`
  ```

## v1.0.0

### Major Changes

- First stable release.

## v0.7.0

### Minor Changes

- Migration directories accept prefixes of 1 to 64 digits, such as `0001_create_users` or `20260228090000_create_users` (`YYYYMMDDHHmmss`). `loadMigrations()` requires every prefix in the same migration directory to have the same number of digits so string sorting preserves numeric order (for example `0001`, `0002`, `0010`).

## v0.6.0

### Minor Changes

- BREAKING CHANGE: Dotted string values passed to `eq()`, `ne()`, `gt()`, `gte()`, `lt()`, and `lte()` are now treated as scalar values. Use table column references, such as `eq(accounts.id, projects.account_id)`, for column-to-column comparisons.

- Add `compileOrderByDirection()` to `@remix-run/data-table/sql-helpers` for adapters that need to validate and compile case-insensitive `asc` and `desc` values.

### Patch Changes

- Reject update and delete operations when a supplied `where` clause is structurally unconditional, including empty object filters and empty `notIn` predicates.

## v0.5.1

### Patch Changes

- Fixed `hasManyThrough` eager loads with `orderBy(...).limit(...)` returning the wrong related rows when a parent has multiple through records. Related rows are now sorted before pagination is applied for each parent (see #11453).

## v0.5.0

### Minor Changes

- Add a `rollback` command to `runRemixDb()`.

  Reverts applied migrations newest first, bounded by `step` (default `1`) or `to` (inclusive), with optional `dryRun`. This is what backs `remix db rollback`, and it gives hosts embedding the data-table CLI the same command (see #11723).

### Patch Changes

- Allow `and()` and `or()` to compose object shorthand filters, matching the documented `where: or({ status: 'pending' }, { status: 'processing' })` usage.

## v0.4.0

### Minor Changes

- Added `Database.wipe()`, `Database.migrate()`, `Database.migrationStatus()`, `Database.reset()`, and `Database.close()` along with the typed `runRemixDb()` API from `remix/data-table/cli`. `Database.migrate()` supports forward and backward directions, mutually exclusive `to` and `step` bounds, dry runs, and custom journal tables. Migration status reports applied journal entries missing from the current migration set without creating an absent journal table; forward runs reject missing applied migrations before executing SQL, while backward runs skip orphaned journal entries so migrations that are still present can be rolled back. Concrete databases release internally owned connections with `close()`, and `loadSeed()` from `remix/data-table/migrations/node` loads a SQL seed file as a `Seed` function (see #11608, #11639).

  BREAKING CHANGE: `runRemixDb()` now accepts resolved `Database`, `Migrations`, and `Seed` values in a command-discriminated options union. The public `createMigrationRunner()`, `MigrationRunner`, `MigrationRunnerOptions`, and `GetMigrations` APIs were removed; use `Database.migrate()` and `Database.migrationStatus()`. `MigrateOptions` was replaced by `DatabaseMigrateOptions`, with `DatabaseMigrationStatusOptions` and `DatabaseResetOptions` covering the other lifecycle methods.

  BREAKING CHANGE: Replaced public adapter classes and factories with concrete database factories. Use `createPostgresDatabase()`, `createMysqlDatabase()`, or `createSqliteDatabase()` instead of `createDatabase(create*DatabaseAdapter())`. `Database` is now the canonical public class and instance type. Integration packages extend `Database`, implement a composed `DatabaseDriver`, and pass that private driver to `super()`. The database object exposes its dialect, immutable capabilities, table checks, and column checks directly. The `DatabaseAdapter`, `AdapterCapabilities`, and `AdapterCapabilityOverrides` types were replaced by `DatabaseDriver`, which requires `wipe()` and an idempotent `close()`. The `createDatabase()` helper, built-in adapter exports, and `db.adapter` escape hatch were removed. Individual operation types such as `SelectOperation` and `InsertOperation` are no longer exported; derive them from the exported union instead, for example `Extract<DataManipulationOperation, { kind: 'select' }>`. `DataTableAdapterError` was renamed to `DataTableDatabaseError` to match the new API.

  Database integration packages can import `Database`, `DatabaseDriver`, and the supporting driver protocol types directly from `remix/data-table`; applications should use a concrete dialect factory.

## v0.3.0

### Minor Changes

- BREAKING CHANGE: Migrations are now plain SQL files

  Migrations are directories named `YYYYMMDDHHmmss_<slug>/` containing a hand-written `up.sql` (required) and an optional `down.sql`. The runner sends each script to the adapter as a single multi-statement query and journals it on success.

  **Removed APIs (`remix/data-table/migrations`)**
  - `createMigration`
  - `MigrationContext`, `MigrationSchema`, `AlterTableBuilder`, `CreateMigrationInput`, `Migration`, `KeyColumns`, `TableInput`
  - `parseMigrationFilename` (replaced by `parseMigrationDirectoryName`)
  - The `column` / `ColumnBuilder` re-exports from `remix/data-table/migrations` (still available from the main `remix/data-table` entry)

  **Changed APIs**
  - `MigrationDescriptor` is now `{ id, name, up: string, down?: string, transaction?, path? }`. Checksums are always `sha256(up)`, computed by the runner.
  - `MigrateResult.sql` is `string[]` instead of `SqlStatement[]`
  - `loadMigrations(directory)` scans folder-per-migration layouts (not `.ts` files) and returns descriptors with SQL strings
  - `DatabaseAdapter` gained a required `executeScript(sql, transaction?)` method; existing first-party adapters implement it natively
  - Removed `migrate(request)` and the `DataMigrationOperation` ADT (`CreateTableOperation`, `AlterTableOperation`, `*Change`, `IndexDefinition`, `*Constraint`, etc.) from `DatabaseAdapter` and the public exports. `compileSql` now accepts only `DataManipulationOperation`. Migration journal table creation moved to portable SQL inside `journal-store.ts`. `isDataManipulationOperation` removed from `remix/data-table/sql-helpers`.

  **Transaction Modes**

  Migrations still run inside an adapter transaction by default. Override per migration with a directive on a `--` line of `up.sql`:

  ```sql
  -- data-table/transaction: none
  create index concurrently users_email_idx on users (email);
  ```

  Modes are `auto` (default), `required`, and `none`. The mode can also be set explicitly on a `MigrationDescriptor` via the `transaction` field.

  **Migrating From the Schema-Builder API**

  Replace each `createMigration({ async up({ schema })... })` file with a directory containing the equivalent SQL:

  ```txt
  db/
    migrations/
      20260301113000_add_user_status/
        up.sql
        down.sql
  ```

## v0.2.1

### Patch Changes

- Clarify the package description to describe general JavaScript usage instead of Remix-specific usage.

## v0.2.0

### Minor Changes

- BREAKING CHANGE: Rename adapter operation contracts and fields.

  `AdapterStatement` becomes `DataManipulationOperation`, and `statement` becomes `operation`.

  Add separate adapter execution methods for DML and migration/DDL operations: `execute` for `DataManipulationOperation` requests and `migrate` for `DataMigrationOperation` requests.

  Add adapter introspection methods with optional transaction context: `hasTable(table, transaction?)` and `hasColumn(table, column, transaction?)`.

- BREAKING CHANGE: Replace the public `QueryBuilder` API with `Query` objects that can be created with `query(table)` and executed with `db.exec(...)`.

  `db.query(table)` still provides the same chainable ergonomics, but it now returns the public `Query` class in a database-bound form instead of a separate `QueryBuilder` type. `db.exec(...)` now accepts only raw SQL or `Query` values, and unbound terminal methods like `first()`, `count()`, `exists()`, `insert()`, `update()`, and `delete()` return `Query` objects instead of separate command descriptor types.

  The incidental `QueryMethod` type export has also been removed; use `Database['query']` or `QueryForTable<table>` when you need that type shape.

- BREAKING CHANGE: Remove the `@remix-run/data-table/sql` export. Import `SqlStatement`, `sql`, and `rawSql` from `@remix-run/data-table` instead.

  `@remix-run/data-table/sql-helpers` remains available as the adapter-facing SQL helper module.

- BREAKING CHANGE: Rename the top-level table-definition helper from `createTable(...)` to `table(...)` and switch column definitions to `column(...)` builders. Runtime validation is now optional and table-scoped via `validate({ operation, tableName, value })`.

  Remove `~standard` table-schema compatibility and `getTableValidationSchemas(...)`, and stop runtime validation/coercion for predicate values.

- `@remix-run/data-table` now exports `Database` as the runtime class instead of separating the runtime implementation from a structural `Database` type. You can construct databases directly with `new Database(adapter, options)` or keep using `createDatabase(adapter, options)`, which now delegates to the class constructor.

- Add a first-class migration system under `remix/data-table/migrations` with:
  - `createMigration(...)` and timestamp-based migration loading
  - chainable `column` builders plus schema APIs for create, alter, drop, and index work
  - `createMigrationRunner(adapter, migrations)` for `up`, `down`, `status`, and `dryRun`
  - migration journaling, checksum tracking, and optional Node loading from `remix/data-table/migrations/node`

  Migration callbacks now use split handles: `{ db, schema }`.
  - `db` is the immediate data runtime (`query/create/update/delete/exec/transaction`)
  - `schema` owns migration operations like `createTable`, `alterTable`, `plan`, and introspection

  Migration-time DDL, DML, and introspection now share the same transaction token when migration transactions are enabled. In `dryRun`, schema introspection (`schema.hasTable` / `schema.hasColumn`) reads live adapter/database state and does not simulate pending dry-run operations.

  Add public subpath exports for migrations, Node migration loading, SQL helpers, operators, and SQL builders. SQL compilation stays adapter-owned, while shared SQL compiler helpers remain available from `remix/data-table/sql-helpers`.

  `@remix-run/data-table/migrations` no longer exports a separate `Database` type alias. Migration callbacks still receive `context.db` as the main `Database` runtime, so if you need the type directly, import `Database` from `@remix-run/data-table` instead.

- Add optional table lifecycle callbacks for write/delete/read flows: `beforeWrite`, `afterWrite`, `beforeDelete`, `afterDelete`, and `afterRead`.

  Add `fail(...)` as a helper for returning structured validation/lifecycle issues from `validate(...)`, `beforeWrite(...)`, and `beforeDelete(...)`.

## v0.1.0

### Minor Changes

- Add support for cross-schema column resolution

- Initial release of `@remix-run/data-table`.

- Make `createTable()` results Standard Schema-compatible so tables can be used directly with `parse()`/`parseSafe()` from `remix/data-schema`.

  Table parsing now mirrors write validation semantics used by `create()`/`update()`: partial objects are accepted, provided values are parsed via column schemas, and unknown columns are rejected.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-schema@0.1.0`](https://github.com/remix-run/remix/releases/tag/data-schema@0.1.0)

## v0.1.0

### Minor Changes

- Initial release.
