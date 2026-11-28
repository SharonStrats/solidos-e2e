import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '../../fixtures/test.js'
import { authenticateProfileOwner, loginOwnerFromPage } from '../../fixtures/authenticate-owner.js'
import { getLocalRuntime } from '../../fixtures/local-runtime.js'
import { seedDatabrowserResources, writeAuthenticatedResource, type DatabrowserSeed } from '../../fixtures/databrowser.js'

test('keeps document previews scrollable and wrapped in the pane mobile layout', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.setContent(`
    <div class="human-readable-pane human-readable-pane--document" data-layout="mobile"
      style="width: 320px; height: 180px">
      <div class="human-readable-document-container">
        <pre class="human-readable-document-frame human-readable-json-preview" tabindex="0"><span class="human-readable-json-key">"key"</span>: "${'x'.repeat(200)}"</pre>
      </div>
    </div>
    <div class="human-readable-pane human-readable-pane--document" data-layout="mobile"
      style="width: 320px; height: 180px">
      <div class="human-readable-document-container">
        <pre class="human-readable-document-frame human-readable-plain-text-preview">${'x'.repeat(200)}</pre>
      </div>
    </div>
    <div class="human-readable-pane human-readable-pane--document" data-layout="mobile"
      style="width: 320px; height: 180px">
      <div class="human-readable-document-container">
        <div class="human-readable-document-frame human-readable-markdown-preview"><h1>Heading</h1>${'x'.repeat(200)}</div>
      </div>
    </div>
  `)
  await page.addStyleTag({ content: readFileSync(new URL(
    '../../../solid-panes/src/humanReadable/humanReadablePane.css',
    import.meta.url
  ), 'utf8') })

  const json = page.locator('.human-readable-json-preview')
  await expect(json).toHaveCSS('white-space', 'pre-wrap')
  await expect(json).toHaveCSS('overflow-y', 'auto')
  await expect(json.locator('.human-readable-json-key')).toHaveCSS('font-weight', '600')
  expect(await json.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  for (const selector of ['.human-readable-plain-text-preview', '.human-readable-markdown-preview']) {
    const preview = page.locator(selector)
    await expect(preview).toHaveCSS('overflow-y', 'auto')
    expect(await preview.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  }
  await json.focus()
  await expect(json).toBeFocused()
})

test('shows PDF pages vertically and hides thumbnails on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 })
    await page.setContent('<div id="viewer"></div>')
    const styles = readFileSync(new URL(
      '../../../solid-panes/src/components/pdf-viewer/PdfViewier.styles.css',
      import.meta.url
    ), 'utf8')
    await page.locator('#viewer').evaluate((host, css) => {
      host.style.cssText = 'display: flex; width: 390px; height: 600px'
      const root = host.attachShadow({ mode: 'open' })
      const style = document.createElement('style')
      style.textContent = css
      root.appendChild(style)
      const viewer = document.createElement('section')
      viewer.className = 'pdf-viewer'
      viewer.innerHTML = `
        <div class="content">
          <main class="main"><div class="page"><canvas class="canvas" width="600" height="800"></canvas></div></main>
          <aside class="thumbnails"><div class="thumbnail-container">
            ${Array.from({ length: 10 }, (_, index) => `
              <button class="thumbnail" ${index === 0 ? 'aria-current="page"' : ''}>
                <div class="thumbnail-content">
                  <canvas class="thumbnail-canvas" width="108" height="144"></canvas>
                  <span class="thumbnail-label">${index + 1}</span>
                </div>
              </button>
            `).join('')}
          </div></aside>
        </div>`
      root.appendChild(viewer)
    }, styles)

    await expect(page.locator('#viewer .content')).toHaveCSS('flex-direction', 'column')
    await expect(page.locator('#viewer .thumbnails')).toBeHidden()
    await expect(page.locator('#viewer .page')).toBeVisible()
})

