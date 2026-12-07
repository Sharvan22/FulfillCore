import 'dotenv/config'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_PATH || (existsSync(edge) ? edge : undefined),
  headless: true
})
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 880 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('http://127.0.0.1:' + (process.env.API_PORT || 3000))
  await page.getByLabel('Password', { exact: true }).fill(process.env.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('heading', { name: 'Recent orders' }).waitFor()
  for (const view of [
    'Orders',
    'Warehouses',
    'Inventory',
    'Shipments',
    'Event timeline',
    'Failed jobs',
    'System health',
    'Failure Lab'
  ]) {
    await page.getByRole('navigation').getByRole('button', { name: view, exact: true }).click()
    await page.getByRole('heading', { name: view, exact: true }).waitFor()
    if (view === 'System health') await page.getByText('PostgreSQL', { exact: true }).waitFor()
    else if (view === 'Failure Lab') await page.getByRole('combobox').waitFor()
    else await page.getByRole('table').waitFor()
    assert.equal(await page.getByRole('alert').count(), 0, view)
  }
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('heading', { name: 'Operations sign-in' }).waitFor()
  assert.deepEqual(errors, [])
  console.log('Browser passed login, overview, eight navigation views and sign-out.')
} finally {
  await browser.close()
}
