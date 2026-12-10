Add `@remix-run/component-compiler`, a zero-VDOM Oxc compiler and module loader package for Remix components.

- `compileRemixBlocks()` (`remix/component-compiler`) compiles TSX/JSX and transpiled automatic-JSX modules into Slot-Blocks (`target: 'client'`, targeting `remix/component/block-runtime`) or direct SSR HTML writes (`target: 'server'`, targeting `remix/component/ssr-runtime`) with Source Map v3 support.
- `componentCompiler()` (`remix/component-compiler/assets`) provides a `remix/assets` module loader for browser modules.
- `remix/component-compiler/node` registers a Node `module.registerHooks` loader for compiled SSR.
