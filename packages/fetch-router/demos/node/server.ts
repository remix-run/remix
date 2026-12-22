import { serve } from '@remix-run/node-fetch-server'

import { router } from './app/router.ts'

const server = await serve({
  port: 44100,
  fetch: router.fetch,
})

console.log(`Server running at ${server.url.origin}`)
