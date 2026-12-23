Added a browser error overlay to `createAssetServer()` when `hmr` is enabled. Browser script or stylesheet compilation errors, unresolved imports, runtime HMR update errors, and dev server crashes now display a dismissible error overlay with source code frames and stack traces instead of failing silently. Pass `errorOverlay: false` in `hmr` to disable it:

```ts
let assetServer = createAssetServer({
  basePath: '/assets',
  allowFiles: ['app/routes.ts', 'app/**/public/**'],
  hmr: {
    channel: createBrowserHmrChannel,
    errorOverlay: false,
  },
  watch: true,
})
```

The overlay stays above application content without discarding page state and dismisses automatically once the error is fixed. Compilation errors in non-accepting browser entries now show the overlay instead of reloading into a broken page, and runtime errors during accepted HMR updates recover in place once fixed.
