import AxeBuilder from '@axe-core/playwright'
import { test, expect } from '../../fixtures/test.js'
import type { Locator } from '@playwright/test'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { createContainer, createResource, seedSlideshowFolderPaneCase } from '../../fixtures/folder-pane.js'
import { getLocalRuntime } from '../../fixtures/local-runtime.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'

type ExplorerProvider = HTMLElement & {
  pane?: { name?: string }
}

async function expectContentsAndSlideshow (resource: Locator): Promise<void> {
  const actionMenu = resource.locator('solid-ui-resource-actions-menu')
  const items = actionMenu.locator('solid-ui-menu-item')
  await expect.poll(async () => (await items.first().textContent())?.trim())
    .toMatch(/^Contents( \(\d+\))?$/)
  await expect(actionMenu.getByRole('menuitem', { name: 'Slideshow', exact: true })).toBeVisible()
  const labels = (await items.allTextContents()).map(label => label.trim())
  expect(labels.filter(label => /^Contents( \(\d+\))?$/.test(label))).toHaveLength(1)
}

test.describe('folder-pane slideshow', () => {
  test.setTimeout(120_000)

  test('opens an individual image in the image pane from a container listing', async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )
    const podUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!podUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to run folder-pane coverage.')
    if (!podUrl) return

    await authenticateProfileOwner(page)
    await page.setViewportSize({ width: 390, height: 844 })
    const containerUrl = await createContainer(page, podUrl, `single-image-${Date.now()}`)
    const imageUrl = new URL('image.png', containerUrl).toString()
    await page.evaluate(async ({ imageUrl }) => {
      const session = (window as typeof window & {
        SolidLogic?: { authSession?: { fetch?: typeof fetch, authFetch?: typeof fetch } }
      }).SolidLogic?.authSession
      const authenticatedFetch = session?.authFetch ?? session?.fetch
      if (!authenticatedFetch) throw new Error('The folder-pane test has no authenticated Solid session.')
      const canvas = document.createElement('canvas')
      canvas.width = 32
      canvas.height = 32
      const canvasContext = canvas.getContext('2d')
      if (!canvasContext) throw new Error('Unable to create the single-image fixture.')
      canvasContext.fillStyle = 'teal'
      canvasContext.fillRect(0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(value => value ? resolve(value) : reject(new Error('Unable to encode the single-image fixture.')), 'image/png')
      )
      const response = await authenticatedFetch.call(session, imageUrl, {
        method: 'PUT',
        headers: { 'content-type': 'image/png' },
        body: await blob.arrayBuffer()
      })
      if (!response.ok) throw new Error(`Could not create ${imageUrl}: ${response.status}`)
    }, { imageUrl })

    await page.goto(containerUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('folder-pane-container')).toBeVisible({ timeout: 20_000 })
    const imageResource = page.locator(`folder-pane-container li[data-resource-id][about="<${imageUrl}>"]`)
    await expect(imageResource).toBeVisible()
    await imageResource.locator('button.resource-open-button').click()
    const imageProvider = page.locator('folder-pane-view solid-ui-file-explorer-provider')
    await expect.poll(() => imageProvider.evaluate((element: ExplorerProvider) => element.pane?.name || null))
      .toBe('image')
    const image = imageProvider.locator('img[alt^="Image preview"]')
    await expect(image).toBeVisible()
    const imageBounds = await image.boundingBox()
    expect(imageBounds).not.toBeNull()
    if (imageBounds) {
      expect(imageBounds.x).toBeGreaterThanOrEqual(0)
      expect(imageBounds.x + imageBounds.width).toBeLessThanOrEqual(390)
    }
    const results = await new AxeBuilder({ page })
      .include('img.image-pane__image')
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze()
    expect(results.violations).toEqual([])
  })

  for (const imageCount of [1, 2] as const) {
    test(`defaults a ${imageCount}-image container to Contents and offers Slideshow in standalone, grid, and list views`, async ({ page }) => {
      test.skip(
        process.env.E2E_RUN_FOLDER_PANE !== 'true',
        'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
      )
      const podUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
      test.skip(!podUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to run folder-pane coverage.')
      if (!podUrl) return

      await authenticateProfileOwner(page)
      await openFolderPane(page, podUrl)
      const slideshow = await seedSlideshowFolderPaneCase(page, podUrl, imageCount)

      await page.goto(slideshow.containerUrl, { waitUntil: 'domcontentloaded' })
      await expect(page.locator('folder-pane-container')).toBeVisible()
      await expect(page.locator('.bss-slides')).toHaveCount(0)
      const soloHeader = page.locator('folder-pane-storage-header')
      await soloHeader.getByTitle('More options').click()
      await expectContentsAndSlideshow(soloHeader)
      await soloHeader.getByRole('menuitem', { name: 'Slideshow', exact: true }).click()
      const soloProvider = page.locator('folder-pane-view solid-ui-file-explorer-provider')
      await expect.poll(() => soloProvider.evaluate((element: ExplorerProvider) => element.pane?.name || null))
        .toBe('slideshow')
      await expect(soloProvider.locator('.bss-slides figure')).toHaveCount(imageCount)

      for (const view of ['grid', 'list']) {
        await page.goto(getLocalRuntime().profileUrl, { waitUntil: 'domcontentloaded' })
        await openFolderPane(page, podUrl)
        if (view === 'list') {
          await page.locator('folder-pane-storage-header solid-ui-button[aria-label="List view"]').click()
        }
        const resource = page.locator(`folder-pane-container [data-resource-id][about="<${slideshow.containerUrl}>"]`)
        await expect(resource).toBeVisible()
        await resource.getByTitle('More options').click()
        await expectContentsAndSlideshow(resource)
        await expect(page.getByRole('menuitem', { name: 'Manage Access', exact: true })).toBeVisible()
        await page.keyboard.press('Escape')
        await resource.locator('button.resource-open-button').click()

        await expect(page.locator('folder-pane-content > folder-pane-container')).toBeVisible()
        await expect(page.locator('folder-pane-content .bss-slides')).toHaveCount(0)

        const header = page.locator('folder-pane-storage-header')
        await header.getByTitle('More options').click()
        await expectContentsAndSlideshow(header)
        await header.getByRole('menuitem', { name: 'Slideshow', exact: true }).click()
        const regularProvider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
        await expect.poll(() => regularProvider.evaluate((element: ExplorerProvider) => element.pane?.name || null))
          .toBe('slideshow')
        await page.keyboard.press('Escape')

        const figures = regularProvider.locator('.bss-slides figure')
        await expect(figures).toHaveCount(imageCount)
        await expect.poll(() => figures.evaluateAll(elements =>
          elements.map(element => element.querySelector('img')?.getAttribute('src') || '')
        )).toEqual(slideshow.imageUrls.map(() => expect.stringMatching(/^blob:/)))

        await expect(figures.nth(0)).toHaveClass(/bss-show/)
        if (imageCount > 1) {
          await regularProvider.locator('.bss-next').click()
          await expect(figures.nth(1)).toHaveClass(/bss-show/)
          await expect(figures.nth(0)).not.toHaveClass(/bss-show/)
          await regularProvider.locator('.bss-prev').click()
          await expect(figures.nth(0)).toHaveClass(/bss-show/)
        }

        await header.getByTitle('More options').click()
        await expectContentsAndSlideshow(header)
        await header.getByRole('menuitem', { name: /^Contents( \(\d+\))?$/ }).click()
        await expect(page.locator('folder-pane-content > folder-pane-container')).toBeVisible()
        await expect(page.locator('folder-pane-content .bss-slides')).toHaveCount(0)
      }
    })
  }

  test('storage-header offers Contents for empty and indexed containers', async ({ page }) => {
    test.setTimeout(60_000)
    test.skip(process.env.E2E_RUN_FOLDER_PANE !== 'true', 'Set E2E_RUN_FOLDER_PANE=true.')
    const podUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!podUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL.')
    if (!podUrl) return

    await authenticateProfileOwner(page)
    const emptyUrl = await createContainer(page, podUrl, `empty-menu-${Date.now()}`)
    const indexedUrl = await createContainer(page, podUrl, `indexed-menu-${Date.now()}`)
    await createResource(page, indexedUrl, 'index.ttl', '<#this> <http://www.w3.org/2000/01/rdf-schema#label> "Indexed folder".', 'text/turtle')

    // A fresh page load must discover an empty container without prior row-menu loading.
    await page.goto(emptyUrl, { waitUntil: 'domcontentloaded' })
    const header = page.locator('folder-pane-storage-header')
    await expect(header).toBeVisible()
    await header.getByTitle('More options').click()
    await expect(header.getByRole('menuitem', { name: /^Contents( \(\d+\))?$/ })).toBeVisible()
    await expect.poll(async () => (await header.locator('solid-ui-resource-actions-menu solid-ui-menu-item').first().textContent())?.trim())
      .toMatch(/^Contents( \(\d+\))?$/)
    await page.keyboard.press('Escape')

    for (const view of ['grid', 'list']) {
      await page.goto(getLocalRuntime().profileUrl, { waitUntil: 'domcontentloaded' })
      await openFolderPane(page, podUrl)
      if (view === 'list') {
        await header.locator('solid-ui-button[aria-label="List view"]').click()
      }
      const resource = page.locator(`folder-pane-container [data-resource-id][about="<${indexedUrl}>"]`)
      await expect(resource).toBeVisible()
      await resource.getByTitle('More options').click()
      const rowContents = resource.getByRole('menuitem', { name: /^Contents( \(\d+\))?$/ })
      await expect(rowContents).toBeVisible()
      const rowLabels = (await resource.locator('solid-ui-menu-item').allTextContents()).map(label => label.trim())
      await page.keyboard.press('Escape')
      await resource.locator('button.resource-open-button').click()
      await header.getByTitle('More options').click()
      await expect(header.getByRole('menuitem', { name: /^Contents( \(\d+\))?$/ })).toBeVisible()
      await expect.poll(async () => (await header.locator('solid-ui-resource-actions-menu solid-ui-menu-item').allTextContents()).map(label => label.trim()))
        .toEqual(rowLabels)
      await header.getByRole('menuitem', { name: /^Contents( \(\d+\))?$/ }).click()
      await expect(page.locator('folder-pane-content > folder-pane-container')).toBeVisible()
    }
  })
})
