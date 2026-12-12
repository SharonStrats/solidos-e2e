import { test, expect } from '../../fixtures/test.js'
import type { Page } from '@playwright/test'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { createContainer, createResource } from '../../fixtures/folder-pane.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'

async function authenticatedFetch (page: Page, url: string, init: RequestInit = {}) {
  return page.evaluate(async ({ url, init }) => {
    const session = (window as typeof window & {
      SolidLogic?: {
        authSession?: {
          fetch?: (input: RequestInfo | URL, options?: RequestInit) => Promise<Response>
          authFetch?: (input: RequestInfo | URL, options?: RequestInit) => Promise<Response>
        }
      }
    }).SolidLogic?.authSession
    const fetch = session?.authFetch ?? session?.fetch
    if (!fetch) throw new Error('The folder-pane test has no authenticated Solid session.')
    const response = await fetch.call(session, url, init)
    return { status: response.status, ok: response.ok }
  }, { url, init })
}

test.describe('folder-pane deletion', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(60_000)
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true',
      'Set E2E_RUN_FOLDER_PANE=true to run folder-pane coverage.'
    )
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL
    test.skip(!containerUrl, 'Set E2E_FOLDER_PANE_CONTAINER_URL to run folder-pane coverage.')
    await authenticateProfileOwner(page)
    await openFolderPane(page, containerUrl!)
  })

  test('deletes an RDF resource from Under The Hood and removes it from the folder view', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const fileName = `folder-pane-delete-${Date.now()}.ttl`
    const fileUrl = new URL(fileName, containerUrl).toString()
    const content = `<> <http://purl.org/dc/terms/title> "delete test ${fileName}" .`

    const created = await authenticatedFetch(page, containerUrl, {
      method: 'POST',
      headers: {
        'content-type': 'text/turtle',
        slug: fileName
      },
      body: content
    })
    expect(created.ok, `Could not create ${fileUrl}: ${created.status}`).toBeTruthy()

    try {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await openFolderPane(page, containerUrl)
      const resource = page.locator(`folder-pane-container li[data-resource-id][about="<${fileUrl}>"]`)
      await expect(resource).toBeVisible()
      await resource.locator('button.resource-open-button').click()

      const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
      await expect(provider).toHaveCount(1)
      const actionsMenu = provider.locator('solid-ui-resource-actions-menu').first()
      await actionsMenu.getByTitle('More options').click()
      await actionsMenu.getByRole('menuitem', { name: 'Under The Hood', exact: true }).click()

      const deleteControl = provider.locator('.internalPaneDeleteButton')
      await expect(deleteControl).toBeVisible()
      await deleteControl.click()
      const dialog = page.locator('resource-delete-dialog')
      const nativeDialog = dialog.getByRole('dialog', { name: 'Delete resource', exact: true })
      await expect(nativeDialog).toBeVisible()
      await expect(nativeDialog).toHaveAccessibleDescription(`Are you sure you want to delete "delete test ${fileName}"? This can't be undone.`)
      const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true })
      await expect(cancel).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(dialog).toHaveCount(0)
      await expect(deleteControl).toBeFocused()
      expect((await authenticatedFetch(page, fileUrl)).ok).toBeTruthy()

      await deleteControl.click()
      await expect(cancel).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(deleteControl).toBeFocused()

      await deleteControl.click()
      await expect(cancel).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(dialog.getByRole('button', { name: 'Delete', exact: true })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(dialog.getByRole('button', { name: 'Close dialog', exact: true })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(cancel).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(dialog.getByRole('button', { name: 'Close dialog', exact: true })).toBeFocused()
      await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect(deleteControl).toBeFocused()

      await deleteControl.click()
      await expect(cancel).toBeFocused()
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click()

      await expect(page.getByRole('dialog', { name: 'Resource deleted', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeFocused()
      await page.getByRole('button', { name: 'OK', exact: true }).click()
      await expect.poll(async () => (await authenticatedFetch(page, fileUrl)).status)
        .toBe(404)
      await expect(resource).toHaveCount(0)
    } finally {
      const response = await authenticatedFetch(page, fileUrl, { method: 'DELETE' })
      expect(
        response.ok || response.status === 404,
        `Could not clean up ${fileUrl}: ${response.status}`
      ).toBeTruthy()
    }
  })

  test('does not offer Delete for the storage root', async ({ page }) => {
    const rootUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const menu = page.locator('folder-pane-storage-header solid-ui-resource-actions-menu')
    await expect(menu).toHaveJSProperty('subjectUri', rootUrl)
    await expect(menu).toHaveJSProperty('canManageAccess', true)
    await menu.getByTitle('More options').click()
    await expect(menu.getByRole('menuitem', { name: 'Manage Access', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0)
    await menu.getByRole('menuitem', { name: 'Under The Hood', exact: true }).click()
    const explorerMenu = page.locator('folder-pane-content > solid-ui-file-explorer-provider solid-ui-resource-actions-menu').first()
    await expect(explorerMenu).toHaveJSProperty('subjectUri', rootUrl)
    await expect(explorerMenu).toHaveJSProperty('canManageAccess', true)
    await explorerMenu.getByTitle('More options').click()
    await expect(explorerMenu.getByRole('menuitem', { name: 'Open in New Tab', exact: true })).toBeVisible()
    await expect(explorerMenu.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0)
  })

  test('does not offer Delete for protected settings under a path-based pod root', async ({ page }) => {
    const rootUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    test.skip(new URL(rootUrl).pathname === '/', 'This regression requires a path-based pod root.')
    const protectedUrl = new URL('settings/privateTypeIndex.ttl', rootUrl).toString()

    await page.goto(protectedUrl, { waitUntil: 'domcontentloaded' })
    const menus = page.locator('solid-ui-resource-actions-menu')
    await expect(menus).toHaveCount(2, { timeout: 15_000 })
    for (let index = 0; index < await menus.count(); index++) {
      const menu = menus.nth(index)
      await expect(menu).toHaveJSProperty('subjectUri', protectedUrl)
      await menu.getByTitle('More options').click()
      await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0)
      await page.keyboard.press('Escape')
    }
  })

  test('does not offer Delete for the protected settings and profile folders', async ({ page }) => {
    const rootUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    for (const path of ['settings/', 'profile/']) {
      const folderUrl = new URL(path, rootUrl).toString()
      await page.goto(folderUrl, { waitUntil: 'domcontentloaded' })
      const menu = page.locator('folder-pane-storage-header solid-ui-resource-actions-menu')
      await expect(menu).toHaveJSProperty('subjectUri', folderUrl)
      await expect(menu).toHaveJSProperty('canManageAccess', true)
      await menu.getByTitle('More options').click()
      await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0)
      await menu.getByRole('menuitem', { name: 'Under The Hood', exact: true }).click()
      await expect(page.getByRole('button', { name: 'refresh', exact: true })).toBeVisible()
      await expect(page.locator('.internalPaneDeleteButton')).toHaveCount(0)
    }
  })

  test('offers Delete for a similarly named file in an ordinary nested folder', async ({ page }) => {
    const rootUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const parentUrl = await createContainer(page, rootUrl, `nested-settings-${Date.now()}`)
    let settingsUrl: string | undefined
    let fileUrl: string | undefined
    try {
      settingsUrl = await createContainer(page, parentUrl, 'settings')
      fileUrl = new URL('privateTypeIndex.ttl', settingsUrl).toString()
      await createResource(page, settingsUrl, 'privateTypeIndex.ttl', '<> <http://purl.org/dc/terms/title> "Ordinary file".', 'text/turtle')
      await page.goto(fileUrl, { waitUntil: 'domcontentloaded' })
      const menu = page.locator('folder-pane-storage-header solid-ui-resource-actions-menu')
      await expect(menu).toHaveJSProperty('subjectUri', fileUrl)
      await expect.poll(() => menu.evaluate(element =>
        typeof (element as HTMLElement & { handleDeleteClick?: unknown }).handleDeleteClick
      )).toBe('function')
      await menu.getByTitle('More options').click()
      await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible()
      await menu.getByRole('menuitem', { name: 'Under The Hood', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Remove this file', exact: true })).toBeVisible()
    } finally {
      for (const url of [fileUrl, settingsUrl, parentUrl]) {
        if (url) {
          const response = await authenticatedFetch(page, url, { method: 'DELETE' })
          expect(response.ok || response.status === 404, `Could not clean up ${url}: ${response.status}`).toBeTruthy()
        }
      }
    }
  })

  test('refreshes the file explorer Delete action when the session changes', async ({ page }) => {
    const rootUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const fileName = `delete-session-${Date.now()}.ttl`
    const fileUrl = new URL(fileName, rootUrl).toString()
    await createResource(page, rootUrl, fileName, '<> <http://purl.org/dc/terms/title> "Session test".', 'text/turtle')
    let releaseHead = () => {}
    const headGate = new Promise<void>(resolve => { releaseHead = resolve })
    try {
      await page.goto(fileUrl, { waitUntil: 'domcontentloaded' })
      const menu = page.locator('solid-ui-file-explorer-header solid-ui-resource-actions-menu').first()
      await expect(menu).toHaveJSProperty('subjectUri', fileUrl)
      await expect.poll(() => menu.evaluate(element =>
        typeof (element as HTMLElement & { handleDeleteClick?: unknown }).handleDeleteClick
      )).toBe('function')
      await menu.getByTitle('More options').click()
      const deleteItem = menu.getByRole('menuitem', { name: 'Delete', exact: true })
      await expect(deleteItem).toBeVisible()
      await page.keyboard.press('Escape')

      await page.route(fileUrl, async route => {
        if (route.request().method() === 'HEAD') await headGate
        await route.continue()
      })
      const refreshRequest = page.waitForRequest(request => request.url() === fileUrl && request.method() === 'HEAD')
      await page.evaluate(() => {
        const session = (window as typeof window & {
          SolidLogic: { authSession: { events: { emit: (event: string) => void } } }
        }).SolidLogic.authSession
        session.events.emit('sessionChange')
      })
      await refreshRequest
      await expect.poll(() => menu.evaluate(element =>
        typeof (element as HTMLElement & { handleDeleteClick?: unknown }).handleDeleteClick
      )).toBe('undefined')
      releaseHead()
      await expect.poll(() => menu.evaluate(element =>
        typeof (element as HTMLElement & { handleDeleteClick?: unknown }).handleDeleteClick
      )).toBe('function')
      await menu.getByTitle('More options').click()
      await expect(deleteItem).toBeVisible()
    } finally {
      releaseHead()
      await page.unroute(fileUrl)
      const response = await authenticatedFetch(page, fileUrl, { method: 'DELETE' })
      expect(response.ok || response.status === 404, `Could not clean up ${fileUrl}: ${response.status}`).toBeTruthy()
    }
  })

  test('discovers the relevant storage root and blocks deletion when discovery fails', async ({ page }) => {
    const rootUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const aliceRoot = new URL('/__storage-root-e2e__/alice/', rootUrl).toString()
    const bobRoot = new URL('/__storage-root-e2e__/bob/', rootUrl).toString()
    const unknownRoot = new URL('/__storage-root-e2e__/unknown/', rootUrl).toString()
    const unknownRequests: string[] = []
    await page.route('**/__storage-root-e2e__/**', async route => {
      const url = route.request().url()
      if (url.startsWith(unknownRoot)) {
        unknownRequests.push(url)
        await route.abort()
        return
      }
      if (url === `${aliceRoot}private/`) {
        await route.abort()
        return
      }
      const type = url === aliceRoot
        ? 'http://www.w3.org/ns/pim/space#Storage'
        : 'http://www.w3.org/ns/ldp#BasicContainer'
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/turtle', 'wac-allow': 'user="read write"' },
        body: `<> a <${type}> .`
      })
    })

    const ordinaryUnknownRoot = await page.evaluate(async unknownRoot => {
      const logic = (window as typeof window & {
        SolidLogic: { solidLogicSingleton: { resource: { isProtectedResource: (resource: string) => Promise<boolean> } } }
      }).SolidLogic.solidLogicSingleton
      return logic.resource.isProtectedResource(`${unknownRoot}file.ttl`)
    }, unknownRoot)
    expect(ordinaryUnknownRoot).toBe(false)
    expect(unknownRequests).toEqual([])

    const results = await page.evaluate(async ({ aliceRoot, bobRoot, unknownRoot }) => {
      const logic = (window as typeof window & {
        SolidLogic: {
          solidLogicSingleton: {
            store: {
              sym: (uri: string) => { uri: string }
              add: (subject: unknown, predicate: unknown, object: unknown) => void
            }
            resource: {
              isProtectedResource: (resource: string) => Promise<boolean>
            }
          }
        }
      }).SolidLogic.solidLogicSingleton
      const { store, resource } = logic
      store.add(
        store.sym(bobRoot),
        store.sym('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'),
        store.sym('http://www.w3.org/ns/pim/space#Storage')
      )
      return {
        protectedFile: await resource.isProtectedResource(`${aliceRoot}settings/privateTypeIndex.ttl`),
        protectedFolder: await resource.isProtectedResource(`${aliceRoot}settings/`),
        ordinaryFile: await resource.isProtectedResource(`${aliceRoot}projects/settings/privateTypeIndex.ttl`),
        sharedFolder: await resource.isProtectedResource(`${aliceRoot}private/shared/folder/`),
        possiblyProtectedFile: await resource.isProtectedResource(`${aliceRoot}private/settings/privateTypeIndex.ttl`),
        unavailableRoot: await resource.isProtectedResource(`${unknownRoot}settings/privateTypeIndex.ttl`)
      }
    }, { aliceRoot, bobRoot, unknownRoot })

    expect(results).toEqual({
      protectedFile: true,
      protectedFolder: true,
      ordinaryFile: false,
      sharedFolder: false,
      possiblyProtectedFile: true,
      unavailableRoot: true
    })
    expect(unknownRequests).toEqual([`${unknownRoot}settings/`, unknownRoot])
  })

  test('deletes a file from its folder item menu after confirmation', async ({ page }) => {
    test.setTimeout(120_000)
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const fileName = `folder-pane-item-delete-${Date.now()}.ttl`
    const fileUrl = new URL(fileName, containerUrl).toString()
    await createResource(page, containerUrl, fileName, '<> <http://purl.org/dc/terms/title> "Delete item test".', 'text/turtle')

    try {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await openFolderPane(page, containerUrl)
      const resource = page.locator(`folder-pane-container li[data-resource-id][about="<${fileUrl}>"]`)
      await expect(resource).toBeVisible()

      await resource.getByTitle('More options').click()
      await resource.getByRole('menuitem', { name: 'Delete', exact: true }).click()
      const dialog = page.locator('resource-delete-dialog')
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      expect((await authenticatedFetch(page, fileUrl)).ok).toBeTruthy()

      await resource.getByTitle('More options').click()
      await resource.getByRole('menuitem', { name: 'Delete', exact: true }).click()
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
      await expect.poll(async () => (await authenticatedFetch(page, fileUrl)).status).toBe(404)
      await expect(resource).toHaveCount(0)
    } finally {
      if (!page.isClosed()) {
        const response = await authenticatedFetch(page, fileUrl, { method: 'DELETE' })
        expect(response.ok || response.status === 404, `Could not clean up ${fileUrl}: ${response.status}`).toBeTruthy()
      }
    }
  })

  test('deletes a file from its three-dots menu after confirmation', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const fileName = `folder-pane-menu-delete-${Date.now()}.ttl`
    const fileUrl = new URL(fileName, containerUrl).toString()
    await createResource(page, containerUrl, fileName, '<> <http://purl.org/dc/terms/title> "Delete menu test".', 'text/turtle')

    try {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await openFolderPane(page, containerUrl)
      const resource = page.locator(`folder-pane-container li[data-resource-id][about="<${fileUrl}>"]`)
      await expect(resource).toBeVisible()
      await resource.locator('button.resource-open-button').click()

      const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
      await expect(provider).toHaveJSProperty('subjectUri', fileUrl)
      const menu = provider.locator('solid-ui-resource-actions-menu').first()
      await expect.poll(() => menu.evaluate(element =>
        typeof (element as HTMLElement & { handleDeleteClick?: unknown }).handleDeleteClick
      )).toBe('function')

      await menu.getByTitle('More options').click()
      const deleteItem = menu.getByRole('menuitem', { name: 'Delete', exact: true })
      await expect(deleteItem).toBeVisible()
      await expect(menu.locator('solid-ui-menu-item').filter({ hasText: 'Delete' })
        .locator('icon-lucide-trash-2')).toHaveCount(1)
      await expect(menu.locator('solid-ui-menu-item').last()).toHaveText('Delete')
      await deleteItem.click()

      const dialog = page.locator('resource-delete-dialog')
      await expect(dialog.getByRole('dialog', { name: 'Delete resource' })).toBeVisible()
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      expect((await authenticatedFetch(page, fileUrl)).ok).toBeTruthy()

      await menu.getByTitle('More options').click()
      await deleteItem.click()
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
      await expect.poll(async () => (await authenticatedFetch(page, fileUrl)).status).toBe(404)
      await expect(resource).toHaveCount(0)
    } finally {
      const response = await authenticatedFetch(page, fileUrl, { method: 'DELETE' })
      expect(response.ok || response.status === 404, `Could not clean up ${fileUrl}: ${response.status}`).toBeTruthy()
    }
  })

  test('deletes a non-empty container from its three-dots menu after confirmation', async ({ page }) => {
    const parentUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const name = `folder-pane-menu-delete-${Date.now()}`
    const containerUrl = await createContainer(page, parentUrl, name)
    const childUrl = new URL('nested.txt', containerUrl).toString()
    const siblingName = `${name}-sibling.txt`
    const siblingUrl = new URL(siblingName, parentUrl).toString()

    try {
      await createResource(page, containerUrl, 'nested.txt', 'Nested resource', 'text/plain')
      await createResource(page, parentUrl, siblingName, 'Unrelated resource', 'text/plain')
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await openFolderPane(page, parentUrl)
      const resource = page.locator(`folder-pane-container li[data-resource-id][about="<${containerUrl}>"]`)
      await expect(resource).toBeVisible()
      await resource.locator('button.resource-open-button').click()

      const header = page.locator('folder-pane-storage-header')
      await expect(header.getByRole('navigation', { name: 'Storage breadcrumb' })
        .locator('[aria-current="page"]')).toHaveText(name)
      const menu = header.locator('solid-ui-resource-actions-menu')
      await expect.poll(() => menu.evaluate(element =>
        typeof (element as HTMLElement & { handleDeleteClick?: unknown }).handleDeleteClick
      )).toBe('function')

      await menu.getByTitle('More options').click()
      const deleteItem = menu.getByRole('menuitem', { name: 'Delete', exact: true })
      await expect(deleteItem).toBeVisible()
      await expect(menu.locator('solid-ui-menu-item').filter({ hasText: 'Delete' })
        .locator('icon-lucide-trash-2')).toHaveCount(1)
      const menuItems = await menu.locator('solid-ui-menu-item').allTextContents()
      expect(menuItems.findIndex(item => item.trim() === 'Delete'))
        .toBeLessThan(menuItems.findIndex(item => item.trim() === 'Manage Access'))
      const deleteDialog = page.locator('resource-delete-dialog')
      const confirmation = page.getByRole('dialog', { name: 'Delete resource', exact: true })
      await deleteItem.click()
      await expect(confirmation).toBeVisible()
      await expect(confirmation).toHaveAccessibleDescription(
        `Are you sure you want to delete "${name}" and all its contents? This can't be undone.`
      )
      await deleteDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(deleteDialog).toHaveCount(0)
      expect((await authenticatedFetch(page, containerUrl)).ok).toBeTruthy()
      expect((await authenticatedFetch(page, childUrl)).ok).toBeTruthy()

      await menu.getByTitle('More options').click()
      await deleteItem.click()
      await deleteDialog.getByRole('button', { name: 'Delete', exact: true }).click()
      await expect.poll(async () => (await authenticatedFetch(page, containerUrl)).status).toBe(404)
      await expect.poll(async () => (await authenticatedFetch(page, childUrl)).status).toBe(404)
      expect((await authenticatedFetch(page, siblingUrl)).ok).toBeTruthy()
    } finally {
      for (const url of [childUrl, containerUrl, siblingUrl]) {
        const response = await authenticatedFetch(page, url, { method: 'DELETE' })
        expect(response.ok || response.status === 404, `Could not clean up ${url}: ${response.status}`).toBeTruthy()
      }
    }
  })

  for (const [paneName, subjectPath, files] of [
    ['pad', 'index.ttl#this', ['index.ttl']],
    ['schedule', 'details.ttl#event', ['details.ttl', 'results.ttl']]
  ] as const) {
    test(`returns to the parent after deleting the selected ${paneName} application`, async ({ page }) => {
      test.setTimeout(120_000)
      const parentUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
      const name = `delete-application-${paneName}-${Date.now()}`
      const containerUrl = new URL(`${name}/`, parentUrl).toString()
      const subjectUrl = new URL(subjectPath, containerUrl).toString()
      const header = page.locator('folder-pane-storage-header')
      await expect.poll(() => header.evaluate((element, paneName) =>
        (element as HTMLElement & { availablePanes?: Array<{ name: string }> }).availablePanes
          ?.findIndex(pane => pane.name === paneName) ?? -1,
        paneName
      )).toBeGreaterThanOrEqual(0)
      const paneIndex = await header.evaluate((element, paneName) =>
        (element as HTMLElement & { availablePanes: Array<{ name: string }> }).availablePanes
          .findIndex(pane => pane.name === paneName), paneName)

      try {
        await header.getByRole('button', { name: 'Add', exact: true }).click()
        await header.getByRole('menuitem', { name: /^New / }).nth(paneIndex).click()
        const createDialog = page.locator('folder-pane-create-dialog')
        await createDialog.locator('input').fill(name)
        await createDialog.getByRole('button', { name: 'Create', exact: true }).click()

        const view = page.locator('folder-pane-view')
        await expect.poll(() => view.evaluate(element =>
          (element as HTMLElement & { selectedResource?: { uri: string } }).selectedResource?.uri
        )).toBe(subjectUrl)
        const provider = page.locator('folder-pane-content solid-ui-file-explorer-provider')
        await expect(provider).toHaveJSProperty('subjectUri', subjectUrl)
        const menu = header.locator('solid-ui-resource-actions-menu')
        await expect(menu).toHaveJSProperty('subjectUri', containerUrl)
        await expect.poll(() => menu.evaluate(element =>
          typeof (element as HTMLElement & { handleDeleteClick?: unknown }).handleDeleteClick
        )).toBe('function')

        await menu.getByTitle('More options').click()
        await menu.getByRole('menuitem', { name: 'Delete', exact: true }).click()
        await page.locator('resource-delete-dialog').getByRole('button', { name: 'Delete', exact: true }).click()

        await expect.poll(async () => (await authenticatedFetch(page, containerUrl)).status).toBe(404)
        await expect.poll(() => view.evaluate(element =>
          (element as HTMLElement & { selectedResource?: { uri: string } }).selectedResource?.uri
        )).toBe(parentUrl)
        await expect.poll(() => page.locator('folder-pane-content folder-pane-container').evaluate(element =>
          (element as HTMLElement & { subject?: { uri: string } }).subject?.uri
        )).toBe(parentUrl)
        await expect(menu).toHaveJSProperty('subjectUri', parentUrl)
        await expect(provider).toHaveCount(0)
        await expect(page.locator(`folder-pane-container li[about="<${containerUrl}>"]`)).toHaveCount(0)
      } finally {
        for (const url of [...files.map(file => new URL(file, containerUrl).toString()), containerUrl]) {
          const response = await authenticatedFetch(page, url, { method: 'DELETE' })
          expect(response.ok || response.status === 404, `Could not clean up ${url}: ${response.status}`).toBeTruthy()
        }
      }
    })
  }

  test('retains stored container permissions when deletion metadata fails', async ({ page }) => {
    const parentUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const containerUrl = await createContainer(page, parentUrl, `delete-metadata-failure-${Date.now()}`)
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    let releaseGet = () => {}
    const getGate = new Promise<void>(resolve => { releaseGet = resolve })
    await page.route(containerUrl, async route => {
      if (route.request().method() === 'GET') {
        const response = await route.fetch()
        await getGate
        await route.fulfill({
          response,
          headers: { ...response.headers(), 'wac-allow': 'user="read write control", public="read"' }
        })
      } else {
        await route.continue()
      }
    })
    try {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await openFolderPane(page, parentUrl)
      await page.evaluate(containerUrl => {
        const target = window as typeof window & {
          folderPaneMetadataFailures?: number
          SolidLogic: { solidLogicSingleton: { resource: {
            fetchMetadataWithDelete: (subject: { uri: string }) => Promise<unknown>
          } } }
        }
        const resource = target.SolidLogic.solidLogicSingleton.resource
        const original = resource.fetchMetadataWithDelete.bind(resource)
        target.folderPaneMetadataFailures = 0
        resource.fetchMetadataWithDelete = async subject => {
          if (subject.uri === containerUrl) {
            target.folderPaneMetadataFailures!++
            throw new Error('Folder-pane deletion metadata failure')
          }
          return original(subject)
        }
      }, containerUrl)
      releaseGet()
      const resource = page.locator(`folder-pane-container li[about="<${containerUrl}>"]`)
      await resource.scrollIntoViewIfNeeded()
      const menu = resource.locator('solid-ui-resource-actions-menu')
      await expect.poll(() => page.evaluate(() =>
        (window as typeof window & { folderPaneMetadataFailures?: number }).folderPaneMetadataFailures
      )).toBeGreaterThan(0)
      await expect(menu).toHaveJSProperty('canManageAccess', true)
      await expect.poll(() => menu.evaluate(element =>
        typeof (element as HTMLElement & { handleDeleteClick?: unknown }).handleDeleteClick
      )).toBe('undefined')
      await expect(resource.getByRole('img', { name: 'Public', exact: true })).toBeVisible()
      expect(errors).toEqual([])
    } finally {
      releaseGet()
      await page.unroute(containerUrl)
      const response = await authenticatedFetch(page, containerUrl, { method: 'DELETE' })
      expect(response.ok || response.status === 404, `Could not clean up ${containerUrl}: ${response.status}`).toBeTruthy()
    }
  })

  test('keeps delete actions available when a malformed DOCX preview fails', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const fileName = `folder-pane-malformed-${Date.now()}.docx`
    const fileUrl = new URL(fileName, containerUrl).toString()

    await createResource(page, containerUrl, fileName, 'not a valid DOCX archive', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')

    try {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await openFolderPane(page, containerUrl)
      const resource = page.locator(`folder-pane-container li[data-resource-id][about="<${fileUrl}>"]`)
      await expect(resource).toBeVisible()
      await resource.locator('button.resource-open-button').click()

      const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
      await expect(provider).toHaveCount(1)
      await expect(provider.locator('solid-ui-resource-actions-menu')).toBeVisible()
      await provider.locator('solid-ui-resource-actions-menu').first().getByTitle('More options').click()
      await provider.getByRole('menuitem', { name: 'Under The Hood', exact: true }).click()
      await expect(provider.locator('.internalPaneDeleteButton')).toBeVisible()
    } finally {
      const response = await authenticatedFetch(page, fileUrl, { method: 'DELETE' })
      expect(
        response.ok || response.status === 404,
        `Could not clean up ${fileUrl}: ${response.status}`
      ).toBeTruthy()
    }
  })
})