test('uses the pane registry mobile layout at a desktop viewport', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.setContent('<div id="viewer" data-layout="mobile"></div>')
    const styles = readFileSync(new URL(
      '../../../solid-panes/src/components/pdf-viewer/PdfViewier.styles.css',
      import.meta.url
    ), 'utf8')
    await page.locator('#viewer').evaluate((host, css) => {
      host.style.cssText = 'display: flex; width: 900px; height: 700px'
      const root = host.attachShadow({ mode: 'open' })
      const style = document.createElement('style')
      style.textContent = css
      root.appendChild(style)
      const viewer = document.createElement('section')
      viewer.className = 'pdf-viewer'
      viewer.innerHTML = `
        <div class="content">
          <main class="main">
            <div class="page"><canvas class="canvas" width="600" height="800"></canvas></div>
            <div class="page"><canvas class="canvas" width="600" height="800"></canvas></div>
          </main>
          <aside class="thumbnails"><div class="thumbnail-container">
            <button class="thumbnail"><div class="thumbnail-content">
              <canvas class="thumbnail-canvas" width="108" height="144"></canvas>
              <span class="thumbnail-label">1</span>
            </div></button>
          </div></aside>
        </div>`
      root.appendChild(viewer)
    }, styles)

    const viewer = page.locator('#viewer')
    await expect(viewer.locator('.content')).toHaveCSS('flex-direction', 'column')
    await expect(viewer.locator('.thumbnails')).toBeHidden()
    await expect(viewer.locator('.page').nth(0)).toBeVisible()
    await expect(viewer.locator('.page').nth(1)).toBeVisible()
})

test('keeps invalid JSON source visible while showing its error state', async ({ page }) => {
    await page.setContent(`
      <div class="human-readable-document-container">
        <div class="human-readable-document-status" data-visible="true" data-keep-frame="true">
          <solid-ui-error-state></solid-ui-error-state>
        </div>
        <pre class="human-readable-document-frame human-readable-json-preview" tabindex="0">{ "value": 01 }</pre>
      </div>
    `)
    await page.addStyleTag({ content: readFileSync(new URL(
      '../../../solid-panes/src/humanReadable/humanReadablePane.css',
      import.meta.url
    ), 'utf8') })

    const source = page.locator('.human-readable-json-preview')
    await expect(source).toBeVisible()
    await source.focus()
    await expect(source).toBeFocused()
    await expect(page.locator('.human-readable-document-status')).toBeVisible()
})

test('gives a mobile HTML preview a viewport-height frame', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.setContent(`
    <solid-ui-file-explorer-provider>
      <div class="paneDiv human-readable-pane human-readable-pane--iframe">
        <solid-panes-iframe-preview></solid-panes-iframe-preview>
      </div>
    </solid-ui-file-explorer-provider>
  `)
  await page.addStyleTag({ content: readFileSync(new URL(
    '../../../solid-panes/src/humanReadable/humanReadablePane.css',
    import.meta.url
  ), 'utf8') })
  await page.locator('solid-panes-iframe-preview').evaluate(host => {
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<style>:host { display: flex; flex: 1 1 0%; min-height: 0 } iframe { flex: 1 1 0% }</style><iframe></iframe>'
  })

  const preview = page.locator('solid-panes-iframe-preview iframe')
  await expect.poll(() => preview.evaluate(frame => frame.getBoundingClientRect().height))
    .toBeGreaterThanOrEqual(844)
})

