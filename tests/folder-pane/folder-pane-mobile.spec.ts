import { test, expect } from '../../fixtures/test.js'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { getLocalRuntime } from '../../fixtures/local-runtime.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'
import {
  ensureContainer,
  seedMobileFolderPaneCase,
  seedNestedFolderPaneCase
} from '../../fixtures/folder-pane.js'

test.describe('folder-pane mobile', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(60_000)
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!containerUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to a readable non-empty container.')
    if (!containerUrl) return

    await page.setViewportSize({ width: 390, height: 844 })
    await authenticateProfileOwner(page)
    await ensureContainer(page, containerUrl, 'public')
    await openFolderPane(page, containerUrl)
  })

  test('hides the desktop sidebar and does not expose separate mobile storage tabs', async ({ page }) => {
    const sidebar = page.locator('folder-pane-sidebar')
    const publicUrl = new URL('public/', process.env.E2E_FOLDER_PANE_CONTAINER_URL!).toString()
    await expect(sidebar).toBeHidden()
    await expect(page.locator('.folder-pane-sidebar-resizer')).toBeHidden()
    await expect(page.locator('.folder-pane-sidebar-toggle')).toBeHidden()
    await expect(page.locator('folder-pane-storage-header nav[aria-label="Storage locations"]')).toHaveCount(0)
    await expect(
      page.locator(`folder-pane-container li[data-resource-id][about="<${publicUrl}>"] button.resource-open-button`)
    ).toBeVisible()
  })

  test('hides expanded navigation when resizing from desktop to mobile', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 844 })
    const sidebar = page.locator('folder-pane-sidebar')
    const toggle = page.locator('.folder-pane-sidebar-toggle')
    if (await toggle.getAttribute('aria-expanded') === 'false') {
      await toggle.click()
    }
    await expect(sidebar).toBeVisible()

    for (const width of [768, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await expect(sidebar).toBeHidden()
      await expect(page.locator('.folder-pane-sidebar-resizer')).toBeHidden()
      await expect(toggle).toBeHidden()
      const bounds = await page.locator('.folder-pane-main-content').evaluate(element => ({
        shell: element.getBoundingClientRect().width,
        content: element.querySelector('.folder-pane-content-column')!.getBoundingClientRect().width
      }))
      expect(bounds.content).toBeCloseTo(bounds.shell, 0)
    }

    await page.setViewportSize({ width: 1280, height: 844 })
    await expect(sidebar).toBeVisible()
    await expect(toggle).toBeVisible()
  })

  test('keeps the mobile storage header and parent breadcrumb, and floats Add for editors', async ({ page }) => {
    const header = page.locator('folder-pane-storage-header')
    await expect(header).toBeVisible()
    const breadcrumbs = header.getByRole('navigation', { name: 'Storage breadcrumb', exact: true })
    await expect(breadcrumbs).toBeVisible()
    await expect(breadcrumbs.locator('li')).toHaveCount(1)
    const publicUrl = new URL('public/', process.env.E2E_FOLDER_PANE_CONTAINER_URL!).toString()
    await page.locator(`folder-pane-container [data-resource-id][about="<${publicUrl}>"] button.resource-open-button`).click()
    const rootLabel = new URL(process.env.E2E_FOLDER_PANE_CONTAINER_URL!).pathname
      .split('/').filter(Boolean).at(-1)!
    await expect(breadcrumbs.getByRole('button', { name: rootLabel, exact: true })).toBeVisible()
    await expect(breadcrumbs.locator('li')).toHaveCount(2)
    await expect(breadcrumbs.locator('li').last()).toBeHidden()
    const add = header.getByRole('button', { name: 'Add', exact: true })
    await expect(add).toBeVisible()
    await expect(header.locator('.folder-pane-storage-header-add-trigger')).toHaveCSS('position', 'fixed')

    await add.click()
    await expect(page.getByRole('menuitem', { name: 'Upload', exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: /^New / }).first()).toBeVisible()
  })

  test('shows the visible parent breadcrumb for nested folders and a selected file', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const nested = await seedNestedFolderPaneCase(page, containerUrl)
    await page.goto(getLocalRuntime().profileUrl, { waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)

    const breadcrumbs = page.locator('folder-pane-storage-header')
      .getByRole('navigation', { name: 'Storage breadcrumb', exact: true })
    const labelFor = (url: string): string =>
      new URL(url).pathname.split('/').filter(Boolean).at(-1)!
    const rootLabel = labelFor(containerUrl)
    const levelLabels = nested.levels.map(labelFor)

    const expectMobileBreadcrumb = async (parentLabel: string, currentLabel: string) => {
      await expect(breadcrumbs.locator('li').last()).toBeHidden()
      await expect(breadcrumbs.locator('[aria-current="page"]')).toHaveText(currentLabel)
      await expect(breadcrumbs.getByRole('button')).toHaveCount(1)
      await expect(breadcrumbs.getByRole('button', { name: parentLabel, exact: true })).toBeVisible()
    }

    for (const [index, levelUrl] of nested.levels.entries()) {
      await page.locator(`folder-pane-container li[data-resource-id][about="<${levelUrl}>"] button.resource-open-button`).click()
      await expectMobileBreadcrumb(index === 0 ? rootLabel : levelLabels[index - 1], levelLabels[index])
    }

    const fileLabel = labelFor(nested.fileUrl)
    await page.locator(`folder-pane-container li[data-resource-id][about="<${nested.fileUrl}>"] button.resource-open-button`).click()
    await expectMobileBreadcrumb(levelLabels.at(-1)!, fileLabel)

    const parentLabel = levelLabels.at(-1)!
    const parentButton = breadcrumbs.getByRole('button', { name: parentLabel, exact: true })
    await expect(parentButton).toBeVisible()
    await parentButton.click({ timeout: 20_000 })
    await expectMobileBreadcrumb(levelLabels.at(-2)!, parentLabel)
    await expect(
      page.locator(`folder-pane-container li[data-resource-id][about="<${nested.fileUrl}>"]`)
    ).toBeVisible()
  })

  test('restores the full breadcrumb path when switching between mobile and desktop', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const nested = await seedNestedFolderPaneCase(page, containerUrl)
    await page.goto(getLocalRuntime().profileUrl, { waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)

    const breadcrumbs = page.locator('folder-pane-storage-header')
      .getByRole('navigation', { name: 'Storage breadcrumb', exact: true })
    const labelFor = (url: string): string =>
      new URL(url).pathname.split('/').filter(Boolean).at(-1)!
    const expectedLabels = [labelFor(containerUrl), ...nested.levels.map(labelFor)]

    for (const levelUrl of nested.levels) {
      await page.locator(`folder-pane-container li[data-resource-id][about="<${levelUrl}>"] button.resource-open-button`).click()
    }

    await expect(breadcrumbs.locator('li')).toHaveCount(expectedLabels.length)
    await expect(breadcrumbs.locator('li').last()).toBeHidden()
    await expect(breadcrumbs.getByRole('button')).toHaveCount(1)
    await expect(breadcrumbs.getByRole('button', {
      name: expectedLabels.at(-2)!,
      exact: true
    })).toBeVisible()

    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(breadcrumbs.locator('li')).toHaveCount(expectedLabels.length)
    await expect.poll(async () =>
      breadcrumbs.locator('li').evaluateAll(items =>
        items.map(item => item.textContent?.replace(/\s+/g, ' ').trim().replace(/^\/\s*/, ''))
      )
    ).toEqual(expectedLabels)
    await expect(breadcrumbs.locator('li').last()).toBeVisible()
    await expect(breadcrumbs.locator('[aria-current="page"]')).toHaveText(expectedLabels.at(-1)!)

    await page.setViewportSize({ width: 390, height: 844 })
    await expect(breadcrumbs.locator('li').last()).toBeHidden()
    await expect(breadcrumbs.getByRole('button')).toHaveCount(1)
    await expect(breadcrumbs.getByRole('button', {
      name: expectedLabels.at(-2)!,
      exact: true
    })).toBeVisible()
  })

  test('keeps the mobile breadcrumb target while switching grid and list views', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const nested = await seedNestedFolderPaneCase(page, containerUrl)
    await page.goto(getLocalRuntime().profileUrl, { waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)

    const breadcrumbs = page.locator('folder-pane-storage-header')
      .getByRole('navigation', { name: 'Storage breadcrumb', exact: true })
    const labelFor = (url: string): string =>
      new URL(url).pathname.split('/').filter(Boolean).at(-1)!
    const parentLabel = labelFor(nested.levels[1])
    const currentLabel = labelFor(nested.levels[2])

    await page.locator(`folder-pane-container li[data-resource-id][about="<${nested.levels[0]}>"] button.resource-open-button`).click()
    await page.locator(`folder-pane-container li[data-resource-id][about="<${nested.levels[1]}>"] button.resource-open-button`).click()
    await page.locator(`folder-pane-container li[data-resource-id][about="<${nested.levels[2]}>"] button.resource-open-button`).click()

    for (const viewLabel of ['List view', 'Grid view']) {
      await page.locator(`folder-pane-storage-header solid-ui-button[aria-label="${viewLabel}"]`).click()
      await expect(breadcrumbs.locator('[aria-current="page"]')).toHaveText(currentLabel)
      await expect(breadcrumbs.locator('li').last()).toBeHidden()
      await expect(breadcrumbs.getByRole('button', { name: parentLabel, exact: true })).toBeVisible()
    }
  })

  test('switches mobile grid/list views and preserves card width for the final card', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const seeded = await seedMobileFolderPaneCase(page, containerUrl)
    await page.goto(getLocalRuntime().profileUrl, { waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)
    const container = page.locator('folder-pane-container')
    const lastResource = container.locator(`[data-resource-id][about="<${seeded.lastResourceUrl}>"]`)
    await expect(lastResource).toHaveCount(1)

    await expect(container.locator('ul.resource-grid')).toHaveClass('resource-grid')
    const gridBounds = await lastResource.boundingBox()
    expect(gridBounds?.width).toBeGreaterThan(0)
    await page.locator('folder-pane-storage-header solid-ui-button[aria-label="List view"]').click()
    await expect(container.locator('ul.resource-list')).toHaveClass('resource-list')
    await page.locator('folder-pane-storage-header solid-ui-button[aria-label="Grid view"]').click()
    await expect(container.locator('ul.resource-grid')).toHaveClass('resource-grid')

    const seededCards = container.locator(`[data-resource-id][about*="${seeded.resourcePrefix}"]`)
    await expect(seededCards).toHaveCount(25)
    const cards = await seededCards.evaluateAll(items => items.map(item => {
      const bounds = item.getBoundingClientRect()
      return { top: bounds.top, width: bounds.width }
    }))
    const finalCard = await lastResource.boundingBox()
    expect(finalCard?.width).toBeCloseTo(cards[0].width, 0)
  })

  test('uses the regular page scroll on a narrow viewport', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const seeded = await seedMobileFolderPaneCase(page, containerUrl)
    await page.goto(getLocalRuntime().profileUrl, { waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)
    const container = page.locator('folder-pane-container')
    await page.locator('folder-pane-storage-header solid-ui-button[aria-label="List view"]').click()

    const lastResource = container.locator(`[data-resource-id][about="<${seeded.lastResourceUrl}>"]`)
    await expect(lastResource).toHaveCount(1)

    const scrollState = await container.locator('.folder-pane-container-content').evaluate(element => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      documentScrollHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight
    }))
    expect(scrollState.scrollHeight).toBeLessThanOrEqual(scrollState.clientHeight)
    expect(scrollState.documentScrollHeight).toBeGreaterThan(scrollState.viewportHeight)
    await lastResource.scrollIntoViewIfNeeded()
    await expect(lastResource).toBeInViewport()
  })
})
