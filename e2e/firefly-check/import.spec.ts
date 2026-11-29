/**
 * Imports the seeded Firefly III exports through the real import screen as a new user, then
 * compares what Lumina holds with what Firefly III's own API said about the same data
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

import { signUpUser } from '../support/api'
import { chooseFromDropdown, logInViaApi, leaveImportSetup, openPage, showImportSetup } from '../support/app'
import { checkExpected } from '../support/import-check/compare.ts'
import { readLumina } from '../support/import-check/lumina.ts'
import { captureUploads } from '../support/import-check/uploads.ts'
import { compareImport } from './compare.ts'
import { EXPECTED_DIFFERENCES } from './expected-differences.ts'
import { buildUploadFixture } from './upload-fixture.ts'
import type { FireflyManifest, FireflyRunInfo } from './manifest.ts'

const OUTPUT_DIR = join(import.meta.dirname, 'output')

test('a Firefly III export imports to the balances, totals and budgets Firefly III reports', async ({ page, request }, testInfo) => {
  const read = (name: string) => readFile(join(OUTPUT_DIR, name), 'utf8').catch(() => {
    throw new Error(`${name} is missing from ${OUTPUT_DIR}. Run firefly-check/seed.sh first`)
  })
  const manifest = JSON.parse(await read('manifest.json')) as FireflyManifest
  const runInfo = JSON.parse(await read('run.json')) as FireflyRunInfo

  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings/migrate')
  await chooseFromDropdown(page.locator('body'), 'Data source', /^Firefly III/)

  // Every request of the import run, kept in the results beside the comparison with the commit's
  // summary, and made into the fixture the backend test replays
  const uploads = captureUploads(page)

  const files = page.locator('input[type="file"][accept=".csv,text/csv"]')
  // The screen reads one file at a time and refuses another meanwhile, so each lands before the next
  for (const [index, name] of ['transactions.csv', 'budgets.csv', 'accounts.csv'].entries()) {
    await expect(files.nth(index)).toBeEnabled()
    await files.nth(index).setInputFiles(join(OUTPUT_DIR, name))
    // The setup panel collapses once the last file lands, so it is slid out to see that file
    if (index === 2) await showImportSetup(page)
    await expect(page.getByText(name, { exact: true })).toBeVisible()
  }
  await leaveImportSetup(page)

  const commit = page.getByRole('button', { name: 'Commit migration', exact: true })
  await expect(commit).toBeEnabled()
  await commit.click()
  const progress = page.getByRole('dialog', { name: 'Migration progress' })
  // A failed or stopped migration ends the wait too, and fails with what the dialogue says. The migration
  // is most of the test, so only the test's own timeout bounds the wait, not the minute an
  // expectation gets
  const outcome = progress.getByText(/^Migration (complete|failed|stopped)$/)
  await expect(outcome).toBeVisible({ timeout: 0 })
  if (await outcome.textContent() !== 'Migration complete') throw new Error(`The migration did not complete: ${await progress.innerText()}`)

  // Read before Done, since Done leaves the migrate screen. Either title is absent when nothing was skipped
  const readTitle = async (pattern: RegExp) => {
    const title = page.getByText(pattern)
    return await title.count() ? await title.first().textContent() : null
  }
  const skipped = {
    rows: await readTitle(/^\d+ rows? (was|were) not migrated$/),
    budgets: await readTitle(/^\d+ budgets? skipped$/),
  }
  await progress.getByRole('button', { name: 'Done', exact: true }).click()
  const lumina = await readLumina(request, user)
  const differences = compareImport(manifest, runInfo, lumina)
  const { unexpected, stale } = checkExpected(differences, EXPECTED_DIFFERENCES)

  const report = { firefly: runInfo, skipped, differences, unexpected, stale }
  await writeFile(testInfo.outputPath('comparison.json'), `${JSON.stringify(report, null, 2)}\n`)
  await writeFile(testInfo.outputPath('uploads.json'), `${JSON.stringify(uploads, null, 2)}\n`)
  const fixture = buildUploadFixture(uploads, lumina, manifest, runInfo)
  await writeFile(testInfo.outputPath('upload-fixture.json'), `${JSON.stringify(fixture, null, 2)}\n`)

  expect(unexpected, 'differences from Firefly III that are not on the expected list').toEqual([])
  expect(stale, 'expected differences that no longer occur, which should come off the list').toEqual([])
})
