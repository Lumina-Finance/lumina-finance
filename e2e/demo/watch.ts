// What the demo's checks watch on a page: every request it and its worker make, and every error they log

import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { expect, type Page } from '@playwright/test'
import { DEMO_DIST_DIR } from './paths.ts'

/** Every file the build holds, as the path a browser asks for it by */
async function listBuiltFiles(): Promise<Set<string>> {
  const entries = await readdir(DEMO_DIST_DIR, { recursive: true, withFileTypes: true })
  return new Set([
    ...entries
      .filter((entry) => entry.isFile())
      .map((entry) => `/${path.relative(DEMO_DIST_DIR, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')}`),
  ])
}

/**
 * Records what the page and its worker ask the network for, and what they log as an error. A request
 * the content security policy blocks never reaches the network, so it shows only as an error
 *
 * @returns A check that fails on any request for something other than one of the build's own files,
 * and on any error logged
 */
export function watchPage(page: Page): (baseURL: string | undefined) => Promise<void> {
  const requests: URL[] = []
  const pages = new Set<string>()
  const errors: string[] = []
  page.context().on('request', (request) => {
    const url = new URL(request.url())
    if (url.protocol === 'data:' || url.protocol === 'blob:') return
    // The address a check opens the page at is the page itself, served from the build's index.html
    if (request.isNavigationRequest()) pages.add(url.href)
    requests.push(url)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))

  return async (baseURL) => {
    const builtFiles = await listBuiltFiles()
    const origin = new URL(baseURL ?? '').origin
    const isOwn = (url: URL) => url.origin === origin && (builtFiles.has(url.pathname) || pages.has(url.href))
    expect(requests.filter((url) => !isOwn(url)).map(String)).toEqual([])
    expect(errors).toEqual([])
  }
}

/** Waits for the screen to finish loading its data, and fails if it shows an error in its place */
export async function waitForScreen(page: Page): Promise<void> {
  await expect(page.locator('#app-page-content[aria-busy="false"]')).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('#app-page-content [aria-label^="Loading"]')).toHaveCount(0)
  await expect(page.locator('#app-page-content').getByRole('alert')).toHaveCount(0)
}
