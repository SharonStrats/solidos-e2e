import { test, expect } from '../../fixtures/test.js'

const baseUrl = process.env.E2E_QUESTIONAIRE_BASE_URL || 'http://localhost:4200'

test('opens a styled saved attempt and reviews only available incorrect answers', async ({ page }) => {
  test.skip(process.env.E2E_RUN_QUESTIONAIRE_PANE !== 'true', 'Enable questionnaire pane E2E tests.')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${baseUrl}/standalone/index.html`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean(customElements.get('questionaire-results-page')))
  await page.evaluate(async () => {
    const rdfUrl = '/node_modules/.vite/deps/rdflib.js'
    const { graph, sym, parse } = await import(rdfUrl)
    const store = graph()
    const root = 'https://pod.example/'
    const results = `${root}questionnaire-results/`
    const attempt = `${results}attempt/`
    const quiz = `${root}quiz/published/v1/index.ttl`
    const response = `${attempt}responses/r1.ttl`
    const correctResponse = `${attempt}responses/r2.ttl`
    const missingResponse = `${attempt}responses/r3.ttl`
    const question = `${root}quiz/q1.ttl`
    const correctQuestion = `${root}quiz/q2.ttl`
    const vocab = 'https://sharonstrats.github.io/solidnext-vocab/vocab/quiz#'
    const makeResponse = (questionUrl: string, answer: string) => `
      @prefix quiz: <${vocab}> .
      <#this> quiz:questionRef <${questionUrl}#this>; quiz:selectedAnswer <#answer>.
      <#answer> <https://schema.org/text> "${answer}".
    `
    const makeQuestion = (title: string) => `
      @prefix schema: <https://schema.org/> .
      <#this> schema:text "${title}"; schema:eduQuestionType "Multiple choice"; schema:acceptedAnswer "Solid".
    `
    const documents = new Map([
      [`${root}profile`, `<#me> <http://www.w3.org/ns/pim/space#storage> <${root}> .`],
      [results, `<> <http://www.w3.org/ns/ldp#contains> <${attempt}> .`],
      [`${attempt}index.ttl`, `
        @prefix quiz: <${vocab}> .
        <#this> <http://purl.org/dc/terms/title> "Practice quiz" ;
          quiz:questionnaire <${quiz}#this> ; quiz:result <result.ttl#this> ;
          quiz:response <${response}#this>, <${correctResponse}#this>, <${missingResponse}#this> .
      `],
      [`${attempt}result.ttl`, `
        @prefix quiz: <${vocab}> .
        <#this> quiz:score "1" ; quiz:outOf "3" .
      `],
      [response, makeResponse(question, 'Liquid')],
      [correctResponse, makeResponse(correctQuestion, 'Solid')],
      [question, makeQuestion('Which state holds its shape?')],
      [correctQuestion, makeQuestion('Already answered correctly')]
    ])
    const home = document.createElement('questionaire-home')
    home.dataset.testid = 'results-fixture'
    home.dataset.reads = ''
    const historyReady = new Promise<void>(resolve => {
      home.addEventListener('e2e-history-ready', () => resolve(), { once: true })
    })
    const attemptReady = new Promise<void>(resolve => {
      home.addEventListener('e2e-attempt-ready', () => resolve(), { once: true })
    })
    store.fetcher = {
      load: async ({ uri }: { uri: string }) => {
        home.dataset.reads += `${uri}\n`
        if (uri === results) await historyReady
        if (uri === response) await attemptReady
        if (uri === missingResponse) throw { status: 404 }
        const turtle = documents.get(uri)
        if (turtle === undefined) throw new Error(`Unexpected read: ${uri}`)
        if (turtle) parse(turtle, store, uri, 'text/turtle')
      }
    }
    Object.assign(home, { store, resultsUser: sym(`${root}profile#me`) })
    document.querySelector('#app')?.replaceChildren(home)
  })

  const home = page.getByTestId('results-fixture')
  const review = home.getByRole('button', { name: 'Review results' })
  await expect(review).toBeVisible()
  await expect(home).toHaveAttribute('data-reads', '')
  await review.click()
  const listLoading = home.getByRole('status').filter({ hasText: 'Loading saved quiz results' })
  await expect(listLoading.locator('solid-ui-spinner .spinner')).toBeVisible()
  await expect(listLoading).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await home.dispatchEvent('e2e-history-ready')
  const attempt = home.getByRole('button', { name: /Practice quiz.*1 \/ 3/ })
  await expect(attempt).toBeVisible()
  await expect(listLoading).toHaveCount(0)
  await expect(attempt).toHaveCSS('display', 'flex')
  await expect(home).not.toHaveAttribute('data-reads', /responses\/|\/quiz\//)
  await attempt.click()
  const attemptLoading = home.getByRole('status').filter({ hasText: 'Loading Practice quiz' })
  await expect(attemptLoading.locator('solid-ui-spinner .spinner')).toBeVisible()
  await expect(attemptLoading).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(attempt).toBeDisabled()
  await home.dispatchEvent('e2e-attempt-ready')
  await expect(home.getByRole('button', { name: 'Back to results' })).toBeVisible()
  await expect(attemptLoading).toHaveCount(0)
  await expect(home.getByRole('article')).toHaveCount(1)
  const card = home.getByRole('article')
  await expect(card.getByRole('heading', { name: 'Which state holds its shape?' })).toBeVisible()
  await expect(card.getByText('Liquid', { exact: true })).toBeVisible()
  await expect(card.getByText('Solid', { exact: true })).toBeVisible()
  await expect(home.getByText(/Some saved responses are unavailable/)).toBeVisible()
  await expect(home.getByText('Already answered correctly')).toHaveCount(0)
  await expect(home).toHaveAttribute('data-reads', /responses\/r1\.ttl/)
  await expect(home).toHaveAttribute('data-reads', /\/quiz\/q1\.ttl/)
})
