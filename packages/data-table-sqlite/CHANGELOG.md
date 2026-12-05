# `data-table-sqlite` CHANGELOG

This is the changelog for [`data-table-sqlite`](https://github.com/remix-run/remix/tree/main/packages/data-table-sqlite). It follows [semantic versioning](https://semver.org/).

## v1.1.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@1.2.1`](https://github.com/remix-run/remix/releases/tag/data-table@1.2.1)

## v1.1.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@1.2.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.2.0)

## v1.1.0

### Minor Changes

- Query builder results now decode values SQLite stores in another form: `json()` columns are parsed with `JSON.parse()`, `boolean()` columns read as `true` or `false` instead of `1` or `0`, and `timestamp()` columns stored in SQLite's `current_timestamp` format, with optional milliseconds, read as `Date` objects. Timestamp text in another format and text in a `json()` column that is not valid JSON are returned unchanged, and `db.exec()` results keep the stored values. Code that compared these columns against `1`, `0`, or JSON text should compare against the decoded values instead. ([#12337](https://github.com/remix-run/remix/pull/12337))

  ```diff
   let settings = await db.query(userSettings).find(userId)
  -if (settings.enabled === 1) applyTheme(JSON.parse(settings.data))
  +if (settings.enabled) applyTheme(settings.data)
  ```

### Patch Changes

- Bind `Date` and boolean parameters consistently. Previously, a `Date` in the first parameter position was read as a named-bindings object in Node.js, shifting the remaining values, and a `Date` anywhere else failed, which broke `timestamp` column writes, including the default `created_at` and `updated_at` values. Dates are now bound as UTC strings in SQLite's `current_timestamp` format, such as `'2026-06-01 12:00:00'` (with milliseconds only when they are nonzero), and booleans in raw `sql` statements are bound as `1` or `0` like query builder values. Invalid dates are rejected. ([#12335](https://github.com/remix-run/remix/pull/12335))

  Object and array parameters other than typed arrays are now rejected in both Node.js and Bun. In Bun, an object parameter was previously read as a set of named bindings; pass each value positionally instead.

- Bumped `@remix-run/*` dependencies:
  - [`data-table@1.1.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.1.0)

## v1.0.0

### Major Changes

- First stable release.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@1.0.0`](https://github.com/remix-run/remix/releases/tag/data-table@1.0.0)

## v0.6.4

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.7.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.7.0)

## v0.6.3

### Patch Changes

- Fixed SQLite upserts with a `DO UPDATE` clause to bind insert and update values in placeholder order.

- Reject invalid `orderBy` direction values at runtime before interpolating them into generated SQLite queries.

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.6.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.6.0)

## v0.6.2

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.5.1`](https://github.com/remix-run/remix/releases/tag/data-table@0.5.1)

## v0.6.1

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.5.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.5.0)

## v0.6.0

### Minor Changes

- Added `SqliteDatabase.close()` to release the connection and file handle owned by a config-backed database. Supplied clients remain caller-owned. Config-backed databases keep the database file locked on Windows until closed, so callers that need to move or delete the file should call `await db.close()` first.

- Added `createSqliteDatabase()` with filename-based construction, optional persistent foreign key enforcement, and database wiping for `remix db`. Existing synchronous SQLite clients remain supported for applications that own the driver lifecycle, but wiping requires config-backed construction (see #11608, #11639).

  Config-backed databases make the `foreignKeys` option authoritative on every runtime: enforcement defaults to off, including on Node.js where `node:sqlite` would otherwise enable it by default. They also apply a default `busy_timeout` of 5000ms (override with the new `busyTimeout` option), and `wipe()` removes `-wal`/`-shm`/`-journal` sidecar files along with the main database file. The runtime SQLite driver loads lazily on config-backed construction, so client-backed databases work in environments that cannot resolve `node:sqlite` or `bun:sqlite` at import time.

  BREAKING CHANGE: Removed `SqliteDatabaseAdapter` and `createSqliteDatabaseAdapter()` from the public entry point. Use `SqliteDatabase` and `createSqliteDatabase()` to get a complete SQLite-backed `Database`. `SqliteDatabaseAdapterConfig` was renamed to `SqliteDatabaseConfig`, and the former `SqliteDatabase` client interface was renamed to `SqliteDatabaseClient`. Call `await db.close()` to release file handles opened from configuration; supplied clients remain caller-owned.

### Patch Changes

- Use bound parameters for compiled `limit` and `offset` clauses.

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.4.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.4.0)

## v0.5.1

### Patch Changes

- Reject stale or unknown transaction tokens before executing SQLite data operations.

## v0.5.0

### Minor Changes

- BREAKING CHANGE: removed `migrate(request)` and `compileSql(DataMigrationOperation)`

  The DDL operation ADT has been removed from `@remix-run/data-table`, so this adapter no longer implements `migrate()` and `compileSql()` only accepts `DataManipulationOperation`. SQL-file migrations run through the new `executeScript(sql, transaction?)` method, which delegates to the SQLite client's native `exec()`.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.3.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.3.0)

## v0.4.1

### Patch Changes

- Normalized native SQLite write metadata and bind values so `node:sqlite`, Bun SQLite, and compatible clients consistently report affected rows and treat `undefined` writes as SQL `NULL`.

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.2.1`](https://github.com/remix-run/remix/releases/tag/data-table@0.2.1)

## v0.4.0

### Minor Changes

- Widened `createSqliteDatabaseAdapter` to accept synchronous SQLite clients that match the shared `prepare`/`exec` surface used by Node's `node:sqlite`, Bun's `bun:sqlite`, and compatible clients. The package no longer requires `better-sqlite3` as an optional peer dependency.

## v0.3.0

### Minor Changes

- BREAKING CHANGE: Removed adapter options

  **Affected APIs**
  - `SqliteDatabaseAdapterOptions` type: removed
  - `createSqliteDatabaseAdapter` function: `options` arg removed
  - `SqliteDatabaseAdapter` constructor: `options` arg removed

  **Why**

  Adapter options existed solely for tests to override adapter capabilities. If you must override capabilities, you can do so directly via mutation:

  ```ts
  let adapter = createSqliteDatabaseAdapter(sqlite)
  adapter.capabilities = {
    ...adapter.capabilities,
    returning: false,
  }
  ```

## v0.2.0

### Minor Changes

- Add first-class migration execution support to the sqlite adapter. It now compiles and executes `DataMigrationOperation` plans for `remix/data-table/migrations`, including create/alter/drop table and index flows, migration journal writes, and adapter-managed DDL execution for migrations.

  Normal reads/writes continue through `execute(...)`, while migration/DDL work runs through `migrate(...)`.

  SQL compilation remains adapter-owned and can share helpers from `remix/data-table/sql-helpers`.

- Add transaction-aware migration introspection to the sqlite adapter.

  `hasTable(table, transaction?)` and `hasColumn(table, column, transaction?)` now accept a transaction token, validate it, and execute against the migration transaction when provided so schema checks line up with the active migration transaction.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.2.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.2.0)

## v0.1.0

### Minor Changes

- Initial release of `@remix-run/data-table-sqlite`.

### Patch Changes

- Bumped `@remix-run/*` dependencies:
  - [`data-table@0.1.0`](https://github.com/remix-run/remix/releases/tag/data-table@0.1.0)

## v0.1.0

### Minor Changes

- Initial release.
