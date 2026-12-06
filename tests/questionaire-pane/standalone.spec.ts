import { test, expect } from '../../fixtures/test.js'
import { loginOwnerFromPage } from '../../fixtures/authenticate-owner.js'
import { getLocalRuntime } from '../../fixtures/local-runtime.js'
import type { Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const questionnaireBaseUrl = process.env.E2E_QUESTIONAIRE_BASE_URL || 'http://localhost:4200'

async function installStudyDeckPodMock (page: Page) {
  const containers = new Set<string>()
  const documents = new Map<string, string>()
  const writes: string[] = []

  await page.route('**/study-decks/**', async route => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url()).href
    const origin = request.headers().origin
    const corsHeaders: Record<string, string> = origin
      ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' }
      : { 'access-control-allow-origin': '*' }
    if (method === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          ...corsHeaders,
          'access-control-allow-methods': 'GET, PUT, OPTIONS',
          'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? 'content-type, if-none-match, link'
        }
      })
      return
    }
    if (method === 'GET') {
      if (containers.has(url)) {
        const children = [...containers, ...documents.keys()].filter(child => {
          if (!child.startsWith(url) || child === url) return false
          const suffix = child.slice(url.length).replace(/\/$/, '')
          return suffix.length > 0 && !suffix.includes('/')
        })
        const body = [
          '@prefix ldp: <http://www.w3.org/ns/ldp#> .',
          ...children.map(child => `<${url}> ldp:contains <${child}> .`)
        ].join('\n')
        await route.fulfill({ status: 200, contentType: 'text/turtle', headers: corsHeaders, body })
        return
      }
      const body = documents.get(url)
      if (body !== undefined) {
        await route.fulfill({ status: 200, contentType: 'text/turtle', headers: corsHeaders, body })
        return
      }
      await route.fulfill({ status: 404, headers: corsHeaders })
      return
    }
    if (method === 'PUT') {
      writes.push(url)
      if (containers.has(url) || documents.has(url)) {
        await route.fulfill({ status: 412, headers: corsHeaders })
        return
      }
      if (url.endsWith('/')) containers.add(url)
      else documents.set(url, request.postData() ?? '')
      await route.fulfill({ status: 201, headers: corsHeaders })
      return
    }
    await route.continue()
  })

  return { containers, documents, writes }
}

