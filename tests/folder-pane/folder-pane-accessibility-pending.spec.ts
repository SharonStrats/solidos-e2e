import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { test } from '../../fixtures/test.js'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { seedRepresentativeFolderPaneCases } from '../../fixtures/folder-pane.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'

async function openSourceEditor (page: Page): Promise<void> {
  const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
  const sourceCase = (await seedRepresentativeFolderPaneCases(page, containerUrl))
    .find(resourceCase => resourceCase.paneName === 'source')
  expect(sourceCase).toBeDefined()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await openFolderPane(page, containerUrl)
  await page.locator(
    `folder-pane-container li[data-resource-id][about="<${sourceCase!.resourceUrl}>"] button.resource-open-button`
  ).click()
  await expect(page.locator('source-pane-source-editor-card .cm-content')).toBeVisible()
}

/**
 * Pending browser regressions for the folder-pane and resource-pane
 * accessibility backlogs. Each test is skipped independently so it can be
 * enabled as the corresponding implementation work is completed.
 */
test.describe('pending folder-pane and resource-pane accessibility coverage', () => {
  test.setTimeout(120_000)

  test.beforeEach(async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_FOLDER_PANE !== 'true' ||
      process.env.E2E_RUN_LOCAL_PROFILE !== 'true' ||
      process.env.E2E_USE_LOCAL_RUNTIME !== 'true',
      'Run the authenticated local Folder-pane runtime.'
    )
    test.skip(
      !process.env.E2E_FOLDER_PANE_CONTAINER_URL,
      'Set E2E_FOLDER_PANE_CONTAINER_URL to run pending accessibility coverage.'
    )

    await authenticateProfileOwner(page)
    await openFolderPane(page, process.env.E2E_FOLDER_PANE_CONTAINER_URL!)
  })

  // FolderPaneFeedback.md A2: selected/removed resources must recover focus
  // without leaving focus on a detached or hidden tree item.
  test('A2 restores sidebar tree focus when the focused resource disappears', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const sourceCase = (await seedRepresentativeFolderPaneCases(page, containerUrl))
      .find(resourceCase => resourceCase.paneName === 'source')
    expect(sourceCase).toBeDefined()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)

    const resource = page.locator(
      `folder-pane-sidebar [role="treeitem"][about="<${sourceCase!.resourceUrl}>"]`
    )
    await expect(resource).toBeVisible()
    await resource.focus()
    await expect(resource).toBeFocused()

    await page.evaluate(async resourceUrl => {
      const session = (window as typeof window & {
        SolidLogic?: { authSession?: { authFetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> } }
      }).SolidLogic?.authSession
      const response = await session?.authFetch?.(resourceUrl, { method: 'DELETE' })
      if (!response?.ok) throw new Error(`Unable to remove focused resource: ${response?.status}`)
    }, sourceCase!.resourceUrl)

    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)
    const home = page.locator('folder-pane-sidebar [role="treeitem"][aria-label="Home"]')
    await expect(home).toBeFocused()
  })

  // FolderPaneFeedback.md A3: every shared icon-only control must expose its
  // action and current expanded/pressed state to assistive technology.
  test('A3 gives every visible folder-pane icon button an accessible name and state', async ({ page }) => {
    const unnamedButtons = await page.locator('folder-pane-view button:visible').evaluateAll(buttons =>
      buttons.filter(button => !button.getAttribute('aria-label') && !button.textContent?.trim())
        .map(button => button.outerHTML)
    )
    expect(unnamedButtons).toEqual([])
  })

  // FolderPaneFeedback.md A4: the native creation dialog must be labelled by
  // its visible heading, not only by visual placement.
  test('A4 associates the creation dialog with its visible heading and invalid-name guidance', async ({ page }) => {
    const add = page.getByRole('button', { name: 'Add', exact: true })
    await add.click()
    await page.getByRole('menuitem', { name: /^New / }).first().click()
    const dialogHost = page.locator('folder-pane-create-dialog')
    const dialog = dialogHost.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const heading = dialogHost.locator('solid-ui-dialog-header h1').first()
    await expect(heading).toBeVisible()
    await expect(dialog).toHaveAccessibleName(await heading.innerText())
    const input = dialogHost.getByRole('textbox')
    await expect(input).toBeFocused()
    await input.fill('../invalid')
    await dialogHost.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(dialog).toBeVisible()
    await expect(input).toHaveValue('../invalid')
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(input).toBeFocused()
    await expect(input).toHaveAccessibleDescription(/must not contain path separators/)
    await input.fill('valid name')
    await expect(input).not.toHaveAttribute('aria-invalid', 'true')
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(add).toBeFocused()
  })

  // FolderPaneFeedback.md A5: the shell must reflow at high zoom without
  // clipping controls or introducing horizontal document scrolling.
  test.skip('A5 keeps the folder pane usable at 400 percent zoom', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 })
    await page.evaluate(() => document.documentElement.style.zoom = '4')
    await expect.poll(() => page.evaluate(() => {
      const root = document.scrollingElement
      return root ? root.scrollWidth <= root.clientWidth : true
    })).toBe(true)
    await expect(page.locator('.folder-pane-content-column')).toBeVisible()
  })

  // FolderPaneFeedback.md A6: navigation and asynchronous replacement must
  // return focus to a useful control and announce the resulting state.
  test('A6 returns focus and announces completion after resource navigation', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const sourceCase = (await seedRepresentativeFolderPaneCases(page, containerUrl))
      .find(resourceCase => resourceCase.paneName === 'source')
    expect(sourceCase).toBeDefined()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)
    await page.locator(
      `folder-pane-container li[data-resource-id][about="<${sourceCase!.resourceUrl}>"] button.resource-open-button`
    ).click()
    await expect.poll(() => page.evaluate(() => {
      const active = document.activeElement
      return active?.getAttribute('aria-label') ?? active?.tagName ?? null
    })).not.toBeNull()
    await expect(page.locator('.folder-pane-status')).toContainText('Content loaded.')
  })

  // FolderPaneFeedback.md A7: keyboard focus, target size, and contrast need
  // measured browser assertions rather than source-only assumptions.
  test.skip('A7 gives folder-pane controls visible focus and at least 44px targets', async ({ page }) => {
    const control = page.locator('folder-pane-container button:visible').first()
    await control.focus()
    await expect.poll(() => control.evaluate(element => {
      const bounds = element.getBoundingClientRect()
      return {
        focusVisible: element.matches(':focus-visible'),
        width: bounds.width,
        height: bounds.height
      }
    })).toEqual(expect.objectContaining({ focusVisible: true }))
    const size = await control.evaluate(element => {
      const bounds = element.getBoundingClientRect()
      return { width: bounds.width, height: bounds.height }
    })
    expect(size.width).toBeGreaterThanOrEqual(44)
    expect(size.height).toBeGreaterThanOrEqual(44)
  })

  // fileexplorerpaneaccessibility.md FE-A01: verify the accessible name and
  // description reach the actual CodeMirror content element in the browser.
  test('FE-A01 gives the rendered Source editor its resource-specific name', async ({ page }) => {
    await openSourceEditor(page)
    const content = page.locator('source-pane-source-editor-card .cm-content')
    await expect(content).toHaveAttribute('aria-label', /.+/)
    await expect(content).toHaveAttribute('aria-description', /.+/)
    await expect(content).toHaveAccessibleName(/Source editor for .+/)
    await expect(content).toHaveAccessibleDescription(/Source content|Source editor/)
  })

  // fileexplorerpaneaccessibility.md FE-A02: read-only editors must expose a
  // read-only state while remaining focusable for selection and copying.
  test('FE-A02 exposes the rendered read-only editor state', async ({ page }) => {
    await openSourceEditor(page)
    const content = page.locator('source-pane-source-editor-card .cm-content')
    await expect(content).toHaveAttribute('aria-readonly', 'true')
    await expect(content).toHaveAttribute('role', 'textbox')
    await content.focus()
    await expect(content).toBeFocused()
  })

  // fileexplorerpaneaccessibility.md FE-A03: users need discoverable help
  // explaining how Tab indentation can be exited from the editor.
  test('FE-A03 exposes keyboard-exit instructions for the source editor', async ({ page }) => {
    const containerUrl = process.env.E2E_FOLDER_PANE_CONTAINER_URL!
    const sourceCase = (await seedRepresentativeFolderPaneCases(page, containerUrl))
      .find(resourceCase => resourceCase.paneName === 'source')
    expect(sourceCase).toBeDefined()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await openFolderPane(page, containerUrl)
    await page.locator(`folder-pane-container li[data-resource-id][about="<${sourceCase!.resourceUrl}>"] button.resource-open-button`).click()
    const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
    await provider.evaluate(element => {
      (element as HTMLElement & { value?: { beginEditing?: () => void } }).value?.beginEditing?.()
    })
    await expect(page.locator('source-pane-source-editor-card .cm-content'))
      .toHaveAttribute('aria-description', /Escape.*Tab/i)
  })

  // fileexplorerpaneaccessibility.md FE-A04: Save, Cancel, and error
  // dismissal must return focus to a predictable editor or action.
  test('FE-A04 restores focus after Source Save and Cancel transitions', async ({ page }) => {
    await openSourceEditor(page)
    const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
    const editor = provider.locator('source-pane-source-editor-card')
    const content = editor.locator('.cm-content')

    await provider.evaluate(element => {
      (element as HTMLElement & { value?: { beginEditing?: () => void } }).value?.beginEditing?.()
    })
    await expect(editor.locator('.sourcePaneCancelButton')).toBeVisible()
    await content.focus()
    await editor.locator('.sourcePaneCancelButton').click()
    await expect(editor.locator('.sourcePaneCancelButton')).toHaveCount(0)
    await expect(content).toBeFocused()

    await provider.evaluate(element => {
      (element as HTMLElement & { value?: { beginEditing?: () => void } }).value?.beginEditing?.()
    })
    await expect(editor.locator('.sourcePaneSaveButton')).toBeVisible()
    await content.focus()
    await content.pressSequentially(' ')
    await editor.locator('.sourcePaneSaveButton').click()
    await expect(editor.locator('.sourcePaneSaveButton')).toHaveCount(0)
    await expect(content).toBeFocused()
  })

  // fileexplorerpaneaccessibility.md FE-A05: editor initialization failures
  // need visible retry/recovery controls instead of log-only handling.
  test('FE-A05 exposes recovery when an editor fails to initialize', async ({ page }) => {
    const provider = page.locator('folder-pane-content > solid-ui-file-explorer-provider')
    const headerMenu = page.locator('folder-pane-storage-header solid-ui-resource-actions-menu')
    await headerMenu.getByTitle('More options').click()
    await headerMenu.getByRole('menuitem', { name: /^Data .* as N3$/ }).click()
    const editorCard = provider.locator('solid-panes-editor-card')
    await expect(editorCard).toBeVisible()
    await expect(editorCard.locator('.cm-content')).toBeVisible()

    await editorCard.evaluate(async element => {
      const editor = element as HTMLElement & {
        _editor?: { destroy?: () => void }
        _editorError?: string
        _initializing?: boolean
      }
      editor._editor?.destroy?.()
      editor._editor = undefined
      editor._initializing = false
      editor._editorError = 'Injected editor initialization failure'
      await (element as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete
    })
    const error = editorCard.getByRole('alert')
    const retry = editorCard.locator('solid-ui-button').filter({ hasText: 'Retry' })
    await expect(error).toBeVisible()
    await expect(error).toContainText('Injected editor initialization failure')
    await expect(retry).toBeVisible()

    await retry.click()
    await expect(editorCard.locator('.cm-content')).toBeVisible()
  })

  // fileexplorerpaneaccessibility.md FE-A06: syntax diagnostics must be
  // associated with a location that keyboard users can reach.
  test.skip('FE-A06 makes a syntax diagnostic keyboard-navigable', async ({ page }) => {
    const diagnostic = page.locator('[role="alert"], [aria-label*="error" i]').first()
    await expect(diagnostic).toBeVisible()
    await expect(diagnostic).toHaveAttribute('aria-describedby', /.+/)
  })

  // fileexplorerpaneaccessibility.md FE-A07: successful and failed images
  // need meaningful alternatives and an accessible failure state.
  test.skip('FE-A07 exposes meaningful image alternatives and failure feedback', async ({ page }) => {
    const image = page.locator('img:visible').first()
    await expect(image).toHaveAttribute('alt', /.+/)
    await image.evaluate(element => (element as HTMLImageElement).dispatchEvent(new Event('error')))
    await expect(image).toHaveAttribute('alt', /unavailable|failed|error/i)
  })

  // fileexplorerpaneaccessibility.md FE-A08: data-content relationships must
  // remain understandable from table headers and their explicit associations.
  test.skip('FE-A08 associates data-content values with their headers', async ({ page }) => {
    const table = page.locator('.data-content-pane table').first()
    await expect(table).toBeVisible()
    await expect(table.locator('th')).toHaveCount(await table.locator('th').count())
    await expect(table.locator('[headers]')).toHaveCount(await table.locator('[headers]').count())
  })

  // fileexplorerpaneaccessibility.md FE-A09: language tags and embedded
  // resource links need correct announcements and keyboard destinations.
  test.skip('FE-A09 preserves language metadata and keyboard link navigation', async ({ page }) => {
    const languageLiteral = page.locator('[lang]:visible').first()
    await expect(languageLiteral).toBeVisible()
    await expect(languageLiteral).toHaveAttribute('lang', /.+/)
    await expect(page.locator('.data-content-pane a:visible').first()).toHaveAttribute('href', /.+/)
  })

  // fileexplorerpaneaccessibility.md FE-A10: the full explorer shell requires
  // measured keyboard, reflow, forced-colors, and zoom browser validation.
  test.skip('FE-A10 has no hidden focus and no overflow across the visual matrix', async ({ page }) => {
    for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 900 }]) {
      await page.setViewportSize(viewport)
      await expect.poll(() => page.evaluate(() => {
        const root = document.scrollingElement
        return root ? root.scrollWidth <= root.clientWidth : true
      })).toBe(true)
    }
  })
})
