import { DataFactory, Parser, Writer, type Quad } from 'n3'
import { expect, test } from '../../fixtures/test.js'
import { authenticateProfileOwner, authenticateSolidUser } from '../../fixtures/authenticate-owner.js'
import { acl, findAclUrl } from '../../fixtures/acl-verification.js'
import { getLocalRuntime } from '../../fixtures/local-runtime.js'
import { hasConfiguredViewerUser, ownerUser, viewerUser } from '../../fixtures/test-users.js'
import { openFolderPane } from '../../fixtures/open-folder-pane.js'

const foafAgent = 'http://xmlns.com/foaf/0.1/Agent'
const rdfType = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
const aclDefault = 'http://www.w3.org/ns/auth/acl#default'
const aclAgentGroup = 'http://www.w3.org/ns/auth/acl#agentGroup'
const aclAgentClass = 'http://www.w3.org/ns/auth/acl#agentClass'
const authenticatedAgent = 'http://www.w3.org/ns/auth/acl#AuthenticatedAgent'
const aclCondition = 'http://www.w3.org/ns/auth/acl#condition'
const aclDescription = 'http://www.w3.org/ns/auth/acl#description'

type SolidResponse = {
  status: number
  link: string | null
  body: string
}

type ResourceCase = {
  folderUrl?: string
  fileUrl: string
  aclUrl: string
}

type ScopePlanner = 'planGrant' | 'planGrantContainer' | 'planGrantContainerAndContents' | 'planGrantContainerContents'
type BrowserScopeAcl = Record<ScopePlanner, (
  folder: string,
  subject: { type: 'agent', iri: string },
  modes: Array<'Read' | 'Write'>
) => Promise<unknown>> & {
  planChangeContainerAccess: (
    folder: string,
    subject: { type: 'agent', iri: string },
    change: {
      previousScope: 'folder+contents'
      scope: 'folder' | 'contents'
      modes: Array<'Read' | 'Write'>
      authorizationIds: string[]
    }
  ) => Promise<unknown>
  applyPlan: (plan: unknown) => Promise<unknown>
}

function mainAccessDialog (page: import('@playwright/test').Page) {
  return page.locator('solid-ui-access-control-modal solid-ui-dialog dialog:not(.access-grants-general-info-dialog)')
}

async function seedScopeAcl (
  page: import('@playwright/test').Page,
  resource: ResourceCase,
  rules: string
): Promise<void> {
  const target = resource.folderUrl ?? resource.fileUrl
  const response = await solidRequest(page, resource.aclUrl, {
    method: 'PUT',
    headers: { 'content-type': 'text/turtle' },
    body: `@prefix acl: <http://www.w3.org/ns/auth/acl#>.
      <#owner> a acl:Authorization; acl:accessTo <${target}>;
        ${resource.folderUrl ? `acl:default <${target}>;` : ''}
        acl:agent <${ownerUser.webId}>; acl:mode acl:Read, acl:Write, acl:Control.
      ${rules}`
  })
  expect(response.status, response.body).toBeLessThan(300)
}

async function applyScopePlan (
  page: import('@playwright/test').Page,
  resource: ResourceCase,
  planner: ScopePlanner,
  modes: Array<'Read' | 'Write'>,
  contentType?: 'text/n3' | 'application/sparql-update'
): Promise<void> {
  if (contentType) {
    await page.route(resource.aclUrl, async route => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: { 'accept-patch': contentType } })
      } else {
        await route.continue()
      }
    })
  }
  const [response] = await Promise.all([
    page.waitForResponse(response => response.url() === resource.aclUrl && response.request().method() === 'PATCH'),
    page.evaluate(async ({ folder, webId, planner, modes }) => {
      const logic = (window as typeof window & {
        SolidLogic?: { solidLogicSingleton: { acl: BrowserScopeAcl } }
      }).SolidLogic?.solidLogicSingleton.acl
      if (!logic) throw new Error('The application ACL planner is unavailable.')
      const plan = await logic[planner](folder, { type: 'agent', iri: webId }, modes)
      await logic.applyPlan(plan)
    }, { folder: resource.folderUrl!, webId: viewerUser.webId, planner, modes })
  ])
  expect(response.ok(), `ACL PATCH returned HTTP ${response.status()}`).toBe(true)
  if (contentType) expect(response.request().headers()['content-type']).toBe(contentType)
}

function scopeRules (quads: Quad[], webId: string) {
  const subjects = quads.filter(item => item.predicate.value === acl.agent && item.object.value === webId)
    .map(item => item.subject)
  return subjects.map(subject => {
    const values = (predicate: string) => quads.filter(item =>
      item.subject.equals(subject) && item.predicate.value === predicate).map(item => item.object.value).sort()
    return {
      accessTo: values(acl.accessTo),
      defaults: values(aclDefault),
      modes: values(acl.mode),
      conditions: quads.filter(item => item.subject.equals(subject) && item.predicate.value === aclCondition)
        .map(item => item.object)
    }
  })
}

function classScopeRules (quads: Quad[], classIri: string) {
  const subjects = quads.filter(item => item.predicate.value === aclAgentClass && item.object.value === classIri)
    .map(item => item.subject)
  return subjects.map(subject => {
    const values = (predicate: string) => quads.filter(item =>
      item.subject.equals(subject) && item.predicate.value === predicate).map(item => item.object.value).sort()
    return {
      accessTo: values(acl.accessTo),
      defaults: values(aclDefault),
      modes: values(acl.mode)
    }
  })
}

async function solidRequest (page: import('@playwright/test').Page, url: string, init: RequestInit = {}): Promise<SolidResponse> {
  return page.evaluate(async ({ url, init }) => {
    const session = (window as typeof window & {
      SolidLogic?: { authSession?: { fetch?: typeof fetch, authFetch?: typeof fetch } }
    }).SolidLogic?.authSession
    const authenticatedFetch = session?.authFetch ?? session?.fetch
    if (!authenticatedFetch) throw new Error('No authenticated Solid session is available.')
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    try {
      const response = await authenticatedFetch.call(session, url, { ...init, signal: controller.signal })
      return {
        status: response.status,
        link: response.headers.get('link'),
        body: await response.text()
      }
    } catch (error) {
      throw new Error(`${init.method ?? 'GET'} ${url} failed${controller.signal.aborted ? ' after 15000ms' : ''}`, { cause: error })
    } finally {
      clearTimeout(timeout)
    }
  }, { url, init })
}

async function createResource (page: import('@playwright/test').Page, parentUrl: string, slug: string, body: string, contentType: string): Promise<string> {
  const url = new URL(slug, parentUrl).toString()
  const response = await solidRequest(page, url, {
    method: 'PUT',
    headers: { 'content-type': contentType },
    body
  })
  expect(response.status, `Could not create ${url}: ${response.body}`).toBeLessThan(300)
  return url
}

async function patchResource (page: import('@playwright/test').Page, url: string, body: string): Promise<void> {
  const response = await solidRequest(page, url, {
    method: 'PATCH',
    headers: { 'content-type': 'application/sparql-update' },
    body
  })
  expect(response.status, `Could not patch ${url}: ${response.body}`).toBeLessThan(300)
}

