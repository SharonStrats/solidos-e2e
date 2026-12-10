import { expect as baseExpect, test } from '../../fixtures/test.js'
import type { Page } from '@playwright/test'
import { authenticateProfileOwner, loginOwnerFromPage } from '../../fixtures/authenticate-owner.js'
import { getLocalRuntime } from '../../fixtures/local-runtime.js'
import { resetLocalProfile } from '../../fixtures/reset-local-profile.js'

/*
 * The navigation and view rules of mydocs/navigationrules.md.
 *
 * Folder views:
 * - explorer:  storage header, sidebar and content (own storage, server root, account menu, browse.html)
 * - storage:   storage header, sidebar and content (someone else's storage, under their navbar)
 * - container: storage header and content without a sidebar (a resource URL)
 * None of them carries the file explorer header.
 */

type NavigationTargets = {
  serverRoot: string
  ownerStorage: string
  ownerProfile: string
  ownerResource: string
  ownerContainer: string
  ownerIndexedContainer: string
  otherStorage: string
  otherProfile: string
  browse: string
}

declare global {
  interface Window {
    startupObservation?: {
      authPending: boolean
      accessDeniedSeen: boolean
      profileHeadingSeen: boolean
      releaseAuth: () => void
    }
    storageFlashObservation?: {
      legacyRowSeen: boolean
      stop: () => void
    }
  }
}

// A freshly created account's first page load also initialises its type
// indexes and preferences, which can delay the first render by several seconds.
const expect = baseExpect.configure({ timeout: 20_000 })

const runNavigationTests = process.env.E2E_RUN_NAVIGATION_VIEW === 'true'

function skipUnlessRunner (): void {
  test.skip(!runNavigationTests, 'Set E2E_RUN_NAVIGATION_VIEW=true to run the navigation and view matrix.')
  test.skip(process.env.E2E_USE_LOCAL_RUNTIME !== 'true', 'The navigation runner must provide an isolated local runtime.')
}

