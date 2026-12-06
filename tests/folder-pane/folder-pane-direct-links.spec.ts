import { test, expect as baseExpect } from '../../fixtures/test.js'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { createContainer, createResource } from '../../fixtures/folder-pane.js'

const expect = baseExpect.configure({ timeout: 20_000 })

async function deleteResource (page: Parameters<typeof createResource>[0], resourceUrl: string) {
  await page.evaluate(async (url) => {
    const session = (window as typeof window & {
      SolidLogic?: { authSession?: { fetch?: typeof fetch, authFetch?: typeof fetch } }
    }).SolidLogic?.authSession
    const authenticatedFetch = session?.authFetch ?? session?.fetch
    if (!authenticatedFetch) throw new Error('The direct-link test has no authenticated Solid session.')
    await authenticatedFetch.call(session, url, { method: 'DELETE' })
  }, resourceUrl)
}

test.describe('folder-pane direct links', () => {
  test.setTimeout(90_000)
  test.beforeEach(async () => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )
    test.skip(
      !process.env.E2E_FOLDER_PANE_CONTAINER_URL,
      'Set E2E_FOLDER_PANE_CONTAINER_URL to run folder-pane coverage.'
    )
  })

  test('renders a direct container with the storage header and no explorer chrome', async ({ page }) => {
    await authenticateProfileOwner(page)
    const storageUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const containerUrl = await createContainer(page, storageUrl, `direct-public-${Date.now()}`)

    try {
      await page.goto(containerUrl, { waitUntil: 'domcontentloaded' })
      await expect(page.locator('folder-pane-storage-header')).toHaveCount(1)
      await expect(page.locator('folder-pane-container')).toHaveCount(1)
      const storageHeader = page.locator('folder-pane-storage-header')
      const rootLabel = new URL(storageUrl).pathname.split('/').filter(Boolean).at(-1) || 'Home'
      await expect(storageHeader.getByRole('button', { name: rootLabel, exact: true })).toBeVisible()
      await expect(storageHeader.getByText(new URL(containerUrl).pathname.split('/').filter(Boolean).pop()!, { exact: true })).toBeVisible()
      await expect(page.locator('solid-ui-button[aria-label="Grid view"]')).toBeVisible()
      await expect(page.locator('solid-ui-button[aria-label="List view"]')).toBeVisible()
      await storageHeader.getByRole('button', { name: rootLabel, exact: true }).click()
      await expect(storageHeader.locator('[aria-current="page"]')).toHaveText(rootLabel)
      await expect(page.locator('folder-pane-sidebar')).toHaveCount(0)
      await expect(page.locator('solid-ui-file-explorer-header')).toHaveCount(0)
    } finally {
      await deleteResource(page, containerUrl)
    }
  })

  test('keeps the explorer header for a direct file but hides its in-app Back control', async ({ page }) => {
    await authenticateProfileOwner(page)
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const slug = `folder-pane-direct-link-${Date.now()}.js`
    const fileUrl = new URL(slug, containerUrl).toString()
    await createResource(page, containerUrl, slug, 'export const directLink = true\n', 'text/javascript')

    try {
      await page.goto(fileUrl, { waitUntil: 'domcontentloaded' })
      const header = page.locator('solid-ui-file-explorer-header')
      await expect(page.locator('folder-pane-storage-header')).toBeVisible()
      await expect(header).toHaveCount(1)
      await expect(header.locator('solid-ui-file-explorer-header-summary')).toHaveCount(1)
      await expect(header.locator('solid-ui-file-explorer-header-summary').getByTitle('Back')).toHaveCount(0)
    } finally {
      await deleteResource(page, fileUrl)
    }
  })

  test('keeps the Back control when a file is opened from the container view', async ({ page }) => {
    await authenticateProfileOwner(page)
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const slug = `folder-pane-in-app-link-${Date.now()}.js`
    const fileUrl = new URL(slug, containerUrl).toString()
    await createResource(page, containerUrl, slug, 'export const inAppLink = true\n', 'text/javascript')

    try {
      await page.goto(containerUrl, { waitUntil: 'domcontentloaded' })
      await expect(page.locator('folder-pane-container')).toHaveCount(1)
      await page.locator(`folder-pane-container li[data-resource-id][about="<${fileUrl}>"] button.resource-open-button`).click()

      const header = page.locator('solid-ui-file-explorer-header')
      await expect(header).toHaveCount(1)
      await expect(header.locator('solid-ui-file-explorer-header-summary').getByTitle('Back')).toBeVisible()
    } finally {
      await deleteResource(page, fileUrl)
    }
  })

  for (const details of [
    { name: 'unrelated', turtle: '<#other> <http://purl.org/dc/terms/title> "Not an event".' },
    { name: 'untyped-event', turtle: '<#event> <http://purl.org/dc/terms/title> "Not schedulable".' }
  ]) {
    test(`keeps Contents and its storage header for ${details.name} details.ttl`, async ({ page }) => {
      await authenticateProfileOwner(page)
      const container = await createContainer(page, process.env.E2E_FOLDER_PANE_CONTAINER_URL!, `details-${details.name}-${Date.now()}`)
      const document = new URL('details.ttl', container).toString()
      try {
        await createResource(page, container, 'details.ttl', details.turtle, 'text/turtle')
        await page.goto(container, { waitUntil: 'domcontentloaded' })
        await expect(page.locator('folder-pane-storage-header')).toBeVisible()
        await expect(page.locator('folder-pane-container')).toBeVisible()
        await expect(page.locator('solid-ui-file-explorer-header')).toHaveCount(0)
        const actions = page.locator('folder-pane-storage-header solid-ui-resource-actions-menu')
        await expect(actions).toHaveJSProperty('subjectUri', container)
        await actions.getByTitle('More options').click()
        await actions.getByRole('menuitem', { name: 'Source', exact: true }).click()
        await expect(page.locator('folder-pane-storage-header')).toHaveCount(1)
        await expect(page.locator('solid-ui-file-explorer-header')).toBeVisible()
      } finally {
        await deleteResource(page, document)
        await deleteResource(page, container)
      }
    })
  }
})
