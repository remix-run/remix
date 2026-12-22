# `node-tsx` CHANGELOG

This is the changelog for [`node-tsx`](https://github.com/remix-run/remix/tree/main/packages/node-tsx). It follows [semantic versioning](https://semver.org/).

## v1.0.2

### Patch Changes

- Fix CommonJS `.ts` files with type-only `import type` or `export type` declarations failing to load on Node.js 24 (`ERR_REQUIRE_CYCLE_MODULE` for package-less files and `SyntaxError: Unexpected token 'export'` in `"type": "commonjs"` packages) due to the synthetic trailing `export {};` emitted by `oxc-transform`. ([#12565](https://github.com/remix-run/remix/pull/12565))

## v1.0.1

### Patch Changes

- Stop `loadModule()` from printing a `module.register()` deprecation warning (`DEP0205`) on Node.js 26. Scoped loaders now register synchronous in-thread hooks with `module.registerHooks()`. ([#12460](https://github.com/remix-run/remix/pull/12460))

## v1.0.0

### Major Changes

- First stable release.

## v0.1.2

### Patch Changes

- Declare which package modules have side effects.

## v0.1.1

### Patch Changes

- Fix `loadModule()` in built packages so it registers the emitted JavaScript hooks file instead of a missing TypeScript source file (see #11441).

## v0.1.0

### Minor Changes

- Initial release of `@remix-run/node-tsx`, a Node.js loader for running `.ts`, `.tsx`, and `.jsx` files with TypeScript and JSX syntax support.

  The loader transforms TypeScript syntax that requires JavaScript output, including enums, runtime namespaces, and parameter properties. It reads JSX compiler options from the nearest `tsconfig.json` and supports scoped module loading through `@remix-run/node-tsx/load-module`.
