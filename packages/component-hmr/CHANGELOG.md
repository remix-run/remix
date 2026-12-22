# `component-hmr` CHANGELOG

This is the changelog for [`component-hmr`](https://github.com/remix-run/remix/tree/main/packages/component-hmr). It follows [semantic versioning](https://semver.org/).

## v1.1.0

### Minor Changes

- Added the `@remix-run/component-hmr/bun-hmr` subpath exporting a server component HMR source transform for `@remix-run/bun-hmr`. ([#12502](https://github.com/remix-run/remix/pull/12502))

### Patch Changes

- Support HMR for arrow-function components and `clientEntry()` setups. ([#12570](https://github.com/remix-run/remix/pull/12570))

- Improve HMR support for modules with non-component PascalCase exports, leaving `async` and generator functions, helpers that do not return a synchronous render function, and `clientEntry()` functions without a top-level return untouched while continuing to track them for module boundary invalidation. ([#12569](https://github.com/remix-run/remix/pull/12569))

## v1.0.3

### Patch Changes

- Improve HMR support for default and destructured parameters, nested declarations, assignments during render, and components sharing a variable declaration with other exports. ([#12404](https://github.com/remix-run/remix/pull/12404))

- Fix component setup running twice after a setup edit when the component has no retained setup bindings or parameters. ([#12430](https://github.com/remix-run/remix/pull/12430))

- Fix failed HMR edits replacing working component implementations when a module throws or rejects a top-level `await`. Existing references and setup callbacks continue to use the last working version. ([#12455](https://github.com/remix-run/remix/pull/12455))

- Improve source map coverage for moved setup code, parameter defaults and rewritten binding references. ([#12399](https://github.com/remix-run/remix/pull/12399))

## v1.0.2

### Patch Changes

- Fix a `ReferenceError` during HMR when a component's setup creates a callback that uses a setup variable declared after it, such as an `abort` listener that calls a `let reset = () => {}` declared further down. The same code worked without HMR, so whether it broke in development depended only on the order of the setup declarations. ([#12290](https://github.com/remix-run/remix/pull/12290))

## v1.0.1

### Patch Changes

- Fix stale hydration boundaries in fresh server responses after adding or removing `clientEntry` during HMR ([#11966](https://github.com/remix-run/remix/issues/11966)). These edits restart the app server automatically, while ordinary render-only edits continue to update in place. ([#11982](https://github.com/remix-run/remix/pull/11982))

## v1.0.0

### Major Changes

- First stable release.

  The `@remix-run/component-hmr` package provides Remix component HMR runtimes, browser transforms, and Node module hooks.

  Applications previously using component HMR from `@remix-run/ui-hmr` should replace that dependency with `@remix-run/component-hmr`:

  ```diff
   {
     "devDependencies": {
  -    "@remix-run/ui-hmr": "^0.1.1"
  +    "@remix-run/component-hmr": "^1.0.0"
     }
   }
  ```

  Applications using the `remix` package should rename `remix/ui-hmr` entrypoints to `remix/component-hmr`.

  Rename the asset loader to `componentHmr()`:

  ```diff
  -import { uiHmr } from 'remix/ui-hmr/assets'
  +import { componentHmr } from 'remix/component-hmr/assets'

   let assetServer = createAssetServer({
     scripts: {
  -    loaders: [uiHmr()],
  +    loaders: [componentHmr()],
     },
  })
  ```

  Rename the Node import loader used by development servers:

  ```diff
  -node --import remix/ui-hmr/node server.ts
  +node --import remix/component-hmr/node server.ts
  ```

  Direct-package consumers should use `@remix-run/component-hmr/node` instead. The browser and server runtime subpaths have moved in the same way.

## v0.1.0

### Minor Changes

- Add the initial `@remix-run/component-hmr` package for Remix component HMR runtimes, browser transforms, and Node module hooks.

  Applications previously using component HMR from `@remix-run/ui-hmr` should replace that dependency with `@remix-run/component-hmr`:

  ```diff
   {
     "devDependencies": {
  -    "@remix-run/ui-hmr": "^0.1.1"
  +    "@remix-run/component-hmr": "^0.1.0"
     }
   }
  ```

  Applications using the `remix` package should rename `remix/ui-hmr` entrypoints to `remix/component-hmr`.

  Rename the asset loader to `componentHmr()`:

  ```diff
  -import { uiHmr } from 'remix/ui-hmr/assets'
  +import { componentHmr } from 'remix/component-hmr/assets'

   let assetServer = createAssetServer({
     scripts: {
  -    loaders: [uiHmr()],
  +    loaders: [componentHmr()],
     },
  })
  ```

  Rename the Node import loader used by development servers:

  ```diff
  -node --import remix/ui-hmr/node server.ts
  +node --import remix/component-hmr/node server.ts
  ```

  Direct-package consumers should use `@remix-run/component-hmr/node` instead. The browser and server runtime subpaths have moved in the same way.
