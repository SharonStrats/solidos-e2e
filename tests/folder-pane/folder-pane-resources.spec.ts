import { test, expect } from '../../fixtures/test.js'
import type { Locator, Page } from '@playwright/test'
import { seedNestedFolderPaneCase, seedRepresentativeFolderPaneCases } from '../../fixtures/folder-pane.js'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'

test.describe('folder-pane resource selection', () => {
  // Each test includes a real OIDC login and authenticated fixture writes.
  test.setTimeout(120_000)

  test('keeps breadcrumb labels and parent navigation correct through nested folders', async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )

    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!containerUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to run folder-pane coverage.')
    if (!containerUrl) return

    await authenticateProfileOwner(page)
    const nested = await seedNestedFolderPaneCase(page, containerUrl)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)

    const header = page.locator('folder-pane-storage-header')
    const breadcrumbs = header.locator('nav[aria-label="Storage breadcrumb"]')
    const rootLabel = new URL(containerUrl).pathname.split('/').filter(Boolean).at(-1)!
    await expect(breadcrumbs.getByRole('button', { name: rootLabel })).toHaveCount(0)
    await expect(breadcrumbs.locator('[aria-current="page"]')).toHaveText(rootLabel)

    for (const [index, levelUrl] of nested.levels.entries()) {
      await page.locator(`folder-pane-container li[data-resource-id][about="<${levelUrl}>"] button.resource-open-button`).click()

      const expectedLabels = [rootLabel, ...nested.levels.slice(0, index + 1).map(url =>
        new URL(url).pathname.split('/').filter(Boolean).at(-1) || url
      )]
      await expect(breadcrumbs.locator('li')).toHaveCount(expectedLabels.length)
      await expect.poll(() => breadcrumbs.locator('li').evaluateAll(items =>
        items.map(item => item.textContent?.replace(/^\s*\/\s*|\s*\/\s*$/g, '').trim())
      )).toEqual(expectedLabels)
      await expect(breadcrumbs.locator('[aria-current="page"]')).toHaveText(expectedLabels.at(-1)!)
    }

    const parentLabel = new URL(nested.levels[1]).pathname.split('/').filter(Boolean).at(-1)!
    await breadcrumbs.getByRole('button', { name: parentLabel, exact: true }).click()
    await expect(breadcrumbs.locator('[aria-current="page"]')).toHaveText(parentLabel)
    await expect(page.locator(`folder-pane-container li[data-resource-id][about="<${nested.levels[2]}>"]`)).toHaveCount(1)

    await breadcrumbs.getByRole('button', { name: rootLabel, exact: true }).click()
    await expect(breadcrumbs.locator('[aria-current="page"]')).toHaveText(rootLabel)
    await expect(page.locator(`folder-pane-container li[data-resource-id][about="<${nested.levels[0]}>"]`)).toHaveCount(1)
  })

  test('opens each configured representative resource through the folder flow', async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )

    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(
      !containerUrl,
      'Set E2E_FOLDER_PANE_CONTAINER_URL to a readable container containing the representative resources.'
    )
    if (!containerUrl) return

    await authenticateProfileOwner(page)
    await openFolderPane(page, containerUrl)
    const viewControls = page.locator('folder-pane-storage-header .folder-pane-storage-header-view-controls')
    await expect(viewControls).toBeVisible()
    const cases = await seedRepresentativeFolderPaneCases(page, containerUrl)
    await page.reload({ waitUntil: 'domcontentloaded' })
    const registeredPaneNames = await getSeedablePaneNames(page, containerUrl)
    const missingPanes = cases
      .map(({ paneName }) => paneName)
      .filter((paneName, index, names) =>
        names.indexOf(paneName) === index &&
        !registeredPaneNames.includes(paneName)
      )
    expect(missingPanes, 'Configured pane cases must refer to registered panes').toEqual([])
    const configuredPaneNames = new Set(cases.map(({ paneName }) => paneName))
    expect(
      registeredPaneNames.filter((paneName) =>
        !configuredPaneNames.has(paneName) && paneName !== 'questionnaire'
      ),
      'Every viewable mintable pane and the Source pane needs a self-seeded representative resource'
    ).toEqual([])

    for (const resourceCase of cases) {
      await openFolderPane(page, containerUrl)

      // The about URI is the resource identity exposed by folder-pane, rather than
      // a presentation label which can change with localization.
      const resource = page.locator(`folder-pane-container li[data-resource-id][about="<${resourceCase.resourceUrl}>"]`)
      await expect(resource, `Resource is not listed in ${containerUrl}: ${resourceCase.resourceUrl}`).toBeVisible()
      await resource.locator('button.resource-open-button').click()

      const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
      await expect(provider, `Expected ${resourceCase.paneName} for ${resourceCase.resourceUrl}`).toHaveCount(1)
      await expect.poll(async () => provider.evaluate((element) =>
        (element as HTMLElement & { pane?: { name?: string } }).pane?.name || null
      )).toBe(resourceCase.paneName)
      await expect(
        viewControls,
        `Grid/list controls should be hidden while viewing the ${resourceCase.paneName} pane`
      ).toBeHidden()
      if (resourceCase.paneName === 'source') {
        await expect(provider.locator('source-pane-source-editor-card .cm-editor')).toBeVisible()
        await expect(provider.locator('source-pane-source-editor-card .cm-content')).toContainText('export const seeded = true')
      }
    }
  })

  test('keeps non-index image and HTML pane content below its explorer header while scrolling', async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!containerUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to a readable container containing the representative resources.')
    if (!containerUrl) return

    await authenticateProfileOwner(page)
    const resources = await seedScrollablePaneResources(page, containerUrl)
    await page.reload({ waitUntil: 'domcontentloaded' })

    for (const resource of resources) {
      await openFolderPane(page, containerUrl)
      const item = page.locator(`folder-pane-container li[data-resource-id][about="<${resource.url}>"]`)
      await expect(item, `Expected ${resource.url} to be listed`).toHaveCount(1)
      await item.locator('button.resource-open-button').click()

      const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
      await expect(provider).toHaveCount(1)
      await expect.poll(() => provider.evaluate(element =>
        (element as HTMLElement & { pane?: { name?: string } }).pane?.name || null
      )).toBe(resource.paneName)
      await expect(provider.locator('solid-ui-file-explorer-header')).toHaveCount(1)
      await expect.poll(() => getPaneScrollGeometry(provider)).toEqual(expect.objectContaining({
        headerPosition: 'sticky',
        contentBelowHeader: true
      }))
    }
  })

  test('edits and saves source-pane content', async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!containerUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to run source-pane coverage.')
    if (!containerUrl) return

    await authenticateProfileOwner(page)
    await openFolderPane(page, containerUrl)
    const cases = await seedRepresentativeFolderPaneCases(page, containerUrl)
    const sourceCase = cases.find(resourceCase => resourceCase.paneName === 'source')
    expect(sourceCase, 'Expected a seeded Source pane resource').toBeDefined()
    if (!sourceCase) return

    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)
    const item = page.locator(`folder-pane-container li[data-resource-id][about="<${sourceCase.resourceUrl}>"]`)
    await expect(item).toHaveCount(1)
    await item.locator('button.resource-open-button').click()

    const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
    await expect(provider).toHaveCount(1)
    await provider.evaluate((element) => {
      const editorProvider = element as HTMLElement & {
        value?: { beginEditing?: () => void }
      }
      editorProvider.value?.beginEditing?.()
    })

    const editor = provider.locator('source-pane-source-editor-card')
    await expect(editor.locator('.sourcePaneSaveButton')).toBeVisible()
    await expect(editor.locator('.sourcePaneCancelButton')).toBeVisible()

    const content = editor.locator('.cm-content')
    await content.click()
    await content.press('End')
    await content.pressSequentially('  ')
    await expect.poll(() => content.textContent()).toMatch(/\t| {2}/)
    await expect(provider.locator('solid-ui-file-explorer-header .dirtyIndicator'))
      .toHaveText('Unsaved')

    await content.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await content.pressSequentially('export const seeded = false\n')
    await editor.locator('.sourcePaneSaveButton').click()

    await expect.poll(async () => readAuthenticatedResource(page, sourceCase.resourceUrl))
      .toContain('export const seeded = false')
    await expect(editor.locator('.sourcePaneSaveButton')).toHaveCount(0)
    await expect(content).toHaveAttribute('contenteditable', 'false')
    await expect(content).toHaveAttribute('tabindex', '0')
    await expect(provider.locator('solid-ui-file-explorer-header .dirtyIndicator')).toHaveCount(0)
    await expect(provider.locator('solid-ui-error-state')).toHaveCount(0)

  })

  test('selects a file, opens Source from its menu, and enters edit mode', async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!containerUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to run source-pane coverage.')
    if (!containerUrl) return

    await page.setViewportSize({ width: 320, height: 844 })
    await authenticateProfileOwner(page)
    await openFolderPane(page, containerUrl)
    const cases = await seedRepresentativeFolderPaneCases(page, containerUrl)
    const sourceCase = cases.find(resourceCase => resourceCase.paneName === 'source')
    expect(sourceCase, 'Expected a seeded Source pane resource').toBeDefined()
    if (!sourceCase) return

    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)

    const item = page.locator(`folder-pane-container li[data-resource-id][about="<${sourceCase.resourceUrl}>"]`)
    await expect(item).toBeVisible()
    await item.getByTitle('More options').click()
    const resourceMenu = item.locator('solid-ui-resource-actions-menu')
    await expect(resourceMenu.getByRole('menuitem', { name: /source/i })).toBeVisible()
    await resourceMenu.getByRole('menuitem', { name: /source/i }).click()

    const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
    await expect(provider).toHaveCount(1)
    await expect(provider.evaluate(element =>
      (element as HTMLElement & { pane?: { name?: string } }).pane?.name
    )).resolves.toBe('source')

    const editor = provider.locator('source-pane-source-editor-card')
    const sourcePane = provider.locator('.sourcePane')
    await expect(editor.locator('.cm-content')).toContainText('export const seeded = true')
    await expect(sourcePane).toHaveAttribute('role', 'region')
    await expect(sourcePane).toHaveAttribute('aria-label', `Source pane for ${sourceCase.resourceUrl}`)
    await expect(editor.getByRole('region', { name: `Source editor for ${sourceCase.resourceUrl}`, exact: true }))
      .toHaveAttribute('aria-busy', 'false')
    await expect(editor.locator('.cm-content')).toHaveAttribute(
      'aria-label',
      `Source editor for ${sourceCase.resourceUrl}`
    )
    await expect(editor.locator('.cm-content')).toHaveAttribute(
      'aria-description',
      'Source content. This content is read-only until Edit is selected.'
    )

    const headerMenu = provider.locator('solid-ui-file-explorer-header solid-ui-resource-actions-menu')
    await headerMenu.getByTitle('More options').click()
    await expect(headerMenu.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible()
    await headerMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click()

    await expect(editor.locator('.sourcePaneSaveButton')).toBeVisible()
    await expect(editor.locator('.sourcePaneCancelButton')).toBeVisible()
    const footer = editor.locator('.sourcePaneEditorFooter')
    const footerBox = await footer.boundingBox()
    const saveBox = await editor.locator('.sourcePaneSaveButton').boundingBox()
    const cancelBox = await editor.locator('.sourcePaneCancelButton').boundingBox()
    const sourcePaneBox = await provider.locator('.sourcePane').boundingBox()
    expect(footerBox).not.toBeNull()
    expect(saveBox).not.toBeNull()
    expect(cancelBox).not.toBeNull()
    expect(sourcePaneBox).not.toBeNull()
    expect(footerBox!.width).toBeLessThanOrEqual(sourcePaneBox!.width + 1)
    expect(saveBox!.x + saveBox!.width).toBeLessThanOrEqual(sourcePaneBox!.x + sourcePaneBox!.width + 1)
    expect(cancelBox!.x + cancelBox!.width).toBeLessThanOrEqual(sourcePaneBox!.x + sourcePaneBox!.width + 1)
    await editor.locator('.cm-content').click()
    await editor.locator('.cm-content').press('End')
    await editor.locator('.cm-content').pressSequentially('\nexport const edited = true\n')
    await expect(editor.locator('.cm-content')).toContainText('export const edited = true')
    await editor.locator('.sourcePaneCancelButton').click()
    await expect(editor.locator('.sourcePaneCancelButton')).toHaveCount(0)
    await expect(provider.locator('.sourcePaneStatusMessage')).toHaveText('Source changes canceled.')
    await expect(provider.locator('solid-ui-error-state')).toHaveCount(0)
  })

  test('shows saved source content after leaving and reopening the resource', async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!containerUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to run source-pane coverage.')
    if (!containerUrl) return

    await page.setViewportSize({ width: 390, height: 844 })
    await authenticateProfileOwner(page)
    await openFolderPane(page, containerUrl)
    const cases = await seedRepresentativeFolderPaneCases(page, containerUrl)
    const sourceCase = cases.find(resourceCase => resourceCase.paneName === 'source')
    expect(sourceCase, 'Expected a seeded Source pane resource').toBeDefined()
    if (!sourceCase) return

    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)
    const item = page.locator(`folder-pane-container li[data-resource-id][about="<${sourceCase.resourceUrl}>"]`)
    await expect(item).toBeVisible()
    await item.getByTitle('More options').click()
    const resourceMenu = item.locator('solid-ui-resource-actions-menu')
    await resourceMenu.getByRole('menuitem', { name: /source/i }).click()

    const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
    const editor = provider.locator('source-pane-source-editor-card')
    await expect(editor.locator('.cm-content')).toContainText('export const seeded = true')
    const headerMenu = provider.locator('solid-ui-file-explorer-header solid-ui-resource-actions-menu')
    await headerMenu.getByTitle('More options').click()
    await headerMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click()
    await expect(editor.locator('.sourcePaneSaveButton')).toBeVisible()

    const content = editor.locator('.cm-content')
    await content.click()
    await content.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await content.pressSequentially('export const seeded = afterReopen\n')
    await editor.locator('.sourcePaneSaveButton').click()
    await expect(editor.locator('.sourcePaneSaveButton')).toHaveCount(0)
    await expect(content).toHaveAttribute('contenteditable', 'false')
    await expect(content).toHaveAttribute('tabindex', '0')
    await expect(content).toContainText('export const seeded = afterReopen')
    await expect.poll(() => readAuthenticatedResource(page, sourceCase.resourceUrl))
      .toContain('export const seeded = afterReopen')

    await provider.getByTitle('Back').click()
    await expect(page.locator('folder-pane-content > folder-pane-container')).toHaveCount(1)
    const reopenedItem = page.locator(`folder-pane-container li[data-resource-id][about="<${sourceCase.resourceUrl}>"]`)
    await reopenedItem.getByTitle('More options').click()
    await reopenedItem.locator('solid-ui-resource-actions-menu')
      .getByRole('menuitem', { name: /source/i }).click()

    const reopenedEditor = page.locator(
      'folder-pane-content > solid-ui-file-explorer-provider source-pane-source-editor-card'
    )
    await expect(reopenedEditor.locator('.cm-content')).toContainText('export const seeded = afterReopen')
    await expect(reopenedEditor.locator('.cm-content')).not.toContainText('export const seeded = true')
    await expect(reopenedEditor.locator('.cm-content')).toHaveAttribute('contenteditable', 'false')
    await expect(reopenedEditor.locator('.cm-content')).toHaveAttribute('tabindex', '0')

    await headerMenu.getByTitle('More options').click()
    await headerMenu.getByRole('menuitem', { name: 'Edit', exact: true }).click()
    await expect(reopenedEditor.locator('.sourcePaneSaveButton')).toBeVisible()
    await expect(reopenedEditor.locator('.cm-content')).toHaveAttribute('contenteditable', 'true')
    await expect(reopenedEditor.locator('.cm-content')).toContainText('export const seeded = afterReopen')
    await reopenedEditor.locator('.sourcePaneCancelButton').click()
    await expect(reopenedEditor.locator('.cm-content')).toHaveAttribute('contenteditable', 'false')
  })
})

