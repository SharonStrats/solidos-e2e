import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '../../fixtures/test.js'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { seedRepresentativeFolderPaneCases } from '../../fixtures/folder-pane.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'

test.describe('Source-pane accessibility', () => {
  test.setTimeout(120_000)

  test('passes browser axe checks for the source editor', async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true' ||
      process.env.E2E_RUN_LOCAL_PROFILE !== 'true' ||
      process.env.E2E_USE_LOCAL_RUNTIME !== 'true',
      'Run the authenticated Folder-pane runtime with Source-pane coverage enabled.'
    )

    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!containerUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to run Source-pane coverage.')
    if (!containerUrl) return

    await authenticateProfileOwner(page)
    await openFolderPane(page, containerUrl)
    const sourceCase = (await seedRepresentativeFolderPaneCases(page, containerUrl))
      .find(resourceCase => resourceCase.paneName === 'source')
    expect(sourceCase, 'Expected a seeded Source pane resource').toBeDefined()
    if (!sourceCase) return

    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)
    await page.locator(`folder-pane-container li[data-resource-id][about="<${sourceCase.resourceUrl}>"] button.resource-open-button`).click()

    const editor = page.locator('source-pane-source-editor-card')
    await expect(editor.locator('.cm-editor')).toBeVisible()
    await expect(editor.locator('.cm-content')).toHaveAccessibleName(/Source editor for .+/)
    const results = await new AxeBuilder({ page })
      .include('source-pane-source-editor-card')
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze()
    expect(results.violations).toEqual([])
  })
})
