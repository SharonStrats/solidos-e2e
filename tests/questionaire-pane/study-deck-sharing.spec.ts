import { expect, test } from '../../fixtures/test.js'
import { loginOwnerFromPage } from '../../fixtures/authenticate-owner.js'
import { getLocalRuntime } from '../../fixtures/local-runtime.js'

const questionnaireBaseUrl = process.env.E2E_QUESTIONAIRE_BASE_URL || 'http://localhost:4200'
const recipientWebId = 'https://recipient.example/profile/card#me'
const recipientInbox = 'https://recipient.example/inbox/'

function turtleResponse (body: string, extraHeaders: Record<string, string> = {}) {
  return {
    status: 200,
    contentType: 'text/turtle',
    headers: {
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'Link',
      ...extraHeaders
    },
    body
  }
}

async function installStudyDeckFixture (page: import('@playwright/test').Page) {
  const runtime = getLocalRuntime()
  const storage = runtime.podUrl.endsWith('/') ? runtime.podUrl : `${runtime.podUrl}/`
  const deckContainer = `${storage}study-decks/e2e-sharing-fixture/`
  const deckUri = `${deckContainer}index.ttl`
  const aclUri = `${deckUri}.acl`
  const collectionUri = `${storage}study-decks/`
  const acl = `
    @prefix acl: <http://www.w3.org/ns/auth/acl#> .
    <#owner> a acl:Authorization ;
      acl:agent <${runtime.webId}> ;
      acl:accessTo <${deckUri}> ;
      acl:mode acl:Read, acl:Write, acl:Control .
  `
  let aclPatchCount = 0

  await page.route(collectionUri, async route => {
    if (route.request().method() !== 'GET') return await route.continue()
    await route.fulfill(turtleResponse(`
      @prefix ldp: <http://www.w3.org/ns/ldp#> .
      <> ldp:contains <${deckContainer}> .
    `))
  })
  await page.route(deckUri, async route => {
    const method = route.request().method()
    if (method === 'GET' || method === 'HEAD') {
      await route.fulfill(turtleResponse(`
        @prefix quiz: <https://sharonstrats.github.io/solidnext-vocab/vocab/quiz#> .
        <#deck> a quiz:StudyDeck ;
          quiz:name "Biology sharing fixture" ;
          quiz:studyCard <#card-one> .
        <#card-one> a quiz:StudyCard ;
          quiz:front "What do plants absorb?" ;
          quiz:back "Light" .
      `, { link: `<${aclUri}>; rel="acl"` }))
      return
    }
    await route.continue()
  })
  await page.route(aclUri, async route => {
    const method = route.request().method()
    if (method === 'GET') {
      await route.fulfill(turtleResponse(acl))
      return
    }
    if (method === 'PATCH' || method === 'PUT') {
      aclPatchCount += 1
      await route.fulfill({ status: 204 })
      return
    }
    await route.continue()
  })

  await page.route('https://recipient.example/profile/card*', async route => {
    await route.fulfill(turtleResponse(`
      @prefix ldp: <http://www.w3.org/ns/ldp#> .
      <${recipientWebId}> ldp:inbox <${recipientInbox}> .
    `))
  })

  return {
    deckUri,
    getAclPatchCount: () => aclPatchCount
  }
}

async function openShareDialog (page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Share Biology sharing fixture' }).click()
  await expect(page.getByRole('heading', { name: /Manage Access of/ })).toBeVisible()
  await page.locator('questionaire-access-control-add-access').getByRole('combobox').first().fill(recipientWebId)
  await page.getByRole('button', { name: 'Share', exact: true }).click()
}

test.describe('study-deck sharing and Pokémon reminders', () => {
  test.setTimeout(120_000)

  test.beforeEach(async () => {
    test.skip(
      process.env.E2E_RUN_QUESTIONAIRE_PANE !== 'true',
      'Set E2E_RUN_QUESTIONAIRE_PANE=true to run questionnaire-pane coverage.'
    )
  })

  test('shares a study deck, grants viewer access, and delivers an inbox notification', async ({ page }) => {
    const fixture = await installStudyDeckFixture(page)
    let notificationBody = ''
    await page.route(`${recipientInbox}**`, async route => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': new URL(questionnaireBaseUrl).origin,
            'access-control-allow-credentials': 'true',
            'access-control-allow-methods': 'POST, OPTIONS',
            'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? 'content-type'
          }
        })
        return
      }
      if (route.request().method() !== 'POST') return await route.continue()
      notificationBody = route.request().postData() ?? ''
      await route.fulfill({
        status: 201,
        headers: {
          'access-control-allow-origin': new URL(questionnaireBaseUrl).origin,
          'access-control-allow-credentials': 'true'
        }
      })
    })

    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'My quizzes', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Share Biology sharing fixture' })).toBeVisible({ timeout: 15_000 })

    await openShareDialog(page)
    await expect(page.getByRole('heading', { name: /Manage Access of/ })).toHaveCount(0)
    await expect.poll(() => fixture.getAclPatchCount()).toBeGreaterThan(0)
    await expect.poll(() => notificationBody).toContain(fixture.deckUri)
    expect(notificationBody).toContain('StudyDeckShare')
  })

  test('reports partial success when access is granted but inbox notification delivery fails', async ({ page }) => {
    const fixture = await installStudyDeckFixture(page)
    await page.route(`${recipientInbox}**`, async route => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': new URL(questionnaireBaseUrl).origin,
            'access-control-allow-credentials': 'true',
            'access-control-allow-methods': 'POST, OPTIONS',
            'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? 'content-type'
          }
        })
        return
      }
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 403,
          body: 'Inbox refused notification',
          headers: {
            'access-control-allow-origin': new URL(questionnaireBaseUrl).origin,
            'access-control-allow-credentials': 'true'
          }
        })
        return
      }
      await route.continue()
    })

    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'My quizzes', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Share Biology sharing fixture' })).toBeVisible({ timeout: 15_000 })

    await openShareDialog(page)
    await expect.poll(() => fixture.getAclPatchCount()).toBeGreaterThan(0)
    await expect(page.locator('.error')).toContainText(
      /access.{0,50}granted.*notification.{0,40}(failed|could not be delivered)/i
    )
    await expect(page.getByRole('heading', { name: /Manage Access of/ })).toBeVisible()
  })

  test('keeps a deferred Pokémon choice accessible from empty Home', async ({ page }) => {
    let progress = `
      @prefix quiz: <https://sharonstrats.github.io/solidnext-vocab/vocab/quiz#> .
      <#this> a quiz:QuizProgress ;
        quiz:totalPoints "5" ;
        quiz:pokemonId "1" ;
        quiz:pendingPokemonLevel "2" ;
        quiz:currentStreak "0" ;
        quiz:longestStreak "0" .
    `
    await page.route('**/Questionnaires/quiz-progress/index.ttl', async route => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'text/turtle',
          headers: { etag: '"1"' },
          body: progress
        })
        return
      }
      if (route.request().method() === 'PUT') {
        progress = route.request().postData() ?? ''
        await route.fulfill({ status: 201, headers: { etag: '"2"' } })
        return
      }
      await route.continue()
    })

    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    const levelHeading = page.getByRole('heading', { name: 'Level 2 unlocked!' })
    await expect(levelHeading).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Choose later' }).click()
    await expect(levelHeading).toHaveCount(0)
    await expect.poll(() => progress).toContain('deferredPokemonLevel "2"')
    await expect(page.getByRole('button', { name: /Choose your new Pokémon companion/ })).toBeVisible()
  })
})
