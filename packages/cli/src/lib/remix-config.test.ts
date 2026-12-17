import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { loadConfig, loadRemixConfig } from './remix-config.ts'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

describe('Remix config loading', () => {
  it('loads an explicit config file or searches upward from a directory', async () => {
    await withTempDir('remix-config-discovery-', async (rootDir) => {
      let nestedDir = path.join(rootDir, 'app', 'actions')
      let configPath = path.join(rootDir, 'project.jsonc')

      await fs.mkdir(nestedDir, { recursive: true })
      await fs.writeFile(path.join(rootDir, 'remix.json'), '{ "doctor": { "strict": true } }')
      await fs.writeFile(configPath, '{ "doctor": { "strict": false } }')

      assert.deepEqual(await loadConfig(nestedDir), { doctor: { strict: true } })
      assert.deepEqual(await loadConfig(configPath), { doctor: { strict: false } })
    })
  })

  it('parses asset configuration and resolves its root from the config file', async () => {
    await withTempDir('remix-config-assets-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        JSON.stringify({
          assets: {
            allowFiles: ['app/routes.ts', 'app/**/public/**'],
            allowPackages: ['remix'],
            basePath: '/assets',
            denyFiles: ['app/**/*.test.*'],
            mounts: { app: 'app' },
            files: { extensions: ['.svg', '.png'] },
            rootDir: '..',
          },
        }),
      )

      let config = await loadConfig(cwd)
      assert.deepEqual(config.assets, {
        allowFiles: ['app/routes.ts', 'app/**/public/**'],
        allowPackages: ['remix'],
        basePath: '/assets',
        denyFiles: ['app/**/*.test.*'],
        mounts: { app: 'app' },
        files: { extensions: ['.svg', '.png'] },
        rootDir: path.dirname(cwd),
      })
    })
  })

  it('rejects incomplete asset configuration with a source location', async () => {
    await withTempDir('remix-config-assets-invalid-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        ['{', '  "assets": {', '    "basePath": "/assets"', '  }', '}'].join('\n'),
      )

      await assert.rejects(
        () => loadConfig(cwd),
        /Expected an array of strings at assets\.allowFiles/,
      )
    })
  })

  it('treats missing, empty, or comments-only default configs as empty', async () => {
    await withTempDir('remix-config-empty-', async (cwd) => {
      assert.deepEqual(await loadRemixConfig(cwd, undefined), {})

      await fs.writeFile(path.join(cwd, 'remix.json'), '', 'utf8')
      assert.deepEqual(await loadRemixConfig(cwd, undefined), {})

      await fs.writeFile(path.join(cwd, 'remix.json'), '// nothing configured yet\n', 'utf8')
      assert.deepEqual(await loadRemixConfig(cwd, undefined), {})
    })
  })

  it('ignores a UTF-8 byte order mark', async () => {
    await withTempDir('remix-config-bom-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        '\uFEFF{ "test": { "watch": true } }',
        'utf8',
      )
      assert.deepEqual(await loadRemixConfig(cwd, undefined), { test: { watch: true } })
    })
  })

  it('parses built-in database configurations', async () => {
    await withTempDir('remix-config-db-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        JSON.stringify({
          db: {
            adapter: {
              type: 'sqlite',
              filename: { env: 'DATABASE_URL', default: './db/app.sqlite' },
              foreignKeys: true,
              busyTimeout: 250,
            },
            migrations: { directory: './db/migrations', journalTable: 'app_migrations' },
            seed: './db/seed.sql',
          },
        }),
        'utf8',
      )

      let config = await loadRemixConfig(cwd, undefined)
      assert.deepEqual(config.db?.adapter, {
        type: 'sqlite',
        filename: { env: 'DATABASE_URL', default: './db/app.sqlite' },
        foreignKeys: true,
        busyTimeout: 250,
      })
      assert.deepEqual(config.db?.migrations, {
        directory: path.join(cwd, 'db/migrations'),
        journalTable: 'app_migrations',
      })
      assert.equal(config.db?.seed, path.join(cwd, 'db/seed.sql'))
    })
  })

  it('rejects unsupported database adapter types', async () => {
    await withTempDir('remix-config-db-unknown-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        JSON.stringify({ db: { adapter: { type: 'mongo', uri: 'mongodb://localhost' } } }),
        'utf8',
      )

      await assert.rejects(
        () => loadRemixConfig(cwd, undefined),
        /Expected one of: sqlite, postgres, mysql, module at db\.adapter\.type/,
      )
    })
  })

  it('parses a module database configuration', async () => {
    await withTempDir('remix-config-db-module-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        JSON.stringify({
          db: {
            adapter: {
              type: 'module',
              module: './app/database.ts',
              export: 'createDatabase',
              connection: { env: 'DATABASE_URL', default: 'libsql://localhost' },
              options: { authToken: { env: 'DATABASE_AUTH_TOKEN' } },
            },
          },
        }),
        'utf8',
      )

      let config = await loadRemixConfig(cwd, undefined)
      assert.deepEqual(config.db?.adapter, {
        type: 'module',
        module: './app/database.ts',
        export: 'createDatabase',
        connection: { env: 'DATABASE_URL', default: 'libsql://localhost' },
        options: { authToken: { env: 'DATABASE_AUTH_TOKEN' } },
      })
    })
  })

  it('rejects a module database configuration without a module', async () => {
    await withTempDir('remix-config-db-module-invalid-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        JSON.stringify({ db: { adapter: { type: 'module' } } }),
        'utf8',
      )

      await assert.rejects(
        () => loadRemixConfig(cwd, undefined),
        /Expected a string at db\.adapter\.module/,
      )
    })
  })

  it('parses postgres and mysql database configurations', async () => {
    await withTempDir('remix-config-db-server-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        JSON.stringify({
          db: {
            adapter: {
              type: 'postgres',
              connectionString: { env: 'DATABASE_URL' },
              maintenanceDatabase: 'postgres',
              template: 'template0',
            },
          },
        }),
        'utf8',
      )
      let postgres = await loadRemixConfig(cwd, undefined)
      assert.deepEqual(postgres.db?.adapter, {
        type: 'postgres',
        connectionString: { env: 'DATABASE_URL' },
        maintenanceDatabase: 'postgres',
        template: 'template0',
      })

      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        JSON.stringify({
          db: {
            adapter: {
              type: 'mysql',
              uri: { env: 'DATABASE_URL' },
              characterSet: 'utf8mb4',
              collation: 'utf8mb4_unicode_ci',
            },
          },
        }),
        'utf8',
      )
      let mysql = await loadRemixConfig(cwd, undefined)
      assert.deepEqual(mysql.db?.adapter, {
        type: 'mysql',
        uri: { env: 'DATABASE_URL' },
        characterSet: 'utf8mb4',
        collation: 'utf8mb4_unicode_ci',
      })
    })
  })

  it('rejects invalid database configuration with a source location', async () => {
    await withTempDir('remix-config-db-invalid-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        ['{', '  "db": {', '    "adapter": { "type": "sqlite" }', '  }', '}'].join('\n'),
        'utf8',
      )
      await assert.rejects(
        () => loadRemixConfig(cwd, undefined),
        /Expected an object at db\.adapter\.filename|Expected a string at db\.adapter\.filename/,
      )
    })
  })

  it('rejects invalid doctor strict values', async () => {
    await withTempDir('remix-config-doctor-invalid-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        JSON.stringify({ doctor: { strict: 'yes' } }),
        'utf8',
      )

      await assert.rejects(
        () => loadRemixConfig(cwd, undefined),
        /Expected a boolean at doctor\.strict/,
      )
    })
  })

  it('rejects a missing explicitly selected config', async () => {
    await withTempDir('remix-config-missing-explicit-', async (cwd) => {
      await assert.rejects(
        () => loadRemixConfig(cwd, 'missing.json'),
        (error: unknown) => {
          assert.equal(getErrorCode(error), 'RMX_CONFIG_NOT_FOUND')
          assert.match(String(error), /missing\.json/)
          return true
        },
      )
    })
  })

  it('parses JSONC and resolves paths from a custom config directory', async () => {
    await withTempDir('remix-config-paths-', async (rootDir) => {
      let cwd = path.join(rootDir, 'project')
      let configDir = path.join(rootDir, 'config')

      await fs.mkdir(cwd)
      await fs.mkdir(configDir)
      await fs.writeFile(
        path.join(configDir, 'custom.jsonc'),
        [
          '{',
          '  // JSONC comments and trailing commas are supported.',
          '  "test": {',
          '    "files": ["./tests/**/*.test.ts"],',
          '    "setup": "./setup.ts",',
          '    "playwright": { "configFile": "./playwright.config.ts" },',
          '    "coverage": {',
          '      "dir": "./coverage",',
          '      "include": ["./src/**"],',
          '    },',
          '  },',
          '}',
        ].join('\n'),
        'utf8',
      )

      let config = await loadRemixConfig(cwd, '../config/custom.jsonc')

      assert.deepEqual(config.test?.files, ['../config/tests/**/*.test.ts'])
      assert.equal(config.test?.setup, path.join(configDir, 'setup.ts'))
      assert.equal(
        config.test?.playwright?.configFile,
        path.join(configDir, 'playwright.config.ts'),
      )
      assert.equal(config.test?.coverage?.dir, path.join(configDir, 'coverage'))
      assert.deepEqual(config.test?.coverage?.include, ['../config/src/**'])
    })
  })

  it('rejects unknown properties with a source location', async () => {
    await withTempDir('remix-config-unknown-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        ['{', '  "test": {', '    "concurrancy": 2', '  }', '}'].join('\n'),
        'utf8',
      )

      await assert.rejects(
        () => loadRemixConfig(cwd, undefined),
        (error: unknown) => {
          assert.equal(getErrorCode(error), 'RMX_INVALID_CONFIG')
          assert.match(String(error), /remix\.json:3:20/)
          assert.match(String(error), /Unknown property "concurrancy" at test\.concurrancy/)
          return true
        },
      )
    })
  })

  it('rejects malformed JSONC with a source location', async () => {
    await withTempDir('remix-config-malformed-', async (cwd) => {
      await fs.writeFile(path.join(cwd, 'remix.json'), '{\n  "test": { nope }\n}', 'utf8')

      await assert.rejects(
        () => loadRemixConfig(cwd, undefined),
        (error: unknown) => {
          assert.equal(getErrorCode(error), 'RMX_INVALID_CONFIG')
          assert.match(String(error), /remix\.json:2:/)
          return true
        },
      )
    })
  })

  it('validates nested values', async () => {
    await withTempDir('remix-config-invalid-value-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        JSON.stringify({ test: { playwright: { projects: 'chromium' } } }),
        'utf8',
      )

      await assert.rejects(
        () => loadRemixConfig(cwd, undefined),
        /Expected an array of strings at test\.playwright\.projects/,
      )
    })
  })

  it('rejects invalid test-name patterns at their source location', async () => {
    await withTempDir('remix-config-invalid-only-', async (cwd) => {
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        ['{', '  "test": {', '    "only": ["/checkout/z"]', '  }', '}'].join('\n'),
        'utf8',
      )

      await assert.rejects(
        () => loadRemixConfig(cwd, undefined),
        (error: unknown) => {
          assert.equal(getErrorCode(error), 'RMX_INVALID_CONFIG')
          assert.match(String(error), /remix\.json:3:14/)
          assert.match(String(error), /valid JavaScript regular expression/)
          return true
        },
      )
    })
  })

  it('treats a pattern whose trailing slash is escaped as a plain pattern', async () => {
    await withTempDir('remix-config-escaped-only-', async (cwd) => {
      // "/a\\/" has no closing delimiter (the trailing slash is escaped), so it
      // falls back to a case-insensitive plain pattern instead of a literal.
      await fs.writeFile(
        path.join(cwd, 'remix.json'),
        ['{', '  "test": {', '    "only": ["/a\\\\/"]', '  }', '}'].join('\n'),
        'utf8',
      )

      assert.deepEqual(await loadRemixConfig(cwd, undefined), { test: { only: ['/a\\/'] } })
    })
  })

  it('declares its JSON Schema dialect without an unpublished identifier', async () => {
    let schema = JSON.parse(
      await fs.readFile(path.join(ROOT_DIR, 'packages', 'cli', 'schema', 'remix.json'), 'utf8'),
    )

    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema')
    assert.equal('$id' in schema, false)
  })
})

async function withTempDir(
  prefix: string,
  callback: (dir: string) => Promise<void>,
): Promise<void> {
  let dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))

  try {
    await callback(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

function getErrorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}
