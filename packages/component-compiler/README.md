# component-compiler

Zero-VDOM Oxc compiler and module loaders for Remix components. Compiles Remix component render functions into direct DOM template blocks (`target: 'client'`) or direct HTML string writes (`target: 'server'`), falling back seamlessly to the standard runtime for dynamic or unsupported patterns.

## Features

- **Zero-VDOM Client Compilation**: Compiles component render functions into `<template>` clones with direct DOM bindings, keyed list reconciliation, and single-pass SSR hydration targeting `remix/component/block-runtime`
- **Direct SSR Compilation**: Pre-escapes static markup, pre-hashes static `css()` rules, lowers `.map()` loops, and strips client-only mixins (`on`, `ref`) targeting `remix/component/ssr-runtime`
- **TSX/JSX and Transpiled JS Support**: Compiles both authored TSX/JSX and transpiled automatic-JSX (`jsx`/`jsxs`/`jsxDEV`) modules
- **Source Maps**: Generates Source Map v3 payloads via `sourceMap: true`
- **Ready-Made Loaders**: Ships a `remix/assets` loader (`remix/component-compiler/assets`) and a Node SSR loader (`remix/component-compiler/node`)

## Installation

```sh
npm i remix
```

## Usage

### With `remix/assets` (browser)

```ts
import { createAssetServer } from 'remix/assets'
import { componentCompiler } from 'remix/component-compiler/assets'

export const assets = createAssetServer({
  basePath: '/assets',
  rootDir: import.meta.dirname,
  allowFiles: ['app/**/*.ts', 'app/**/*.tsx'],
  allowPackages: ['remix'],
  scripts: {
    loaders: [componentCompiler()],
  },
})
```

### With Node (SSR)

Register the server loader after `remix/node-tsx`:

```sh
node --import remix/node-tsx --import remix/component-compiler/node server.ts
```

### Direct compiler API

```ts
import { compileRemixBlocks } from 'remix/component-compiler'

let result = compileRemixBlocks(source, {
  filename: 'app/card.tsx',
  target: 'client', // or 'server'
  sourceMap: true,
})
```

`compileRemixBlocks(source, options?)` accepts `CompileOptions`:

- `filename` - Module path used to infer syntax (`.tsx`, `.jsx`, `.ts`, `.js`) and populate source maps
- `target` - `'client'` (default) emits Slot-Blocks for `remix/component/block-runtime`; `'server'` emits direct SSR HTML writes for `remix/component/ssr-runtime`
- `runtimeImport` - Override the generated runtime import specifier
- `sourceMap` - Generate a Source Map v3 object in `result.map`

It returns a `CompileResult` with `{ code, changed, map? }`.

## Related Packages

- [`component`](https://github.com/remix-run/remix/tree/main/packages/component) - Component runtime (`remix/component`, `remix/component/block-runtime`, `remix/component/ssr-runtime`)
- [`assets`](https://github.com/remix-run/remix/tree/main/packages/assets) - On-demand ESM asset server (`remix/assets`)
- [`component-hmr`](https://github.com/remix-run/remix/tree/main/packages/component-hmr) - Hot module replacement transforms and loaders for Remix components

## License

See [LICENSE](https://github.com/remix-run/remix/blob/main/LICENSE)