async function readAuthenticatedResource (page: Page, url: string): Promise<string> {
  return page.evaluate(async resourceUrl => {
    const session = (window as typeof window & {
      SolidLogic?: { authSession?: { authFetch?: typeof fetch, fetch?: typeof fetch } }
    }).SolidLogic?.authSession
    const fetcher = session?.authFetch ?? session?.fetch
    if (!fetcher) throw new Error('The folder-pane test has no authenticated Solid session.')
    const response = await fetcher.call(session, resourceUrl)
    if (!response.ok) throw new Error(`Could not read ${resourceUrl}: ${response.status}`)
    return response.text()
  }, url)
}

async function seedScrollablePaneResources (page: Page, containerUrl: string): Promise<Array<{ url: string, paneName: string }>> {
  return page.evaluate(async (container) => {
    const session = (window as typeof window & {
      SolidLogic?: { authSession?: { fetch?: typeof fetch, authFetch?: typeof fetch } }
    }).SolidLogic?.authSession
    const authenticatedFetch = session?.authFetch ?? session?.fetch
    if (!authenticatedFetch) throw new Error('The folder-pane test has no authenticated Solid session.')

    const runId = Date.now()
    const imageUrl = new URL(`folder-pane-scroll-${runId}.png`, container).toString()
    const htmlUrl = new URL(`folder-pane-scroll-${runId}.html`, container).toString()
    const canvas = document.createElement('canvas')
    canvas.width = 1200
    canvas.height = 1600
    const canvasContext = canvas.getContext('2d')
    if (!canvasContext) throw new Error('Unable to create the scroll regression image.')
    canvasContext.fillStyle = '#ffffff'
    canvasContext.fillRect(0, 0, canvas.width, canvas.height)
    canvasContext.fillStyle = '#4c1d95'
    canvasContext.font = '48px sans-serif'
    canvasContext.fillText('Folder pane scroll test', 40, 100)
    const imageBlob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Unable to encode the scroll regression image.')), 'image/png')
    )
    const imageResponse = await authenticatedFetch.call(session, imageUrl, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: await imageBlob.arrayBuffer()
    })
    if (!imageResponse.ok) throw new Error(`Could not seed ${imageUrl}: ${imageResponse.status}`)

    const htmlResponse = await authenticatedFetch.call(session, htmlUrl, {
      method: 'PUT',
      headers: { 'content-type': 'text/html' },
      body: '<!doctype html><html><body><h1>Folder pane scroll test</h1><div style="height: 2400px">Scrollable HTML content</div></body></html>'
    })
    if (!htmlResponse.ok) throw new Error(`Could not seed ${htmlUrl}: ${htmlResponse.status}`)

    return [
      { url: imageUrl, paneName: 'image' },
      { url: htmlUrl, paneName: 'humanReadable' }
    ]
  }, containerUrl)
}

