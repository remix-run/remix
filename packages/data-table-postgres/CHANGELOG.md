# `data-table-postgres` CHANGELOG

This is the changelog for [`data-table-postgres`](https://github.com/remix-run/remix/tree/main/packages/data-table-postgres). It follows [semantic versioning](https://semver.org/).

## v1.0.3

### Patch Changes

- Remove transaction tokens from the active transaction registry before awaiting `COMMIT` or `ROLLBACK`, preventing concurrent queries from pipelining behind transaction close onto a pooled client. ([#12534](https://github.com/remix-run/remix/pull/12534))

- Bumped `@remix-run/*` dependencies:
  - [`data-table@1.2.1`](https://github.com/remix-run/remix/releases/tag/data-table@1.2.1)

## v1.0.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@1.2.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.2.0)

## v1.0.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@1.1.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.1.0)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.0.0)

## v0.5.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.7.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.7.0)

## v0.5.3

### Patch Changes

- Reject invalid `orderBy` direction values at runtime before interpolating them into generated PostgreSQL queries.

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.6.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.6.0)

## v0.5.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.5.1`](https://github.com/remix-run/remix/releases/tag/data-table@0.5.1)

## v0.5.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.5.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.5.0)

## v0.5.0

### Minor Changes

- Added `createPostgresDatabase()` with config-backed construction, connection-scoped migration locking, database wiping for `remix db`, and `close()` for releasing an internally created pool. Existing `pg` pools and clients remain supported for applications that own the driver lifecycle, but wiping requires config-backed construction (see #11608, #11639).

  `wipe()` throws when no database name can be resolved from the connection config or `PGDATABASE` instead of guessing `postgres`. Migration lock acquisition is bounded by a 60 second `lock_timeout` and fails with an error instead of waiting forever. Failed migration runs and failed transaction startup destroy the reserved connection instead of returning a dirty session to the pool, and nested lock acquisition throws instead of deadlocking.

  BREAKING CHANGE: Removed `PostgresDatabaseAdapter` and `createPostgresDatabaseAdapter()` from the public entry point. Use `PostgresDatabase` and `createPostgresDatabase()` to get a complete PostgreSQL-backed `Database`; `PostgresDatabaseAdapterOptions` was renamed to `PostgresDatabaseOptions`.

### Patch Changes

- Use bound parameters for compiled `limit` and `offset` clauses.

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.4.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.4.0)

## v0.4.0

### Minor Changes

- BREAKING CHANGE: removed `migrate(request)` and `compileSql(DataMigrationOperation)`

  The DDL operation ADT has been removed from `@remix-run/data-table`, so this adapter no longer implements `migrate()` and `compileSql()` only accepts `DataManipulationOperation`. SQL-file migrations run through the new `executeScript(sql, transaction?)` method, which forwards to `client.query(sql)` without a parameter array (postgres treats unparameterized queries as multi-statement scripts).

### Patch Changes

- Fixed raw SQL placeholder rewriting so `?` characters inside string literals, quoted identifiers, comments, and PostgreSQL dollar-quoted strings are preserved.

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.3.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.3.0)

## v0.3.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.2.1`](https://github.com/remix-run/remix/releases/tag/data-table@0.2.1)

## v0.3.0

### Minor Changes

- BREAKING CHANGE: Removed adapter options

  **Affected APIs**
  - `PostgresDatabaseAdapterOptions` type: removed
  - `createPostgresDatabaseAdapter` function: `options` arg removed
  - `PostgresDatabaseAdapter` constructor: `options` arg removed

  **Why**

  Adapter options existed solely for tests to override adapter capabilities. If you must override capabilities, you can do so directly via mutation:

  ```ts
  let adapter = createPostgresDatabaseAdapter(postgres)
  adapter.capabilities = {
    ...adapter.capabilities,
    returning: false,
  }
  ```

- Types for `createPostgresDatabaseAdapter` now accept a `Client` in addition to `Pool` and `PoolClient`.

  This is a type-only change that aligns the function signature with existing runtime behavior.

## v0.2.0

### Minor Changes

- Add first-class migration execution support to the postgres adapter. It now compiles and executes `DataMigrationOperation` plans for `remix/data-table/migrations`, including create/alter/drop table and index flows, migration journal writes, and adapter-managed migration locking.

  Normal reads/writes continue through `execute(...)`, while migration/DDL work runs through `migrate(...)`.

  SQL compilation remains adapter-owned and can share helpers from `remix/data-table/sql-helpers`.

- Add transaction-aware migration introspection to the postgres adapter.

  `hasTable(table, transaction?)` and `hasColumn(table, column, transaction?)` now use the provided migration transaction client when present, so planning and execution can inspect schema state inside the active migration transaction.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.2.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.2.0)

## v0.1.0

### Minor Changes

- Initial release of `@remix-run/data-table-postgres`.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.1.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.1.0)

## v0.1.0

### Minor Changes

- Initial release.