test.describe('Human Readable renderers', () => {
  test.setTimeout(90_000)

  let seed: DatabrowserSeed

  test.beforeEach(async ({ page }) => {
    test.skip(
      process.env.E2E_RUN_HUMAN_READABLE !== 'true' ||
      process.env.E2E_RUN_LOCAL_PROFILE !== 'true' ||
      process.env.E2E_USE_LOCAL_RUNTIME !== 'true',
      'Run setup:local with E2E_RUN_HUMAN_READABLE, E2E_RUN_LOCAL_PROFILE and E2E_USE_LOCAL_RUNTIME enabled.'
    )

    const runtime = getLocalRuntime()
    await authenticateProfileOwner(page)
    seed = await seedDatabrowserResources(page, runtime.podUrl)
  })

  test('passes browser axe checks for document previews', async ({ page }) => {
    const scanPane = async () => {
      const results = await new AxeBuilder({ page })
        .include('.human-readable-pane')
        .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
        .analyze()
      expect(results.violations).toEqual([])
    }

    await loginOwnerFromPage(page, seed.markdownUrl)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('.human-readable-markdown-preview')).toContainText('Markdown heading')
    await scanPane()

    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(seed.textUrl, { waitUntil: 'domcontentloaded' })
    const plainText = page.locator('.human-readable-plain-text-preview')
    await expect(plainText).toHaveText('Databrowser E2E text document')
    await plainText.focus()
    await expect(plainText).toBeFocused()
    expect(await plainText.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await scanPane()

  })

  test('renders standalone image previews with an accessible label', async ({ page }) => {
    await page.goto(seed.imageUrl, { waitUntil: 'domcontentloaded' })

    const image = page.locator('img[alt="Image preview"]')
    await expect(image).toBeVisible()

    const results = await new AxeBuilder({ page })
      .include('img[alt="Image preview"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze()
    expect(results.violations).toEqual([])
  })

  test('renders Markdown and plain text without an iframe', async ({ page }) => {
    await page.goto(seed.markdownUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('.human-readable-markdown-preview')).toContainText('Markdown heading')
    await expect(page.locator('iframe[name="solidos-iframe-preview"]')).toHaveCount(0)

    await page.goto(seed.textUrl, { waitUntil: 'domcontentloaded' })
    const plainText = page.locator('.human-readable-plain-text-preview')
    await expect(plainText).toHaveText('Databrowser E2E text document')
    await expect(plainText).toHaveCSS('font-family', /monospace/)
    await expect(page.locator('iframe[name="solidos-iframe-preview"]')).toHaveCount(0)
  })

  test('renders JSON without an iframe', async ({ page }) => {
    await page.goto(seed.jsonUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('.human-readable-json-preview')).toContainText('"enabled": true')
    await expect(page.locator('iframe[name="solidos-iframe-preview"]')).toHaveCount(0)
  })

  test('previews JSON-LD as formatted, scrollable source on mobile', async ({ page }) => {
    const jsonLdUrl = new URL('document.jsonld', seed.containerUrl).toString()
    const longValue = 'readable'.repeat(30)
    await writeAuthenticatedResource(
      page,
      jsonLdUrl,
      JSON.stringify({ '@context': { name: 'http://schema.org/name' }, name: longValue }),
      'application/ld+json'
    )
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(jsonLdUrl, { waitUntil: 'domcontentloaded' })

    const json = page.locator('.human-readable-json-preview')
    await expect(json).toContainText('  "@context": {')
    await expect(json).toContainText(longValue)
    await expect(json).toHaveAttribute('tabindex', '0')
    await json.focus()
    await expect(json).toBeFocused()
    await expect.poll(() => json.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  })

  test('sanitizes unsafe Markdown markup while preserving safe content', async ({ page }) => {
    await page.goto(seed.unsafeMarkdownUrl, { waitUntil: 'domcontentloaded' })

    const markdown = page.locator('.human-readable-markdown-preview')
    await expect(markdown.locator('h2')).toHaveText('Safe heading')
    await expect(markdown.locator('script')).toHaveCount(0)
    await expect(markdown.locator('[onerror]')).toHaveCount(0)
    expect(await page.evaluate(() => (window as Window & { __humanReadableXss?: boolean }).__humanReadableXss)).toBeUndefined()
  })

  test('renders standard HTML in a sandboxed authenticated preview', async ({ page }) => {
    await page.goto(seed.standardHtmlUrl, { waitUntil: 'domcontentloaded' })

    const component = page.locator('solid-panes-iframe-preview')
    const preview = page.locator('iframe[name="solidos-iframe-preview"]')
    await expect(component).toBeVisible()
    await expect(component.locator('section')).toHaveAttribute('aria-label', 'Preview of Standard E2E HTML')
    await expect(preview).toHaveAttribute('srcdoc', /Standard HTML preview/)
    await expect(preview).toHaveAttribute(
      'sandbox',
      'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals'
    )
    await expect(preview).toHaveAttribute('title', 'Standard E2E HTML')
    await preview.focus()
    await expect.poll(() => preview.evaluate(frame => {
      const root = frame.getRootNode()
      return root instanceof ShadowRoot ? root.activeElement?.tagName : frame.ownerDocument?.activeElement?.tagName
    })).toBe('IFRAME')
    const height = await preview.evaluate(frame => frame.getBoundingClientRect().height)
    const componentHeight = await component.evaluate(element => element.getBoundingClientRect().height)
    expect(height).toBeGreaterThan(100)
    expect(height).toBeCloseTo(componentHeight, 0)
    const body = page.frameLocator('iframe[name="solidos-iframe-preview"]').locator('body')
    await expect.poll(() => body.evaluate(element =>
      element.scrollHeight > element.ownerDocument.documentElement.clientHeight
    )).toBe(true)
  })

  test('fills the mobile viewport height for an HTML preview', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(seed.standardHtmlUrl, { waitUntil: 'domcontentloaded' })

    const preview = page.locator('iframe[name="solidos-iframe-preview"]')
    await expect(preview).toHaveAttribute('srcdoc', /Standard HTML preview/)
    await expect.poll(() => preview.evaluate(frame => frame.getBoundingClientRect().height))
      .toBeGreaterThanOrEqual(844)
  })

  test('resolves relative HTML preview URLs against the source resource', async ({ page }) => {
    await page.goto(seed.relativeHtmlUrl, { waitUntil: 'domcontentloaded' })

    const preview = page.locator('iframe[name="solidos-iframe-preview"]')
    await expect(preview).toHaveAttribute('title', 'Relative E2E HTML')
    const srcdoc = await preview.getAttribute('srcdoc')
    expect(srcdoc).toContain(`<base href="${new URL('../assets/', seed.relativeHtmlUrl).href}">`)
  })

  test('renders Dokieli HTML through the isolated preview bridge', async ({ page }) => {
    await page.goto(seed.htmlUrl, { waitUntil: 'domcontentloaded' })

    const preview = page.locator('iframe[name="solidos-iframe-preview"]')
    await expect(preview).toHaveAttribute('srcdoc', /Databrowser E2E HTML preview/)
    await expect(preview).toHaveAttribute(
      'sandbox',
      'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals'
    )
    await expect(preview).toHaveAttribute('srcdoc', /data-solidos-preview-bridge="true"/)
  })

  test('renders the PDF viewer with responsive thumbnail navigation', async ({ page }) => {
    await page.goto(seed.pdfUrl, { waitUntil: 'domcontentloaded' })

    const viewer = page.locator('solid-panes-pdf-viewer')
    const main = viewer.locator('.main')
    const thumbnails = viewer.locator('.thumbnails')
    const canvas = viewer.locator('.canvas').first()
    const thumbnail = viewer.locator('.thumbnail').first()
    const thumbnailCanvas = thumbnail.locator('.thumbnail-canvas')
    const thumbnailLabel = thumbnail.locator('.thumbnail-label')

    await expect(viewer).toBeVisible()
    await expect.poll(() => canvas.evaluate(element => (element as HTMLCanvasElement).width)).toBeGreaterThan(0)
    await expect(thumbnail).toHaveAttribute('aria-current', 'page')
    await expect(thumbnailCanvas).toBeVisible()
    await expect(thumbnailCanvas).toHaveAttribute('aria-hidden', 'true')
    await expect(thumbnailLabel).toHaveText('1')
    await expect(main).toHaveAccessibleDescription(/PDF text and links are not accessible/)
    const selectedLabelContrast = await thumbnailLabel.evaluate(element => {
      const style = getComputedStyle(element)
      const luminance = (color: string) => {
        const channels = color.match(/\d+/g)
        if (!channels || channels.length < 3) throw new Error(`Unexpected color: ${color}`)
        const [red, green, blue] = channels.slice(0, 3).map(channel => {
          const value = Number(channel) / 255
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
      }
      const foreground = luminance(style.color)
      const background = luminance(style.backgroundColor)
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
    })
    expect(selectedLabelContrast).toBeGreaterThanOrEqual(4.5)

    const desktopLayout = await Promise.all([
      main.boundingBox(),
      thumbnails.boundingBox()
    ])
    if (!desktopLayout[0] || !desktopLayout[1]) throw new Error('PDF viewer layout is not visible')
    expect(desktopLayout[0].x).toBeLessThan(desktopLayout[1].x)
    expect(desktopLayout[0].y).toBeCloseTo(desktopLayout[1].y, 0)

    await main.focus()
    await expect(main).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(thumbnail).toBeFocused()
    const focusStyle = await thumbnail.evaluate(element => ({
      style: getComputedStyle(element).outlineStyle,
      width: parseFloat(getComputedStyle(element).outlineWidth),
      size: element.getBoundingClientRect().toJSON()
    }))
    expect(focusStyle.style).not.toBe('none')
    expect(focusStyle.width).toBeGreaterThanOrEqual(2)
    expect(focusStyle.size.width).toBeGreaterThanOrEqual(44)
    expect(focusStyle.size.height).toBeGreaterThanOrEqual(44)
    await page.keyboard.press('Tab')
    const secondThumbnail = viewer.locator('.thumbnail').nth(1)
    await expect(secondThumbnail).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(secondThumbnail).toHaveAttribute('aria-current', 'page')
    await expect(viewer.locator('.page').nth(1)).toBeVisible()

    await page.setViewportSize({ width: 390, height: 700 })
    await expect.poll(() => viewer.locator('.content').evaluate(element =>
      getComputedStyle(element).flexDirection
    )).toBe('column')
    await expect(thumbnails).toBeHidden()
    await expect.poll(() => viewer.locator('.page').count()).toBe(2)
    await expect.poll(() => viewer.locator('.page').evaluateAll(elements =>
      elements.every(element => getComputedStyle(element).display === 'block')
    )).toBe(true)
    const mobilePages = await viewer.locator('.page').evaluateAll(elements =>
      elements.map(element => element.getBoundingClientRect().y)
    )
    expect(mobilePages[1]).toBeGreaterThan(mobilePages[0])
    expect(await viewer.locator('.main').evaluate(element =>
      element.scrollWidth <= element.clientWidth
    )).toBe(true)
    await page.setViewportSize({ width: 320, height: 700 })
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  })

  test('keeps a long PDF thumbnail list within the page and scrollable', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    const pageCount = 12
    const contentObject = pageCount + 3
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 R`).join(' ')}] /Count ${pageCount} >>`,
      ...Array.from({ length: pageCount }, () =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObject} 0 R >>`
      ),
      '<< /Length 0 >>\nstream\n\nendstream'
    ]
    let pdf = '%PDF-1.4\n'
    const offsets = [0]
    objects.forEach((object, index) => {
      offsets.push(Buffer.byteLength(pdf))
      pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    })
    const xrefOffset = Buffer.byteLength(pdf)
    pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
    pdf += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
    pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
    await page.route(seed.pdfUrl, route => route.request().isNavigationRequest()
      ? route.continue()
      : route.fulfill({ contentType: 'application/pdf', body: pdf }))
    await page.goto(seed.pdfUrl, { waitUntil: 'domcontentloaded' })

    const viewer = page.locator('solid-panes-pdf-viewer')
    const rail = viewer.locator('.thumbnail-container')
    const thumbnails = rail.locator('.thumbnail')
    const canvas = viewer.locator('.canvas').first()
    await expect(thumbnails).toHaveCount(pageCount)
    await expect.poll(() => canvas.evaluate(element => (element as HTMLCanvasElement).width)).toBe(765)
    await expect.poll(() => thumbnails.last().locator('canvas').evaluate(element =>
      (element as HTMLCanvasElement).width
    )).toBe(110)
    const thumbnailBounds = await thumbnails.evaluateAll(elements => elements.map(element => {
      const button = element.getBoundingClientRect()
      const image = element.querySelector('canvas')!.getBoundingClientRect()
      const label = element.querySelector('.thumbnail-label')!.getBoundingClientRect()
      return { button: button.toJSON(), image: image.toJSON(), label: label.toJSON() }
    }))
    for (let index = 0; index < thumbnailBounds.length; index++) {
      const current = thumbnailBounds[index]
      expect(current.image.width).toBeGreaterThanOrEqual(80)
      expect(current.label.top - current.image.bottom).toBeGreaterThanOrEqual(8)
      expect(current.label.top - current.image.bottom).toBeLessThanOrEqual(10)
      expect(current.label.bottom).toBeLessThanOrEqual(current.button.bottom + 1)
      if (index > 0) {
        expect(current.image.top - thumbnailBounds[index - 1].label.bottom).toBeGreaterThanOrEqual(24)
        const buttonGap = current.button.top - thumbnailBounds[index - 1].button.bottom
        expect(buttonGap).toBeGreaterThanOrEqual(24)
        expect(buttonGap).toBeLessThanOrEqual(26)
      }
    }

    await expect(rail).toBeVisible()
    expect(await rail.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
    await rail.evaluate(element => {
      element.scrollTop = element.scrollHeight
    })
    await expect.poll(() => rail.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    await thumbnails.last().click()
    await expect(thumbnails.last()).toHaveAttribute('aria-current', 'page')
    await expect(viewer.locator('.page').last()).toBeVisible()

    await page.setViewportSize({ width: 1280, height: 700 })
    await expect(viewer).toBeVisible()
    expect(await rail.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
  })

  test('replaces the preview when navigating to a non-iframe resource', async ({ page }) => {
    await page.goto(seed.standardHtmlUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('iframe[name="solidos-iframe-preview"]')).toHaveCount(1)

    await page.goto(seed.textUrl, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('.human-readable-plain-text-preview')).toHaveText('Databrowser E2E text document')
    await expect(page.locator('iframe[name="solidos-iframe-preview"]')).toHaveCount(0)
  })
})