test.describe('logged in, viewing my own content', () => {
  test.setTimeout(90_000)

  test.beforeEach(async ({ page }) => {
    skipUnlessRunner()
    await resetLocalProfile()
    await authenticateProfileOwner(page)
  })

  // The 3100 root is public and lists the pods; a private root (3200, or a hosted server
  // such as solidcommunity.net) shows one error pointing the user to the account menu.
  test('the server root shows the full folder view, or an access error when it is private', async ({ page }) => {
    const targets = navigationTargets()
    const rootStatus = (await page.request.get(targets.serverRoot, { headers: { Accept: 'text/turtle' } })).status()

    await openLoggedIn(page, targets.serverRoot)

    if (rootStatus === 200) {
      await expectExplorerView(page)
      return
    }
    const error = page.locator('#OutlineView solid-ui-error-state')
    await expect(error).toHaveCount(1)
    await expect(error).toContainText('You are logged in, but this root resource is not publicly readable. Select a storage location from the account menu to continue.')
    await expectNoFolderView(page)
  })

  test('my pod root shows the full folder view without the file explorer header', async ({ page }) => {
    const targets = navigationTargets()

    await page.goto(targets.ownerStorage, { waitUntil: 'domcontentloaded' })

    await expectExplorerView(page)
    await expect(page.locator('solid-panes-navbar')).toBeHidden()
  })

  test('my profile opens my storage, with Profile available from the account menu', async ({ page }) => {
    const targets = navigationTargets()

    await page.goto(targets.ownerProfile, { waitUntil: 'domcontentloaded' })

    await expectExplorerView(page)
    await expect(page.locator('solid-panes-navbar')).toBeHidden()
    await selectAccountItem(page, 'Profile')
    await expectProfileView(page)
  })

  test('opening Storage does not flash collapsed outline controls', async ({ page }) => {
    const targets = navigationTargets()
    await page.goto(targets.ownerProfile, { waitUntil: 'domcontentloaded' })
    await expectExplorerView(page)
    await selectAccountItem(page, 'Profile')
    await expectProfileView(page)
    await page.evaluate(() => {
      const outline = document.getElementById('OutlineView')
      if (!outline) throw new Error('The outline host is unavailable.')
      const observation = {
        legacyRowSeen: false,
        stop: () => observer.disconnect()
      }
      const observer = new MutationObserver(records => {
        observation.legacyRowSeen ||= !!outline.querySelector('.outline-subject-block > .obj') ||
          records.some(record => record.target instanceof Element &&
            record.target.matches('.outline-subject-block') &&
            [...record.addedNodes, ...record.removedNodes].some(node =>
              node instanceof Element && node.matches('.obj')
            ))
      })
      window.storageFlashObservation = observation
      observer.observe(outline, { childList: true, subtree: true })
    })
    try {
      await selectAccountItem(page, await findStorageMenuItem(page))
      await expectExplorerView(page)
      expect(await page.evaluate(() => window.storageFlashObservation?.legacyRowSeen)).toBe(false)
    } finally {
      await page.evaluate(() => {
        window.storageFlashObservation?.stop()
        delete window.storageFlashObservation
      })
    }
  })

  test('a direct resource keeps both storage and file headers', async ({ page }) => {
    const targets = navigationTargets()

    await page.goto(targets.ownerResource, { waitUntil: 'domcontentloaded' })

    await expect(page.locator('solid-ui-account')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Navigation E2E resource' })).toBeVisible()
    await expect(page.locator('solid-ui-file-explorer-header')).toHaveCount(1)
    await expect(page.locator('folder-pane-storage-header')).toBeVisible()
  })

  test('an authenticated resource stays loading until session restoration finishes on refresh', async ({ page }) => {
    const targets = navigationTargets()
    await page.addInitScript(() => {
      type StartupWindow = Window & {
        SolidLogic?: { authn: { checkUser: (...args: unknown[]) => Promise<unknown> } }
      }
      const startupWindow = window as StartupWindow
      let releaseAuth: () => void = () => { throw new Error('Authentication gate is not initialized.') }
      const authGate = new Promise<void>(resolve => { releaseAuth = resolve })
      const observation = {
        authPending: false,
        accessDeniedSeen: false,
        profileHeadingSeen: false,
        releaseAuth
      }
      startupWindow.startupObservation = observation
      const observe = () => {
        observation.accessDeniedSeen ||= !!document.querySelector('solid-ui-error-state[title="Access denied"]')
        const heading = document.querySelector('solid-panes-profile-heading')
        observation.profileHeadingSeen ||= !!heading?.getClientRects().length
      }
      new MutationObserver(observe).observe(document, { subtree: true, childList: true, attributes: true })
      document.addEventListener('DOMContentLoaded', () => {
        const authn = startupWindow.SolidLogic?.authn
        if (!authn) throw new Error('SolidOS authentication is unavailable.')
        const checkUser = authn.checkUser
        authn.checkUser = async (...args) => {
          observation.authPending = true
          await authGate
          authn.checkUser = checkUser
          return checkUser.apply(authn, args)
        }
      }, { once: true })
    })

    for (const navigation of ['open', 'refresh'] as const) {
      if (navigation === 'open') await page.goto(targets.ownerResource, { waitUntil: 'load' })
      else await page.reload({ waitUntil: 'load' })

      await expect.poll(() => page.evaluate(() =>
        window.startupObservation?.authPending
      )).toBe(true)
      await page.evaluate(() => window.dispatchEvent(new Event('mashlib:layoutchange')))
      await expect(page.locator('#OutlineView solid-ui-file-explorer-header')).toHaveCount(0)
      await expect(page.locator('#OutlineView solid-ui-error-state')).toHaveCount(0)
      await page.evaluate(() => {
        if (!window.startupObservation) throw new Error('Startup observation is unavailable.')
        window.startupObservation.releaseAuth()
      })

      await expect(page.locator('solid-ui-account')).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Navigation E2E resource' })).toBeVisible()
      await expect(page.locator('solid-ui-file-explorer-header')).toHaveCount(1)
      await expect(page.locator('folder-pane-storage-header')).toBeVisible()
      expect(await page.evaluate(() => {
        const observation = window.startupObservation
        if (!observation) throw new Error('Startup observation is unavailable.')
        return {
          accessDeniedSeen: observation.accessDeniedSeen,
          profileHeadingSeen: observation.profileHeadingSeen
        }
      })).toEqual({ accessDeniedSeen: false, profileHeadingSeen: false })
    }
  })

  test('a plain container shows the folder container only', async ({ page }) => {
    const targets = navigationTargets()

    await page.goto(targets.ownerContainer, { waitUntil: 'domcontentloaded' })

    await expectContainerView(page)
    await expect(folderContainer(page)).toContainText(/navigation[- ]note\.txt/)
  })

  test('a container with an index shows its application pane', async ({ page }) => {
    const targets = navigationTargets()

    await page.goto(targets.ownerIndexedContainer, { waitUntil: 'domcontentloaded' })

    await expect(page.getByRole('main', { name: 'Address Book', exact: true })).toBeVisible()
    await expect(page.locator('folder-pane-storage-header')).toBeVisible()
  })

  test('a container with an index opened without its trailing slash shows its application pane', async ({ page }) => {
    const targets = navigationTargets()

    await page.goto(targets.ownerIndexedContainer.replace(/\/$/, ''), { waitUntil: 'domcontentloaded' })

    await expect(page.getByRole('main', { name: 'Address Book', exact: true })).toBeVisible()
    await expect(page.locator('folder-pane-storage-header')).toBeVisible()
    await expect(page.locator('#OutlineView solid-ui-error-state')).toHaveCount(0)
  })

  test('the account menu opens my profile, friends and storage whatever the URL', async ({ page }) => {
    const targets = navigationTargets()
    await openLoggedIn(page, targets.otherProfile)
    await expectProfileView(page)

    await selectAccountItem(page, 'Profile')
    await expectProfileView(page)

    await selectAccountItem(page, 'Friends')
    await expectFriendsView(page, 'mine')

    await selectAccountItem(page, await findStorageMenuItem(page))
    await expectExplorerView(page)
  })
})

test.describe('logged in, viewing someone else', () => {
  test.setTimeout(90_000)

  test.beforeEach(async ({ page }) => {
    skipUnlessRunner()
    await resetLocalProfile()
    await authenticateProfileOwner(page)
  })

  test('their pod root selects Storage and shows the sidebar and content only', async ({ page }) => {
    const targets = navigationTargets()

    await page.goto(targets.otherStorage, { waitUntil: 'domcontentloaded' })

    await expectOtherUserNavigation(page, 'Storage')
    await expectStorageView(page)
  })

  test('their profile selects Profile', async ({ page }) => {
    const targets = navigationTargets()

    await page.goto(targets.otherProfile, { waitUntil: 'domcontentloaded' })

    await expectOtherUserNavigation(page, 'Profile')
    await expectProfileView(page)
  })

  test('the tabs switch views whatever the URL', async ({ page }) => {
    const targets = navigationTargets()
    await openLoggedIn(page, targets.otherStorage)
    await expectOtherUserNavigation(page, 'Storage')

    await clickNavigationTab(page, 'Profile')
    await expectOtherUserNavigation(page, 'Profile')
    await expectProfileView(page)

    await clickNavigationTab(page, 'Friends')
    await expectOtherUserNavigation(page, 'Friends')
    await expectFriendsView(page, 'theirs')

    await clickNavigationTab(page, 'Storage')
    await expectOtherUserNavigation(page, 'Storage')
    await expectStorageView(page)
  })

  test('the friends tab offers to add them as a friend', async ({ page }) => {
    const targets = navigationTargets()

    await openLoggedIn(page, targets.otherProfile)
    await clickNavigationTab(page, 'Friends')

    await expect(page.getByRole('button', { name: 'Add as friend', exact: true })).toBeVisible()
  })

  test('once added, the action says Already a friend and is disabled', async ({ page }) => {
    test.skip(
      process.env.E2E_NAV_ALLOW_FRIEND_MUTATION !== 'true',
      'Set E2E_NAV_ALLOW_FRIEND_MUTATION=true to enable the friendship mutation test.'
    )
    const targets = navigationTargets()

    await openLoggedIn(page, targets.otherProfile)
    await clickNavigationTab(page, 'Friends')

    await page.getByRole('button', { name: 'Add as friend', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Already a friend', exact: true })).toBeDisabled()
  })
})

test.describe('logged out, viewing someone else', () => {
  test.setTimeout(90_000)
  test.beforeEach(() => skipUnlessRunner())

  test('their profile shows the tabs without the add-friend action', async ({ browser }) => {
    const targets = navigationTargets()
    const context = await browser.newContext()
    const page = await context.newPage()

    try {
      await page.goto(targets.otherProfile, { waitUntil: 'domcontentloaded' })

      await expectOtherUserNavigation(page, 'Profile')
      await expectProfileView(page)
      await clickNavigationTab(page, 'Friends')
      await expectOtherUserNavigation(page, 'Friends')
      await expect(page.getByRole('button', { name: /Add as friend|Already a friend/ })).toHaveCount(0)
    } finally {
      await context.close()
    }
  })

  test('their pod root selects Storage and shows the sidebar and content only', async ({ browser }) => {
    const targets = navigationTargets()
    const context = await browser.newContext()
    const page = await context.newPage()

    try {
      await page.goto(targets.otherStorage, { waitUntil: 'domcontentloaded' })

      await expectOtherUserNavigation(page, 'Storage')
      await expectStorageView(page)
    } finally {
      await context.close()
    }
  })

  test('their tabs switch between Profile, Friends and Storage without login', async ({ browser }) => {
    const targets = navigationTargets()
    const context = await browser.newContext()
    const page = await context.newPage()

    try {
      await page.goto(targets.otherProfile, { waitUntil: 'domcontentloaded' })
      await expectOtherUserNavigation(page, 'Profile')

      await clickNavigationTab(page, 'Friends')
      await expectOtherUserNavigation(page, 'Friends')
      await expect(page.getByRole('tablist', { name: 'Social sections' })
        .getByRole('tab', { name: 'All Friends' })).toBeVisible()
      await expect(page.getByRole('button', { name: /Add as friend|Already a friend/ })).toHaveCount(0)

      await clickNavigationTab(page, 'Storage')
      await expectOtherUserNavigation(page, 'Storage')
      await expectStorageView(page)
    } finally {
      await context.close()
    }
  })
})

test.describe('logged out, opening private content by its URL', () => {
  test.setTimeout(120_000)
  test.beforeEach(() => skipUnlessRunner())

  const privateTargets: Array<[string, (targets: NavigationTargets) => string]> = [
    ['a container with an index', targets => targets.ownerIndexedContainer],
    ['a container with an index without its trailing slash', targets => targets.ownerIndexedContainer.replace(/\/$/, '')],
    ['a plain container', targets => targets.ownerContainer],
    ['a resource', targets => targets.ownerResource]
  ]

  for (const [name, target] of privateTargets) {
    test(`${name} shows only an access denied error`, async ({ browser }) => {
      const context = await browser.newContext()
      const page = await context.newPage()

      try {
        await page.goto(target(navigationTargets()), { waitUntil: 'domcontentloaded' })

        await expectSoloAccessDenied(page)
      } finally {
        await context.close()
      }
    })
  }

  test('after logging in, a container with an index shows its application pane', async ({ browser }) => {
    const targets = navigationTargets()
    const context = await browser.newContext()
    const page = await context.newPage()

    try {
      await page.goto(targets.ownerIndexedContainer, { waitUntil: 'domcontentloaded' })
      await expectSoloAccessDenied(page)

      await resetLocalProfile()
      await authenticateProfileOwner(page)
      await page.goto(targets.ownerIndexedContainer, { waitUntil: 'domcontentloaded' })

      await expect(page.getByRole('main', { name: 'Address Book', exact: true })).toBeVisible()
      await expect(page.locator('folder-pane-storage-header')).toBeVisible()
      await expect(page.locator('#OutlineView solid-ui-error-state')).toHaveCount(0)
    } finally {
      await context.close()
    }
  })
})

test.describe('logging in from the page being viewed', () => {
  test.setTimeout(120_000)
  test.beforeEach(() => skipUnlessRunner())

  // The identity provider returns to the page itself. For a container or the server root the
  // callback must not be turned into a `//` URL that loses the login (see mydocs/pivotchange.md).
  test('from the server root returns to the root, logged in', async ({ browser }) => {
    const targets = navigationTargets()
    const context = await browser.newContext()
    const page = await context.newPage()

    try {
      await resetLocalProfile()
      await loginOwnerFromPage(page, targets.serverRoot)

      expect(page.url()).toBe(targets.serverRoot)
    } finally {
      await context.close()
    }
  })

  test('from a private container returns to it and shows its application pane', async ({ browser }) => {
    const targets = navigationTargets()
    const context = await browser.newContext()
    const page = await context.newPage()

    try {
      await resetLocalProfile()
      await loginOwnerFromPage(page, targets.ownerIndexedContainer)

      expect(page.url()).toBe(targets.ownerIndexedContainer)
      await expect(page.getByRole('main', { name: 'Address Book', exact: true })).toBeVisible()
      await expect(page.locator('folder-pane-storage-header')).toBeVisible()
      await expect(page.locator('#OutlineView solid-ui-error-state')).toHaveCount(0)
    } finally {
      await context.close()
    }
  })
})

test.describe('browse.html', () => {
  test.setTimeout(90_000)
  test.beforeEach(() => skipUnlessRunner())

  test('shows a pod in the full folder view', async ({ page }) => {
    const targets = navigationTargets()

    await page.goto(targets.browse, { waitUntil: 'domcontentloaded' })

    await expect(page.locator('#PageHeader')).toBeVisible()
    await expectExplorerView(page)
  })
})

test.describe('documented storage and pane-switching rules', () => {
  test.setTimeout(120_000)

  test.beforeEach(async ({ page }) => {
    skipUnlessRunner()
    await resetLocalProfile()
    await authenticateProfileOwner(page)
  })

  for (const width of [1280, 390]) {
    for (const entry of ['direct', 'browse', 'embedded'] as const) {
      for (const kind of ['file', 'container', 'application'] as const) {
        test(`${entry} ${kind} retains its headers and menu targets at ${width}px`, async ({ page }) => {
          await page.setViewportSize({ width, height: 900 })
          const targets = navigationTargets()
          const url = kind === 'file' ? targets.ownerResource
            : kind === 'container' ? targets.ownerContainer : targets.ownerIndexedContainer
          const destination = entry === 'direct' ? url : entry === 'embedded' ? targets.ownerStorage
            : `${new URL('/browse.html', targets.serverRoot)}?uri=${encodeURIComponent(url)}`
          await page.goto(destination, { waitUntil: 'domcontentloaded' })
          if (entry === 'embedded') {
            await page.locator(`folder-pane-container li[data-resource-id][about="<${url}>"] button.resource-open-button`).click()
          }

          const storage = page.locator('folder-pane-storage-header')
          await expect(storage).toHaveCount(1)
          await expect(storage).toBeVisible()
          await expect(storage.getByRole('navigation', { name: 'Storage breadcrumb', exact: true })).toBeVisible()
          const name = new URL(url).pathname.split('/').filter(Boolean).at(-1)!
          await expect(storage.locator('[aria-current="page"]')).toHaveText(name)
          const originalBreadcrumbs = await storage.locator('li').allTextContents()
          const assertHeaders = async (fileHeader: boolean) => {
            await expect(page.locator('folder-pane-storage-header')).toHaveCount(1)
            await expect(storage).toBeVisible()
            await expect(storage.locator('li')).toHaveText(originalBreadcrumbs)
            if (width < 768) {
              await expect(storage.locator('li').last()).toBeHidden()
              await expect(storage.getByRole('navigation', { name: 'Storage breadcrumb', exact: true })
                .getByRole('button')).toBeVisible()
            } else {
              await expect(storage.locator('[aria-current="page"]')).toBeVisible()
            }
            await expect(storage.locator('solid-ui-resource-actions-menu')).toHaveJSProperty('subjectUri', url)
            await expect(storage.getByRole('button', { name: 'Add', exact: true })).toBeVisible()
            await expect(page.locator('solid-ui-file-explorer-header')).toHaveCount(fileHeader ? 1 : 0)
            if (fileHeader) {
              await expect(page.locator('solid-ui-file-explorer-header')).toBeVisible()
              await expect(page.locator('solid-ui-file-explorer-header solid-ui-resource-actions-menu'))
                .toHaveJSProperty('subjectUri', url)
            }
            if (entry !== 'browse') await expect(page.locator('solid-panes-header')).toBeVisible()
            else {
              await expect(page.locator('#PageHeader')).toBeVisible()
              await expect(page.locator('solid-panes-header')).toHaveCount(0)
            }
          }

          await assertHeaders(kind === 'file')
          if (kind === 'application') {
            await expect(page.getByRole('main', { name: 'Address Book', exact: true })).toBeVisible()
          }
          for (let cycle = 0; cycle < 2; cycle++) {
            await selectResourcePane(page, 'folder-pane-storage-header', /^Source$/)
            await expect(page.locator('[role="region"][aria-label^="Source pane for "]')).toHaveCount(1)
            await assertHeaders(true)
            await selectResourcePane(page, 'solid-ui-file-explorer-header', kind === 'file' ? /^Webpage$/ : /^Contents/)
            if (kind === 'file') {
              await expect(page.getByRole('heading', { name: 'Navigation E2E resource' })).toBeVisible()
            } else {
              await expect(folderContainer(page)).toBeVisible()
            }
            await assertHeaders(kind === 'file')
          }
        })
      }
    }
  }

  test('another person\'s public file retains storage navigation without Add', async ({ page }) => {
    const targets = navigationTargets()
    const url = new URL('profile/card', targets.otherStorage).toString()
    await page.goto(targets.otherStorage, { waitUntil: 'domcontentloaded' })
    await page.locator(`folder-pane-container li[data-resource-id][about="<${new URL('profile/', targets.otherStorage)}>"] button.resource-open-button`).click()
    await page.locator(`folder-pane-container li[data-resource-id][about="<${url}>"] button.resource-open-button`).click()
    const storage = page.locator('folder-pane-storage-header')
    await expect(storage).toBeVisible()
    await expect(storage.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0)
    await selectResourcePane(page, 'folder-pane-storage-header', /^Source$/)
    await expect(storage).toBeVisible()
    await expect(page.locator('solid-ui-file-explorer-header')).toBeVisible()
    await expect(storage.locator('solid-ui-resource-actions-menu')).toHaveJSProperty('subjectUri', url)
    await expect(storage.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0)
  })

  for (const kind of ['file', 'container'] as const) {
    test(`Add creates inside the active container while viewing a direct ${kind}`, async ({ page }) => {
      const targets = navigationTargets()
      const url = kind === 'file' ? targets.ownerResource : targets.ownerContainer
      await page.goto(url, { waitUntil: 'domcontentloaded' })
      const name = `navigation-created-${Date.now()}.txt`
      const expectedUrl = new URL(name, kind === 'file' ? new URL('.', url) : url).toString()
      const request = page.waitForRequest(request => request.method() === 'PUT' && request.url() === expectedUrl)
      await page.locator('folder-pane-storage-header').getByRole('button', { name: 'Add', exact: true }).click()
      await page.getByRole('menuitem', { name: 'New File', exact: true }).click()
      const dialog = page.locator('folder-pane-create-dialog')
      await dialog.locator('input').fill(name)
      await dialog.getByRole('button', { name: 'Create', exact: true }).click()
      await request
      await expect(page.locator('solid-ui-file-explorer-header')).toBeVisible()
      await expect(page.locator('folder-pane-storage-header [aria-current="page"]')).toHaveText(name)
      await expect(page.locator('folder-pane-storage-header solid-ui-resource-actions-menu'))
        .toHaveJSProperty('subjectUri', expectedUrl)
    })
  }
})

async function selectResourcePane (page: Page, header: string, label: RegExp): Promise<void> {
  const actions = page.locator(`${header} solid-ui-resource-actions-menu`)
  await actions.getByTitle('More options').click()
  await actions.getByRole('menuitem', { name: label }).click()
}

function navigationTargets (): NavigationTargets {
  const runtime = getLocalRuntime() as ReturnType<typeof getLocalRuntime> & Record<string, string | undefined>
  const baseURL = process.env.E2E_BASE_URL || new URL('/', runtime.podUrl).toString()
  const required = (name: string): string => {
    const value = runtime[name]
    if (!value) throw new Error(`The local runtime has no ${name}; run the suite with npm run test:navigation.`)
    return value
  }

  return {
    serverRoot: new URL('/', baseURL).toString(),
    ownerStorage: runtime.podUrl,
    ownerProfile: `${runtime.profileUrl}#me`,
    ownerResource: required('ownerResourceUrl'),
    ownerContainer: required('ownerContainerUrl'),
    ownerIndexedContainer: required('ownerIndexedContainerUrl'),
    otherStorage: required('viewerPodUrl'),
    otherProfile: `${required('viewerProfileUrl')}#me`,
    browse: `${new URL('/browse.html', baseURL)}?uri=${encodeURIComponent(runtime.podUrl)}`
  }
}

/**
 * Opens `url` as the logged-in owner. A login belongs to one origin: in subdomain mode the
 * server root and other pods are different origins from the owner's pod, so, like a real
 * user there, the owner logs in again from that page. In suffix mode this is a plain goto.
 */
async function openLoggedIn (page: Page, url: string): Promise<void> {
  if (new URL(url).origin === new URL(getLocalRuntime().profileUrl).origin) {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    return
  }
  await loginOwnerFromPage(page, url)
}

function folderContainer (page: Page) {
  return page.locator('folder-pane-container ul.resource-grid, folder-pane-container ul.resource-list')
}

async function expectNoFileExplorerHeader (page: Page): Promise<void> {
  await expect(page.locator('solid-ui-file-explorer-header')).toHaveCount(0)
}

/** Storage header, sidebar and content. */
async function expectExplorerView (page: Page): Promise<void> {
  await expect(page.locator('folder-pane-storage-header')).toBeVisible()
  await expect(page.locator('folder-pane-sidebar')).toBeVisible()
  await expect(folderContainer(page)).toBeVisible()
  await expectNoFileExplorerHeader(page)
}

/** Storage header, sidebar and content under someone else's navbar. */
async function expectStorageView (page: Page): Promise<void> {
  await expect(page.locator('folder-pane-sidebar')).toBeVisible()
  await expect(folderContainer(page)).toBeVisible()
  await expect(page.locator('folder-pane-storage-header')).toBeVisible()
  await expectNoFileExplorerHeader(page)
}

/** The container alone. */
async function expectContainerView (page: Page): Promise<void> {
  await expect(folderContainer(page)).toBeVisible()
  await expect(page.locator('folder-pane-storage-header')).toBeVisible()
  await expect(page.locator('folder-pane-sidebar')).toHaveCount(0)
  await expectNoFileExplorerHeader(page)
}

async function expectNoFolderView (page: Page): Promise<void> {
  await expect(page.locator('folder-pane-view')).toHaveCount(0)
}

/** A single access error in place of the solo view, without any folder view or explorer chrome. */
async function expectSoloAccessDenied (page: Page): Promise<void> {
  const errorState = page.locator('#OutlineView solid-ui-error-state')
  await expect(errorState).toHaveCount(1)
  await expect(errorState).toHaveAttribute('message', /not publicly readable\. Log in to view it\./)
  await expect(page.locator('#OutlineView [data-outline-error-for]:not(solid-ui-error-state)')).toHaveCount(0)
  await expect(page.locator('folder-pane-view')).toHaveCount(0)
  await expect(page.locator('folder-pane-sidebar')).toHaveCount(0)
  await expectNoFileExplorerHeader(page)
  await expect(page.locator('contacts-pane-address-book')).toHaveCount(0)
}

async function expectProfileView (page: Page): Promise<void> {
  await expect(page.getByRole('region', { name: 'Bio', exact: true })).toBeVisible()
}

/** My own friends list has friend requests; someone else's shows the friends we have in common. */
async function expectFriendsView (page: Page, whose: 'mine' | 'theirs'): Promise<void> {
  const sections = page.getByRole('tablist', { name: 'Social sections' })
  await expect(sections.getByRole('tab', { name: 'All Friends' })).toBeVisible()
  await expect(sections.getByRole('tab', { name: whose === 'mine' ? 'Requests' : 'Mutual' })).toBeVisible()
}

function navbarButton (page: Page, label: string) {
  return page.locator('solid-panes-navbar').getByRole('button', { name: label, exact: true })
}

/** The person's heading, and the Profile, Friends and Storage tabs with one of them selected. */
async function expectOtherUserNavigation (page: Page, selected: 'Profile' | 'Friends' | 'Storage'): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(/\S/)
  for (const label of ['Profile', 'Friends', 'Storage']) {
    const button = navbarButton(page, label)
    await expect(button).toBeVisible()
    if (label === selected) await expect(button).toHaveClass(/\bselected\b/)
    else await expect(button).not.toHaveClass(/\bselected\b/)
  }
}

async function clickNavigationTab (page: Page, label: string): Promise<void> {
  await navbarButton(page, label).click()
}

async function openAccountMenu (page: Page): Promise<void> {
  const item = page.locator('solid-ui-account solid-ui-menu-item').first()
  if (!(await item.isVisible().catch(() => false))) {
    await page.locator('solid-ui-account solid-ui-menu button[slot="trigger"]').click()
  }
  await expect(item).toBeVisible()
}

async function selectAccountItem (page: Page, label: string): Promise<void> {
  await openAccountMenu(page)
  await page.locator('solid-ui-account solid-ui-menu-item').filter({ hasText: label }).first().click()
  // Let the menu finish closing so the next selection reopens it rather than racing the close.
  await expect(page.locator('solid-ui-account solid-ui-menu-item').first()).toBeHidden()
}

async function findStorageMenuItem (page: Page): Promise<string> {
  await openAccountMenu(page)
  const items = await page.locator('solid-ui-account solid-ui-menu-item').allTextContents()
  const storageItem = items
    .map(item => item.replace(/\s+/g, ' ').trim())
    .find(item => /storage/i.test(item)) ??
    items.map(item => item.replace(/\s+/g, ' ').trim())
      .find(item => !['Profile', 'Friends', 'Dashboard', 'Preferences', 'Sign out', 'Log out'].includes(item))
  if (!storageItem) throw new Error('The account menu did not expose a storage destination.')
  return storageItem
}
