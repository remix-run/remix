const isDevelopment = process.env.NODE_ENV === 'development'

export const hmrRuntime = isDevelopment
  ? process.env.REMIX_BUN_HMR === '1'
    ? await import('remix/bun-hmr/runtime')
    : process.env.REMIX_NODE_HMR === '1'
      ? await import('remix/node-hmr/runtime')
      : undefined
  : undefined
