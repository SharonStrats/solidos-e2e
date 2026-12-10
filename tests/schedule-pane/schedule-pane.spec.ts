import { expect, test as baseTest } from '../../fixtures/test.js'
import type { Page } from '@playwright/test'
import { authenticateProfileOwner } from '../../fixtures/authenticate-owner.js'
import { getLocalRuntime } from '../../fixtures/local-runtime.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'

const test = baseTest.extend({})

async function authenticatedRequest (page: Page, url: string, method = 'GET') {
  return page.evaluate(async ({ url, method }) => {
    const session = (window as typeof window & {
      SolidLogic?: { authSession?: { fetch?: typeof fetch, authFetch?: typeof fetch } }
    }).SolidLogic?.authSession
    const authenticatedFetch = session?.authFetch ?? session?.fetch
    if (!authenticatedFetch) throw new Error('No authenticated Solid session.')
    const response = await authenticatedFetch.call(session, url, {
      method,
      headers: method === 'GET' ? { accept: 'text/turtle, */*;q=0.5' } : undefined
    })
    return { status: response.status, text: method === 'GET' ? await response.text() : '' }
  }, { url, method })
}

async function createSchedule (page: Page): Promise<string> {
  const runtime = getLocalRuntime()
  await authenticateProfileOwner(page)
  await openFolderPane(page, runtime.podUrl)

  const header = page.locator('folder-pane-storage-header')
  const panes = await header.evaluate(element =>
    ((element as HTMLElement & { availablePanes?: Array<{ name: string }> }).availablePanes ?? [])
      .map(pane => pane.name)
  )
  const scheduleIndex = panes.indexOf('schedule')
  expect(scheduleIndex, 'The Add menu must expose the schedule pane.').toBeGreaterThanOrEqual(0)

  const name = `e2e-schedule-${Date.now()}`
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: /^New / }).nth(scheduleIndex).click()
  const dialog = page.locator('folder-pane-create-dialog')
  await dialog.locator('input').fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()

  const resourceUrl = new URL(`${encodeURIComponent(name)}/`, runtime.podUrl).toString()
  const detailsUrl = new URL('details.ttl#event', resourceUrl).toString()
  await expect.poll(
    async () => (await authenticatedRequest(page, new URL('details.ttl', resourceUrl).toString())).status,
    { timeout: 60_000 }
  ).toBe(200)
  await page.goto(detailsUrl, { waitUntil: 'domcontentloaded' })
  await expect.poll(async () => {
    return page.locator('solid-ui-file-explorer-provider').evaluateAll(elements =>
      elements
        .map(element => (element as HTMLElement & { pane?: { name?: string } }).pane?.name)
        .includes('schedule')
    )
  }, { timeout: 30_000 }).toBe(true)
  return resourceUrl
}

async function removeSchedule (page: Page, resourceUrl: string) {
  for (const file of ['details.ttl', 'results.ttl']) {
    const response = await authenticatedRequest(page, new URL(file, resourceUrl).toString(), 'DELETE')
    expect(response.status, `Could not remove ${file}`).toBeGreaterThanOrEqual(200)
    expect(response.status).toBeLessThan(300)
  }
  const response = await authenticatedRequest(page, resourceUrl, 'DELETE')
  expect(response.status, `Could not remove ${resourceUrl}`).toBeGreaterThanOrEqual(200)
  expect(response.status).toBeLessThan(300)
}