async function privateTypeIndexFromProfile (
  page: import('@playwright/test').Page,
  profileUrl: string,
  webId: string
): Promise<string> {
  const response = await solidRequest(page, profileUrl)
  expect(response.status, `Could not read profile ${profileUrl}: ${response.body}`).toBeLessThan(300)
  const profileQuads = new Parser({ baseIRI: profileUrl }).parse(response.body)
  const preferencesUrl = profileQuads.find(quad =>
    quad.subject.value === webId &&
    quad.predicate.value === 'http://www.w3.org/ns/pim/space#preferencesFile'
  )?.object.value
  expect(preferencesUrl, `Profile ${profileUrl} does not link to a preferences file`).toMatch(/^https?:\/\//)

  const preferencesResponse = await solidRequest(page, preferencesUrl as string)
  expect(preferencesResponse.status, `Could not read preferences ${preferencesUrl}: ${preferencesResponse.body}`)
    .toBeLessThan(300)
  const preferencesQuads = new Parser({ baseIRI: preferencesUrl as string }).parse(preferencesResponse.body)
  const privateTypeIndex = preferencesQuads.find(quad =>
    quad.subject.value === webId &&
    quad.predicate.value === 'http://www.w3.org/ns/solid/terms#privateTypeIndex'
  )?.object.value
  expect(privateTypeIndex, `Preferences ${preferencesUrl} do not link to a private type index`).toMatch(/^https?:\/\//)
  return privateTypeIndex as string
}

async function publicTypeIndexFromProfile (
  page: import('@playwright/test').Page,
  profileUrl: string,
  webId: string
): Promise<string> {
  const response = await solidRequest(page, profileUrl)
  expect(response.status, `Could not read profile ${profileUrl}: ${response.body}`).toBeLessThan(300)
  const profileQuads = new Parser({ baseIRI: profileUrl }).parse(response.body)
  const publicTypeIndex = profileQuads.find(quad =>
    quad.subject.value === webId &&
    quad.predicate.value === 'http://www.w3.org/ns/solid/terms#publicTypeIndex'
  )?.object.value
  expect(publicTypeIndex, `Profile ${profileUrl} does not link to a public type index`).toMatch(/^https?:\/\//)
  return publicTypeIndex as string
}

async function createFolder (page: import('@playwright/test').Page, parentUrl: string, slug: string): Promise<string> {
  const folderUrl = new URL(`${slug}/`, parentUrl).toString()
  const response = await solidRequest(page, parentUrl, {
    method: 'POST',
    headers: {
      'content-type': 'text/turtle',
      slug: `${slug}/`,
      link: '<http://www.w3.org/ns/ldp#BasicContainer>; rel="type"'
    },
    body: ' '
  })
  expect(response.status, `Could not create ${folderUrl}: ${response.body}`).toBeLessThan(300)
  return folderUrl
}

async function aclFor (page: import('@playwright/test').Page, resourceUrl: string): Promise<string> {
  // Resource bodies may be plain text; the Link header is enough to discover
  // the ACL and avoids asking the server to negotiate Turtle for that body.
  const response = await solidRequest(page, resourceUrl)
  expect(response.status, `Could not read ${resourceUrl}`).toBeLessThan(300)
  return findAclUrl({
    headers: () => ({ link: response.link || '' })
  } as never, resourceUrl)
}

async function readAcl (page: import('@playwright/test').Page, aclUrl: string): Promise<Quad[]> {
  const response = await solidRequest(page, aclUrl, { headers: { accept: 'text/turtle' } })
  if (response.status === 404) {
    return []
  }
  expect(response.status, `Could not read ACL ${aclUrl}`).toBeLessThan(300)
  return new Parser({ baseIRI: aclUrl }).parse(response.body)
}

function writeQuads (quads: Quad[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const writer = new Writer({ format: 'text/turtle' })
    writer.addQuads(quads)
    writer.end((error, result) => {
      if (error) {
        reject(error)
        return
      }
      if (result === undefined) {
        reject(new Error('The RDF writer did not return Turtle output.'))
        return
      }
      resolve(result)
    })
  })
}

async function grant (
  page: import('@playwright/test').Page,
  aclUrl: string,
  resourceUrl: string,
  agent: string,
  options: { defaultResource?: string, publicAgent?: boolean, modes?: string[], conditionDescription?: string } = {}
): Promise<void> {
  const { literal, namedNode, quad } = DataFactory
  const subject = namedNode(`${aclUrl}#e2e-${options.publicAgent ? 'public' : 'viewer'}`)
  const condition = namedNode(`${aclUrl}#e2e-condition`)
  const quads = await readAcl(page, aclUrl)
  if (quads.length === 0) {
    const ownerSubject = namedNode(`${aclUrl}#e2e-owner`)
    quads.push(
      quad(ownerSubject, namedNode(rdfType), namedNode('http://www.w3.org/ns/auth/acl#Authorization')),
      quad(ownerSubject, namedNode(acl.agent), namedNode(ownerUser.webId)),
      quad(ownerSubject, namedNode(acl.accessTo), namedNode(resourceUrl)),
      quad(ownerSubject, namedNode(acl.mode), namedNode(acl.read)),
      quad(ownerSubject, namedNode(acl.mode), namedNode(acl.write)),
      quad(ownerSubject, namedNode(acl.mode), namedNode(acl.control))
    )
    if (options.defaultResource) {
      quads.push(quad(ownerSubject, namedNode('http://www.w3.org/ns/auth/acl#default'), namedNode(options.defaultResource)))
    }
  }
  quads.push(
    quad(subject, namedNode(rdfType), namedNode('http://www.w3.org/ns/auth/acl#Authorization')),
    quad(subject, namedNode(acl.agent), namedNode(agent)),
    quad(subject, namedNode(acl.accessTo), namedNode(resourceUrl)),
    ...(options.modes ?? [acl.read]).map(mode =>
      quad(subject, namedNode(acl.mode), namedNode(mode)))
  )
  if (options.defaultResource) {
    quads.push(quad(subject, namedNode('http://www.w3.org/ns/auth/acl#default'), namedNode(options.defaultResource)))
  }
  if (options.conditionDescription) {
    quads.push(
      quad(subject, namedNode(aclCondition), condition),
      quad(condition, namedNode(aclDescription), literal(options.conditionDescription, 'en'))
    )
  }
  if (options.publicAgent) {
    quads.splice(quads.findIndex(item => item.subject.equals(subject) && item.predicate.value === acl.agent), 1)
    quads.push(quad(subject, namedNode('http://www.w3.org/ns/auth/acl#agentClass'), namedNode(foafAgent)))
  }
  const body = await writeQuads(quads)
  const response = await solidRequest(page, aclUrl, {
    method: 'PUT',
    headers: { 'content-type': 'text/turtle' },
    body
  })
  expect(response.status, `Could not write ACL ${aclUrl}: ${response.body}`).toBeLessThan(300)
}

async function cleanup (description: string, action: () => Promise<void>): Promise<void> {
  try {
    await action()
  } catch (error) {
    // Record cleanup errors without replacing an exception from the test body.
    expect.soft(error, description).toBeUndefined()
  }
}

async function closeViewerContext (context: import('@playwright/test').BrowserContext): Promise<void> {
  await cleanup('Could not close the viewer browser context', () => context.close())
}

async function dispose (page: import('@playwright/test').Page, resource: ResourceCase): Promise<void> {
  for (const url of [resource.fileUrl, resource.folderUrl].filter(Boolean) as string[]) {
    await cleanup(`Could not delete test resource ${url}`, async () => {
      const response = await solidRequest(page, url, { method: 'DELETE' })
      expect([200, 204, 205, 404], response.body).toContain(response.status)
    })
  }
}

async function makeFile (page: import('@playwright/test').Page, suffix: string): Promise<ResourceCase> {
  const runtime = getLocalRuntime()
  const fileUrl = await createResource(page, runtime.podUrl, `e2e-acl-${Date.now()}-${suffix}.txt`, 'ACL E2E', 'text/plain')
  return { fileUrl, aclUrl: await aclFor(page, fileUrl) }
}

async function makeFolderAndFile (page: import('@playwright/test').Page, suffix: string): Promise<ResourceCase> {
  const runtime = getLocalRuntime()
  const folderUrl = await createFolder(page, runtime.podUrl, `e2e-acl-${Date.now()}-${suffix}`)
  const fileUrl = await createResource(page, folderUrl, 'child.txt', 'ACL E2E child', 'text/plain')
  return { folderUrl, fileUrl, aclUrl: await aclFor(page, folderUrl) }
}

async function openManageAccessForFolder (page: import('@playwright/test').Page, folderUrl: string): Promise<void> {
  await openManageAccessForResource(page, folderUrl, true)
}

async function openManageAccessForResource (page: import('@playwright/test').Page, resourceUrl: string, container: boolean): Promise<void> {
  await page.reload({ waitUntil: 'domcontentloaded' })
  const root = getLocalRuntime().podUrl
  await openFolderPane(page, root)
  if (!resourceUrl.startsWith(root)) throw new Error(`Resource ${resourceUrl} is outside the disposable pod.`)
  const parentSegments = resourceUrl.slice(root.length).replace(/\/$/, '').split('/').slice(0, -1)
  let parentUrl = root
  for (const segment of parentSegments) {
    parentUrl = new URL(`${segment}/`, parentUrl).toString()
    await page.locator(`folder-pane-container li[data-resource-id][about="<${parentUrl}>"] button.resource-open-button`).click()
  }
  const resource = page.locator('folder-pane-container').locator(`li[data-resource-id][about="<${resourceUrl}>"]`)
  await expect(resource).toBeVisible()
  await resource.getByTitle('More options').click()
  if (container) {
    const manageAccess = resource.getByRole('menuitem', { name: 'Manage Access', exact: true })
    await expect(manageAccess).toBeVisible()
    await manageAccess.click()
  } else {
    const view = resource.getByRole('menuitem', { name: 'View', exact: true })
    await expect(view).toBeVisible()
    await view.click()
    const manageAccess = page.locator('solid-ui-file-explorer-header').getByTitle('Manage Access', { exact: true })
    await expect(manageAccess).toBeVisible()
    await manageAccess.click()
  }
  await expect(mainAccessDialog(page)).toBeVisible()
  await expect(page.locator('solid-ui-access-control-modal solid-ui-combobox input[role="combobox"]').first()).toBeEnabled()
}

const accessRoles = ['Viewer', 'Commenter', 'Appender', 'Owner', 'Admin', 'Editor'] as const
const accessRoleModes: Record<typeof accessRoles[number], string[]> = {
  Viewer: [acl.read],
  Commenter: [acl.read, 'http://www.w3.org/ns/auth/acl#Append'],
  Appender: ['http://www.w3.org/ns/auth/acl#Append'],
  Owner: [acl.read, acl.write, acl.control],
  Admin: [acl.read, acl.control],
  Editor: [acl.read, acl.write]
}

async function selectRole (input: import('@playwright/test').Locator, role: string): Promise<void> {
  await input.click()
  await input.page().getByRole('option', {
    name: role === 'No Access' ? /^(No Access|Remove)$/ : role,
    exact: true
  }).click()
  await expect(input).toHaveValue(role === 'No Access' ? /^(No Access|Remove)$/ : role)
}

async function selectAddedAccessRole (input: import('@playwright/test').Locator, role: string): Promise<void> {
  await input.click()
  await input.page().getByRole('option', {
    name: role,
    exact: true
  }).click()
  await expect(input).toHaveValue('No Access')
}

async function selectPublicRole (
  input: import('@playwright/test').Locator,
  role: 'No Access' | 'Viewer' | 'Commenter' | 'Appender' | 'Editor'
): Promise<void> {
  await selectRole(input, role)
}

async function selectScope (input: import('@playwright/test').Locator, scope: 'Folder Only' | 'Contents Only'): Promise<void> {
  await input.click()
  await input.page().getByRole('option', { name: scope, exact: true }).click()
  await expect(input).toHaveValue(scope)
}

async function selectGeneralScope (
  input: import('@playwright/test').Locator,
  scope: 'Folder And Contents' | 'Folder Only' | 'Contents Only'
): Promise<void> {
  await input.click()
  await input.page().getByRole('option', { name: scope, exact: true }).click()
  await expect(input).toHaveValue(scope)
}

async function selectAgentGrant (
  page: import('@playwright/test').Page,
  webId: string,
  role = 'Viewer'
): Promise<void> {
  const inputs = page.locator('solid-ui-access-control-modal solid-ui-combobox input[role="combobox"]')
  await expect(inputs.first()).toBeVisible()
  await inputs.first().fill(webId)
  const principalOptions = page.locator('solid-ui-access-control-modal solid-ui-combobox.access-principal-combobox [role="option"]')
  await expect.poll(() => principalOptions.count(), {
    timeout: 10_000,
    message: 'The access target did not produce an access-target option'
  }).toBeGreaterThan(0)
  await inputs.first().press('ArrowDown')
  await inputs.first().press('Enter')
  await expect(page.locator('solid-ui-access-control-modal .access-grants-pending-item')).toHaveCount(1)
  const roleInput = page.locator('solid-ui-access-control-modal solid-ui-combobox.access-role-select--top input')
  await roleInput.click()
  await page.getByRole('option', { name: role, exact: true }).click()
  await expect(page.locator('solid-ui-access-control-modal .access-grants-pending-item')).toHaveCount(0)
  await expect.poll(() => page.locator('solid-ui-access-control-shared-access').evaluate((node, { webId, role }) =>
    (node as HTMLElement & {
      accessGrantViewModels: Array<{ role: string, subjects: Array<{ iri: string }> }>
    }).accessGrantViewModels.some(entry =>
      entry.role === role && entry.subjects.some(subject => subject.iri === webId)),
  { webId, role })).toBe(true)
}

async function selectViewerGrant (page: import('@playwright/test').Page, role = 'Viewer'): Promise<void> {
  await selectAgentGrant(page, viewerUser.webId, role)
}

async function assertAgentGrant (
  page: import('@playwright/test').Page,
  aclUrl: string,
  resourceUrl: string,
  modes: string[],
  defaultResource?: string
): Promise<void> {
  const quads = await readAcl(page, aclUrl)
  const subject = quads.find(item =>
    item.predicate.value === acl.agent &&
    item.object.value === viewerUser.webId &&
    quads.some(candidate =>
      candidate.subject.equals(item.subject) &&
      candidate.predicate.value === acl.accessTo &&
      candidate.object.value === resourceUrl
    )
  )?.subject
  expect(subject, `No viewer grant for ${resourceUrl}`).toBeTruthy()
  const actualModes = quads
    .filter(item => item.subject.equals(subject!) && item.predicate.value === acl.mode)
    .map(item => item.object.value)
    .sort()
  expect(actualModes).toEqual([...modes].sort())
  if (defaultResource) {
    expect(quads.some(item =>
      item.subject.equals(subject!) &&
      item.predicate.value === aclDefault &&
      item.object.value === defaultResource
    )).toBe(true)
  }
}

async function assertNoAgentGrant (
  page: import('@playwright/test').Page,
  aclUrl: string,
  resourceUrl: string
): Promise<void> {
  const quads = await readAcl(page, aclUrl)
  const active = scopeRules(quads, viewerUser.webId).filter(rule =>
    rule.accessTo.includes(resourceUrl) || rule.defaults.includes(resourceUrl))
  expect(active).toEqual([])
}

async function saveContainerScope (
  page: import('@playwright/test').Page,
  scope: 'folder+contents' | 'folder' | 'contents' = 'folder+contents'
): Promise<void> {
  if (scope !== 'folder+contents') {
    const scopeLabel = scope === 'folder' ? 'Folder Only' : 'Contents Only'
    await selectScope(
      page.locator('solid-ui-access-control-shared-access solid-ui-combobox.access-scope-select input[role="combobox"]').last(),
      scopeLabel
    )
  }
  await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
  await expect(mainAccessDialog(page)).toHaveCount(0)
}

async function assertViewerScope (
  page: import('@playwright/test').Page,
  aclUrl: string,
  folderUrl: string,
  scope: 'folder+contents' | 'folder' | 'contents'
): Promise<void> {
  const quads = await readAcl(page, aclUrl)
  const viewerSubjects = new Set(quads
    .filter(item => item.predicate.value === acl.agent && item.object.value === viewerUser.webId)
    .map(item => item.subject.value))
  const hasPredicate = (predicate: string): boolean => quads.some(item =>
    viewerSubjects.has(item.subject.value) &&
    item.predicate.value === predicate &&
    item.object.value === folderUrl
  )
  expect(hasPredicate(acl.accessTo)).toBe(true)
  expect(hasPredicate('http://www.w3.org/ns/auth/acl#default')).toBe(scope !== 'folder')
}

async function assertViewerAuthorization (
  ownerPage: import('@playwright/test').Page,
  viewerPage: import('@playwright/test').Page,
  resource: ResourceCase,
  expected: { folder: boolean, child: boolean }
): Promise<void> {
  const folderRead = await solidRequest(viewerPage, resource.folderUrl!)
  const childRead = await solidRequest(viewerPage, resource.fileUrl)
  expect(folderRead.status >= 200 && folderRead.status < 300).toBe(expected.folder)
  expect(childRead.status >= 200 && childRead.status < 300).toBe(expected.child)
  for (const url of [resource.folderUrl!, resource.fileUrl]) {
    const write = await solidRequest(viewerPage, url, {
      method: 'PUT',
      headers: { 'content-type': 'text/plain' },
      body: 'viewer must not write'
    })
    expect([401, 403, 405]).toContain(write.status)
  }
  // Keep the owner session live through the authorization assertions so the
  // test can still dispose the resources if the viewer request fails.
  expect(await solidRequest(ownerPage, resource.folderUrl!).then(response => response.status)).toBe(200)
}

test.describe('server-side ACL authorization', () => {
  // Run sequentially without skipping independent scenarios after a failure.
  test.describe.configure({ mode: 'default' })
  test.use({ actionTimeout: 15_000, navigationTimeout: 30_000 })
  test.setTimeout(180_000)

  test.beforeEach(async () => {
    test.skip(
      process.env.E2E_RUN_ACCESS_CONTROL_SERVER !== 'true',
      'Set E2E_RUN_ACCESS_CONTROL_SERVER=true to run server-side ACL authorization coverage.'
    )
  })

  test.beforeEach(async ({ page, viewer }) => {
    if (!hasConfiguredViewerUser()) {
      throw new Error('Server-side ACL tests require viewer credentials. Run setup:local for the default localhost:3100 runtime, or set E2E_VIEWER_* for an external server.')
    }
    await authenticateSolidUser(page, ownerUser)
  })

  test('allows a granted viewer to read a file but rejects writes', async ({ page, viewer }) => {
    const resource = await makeFile(page, 'viewer')
    try {
      await grant(page, resource.aclUrl, resource.fileUrl, viewerUser.webId)
      const viewerContext = await page.context().browser()?.newContext()
      if (!viewerContext) throw new Error('Could not create a viewer browser context.')
      const viewerPage = await viewerContext.newPage()
      try {
        await authenticateSolidUser(viewerPage, viewer)
        const read = await solidRequest(viewerPage, resource.fileUrl)
        expect(read.status).toBe(200)
        const write = await solidRequest(viewerPage, resource.fileUrl, {
          method: 'PUT',
          headers: { 'content-type': 'text/plain' },
          body: 'viewer must not write'
        })
        expect([401, 403, 405]).toContain(write.status)
      } finally {
        await closeViewerContext(viewerContext)
      }
    } finally {
      await dispose(page, resource)
    }
  })

  for (const scenario of [
    {
      name: 'default Folder and contents',
      scope: 'folder+contents' as const,
      authorization: { folder: true, child: true }
    }
  ]) {
    test(`applies the UI ${scenario.name} scope and enforces it`, async ({ page, viewer }) => {
      const runtime = getLocalRuntime()
      const folderUrl = await createFolder(page, runtime.podUrl, `e2e-acl-${Date.now()}-${scenario.scope.replace('+', '-')}`)
      const resource: ResourceCase = {
        folderUrl,
        fileUrl: '',
        aclUrl: await aclFor(page, folderUrl)
      }
      const viewerContext = await page.context().browser()?.newContext()
      if (!viewerContext) throw new Error('Could not create a viewer browser context.')
      const viewerPage = await viewerContext.newPage()
      try {
        await openManageAccessForFolder(page, folderUrl)
        await selectViewerGrant(page)
        await saveContainerScope(page, scenario.scope)
        await assertViewerScope(page, resource.aclUrl, folderUrl, scenario.scope)

        resource.fileUrl = await createResource(page, folderUrl, 'child.txt', 'ACL UI scope child', 'text/plain')
        await authenticateSolidUser(viewerPage, viewer)
        await assertViewerAuthorization(page, viewerPage, resource, scenario.authorization)
      } finally {
        await closeViewerContext(viewerContext)
        await dispose(page, resource)
      }
    })
  }

  test('enforces contents-only access and removes folder access when changing scope', async ({ page, viewer }) => {
    const resource = await makeFolderAndFile(page, 'contents-only')
    const viewerContext = await page.context().browser()?.newContext()
    if (!viewerContext) throw new Error('Could not create a viewer browser context.')
    const viewerPage = await viewerContext.newPage()

    try {
      await openManageAccessForFolder(page, resource.folderUrl!)
      const advanced = page.getByRole('switch', { name: 'Advanced', exact: true })
      if (await advanced.getAttribute('aria-checked') === 'false') await advanced.click()
      await selectViewerGrant(page)
      await saveContainerScope(page, 'folder')

      await authenticateSolidUser(viewerPage, viewer)
      await assertViewerAuthorization(page, viewerPage, resource, { folder: true, child: false })

      await openManageAccessForFolder(page, resource.folderUrl!)
      const viewerRow = page.locator('solid-ui-access-control-shared-access .access-grants-list li')
        .filter({ hasText: 'E2E Viewer' })
      await expect(viewerRow).toHaveCount(1)
      await selectScope(viewerRow.locator('.access-scope-select input[role="combobox"]'), 'Contents Only')
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(mainAccessDialog(page)).toHaveCount(0)

      await assertViewerAuthorization(page, viewerPage, resource, { folder: false, child: true })
      const rules = await readAcl(page, resource.aclUrl)
      const viewerSubjects = new Set(rules
        .filter(item => item.predicate.value === acl.agent && item.object.value === viewerUser.webId)
        .map(item => item.subject.value))
      expect(rules.some(item =>
        viewerSubjects.has(item.subject.value) &&
        item.predicate.value === acl.accessTo &&
        item.object.value === resource.folderUrl
      )).toBe(false)
      expect(rules.some(item =>
        viewerSubjects.has(item.subject.value) &&
        item.predicate.value === aclDefault &&
        item.object.value === resource.folderUrl
      )).toBe(true)
    } finally {
      await closeViewerContext(viewerContext)
      await dispose(page, resource)
    }
  })

  test('adds the missing folder access when upgrading contents-only access to combined access', async ({ page, viewer }) => {
    const resource = await makeFolderAndFile(page, 'contents-to-combined')
    const viewerContext = await page.context().browser()?.newContext()
    if (!viewerContext) throw new Error('Could not create a viewer browser context.')
    const viewerPage = await viewerContext.newPage()

    try {
      await openManageAccessForFolder(page, resource.folderUrl!)
      const advanced = page.getByRole('switch', { name: 'Advanced', exact: true })
      if (await advanced.getAttribute('aria-checked') === 'false') await advanced.click()
      await selectViewerGrant(page)
      await saveContainerScope(page, 'contents')

      await authenticateSolidUser(viewerPage, viewer)
      await assertViewerAuthorization(page, viewerPage, resource, { folder: false, child: true })

      await openManageAccessForFolder(page, resource.folderUrl!)
      const currentAdvanced = page.getByRole('switch', { name: 'Advanced', exact: true })
      if (await currentAdvanced.getAttribute('aria-checked') === 'false') await currentAdvanced.click()
      await selectViewerGrant(page)
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(mainAccessDialog(page)).toHaveCount(0)

      await assertViewerAuthorization(page, viewerPage, resource, { folder: true, child: true })
      await assertViewerScope(page, resource.aclUrl, resource.folderUrl!, 'folder+contents')
    } finally {
      await closeViewerContext(viewerContext)
      await dispose(page, resource)
    }
  })

  for (const scenario of [
    { existing: 'folder', existingLabel: 'Folder Only', addition: 'Contents Only' },
    { existing: 'contents', existingLabel: 'Contents Only', addition: 'Folder Only' }
  ] as const) {
    test(`adds complementary ${scenario.addition} access beside a conditional ${scenario.existingLabel} grant`, async ({ page }) => {
      const resource = await makeFolderAndFile(page, `conditional-complement-${scenario.existing}`)
      const folder = resource.folderUrl!
      try {
        await seedScopeAcl(page, resource, `
          <#viewer> a acl:Authorization;
            ${scenario.existing === 'folder' ? `acl:accessTo <${folder}>;` : `acl:default <${folder}>;`}
            acl:agent <${viewerUser.webId}>; acl:mode acl:Read; acl:condition <#condition>.
          <#condition> acl:description "trusted client only".`)
        const before = scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)
        expect(before).toHaveLength(1)
        await openManageAccessForFolder(page, folder)
        const advanced = page.getByRole('switch', { name: 'Advanced', exact: true })
        if (await advanced.getAttribute('aria-checked') === 'false') await advanced.click()
        const shared = page.locator('solid-ui-access-control-shared-access')
        const conditional = shared.locator('.access-grants-list li')
          .filter({ has: page.locator('.access-role-readonly') })
        await expect(conditional).toHaveCount(1)
        await expect(conditional.locator('.access-scope-select input')).toHaveValue(scenario.existingLabel)
        await expect(conditional.locator('.access-scope-select input')).toBeDisabled()

        await selectViewerGrant(page, 'Editor')
        const viewerScopes = await shared.evaluate((node, webId) => (node as HTMLElement & {
          accessGrantViewModels: Array<{ subjects: Array<{ iri: string }>, scope?: string }>
        }).accessGrantViewModels.filter(entry => entry.subjects.some(subject => subject.iri === webId))
          .map(entry => entry.scope), viewerUser.webId)
        expect(viewerScopes).toEqual(expect.arrayContaining(['folder', 'contents']))
        await saveContainerScope(page)

        const stored = await readAcl(page, resource.aclUrl)
        const rules = scopeRules(stored, viewerUser.webId)
        expect(rules).toHaveLength(2)
        expect(rules).toContainEqual(before[0])
        expect(rules).toContainEqual({
          accessTo: scenario.existing === 'contents' ? [folder] : [],
          defaults: scenario.existing === 'folder' ? [folder] : [],
          modes: [acl.read, acl.write].sort(),
          conditions: scenario.existing === 'folder' ? before[0].conditions : []
        })
        expect(stored.some(item =>
          item.subject.value === `${resource.aclUrl}#condition` &&
          item.predicate.value === aclDescription &&
          item.object.value === 'trusted client only'
        )).toBe(true)
      } finally {
        await dispose(page, resource)
      }
    })
  }

  test('replaces combined access and preserves independently edited folder and contents grants', async ({ page, viewer }) => {
    const resource = await makeFolderAndFile(page, 'split-scopes')
    const folderUrl = resource.folderUrl!
    const viewerContext = await page.context().browser()?.newContext()
    if (!viewerContext) throw new Error('Could not create a viewer browser context.')
    const viewerPage = await viewerContext.newPage()
    const shared = page.locator('solid-ui-access-control-shared-access')
    const viewerRow = async (scope: string) => {
      const indexForScope = () => shared.evaluate((node, { webId, scope }) => {
        const entries = (node as HTMLElement & {
          accessGrantViewModels: Array<{ subjects: Array<{ iri: string }>, scope?: string }>
        }).accessGrantViewModels.filter(entry => entry.subjects.length > 0)
        return entries.findIndex(entry => entry.scope === scope && entry.subjects.some(subject => subject.iri === webId))
      }, { webId: viewerUser.webId, scope })
      await expect.poll(indexForScope).toBeGreaterThanOrEqual(0)
      return shared.locator('.access-grants-list li').nth(await indexForScope())
    }
    const viewerRules = async () => {
      const quads = await readAcl(page, resource.aclUrl)
      const ids = new Set(quads.filter(item =>
        item.predicate.value === acl.agent && item.object.value === viewerUser.webId).map(item => item.subject.value))
      return [...ids].map(id => ({
        accessTo: quads.filter(item => item.subject.value === id && item.predicate.value === acl.accessTo).map(item => item.object.value),
        defaults: quads.filter(item => item.subject.value === id && item.predicate.value === aclDefault).map(item => item.object.value),
        modes: quads.filter(item => item.subject.value === id && item.predicate.value === acl.mode).map(item => item.object.value).sort()
      })).filter(rule => rule.accessTo.includes(folderUrl) || rule.defaults.includes(folderUrl))
    }

    try {
      await openManageAccessForFolder(page, folderUrl)
      await selectViewerGrant(page)
      await saveContainerScope(page, 'folder+contents')

      await openManageAccessForFolder(page, folderUrl)
      const advanced = page.getByRole('switch', { name: 'Advanced', exact: true })
      if (await advanced.getAttribute('aria-checked') === 'false') await advanced.click()
      const combined = await viewerRow('folder+contents')
      await combined.locator('.access-scope-select input').click()
      await page.getByRole('option', { name: 'Folder Only', exact: true }).click()
      await saveContainerScope(page, 'folder+contents')
      expect(await viewerRules()).toEqual([{ accessTo: [folderUrl], defaults: [], modes: [acl.read] }])
      await authenticateSolidUser(viewerPage, viewer)
      await assertViewerAuthorization(page, viewerPage, resource, { folder: true, child: false })

      await openManageAccessForFolder(page, folderUrl)
      await selectViewerGrant(page, 'Editor')
      await viewerRow('folder')
      await viewerRow('contents')
      await saveContainerScope(page, 'folder+contents')
      expect(await viewerRules()).toEqual(expect.arrayContaining([
        { accessTo: [folderUrl], defaults: [], modes: [acl.read] },
        { accessTo: [], defaults: [folderUrl], modes: [acl.read, acl.write].sort() }
      ]))
      expect(await viewerRules()).toHaveLength(2)

      await openManageAccessForFolder(page, folderUrl)
      const folder = await viewerRow('folder')
      await selectRole(folder.locator('.access-grants-role input'), 'Appender')
      await saveContainerScope(page, 'folder+contents')
      expect(await viewerRules()).toEqual(expect.arrayContaining([
        { accessTo: [folderUrl], defaults: [], modes: [accessRoleModes.Appender[0]] },
        { accessTo: [], defaults: [folderUrl], modes: [acl.read, acl.write].sort() }
      ]))

      await openManageAccessForFolder(page, folderUrl)
      const contents = await viewerRow('contents')
      await selectRole(contents.locator('.access-grants-role input'), 'No Access')
      await saveContainerScope(page, 'folder+contents')
      expect(await viewerRules()).toEqual([{ accessTo: [folderUrl], defaults: [], modes: [accessRoleModes.Appender[0]] }])

      await openManageAccessForFolder(page, folderUrl)
      await selectViewerGrant(page, 'Editor')
      await saveContainerScope(page, 'folder+contents')
      await openManageAccessForFolder(page, folderUrl)
      const restoredFolder = await viewerRow('folder')
      await selectRole(restoredFolder.locator('.access-grants-role input'), 'No Access')
      await saveContainerScope(page, 'folder+contents')
      expect(await viewerRules()).toEqual([{ accessTo: [], defaults: [folderUrl], modes: [acl.read, acl.write].sort() }])
    } finally {
      await closeViewerContext(viewerContext)
      await dispose(page, resource)
    }
  })

  for (const conditioned of [false, true]) {
  test(`preserves swapped folder and contents scopes for one subject (conditioned: ${conditioned})`, async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'swap-independent-scopes')
    const folderUrl = resource.folderUrl!
    const shared = page.locator('solid-ui-access-control-shared-access')
    const rowForScope = async (scope: 'folder' | 'contents') => {
      const index = await shared.evaluate((node, { webId, scope }) => {
        const entries = (node as HTMLElement & {
          accessGrantViewModels: Array<{ subjects: Array<{ iri: string }>, initialScope?: string }>
        }).accessGrantViewModels
        return entries.findIndex(entry =>
          entry.initialScope === scope && entry.subjects.some(subject => subject.iri === webId))
      }, { webId: viewerUser.webId, scope })
      expect(index, `Missing ${scope} row for the viewer`).toBeGreaterThanOrEqual(0)
      return shared.locator('.access-grants-list li').nth(index)
    }

    try {
      await seedScopeAcl(page, resource, `
        <#viewer-folder> a acl:Authorization;
          acl:accessTo <${folderUrl}>;
          acl:agent <${viewerUser.webId}>;
          acl:mode acl:Read${conditioned ? '; acl:condition <#folder-condition>' : ''}.
        <#viewer-contents> a acl:Authorization;
          acl:default <${folderUrl}>;
          acl:agent <${viewerUser.webId}>;
          acl:mode acl:Read, acl:Write${conditioned ? '; acl:condition <#contents-condition>' : ''}.
        ${conditioned ? '<#folder-condition> acl:description "folder". <#contents-condition> acl:description "contents".' : ''}
      `)
      await openManageAccessForFolder(page, folderUrl)
      const advanced = page.getByRole('switch', { name: 'Advanced', exact: true })
      if (await advanced.getAttribute('aria-checked') === 'false') await advanced.click()

      const folderRow = await rowForScope('folder')
      const contentsRow = await rowForScope('contents')
      if (conditioned) {
        // Conditional grants are read-only, so their scopes cannot be swapped and must survive an unrelated save.
        const sorted = (rules: ReturnType<typeof scopeRules>) => rules.map(rule => JSON.stringify(rule)).sort()
        const before = sorted(scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId))
        for (const row of [folderRow, contentsRow]) {
          await expect(row.locator('.access-scope-select input[role="combobox"]')).toBeDisabled()
          await expect(row.locator('.access-role-readonly')).toBeVisible()
          await expect(row.locator('.access-grants-role input')).toHaveCount(0)
        }
        await selectPublicRole(page.locator('.access-role-select--public input'), 'Viewer')
        await saveContainerScope(page, 'folder+contents')
        expect(sorted(scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId))).toEqual(before)
        return
      }
      await selectScope(folderRow.locator('.access-scope-select input[role="combobox"]'), 'Contents Only')
      await selectScope(contentsRow.locator('.access-scope-select input[role="combobox"]'), 'Folder Only')
      await saveContainerScope(page, 'folder+contents')

      const rules = scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)
      expect(rules).toHaveLength(2)
      const folder = rules.find(rule => rule.accessTo.includes(folderUrl))
      const contents = rules.find(rule => rule.defaults.includes(folderUrl))
      expect(folder).toMatchObject({ accessTo: [folderUrl], defaults: [], modes: [acl.read, acl.write] })
      expect(contents).toMatchObject({ accessTo: [], defaults: [folderUrl], modes: [acl.read] })
      expect(folder?.conditions).toEqual([])
      expect(contents?.conditions).toEqual([])
    } finally {
      await dispose(page, resource)
    }
  })
  }

  test('leaves both scope rules unchanged when a swap patch is rejected', async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'rejected-scope-swap')
    const folderUrl = resource.folderUrl!
    const shared = page.locator('solid-ui-access-control-shared-access')
    try {
      await seedScopeAcl(page, resource, `
        <#folder> a acl:Authorization; acl:accessTo <${folderUrl}>;
          acl:agent <${viewerUser.webId}>; acl:mode acl:Read.
        <#contents> a acl:Authorization; acl:default <${folderUrl}>;
          acl:agent <${viewerUser.webId}>; acl:mode acl:Read, acl:Write.`)
      const before = scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)
      await openManageAccessForFolder(page, folderUrl)
      const advanced = page.getByRole('switch', { name: 'Advanced', exact: true })
      if (await advanced.getAttribute('aria-checked') === 'false') await advanced.click()
      const rowIndex = async (initialScope: string) => shared.evaluate((node, { initialScope, webId }) => {
        const entries = (node as HTMLElement & {
          accessGrantViewModels: Array<{ initialScope?: string, subjects: Array<{ iri: string }> }>
        }).accessGrantViewModels
        return entries.findIndex(entry =>
          entry.initialScope === initialScope && entry.subjects.some(subject => subject.iri === webId))
      }, { initialScope, webId: viewerUser.webId })
      const folderIndex = await rowIndex('folder')
      expect(folderIndex).toBeGreaterThanOrEqual(0)
      await selectScope(shared.locator('.access-grants-list li').nth(folderIndex).locator('.access-scope-select input'), 'Contents Only')
      const contentsIndex = await rowIndex('contents')
      expect(contentsIndex).toBeGreaterThanOrEqual(0)
      await selectScope(shared.locator('.access-grants-list li').nth(contentsIndex).locator('.access-scope-select input'), 'Folder Only')
      let patchAttempts = 0
      await page.route(resource.aclUrl, async route => {
        if (route.request().method() === 'PATCH') {
          patchAttempts += 1
          await route.fulfill({ status: 409, body: 'Swap rejected' })
        } else await route.continue()
      })
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(page.getByText('Some access changes could not be saved', { exact: true })).toBeVisible()
      expect(patchAttempts).toBe(1)
      expect(scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)).toEqual(before)
      await expect(mainAccessDialog(page)).toBeVisible()
    } finally {
      await page.unroute(resource.aclUrl)
      await dispose(page, resource)
    }
  })

  test('blocks removing the last owner until an owner or admin is retained', async ({ page }) => {
    const resource = await makeFile(page, 'owner-required')
    try {
      await seedScopeAcl(page, resource, '')
      await openManageAccessForResource(page, resource.fileUrl, false)
      const shared = page.locator('solid-ui-access-control-shared-access')
      const ownerIndex = await shared.evaluate((node, webId) => {
        const entries = (node as HTMLElement & {
          accessGrantViewModels: Array<{ subjects: Array<{ iri: string }> }>
        }).accessGrantViewModels
        return entries.findIndex(entry => entry.subjects.some(subject => subject.iri === webId))
      }, ownerUser.webId)
      expect(ownerIndex, 'Missing owner row').toBeGreaterThanOrEqual(0)
      const ownerRole = shared.locator('.access-grants-list li').nth(ownerIndex).locator('.access-grants-role input')
      await selectRole(ownerRole, 'Viewer')

      let patchAttempts = 0
      await page.route(resource.aclUrl, async route => {
        if (route.request().method() === 'PATCH') patchAttempts++
        await route.continue()
      })
      await page.setViewportSize({ width: 375, height: 900 })
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(mainAccessDialog(page)).toBeVisible()
      const saveErrors = page.locator('solid-ui-access-control-errors')
      await expect(saveErrors).not.toContainText('Owner')
      await expect(saveErrors).toContainText('An owner or admin is required')
      expect(patchAttempts).toBe(0)

      await selectRole(ownerRole, 'Admin')
      await expect(page.locator('solid-ui-access-control-errors')).not.toContainText('An owner or admin is required')
      await selectRole(ownerRole, 'Owner')
      await selectViewerGrant(page)
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(mainAccessDialog(page)).toHaveCount(0)
      await assertAgentGrant(page, resource.aclUrl, resource.fileUrl, [acl.read])
    } finally {
      await page.unroute(resource.aclUrl)
      await dispose(page, resource)
    }
  })

  test('blocks replacing the sole file owner with a staged Viewer', async ({ page }) => {
    const resource = await makeFile(page, 'staged-owner-replacement')
    try {
      await seedScopeAcl(page, resource, '')
      const before = scopeRules(await readAcl(page, resource.aclUrl), ownerUser.webId)
      await openManageAccessForResource(page, resource.fileUrl, false)
      await selectAgentGrant(page, ownerUser.webId, 'Viewer')
      await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeEnabled()
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(page.locator('solid-ui-access-control-errors')).toContainText(
        'An owner or admin is required'
      )
      expect(scopeRules(await readAcl(page, resource.aclUrl), ownerUser.webId)).toEqual(before)
      await expect(mainAccessDialog(page)).toBeVisible()
    } finally {
      await dispose(page, resource)
    }
  })

  test('rejects a Basic-mode re-add for a conditional shared grant', async ({ page }) => {
    const resource = await makeFile(page, 'basic-conditional-readd')
    try {
      await grant(page, resource.aclUrl, resource.fileUrl, viewerUser.webId, {
        modes: [acl.read],
        conditionDescription: 'trusted client only'
      })
      const before = scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)
      await openManageAccessForResource(page, resource.fileUrl, false)
      const input = page.locator(
        'solid-ui-access-control-modal solid-ui-combobox.access-principal-combobox input[role="combobox"]'
      )
      await input.fill(viewerUser.webId)
      const option = page.locator(
        'solid-ui-access-control-modal solid-ui-combobox.access-principal-combobox [role="option"]'
      ).first()
      await expect(option).toBeVisible()
      await input.press('ArrowDown')
      await input.press('Enter')
      await expect(page.locator('solid-ui-access-control-add-access').getByRole('alert')).toContainText(
        'This access has conditional permissions'
      )
      await expect(page.locator('solid-ui-access-control-modal .access-grants-pending-item')).toHaveCount(0)
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(mainAccessDialog(page)).toBeVisible()
      await expect(page.locator('solid-ui-access-control-add-access').getByRole('alert')).toContainText(
        'This access has conditional permissions'
      )
      await expect(page.locator('solid-ui-access-control-modal .access-grants-pending-item')).toHaveCount(0)
      expect(scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)).toEqual(before)
      await input.fill('')
      await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeDisabled()
      expect(scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)).toEqual(before)
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    } finally {
      await dispose(page, resource)
    }
  })

  test('does not revoke the current owner before transferring Control', async ({ page, viewer }) => {
    const resource = await makeFile(page, 'control-transfer')
    const shared = page.locator('solid-ui-access-control-shared-access')
    let saveStarted = false

    try {
      await openManageAccessForResource(page, resource.fileUrl, false)
      await selectViewerGrant(page, 'Owner')
      const ownerIndex = await shared.evaluate((node, webId) => {
        const entries = (node as HTMLElement & {
          accessGrantViewModels: Array<{ subjects: Array<{ iri: string }> }>
        }).accessGrantViewModels
        return entries.findIndex(entry => entry.subjects.some(subject => subject.iri === webId))
      }, ownerUser.webId)
      expect(ownerIndex, 'Missing owner row').toBeGreaterThanOrEqual(0)
      const ownerRow = shared.locator('.access-grants-list li').nth(ownerIndex)
      await selectRole(ownerRow.locator('.access-grants-role input'), 'No Access')
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      saveStarted = true
      await expect(mainAccessDialog(page)).toHaveCount(0, { timeout: 30_000 })

      const quads = await readAcl(page, resource.aclUrl)
      const hasMode = (webId: string, mode: string) => quads.some(item =>
        item.predicate.value === acl.agent &&
        item.object.value === webId &&
        quads.some(candidate =>
          candidate.subject.equals(item.subject) &&
          candidate.predicate.value === acl.mode &&
          candidate.object.value === mode
        )
      )
      expect(hasMode(viewerUser.webId, acl.control)).toBe(true)
      expect(hasMode(ownerUser.webId, acl.control)).toBe(false)
    } finally {
      let restoreOwner = false
      if (saveStarted) {
        const response = await solidRequest(page, resource.aclUrl, { headers: { accept: 'text/turtle' } })
        if (response.status === 401 || response.status === 403) {
          restoreOwner = true
        } else if (response.status !== 404) {
          expect(response.status, `Could not inspect ACL ${resource.aclUrl}`).toBe(200)
          const quads = new Parser({ baseIRI: resource.aclUrl }).parse(response.body)
          restoreOwner = !scopeRules(quads, ownerUser.webId).some(rule => rule.modes.includes(acl.control))
        }
      }
      if (restoreOwner) {
        const viewerContext = await page.context().browser()?.newContext()
        if (!viewerContext) throw new Error('Could not create a viewer browser context for cleanup.')
        try {
          const viewerPage = await viewerContext.newPage()
          await authenticateSolidUser(viewerPage, viewer)
          await grant(viewerPage, resource.aclUrl, resource.fileUrl, ownerUser.webId, {
            modes: [acl.read, acl.write, acl.control]
          })
          await dispose(page, resource)
        } finally {
          await closeViewerContext(viewerContext)
        }
      } else {
        await dispose(page, resource)
      }
    }
  })

  test('keeps the existing owner when the replacement Control grant is rejected', async ({ page }) => {
    const resource = await makeFile(page, 'rejected-control-transfer')
    const shared = page.locator('solid-ui-access-control-shared-access')
    let patchAttempts = 0
    try {
      const before = scopeRules(await readAcl(page, resource.aclUrl), ownerUser.webId)
      await openManageAccessForResource(page, resource.fileUrl, false)
      await selectViewerGrant(page, 'Owner')
      const ownerIndex = await shared.evaluate((node, webId) => {
        const entries = (node as HTMLElement & {
          accessGrantViewModels: Array<{ subjects: Array<{ iri: string }> }>
        }).accessGrantViewModels
        return entries.findIndex(entry => entry.subjects.some(subject => subject.iri === webId))
      }, ownerUser.webId)
      expect(ownerIndex, 'Missing owner row').toBeGreaterThanOrEqual(0)
      await selectRole(shared.locator('.access-grants-list li').nth(ownerIndex).locator('.access-grants-role input'), 'No Access')
      await page.route(resource.aclUrl, async route => {
        if (route.request().method() === 'PATCH') {
          patchAttempts += 1
          await route.fulfill({ status: 403, body: 'Replacement Control grant rejected' })
        } else {
          await route.continue()
        }
      })
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(page.getByText('Some access changes could not be saved', { exact: true })).toBeVisible()
      expect(patchAttempts).toBe(1)
      expect(scopeRules(await readAcl(page, resource.aclUrl), ownerUser.webId)).toEqual(before)
      expect(scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)).toEqual([])
      await expect(mainAccessDialog(page)).toBeVisible()
    } finally {
      await page.unroute(resource.aclUrl)
      await dispose(page, resource)
    }
  })

  test('covers every supported role on a regular resource', async ({ page, viewer }) => {
    test.setTimeout(360_000)
    const viewerContext = await page.context().browser()?.newContext()
    if (!viewerContext) throw new Error('Could not create a viewer browser context.')
    const viewerPage = await viewerContext.newPage()
    try {
      await authenticateSolidUser(viewerPage, viewer)
      for (const role of accessRoles) {
        const resource = await makeFile(page, `role-${role.toLowerCase()}`)
        try {
          await openManageAccessForResource(page, resource.fileUrl, false)
          await selectViewerGrant(page, role)
          await saveContainerScope(page, 'folder+contents')
          await assertAgentGrant(page, resource.aclUrl, resource.fileUrl, accessRoleModes[role])

          const read = await solidRequest(viewerPage, resource.fileUrl)
          expect(read.status >= 200 && read.status < 300).toBe(accessRoleModes[role].includes(acl.read))
          const write = await solidRequest(viewerPage, resource.fileUrl, {
            method: 'PUT',
            headers: { 'content-type': 'text/plain' },
            body: `role ${role} write probe`
          })
          expect(write.status >= 200 && write.status < 300).toBe(accessRoleModes[role].includes(acl.write))
        } finally {
          await dispose(page, resource)
        }
      }
    } finally {
      await closeViewerContext(viewerContext)
    }
  })

  test('covers every supported role on a container and its default contents', async ({ page, viewer }) => {
    test.setTimeout(360_000)
    for (const role of accessRoles) {
      const folderUrl = await createFolder(page, getLocalRuntime().podUrl, `e2e-acl-container-role-${role.toLowerCase()}-${Date.now()}`)
      const resource: ResourceCase = {
        folderUrl,
        fileUrl: '',
        aclUrl: ''
      }
      resource.aclUrl = await aclFor(page, folderUrl)
      try {
        await openManageAccessForFolder(page, folderUrl)
        await selectViewerGrant(page, role)
        await saveContainerScope(page, 'folder+contents')
        await assertAgentGrant(page, resource.aclUrl, folderUrl, accessRoleModes[role], folderUrl)

        resource.fileUrl = await createResource(page, folderUrl, 'child.txt', 'ACL role matrix child', 'text/plain')
        const viewerContext = await page.context().browser()?.newContext()
        if (!viewerContext) throw new Error('Could not create a viewer browser context.')
        const viewerPage = await viewerContext.newPage()
        try {
          await authenticateSolidUser(viewerPage, viewer)
          const folderRead = await solidRequest(viewerPage, folderUrl)
          const childRead = await solidRequest(viewerPage, resource.fileUrl)
          const canRead = accessRoleModes[role].includes(acl.read)
          expect(folderRead.status >= 200 && folderRead.status < 300).toBe(canRead)
          expect(childRead.status >= 200 && childRead.status < 300).toBe(canRead)
        } finally {
          await closeViewerContext(viewerContext)
        }
      } finally {
        await dispose(page, resource)
      }
    }
  })

  test('edits and removes grants on both regular resources and containers', async ({ page, viewer }) => {
    test.setTimeout(360_000)
    const viewerContext = await page.context().browser()?.newContext()
    if (!viewerContext) throw new Error('Could not create a viewer browser context.')
    const viewerPage = await viewerContext.newPage()
    try {
      await authenticateSolidUser(viewerPage, viewer)
      for (const kind of ['file', 'folder'] as const) {
        const resource = kind === 'file'
          ? await makeFile(page, 'edit-remove')
          : await makeFolderAndFile(page, 'edit-remove')
        try {
          await openManageAccessForResource(page, resource.folderUrl ?? resource.fileUrl, Boolean(resource.folderUrl))
          await selectViewerGrant(page, 'Viewer')
          await saveContainerScope(page, 'folder+contents')

          await openManageAccessForResource(page, resource.folderUrl ?? resource.fileUrl, Boolean(resource.folderUrl))
          const viewerRow = page.locator('solid-ui-access-control-modal .access-grants-list li')
            .filter({ hasText: 'E2E Viewer' })
            .first()
          await selectRole(viewerRow.locator('solid-ui-combobox input[role="combobox"]'), 'Editor')
          await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
          await expect(mainAccessDialog(page)).toHaveCount(0)
          await assertAgentGrant(page, resource.aclUrl, resource.folderUrl ?? resource.fileUrl, accessRoleModes.Editor, resource.folderUrl)
          expect((await solidRequest(viewerPage, resource.fileUrl)).status).toBe(200)
          const editorWrite = await solidRequest(viewerPage, resource.fileUrl, {
            method: 'PUT',
            headers: { 'content-type': 'text/plain' },
            body: 'viewer can write as editor'
          })
          expect(editorWrite.status).toBeGreaterThanOrEqual(200)
          expect(editorWrite.status).toBeLessThan(300)

          await openManageAccessForResource(page, resource.folderUrl ?? resource.fileUrl, Boolean(resource.folderUrl))
          const updatedViewerRow = page.locator('solid-ui-access-control-modal .access-grants-list li')
            .filter({ hasText: 'E2E Viewer' })
            .first()
          await selectRole(updatedViewerRow.locator('solid-ui-combobox input[role="combobox"]'), 'No Access')
          await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
          await expect(mainAccessDialog(page)).toHaveCount(0)
          await assertNoAgentGrant(page, resource.aclUrl, resource.folderUrl ?? resource.fileUrl)
          for (const url of [resource.folderUrl, resource.fileUrl].filter((value): value is string => Boolean(value))) {
            expect([401, 403], `Viewer can still read ${url} after revocation`).toContain(
              (await solidRequest(viewerPage, url)).status
            )
            const write = await solidRequest(viewerPage, url, {
              method: 'PUT',
              headers: { 'content-type': 'text/plain' },
              body: 'viewer must not write after revocation'
            })
            expect([401, 403, 405], `Viewer can still write ${url} after revocation`).toContain(write.status)
          }
        } finally {
          await dispose(page, resource)
        }
      }
    } finally {
      await closeViewerContext(viewerContext)
    }
  })

  test('replaces contents access in a combined container grant without retaining stale modes', async ({ page }) => {
    const resource: ResourceCase = {
      folderUrl: await createFolder(page, getLocalRuntime().podUrl, `e2e-acl-combined-${Date.now()}`),
      fileUrl: '',
      aclUrl: ''
    }
    const folderUrl = resource.folderUrl!
    resource.aclUrl = await aclFor(page, folderUrl)
    const aclUrl = resource.aclUrl!
    try {
      // Conditional combined grants are read-only; their preservation is covered by
      // "keeps a single conditional shared Viewer read-only through an unrelated save".
      await grant(page, aclUrl, folderUrl, viewerUser.webId, {
        defaultResource: folderUrl,
        modes: [acl.read, acl.write]
      })
      await openManageAccessForFolder(page, folderUrl)
      const viewerRow = page.locator('solid-ui-access-control-modal .access-grants-list li').last()
      await selectRole(viewerRow.locator('solid-ui-combobox input[role="combobox"]'), 'Viewer')
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(mainAccessDialog(page)).toHaveCount(0)
      await assertAgentGrant(page, aclUrl, folderUrl, accessRoleModes.Viewer, folderUrl)
      const rules = scopeRules(await readAcl(page, aclUrl), viewerUser.webId)
      expect(rules.length).toBeGreaterThan(0)
      for (const rule of rules) expect(rule.modes).toEqual([acl.read])
    } finally {
      await dispose(page, resource)
    }
  })

  for (const layout of ['folder', 'combined', 'separate', 'contents'] as const) {
    test(`isolates combined-scope planner updates for shared ${layout} rules`, async ({ page, viewer }) => {
      const resource = await makeFolderAndFile(page, `shared-${layout}`)
      const folder = resource.folderUrl!
      const other = new URL('other/', folder).toString()
      const bob = new URL('profile/card#bob', getLocalRuntime().podUrl).toString()
      try {
        await seedScopeAcl(page, resource, `
          <#shared> a acl:Authorization;
            ${layout !== 'contents' ? `acl:accessTo <${folder}>, <${other}>;` : ''}
            ${layout === 'combined' || layout === 'contents' ? `acl:default <${folder}>, <${other}>;` : ''}
            acl:agent <${viewerUser.webId}>, <${bob}>; acl:mode acl:Read, acl:Write.
          ${layout === 'separate' ? `<#contents> a acl:Authorization; acl:default <${folder}>;
            acl:agent <${viewerUser.webId}>, <${bob}>; acl:mode acl:Read, acl:Write.` : ''}`)
        await applyScopePlan(page, resource, 'planGrantContainerAndContents', ['Read'])
        const stored = await readAcl(page, resource.aclUrl)
        const modesFor = (webId: string, scope: 'accessTo' | 'defaults', target = folder) =>
          [...new Set(scopeRules(stored, webId).filter(rule => rule[scope].includes(target))
            .flatMap(rule => rule.modes))].sort()
        expect(modesFor(viewerUser.webId, 'accessTo')).toEqual([acl.read])
        expect(modesFor(viewerUser.webId, 'defaults')).toEqual([acl.read])
        expect(modesFor(bob, 'accessTo')).toEqual(layout === 'contents' ? [] : [acl.read, acl.write])
        expect(modesFor(bob, 'defaults')).toEqual(layout === 'folder' ? [] : [acl.read, acl.write])
        expect(modesFor(viewerUser.webId, 'accessTo', other)).toEqual(layout === 'contents' ? [] : [acl.read, acl.write])
        expect(modesFor(viewerUser.webId, 'defaults', other)).toEqual(layout === 'combined' || layout === 'contents' ? [acl.read, acl.write] : [])
        const context = await page.context().browser()!.newContext()
        try {
          const viewerPage = await context.newPage()
          await authenticateSolidUser(viewerPage, viewer)
          await assertViewerAuthorization(page, viewerPage, resource, { folder: true, child: true })
        } finally {
          await closeViewerContext(context)
        }
      } finally {
        await dispose(page, resource)
      }
    })
  }

  test('downgrades existing contents-only Write to combined Read without retaining stale access', async ({ page, viewer }) => {
    const resource = await makeFolderAndFile(page, 'contents-only-downgrade')
    const folder = resource.folderUrl!
    try {
      await seedScopeAcl(page, resource, `
        <#viewer> a acl:Authorization; acl:default <${folder}>;
          acl:agent <${viewerUser.webId}>; acl:mode acl:Read, acl:Write.`)
      await applyScopePlan(page, resource, 'planGrantContainerAndContents', ['Read'])
      expect(scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)).toEqual([
        { accessTo: [folder], defaults: [folder], modes: [acl.read], conditions: [] }
      ])
      const context = await page.context().browser()!.newContext()
      try {
        const viewerPage = await context.newPage()
        await authenticateSolidUser(viewerPage, viewer)
        await assertViewerAuthorization(page, viewerPage, resource, { folder: true, child: true })
      } finally {
        await closeViewerContext(context)
      }
    } finally {
      await dispose(page, resource)
    }
  })

  test('rejects empty grant modes without writing or changing shared permissions', async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'empty-grant-modes')
    try {
      await seedScopeAcl(page, resource, `
        <#shared> a acl:Authorization; acl:accessTo <${resource.folderUrl}>; acl:default <${resource.folderUrl}>;
          acl:agent <${viewerUser.webId}>, <https://example.com/bob#me>; acl:mode acl:Read, acl:Write.`)
      const before = await readAcl(page, resource.aclUrl)
      const requests: string[] = []
      const recordWrite = (request: import('@playwright/test').Request) => {
        if (request.url() === resource.aclUrl && ['PATCH', 'PUT', 'DELETE'].includes(request.method())) {
          requests.push(request.method())
        }
      }
      page.on('request', recordWrite)
      try {
        const errors = await page.evaluate(async ({ folder, webId }) => {
          const logic = (window as typeof window & {
            SolidLogic?: { solidLogicSingleton: { acl: BrowserScopeAcl } }
          }).SolidLogic?.solidLogicSingleton.acl
          if (!logic) throw new Error('The application ACL planner is unavailable.')
          const planners: ScopePlanner[] = [
            'planGrant', 'planGrantContainer', 'planGrantContainerAndContents', 'planGrantContainerContents'
          ]
          const results: Array<{ planner: ScopePlanner, error: string | null }> = []
          for (const planner of planners) {
            try {
              const plan = await logic[planner](folder, { type: 'agent', iri: webId }, [])
              await logic.applyPlan(plan)
              results.push({ planner, error: null })
            } catch (error) {
              results.push({ planner, error: error instanceof Error ? error.message : String(error) })
            }
          }
          return results
        }, { folder: resource.folderUrl!, webId: viewerUser.webId })
        for (const result of errors) {
          expect(result.error, result.planner).toMatch(/at least one mode.*revoke/i)
        }
        expect(requests).toEqual([])
        expect(await readAcl(page, resource.aclUrl)).toEqual(before)
      } finally {
        page.off('request', recordWrite)
      }
    } finally {
      await dispose(page, resource)
    }
  })

  for (const planner of ['planGrant', 'planGrantContainer'] as const) {
    test(`isolates folder-only planner updates across other scopes and targets via ${planner}`, async ({ page }) => {
      const resource = await makeFolderAndFile(page, 'single-subject-multi-target')
      const folder = resource.folderUrl!
      const other = new URL('other/', folder).toString()
      try {
        await seedScopeAcl(page, resource, `
          <#viewer> a acl:Authorization; acl:accessTo <${folder}>, <${other}>;
            acl:default <${folder}>, <${other}>; acl:agent <${viewerUser.webId}>; acl:mode acl:Read.`)
        await applyScopePlan(page, resource, planner, ['Read', 'Write'])
        expect(scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)).toEqual(expect.arrayContaining([
          { accessTo: [folder], defaults: [], modes: [acl.read, acl.write], conditions: [] },
          { accessTo: [other], defaults: [folder, other].sort(), modes: [acl.read], conditions: [] }
        ]))
      } finally {
        await dispose(page, resource)
      }
    })
  }

  for (const planner of ['planGrantContainerAndContents', 'planGrantContainerContents'] as const) {
    test(`retains single-subject folder conditions when extending to contents via ${planner}`, async ({ page }) => {
      const resource = await makeFolderAndFile(page, 'conditional-extension')
      const folder = resource.folderUrl!
      try {
        await seedScopeAcl(page, resource, `
          <#viewer> a acl:Authorization; acl:accessTo <${folder}>;
            acl:agent <${viewerUser.webId}>; acl:mode acl:Read;
            acl:condition _:client, <#named-client>.
          _:client a acl:ClientCondition; acl:client <https://client.example/>.
          <#named-client> a acl:IssuerCondition; acl:issuer <https://issuer.example/>.`)
        await applyScopePlan(page, resource, planner, ['Read', 'Write'])
        const stored = await readAcl(page, resource.aclUrl)
        const rules = scopeRules(stored, viewerUser.webId)
        const contents = rules.filter(rule => rule.defaults.includes(folder))
        expect(contents).toHaveLength(1)
        expect(contents[0].conditions).toHaveLength(2)
        expect(contents[0].modes).toEqual([acl.read, acl.write])
        for (const condition of contents[0].conditions) {
          expect(stored.filter(item => item.subject.equals(condition))).toHaveLength(2)
        }
        if (planner === 'planGrantContainerContents') {
          expect(rules).toHaveLength(2)
          const originalFolder = rules.find(rule => rule.accessTo.includes(folder))!
          expect(originalFolder.modes).toEqual([acl.read])
          expect(originalFolder.conditions).toEqual(contents[0].conditions)
        } else {
          expect(rules).toHaveLength(1)
          expect(contents[0].accessTo).toEqual([folder])
        }
      } finally {
        await dispose(page, resource)
      }
    })
  }

  test('uses authorization IDs for conditional split-scope transitions without changing owners or unrelated subjects', async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'authorization-id-transition')
    const folder = resource.folderUrl!
    const unrelated = 'https://unrelated.example/profile/card#me'
    const conditionId = `${resource.aclUrl}#shared-condition`
    const folderGrantId = `${resource.aclUrl}#viewer-folder`
    const contentsGrantId = `${resource.aclUrl}#viewer-contents`
    try {
      await seedScopeAcl(page, resource, `
        <#viewer-folder> a acl:Authorization; acl:accessTo <${folder}>;
          acl:agent <${viewerUser.webId}>; acl:mode acl:Read;
          acl:condition <#shared-condition>.
        <#viewer-contents> a acl:Authorization; acl:default <${folder}>;
          acl:agent <${viewerUser.webId}>; acl:mode acl:Read;
          acl:condition <#shared-condition>.
        <#unrelated> a acl:Authorization; acl:accessTo <${folder}>; acl:default <${folder}>;
          acl:agent <${unrelated}>; acl:mode acl:Read, acl:Write.
        <#shared-condition> acl:description "trusted client only".`)

      const beforeOwner = scopeRules(await readAcl(page, resource.aclUrl), ownerUser.webId)
      const beforeUnrelated = scopeRules(await readAcl(page, resource.aclUrl), unrelated)
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url() === resource.aclUrl && response.request().method() === 'PATCH'),
        page.evaluate(async ({ folder, authorizationIds, webId }) => {
          const logic = (window as typeof window & {
            SolidLogic?: { solidLogicSingleton: { acl: BrowserScopeAcl } }
          }).SolidLogic?.solidLogicSingleton.acl
          if (!logic) throw new Error('The application ACL planner is unavailable.')
          const plan = await logic.planChangeContainerAccess(folder, { type: 'agent', iri: webId }, {
            previousScope: 'folder+contents',
            scope: 'folder',
            modes: ['Read', 'Write'],
            authorizationIds
          })
          await logic.applyPlan(plan)
        }, {
          folder,
          authorizationIds: [folderGrantId, contentsGrantId],
          webId: viewerUser.webId
        })
      ])
      expect(response.ok(), `ACL PATCH returned HTTP ${response.status()}`).toBe(true)

      const stored = await readAcl(page, resource.aclUrl)
      const viewerRules = scopeRules(stored, viewerUser.webId)
      expect(viewerRules).toHaveLength(1)
      expect(viewerRules[0]).toMatchObject({
        accessTo: [folder],
        defaults: [],
        modes: [acl.read, acl.write].sort()
      })
      expect(viewerRules[0].conditions.map(condition => condition.value)).toEqual([conditionId])
      expect(scopeRules(stored, ownerUser.webId)).toEqual(beforeOwner)
      expect(scopeRules(stored, unrelated)).toEqual(beforeUnrelated)
      expect(stored.filter(item => item.subject.value === conditionId)).toHaveLength(1)
    } finally {
      await dispose(page, resource)
    }
  })

  for (const contentType of ['text/n3', 'application/sparql-update'] as const) {
    for (const ambiguous of [false, true]) {
      test(`preserves mixed ACL conditions through ${contentType} planner patches (ambiguous: ${ambiguous})`, async ({ page }) => {
        const resource = await makeFolderAndFile(page, 'condition-bindings')
        const folder = resource.folderUrl!
        const bob = new URL('profile/card#bob', getLocalRuntime().podUrl).toString()
        try {
          await seedScopeAcl(page, resource, `
            <#shared> a acl:Authorization; acl:accessTo <${folder}>;
              acl:agent <${viewerUser.webId}>, <${bob}>; acl:mode acl:Read, acl:Write;
              acl:condition _:client, <#named-client>, _:issuer.
            _:client a acl:ClientCondition; acl:client <https://client.example/>; acl:description "client only"@en.
            <#named-client> a acl:ClientCondition;
              acl:client <https://${ambiguous ? 'client' : 'named'}.example/>; acl:description "client only"@en.
            _:issuer a acl:IssuerCondition; acl:issuer <https://issuer.example/>.`)
          await applyScopePlan(page, resource, 'planGrantContainerAndContents', ['Read'], contentType)
          const stored = await readAcl(page, resource.aclUrl)
          const viewerRules = scopeRules(stored, viewerUser.webId)
          const bobRules = scopeRules(stored, bob)
          expect(viewerRules).toHaveLength(1)
          expect(bobRules).toHaveLength(1)
          expect(viewerRules[0]).toMatchObject({ accessTo: [folder], defaults: [folder], modes: [acl.read] })
          expect(bobRules[0]).toMatchObject({ accessTo: [folder], defaults: [], modes: [acl.read, acl.write] })
          const descriptions = (conditions: Quad['object'][]) => conditions.map(condition =>
            stored.filter(item => item.subject.equals(condition)).map(item => ({
              predicate: item.predicate.value,
              value: item.object.value,
              language: item.object.termType === 'Literal' ? item.object.language : ''
            })).sort((left, right) => left.predicate.localeCompare(right.predicate)))
          expect(viewerRules[0].conditions).toHaveLength(3)
          expect(descriptions(viewerRules[0].conditions)).toEqual(descriptions(bobRules[0].conditions))
          if (!ambiguous) {
            expect(viewerRules[0].conditions.map(condition => `${condition.termType}:${condition.value}`).sort())
              .toEqual(bobRules[0].conditions.map(condition => `${condition.termType}:${condition.value}`).sort())
          }
        } finally {
          await dispose(page, resource)
        }
      })
    }
  }

  test('keeps an inherited conditional grant read-only and preserves its conditions', async ({ page }) => {
    const parentUrl = await createFolder(page, getLocalRuntime().podUrl, `e2e-acl-inherited-condition-${Date.now()}`)
    const childUrl = new URL('child/', parentUrl).toString()
    const child: ResourceCase = { folderUrl: childUrl, fileUrl: '', aclUrl: '' }
    const parentAclUrl = await aclFor(page, parentUrl)
    try {
      await grant(page, parentAclUrl, parentUrl, viewerUser.webId, {
        defaultResource: parentUrl,
        modes: [acl.read, acl.write],
        conditionDescription: 'trusted client only'
      })
      await createFolder(page, parentUrl, 'child')
      child.aclUrl = await aclFor(page, childUrl)
      await openManageAccessForFolder(page, childUrl)
      const viewerRow = page.locator('solid-ui-access-control-modal .access-grants-list li')
        .filter({ has: page.locator('.access-role-readonly') })
      await expect(viewerRow).toHaveCount(1)
      await expect(viewerRow.locator('.access-role-readonly')).toHaveAttribute(
        'title', 'This access has conditional permissions. Please update it in the app that created them.'
      )
      await expect(viewerRow.locator('.access-grants-role input')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeDisabled()
      await selectPublicRole(page.locator('.access-role-select--public input'), 'Viewer')
      await saveContainerScope(page)

      const quads = await readAcl(page, child.aclUrl)
      const viewerSubjects = new Set(quads
        .filter(item => item.predicate.value === acl.agent && item.object.value === viewerUser.webId)
        .map(item => item.subject.value))
      expect(viewerSubjects.size).toBeGreaterThan(0)
      for (const subject of viewerSubjects) {
        expect(quads.some(item =>
          item.subject.value === subject &&
          item.predicate.value === aclCondition)).toBe(true)
      }
    } finally {
      await dispose(page, child)
      await dispose(page, { folderUrl: parentUrl, fileUrl: '', aclUrl: parentAclUrl })
    }
  })

  for (const kind of ['file', 'folder'] as const) {
    test(`keeps mixed permissions read-only and preserves conditions on a ${kind}`, async ({ page }) => {
      const resource = kind === 'folder'
        ? await makeFolderAndFile(page, 'mixed-conditions')
        : await makeFile(page, 'mixed-conditions')
      const target = resource.folderUrl ?? resource.fileUrl
      const bob = 'https://example.com/bob#me'
      try {
        await seedScopeAcl(page, resource, `
          <#first> a acl:Authorization; acl:accessTo <${target}>;
            ${kind === 'folder' ? `acl:default <${target}>;` : ''}
            acl:agent <${viewerUser.webId}>, <${bob}>; acl:mode acl:Read, acl:Write;
            acl:condition <#first-condition>.
          <#second> a acl:Authorization; acl:accessTo <${target}>;
            ${kind === 'folder' ? `acl:default <${target}>;` : ''}
            acl:agent <${viewerUser.webId}>; acl:mode acl:Append;
            acl:condition <#second-condition>.
          <#first-condition> acl:description "first".
          <#second-condition> acl:description "second".`)
        const conditions = [`${resource.aclUrl}#first-condition`, `${resource.aclUrl}#second-condition`].sort()
        const before = scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)
        await openManageAccessForResource(page, target, kind === 'folder')
        if (kind === 'folder') await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
        const shared = page.locator('solid-ui-access-control-shared-access')
        const rowFor = async (webId: string) => {
          const index = await shared.evaluate((node, webId) => (node as HTMLElement & {
            accessGrantViewModels: Array<{ subjects: Array<{ iri: string }> }>
          }).accessGrantViewModels.findIndex(entry => entry.subjects.some(subject => subject.iri === webId)), webId)
          expect(index, `Missing row for ${webId}`).toBeGreaterThanOrEqual(0)
          return shared.locator('.access-grants-list li').nth(index)
        }
        // Both the viewer's mixed rules and Bob's conditional rule are read-only.
        await expect(shared.locator('.access-grants-list li').filter({ has: page.locator('.access-role-readonly') }))
          .toHaveCount(2)
        const mixedRow = await rowFor(viewerUser.webId)
        const bobRow = await rowFor(bob)
        await expect(bobRow.locator('.access-role-readonly')).toBeVisible()
        await expect(bobRow.locator('.access-grants-role input')).toHaveCount(0)
        await expect(mixedRow.locator('.access-role-readonly')).toContainText('Mixed permissions')
        await expect(mixedRow.locator('.access-role-readonly')).toHaveAttribute(
          'title', 'This access has conditional permissions. Please update it in the app that created them.'
        )
        await expect(mixedRow.locator('.access-grants-role input')).toHaveCount(0)
        if (kind === 'folder') await expect(mixedRow.locator('.access-scope-select input')).toBeDisabled()
        await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeDisabled()
        await selectPublicRole(page.locator('.access-role-select--public input'), 'Viewer')
        await saveContainerScope(page, 'folder+contents')
        const stored = await readAcl(page, resource.aclUrl)
        const selected = scopeRules(stored, viewerUser.webId)
        expect(selected).toEqual(before)
        expect(selected.flatMap(rule => rule.conditions.map(condition => condition.value)).sort()).toEqual(conditions)
        expect(scopeRules(stored, bob)[0].modes).toEqual([acl.read, acl.write])

        await openManageAccessForResource(page, target, kind === 'folder')
        await expect(mixedRow.locator('.access-role-readonly')).toContainText('Mixed permissions')
        await expect(mixedRow.locator('.access-grants-role input')).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeDisabled()
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      } finally {
        await dispose(page, resource)
      }
    })
  }

  test('keeps a single conditional shared Viewer read-only through an unrelated save', async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'conditional-shared-viewer')
    const folder = resource.folderUrl!
    try {
      await seedScopeAcl(page, resource, `
        <#viewer> a acl:Authorization; acl:accessTo <${folder}>; acl:default <${folder}>;
          acl:agent <${viewerUser.webId}>; acl:mode acl:Read; acl:condition <#condition>.
        <#condition> acl:description "trusted client only".`)
      const before = scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)
      await openManageAccessForFolder(page, folder)
      await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
      const row = page.locator('solid-ui-access-control-shared-access .access-grants-list li')
        .filter({ has: page.locator('.access-role-readonly') })
      await expect(row).toHaveCount(1)
      await expect(row.locator('.access-role-readonly')).toHaveAttribute(
        'title', 'This access has conditional permissions. Please update it in the app that created them.'
      )
      await expect(row.locator('.access-grants-role input')).toHaveCount(0)
      await expect(row.locator('.access-scope-select input')).toBeDisabled()
      await selectPublicRole(page.locator('.access-role-select--public input'), 'Viewer')
      await saveContainerScope(page)
      const stored = await readAcl(page, resource.aclUrl)
      expect(scopeRules(stored, viewerUser.webId)).toEqual(before)
      expect(stored.some(item =>
        item.subject.value === `${resource.aclUrl}#condition` &&
        item.predicate.value === aclDescription &&
        item.object.value === 'trusted client only'
      )).toBe(true)
    } finally {
      await dispose(page, resource)
    }
  })

  for (const failure of ['planning', 'text/n3', 'application/sparql-update'] as const) {
    test(`retains stored access when a scope transition fails during ${failure}`, async ({ page }) => {
      const resource = await makeFolderAndFile(page, 'atomic-transition')
      const folder = resource.folderUrl!
      try {
        await seedScopeAcl(page, resource, `
          <#viewer> a acl:Authorization; acl:accessTo <${folder}>; acl:default <${folder}>;
            acl:agent <${viewerUser.webId}>; acl:mode acl:Read.`)
        const before = scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)
        await openManageAccessForFolder(page, folder)
        await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
        const row = page.locator('solid-ui-access-control-shared-access .access-grants-list li').last()
        await selectScope(row.locator('.access-scope-select input'), 'Contents Only')
        const writes: string[] = []
        page.on('request', request => {
          if (request.url() === resource.aclUrl && ['PATCH', 'PUT', 'DELETE'].includes(request.method())) {
            writes.push(request.method())
          }
        })
        if (failure === 'planning') {
          await page.evaluate(() => {
            const logic = (window as typeof window & {
              SolidLogic: { solidLogicSingleton: { acl: { planChangeContainerAccess: () => Promise<unknown> } } }
            }).SolidLogic.solidLogicSingleton.acl
            logic.planChangeContainerAccess = async () => { throw new Error('Transition planning failed') }
          })
        } else {
          await page.route(resource.aclUrl, async route => {
            if (route.request().method() === 'OPTIONS') {
              await route.fulfill({ status: 204, headers: { 'accept-patch': failure } })
            } else if (route.request().method() === 'PATCH') {
              expect(route.request().headers()['content-type']).toBe(failure)
              await route.fulfill({ status: 409, body: 'Transition PATCH rejected' })
            } else await route.continue()
          })
        }
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
        await expect(page.getByText('Some access changes could not be saved', { exact: true })).toBeVisible()
        expect(writes).toEqual(failure === 'planning' ? [] : ['PATCH'])
        expect(scopeRules(await readAcl(page, resource.aclUrl), viewerUser.webId)).toEqual(before)
        await expect(mainAccessDialog(page)).toBeVisible()
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      } finally {
        await page.unroute(resource.aclUrl)
        await dispose(page, resource)
      }
    })
  }

  test('saves several principal and general-access changes together', async ({ page }) => {
    const resource = await makeFile(page, 'batch')
    try {
      await openManageAccessForResource(page, resource.fileUrl, false)
      await selectViewerGrant(page, 'Editor')
      await selectRole(page.locator('solid-ui-access-control-modal .access-role-select--authenticated input'), 'Viewer')
      await selectPublicRole(page.locator('solid-ui-access-control-modal .access-role-select--public input'), 'Viewer')
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(mainAccessDialog(page)).toHaveCount(0)

      await assertAgentGrant(page, resource.aclUrl, resource.fileUrl, accessRoleModes.Editor)
      const quads = await readAcl(page, resource.aclUrl)
      expect(quads.some(item =>
        item.predicate.value === aclAgentClass &&
        item.object.value === authenticatedAgent &&
        quads.some(candidate =>
          candidate.subject.equals(item.subject) &&
          candidate.predicate.value === acl.accessTo &&
          candidate.object.value === resource.fileUrl &&
          quads.some(mode => mode.subject.equals(item.subject) && mode.predicate.value === acl.mode && mode.object.value === acl.read)
        )
      )).toBe(true)
      expect(quads.some(item =>
        item.predicate.value === aclAgentClass &&
        item.object.value === foafAgent &&
        quads.some(candidate =>
          candidate.subject.equals(item.subject) &&
          candidate.predicate.value === acl.accessTo &&
          candidate.object.value === resource.fileUrl
        )
      )).toBe(true)
    } finally {
      await dispose(page, resource)
    }
  })

  test('saves combined and split advanced General Access scopes', async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'general-access-scopes')
    const folder = resource.folderUrl!
    try {
      await openManageAccessForFolder(page, folder)
      const general = page.locator('solid-ui-access-control-general-access')
      await selectRole(general.locator('.access-role-select--authenticated input').first(), 'Editor')
      await selectPublicRole(general.locator('.access-role-select--public input').first(), 'Viewer')
      await saveContainerScope(page)

      let quads = await readAcl(page, resource.aclUrl)
      expect(classScopeRules(quads, authenticatedAgent)).toEqual([{
        accessTo: [folder],
        defaults: [folder],
        modes: [acl.read, acl.write]
      }])
      expect(classScopeRules(quads, foafAgent)).toEqual([{
        accessTo: [folder],
        defaults: [folder],
        modes: [acl.read]
      }])

      await openManageAccessForFolder(page, folder)
      await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
      await expect(general.locator('.access-scope-select')).toHaveCount(2)
      const authenticatedRow = general.locator('.access-grants-general-share').nth(0)
      const publicRow = general.locator('.access-grants-general-share').nth(1)
      await selectScope(authenticatedRow.locator('.access-scope-select').nth(0).locator('input'), 'Folder Only')
      await selectScope(authenticatedRow.locator('.access-scope-select').nth(1).locator('input'), 'Contents Only')
      await selectScope(publicRow.locator('.access-scope-select').nth(0).locator('input'), 'Contents Only')
      await selectRole(authenticatedRow.locator('.access-role-select--authenticated input').nth(0), 'Viewer')
      await selectRole(authenticatedRow.locator('.access-role-select--authenticated input').nth(1), 'Editor')
      await selectPublicRole(publicRow.locator('.access-role-select--public input').nth(0), 'Viewer')
      await selectPublicRole(publicRow.locator('.access-role-select--public input').nth(1), 'Editor')
      await saveContainerScope(page)

      quads = await readAcl(page, resource.aclUrl)
      const authenticatedRules = classScopeRules(quads, authenticatedAgent)
      const publicRules = classScopeRules(quads, foafAgent)
      expect(authenticatedRules).toHaveLength(2)
      expect(publicRules).toHaveLength(2)
      expect(authenticatedRules).toEqual(expect.arrayContaining([
        { accessTo: [folder], defaults: [], modes: [acl.read] },
        { accessTo: [], defaults: [folder], modes: [acl.read, acl.write] }
      ]))
      expect(publicRules).toEqual(expect.arrayContaining([
        { accessTo: [folder], defaults: [], modes: [acl.read, acl.write] },
        { accessTo: [], defaults: [folder], modes: [acl.read] }
      ]))

      await openManageAccessForFolder(page, folder)
      await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
      await expect(general.locator('.access-scope-select')).toHaveCount(4)
      await selectGeneralScope(general.locator('.access-scope-select input').first(), 'Folder And Contents')
      await expect(general.locator('.access-scope-select')).toHaveCount(3)
      await selectGeneralScope(general.locator('.access-scope-select input').nth(1), 'Folder And Contents')
      await expect(general.locator('.access-scope-select')).toHaveCount(2)
      await saveContainerScope(page)

      quads = await readAcl(page, resource.aclUrl)
      for (const [rules, modes] of [
        [classScopeRules(quads, authenticatedAgent), [acl.read]],
        [classScopeRules(quads, foafAgent), [acl.read, acl.write]]
      ] as const) {
        expect(rules.flatMap(rule => rule.accessTo)).toEqual([folder])
        expect(rules.flatMap(rule => rule.defaults)).toEqual([folder])
        for (const rule of rules) expect(rule.modes).toEqual(modes)
      }

      await openManageAccessForFolder(page, folder)
      await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
      await expect(general.locator('.access-scope-select input')).toHaveCount(2)
      await expect(general.locator('.access-scope-select input').nth(0)).toHaveValue('Folder And Contents')
      await expect(general.locator('.access-scope-select input').nth(1)).toHaveValue('Folder And Contents')
      await selectScope(general.locator('.access-scope-select input').first(), 'Folder Only')
      await expect(general.locator('.access-role-select--authenticated input').nth(1)).toHaveValue('No Access')
      await saveContainerScope(page)

      quads = await readAcl(page, resource.aclUrl)
      const afterRevoke = classScopeRules(quads, authenticatedAgent)
      expect(afterRevoke.flatMap(rule => rule.accessTo)).toEqual([folder])
      expect(afterRevoke.flatMap(rule => rule.defaults)).toEqual([])
      expect(afterRevoke.filter(rule => rule.accessTo.includes(folder)).map(rule => rule.modes)).toEqual([[acl.read]])
    } finally {
      await dispose(page, resource)
    }
  })

  test('revokes removed contents access after merging and narrowing General Access before saving', async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'general-merge-narrow')
    const folder = resource.folderUrl!
    try {
      await seedScopeAcl(page, resource, `
        <#folder> a acl:Authorization; acl:accessTo <${folder}>;
          acl:agentClass <${foafAgent}>; acl:mode acl:Read.
        <#contents> a acl:Authorization; acl:default <${folder}>;
          acl:agentClass <${foafAgent}>; acl:mode acl:Read, acl:Write.`)
      await openManageAccessForFolder(page, folder)
      await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
      const publicRow = page.locator('solid-ui-access-control-general-access .access-grants-general-share').nth(1)
      const scopes = publicRow.locator('.access-scope-select input')
      await expect(scopes).toHaveCount(2)
      await expect(scopes.first()).toHaveValue('Folder Only')
      await selectGeneralScope(scopes.first(), 'Folder And Contents')
      await expect(scopes).toHaveCount(1)
      await selectGeneralScope(scopes.first(), 'Folder Only')
      await expect(publicRow.locator('.access-role-select--public input').nth(1)).toHaveValue('No Access')
      await saveContainerScope(page)
      expect(classScopeRules(await readAcl(page, resource.aclUrl), foafAgent)).toEqual([{
        accessTo: [folder], defaults: [], modes: [acl.read]
      }])
    } finally {
      await dispose(page, resource)
    }
  })

  test('keeps a single conditional General Access grant read-only through an unrelated save', async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'conditional-general-viewer')
    const folder = resource.folderUrl!
    try {
      await seedScopeAcl(page, resource, `
        <#public> a acl:Authorization; acl:accessTo <${folder}>; acl:default <${folder}>;
          acl:agentClass <${foafAgent}>; acl:mode acl:Read; acl:condition <#condition>.
        <#condition> acl:description "trusted client only".`)
      const before = classScopeRules(await readAcl(page, resource.aclUrl), foafAgent)
      await openManageAccessForFolder(page, folder)
      await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
      const general = page.locator('solid-ui-access-control-general-access')
      const publicRow = general.locator('.access-grants-general-share').nth(1)
      await expect(publicRow.locator('.access-role-readonly')).toHaveAttribute(
        'title', 'This access has conditional permissions. Please update it in the app that created them.'
      )
      await expect(publicRow.locator('.access-role-select--public input')).toHaveCount(0)
      await expect(publicRow.locator('.access-scope-select input')).toBeDisabled()
      await selectRole(general.locator('.access-role-select--authenticated input'), 'Viewer')
      await saveContainerScope(page)
      const stored = await readAcl(page, resource.aclUrl)
      expect(classScopeRules(stored, foafAgent)).toEqual(before)
      expect(stored.some(item =>
        item.subject.value === `${resource.aclUrl}#public` &&
        item.predicate.value === aclCondition &&
        item.object.value === `${resource.aclUrl}#condition`
      )).toBe(true)
      expect(stored.some(item =>
        item.subject.value === `${resource.aclUrl}#condition` &&
        item.predicate.value === aclDescription &&
        item.object.value === 'trusted client only'
      )).toBe(true)
    } finally {
      await dispose(page, resource)
    }
  })

  test('narrows a combined General Access grant without expanding an overlapping contents grant', async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'general-overlap-narrow')
    const folder = resource.folderUrl!
    try {
      await seedScopeAcl(page, resource, `
        <#combined> a acl:Authorization; acl:accessTo <${folder}>; acl:default <${folder}>;
          acl:agentClass <${foafAgent}>; acl:mode acl:Read.
        <#contents> a acl:Authorization; acl:default <${folder}>;
          acl:agentClass <${foafAgent}>; acl:mode acl:Read, acl:Write.`)
      await openManageAccessForFolder(page, folder)
      await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
      const publicRow = page.locator('solid-ui-access-control-general-access .access-grants-general-share').nth(1)
      const scopes = publicRow.locator('.access-scope-select input')
      await expect(scopes).toHaveCount(2)
      await expect(scopes.first()).toHaveValue('Folder And Contents')
      await selectGeneralScope(scopes.first(), 'Folder Only')
      await saveContainerScope(page)
      expect(classScopeRules(await readAcl(page, resource.aclUrl), foafAgent)).toEqual(expect.arrayContaining([
        { accessTo: [folder], defaults: [], modes: [acl.read] },
        { accessTo: [], defaults: [folder], modes: [acl.read, acl.write] }
      ]))
      expect(classScopeRules(await readAcl(page, resource.aclUrl), foafAgent)).toHaveLength(2)
    } finally {
      await dispose(page, resource)
    }
  })

  test('preserves an overlapping folder-and-contents grant when removing a narrower folder grant', async ({ page }) => {
    const resource = await makeFolderAndFile(page, 'overlapping-general-access')
    const folder = resource.folderUrl!
    try {
      await seedScopeAcl(page, resource, `
        <#combined> a acl:Authorization;
          acl:accessTo <${folder}>;
          acl:default <${folder}>;
          acl:agentClass <${foafAgent}>;
          acl:mode acl:Read, acl:Write.
        <#folder-only> a acl:Authorization;
          acl:accessTo <${folder}>;
          acl:agentClass <${foafAgent}>;
          acl:mode acl:Read.
      `)

      await openManageAccessForFolder(page, folder)
      const general = page.locator('solid-ui-access-control-general-access')
      await page.getByRole('switch', { name: 'Advanced', exact: true }).click()
      const publicRow = general.locator('.access-grants-general-share').nth(1)
      await expect(publicRow.locator('.access-role-select--public input')).toHaveCount(2)
      await selectPublicRole(publicRow.locator('.access-role-select--public input').nth(1), 'No Access')
      await saveContainerScope(page)

      expect(classScopeRules(await readAcl(page, resource.aclUrl), foafAgent)).toEqual([{
        accessTo: [folder],
        defaults: [folder],
        modes: [acl.read, acl.write]
      }])
    } finally {
      await dispose(page, resource)
    }
  })

  test('resets custom file sharing to inherited permissions', async ({ page }) => {
    const resource = await makeFile(page, 'reset-sharing')
    try {
      await seedScopeAcl(page, resource, `
        <#viewer> a acl:Authorization;
          acl:accessTo <${resource.fileUrl}>;
          acl:agent <${viewerUser.webId}>;
          acl:mode acl:Read.
      `)

      await openManageAccessForResource(page, resource.fileUrl, false)
      await expect(page.getByText('This resource has explicitly defined sharing permissions.')).toBeVisible()
      await page.getByRole('button', { name: 'Reset sharing' }).click()

      await expect(page.getByText(/Permissions on this resource come from/)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Reset sharing' })).toHaveCount(0)
      await expect(assertNoAgentGrant(page, resource.aclUrl, resource.fileUrl)).resolves.toBeUndefined()
    } finally {
      await dispose(page, resource)
    }
  })

  test('selects and removes WebID, Turtle group, and website targets', async ({ page }) => {
    const resource = await makeFile(page, 'people-picker')
    const groupDocument = await createResource(
      page,
      getLocalRuntime().podUrl,
      `e2e-directory-group-${Date.now()}.ttl`,
      `
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <#this> a vcard:Group;
          vcard:fn "E2E Directory Group".
      `,
      'text/turtle'
    )
    const groupTarget = `${groupDocument}#this`
    const modal = page.locator('solid-ui-access-control-modal')

    try {
      await openManageAccessForResource(page, resource.fileUrl, false)
      const input = modal.locator('solid-ui-combobox.access-principal-combobox input[role="combobox"]')
      const options = modal.locator('solid-ui-combobox.access-principal-combobox [role="option"]')

      for (const { target, subjectValue, subjectType } of [
        { target: viewerUser.webId, subjectValue: viewerUser.webId, subjectType: 'agent' },
        { target: groupTarget, subjectValue: groupTarget, subjectType: 'agentGroup' },
        { target: 'www.google.com', subjectValue: 'https://www.google.com', subjectType: 'origin' }
      ]) {
        await input.fill(target)
        await expect.poll(() => options.count(), {
          timeout: 10_000,
          message: `The target did not produce an option: ${target}`
        }).toBeGreaterThan(0)
        await options.first().click()
        await expect(modal.locator('.access-grants-pending-item')).toHaveCount(1)
        await expect.poll(() => modal.evaluate((node, expected) =>
          (node as HTMLElement & {
            pendingAccessGrants: Array<{ subjectValue: string, subjectType: string }>
          }).pendingAccessGrants.some(grant =>
            grant.subjectValue === expected.subjectValue && grant.subjectType === expected.subjectType),
        { subjectValue, subjectType })).toBe(true)
        const removeButtons = modal.locator('.access-grants-pending-item button')
        await removeButtons.last().click()
        await expect(modal.locator('.access-grants-pending-item')).toHaveCount(0)
      }

      await modal.getByRole('button', { name: 'Cancel', exact: true }).click()
    } finally {
      await dispose(page, resource)
      await cleanup(`Could not delete test group ${groupDocument}`, async () => {
        const response = await solidRequest(page, groupDocument, { method: 'DELETE' })
        expect([200, 204, 205, 404], response.body).toContain(response.status)
      })
    }
  })

  test('finds friends, contacts, and contact groups in the add-access search', async ({ page }) => {
    const resource = await makeFile(page, 'directory-search')
    const runtime = getLocalRuntime()
    const suffix = Date.now()
    const friendProfile = new URL(`e2e-friend-${suffix}.ttl`, runtime.podUrl).toString()
    const contactProfile = new URL(`e2e-contact-${suffix}.ttl`, runtime.podUrl).toString()
    const contactCard = new URL(`e2e-contact-card-${suffix}.ttl`, runtime.podUrl).toString()
    const publicContactCard = new URL(`e2e-public-contact-card-${suffix}.ttl`, runtime.podUrl).toString()
    const friendWebId = `${friendProfile}#me`
    const contactWebId = `${contactProfile}#me`
    const publicContactWebId = `${publicContactCard}#me`
    const profileUrl = runtime.profileUrl
    const privateTypeIndex = await privateTypeIndexFromProfile(page, profileUrl, runtime.webId)
    const publicTypeIndex = await publicTypeIndexFromProfile(page, profileUrl, runtime.webId)
    const addressBook = new URL(`e2e-address-book-${suffix}.ttl`, runtime.podUrl).toString()
    const peopleIndex = new URL(`e2e-people-${suffix}.ttl`, runtime.podUrl).toString()
    const publicAddressBook = new URL(`e2e-public-address-book-${suffix}.ttl`, runtime.podUrl).toString()
    const publicPeopleIndex = new URL(`e2e-public-people-${suffix}.ttl`, runtime.podUrl).toString()
    const groupsIndex = new URL(`e2e-groups-${suffix}.ttl`, runtime.podUrl).toString()
    const groupDocument = new URL(`e2e-group-${suffix}.ttl`, runtime.podUrl).toString()
    const registration = `${privateTypeIndex}#e2e-registration-${suffix}`
    const publicRegistration = `${publicTypeIndex}#e2e-registration-${suffix}`
    const friendName = 'E2E Directory Friend'
    const contactName = 'E2E Directory Contact'
    const publicContactName = 'E2E Public Directory Contact'
    const groupName = 'E2E Directory Group'
    const modal = page.locator('solid-ui-access-control-modal')

    try {
      await createResource(page, runtime.podUrl, `e2e-friend-${suffix}.ttl`, `
        @prefix foaf: <http://xmlns.com/foaf/0.1/>.
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <#me> a vcard:Individual;
          foaf:name "${friendName}";
          vcard:fn "${friendName}".
      `, 'text/turtle')
      await createResource(page, runtime.podUrl, `e2e-contact-${suffix}.ttl`, `
        @prefix foaf: <http://xmlns.com/foaf/0.1/>.
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <#me> a vcard:Individual;
          foaf:name "${contactName}";
          vcard:fn "${contactName}".
      `, 'text/turtle')
      await createResource(page, runtime.podUrl, `e2e-contact-card-${suffix}.ttl`, `
        @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>.
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <#this> vcard:inAddressBook <${addressBook}#this>;
          vcard:fn "${contactName}";
          vcard:url [
            rdf:type vcard:WebID;
            vcard:value "${contactWebId}"
          ].
      `, 'text/turtle')
      await createResource(page, runtime.podUrl, `e2e-public-contact-card-${suffix}.ttl`, `
        @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>.
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <#me> vcard:inAddressBook <${publicAddressBook}#this>;
          vcard:fn "${publicContactName}";
          vcard:url [
            rdf:type vcard:WebID;
            vcard:value "${publicContactWebId}"
          ].
      `, 'text/turtle')
      await createResource(page, runtime.podUrl, `e2e-address-book-${suffix}.ttl`, `
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <#this> a vcard:AddressBook;
          vcard:nameEmailIndex <${peopleIndex}>;
          vcard:groupIndex <${groupsIndex}>.
      `, 'text/turtle')
      await createResource(page, runtime.podUrl, `e2e-people-${suffix}.ttl`, `
        @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>.
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <${contactCard}#this> vcard:inAddressBook <${addressBook}#this>;
          vcard:fn "${contactName}".
      `, 'text/turtle')
      await createResource(page, runtime.podUrl, `e2e-public-address-book-${suffix}.ttl`, `
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <#this> a vcard:AddressBook;
          vcard:nameEmailIndex <${publicPeopleIndex}>.
      `, 'text/turtle')
      await createResource(page, runtime.podUrl, `e2e-public-people-${suffix}.ttl`, `
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <${publicContactCard}#me> vcard:inAddressBook <${publicAddressBook}#this>;
          vcard:fn "${publicContactName}".
      `, 'text/turtle')
      await createResource(page, runtime.podUrl, `e2e-groups-${suffix}.ttl`, `
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <${addressBook}#this> vcard:includesGroup <${groupDocument}#this>.
      `, 'text/turtle')
      await createResource(page, runtime.podUrl, `e2e-group-${suffix}.ttl`, `
        @prefix vcard: <http://www.w3.org/2006/vcard/ns#>.
        <#this> a vcard:Group;
          vcard:fn "${groupName}".
      `, 'text/turtle')
      await patchResource(page, privateTypeIndex, `
        INSERT DATA {
          <${registration}> a <http://www.w3.org/ns/solid/terms#TypeRegistration>;
            <http://www.w3.org/ns/solid/terms#forClass> <http://www.w3.org/2006/vcard/ns#AddressBook>;
            <http://www.w3.org/ns/solid/terms#instance> <${addressBook}#this> .
        }
      `)
      await patchResource(page, publicTypeIndex, `
        INSERT DATA {
          <${publicRegistration}> a <http://www.w3.org/ns/solid/terms#TypeRegistration>;
            <http://www.w3.org/ns/solid/terms#forClass> <http://www.w3.org/2006/vcard/ns#AddressBook>;
            <http://www.w3.org/ns/solid/terms#instance> <${publicAddressBook}#this> .
        }
      `)
      await patchResource(page, profileUrl, `
        INSERT DATA {
          <${profileUrl}#me> <http://xmlns.com/foaf/0.1/knows> <${friendWebId}> .
        }
      `)
      await patchResource(page, friendProfile, `
        INSERT DATA {
          <${friendWebId}> <http://www.w3.org/2006/vcard/ns#fn> "${friendName}" .
        }
      `)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await openManageAccessForResource(page, resource.fileUrl, false)
      const input = modal.locator('solid-ui-combobox.access-principal-combobox input[role="combobox"]')
      const options = modal.locator('solid-ui-combobox.access-principal-combobox [role="option"]')
      const expectedSubjects = [
        { query: friendName, label: friendName, subjectValue: friendWebId, subjectType: 'agent', predicate: acl.agent },
        { query: contactName, label: contactName, subjectValue: contactWebId, subjectType: 'agent', predicate: acl.agent },
        { query: publicContactName, label: publicContactName, subjectValue: publicContactWebId, subjectType: 'agent', predicate: acl.agent },
        { query: groupName, label: groupName, subjectValue: `${groupDocument}#this`, subjectType: 'agentGroup', predicate: aclAgentGroup }
      ] as const
      for (const { query, label: expectedLabel, subjectValue, subjectType } of expectedSubjects) {
        await input.click()
        await input.fill(query)
        const option = options.filter({ hasText: expectedLabel }).first()
        await expect(option, `Expected directory result for ${expectedLabel}`).toBeVisible({ timeout: 10_000 })
        await option.click()
        await expect.poll(() => modal.evaluate((node, expected) =>
          (node as HTMLElement & {
            pendingAccessGrants: Array<{ subjectValue: string, subjectType: string }>
          }).pendingAccessGrants.some(grant =>
            grant.subjectValue === expected.subjectValue && grant.subjectType === expected.subjectType),
        { subjectValue, subjectType })).toBe(true)
      }
      await selectAddedAccessRole(modal.locator('solid-ui-combobox.access-role-select--top input'), 'Viewer')
      await modal.getByRole('button', { name: 'Save Changes', exact: true }).click()
      await expect(modal.locator('solid-ui-dialog dialog:not(.access-grants-general-info-dialog)')).toHaveCount(0)

      const quads = await readAcl(page, resource.aclUrl)
      for (const { subjectValue, subjectType, predicate } of expectedSubjects) {
        expect(quads.some(item =>
            item.predicate.value === predicate &&
            item.object.value === subjectValue &&
            quads.some(target => target.subject.equals(item.subject) &&
              target.predicate.value === acl.accessTo &&
              target.object.value === resource.fileUrl)
        ), `Expected persisted ${subjectType} grant for ${subjectValue}`).toBe(true)
      }
    } finally {
      await dispose(page, resource)
      for (const url of [addressBook, peopleIndex, publicAddressBook, publicPeopleIndex, groupsIndex, groupDocument, friendProfile, contactProfile, contactCard, publicContactCard]) {
        await cleanup(`Could not delete directory fixture ${url}`, async () => {
          const response = await solidRequest(page, url, { method: 'DELETE' })
          expect([200, 204, 205, 404], response.body).toContain(response.status)
        })
      }
      await cleanup('Could not remove directory fixture links', async () => {
        await patchResource(page, privateTypeIndex, `
          DELETE DATA {
            <${registration}> a <http://www.w3.org/ns/solid/terms#TypeRegistration>;
              <http://www.w3.org/ns/solid/terms#forClass> <http://www.w3.org/2006/vcard/ns#AddressBook>;
              <http://www.w3.org/ns/solid/terms#instance> <${addressBook}#this> .
          }
        `)
        await patchResource(page, profileUrl, `
          DELETE DATA {
            <${profileUrl}#me> <http://xmlns.com/foaf/0.1/knows> <${friendWebId}> .
          }
        `)
      })
    }
  })

  test('queues a selected WebID without navigating away', async ({ page }) => {
    const resource = await makeFile(page, 'people-picker-open')
    try {
      await openManageAccessForResource(page, resource.fileUrl, false)
      const modal = page.locator('solid-ui-access-control-modal')
      const picker = modal.locator('solid-ui-combobox.access-principal-combobox')
      const input = picker.locator('input[role="combobox"]')
      await input.fill(viewerUser.webId)
      const option = picker.locator('[role="option"]').first()
      await expect(option).toBeVisible()

      const pageUrl = page.url()
      const pages = page.context().pages().length
      await option.click()
      await expect(modal.locator('.access-grants-pending-item')).toHaveCount(1)
      expect(page.url()).toBe(pageUrl)
      expect(page.context().pages()).toHaveLength(pages)
      await modal.getByRole('button', { name: 'Cancel', exact: true }).click()
    } finally {
      await dispose(page, resource)
    }
  })

  for (const kind of ['file', 'folder'] as const) {
    test(`persists public data-access roles without Control on a ${kind}`, async ({ page, request }) => {
      // Five role round-trips with a reload per open exceed the default budget on folders.
      test.setTimeout(360_000)
      const resource = kind === 'folder'
        ? await makeFolderAndFile(page, 'public-roles')
        : await makeFile(page, 'public-roles')
      const target = resource.folderUrl ?? resource.fileUrl
      try {
        for (const role of ['Viewer', 'Commenter', 'Appender', 'Editor', 'No Access'] as const) {
          await openManageAccessForResource(page, target, kind === 'folder')
          const selector = page.locator('solid-ui-access-control-general-access .access-role-select--public').first()
          await expect(selector.locator('solid-ui-combobox-option')).toHaveText([
            'No Access', 'Viewer', 'Commenter', 'Appender', 'Editor'
          ])
          await selectPublicRole(selector.locator('input[role="combobox"]'), role)
          await saveContainerScope(page, 'folder+contents')

          const quads = await readAcl(page, resource.aclUrl)
          const publicRules = quads.filter(item =>
            item.predicate.value === aclAgentClass && item.object.value === foafAgent &&
            quads.some(candidate => candidate.subject.equals(item.subject) &&
              (candidate.predicate.value === acl.accessTo || candidate.predicate.value === aclDefault) &&
              candidate.object.value === target)
          ).map(item => item.subject)
          const values = (predicate: string) => quads.filter(item =>
            publicRules.some(subject => subject.equals(item.subject)) && item.predicate.value === predicate
          ).map(item => item.object.value)
          const expectedModes = role === 'No Access' ? [] : accessRoleModes[role]
          expect([...new Set(values(acl.mode))].sort()).toEqual([...expectedModes].sort())
          if (role === 'No Access') {
            expect(publicRules).toEqual([])
          } else {
            expect(values(acl.accessTo)).toContain(target)
            if (kind === 'folder') expect(values(aclDefault)).toContain(target)
          }

          const read = await request.get(resource.fileUrl)
          if (expectedModes.includes(acl.read)) expect(read.status()).toBe(200)
          else expect([401, 403]).toContain(read.status())
          const write = await request.put(resource.fileUrl, {
            headers: { 'content-type': 'text/plain' },
            data: 'Public editor updated the E2E file'
          })
          if (role === 'Editor') expect(write.ok()).toBe(true)
          else expect([401, 403]).toContain(write.status())

          await openManageAccessForResource(page, target, kind === 'folder')
          await expect(selector.locator('input[role="combobox"]:visible').first()).toHaveValue(role)
          await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeDisabled()
          await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        }
      } finally {
        await dispose(page, resource)
      }
    })
  }

  test('allows unauthenticated public reads when a public Read grant is supported', async ({ page, request }) => {
    const resource = await makeFile(page, 'public')
    try {
      await grant(page, resource.aclUrl, resource.fileUrl, foafAgent, { publicAgent: true })
      const response = await request.get(resource.fileUrl)
      expect(response.status()).toBe(200)
      expect(await response.text()).toContain('ACL E2E')
    } finally {
      await dispose(page, resource)
    }
  })
})
