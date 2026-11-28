import type { Page } from '@playwright/test'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { expect, test } from '../../fixtures/test.js'

const padUrl = process.env.E2E_PAD_URL

test.describe('pad collaboration', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_PAD_COLLAB !== 'true',
      'Set E2E_RUN_PAD_COLLAB=true to run pad collaboration coverage.'
    )
    test.skip(
      !padUrl,
      'Set E2E_PAD_URL to an application URL for a disposable Notepad resource.'
    )

    await authenticateProfileOwner(page)
    await page.goto(padUrl!, { waitUntil: 'domcontentloaded' })
  })

  test('coalesces rapid typing into one final saved line', async ({ page }) => {
    const input = await waitForPadInput(page)
    const value = `rapid-${Date.now()}`
    const save = waitForPadSave(page)

    await input.fill('')
    await input.pressSequentially(value, { delay: 0 })
    await save

    await expect(input).toHaveValue(value)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(await waitForPadInput(page)).toHaveValue(value)
  })

  test('leaves concurrent edits as one consistent, non-duplicated line', async ({ page }) => {
    const collaborator = await page.context().newPage()
    await collaborator.goto(padUrl!, { waitUntil: 'domcontentloaded' })

    const first = await waitForPadInput(page)
    const second = await waitForPadInput(collaborator)
    const firstValue = `tab-a-${Date.now()}`
    const secondValue = `tab-b-${Date.now()}`

    await Promise.all([
      saveInput(page, first, firstValue),
      saveInput(collaborator, second, secondValue)
    ])

    await Promise.all([
      page.reload({ waitUntil: 'domcontentloaded' }),
      collaborator.reload({ waitUntil: 'domcontentloaded' })
    ])

    const settledFirst = await waitForPadInput(page)
    const settledSecond = await waitForPadInput(collaborator)
    const [firstResult, secondResult] = await Promise.all([
      settledFirst.inputValue(),
      settledSecond.inputValue()
    ])

    expect(firstResult === firstValue || firstResult === secondValue).toBe(true)
    expect(secondResult === firstValue || secondResult === secondValue).toBe(true)
    expect(firstResult).toBe(secondResult)
    await expect(page.locator('.pad-main input[type="text"]')).toHaveCount(1)
    await expect(collaborator.locator('.pad-main input[type="text"]')).toHaveCount(1)
    await collaborator.close()
  })
})

async function waitForPadInput (page: Page) {
  const input = page.locator('.pad-main input[type="text"]').first()
  await expect(input).toBeVisible({ timeout: 15_000 })
  return input
}

function waitForPadSave (page: Page): Promise<unknown> {
  return page.waitForResponse(response => {
    const method = response.request().method()
    return (method === 'PATCH' || method === 'PUT') &&
      response.url() !== page.url() &&
      response.ok()
  }, { timeout: 15_000 })
}

async function saveInput (page: Page, input: ReturnType<Page['locator']>, value: string): Promise<void> {
  const save = waitForPadSave(page)
  await input.fill(value)
  await save
}
