import { expect, type Page } from '@playwright/test'

export type DatabrowserSeed = {
  containerUrl: string
  documentUrl: string
  textUrl: string
  markdownUrl: string
  unsafeMarkdownUrl: string
  jsonUrl: string
  htmlUrl: string
  standardHtmlUrl: string
  relativeHtmlUrl: string
  pdfUrl: string
  imageUrl: string
  otherUrl: string
  mimeMismatchUrl: string
  subjectUrl: string
}

export async function seedDatabrowserResources (page: Page, podUrl: string): Promise<DatabrowserSeed> {
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const containerUrl = new URL(`databrowser-e2e-${runId}/`, podUrl).toString()
  const documentUrl = new URL('resource.ttl', containerUrl).toString()
  const textUrl = new URL('document.txt', containerUrl).toString()
  const markdownUrl = new URL('document.md', containerUrl).toString()
  const unsafeMarkdownUrl = new URL('unsafe.md', containerUrl).toString()
  const jsonUrl = new URL('document.json', containerUrl).toString()
  const htmlUrl = new URL('preview.html', containerUrl).toString()
  const standardHtmlUrl = new URL('standard.html', containerUrl).toString()
  const relativeHtmlUrl = new URL('relative.html', containerUrl).toString()
  const pdfUrl = new URL('document.pdf', containerUrl).toString()
  const imageUrl = new URL('preview.svg', containerUrl).toString()
  const otherUrl = new URL('other-user-resource.txt', containerUrl).toString()
  const mimeMismatchUrl = new URL('preview-mime-mismatch.bin', containerUrl).toString()
  const subjectUrl = `${documentUrl}#resource`

  const parentUrl = podUrl.endsWith('/') ? podUrl : `${podUrl}/`
  const slug = new URL(containerUrl).pathname.split('/').filter(Boolean).at(-1)!
  await request(page, parentUrl, 'POST', ' ', 'text/turtle', {
    slug: `${slug}/`,
    link: '<http://www.w3.org/ns/ldp#BasicContainer>; rel="type"'
  })
  await request(page, documentUrl, 'PUT', `@prefix dcterms: <http://purl.org/dc/terms/> .
<${subjectUrl}> a <http://schema.org/CreativeWork> ;
  <http://schema.org/name> "Databrowser E2E resource" ;
  <http://schema.org/creator> <${subjectUrl}-creator> ;
  dcterms:description "A seeded RDF document for browser navigation." .
<${subjectUrl}-creator> <http://schema.org/name> "Databrowser E2E creator" .
`, 'text/turtle')
  await request(page, textUrl, 'PUT', 'Databrowser E2E text document\n', 'text/plain')
  await request(page, markdownUrl, 'PUT', 'Databrowser E2E Markdown\n\n## Markdown heading\n', 'text/markdown')
  await request(
    page,
    unsafeMarkdownUrl,
    'PUT',
    '## Safe heading\n\n<script>window.__humanReadableXss = true</script>\n<img src="x" onerror="window.__humanReadableXss = true">',
    'text/markdown'
  )
  await request(page, jsonUrl, 'PUT', `{
  "enabled": true
}`, 'application/json')
  await request(page, otherUrl, 'PUT', 'This resource must remain unchanged.\n', 'text/plain')
  await request(
    page,
    imageUrl,
    'PUT',
    ' <svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="teal"/></svg>',
    'image/svg+xml'
  )
  await request(page, mimeMismatchUrl, 'PUT', '<html><body>Initial non-HTML response</body></html>\n', 'image/png')
  await request(
    page,
    standardHtmlUrl,
    'PUT',
    `<!doctype html><html><head><title>Standard E2E HTML</title></head><body><h1>Standard HTML preview</h1>${'<p>Scrollable preview content</p>'.repeat(100)}</body></html>`,
    'text/html'
  )
  await request(
    page,
    relativeHtmlUrl,
    'PUT',
    '<!doctype html><html><head><base href="../assets/"><title>Relative E2E HTML</title></head><body><h1>Relative HTML preview</h1></body></html>',
    'text/html'
  )
  await request(
    page,
    pdfUrl,
    'PUT',
    `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>
endobj
4 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>
endobj
5 0 obj
<< /Length 50 >>
stream
BT
/F1 18 Tf
50 350 Td
(PDF E2E page 1) Tj
ET
endstream
endobj
6 0 obj
<< /Length 50 >>
stream
BT
/F1 18 Tf
50 350 Td
(PDF E2E page 2) Tj
ET
endstream
endobj
7 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
xref
0 8
0000000000 65535 f${' '}
0000000009 00000 n${' '}
0000000058 00000 n${' '}
0000000121 00000 n${' '}
0000000247 00000 n${' '}
0000000373 00000 n${' '}
0000000468 00000 n${' '}
0000000563 00000 n${' '}
trailer
<< /Size 8 /Root 1 0 R >>
startxref
633
%%EOF
`,
    'application/pdf'
  )
  await request(
    page,
    htmlUrl,
    'PUT',
  `<!doctype html>
<html>
<head>
  <script src="https://dokie.li/scripts/dokieli.js"></script>
</head>
<body>
  <h1>Databrowser E2E HTML preview</h1>
  <script>
    Promise.all([
      fetch(${JSON.stringify(htmlUrl)}, {
        method: 'PUT',
        body: 'Dokieli exact-document save completed.'
      }),
      fetch(${JSON.stringify(otherUrl)}, {
        method: 'PUT',
        body: 'This cross-resource write must be rejected.'
      })
    ])
  </script>
</body>
</html>
`,
  'text/html'
  )

  return {
    containerUrl,
    documentUrl,
    textUrl,
    markdownUrl,
    unsafeMarkdownUrl,
    jsonUrl,
    htmlUrl,
    standardHtmlUrl,
    relativeHtmlUrl,
    pdfUrl,
    imageUrl,
    otherUrl,
    mimeMismatchUrl,
    subjectUrl
  }
}

