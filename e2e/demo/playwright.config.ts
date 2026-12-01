import { defineConfig, devices } from '@playwright/test'
import { DEMO_PORT } from './paths.ts'

// The browser demo's own checks, run against the built demo with no server behind it, unlike the
// main suite. Build it first with npm run build in demo
export default defineConfig({
  testDir: '.',
  fullyParallel: true,
  // Each page runs the app's server and database in its own worker, so two at once is all a runner
  // keeps to time
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? 'github' : 'list',
  outputDir: '../test-results/demo',
  // As the main suite allows, since every screen opens behind the app's own loading screen
  timeout: 120_000,
  expect: { timeout: 15_000 },

  use: {
    baseURL: `http://127.0.0.1:${DEMO_PORT}`,
    locale: 'en-CA',
    // Far from the demo user's own timezone, so the demo has to open on its own day wherever the
    // visitor is
    timezoneId: 'Pacific/Auckland',
    trace: 'retain-on-failure',
  },

  // The reload check keeps a choice only the desktop navigation offers, and bank sync's flow is the
  // same at every size, so the phone runs the rest
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { ...devices['Pixel 7'] }, testIgnore: ['reload.spec.ts', 'bank-sync.spec.ts'] },
  ],

  webServer: {
    command: 'node demo/serve.ts',
    cwd: '..',
    url: `http://127.0.0.1:${DEMO_PORT}`,
    reuseExistingServer: false,
  },
})
