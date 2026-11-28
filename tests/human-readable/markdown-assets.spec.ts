import { expect, test } from '../../fixtures/test.js'

test('serves the local Markdown parser chunks without authentication', async ({ request }) => {
  test.skip(
    process.env.E2E_RUN_HUMAN_READABLE !== 'true' ||
    process.env.E2E_USE_LOCAL_RUNTIME !== 'true',
    'Requires the local Pivot server and its development Mashlib build.'
  )

  for (const path of [
    '/solid-panes_dist_humanReadable_markdownIt_esm_js.js',
    '/vendors-solid-panes_node_modules_markdown-it_dist_markdown-it_mjs.js'
  ]) {
    const response = await request.get(path)
    expect(response.status(), `${path} must be served as a public static asset`).toBe(200)
    expect(response.headers()['content-type']).toContain('javascript')
  }
})
