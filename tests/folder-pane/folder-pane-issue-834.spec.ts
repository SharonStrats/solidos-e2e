import { expect, test } from '../../fixtures/test.js'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { createResource } from '../../fixtures/folder-pane.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'

type ResourceCase = {
  label: string
  name: string
  content: string
  contentType: string
}

test.describe('folder-pane issue 834 direct resource navigation', () => {
  test('opens HTML, Markdown, and plain text in the SolidOS context window', async ({ page }) => {
    test.setTimeout(120_000)
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )

    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!containerUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to run folder-pane coverage.')
    if (!containerUrl) return

    await authenticateProfileOwner(page)
    await openFolderPane(page, containerUrl)

    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const resources: ResourceCase[] = [
      {
        label: 'HTML',
        name: `issue-834-${runId}.html`,
        content: '<!doctype html><title>Issue 834 HTML</title><p>HTML resource</p>',
        contentType: 'text/html'
      },
      {
        label: 'Markdown',
        name: `issue-834-${runId}.md`,
        content: '# Issue 834 Markdown\n\nMarkdown resource',
        contentType: 'text/markdown'
      },
      {
        label: 'plain text',
        name: `issue-834-${runId}.txt`,
        content: 'Issue 834 plain text resource',
        contentType: 'text/plain'
      }
    ]

    for (const resource of resources) {
      await createResource(page, containerUrl, resource.name, resource.content, resource.contentType)
    }

    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)

    for (const resource of resources) {
      const resourceUrl = new URL(resource.name, containerUrl).toString()
      const resourceRow = page.locator(
        `folder-pane-container li[data-resource-id][about="<${resourceUrl}>"]`
      )
      await expect(resourceRow, `Expected ${resource.label} resource in Folder Pane`).toBeVisible()
      await resourceRow.getByTitle('More options').click()
      const openInNewTab = resourceRow.getByRole('menuitem', {
        name: 'Open in New Tab',
        exact: true
      })
      await expect(openInNewTab).toBeVisible()

      const popupPromise = page.waitForEvent('popup')
      await openInNewTab.press('Enter')
      const popup = await popupPromise
      await popup.waitForLoadState('domcontentloaded')
      await expect(popup).toHaveURL(resourceUrl)
      await expect(popup.locator('#MainContent')).toBeVisible({ timeout: 20_000 })
      await expect(popup.locator('solid-ui-account')).toBeVisible({ timeout: 20_000 })
      await popup.close()
    }
  })
})
