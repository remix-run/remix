---
title: CLI and Tooling
description: The Remix command-line workflow for creating, configuring, inspecting, testing, checking, and running TypeScript projects.
---

This guide covers the `remix` command-line workflow from [`remix/cli`](../src/cli/README.md) and running TypeScript and JSX directly in Node with [`remix/node-tsx`](../src/node-tsx/README.md). The examples below write `remix` as shorthand for `npx remix` or a `package.json` script when `remix` is installed locally in a project.

## Create a project with remix new

Scaffold a new Remix app (requiring Node `>=24.3.0`), then install dependencies and start the server. For a full walkthrough of the generated files, follow the [quickstart tutorial](/start-here/#quickstart):

```sh
npx remix new record-store
cd record-store
npm install
npm run dev
```

By default, `remix new` derives the `package.json` name and display name from the directory name. Pass `--app-name "Blue Note Store"` to set a custom display name and normalized `package.json` name. An existing empty directory works as-is. Pass `--force` to scaffold into a non-empty directory, which overwrites same-named files without clearing unrelated files.

The generated `package.json` includes five scripts:

- `dev` runs `node --watch --import remix/node-tsx server.ts` to restart the server on file changes. Restarting is simpler when you do not need live browser state.
- `hmr` runs `node hmr.ts` for live server and browser hot module replacement, which updates faster and preserves client state at the cost of more moving parts.
- `start` runs `server.ts` with `NODE_ENV=production`, without a file watcher and with production asset settings (minification and fingerprinting) enabled.
- `test` runs `remix test` across server, browser, and end-to-end tests.
- `typecheck` runs `tsc --noEmit` to check types across the project.

On Windows, `remix new` adds `cross-env` and uses it to set `NODE_ENV` in those scripts. On macOS and Linux, scripts use standard shell environment assignments without the extra dependency.

## Configure commands with remix.json

A newly scaffolded app does not include a `remix.json` file. Add one next to `package.json` when you want shared settings for `assets`, `db`, `doctor`, or `test`. The CLI walks up from the working directory to find the nearest `remix.json` and parses it as JSONC, so comments and trailing commas are allowed. Every top-level section is optional, and the local `$schema` path points at the schema shipped in your installed `remix` package:

```jsonc filename=remix.json
{
  "$schema": "./node_modules/remix/schema/remix.json",

  "assets": {
    "rootDir": ".",
    "basePath": "/assets",
    "mounts": {
      "app": "app",
      "npm": "node_modules",
    },
    "allowFiles": ["app/routes.ts", "app/**/public/**"],
    "allowPackages": ["remix"],
    "denyFiles": ["app/**/*.test.*"],
  },

  "doctor": {
    "strict": true,
  },

  "test": {
    "concurrency": 4,
    "reporter": "spec",
  },
}
```

CLI flags and positional arguments override values in `remix.json`. Repeated flags replace configured arrays, while nested `playwright` and `coverage` test settings merge by field. Paths inside `remix.json` resolve from the directory containing the config file (asset patterns resolve from `assets.rootDir`, which defaults to the config directory). Explicit CLI path flags such as `--config`, `--migrations`, and `--seed` resolve from the current working directory.

Pass the global `--config <path>` option before or after a subcommand to select another JSONC file:

```sh
remix --config ./config/remix.ci.json test
remix test --config ./config/remix.ci.json
```

Commands that do not need configuration ignore a missing default `remix.json`, while `remix assets` and `remix db` require their config sections. An explicit `--config` path is validated immediately and exits with a CLI error if the file is missing, malformed, or contains unknown properties.

Application code can read the same validated configuration with `loadConfig()`. Passing a directory searches upward for the nearest `remix.json` and returns `{}` if none is found. Spread `config.assets` into `createAssetServer()` from [`remix/assets`](../src/assets/README.md), keeping runtime-only options such as `watch`, `minify`, and HMR in code:

```ts filename=app/assets.ts
// excerpt from app/assets.ts
import { createAssetServer } from "remix/assets";
import { loadConfig } from "remix/cli";

const config = await loadConfig(import.meta.dirname);
if (config.assets === undefined) {
  throw new Error("Missing assets configuration in remix.json");
}

export const assets = createAssetServer({
  ...config.assets,
  sourceMaps: process.env.NODE_ENV === "development" ? "external" : undefined,
});
```

## Inspect routes and assets

`remix routes` loads `app/routes.ts` (see [routes as the URL contract](/routing-and-controllers/#routes-as-the-url-contract)) and prints each route's method, URL pattern, and expected controller file under `app/actions/`, marking absent controllers with `[missing]`:

```sh
remix routes
```

```text
assets  GET  /assets/*path -> controller.tsx
home    ANY  / -> controller.tsx
```

Format flags let you adapt the output for scripts or large route trees:

```sh
remix routes --table
remix routes --table --no-headers
remix routes --verbose
remix routes --json
```

- `--table` prints a flat table instead of a tree. `--no-headers` omits the header row and requires `--table`.
- `--verbose` prints full owner paths.
- `--json` outputs the normalized route tree as JSON and cannot be combined with `--table` or `--verbose`.

When `remix.json` defines an `assets` section, `remix assets` lists every browser-reachable file as `URL -> file` based on your [asset allow and deny rules](../src/assets/README.md#control-what-the-browser-can-reach):

```sh
remix assets
remix assets inspect /assets/app/actions/public/entry.ts
remix assets inspect app/actions/public/entry.ts
```

`remix assets inspect <url-or-file>` reports one path or URL's status as `reachable`, `not-allowed` (no `allowFiles` rule matched), `denied` (along with the matching `denyFiles` rule), `unsupported`, `missing`, or `unmapped`.

## Manage databases with remix db

Add a `db` section to `remix.json` to run [SQL migrations](/data-and-validation/#create-the-tables-with-sql), seeds, and resets from the terminal. `db.adapter` supports `type: "sqlite"` (requiring `filename`), `type: "postgres"` (`connectionString`, requiring the `pg` package), and `type: "mysql"` (`uri`, requiring `mysql2`). Any connection field can be a literal string or an object that reads an environment variable with an optional fallback:

```jsonc filename=remix.json
{
  "db": {
    "adapter": {
      "type": "sqlite",
      "filename": { "env": "DATABASE_URL", "default": "./db/app.sqlite" },
      "foreignKeys": true,
      "busyTimeout": 5000,
    },
    "migrations": {
      "directory": "./db/migrations",
      "journalTable": "data_table_migrations",
    },
    "seed": "./db/seed.sql",
  },
}
```

Run non-destructive commands for day-to-day migration work:

```sh
remix db status
remix db migrate
remix db migrate --to 0001_create_albums
remix db rollback
remix db rollback --step 2 --dry-run
remix db seed
```

- `remix db status` lists applied and pending migrations.
- `remix db migrate` applies pending SQL migrations, or stops after `--to <migration>`.
- `remix db rollback` reverts the most recent migration by default, or use `--step <count>` or `--to <migration>` (mutually exclusive). Add `--dry-run` to preview what would be reverted without modifying the database.
- `remix db seed` runs the SQL file configured in `db.seed` or `--seed <path>`.

`status`, `migrate`, `rollback`, and `reset` require `db.migrations.directory` or `--migrations <path>`. Flags such as `--migrations`, `--seed`, `--journal-table <name>`, and `--connection-env <name>` override `remix.json` for one run.

Destructive commands refuse to run without `--force`:

```sh
remix db wipe --force
remix db reset --force
```

`wipe` drops and recreates the database, while `reset` wipes the database, reapplies migrations, and runs `db.seed` when configured.

## Check and fix project setup with remix doctor

`remix doctor` runs three check suites in order, `environment` (`package.json`, `engines.node`, and installed `remix`), `project` (`app/routes.ts` exists and loads), and `actions` (expected controller files and route directories exist). A warning in an earlier suite skips the suites that depend on it.

```sh
remix doctor
remix doctor --json
remix doctor --strict
remix doctor --no-strict
remix doctor --fix
```

Findings are reported as `warn` or `advice`. By default, `remix doctor` exits `0` even with warnings:

- `--strict` exits with status `1` when any warning is present. Set `"doctor": { "strict": true }` in `remix.json` for CI, and pass `--no-strict` to override it for one run.
- `--json` outputs machine-readable findings.
- `--fix` applies low-risk fixes (`engines.node` and the `remix` dependency in `package.json`, and creating or replacing an empty or comment-only `app/routes.ts`), then reruns checks and exits `1` if warnings remain. It does not generate controller files.

## Run tests with remix test {#remix-test}

`remix test` runs tests with [`remix/test`](../src/test/README.md), discovering `*.test.ts` (server), `*.test.browser.tsx` (browser), and `*.test.e2e.ts` (end-to-end) files by default. For how to structure and write each test type, see [choosing which tests to write](/testing/#choose-the-narrowest-useful-test). Browser and end-to-end tests require Playwright (`npm i -D playwright` and `npx playwright install`).

Pass a partial name such as `remix test albums` to match `**/*albums*.test*.{ts,tsx}`, or pass explicit file paths and globs:

```sh
remix test
remix test albums
remix test --type server --quiet
remix test --only "updates album title"
remix test --coverage --coverage.lines 80
```

Common flags:

| Flag                                | Purpose                                                                                                   |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `-t, --type <type>`                 | Filter by runner type (`server`, `browser`, `e2e`), repeatable                                            |
| `--only <pattern>`                  | Match suite or full `Suite > test` names with a JS regex (case-insensitive unless `/pattern/flags`)       |
| `-w, --watch` / `--no-watch`        | Re-run when discovered test files change                                                                  |
| `-q, --quiet` / `--no-quiet`        | Hide skipped tests from output                                                                            |
| `-c, --concurrency <count>`         | Limit concurrent test workers (defaults to available parallelism)                                         |
| `-r, --reporter <name>`             | Choose output reporter (`spec`, `files`, `tap`, or `dot`, defaulting to `files` when `CI=true`)           |
| `-s, --setup <path>`                | Load a setup module exporting `globalSetup()` / `globalTeardown()` before tests run                       |
| `--pool <mode>`                     | Select server/E2E worker pool (`forks` default, or `threads`)                                             |
| `-p, --project <name>`              | Select Playwright projects for browser/E2E runs, repeatable                                               |
| `--playwrightConfig <path>`         | Point at a custom Playwright config file                                                                  |
| `--browser.echo` / `--browser.open` | Echo browser console output or request a visible browser window                                           |
| `--coverage` / `--no-coverage`      | Collect coverage into `--coverage.dir` (default `.coverage`) with `--coverage.lines` and other thresholds |

These options can also be configured under `"test"` in `remix.json`, where nested options use structured keys (`playwright.projects`, `playwright.configFile`, `playwright.echo`, `playwright.open`, `coverage.enabled`, and `files`). Run `remix test --help` for the full list including `--glob.*` filters.

## Help, version, color, and shell completion

Every command accepts `-h` and `--help`, `-v` and `--version` print the installed Remix version, and `--no-color` and `--config` work globally across commands:

```sh
remix help
remix doctor --help
remix version
remix --version
remix --no-color doctor
```

Install tab completion for bash or zsh by appending the generated script to your shell profile (requires `remix` on your `PATH`, and zsh completion initialized):

```sh
remix completion bash >> ~/.bashrc
remix completion zsh >> ~/.zshrc
```

## TypeScript, JSX, and remix/node-tsx

[`remix/node-tsx`](../src/node-tsx/README.md) registers a Node.js module loader hook that transforms `.ts`, `.tsx`, and `.jsx` files on the fly, including TypeScript syntax that requires code generation such as enums and parameter properties:

```sh
node --import remix/node-tsx ./server.ts
```

`remix/node-tsx` reads JSX options (`jsx`, `jsxFactory`, `jsxFragmentFactory`, and `jsxImportSource`) from the nearest `tsconfig.json` for each loaded file, and rejects `jsx: "preserve"` or `"react-native"`. Configure `tsconfig.json` to match native Node ESM loading and Remix's JSX runtime (alongside your project's `lib`, `target`, and `types` such as `["node", "remix/assets/types/hmr"]`):

```json filename=tsconfig.json
{
  "compilerOptions": {
    "strict": true,
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "jsx": "react-jsx",
    "jsxImportSource": "remix/component",
    "noEmit": true
  }
}
```

- `module` and `moduleResolution` set to `NodeNext` match Node's native ESM resolution.
- `allowImportingTsExtensions` lets source files import `.ts` and `.tsx` modules directly.
- `verbatimModuleSyntax` and `isolatedModules` keep single-file transformation unambiguous by requiring `import type` and `export type` for type-only references.
- `jsx` and `jsxImportSource` wire JSX elements to `remix/component`.

`remix/node-tsx` intentionally leaves three jobs to other tools:

- It does not typecheck your code. Run `tsc --noEmit` locally and in CI.
- It does not change Node module resolution or apply TypeScript `paths` aliases.
- It does not downlevel modern JavaScript syntax for older runtimes.

To transform one module and its import graph programmatically without changing how unrelated imports load, use `loadModule()` from [`remix/node-tsx/load-module`](../src/node-tsx/README.md):

```ts
import { loadModule } from "remix/node-tsx/load-module";

let mod = await loadModule("./app/routes.ts", import.meta.url);
```

## Programmatic CLI and terminal utilities

Call `runRemix(argv, options)` from [`remix/cli`](../src/cli/README.md) when another script needs to run Remix CLI commands in-process. `runRemix()` resolves to the numeric exit code, so your script decides what to do with it:

```ts
import { runRemix } from "remix/cli";

let exitCode = await runRemix(["doctor", "--strict"], {
  cwd: process.cwd(),
});
process.exit(exitCode);
```

For your own project scripts, [`remix/terminal`](../src/terminal/README.md) provides ANSI styles, automatic `NO_COLOR` / `CI` / TTY color detection, escape sequences (`ansi`), and injectable streams for testing:

```ts
import { createTerminal } from "remix/terminal";

let terminal = createTerminal();
terminal.writeLine(`${terminal.styles.green("ready")} listening on port 3000`);
```