async function getPaneScrollGeometry (provider: Locator): Promise<{
  headerPosition: string
  contentBelowHeader: boolean
}> {
  return provider.evaluate(element => {
    const header = element.querySelector('solid-ui-file-explorer-header')
    const pane = element.querySelector('.paneDiv')
    if (!header || !pane) {
      return { headerPosition: '', contentBelowHeader: false }
    }

    const scrollHost = element.closest('folder-pane-content') as HTMLElement | null
    if (scrollHost) {
      scrollHost.scrollTop = scrollHost.scrollHeight
    }
    const headerRect = header.getBoundingClientRect()
    const paneRect = pane.getBoundingClientRect()
    return {
      headerPosition: getComputedStyle(header).position,
      contentBelowHeader: paneRect.top >= headerRect.bottom - 1
    }
  })
}

async function getSeedablePaneNames (page: Page, containerUrl: string): Promise<string[]> {
  await openFolderPane(page, containerUrl)
  await expect(page.locator('folder-pane-view')).toHaveCount(1)
  return page.evaluate(() => {
    const panes = (window as typeof window & {
      panes?: { list?: Array<{ name?: string, global?: boolean, mintClass?: { uri?: string }, render?: unknown }> }
    }).panes?.list || []
    return panes
      .filter((pane) => !pane.global && pane.name !== 'questionnaire' && typeof pane.render === 'function' &&
        (typeof pane.mintClass?.uri === 'string' || pane.name === 'source'))
      .map((pane) => pane.name)
      .filter((name): name is string => Boolean(name))
  })
}
