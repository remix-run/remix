import { defineConfig } from 'playwright/test'

// Conformance tests share mutable server fixture state (`/__reset`, `/__requests`, `/__gate/*`),
// so tests execute serially in a single worker.
export default defineConfig({
  testDir: '.',
  testMatch: '*.test.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox-native', use: { browserName: 'firefox' }, grep: /Progressive enhancement:/ },
    { name: 'webkit-native', use: { browserName: 'webkit' }, grep: /Progressive enhancement:/ },
  ],
})