test.describe('schedule pane', () => {
  test.setTimeout(120_000)

  test.beforeEach(() => {
    test.skip(
      process.env.E2E_RUN_SCHEDULE_PANE !== 'true' ||
      process.env.E2E_RUN_LOCAL_PROFILE !== 'true' ||
      process.env.E2E_USE_LOCAL_RUNTIME !== 'true',
      'Run setup:local with E2E_RUN_SCHEDULE_PANE, E2E_RUN_LOCAL_PROFILE and E2E_USE_LOCAL_RUNTIME enabled.'
    )
  })

  test('renders the Lit wizard sections and schedule actions', async ({ page }) => {
    const resourceUrl = await createSchedule(page)
    try {
      await expect(page.locator('h2.schedule-pane__wizard-title')).toHaveText('Schedule an Event')
      const wizard = page.locator('solid-panes-schedule-navbar')
      await expect(wizard).toBeVisible()
      await expect(wizard.getByRole('tab')).toHaveCount(3)
      await expect(wizard.getByRole('tab', { name: 'Event details' })).toHaveAttribute('aria-selected', 'true')

      const sections = page.locator('solid-panes-schedule-section')
      await expect(sections).toHaveCount(3)
      const labels = ['Event details', 'Time proposals', 'Invitees']
      for (const activeIndex of [0, 1, 2, 0]) {
        await wizard.getByRole('tab', { name: labels[activeIndex], exact: true }).click()
        await sections.nth(activeIndex).locator('input, textarea').last().scrollIntoViewIfNeeded()
        await expect(page.locator('solid-panes-schedule-section[active]')).toHaveCount(1)
        for (let index = 0; index < labels.length; index++) {
          if (index === activeIndex) {
            await expect(sections.nth(index)).toBeVisible()
            await expect(sections.nth(index).getByRole('heading', { level: 3 })).toHaveText(labels[index])
          } else {
            await expect(sections.nth(index)).toBeHidden()
            await expect(sections.nth(index)).toHaveJSProperty('offsetHeight', 0)
          }
        }
        if (activeIndex === 1) {
          await expect(sections.nth(1).getByRole('button', { name: 'Add more time proposals' })).toBeVisible()
        } else if (activeIndex === 2) {
          await expect(sections.nth(2).getByRole('button', { name: 'Add more invitees' })).toBeVisible()
        }
      }
    } finally {
      await removeSchedule(page, resourceUrl)
    }
  })

  test('switches duration and proposal controls when All Day changes', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    const resourceUrl = await createSchedule(page)
    try {
      const details = page.locator('solid-panes-schedule-details')
      const title = details.locator('.summary input')
      await title.fill('Schedule details persistence')
      await title.press('Tab')
      await expect.poll(async () => (
        await authenticatedRequest(page, new URL('details.ttl', resourceUrl).toString())
      ).text).toContain('Schedule details persistence')

      const authors = details.getByRole('textbox', { name: 'Author name', exact: true })
      await expect(authors).toHaveCount(1)
      await details.getByRole('button', { name: 'Add more authors', exact: true }).click()
      await expect(authors).toHaveCount(2)

      const authorRows = details.locator('.author-fields .hoverControl')
      await expect(authorRows).toHaveCount(2)
      for (const row of await authorRows.all()) {
        const layout = await row.evaluate(element => {
          const name = element.querySelector<HTMLElement>('input[aria-label="Author name"]')
          const email = element.querySelector<HTMLElement>('input[aria-label="Author email"]')
          const remove = element.querySelector<HTMLElement>('[data-testid="deleteButtonWithCheck"]')
          if (!name || !email || !remove) throw new Error('Author row is missing its controls')
          const number = getComputedStyle(element, '::before')
          return {
            display: getComputedStyle(element).display,
            number: number.content,
            fieldNumber: getComputedStyle(name.parentElement!.parentElement!, '::before').content,
            name: name.getBoundingClientRect().toJSON(),
            email: email.getBoundingClientRect().toJSON(),
            remove: remove.getBoundingClientRect().toJSON()
          }
        })
        expect(layout.display).toBe('grid')
        expect(layout.number).toContain('counter(schedule-author)')
        expect(layout.fieldNumber).toBe('none')
        expect(Math.abs(layout.name.y - layout.email.y)).toBeLessThan(2)
        expect(layout.email.x).toBeGreaterThan(layout.name.x + layout.name.width - 1)
        expect(layout.remove.x).toBeGreaterThan(layout.email.x + layout.email.width - 1)
        expect(Math.abs(
          layout.remove.y + layout.remove.height / 2 - (layout.name.y + layout.name.height / 2)
        )).toBeLessThan(2)
      }

      await page.setViewportSize({ width: 600, height: 900 })
      const mobileLayout = await authorRows.first().evaluate(element => {
        const name = element.querySelector<HTMLElement>('input[aria-label="Author name"]')
        const email = element.querySelector<HTMLElement>('input[aria-label="Author email"]')
        if (!name || !email) throw new Error('Author row is missing its fields')
        return { name: name.getBoundingClientRect().toJSON(), email: email.getBoundingClientRect().toJSON() }
      })
      expect(Math.abs(mobileLayout.name.x - mobileLayout.email.x)).toBeLessThan(2)
      expect(mobileLayout.email.y).toBeGreaterThan(mobileLayout.name.y)
      await page.setViewportSize({ width: 1280, height: 900 })

      const toggle = page.locator('button.schedule-pane__all-day-toggle')
      await expect(toggle).toBeVisible()
      if (await toggle.getAttribute('aria-pressed') !== 'true') {
        await toggle.click()
        await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      }
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText('How many days?', { exact: true })).toBeVisible()
      await expect(page.getByText('Duration (mins)', { exact: true })).toHaveCount(0)

      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')
      await expect(page.getByText('Duration (mins)', { exact: true })).toBeVisible()
      await expect(page.getByText('How many days?', { exact: true })).toHaveCount(0)
      await expect(title).toHaveValue('Schedule details persistence')
      await expect(authors).toHaveCount(2)

      const wizard = page.locator('solid-panes-schedule-navbar')
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      const proposals = page.locator('solid-panes-schedule-time-proposals')
      const proposalInputs = proposals.locator('input[type="datetime-local"], input[type="datetime"]')
      const addProposal = page.getByRole('button', { name: 'Add more time proposals' })
      await expect(proposalInputs).toHaveCount(2)
      await expect(proposals.locator('img[src*="noun_19460_green"]').locator('..')).toBeHidden()
      await addProposal.click()
      await expect(proposalInputs).toHaveCount(3)

      await wizard.getByRole('tab', { name: 'Event details' }).click()
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText('How many days?', { exact: true })).toBeVisible()
      await expect(page.getByText('Duration (mins)', { exact: true })).toHaveCount(0)
      await expect(title).toHaveValue('Schedule details persistence')
      await expect(authors).toHaveCount(2)
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      const dateInputs = proposals.locator('input[type="date"]')
      await expect(dateInputs).toHaveCount(3)
      await expect(proposals.locator('img[src*="noun_19460_green"]').locator('..')).toBeHidden()
      await addProposal.click()
      await expect(dateInputs).toHaveCount(4)
    } finally {
      await removeSchedule(page, resourceUrl)
    }
  })

  test('saves availability, refreshes results and supports repeated editing', async ({ page }) => {
    const resourceUrl = await createSchedule(page)
    try {
      const details = page.locator('solid-panes-schedule-details')
      const title = details.locator('.summary input')
      await title.fill('Schedule results regression')
      await title.press('Tab')
      await expect.poll(async () => (
        await authenticatedRequest(page, new URL('details.ttl', resourceUrl).toString())
      ).text).toContain('Schedule results regression')

      const toggle = details.getByRole('button', { name: 'All Day', exact: true })
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      const detailsUrl = new URL('details.ttl', resourceUrl).toString()
      await page.route(detailsUrl, async route => {
        if (route.request().method() === 'PATCH') {
          await route.fulfill({ status: 500, body: 'Intentional E2E save failure' })
        } else {
          await route.continue()
        }
      })
      await toggle.click()
      await expect(page.locator('solid-ui-error-state')).toBeVisible()
      await expect(toggle).toBeEnabled()
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      await expect(details.getByText('How many days?', { exact: true })).toBeVisible()
      await page.unroute(detailsUrl)

      const wizard = page.locator('solid-panes-schedule-navbar')
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      const dates = page.locator('solid-panes-schedule-time-proposals input[type="date"]')
      for (const [index, date] of ['2026-12-12', '2026-12-14'].entries()) {
        await dates.nth(index).fill(date)
        await dates.nth(index).press('Tab')
        await expect(dates.nth(index)).toBeEnabled()
      }
      await wizard.getByRole('tab', { name: 'Invitees' }).click()
      const email = page.locator('solid-panes-schedule-invitees input').first()
      await email.fill('guest@example.test')
      await email.press('Tab')
      await expect.poll(async () => (
        await authenticatedRequest(page, detailsUrl)
      ).text).toContain('guest@example.test')
      await expect(page.locator('.schedule-pane input:disabled, .schedule-pane select:disabled, .schedule-pane textarea:disabled')).toHaveCount(0)
      await page.getByRole('button', { name: 'Go to poll', exact: true }).click()

      const poll = page.locator('solid-panes-schedule-poll-results')
      await expect(poll.locator('.matrix select')).toHaveCount(2)
      const selectors = poll.locator('.matrix select')
      await expect(selectors.first()).toHaveValue('Select availability')
      await selectors.first().selectOption({ label: 'Yes' })
      const resultsUrl = new URL('results.ttl', resourceUrl).toString()
      await expect.poll(async () => (
        await authenticatedRequest(page, resultsUrl)
      ).text).toContain('Yes')
      const refresh = poll.getByRole('button', { name: 'Refresh responses' })
      await refresh.click()
      await expect(refresh).toBeEnabled()
      await expect(selectors.first().locator('option:checked')).toHaveText('Yes')

      for (let cycle = 0; cycle < 2; cycle++) {
        const position = await poll.evaluate(element => {
          const content = element.querySelector('.schedule-poll-results__content')
          const actions = element.querySelector('.schedule-poll-results__actions')
          if (!content || !actions) throw new Error('Poll content or actions missing')
          return {
            contentBottom: content.getBoundingClientRect().bottom,
            actionsTop: actions.getBoundingClientRect().top
          }
        })
        expect(position.actionsTop).toBeGreaterThanOrEqual(position.contentBottom)
        await poll.getByRole('button', { name: 'Edit poll' }).click()
        await wizard.getByRole('tab', { name: 'Invitees' }).click()
        await page.getByRole('button', { name: 'Go to poll', exact: true }).click()
        await expect(poll.locator('.matrix')).toHaveCount(1)
        await expect(poll.getByRole('button', { name: 'Refresh responses' })).toHaveCount(1)
        await expect(poll.locator('.matrix select').first().locator('option:checked')).toHaveText('Yes')
      }
    } finally {
      await removeSchedule(page, resourceUrl)
    }
  })
})
