import { expect, test as baseTest } from '../../fixtures/test.js'
import type { Locator, Page } from '@playwright/test'
import { Parser, Store } from 'n3'
import { authenticateProfileOwner, authenticateSolidUser } from '../../fixtures/authenticate-owner.js'
import { getLocalRuntime } from '../../fixtures/local-runtime.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'
import { hasConfiguredViewerUser } from '../../fixtures/test-users.js'

const test = baseTest.extend({})

async function saveField (page: Page, field: Locator, value: string) {
  const saved = page.waitForResponse(response =>
    response.request().method() === 'PATCH' &&
    response.url().endsWith('/details.ttl')
  )
  await field.fill(value)
  await field.press('Tab')
  const response = await saved
  expect(response.ok(), `Saving ${value} failed: HTTP ${response.status()}`).toBe(true)
  await expect(field).toBeEnabled()
}

async function authenticatedRequest (page: Page, url: string, method = 'GET', body?: string) {
  return page.evaluate(async ({ url, method, body }) => {
    const session = (window as typeof window & {
      SolidLogic?: { authSession?: { fetch?: typeof fetch, authFetch?: typeof fetch } }
    }).SolidLogic?.authSession
    const authenticatedFetch = session?.authFetch ?? session?.fetch
    if (!authenticatedFetch) throw new Error('No authenticated Solid session.')
    const response = await authenticatedFetch.call(session, url, {
      method,
      headers: body
        ? { 'content-type': 'application/sparql-update' }
        : method === 'GET' ? { accept: 'text/turtle, */*;q=0.5' } : undefined,
      body
    })
    return {
      status: response.status,
      text: method === 'GET' ? await response.text() : '',
      link: response.headers.get('link') || ''
    }
  }, { url, method, body })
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
  const creationFinished = page.waitForResponse(response =>
    response.request().method() === 'PUT' &&
    response.url().endsWith(`/${name}/details.ttl.acl`)
  )
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  const aclResponse = await creationFinished
  expect(aclResponse.ok(), 'Schedule creation must finish writing its details ACL').toBe(true)
  await aclResponse.finished()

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
  await expect(page.getByRole('heading', { name: 'Event details', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Invite people to respond', exact: true })).toBeVisible()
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

  test('keeps comment compact and shows one visible delete confirmation', async ({ page }) => {
    const resourceUrl = await createSchedule(page)
    try {
      const details = page.locator('solid-panes-schedule-details')
      const share = page.locator('solid-panes-schedule-share')
      await expect(share.getByRole('button', { name: 'Copy link' })).toBeDisabled()
      await expect(share).toContainText('Complete setup and preview the poll before sharing.')
      const detailsStyle = await details.evaluate(element => {
        const label = element.shadowRoot?.querySelector('.location .formFieldName')
        const input = element.shadowRoot?.querySelector('.location input')
        if (!label || !input) throw new Error('Location controls are missing')
        const labelStyle = getComputedStyle(label)
        const inputStyle = getComputedStyle(input)
        return {
          labelColor: labelStyle.color,
          labelSize: labelStyle.fontSize,
          inputColor: inputStyle.color,
          inputSize: inputStyle.fontSize,
          inputPadding: inputStyle.padding,
          inputRadius: inputStyle.borderRadius
        }
      })
      for (const width of [1280, 600]) {
        await page.setViewportSize({ width, height: 900 })
        const layout = await details.locator('.comment').evaluate(element => {
          const label = element.querySelector('a')
          const field = element.querySelector('textarea')
          const count = element.querySelector('.comment-count')
          if (!label || !field || !count) throw new Error('Comment controls are missing')
          const labelBox = label.getBoundingClientRect()
          const fieldBox = field.getBoundingClientRect()
          const countBox = count.getBoundingClientRect()
          return {
            labelBottom: labelBox.bottom,
            fieldTop: fieldBox.top,
            fieldBottom: fieldBox.bottom,
            countTop: countBox.top
          }
        })
        expect(layout.fieldTop - layout.labelBottom).toBeLessThan(16)
        expect(layout.countTop - layout.fieldBottom).toBeLessThan(24)
        const fields = await details.evaluate(element => {
          return ['summary', 'location', 'duration', 'comment'].map(name => {
            const field = element.shadowRoot?.querySelector(`.${name}`)
            const label = field?.querySelector('.formFieldName, a')
            const input = field?.querySelector('input, textarea')
            if (!label || !input) throw new Error(`${name} controls are missing`)
            return {
              label: label.getBoundingClientRect().x,
              input: input.getBoundingClientRect().x
            }
          })
        })
        for (const field of fields) {
          expect(Math.abs(field.label - field.input)).toBeLessThan(2)
        }
        expect(Math.abs(fields[0].input - fields[2].input)).toBeLessThan(2)
        expect(Math.abs(fields[0].input - fields[3].input)).toBeLessThan(2)
      }

      const authorLabels = details.locator('.author-fields .schedule-pane__author-labels span')
      await expect(authorLabels).toHaveText(['Name', 'Email'])
      const authorLabelAlignment = await details.evaluate(element => {
        const labels = element.shadowRoot?.querySelectorAll('.schedule-pane__author-labels span')
        const inputs = element.shadowRoot?.querySelectorAll('.author-fields input')
        if (!labels || labels.length < 2 || !inputs || inputs.length < 2) {
          throw new Error('Author labels or inputs are missing')
        }
        return [
          Math.abs(labels[0].getBoundingClientRect().x - inputs[0].getBoundingClientRect().x),
          Math.abs(labels[1].getBoundingClientRect().x - inputs[1].getBoundingClientRect().x)
        ]
      })
      expect(authorLabelAlignment[0]).toBeLessThan(2)
      expect(authorLabelAlignment[1]).toBeLessThan(2)

      const wizard = page.locator('solid-panes-schedule-navbar')
      let proposalDeleteSize: { width: number, height: number } | undefined
      let authorDeleteSize: { width: number, height: number } | undefined
      for (const [section, selector] of [
        ['Event details', 'solid-panes-schedule-details .author-fields'],
        ['Time proposals', 'solid-panes-schedule-time-proposals'],
        ['Invitees', 'solid-panes-schedule-invitees']
      ]) {
        await wizard.getByRole('tab', { name: section, exact: true }).click()
        await expect(page.getByRole('button', { name: 'Email invitations' })).toHaveCount(0)
        if (section !== 'Event details') await expect(share).toBeHidden()
        const form = page.locator(selector)
        const remove = form.getByTestId('deleteButtonWithCheck').first()
        await expect(remove).toBeVisible()
        await remove.hover()
        if (section === 'Time proposals') {
          const box = await remove.boundingBox()
          if (!box) throw new Error('Time proposal delete control is missing')
          proposalDeleteSize = { width: box.width, height: box.height }
        }
        if (section === 'Event details') {
          const box = await remove.boundingBox()
          if (!box) throw new Error('Author delete control is missing')
          authorDeleteSize = { width: box.width, height: box.height }
        }
        if (section === 'Time proposals' || section === 'Invitees') {
          const layout = await remove.locator('..').evaluate(row => {
            const label = row.querySelector('.formFieldName')
            const input = row.querySelector('input')
            if (!input) throw new Error('Schedule fields are missing')
            return {
              input: input.getBoundingClientRect().toJSON(),
              row: row.getBoundingClientRect().toJSON(),
              style: {
                labelColor: label ? getComputedStyle(label).color : undefined,
                labelSize: label ? getComputedStyle(label).fontSize : undefined,
                inputColor: getComputedStyle(input).color,
                inputSize: getComputedStyle(input).fontSize,
                inputPadding: getComputedStyle(input).padding,
                inputRadius: getComputedStyle(input).borderRadius
              }
            }
          })
          expect(
            layout.input.width,
            `${section} input width ${layout.input.width} is not wider than half of row ${layout.row.width}`
          ).toBeGreaterThan(layout.row.width / 2)
          expect(layout.style.inputColor).toBe(detailsStyle.inputColor)
          expect(layout.style.inputSize).toBe(detailsStyle.inputSize)
          expect(layout.style.inputPadding).toBe(detailsStyle.inputPadding)
          expect(layout.style.inputRadius).toBe(detailsStyle.inputRadius)
        }
        await remove.click()
        const cancel = form.getByRole('button', { name: 'Cancel', exact: true }).last()
        await expect(cancel).toBeVisible()
        const box = await cancel.boundingBox()
        const viewport = page.viewportSize()
        if (!box || !viewport) throw new Error('Confirmation geometry is unavailable')
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.y).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
        await expect(page.locator('solid-panes-resource-action-dialog')).toHaveCount(0)
        await cancel.click()
        await expect(cancel).toHaveCount(0)
        if (section === 'Invitees') {
          const icon = await remove.evaluate(element => ({
            width: parseFloat(getComputedStyle(element).width),
            height: parseFloat(getComputedStyle(element).height),
            box: element.getBoundingClientRect().toJSON()
          }))
          const hitAreaBox = await remove.boundingBox()
          if (!hitAreaBox) throw new Error('Invitee delete hit area is missing')
          expect(icon.width).toBe(18)
          expect(icon.height).toBe(18)
          expect(hitAreaBox.width).toBe(42)
          expect(hitAreaBox.height).toBe(42)

          await form.locator('input').first().fill('guest@example.test')
          await form.locator('input').first().press('Tab')
          await page.getByRole('button', { name: 'Add more invitees' }).click()
          const rows = form.locator('.hoverControl')
          await expect(rows).toHaveCount(2)
          for (const row of await rows.all()) {
            const marker = await row.evaluate(element => {
              const style = getComputedStyle(element, '::before')
              return {
                content: style.content,
                width: style.width,
                increment: getComputedStyle(element).counterIncrement,
                column: style.gridColumnStart
              }
            })
            expect(marker.content).toBe('counter(schedule-invitee)')
            expect(marker.increment).toContain('schedule-invitee')
            expect(marker.width).toBe('32px')
            expect(marker.column).toBe('1')
          }
        }
      }
      expect(proposalDeleteSize?.width).toBe(42)
      expect(proposalDeleteSize?.height).toBe(42)
      expect(authorDeleteSize?.width).toBe(42)
      expect(authorDeleteSize?.height).toBe(42)
    } finally {
      await removeSchedule(page, resourceUrl)
    }
  })

  test('shares a ready poll with a selectable fallback and email draft', async ({ page }) => {
    const resourceUrl = await createSchedule(page)
    try {
      const title = page.locator('solid-panes-schedule-details .summary input')
      await title.fill('Schedule sharing')
      await title.press('Tab')
      const wizard = page.locator('solid-panes-schedule-navbar')
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      const dates = page.locator('solid-panes-schedule-time-proposals input[type="date"]')
      for (const [index, date] of ['2026-12-12', '2026-12-14'].entries()) {
        await saveField(page, dates.nth(index), date)
      }
      await wizard.getByRole('tab', { name: 'Invitees' }).click()
      const email = page.locator('solid-panes-schedule-invitees input').first()
      await email.fill('guest@example.test')
      await email.press('Tab')
      await expect(email).toBeEnabled()
      const detailsUrl = new URL('details.ttl', resourceUrl).toString()
      await expect.poll(async () => (
        await authenticatedRequest(page, detailsUrl)
      ).text).toContain('guest@example.test')
      await wizard.getByRole('tab', { name: 'Event details' }).click()
      const preview = page.getByRole('button', { name: 'Preview poll' })
      await expect(preview).toBeEnabled({ timeout: 15_000 })
      await preview.click()
      const share = page.locator('solid-panes-schedule-poll-results solid-panes-schedule-share')
      const pollUrl = new URL('details.ttl#event', resourceUrl).toString()
      await expect(share.getByRole('link', { name: 'Schedule sharing' })).toHaveAttribute('href', pollUrl)
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              (window as typeof window & { copiedPoll?: string }).copiedPoll = text
            }
          }
        })

      })
      await share.getByRole('button', { name: 'Copy link' }).click()
      await expect(share).toContainText('Poll link copied.')
      expect(await page.evaluate(() => (window as typeof window & { copiedPoll?: string }).copiedPoll)).toBe(pollUrl)
      await expect(
        share.locator('solid-ui-button').filter({ hasText: 'Email invitees' })
      ).toHaveAttribute('variant', 'primary')
      await share.getByRole('button', { name: 'Email invitees' }).click()
      const dialog = share.getByRole('dialog', { name: 'Share poll' })
      await expect(dialog).toBeVisible()
      await expect(share.getByText('Recipients (visible in To):')).toBeVisible()
      await expect(share.getByRole('textbox', { name: 'Invitation text' })).toContainText(pollUrl)
      const emailButton = share.getByRole('button', { name: 'Open email app' })
      await expect(
        share.locator('solid-ui-button').filter({ hasText: 'Open email app' })
      ).toHaveAttribute('variant', 'primary')
      await expect(emailButton).toBeVisible()
      await expect(
        share.locator('solid-ui-button').filter({ hasText: 'Copy invitation text' })
      ).toHaveAttribute('variant', 'secondary')
      await share.getByRole('button', { name: 'Close share options' }).click()
      await expect(dialog).toHaveCount(0)
      await share.getByRole('button', { name: 'Email invitees' }).click()
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(share.getByRole('button', { name: 'Email invitees' })).toBeFocused()
      await page.goto(pollUrl, { waitUntil: 'domcontentloaded' })
      const responseMatrix = page.locator('solid-panes-schedule-poll-results .schedule-poll-results__response-matrix')
      await expect(responseMatrix).toBeVisible()
      await expect(responseMatrix).toContainText('guest@example.test')
      for (const personName of await responseMatrix.locator('.schedule-poll-results__person-name').allTextContents()) {
        expect(personName).not.toContain('id')
      }
    } finally {
      await removeSchedule(page, resourceUrl)
    }
  })

  test('consolidates invitees by email in the poll people matrix', async ({ page }) => {
    const resourceUrl = await createSchedule(page)
    try {
      const runtime = getLocalRuntime()
      const profileUpdate = await authenticatedRequest(page, runtime.profileUrl, 'PATCH',
        `INSERT DATA { <${runtime.webId}> <http://xmlns.com/foaf/0.1/mbox> <mailto:${runtime.email}> . }`)
      expect(profileUpdate.status).toBe(205)
      await page.goto(new URL('details.ttl#event', resourceUrl).toString(), { waitUntil: 'domcontentloaded' })
      await expect(page.locator('solid-panes-schedule-header')).toBeVisible()
      await saveField(page, page.locator('solid-panes-schedule-details .summary input'), 'Consolidated poll people')
      const wizard = page.locator('solid-panes-schedule-navbar')
      await wizard.getByRole('tab', { name: 'Time proposals', exact: true }).click()
      const dates = page.locator('solid-panes-schedule-time-proposals input[type="date"]')
      for (const [index, date] of ['2026-12-12', '2026-12-14'].entries()) {
        await saveField(page, dates.nth(index), date)
      }
      await wizard.getByRole('tab', { name: 'Invitees', exact: true }).click()
      const invitees = page.locator('solid-panes-schedule-invitees')
      const inputs = invitees.locator('input')
      const inviteeEmails = [runtime.email, 'first-guest@example.test', 'second-guest@example.test']

      for (const [index, email] of inviteeEmails.entries()) {
        if (index > 0) {
          await page.getByRole('button', { name: 'Add more invitees', exact: true }).click()
        }
        await saveField(page, inputs.nth(index), email)
      }
      await expect(inputs).toHaveCount(inviteeEmails.length)

      await wizard.getByRole('tab', { name: 'Event details', exact: true }).click()
      await page.getByRole('button', { name: 'Preview poll', exact: true }).click()
      const poll = page.locator('solid-panes-schedule-poll-results')
      const matrix = poll.locator('.schedule-poll-results__response-matrix')
      await expect(matrix).toBeVisible()

      const people = matrix.locator('.schedule-poll-results__person')
      await expect(people).toHaveCount(3)
      for (const email of inviteeEmails.slice(1)) {
        await expect(matrix.locator('.schedule-poll-results__person-name').getByText(email, { exact: true })).toBeVisible()
      }
      for (const personName of await matrix.locator('.schedule-poll-results__person-name').allTextContents()) {
        expect(personName).not.toMatch(/^id\d+$/)
      }
      await expect(people.filter({ hasText: runtime.email })).toHaveCount(1)

      const refresh = poll.getByRole('button', { name: 'Refresh responses', exact: true })
      await refresh.click()
      await expect(refresh).toBeEnabled()
      await expect(people).toHaveCount(3)
      await expect(people.filter({ hasText: runtime.email })).toHaveCount(1)
    } finally {
      await removeSchedule(page, resourceUrl)
    }
  })

  test('enforces Schedule ACLs for owner, viewer, and unauthorized writes', async ({ page, browser, viewer }) => {
    test.skip(!hasConfiguredViewerUser(), 'The local runtime does not have a disposable viewer account.')
    const runtime = getLocalRuntime()
    const resourceUrl = await createSchedule(page)
    const viewerPage = await browser.newPage()
    try {
      const title = page.locator('solid-panes-schedule-details .summary input')
      await title.fill('Schedule ACL coverage')
      await title.press('Tab')
      const wizard = page.locator('solid-panes-schedule-navbar')
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      const dates = page.locator('solid-panes-schedule-time-proposals input[type="date"]')
      for (const [index, date] of ['2026-12-12', '2026-12-14'].entries()) {
        await saveField(page, dates.nth(index), date)
      }
      await wizard.getByRole('tab', { name: 'Invitees' }).click()
      const invitee = page.locator('solid-panes-schedule-invitees input').first()
      await invitee.fill(viewer.username || '')
      await invitee.press('Tab')
      const detailsUrl = new URL('details.ttl', resourceUrl).toString()
      const resultsUrl = new URL('results.ttl', resourceUrl).toString()
      await expect.poll(async () => (await authenticatedRequest(page, detailsUrl)).text)
        .toContain(viewer.username || '')

      const detailsResponse = await authenticatedRequest(page, detailsUrl)
      const resultsResponse = await authenticatedRequest(page, resultsUrl)
      const aclUrl = (response: { link: string }, documentUrl: string) => {
        const match = response.link.match(/<([^>]+)>[^,]*rel="?acl"?/i)
        if (!match) throw new Error(`No ACL link returned for ${documentUrl}: ${response.link}`)
        return new URL(match[1], documentUrl).toString()
      }
      const detailsAclUrl = aclUrl(detailsResponse, detailsUrl)
      const resultsAclUrl = aclUrl(resultsResponse, resultsUrl)
      await expect.poll(async () => (await authenticatedRequest(page, detailsAclUrl)).status, {
        timeout: 30_000,
        message: `ACL document was not readable: ${detailsAclUrl}`
      }).toBe(200)
      await expect.poll(async () => (await authenticatedRequest(page, resultsAclUrl)).status, {
        timeout: 30_000,
        message: `ACL document was not readable: ${resultsAclUrl}`
      }).toBe(200)
      const detailsAcl = await authenticatedRequest(page, detailsAclUrl)
      const resultsAcl = await authenticatedRequest(page, resultsAclUrl)
      for (const [aclText, aclDocument, resource, publicModes] of [
        [detailsAcl.text, detailsAclUrl, detailsUrl, ['Read']],
        [resultsAcl.text, resultsAclUrl, resultsUrl, ['Read', 'Write']]
      ] as const) {
        const acl = new Store(new Parser({ baseIRI: aclDocument }).parse(aclText))
        const ns = 'http://www.w3.org/ns/auth/acl#'
        const ownerGrants = acl.getSubjects(`${ns}agent`, runtime.webId, null)
        expect(ownerGrants).toHaveLength(1)
        expect(acl.countQuads(ownerGrants[0], `${ns}accessTo`, resource, null)).toBe(1)
        for (const mode of ['Read', 'Write', 'Control']) {
          expect(acl.countQuads(ownerGrants[0], `${ns}mode`, `${ns}${mode}`, null)).toBe(1)
        }
        const publicGrants = acl.getSubjects(`${ns}agentClass`, 'http://xmlns.com/foaf/0.1/Agent', null)
        expect(publicGrants).toHaveLength(1)
        expect(acl.getObjects(publicGrants[0], `${ns}mode`, null).map(mode => mode.value).sort())
          .toEqual(publicModes.map(mode => `${ns}${mode}`).sort())
      }

      await page.getByRole('button', { name: 'Preview poll', exact: true }).click()
      await expect(page.locator('solid-panes-schedule-poll-results .matrix')).toBeVisible()
      await authenticateSolidUser(viewerPage, viewer)
      await expect.poll(async () => (await authenticatedRequest(viewerPage, detailsUrl)).status).toBe(200)
      await expect.poll(async () => (await authenticatedRequest(viewerPage, resultsUrl)).status).toBe(200)
      const unauthorizedDetailsWrite = await authenticatedRequest(
        viewerPage,
        detailsUrl,
        'PATCH',
        'INSERT DATA { <urn:unauthorized> <urn:attempt> <urn:write> . }'
      )
      expect([401, 403]).toContain(unauthorizedDetailsWrite.status)

      await viewerPage.goto(`${detailsUrl}#event`, { waitUntil: 'domcontentloaded' })
      const matrix = viewerPage.locator('solid-panes-schedule-poll-results .matrix solid-ui-combobox').first()
      await expect(matrix).toBeVisible({ timeout: 30_000 })
      await matrix.getByRole('combobox').click()
      await matrix.getByRole('option', { name: 'Yes', exact: true }).click()
      const viewerAvailability = async () => {
        const response = await authenticatedRequest(viewerPage, resultsUrl)
        expect(response.status).toBe(200)
        const results = new Store(new Parser({ baseIRI: resultsUrl }).parse(response.text))
        const responses = results.getSubjects('http://purl.org/dc/elements/1.1/author', viewer.webId, null)
        expect(responses).toHaveLength(1)
        return results.getObjects(responses[0], 'http://www.w3.org/ns/pim/schedule#cell', null)
          .flatMap(cell => results.getObjects(cell, 'http://www.w3.org/ns/pim/schedule#availabilty', null))
          .map(value => value.value)
      }
      await expect.poll(viewerAvailability).toEqual(['http://www.w3.org/ns/pim/schedule#Yes'])
      await viewerPage.getByRole('button', { name: 'Refresh responses' }).click()
      await expect(matrix.getByRole('combobox')).toHaveValue('Yes')
      await matrix.getByRole('combobox').click()
      await matrix.getByRole('option', { name: 'No', exact: true }).click()
      await expect.poll(viewerAvailability).toEqual(['http://www.w3.org/ns/pim/schedule#No'])
    } finally {
      await viewerPage.close()
      await removeSchedule(page, resourceUrl)
    }
  })

  test('renders the Lit wizard sections and schedule actions', async ({ page }) => {
    const resourceUrl = await createSchedule(page)
    try {
      await expect(
        page.locator('solid-panes-schedule-header').locator('h2')
      ).toHaveText('Schedule an Event')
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

  test('opens the new Scheduler destination picker in one dialog', async ({ page }) => {
    const resourceUrl = await createSchedule(page)
    let mintedResourceUrl: string | undefined
    try {
      const title = page.locator('solid-panes-schedule-details .summary input')
      await title.fill('Schedule new instance action')
      await title.press('Tab')

      const wizard = page.locator('solid-panes-schedule-navbar')
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      const dates = page.locator('solid-panes-schedule-time-proposals input[type="date"]')
      for (const [index, date] of ['2026-12-12', '2026-12-14'].entries()) {
        await saveField(page, dates.nth(index), date)
      }

      await wizard.getByRole('tab', { name: 'Invitees' }).click()
      const email = page.locator('solid-panes-schedule-invitees input').first()
      await email.fill('guest@example.test')
      await email.press('Tab')
      await expect(email).toBeEnabled()
      await expect.poll(async () => (
        await authenticatedRequest(page, new URL('details.ttl', resourceUrl).toString())
      ).text).toContain('guest@example.test')

      await wizard.getByRole('tab', { name: 'Event details' }).click()
      const preview = page.getByRole('button', { name: 'Preview poll' })
      await expect(preview).toBeEnabled({ timeout: 15_000 })
      await preview.click()

      const results = page.locator('solid-panes-schedule-poll-results')
      const newScheduler = results.locator('solid-ui-button').filter({ hasText: 'Make new Scheduler' })
      await expect(newScheduler).toHaveAttribute('variant', 'primary')
      await newScheduler.click()

      const dialogHost = page.locator('solid-ui-dialog[title="Make new Scheduler"]')
      const dialog = dialogHost.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await expect(dialogHost.locator('solid-ui-dialog-header h2')).toHaveText('Make new Scheduler')
      const closeDialog = dialogHost.locator('solid-ui-button[aria-label="Close Make new Scheduler dialog"]')
      await expect(closeDialog).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Make new scheduler', exact: true })).toHaveCount(0)
      const baseField = dialogHost.locator('input[type="text"]')
      await expect(baseField).toBeVisible()
      await baseField.fill(getLocalRuntime().podUrl)
      await dialogHost.getByRole('button', { name: 'Start new scheduler at this URI', exact: true }).click()
      await expect(dialogHost).toHaveCount(0)
      const newSchedulerLink = page.getByRole('link', { name: 'new scheduler', exact: true })
      await expect(newSchedulerLink).toBeVisible({ timeout: 60_000 })
      const href = await newSchedulerLink.getAttribute('href')
      if (!href) throw new Error('The new Scheduler success link has no destination')
      mintedResourceUrl = new URL('.', new URL(href, page.url())).toString()
    } finally {
      if (mintedResourceUrl) {
        await removeSchedule(page, mintedResourceUrl)
      }
      await removeSchedule(page, resourceUrl)
    }
  })

  test('adds an invitee and keeps its delete control visible', async ({ page }) => {
    const resourceUrl = await createSchedule(page)
    try {
      const wizard = page.locator('solid-panes-schedule-navbar')
      await wizard.getByRole('tab', { name: 'Invitees', exact: true }).click()
      const invitees = page.locator('solid-panes-schedule-invitees')
      const rows = invitees.locator('.hoverControl')
      await expect(invitees.locator('.schedule-pane__invitees-label')).toHaveText('Email')
      await expect(invitees.locator('.hoverControl .formFieldName')).toBeHidden()
      const inviteeLabelBox = await invitees.locator('.schedule-pane__invitees-label').boundingBox()
      const inviteeInputBox = await rows.first().locator('input').boundingBox()
      if (!inviteeLabelBox || !inviteeInputBox) throw new Error('Invitee label or input geometry is unavailable')
      expect(Math.abs(inviteeLabelBox.x - inviteeInputBox.x)).toBeLessThan(2)
      await expect(rows).toHaveCount(1)
      await expect(rows.first().getByTestId('deleteButtonWithCheck')).toBeVisible()

      await page.getByRole('button', { name: 'Add more invitees', exact: true }).click()
      await expect(rows).toHaveCount(2)
      await expect(rows.nth(1).getByTestId('deleteButtonWithCheck')).toBeVisible()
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
      await expect(page.getByText('Duration in days', { exact: true })).toBeVisible()
      await expect(page.getByText('Duration (mins)', { exact: true })).toHaveCount(0)

      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')
      await expect(page.getByText('Duration in minutes', { exact: true })).toBeVisible()
      await expect(page.getByText('Duration in days', { exact: true })).toHaveCount(0)
      await expect(title).toHaveValue('Schedule details persistence')
      await expect(authors).toHaveCount(2)

      const wizard = page.locator('solid-panes-schedule-navbar')
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      const proposals = page.locator('solid-panes-schedule-time-proposals')
      await expect(proposals.locator('.schedule-pane__time-proposals-label')).toHaveText('Date and time')
      const proposalInputs = proposals.locator('input[type="datetime-local"], input[type="datetime"]')
      const timedLabels = proposals.locator('.schedule-pane__time-proposal .formFieldName')
      await expect(timedLabels).toHaveCount(2)
      for (const label of await timedLabels.all()) await expect(label).toBeHidden()
      const timedLabelBox = await proposals.locator('.schedule-pane__time-proposals-label').boundingBox()
      const timedInputBox = await proposalInputs.first().boundingBox()
      if (!timedLabelBox || !timedInputBox) throw new Error('Time proposal label or input geometry is unavailable')
      expect(Math.abs(timedLabelBox.x - timedInputBox.x)).toBeLessThan(2)
      const addProposal = page.getByRole('button', { name: 'Add more time proposals' })
      await expect(proposalInputs).toHaveCount(2)
      for (const [index, time] of ['2026-12-12T16:00', '2026-12-14T18:00'].entries()) {
        await saveField(page, proposalInputs.nth(index), time)
      }
      await expect(proposals.locator('img[src*="noun_19460_green"]').locator('..')).toBeHidden()
      await addProposal.click()
      await expect(proposalInputs).toHaveCount(3)
      const proposalRows = proposals.locator('.schedule-pane__time-proposal')
      await expect(proposalRows).toHaveCount(3)
      await expect(proposals.locator('.schedule-pane__time-proposals-form .schedule-pane__time-proposal')).toHaveCount(3)
      for (const row of await proposalRows.all()) {
        await expect(row).toHaveCSS('display', 'grid')
      }

      await wizard.getByRole('tab', { name: 'Event details' }).click()
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText('Duration in days', { exact: true })).toBeVisible()
      await expect(page.getByText('Duration (mins)', { exact: true })).toHaveCount(0)
      await expect(title).toHaveValue('Schedule details persistence')
      await expect(authors).toHaveCount(2)
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      const dateInputs = proposals.locator('input[type="date"]')
      await expect(proposals.locator('.schedule-pane__time-proposals-label')).toHaveText('Date')
      const dateLabels = proposals.locator('.schedule-pane__time-proposal .formFieldName')
      await expect(dateLabels).toHaveCount(3)
      for (const label of await dateLabels.all()) await expect(label).toBeHidden()
      await expect(dateInputs).toHaveCount(3)
      await expect(dateInputs.nth(0)).toHaveValue('2026-12-12')
      await expect(dateInputs.nth(1)).toHaveValue('2026-12-14')
      await expect(proposals.locator('img[src*="noun_19460_green"]').locator('..')).toBeHidden()
      await addProposal.click()
      await expect(dateInputs).toHaveCount(4)
      await expect(proposals.locator('.schedule-pane__time-proposal')).toHaveCount(4)

      await wizard.getByRole('tab', { name: 'Event details' }).click()
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      await expect(proposalInputs.nth(0)).toHaveValue('2026-12-12T00:00')
      await expect(proposalInputs.nth(1)).toHaveValue('2026-12-14T00:00')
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

      const toggle = details.getByRole('button', { name: 'All-day event', exact: true })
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
      await expect(details.getByText('Duration in days', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Close', exact: true }).click()
      await page.unroute(detailsUrl)

      const wizard = page.locator('solid-panes-schedule-navbar')
      await wizard.getByRole('tab', { name: 'Time proposals' }).click()
      const dates = page.locator('solid-panes-schedule-time-proposals input[type="date"]')
      for (const [index, date] of ['2026-12-12', '2026-12-14'].entries()) {
        await saveField(page, dates.nth(index), date)
      }
      await wizard.getByRole('tab', { name: 'Invitees' }).click()
      const email = page.locator('solid-panes-schedule-invitees input').first()
      await email.fill('guest@example.test')
      await email.press('Tab')
      await expect.poll(async () => (
        await authenticatedRequest(page, detailsUrl)
      ).text).toContain('guest@example.test')
      await expect(page.locator('.schedule-pane input:disabled, .schedule-pane select:disabled, .schedule-pane textarea:disabled')).toHaveCount(0)
      await page.getByRole('button', { name: 'Preview poll', exact: true }).click()

      const poll = page.locator('solid-panes-schedule-poll-results')
      const selectors = poll.locator('.matrix solid-ui-combobox')
      await expect(selectors).toHaveCount(2)
      await expect(selectors.first().getByRole('combobox')).toHaveAttribute('placeholder', 'Select your availability')
      await selectors.first().getByRole('combobox').click()
      await selectors.first().getByRole('option', { name: 'Yes', exact: true }).click()
      const resultsUrl = new URL('results.ttl', resourceUrl).toString()
      await expect.poll(async () => (
        await authenticatedRequest(page, resultsUrl)
      ).text).toContain('Yes')
      const refresh = poll.getByRole('button', { name: 'Refresh responses' })
      await refresh.click()
      await expect(refresh).toBeEnabled()
      await expect(selectors.first().getByRole('combobox')).toHaveValue('Yes')

      for (let cycle = 0; cycle < 2; cycle++) {
        const position = await poll.evaluate(element => {
          const content = element.shadowRoot?.querySelector('.schedule-poll-results__content')
          const actions = element.shadowRoot?.querySelector('.schedule-poll-results__actions')
          if (!content || !actions) throw new Error('Poll content or actions missing')
          return {
            contentTop: content.getBoundingClientRect().top,
            actionsBottom: actions.getBoundingClientRect().bottom
          }
        })
        expect(position.actionsBottom).toBeLessThanOrEqual(position.contentTop)
        await poll.getByRole('button', { name: 'Edit poll' }).click()
        await wizard.getByRole('tab', { name: 'Invitees' }).click()
        await page.getByRole('button', { name: 'Preview poll', exact: true }).click()
        await expect(poll.locator('.matrix')).toHaveCount(1)
        await expect(poll.getByRole('button', { name: 'Refresh responses' })).toHaveCount(1)
        await expect(selectors.first().getByRole('combobox')).toHaveValue('Yes')
      }
    } finally {
      await removeSchedule(page, resourceUrl)
    }
  })
})