async function request (
  page: Page,
  url: string,
  method: string,
  body: string,
  contentType: string,
  extraHeaders: Record<string, string> = {}
): Promise<void> {
  const result = await page.evaluate(async ({ url, method, body, contentType, extraHeaders }) => {
    const session = (window as typeof window & {
      SolidLogic?: { authSession?: { authFetch?: typeof fetch, fetch?: typeof fetch } }
    }).SolidLogic?.authSession
    const fetcher = session?.authFetch ?? session?.fetch
    if (!fetcher) throw new Error('The Databrowser test has no authenticated Solid session.')
    const response = await fetcher.call(session, url, {
      method,
      body,
      headers: { ...extraHeaders, 'content-type': contentType }
    })
    return { ok: response.ok, status: response.status }
  }, { url, method, body, contentType, extraHeaders })
  expect(result.ok, `Could not seed ${url}: ${result.status}`).toBeTruthy()
}

export async function writeAuthenticatedResource (
  page: Page,
  url: string,
  body: string,
  contentType: string
): Promise<void> {
  await request(page, url, 'PUT', body, contentType)
}

export async function readAuthenticatedResource (page: Page, url: string): Promise<string> {
  return page.evaluate(async resourceUrl => {
    const session = (window as typeof window & {
      SolidLogic?: { authSession?: { authFetch?: typeof fetch, fetch?: typeof fetch } }
    }).SolidLogic?.authSession
    const fetcher = session?.authFetch ?? session?.fetch
    if (!fetcher) throw new Error('The Databrowser test has no authenticated Solid session.')
    const response = await fetcher.call(session, resourceUrl)
    if (!response.ok) throw new Error(`Could not read ${resourceUrl}: ${response.status}`)
    return response.text()
  }, url)
}

/**
 * Remove a disposable Databrowser fixture after a test.  The seed contains
 * nested resources and individual tests may add more files, so list and
 * delete direct children before deleting the container itself.
 */
export async function removeDatabrowserResources (page: Page, containerUrl: string): Promise<void> {
  const listing = await authenticatedRequest(page, containerUrl)
  if (listing.status === 200) {
    const members = [...listing.text.matchAll(/<([^>]+)>/g)]
      .map(match => new URL(match[1], containerUrl).toString())
      .filter(member => member !== containerUrl &&
        member.startsWith(containerUrl) &&
        !member.slice(containerUrl.length).replace(/\/$/, '').includes('/'))
    for (const member of new Set(members)) {
      await removeDatabrowserResource(page, member)
    }
  } else if (listing.status !== 404) {
    throw new Error(`Could not list Databrowser fixture ${containerUrl}: HTTP ${listing.status}`)
  }
  await removeDatabrowserResource(page, containerUrl)
}

async function removeDatabrowserResource (page: Page, url: string): Promise<void> {
  const response = await authenticatedRequest(page, url, 'DELETE')
  if (![200, 204, 205, 404].includes(response.status)) {
    throw new Error(`Could not delete Databrowser fixture ${url}: HTTP ${response.status}`)
  }
}

async function authenticatedRequest (
  page: Page,
  url: string,
  method = 'GET'
): Promise<{ status: number, text: string }> {
  return page.evaluate(async ({ url, method }) => {
    const session = (window as typeof window & {
      SolidLogic?: { authSession?: { authFetch?: typeof fetch, fetch?: typeof fetch } }
    }).SolidLogic?.authSession
    const fetcher = session?.authFetch ?? session?.fetch
    if (!fetcher) throw new Error('The Databrowser test has no authenticated Solid session.')
    const response = await fetcher.call(session, url, {
      method,
      headers: method === 'GET' ? { accept: 'text/turtle, */*;q=0.5' } : undefined
    })
    return { status: response.status, text: method === 'GET' ? await response.text() : '' }
  }, { url, method })
}
