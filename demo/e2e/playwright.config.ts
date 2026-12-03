import { defineConfig, devices } from '@playwright/test'
import { DEMO_PORT } from './paths.ts'

// The browser demo's own checks, run against the built demo with no server behind it, unlike the
// app's browser suite. Build it first with npm run build in this folder's parent
export default defineConfig({
  testDir: '.',
  fullyParallel: true,
  // Each page runs the app's server and database in its own worker, so two at once is all a runner
  // keeps to time
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? 'github' : 'list',
  outputDir: '../test-results',
  // As the main suite allows, since every screen opens behind the app's own loading screen
  timeout: 120_000,
  expect: { timeout: 15_000 },

  use: {
    baseURL: `http://127.0.0.1:${DEMO_PORT}`,
    locale: 'en-CA',
    // Far from the demo user's own timezone, Toronto, where the browser's own day is already the next
    // one. The app counts days in the user's timezone, so the demo still has to open on its own day
    timezoneId: 'Pacific/Auckland',
    trace: 'retain-on-failure',
  },

  // Each spec says at its top which sizes it runs at and why
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { ...devices['Pixel 7'] }, testMatch: ['opening.spec.ts'], grep: /@every-size/ },
  ],

  webServer: {
    command: 'node e2e/serve.ts',
    cwd: '..',
    url: `http://127.0.0.1:${DEMO_PORT}`,
    reuseExistingServer: false,
  },
})