test.describe('questionnaire pane standalone flow', () => {
  test.beforeEach(async () => {
    test.skip(
      process.env.E2E_RUN_QUESTIONAIRE_PANE !== 'true',
      'Set E2E_RUN_QUESTIONAIRE_PANE=true to run questionnaire-pane coverage.'
    )
  })

  test('loads as an independent standalone application', async ({ page }) => {
    await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'domcontentloaded' })

    await expect(page).toHaveTitle('Questionnaire')
    await expect(page.locator('#app')).toBeVisible()
    await expect(page.locator('#PageHeader')).toHaveAttribute('aria-label', 'Solid account')
    await expect(page.locator('solid-ui-dialogs-root').first()).toBeAttached()
    await expect(page.locator('body')).not.toContainText('SolidOS dashboard')
  })

  test('shows a centered spinner while the standalone app loads', async ({ page }) => {
    let resumeMainModule!: () => void
    const mainModuleRequest = new Promise<void>(resolve => { resumeMainModule = resolve })
    await page.route('**/src/standalone/main.ts*', async route => {
      await mainModuleRequest
      await route.continue()
    })

    try {
      await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'commit' })
      const loading = page.locator('#app .page-loading')
      await expect(loading).toBeVisible()
      await expect(loading).toContainText('Getting your learning space ready…')
      await expect(page.locator('#app .page-loading-spinner')).toBeVisible()
      await expect(page.locator('#app')).toHaveCSS('display', 'grid')
    } finally {
      resumeMainModule()
    }
  })

  test('shows a useful unauthenticated landing message instead of a broken library', async ({ page }) => {
    await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'commit' })

    const welcome = page.locator('#app')
    await expect(welcome).not.toContainText('Getting your learning space ready…', { timeout: 30_000 })
    await expect(welcome.getByRole('heading', { name: 'Your learning deserves a place to grow.' })).toBeVisible()
    await expect(welcome).toContainText('your own Pod')
    await expect(welcome).toContainText('store quizzes, answers, and study materials')
    await expect(welcome.getByRole('button', { name: 'Log in', exact: true })).toBeVisible()
    const createAccount = welcome.getByRole('link', { name: 'Create an account', exact: true })
    await expect(createAccount).toHaveAttribute('href', 'https://sharonsolidosplayground.com/.account/login/password/register/')
    const signUp = page.locator('#PageHeader').getByRole('link', { name: 'Sign up', exact: true })
    await expect(signUp).toBeVisible()
    await expect(signUp).toHaveAttribute('href', 'https://sharonsolidosplayground.com/.account/login/password/register/')
    await expect(signUp).toHaveAttribute('target', '_blank')
    await expect(signUp).toHaveClass(/page-header-register/)
    await expect(page.getByRole('button', { name: 'Sign Up', exact: true })).toHaveCount(0)
  })

  test('uses the account created on localhost:3100 when the questionnaire app runs on localhost:4200', async ({ page }) => {
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })

    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    const createWorkspace = page.getByRole('button', { name: /Create workspace/ })
    if (await createWorkspace.count()) await createWorkspace.click()
    await expect(page.locator('#PageHeader .page-header-register')).toBeHidden()
    await expect(page.getByRole('button', { name: 'Open my Pod' })).toBeVisible()
    await expect(page.locator('questionaire-home').getByRole('link', { name: 'Sign up for a Solid account' }))
      .toHaveCount(0)
  })

  test('creates a quiz in a new Pod folder and opens the questionnaire editor', async ({ page }) => {
    test.setTimeout(90_000)
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })

    await page.getByRole('button', { name: 'My quizzes', exact: true }).click()
    const createQuiz = home.getByRole('button', { name: 'Create Quiz', exact: true })
    await expect(createQuiz).toBeEnabled()
    await createQuiz.click()

    const dialog = page.locator('questionaire-container-picker-dialog')
    await expect(dialog).toBeAttached()
    await expect(dialog.locator('solid-ui-dialog')).toBeAttached()
    await expect(dialog.getByRole('dialog')).toBeVisible()
    await expect(dialog.locator('h1')).toHaveText('Create quiz')
    await expect(dialog.getByText('Current folder:', { exact: false })).toBeVisible()
    await expect(dialog.getByLabel('quiz name', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Create quiz', exact: true }).click()
    await expect(dialog.getByRole('alert')).toHaveText('Enter a quiz name.')

    const folderName = `e2e-folder-${Date.now()}`
    await dialog.getByRole('button', { name: 'Create folder', exact: true }).click()
    await dialog.getByLabel('Folder name', { exact: true }).fill(folderName)
    await dialog.getByRole('button', { name: 'Create folder', exact: true }).click()
    await expect(dialog.locator('.location')).toContainText(`${folderName}/`)
    await dialog.getByRole('button', { name: 'Parent', exact: true }).click()
    await dialog.getByRole('button', { name: folderName, exact: true }).click()
    await expect(dialog.locator('.location')).toContainText(`${folderName}/`)

    const quizName = `E2E Quiz ${Date.now()}`
    await dialog.getByLabel('quiz name', { exact: true }).fill(quizName)
    await dialog.getByRole('button', { name: 'Create quiz', exact: true }).click()

    await expect(page.locator('questionaire-container-picker-dialog')).toHaveCount(0, { timeout: 30_000 })
    await expect(page.locator('questionaire-pane-create-header')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('questionaire-pane-create-header h1')).toHaveText(quizName)
    await expect(page.locator('questionaire-pane-create-header input[role="combobox"]')).toHaveValue('Quiz')
    await expect.poll(() => page.locator('questionaire-provider').evaluate(element =>
      (element as HTMLElement & { subject: { uri: string } }).subject.uri
    )).toContain(`/${folderName}/${encodeURIComponent(quizName)}/index.ttl#this`)
    await page.getByRole('button', { name: /Multiple Choice/ }).click()
    await expect(page.locator('questionaire-pane-create-question-multiple-choice')).toBeVisible({ timeout: 30_000 })

    const information = page.locator('questionnaire-information-dialog')
    await page.getByRole('button', { name: 'Edit questionnaire instructions', exact: true }).click()
    await expect(information.getByRole('dialog')).toBeVisible()
    await expect(information.getByLabel('Questionnaire instructions')).toBeVisible()
    await information.getByRole('button', { name: 'Close information', exact: true }).click()
    await expect(information).toHaveCount(0)
    await page.getByRole('button', { name: 'Edit questionnaire instructions', exact: true }).click()
    await expect(information.getByRole('dialog')).toBeVisible()
  })

  test('supports typing throughout the multiline question field without a blue focus outline', async ({ page }) => {
    await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => Boolean(customElements.get('questionaire-pane-formatted-text-editor')))
    await page.evaluate(() => {
      const card = document.createElement('div')
      card.dataset.testid = 'question-editor-fixture'
      const root = card.attachShadow({ mode: 'open' })
      root.append(document.createElement('questionaire-pane-formatted-text-editor'))
      document.body.append(card)
    })

    const editor = page.getByTestId('question-editor-fixture').locator('questionaire-pane-formatted-text-editor')
    const editable = editor.getByRole('textbox')
    const editingArea = await editable.boundingBox()
    expect(editingArea!.height).toBeGreaterThanOrEqual(128)
    const borderBeforeFocus = await editor.evaluate(element => getComputedStyle(element).borderColor)
    await editor.click({ position: { x: 60, y: 100 } })
    await expect(editable).toBeFocused()
    await page.keyboard.type('What is the correct answer?')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('Explain your choice.')
    await expect(editable).toHaveText('What is the correct answer?\nExplain your choice.')
    await expect.poll(() => editor.evaluate(element =>
      (element as HTMLElement & { value: string }).value
    )).toBe('What is the correct answer?\nExplain your choice.')
    await expect(editable).toHaveCSS('outline-style', 'none')
    await expect(editable).toHaveCSS('box-shadow', 'none')
    await expect(editor).toHaveCSS('border-color', borderBeforeFocus)
  })

  test('drops a HEIC photo without MIME metadata and uploads a browser-readable JPEG', async ({ page }) => {
    // MIT-licensed fixture: https://github.com/alexcorvi/heic2any/blob/master/demo/1.heic
    const fixture = readFileSync(new URL('../fixtures/questionaire-pane/sample.heic', import.meta.url)).toString('base64')
    await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => Boolean(customElements.get('questionaire-pane-create-question-image-upload')))
    await page.evaluate(async () => {
      const rdfUrl = '/node_modules/.vite/deps/rdflib.js'
      const { graph, sym } = await import(rdfUrl)
      const store = graph()
      const uploader = document.createElement('questionaire-pane-create-question-image-upload')
      uploader.dataset.testid = 'heic-drop-fixture'
      store.fetcher = {
        _fetch: async (uri: string, options: RequestInit) => {
          const file = options.body
          if (!(file instanceof File)) throw new Error('Expected an image file upload')
          uploader.dataset.uploadName = file.name
          uploader.dataset.uploadType = file.type
          uploader.dataset.uploadMethod = String(options.method)
          uploader.dataset.uploadUri = uri
          return new Response(null, { status: 201 })
        },
        load: async () => {}
      }
      store.updater = { update: async () => {} }
      Object.assign(uploader, {
        questionaire: { store, subject: sym('https://pod.example/quiz/index.ttl#this'), acl: null },
        question: sym('https://pod.example/quiz/draft/questions/q1.ttl#this')
      })
      document.body.append(uploader)
    })
    const uploader = page.getByTestId('heic-drop-fixture')
    await expect(uploader.locator('input[type="file"]')).toBeVisible()
    const transfer = await page.evaluateHandle(encoded => {
      const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0))
      const data = new DataTransfer()
      data.items.add(new File([bytes], 'IMG_8202.heic'))
      return data
    }, fixture)
    await uploader.locator('.questionaire-pane-create-question-image-upload-control').dispatchEvent('drop', { dataTransfer: transfer })
    await transfer.dispose()
    await expect(uploader).toHaveAttribute('data-upload-name', 'IMG_8202.jpg', { timeout: 30_000 })
    await expect(uploader).toHaveAttribute('data-upload-type', 'image/jpeg')
    await expect(uploader).toHaveAttribute('data-upload-method', 'PUT')
    await expect(uploader).toHaveAttribute('data-upload-uri', 'https://pod.example/quiz/images/IMG_8202.jpg')
    await expect(uploader.getByRole('alert')).toHaveCount(0)
    await expect(uploader.locator('.questionaire-pane-create-question-image-upload')).toHaveAttribute('aria-busy', 'false')
    await expect.poll(() => uploader.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(uploader.locator('.questionaire-pane-question-image-preview span')).toHaveText('IMG_8202.jpg')
  })

  test('opens and cancels questionnaire creation from My questionnaires', async ({ page }) => {
    test.setTimeout(90_000)
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })
    await home.getByRole('button', { name: 'My questionnaires', exact: true }).click()
    await home.getByRole('button', { name: 'Create Questionnaire', exact: true }).click()
    const dialog = page.locator('questionaire-container-picker-dialog')
    await expect(dialog.getByRole('dialog')).toBeVisible()
    await expect(dialog.getByLabel('quiz name', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(home.getByRole('heading', { name: 'My questionnaires', exact: true })).toBeVisible()
  })

  test('creates a survey and opens the editor with Survey format', async ({ page }) => {
    test.setTimeout(90_000)
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })

    await expect.poll(() => home.evaluate(element =>
      (element as HTMLElement & { workspaceReady: boolean }).workspaceReady
    ), { timeout: 60_000 }).toBe(true)
    await page.getByRole('button', { name: 'My surveys', exact: true }).click()
    await page.getByRole('button', { name: 'Create Survey', exact: true }).click()

    const dialog = page.locator('questionaire-container-picker-dialog')
    await expect(dialog).toBeAttached()
    await expect(dialog.locator('h1')).toHaveText('Create survey')
    const surveyName = `E2E Survey ${Date.now()}`
    await dialog.getByLabel('survey name', { exact: true }).fill(surveyName)
    await dialog.getByRole('button', { name: 'Create survey', exact: true }).click()

    await expect(page.locator('questionaire-container-picker-dialog')).toHaveCount(0, { timeout: 30_000 })
    const header = page.locator('questionaire-pane-create-header')
    await expect(header).toBeVisible({ timeout: 30_000 })
    await expect(header.locator('h1')).toHaveText(surveyName)
    await expect(header.locator('solid-ui-combobox.questionaire-pane-create-header-format input[role="combobox"]'))
      .toHaveValue('Survey')
  })

  test('uses dropdown navigation on mobile and keeps the Pokémon clear of the Home copy', async ({ page }) => {
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await page.setViewportSize({ width: 355, height: 767 })
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })
    const headerActions = home.locator('.questionaire-home-header-actions')
    const headerIconButtons = headerActions.locator('solid-ui-button.questionaire-home-header-icon, solid-ui-button.questionaire-home-pod-button')
    await expect(headerIconButtons).toHaveCount(4)
    for (const button of await headerIconButtons.all()) {
      await expect(button).toHaveAttribute('variant', 'ghost')
    }
    for (const button of await headerIconButtons.all()) {
      await expect(button).toHaveCSS('width', '42px')
    }
    await headerIconButtons.first().hover()
    await expect(headerIconButtons.first()).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await headerActions.getByRole('button', { name: /Open inbox/ }).click()
    await expect(home.getByRole('dialog', { name: 'Inbox' })).toBeVisible()
    await expect(home.getByRole('button', { name: 'Close inbox' })).toHaveText('×')
    await home.getByRole('button', { name: 'Close inbox' }).click()
    await headerActions.getByRole('button', { name: 'Open my Pod' }).click()
    await expect(page.getByRole('heading', { name: 'Open from my Pod' })).toBeVisible()
    const podEntryLabel = page.locator('questionaire-pod-file-dialog .item-label').first()
    await expect(podEntryLabel).toBeVisible()
    await expect(podEntryLabel).toHaveCSS('text-align', 'left')
    await page.getByRole('button', { name: 'Close' }).last().click()
    await expect(page.getByRole('heading', { name: 'Open from my Pod' })).toHaveCount(0)
    const accountControls = headerActions.locator('solid-ui-provider')
    const headerActionsBox = await headerActions.boundingBox()
    const accountControlsBox = await accountControls.boundingBox()
    if (headerActionsBox === null || accountControlsBox === null) {
      throw new Error('Expected the mobile header actions and account controls to be visible.')
    }
    expect(accountControlsBox.x + accountControlsBox.width).toBeCloseTo(
      headerActionsBox.x + headerActionsBox.width,
      0
    )
    await expect(home.locator('.questionaire-home-sidebar-nav')).toBeHidden()

    const menu = home.locator('.questionaire-home-mobile-menu')
    await menu.getByRole('button', { name: 'Open questionnaire navigation' }).click()
    await expect(menu.getByRole('menuitem', { name: 'Friends', exact: true })).toHaveCount(0)
    await expect(menu.getByRole('menuitem', { name: 'Inbox', exact: true })).toHaveCount(0)
    await expect(headerActions.getByRole('button', { name: /Open friends/ })).toBeVisible()
    await expect(headerActions.getByRole('button', { name: /Open inbox/ })).toBeVisible()
    const quizzesItem = page.getByRole('menuitem', { name: 'My quizzes' })
    await expect(quizzesItem).toBeVisible()

    const regularDescription = home.locator('.questionaire-home-description')
    const hasRegularDescription = await regularDescription.count() > 0
    const copy = hasRegularDescription
      ? regularDescription
      : home.locator('.questionaire-home-empty-hero > div:first-child')
    const pokemon = hasRegularDescription
      ? home.locator('.questionaire-home-pokemon')
      : home.locator('.questionaire-home-empty-hero-pokemon')
    const copyBox = await copy.boundingBox()
    const pokemonBox = await pokemon.boundingBox()
    if (copyBox === null || pokemonBox === null) {
      throw new Error('Expected the Home copy and Pokémon companion to be visible.')
    }
    const separated = copyBox.x + copyBox.width <= pokemonBox.x ||
      pokemonBox.x + pokemonBox.width <= copyBox.x ||
      copyBox.y + copyBox.height <= pokemonBox.y ||
      pokemonBox.y + pokemonBox.height <= copyBox.y
    expect(separated, `Home copy ${JSON.stringify(copyBox)} overlaps Pokémon ${JSON.stringify(pokemonBox)}`).toBe(true)

    await quizzesItem.click()
    await expect(home.getByRole('heading', { name: 'My quizzes', exact: true })).toBeVisible()
  })

  test('keeps quizzes, study cards, surveys and questionnaires in separate sections', async ({ page }) => {
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })

    await page.getByRole('button', { name: 'My quizzes', exact: true }).click()
    const myQuizzes = page.locator('questionaire-home .questionaire-home-my-quizzes')
    await expect(myQuizzes.getByRole('heading', { name: 'My quizzes', exact: true })).toBeVisible()
    await expect(myQuizzes.getByRole('heading', { name: 'Quizzes to take' })).toBeVisible()
    await expect(myQuizzes.locator('questionaire-study-cards-section')).toHaveCount(0)
    await expect(myQuizzes.getByRole('button', { name: 'Create Quiz', exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'My study cards', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'My study cards', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Generate Study Cards', exact: true })).toBeVisible()
    await expect(page.locator('questionaire-study-cards-section')).toBeVisible()

    await page.getByRole('button', { name: 'My surveys', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'My surveys', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create Survey', exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'My questionnaires', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'My questionnaires', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create Questionnaire', exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await expect(page.locator('questionaire-home')).toBeVisible()
  })

  test('keeps Home access actions out of My quizzes', async ({ page }) => {
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })

    const homeActions = home.locator('.questionaire-home-home-actions')
    await expect(homeActions).toBeVisible()
    await expect(homeActions).toContainText('Need access to Grade 9 Chemistry quizzes?')
    await expect(homeActions.getByRole('button', { name: 'Request access', exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'My quizzes', exact: true }).click()
    await expect(home.locator('.questionaire-home-home-actions')).toHaveCount(0)
    await expect(home.getByRole('heading', { name: 'My quizzes', exact: true })).toBeVisible()
  })

  test('expands the complete published quiz list with See all', async ({ page }) => {
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })

    const takeSection = home.locator('.questionaire-home-take-section').first()
    test.skip(await takeSection.count() === 0, 'No published quizzes are available.')
    const quizCount = Number((await takeSection.locator('h2 span').innerText()).trim())
    test.skip(quizCount <= 6, 'The disposable profile has six or fewer published quizzes.')

    await expect(takeSection.getByRole('button', { name: /See all/ })).toBeVisible()
    await expect(takeSection.locator('.questionaire-home-take-card')).toHaveCount(6)
    await takeSection.getByRole('button', { name: /See all/ }).click()
    await expect(takeSection.locator('.questionaire-home-take-card')).toHaveCount(quizCount)
    await expect(takeSection.getByRole('button', { name: /See all/ })).toHaveCount(0)
  })

  test('opens quiz sharing from an owned published quiz card', async ({ page }) => {
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })

    const shareButton = home.locator('button[aria-label^="Share "]').first()
    test.skip(await shareButton.count() === 0, 'The disposable profile has no owned published quiz card.')
    await shareButton.click()
    await expect(page.locator('solid-ui-dialog[title^="Manage Access of"]').first()).toBeVisible({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
  })

  test('opens bulk Grant Quiz Access from My quizzes', async ({ page }) => {
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'My quizzes', exact: true }).click()

    const grantButton = home.getByRole('button', { name: 'Grant Quiz Access', exact: true })
    test.skip(await grantButton.count() === 0, 'The disposable profile has no published quizzes.')
    await grantButton.click()
    await expect(page.getByRole('heading', { name: 'Manage access', exact: true })).toBeVisible({ timeout: 15_000 })
  })

  test('bulk access selection lists published versions, not drafts or older entries', async ({ page }) => {
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => home.evaluate(element =>
      (element as HTMLElement & { publishedAccessReady: boolean }).publishedAccessReady
    ), { timeout: 60_000 }).toBe(true)
    await page.getByRole('button', { name: 'My quizzes', exact: true }).click()
    await home.evaluate(element => {
      const state = element as HTMLElement & { publishedAccessReady: boolean }
      state.publishedAccessReady = false
      element.dispatchEvent(new CustomEvent('questionaire-home-manage-access', { bubbles: true, composed: true }))
    })
    await expect(home.getByText('Published quizzes are still being checked. Please try again shortly.')).toBeVisible()
    await expect(page.locator('questionaire-questionnaire-access-selection-dialog')).toHaveCount(0)
    await home.evaluate(async element => {
      const rdflibPath = '/node_modules/.vite/deps/rdflib.js'
      const { sym } = await import(rdflibPath)
      const state = element as HTMLElement & {
        entries: unknown[]
        publishedEntries: unknown[]
        publishedAccessReady: boolean
        studyDecks: unknown[]
      }
      const entry = (title: string, uri: string) => ({
        title,
        subject: sym(uri),
        description: '',
        kind: 'quiz',
        questionCount: 1,
        indexes: { public: false, private: false }
      })
      state.entries = [
        entry('Draft only', 'https://example.test/quiz/index.ttl#this'),
        entry('Older version', 'https://example.test/quiz/published/v1/index.ttl#this')
      ]
      state.publishedEntries = [entry('Latest version', 'https://example.test/quiz/published/v2/index.ttl#this')]
      state.publishedAccessReady = true
      state.studyDecks = []
      element.dispatchEvent(new CustomEvent('questionaire-home-manage-access', { bubbles: true, composed: true }))
    })

    const dialog = page.locator('questionaire-questionnaire-access-selection-dialog')
    await expect(dialog.getByText('Latest version', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Draft only', { exact: true })).toHaveCount(0)
    await expect(dialog.getByText('Older version', { exact: true })).toHaveCount(0)
  })

  test('shows a retry action for failed access changes', async ({ page }) => {
    await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'domcontentloaded' })
    await page.evaluate(async () => {
      await customElements.whenDefined('questionaire-access-control-errors')
      const errors = document.createElement('questionaire-access-control-errors') as HTMLElement & {
        errors: unknown[]
        retryAvailable: boolean
      }
      errors.errors = [{
        action: 'grant',
        targetUri: 'https://recipient.example/profile/card#me',
        label: 'Science quiz: Recipient',
        role: 'Viewer',
        scope: 'folder+contents',
        message: 'ACL unavailable'
      }]
      errors.retryAvailable = true
      errors.addEventListener('retry', () => { errors.dataset.retried = 'true' })
      document.body.append(errors)
    })

    const errors = page.locator('questionaire-access-control-errors')
    await expect(errors.getByText('Science quiz: Recipient')).toBeVisible()
    await errors.getByRole('button', { name: 'Retry failed access changes' }).click()
    await expect(errors).toHaveAttribute('data-retried', 'true')
  })

  test('disables Add all while shared items are being added', async ({ page }) => {
    await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'domcontentloaded' })
    await page.evaluate(async () => {
      await customElements.whenDefined('questionaire-home-access-actions')
      const actions = document.createElement('questionaire-home-access-actions') as HTMLElement & {
        sharedCount: number
        addingShared: boolean
      }
      actions.sharedCount = 1
      actions.addingShared = true
      document.body.append(actions)
    })

    const addAll = page.locator('questionaire-home-access-actions button', { hasText: 'Adding' })
    await expect(addAll).toBeDisabled()
  })

  test('previews, reviews, and explicitly saves accepted generated cards', async ({ page }) => {
    const writes: string[] = []
    const pod = await installStudyDeckPodMock(page)
    page.on('request', request => {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) writes.push(request.url())
    })
    await page.route('**/api/import/document', async route => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          filename: 'notes.md',
          mediaType: 'text/markdown',
          text: 'Facts',
          characters: 5,
          sourceDocumentHash: 'test-hash',
          sourceDocumentVersion: '1',
          warnings: []
        })
      })
    })
    let generationCount = 0
    await page.route('**/api/generate/flashcards', async route => {
      generationCount += 1
      const cards = generationCount === 1
        ? [
            { front: 'What is the fact?', back: 'Facts', sourceReference: 'notes.md', difficulty: 'easy' },
            { front: 'Second prompt', back: 'Second answer', sourceReference: 'notes.md', difficulty: 'medium' }
          ]
        : [
            { front: 'Regenerated prompt', back: 'Regenerated answer', sourceReference: 'notes.md', difficulty: 'easy' }
          ]
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ title: 'notes.md', cards })
      })
    })

    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: '＋ Generate', exact: true }).click()
    await page.locator('input[type=file]').setInputFiles({
      name: 'notes.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('Facts')
    })
    await page.getByRole('button', { name: 'Generate preview' }).click()
    await expect(page.locator('[data-card-id="card-1"]')).toContainText('pending')

    const front = page.locator('[data-card-id="card-1"] input[data-card-field="front"]')
    await front.fill('Edited prompt')
    await page.locator('[data-card-id="card-1"] button[data-card-action="accept"]').click()
    await page.locator('[data-card-id="card-2"] button[data-card-action="reject"]').click()

    await expect(page.locator('[data-card-id="card-1"]')).toContainText('accepted')
    await expect(page.locator('[data-card-id="card-1"] input[data-card-field="front"]')).toHaveValue('Edited prompt')
    await expect(page.locator('[data-card-id="card-2"]')).toContainText('rejected')
    await expect(page.locator('body')).toContainText('1 accepted · 0 pending · 1 rejected')
    await page.getByRole('button', { name: 'Regenerate rejected' }).click()
    await expect(page.locator('[data-card-id="card-3"]')).toContainText('pending')
    await expect(page.locator('[data-card-id="card-3"] input[data-card-field="front"]')).toHaveValue('Regenerated prompt')
    await page.getByRole('button', { name: 'Accept all pending' }).click()
    await expect(page.locator('body')).toContainText('2 accepted · 0 pending · 0 rejected')
    await page.getByRole('button', { name: 'Confirm cards' }).click()
    await expect(page.getByRole('heading', { name: 'Save accepted study cards?' })).toBeVisible()
    await page.getByLabel('Deck name').fill('notes study cards')
    await page.getByRole('button', { name: 'Save cards' }).click()
    await expect(page.locator('body')).toContainText('Saved accepted cards to')
    await expect(page.locator('pre')).toContainText('quiz:StudyCard')
    expect(pod.writes.length).toBeGreaterThan(0)
    expect(writes.filter(url => url.includes('/api/')).every(url =>
      url.endsWith('/api/import/document') ||
      url.endsWith('/api/generate/flashcards') ||
      url.endsWith('/api/realtime/ticket')
    )).toBe(true)

    await page.getByRole('button', { name: 'Back to questionnaires' }).click()
    await page.reload()
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'My study cards', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'My study cards' })).toBeVisible()
    await page.getByRole('button', { name: 'Open notes study cards' }).click()
    await expect(page.locator('.study-card-player')).toBeVisible()
    await expect(page.locator('.study-card-player')).toContainText('2 saved cards')
  })

  test('removing or cancelling a generated-card review performs no Pod writes', async ({ page }) => {
    const pod = await installStudyDeckPodMock(page)
    await page.route('**/api/import/document', async route => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          filename: 'notes.md', mediaType: 'text/markdown', text: 'Facts', characters: 5,
          sourceDocumentHash: 'test-hash', sourceDocumentVersion: '1', warnings: []
        })
      })
    })
    await page.route('**/api/generate/flashcards', async route => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'notes.md',
          cards: [
            { front: 'Keep?', back: 'No', sourceReference: 'notes.md', difficulty: 'easy' },
            { front: 'Remove?', back: 'No', sourceReference: 'notes.md', difficulty: 'medium' }
          ]
        })
      })
    })

    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: '＋ Generate', exact: true }).click()
    await page.locator('input[type=file]').setInputFiles({
      name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('Facts')
    })
    await page.getByRole('button', { name: 'Generate preview' }).click()
    await expect(page.locator('[data-card-id="card-1"]')).toContainText('pending')
    await page.locator('[data-card-id="card-1"] button[data-card-action="accept"]').click()
    await page.locator('[data-card-id="card-2"] button[data-card-action="reject"]').click()
    await page.getByRole('button', { name: 'Remove rejected' }).click()
    await expect(page.locator('[data-card-id="card-2"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Confirm cards' }).click()
    await expect(page.getByRole('heading', { name: 'Save accepted study cards?' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Save accepted study cards?' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Back to questionnaires' }).click()
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    expect(pod.writes).toEqual([])
  })

  test('flags duplicate generated cards for review before saving', async ({ page }) => {
    await page.route('**/api/import/document', async route => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          filename: 'notes.md',
          mediaType: 'text/markdown',
          text: 'Facts',
          characters: 5,
          sourceDocumentHash: 'test-hash',
          sourceDocumentVersion: '1',
          warnings: []
        })
      })
    })
    await page.route('**/api/generate/flashcards', async route => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'notes.md',
          cards: [
            { front: 'What is Solid?', back: 'A web standard', sourceReference: 'notes.md', difficulty: 'easy' },
            { front: ' what IS solid? ', back: 'A   web standard', sourceReference: 'notes.md', difficulty: 'easy' }
          ]
        })
      })
    })
    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: '＋ Generate', exact: true }).click()
    await page.locator('input[type=file]').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('Facts') })
    await page.getByRole('button', { name: 'Generate preview' }).click()
    await expect(page.locator('body')).toContainText('1 duplicate card detected; review before saving.')
    await expect(page.locator('[data-card-id="card-2"] strong')).toContainText('duplicate')
  })

  test('saves English drafts and shows each submitted attempt with its feedback', async ({ page }) => {
    test.setTimeout(120_000)
    const podDocuments = new Map<string, string>()
    const essay = 'Students should have breaks from schoolwork.\n\nA short break helps them reset and focus.'
    const evidence = 'A short break helps them reset and focus.'
    let feedbackIncludedReading = false
    await page.route('https://standardebooks.org/ebooks/saki/short-fiction/text/the-open-window', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/xhtml+xml',
        headers: { 'access-control-allow-origin': '*' },
        body: '<html><main><p>Framton Nuttel visits a country house and listens to Vera tell a strange story.</p><p>The open window becomes important to the story.</p></main></html>'
      })
    })
    await page.route('**/Questionnaires/english-practice/**', async route => {
      const request = route.request()
      const uri = request.url()
      if (request.method() === 'GET') {
        if (uri.endsWith('/drafts/')) {
          const draftDocuments = [...podDocuments.keys()].filter(document =>
            document.startsWith(uri) && document.endsWith('.ttl')
          )
          const body = [
            '@prefix ldp: <http://www.w3.org/ns/ldp#> .',
            `<${uri}>`,
            ...draftDocuments.map(document => ` ldp:contains <${document}> ;`)
          ].join('\n')
          await route.fulfill({
            status: 200,
            contentType: 'text/turtle',
            headers: { etag: '"1"', 'access-control-expose-headers': 'etag' },
            body: `${body}\n.`
          })
          return
        }
        const document = podDocuments.get(uri)
        if (!document) {
          await route.fulfill({ status: 404 })
          return
        }
        await route.fulfill({
          status: 200,
          contentType: 'text/turtle',
          headers: { etag: '"1"', 'access-control-expose-headers': 'etag' },
          body: document
        })
        return
      }
      if (request.method() === 'PUT') {
        const body = request.postData() ?? ''
        if (uri.endsWith('.ttl')) podDocuments.set(uri, body)
        await route.fulfill({ status: 201, headers: { etag: '"1"', 'access-control-expose-headers': 'etag' } })
        return
      }
      await route.continue()
    })
    await page.route('**/api/feedback/essay', async route => {
      const request = route.request()
      const requestBody = JSON.parse(request.postData() ?? '{}') as { assignment?: string }
      feedbackIncludedReading = requestBody.assignment?.includes('Reading text:') ?? false
      const corsHeaders = {
        'access-control-allow-origin': new URL(questionnaireBaseUrl).origin,
        'access-control-allow-credentials': 'true'
      }
      if (request.method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            ...corsHeaders,
            'access-control-allow-methods': 'POST, OPTIONS',
            'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? 'authorization, content-type, dpop'
          }
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: corsHeaders,
        body: JSON.stringify({
          overallFeedback: 'Your point is clear and supported.',
          strengths: ['Clear point'],
          areasToImprove: ['Explain the example'],
          criterionFeedback: [{
            criterion: 'Ideas and content',
            score: 3,
            maxScore: 5,
            assessment: 'You explain why the break helps.',
            evidence,
            nextStep: 'Explain what students might do during the break to reset.',
            exampleRevision: 'Hypothetical example: A short walk could help students return ready to focus.'
          }],
          paragraphFeedback: [{ paragraph: 1, feedback: 'Clear support.', suggestion: 'Add a link.' }],
          needsReview: false
        })
      })
    })

    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await page.setViewportSize({ width: 390, height: 844 })
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await page.getByRole('button', { name: 'Open questionnaire navigation' }).click()
    await page.getByRole('menuitem', { name: 'Paragraph Practice' }).click()
    await expect(page.locator('questionaire-english-practice')).toBeVisible({ timeout: 30_000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    for (let index = 0; index < 8; index++) {
      await page.getByRole('button', { name: /Generate a different prompt/ }).click()
    }
    await expect(page.getByRole('button', { name: 'Read the text' })).toBeVisible()
    await page.getByRole('button', { name: 'Read the text' }).click()
    await expect(page.getByRole('dialog', { name: 'The Open Window' })).toContainText('Framton Nuttel visits')
    await page.getByRole('button', { name: 'Close reading' }).click()
    const response = page.locator('.english-paragraph-response-field textarea')
    await expect(response).toBeVisible()
    await response.fill(essay)
    await expect(page.locator('.english-practice-save-status')).toContainText('Saved to your Pod.', { timeout: 15_000 })
    await page.getByRole('button', { name: 'Submit for feedback' }).click()
    await expect(page.locator('.english-paragraph-submission')).toContainText('Explain how a character demonstrates courage in a story you have read.')
    await expect(page.locator('.english-paragraph-submission')).not.toContainText(essay)
    await expect(page.locator('.english-paragraph-feedback-view')).toContainText('Your point is clear and supported.')
    const submittedWriting = page.locator('.english-practice-submitted-writing')
    await expect(submittedWriting).not.toHaveAttribute('open')
    await expect(submittedWriting.locator('p')).not.toBeVisible()
    await submittedWriting.locator('summary').click()
    await expect(submittedWriting.locator('p')).toBeVisible()
    expect(await submittedWriting.locator('p').textContent()).toBe(essay)
    await expect(submittedWriting.locator('p')).toHaveCSS('white-space', 'pre-wrap')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await expect(page.locator('.paragraph-feedback-score')).toHaveAttribute('aria-label', 'Average score 60 out of 100, based on 1 scored area')
    const rubric = page.locator('.paragraph-feedback-rubric')
    await expect(rubric.getByRole('heading', { name: 'Ideas and content' })).toBeVisible()
    await expect(rubric).toContainText(evidence)
    await expect(rubric).toContainText('Explain what students might do during the break to reset.')
    await expect.poll(() => [...podDocuments.values()].some(document => document.includes('englishAttempt'))).toBe(true)
    expect(feedbackIncludedReading).toBe(true)

    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(response).toHaveValue('')
    await expect(page.locator('.english-paragraph-sidebar h1')).toHaveText('Explain how a character demonstrates courage in a story you have read.')
    await response.fill('A draft response to continue later.')
    await page.getByRole('button', { name: 'Save for later' }).click()
    await expect(page.locator('.english-practice-save-status')).toContainText('Draft saved to your Pod.')
    await page.getByRole('button', { name: /Saved drafts/ }).click()
    await expect(page.locator('.english-practice-draft')).toBeVisible()
    await page.getByRole('button', { name: /Continue/ }).click()
    await expect(response).toHaveValue('A draft response to continue later.')
    await response.fill('A new response to the same question.')
    await page.getByRole('button', { name: 'Submit for feedback' }).click()
    await expect(page.locator('.english-paragraph-feedback-view')).toContainText('Your point is clear and supported.')
    await submittedWriting.locator('summary').click()
    await expect(submittedWriting.locator('p')).toHaveText('A new response to the same question.')
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(response).toHaveValue('')
    await page.getByRole('button', { name: /My English attempts/ }).click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    const attempt = page.locator('.english-practice-attempt')
    await expect(attempt).toHaveCount(2)
    await attempt.first().getByRole('button', { name: /Review feedback/ }).click()
    await expect(page.locator('.english-paragraph-submission')).not.toContainText(essay)
    await expect(page.locator('.english-paragraph-feedback-view')).toContainText('Your point is clear and supported.')
    await expect(submittedWriting).not.toHaveAttribute('open')
    await submittedWriting.locator('summary').click()
    await expect(submittedWriting.locator('p')).toHaveText('A new response to the same question.')
    await expect(page.locator('questionaire-english-practice')).not.toContainText('My quizzes')
  })

  test('lays out paragraph feedback on desktop and mobile', async ({ page }) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`${questionnaireBaseUrl}/standalone/index.html`, { waitUntil: 'domcontentloaded' })
    await page.evaluate(async () => {
      const moduleUrl = '/src/components/standalone/english-practice/EnglishPractice.ts'
      await import(moduleUrl)
      const element = document.createElement('questionaire-english-practice') as HTMLElement & { updateComplete: Promise<boolean> }
      document.body.replaceChildren(element)
      await element.updateComplete
      Object.assign(element, {
        error: '',
        feedbackAttempt: {
          prompt: 'The submitted question?',
          response: `First paragraph.\n\n${'longword'.repeat(30)}`
        },
        feedback: {
          overallFeedback: 'Your paragraph makes a clear point.',
          strengths: ['Clear point', 'Relevant example'],
          areasToImprove: ['Explain your evidence'],
          criterionFeedback: Array.from({ length: 7 }, (_, index) => ({
            criterion: `Area ${index + 1}: Description of this area`,
            score: index === 0 ? 3 : 4,
            maxScore: 5,
            assessment: 'Your writing is clear.',
            evidence: 'A short quotation.',
            nextStep: 'Explain it.'
          })),
          nextChallenge: 'Develop another example.',
          paragraphFeedback: [],
          needsReview: false
        }
      })
      await element.updateComplete
    })

    const viewer = page.locator('questionaire-english-practice')
    const summary = viewer.locator('.paragraph-feedback-summary')
    const rubric = viewer.locator('.paragraph-feedback-rubric')
    const criteria = rubric.locator('.paragraph-feedback-criterion')
    await expect(summary).toContainText('Your paragraph makes a clear point.')
    await expect(viewer.locator('.paragraph-feedback-score')).toHaveAttribute('aria-label', 'Average score 77 out of 100, based on 7 scored areas')
    await expect(viewer.getByRole('heading', { name: 'What’s working' })).toBeVisible()
    await expect(viewer.getByRole('heading', { name: 'Priority improvements' })).toBeVisible()
    await expect(criteria).toHaveCount(7)
    await expect(viewer.locator('.paragraph-feedback-challenge')).toContainText('Develop another example.')
    await expect(viewer.locator('.english-paragraph-submission h2')).toHaveText('The submitted question?')
    const submittedWriting = viewer.locator('.english-practice-submitted-writing')
    await expect(submittedWriting.locator('p')).not.toBeVisible()
    await submittedWriting.locator('summary').focus()
    await page.keyboard.press('Enter')
    await expect(submittedWriting.locator('p')).toBeVisible()
    expect(await submittedWriting.locator('p').textContent()).toBe(`First paragraph.\n\n${'longword'.repeat(30)}`)
    await expect(submittedWriting.locator('p')).toHaveCSS('white-space', 'pre-wrap')
    const desktop = await Promise.all([criteria.nth(0).boundingBox(), criteria.nth(1).boundingBox()])
    if (!desktop[0] || !desktop[1]) throw new Error('Desktop rubric cards must be visible')
    expect(desktop[1].x).toBeGreaterThan(desktop[0].x)

    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => rubric.locator('.paragraph-feedback-rubric-grid').evaluate(element =>
      getComputedStyle(element).gridTemplateColumns.split(' ').length
    )).toBe(1)
    const mobile = await Promise.all([criteria.nth(0).boundingBox(), criteria.nth(1).boundingBox()])
    if (!mobile[0] || !mobile[1]) throw new Error('Mobile rubric cards must be visible')
    expect(mobile[1].y).toBeGreaterThan(mobile[0].y)
    expect(await viewer.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await submittedWriting.locator('summary').click()
    await expect(submittedWriting.locator('p')).not.toBeVisible()
  })

  test('keeps a deferred Pokémon choice accessible from Home', async ({ page }) => {
    let progress = `
      @prefix quiz: <https://sharonstrats.github.io/solidnext-vocab/vocab/quiz#> .
      <#this> a quiz:QuizProgress ;
        quiz:totalPoints "5" ;
        quiz:pokemonId "1" ;
        quiz:pendingPokemonLevel "2" ;
        quiz:currentStreak "0" ;
        quiz:longestStreak "0" .
    `
    const writes: string[] = []
    await page.route('**/Questionnaires/quiz-progress/index.ttl', async route => {
      const method = route.request().method()
      if (method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'text/turtle',
          headers: { etag: '"1"' },
          body: progress
        })
        return
      }
      if (method === 'PUT') {
        progress = route.request().postData() ?? ''
        writes.push(progress)
        await route.fulfill({ status: 201, headers: { etag: `"${writes.length + 1}"` } })
        return
      }
      await route.continue()
    })

    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    const home = page.locator('questionaire-home')
    await expect(home).toBeVisible({ timeout: 30_000 })
    const levelHeading = page.getByRole('heading', { name: 'Level 2 unlocked!' })
    await expect(levelHeading).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Choose later' }).click()
    await expect(levelHeading).toHaveCount(0)

    const reminder = home.getByRole('button', { name: /Choose your new Pokémon companion/ })
    await expect(reminder).toBeVisible()
    await reminder.click()
    await expect(levelHeading).toBeVisible()
    await page.getByRole('button', { name: 'Chikorita' }).click()
    await expect(levelHeading).toHaveCount(0)
    await expect(home.getByRole('img', { name: 'Chikorita, Level 2' })).toBeVisible()
    expect(writes).toHaveLength(3)
    expect(progress).toContain('quiz:pokemonId "152"')
  })

  test('generates study cards from pasted notes using the running study-card service', async ({ page }) => {
    const serviceOrigin = (process.env.E2E_STUDY_CARD_ENDPOINT || 'http://127.0.0.1:5001').replace(/\/+$/, '')
    const health = await fetch(`${serviceOrigin}/health`).catch(() => undefined)
    test.skip(!health?.ok, `Study-card service is not running at ${serviceOrigin}`)
    test.setTimeout(120_000)

    const pageUrl = `${questionnaireBaseUrl}/standalone/index.html`
    await loginOwnerFromPage(page, pageUrl)
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('questionaire-home')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: '＋ Generate', exact: true }).click()

    await expect(page.getByRole('button', { name: 'Back to questionnaires' })).toHaveText('')
    await expect(page.locator('body')).not.toContainText('Study card generator')
    await expect(page.locator('body')).not.toContainText('STUDY TOOLS')

    await page.getByRole('button', { name: /Paste your notes instead/ }).click()
    await page.getByPlaceholder(/Paste class notes/).fill(
      'Photosynthesis converts light energy into chemical energy. Chlorophyll absorbs light. Plants release oxygen as a by-product.'
    )
    await page.getByRole('button', { name: 'Use these notes' }).click()
    await page.getByRole('button', { name: 'Generate preview' }).click()

    await expect(page.locator('body')).not.toContainText('Failed to fetch')
    await expect(page.locator('[data-card-id="card-1"]')).toBeVisible({ timeout: 90_000 })
    await expect(page.locator('[data-card-id="card-1"] input[data-card-field="front"]')).not.toHaveValue('')
  })
})
