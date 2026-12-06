import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { test, expect } from '../../fixtures/test.js'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'

async function expectFolderPaneAxeClean (page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .include('.folder-pane-main-content')
    .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
    .analyze()
  expect(results.violations).toEqual([])
}

test.describe('folder-pane accessibility', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(90_000)
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )
    test.skip(
      !process.env.E2E_FOLDER_PANE_CONTAINER_URL,
      'Set E2E_FOLDER_PANE_CONTAINER_URL to run folder-pane coverage.'
    )

    await authenticateProfileOwner(page)
    await openFolderPane(page, process.env.E2E_FOLDER_PANE_CONTAINER_URL!)
    await expect(page.locator('folder-pane-view')).toBeVisible()
    await expect(page.locator('folder-pane-container')).toBeVisible()
  })

  test('passes axe for the populated desktop folder pane', async ({ page }) => {
    await expect(page.locator('folder-pane-sidebar')).toBeVisible()
    await expect(page.getByRole('tree')).toBeVisible()
    await expect(page.locator('folder-pane-container ul.resource-grid, folder-pane-container ul.resource-list')).toBeVisible()
    const resources = page.locator('folder-pane-container li[data-resource-id]')
    await expect(resources.first().locator('button.resource-open-button')).toBeVisible()
    await expect(resources.first().locator('button.resource-open-button')).toHaveAttribute('aria-label', /^Open /)
    await expect(resources.first().locator('.resource-actions-menu')).toHaveCount(1)
    await expectFolderPaneAxeClean(page)
  })

  test('exposes the active folder as the selected sidebar tree item', async ({ page }) => {
    const selectedItem = page.locator('folder-pane-sidebar [role="treeitem"][aria-selected="true"]')
    await expect(selectedItem).toHaveCount(1)
    await expect(selectedItem).toHaveAccessibleName(/.+/)
  })

  test('passes axe after keyboard navigation and sidebar collapse', async ({ page }) => {
    const tree = page.getByRole('tree')
    await tree.focus()
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => page.locator('folder-pane-sidebar').evaluate(element => {
      const root = element.shadowRoot
      return root?.activeElement?.getAttribute('role') ?? null
    })).toBe('treeitem')

    const toggle = page.locator('button.folder-pane-sidebar-toggle')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expectFolderPaneAxeClean(page)
  })

  test('passes axe and avoids horizontal overflow on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, process.env.E2E_FOLDER_PANE_CONTAINER_URL!)

    await expect(page.locator('folder-pane-sidebar')).toBeHidden()
    await expect(page.locator('.folder-pane-sidebar-resizer')).toBeHidden()
    await expect.poll(() => page.evaluate(() => {
      const root = document.scrollingElement
      return root ? root.scrollWidth <= root.clientWidth : true
    })).toBe(true)
    await expectFolderPaneAxeClean(page)
  })
})
