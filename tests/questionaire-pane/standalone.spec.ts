import { test, expect } from '../../fixtures/test.js'
import { loginOwnerFromPage } from '../../fixtures/authenticate-owner.js'

const questionnaireBaseUrl = process.env.E2E_QUESTIONAIRE_BASE_URL || 'http://localhost:4200'

test.describe('questionnaire pane standalone flow', () => {
  test.beforeEach(async () => {
    test.skip(
      process.env.E2E_RUN_QUESTIONAIRE_PANE !== 'true',
      'Set E2E_RUN_QUESTIONAIRE_PANE=true to run questionnaire-pane coverage.'
    )
  })

  test('loads as an independent standalone application', async ({ page }) => {
    await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'domcontentloaded' })

    await expect(page).toHaveTitle('Questionnaire')
    await expect(page.locator('#app')).toBeVisible()
    await expect(page.locator('#PageHeader')).toHaveAttribute('aria-label', 'Solid account')
    await expect(page.locator('body')).not.toContainText('SolidOS dashboard')
  })

  test('shows a useful unauthenticated landing message instead of a broken library', async ({ page }) => {
    await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'domcontentloaded' })

    await expect(page.locator('#app')).not.toContainText('Loading questionnaire…', { timeout: 15_000 })
    await expect(page.locator('#app')).toContainText(
      /Open a questionnaire with \?subject=|Sign in to create a questionnaire/
    )
  })

  test('uses the account created on localhost:3100 when the questionnaire app runs on localhost:4200', async ({ page }) => {
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })

    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('button', { name: 'Shared with me' })).toBeVisible()
  })

  test('previews, reviews, and explicitly saves accepted generated cards', async ({ page }) => {
    const serviceOrigin = (process.env.E2E_STUDY_CARD_ENDPOINT || 'http://localhost:5001').replace(/\/+$/, '')
    const writes: string[] = []
    const podWrites: string[] = []
    page.on('request', request => {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) writes.push(request.url())
    })
    await page.route('**/study-decks/**', async route => {
      podWrites.push(route.request().url())
      await route.fulfill({ status: 201, body: '' })
    })
    await page.route(`${serviceOrigin}/api/import/document`, async route => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ filename: 'notes.md', mediaType: 'text/markdown', text: 'Facts', characters: 5 })
      })
    })
    await page.route(`${serviceOrigin}/api/generate/flashcards`, async route => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'notes.md',
          cards: [
            { front: 'What is the fact?', back: 'Facts', sourceReference: 'notes.md', difficulty: 'easy' },
            { front: 'Second prompt', back: 'Second answer', sourceReference: 'notes.md', difficulty: 'medium' }
          ]
        })
      })
    })

    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Generate study cards' }).click()
    await page.locator('input[type=file]').setInputFiles({
      name: 'notes.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('Facts')
    })
    await page.getByRole('button', { name: 'Generate preview' }).click()
    await expect(page.locator('[data-card-id="card-1"]')).toContainText('pending')

    const front = page.locator('[data-card-id="card-1"] input[data-card-field="front"]')
    await front.fill('Edited prompt')
    await page.locator('[data-card-id="card-1"] button[data-card-action="accept"]').click()
    await page.locator('[data-card-id="card-2"] button[data-card-action="reject"]').click()

    await expect(page.locator('[data-card-id="card-1"]')).toContainText('accepted')
    await expect(page.locator('[data-card-id="card-1"] input[data-card-field="front"]')).toHaveValue('Edited prompt')
    await expect(page.locator('[data-card-id="card-2"]')).toContainText('rejected')
    await expect(page.locator('body')).toContainText('1 accepted · 0 pending · 1 rejected')
    page.once('dialog', dialog => { void dialog.accept() })
    await page.getByRole('button', { name: 'Confirm accepted cards' }).click()
    await expect(page.locator('body')).toContainText('Saved accepted cards to')
    await expect(page.locator('pre')).toContainText('quiz:StudyCard')
    expect(podWrites.length).toBeGreaterThan(0)
    await page.getByRole('button', { name: 'Export Solid Memo RDF' }).click()
    await expect(page.locator('body')).toContainText('Solid Memo RDF export preview is ready')
    const memoPreview = page.locator('pre').filter({ hasText: 'a sm:Deck' })
    await expect(memoPreview).toBeVisible()
    await expect(memoPreview).not.toContainText('accepted')
    await expect(memoPreview).not.toContainText('rejected')
    expect(writes.filter(url => url.includes('/api/')).every(url =>
      url.endsWith('/api/import/document') || url.endsWith('/api/generate/flashcards')
    )).toBe(true)
  })

  test('flags duplicate generated cards for review before saving', async ({ page }) => {
    const serviceOrigin = (process.env.E2E_STUDY_CARD_ENDPOINT || 'http://localhost:5001').replace(/\/+$/, '')
    await page.route(`${serviceOrigin}/api/import/document`, async route => {
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ filename: 'notes.md', mediaType: 'text/markdown', text: 'Facts', characters: 5 }) })
    })
    await page.route(`${serviceOrigin}/api/generate/flashcards`, async route => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'notes.md',
          cards: [
            { front: 'What is Solid?', back: 'A web standard', sourceReference: 'notes.md', difficulty: 'easy' },
            { front: ' what IS solid? ', back: 'A   web standard', sourceReference: 'notes.md', difficulty: 'easy' }
          ]
        })
      })
    })
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Generate study cards' }).click()
    await page.locator('input[type=file]').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('Facts') })
    await page.getByRole('button', { name: 'Generate preview' }).click()
    await expect(page.locator('body')).toContainText('1 duplicate card detected; review before saving.')
    await expect(page.locator('[data-card-id="card-2"] strong')).toContainText('duplicate')
  })
})
