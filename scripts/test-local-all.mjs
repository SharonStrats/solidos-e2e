import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const baseURL = process.env.E2E_BASE_URL || 'http://localhost:3100'
if (process.env.E2E_EXTERNAL_SERVER === 'true' || !/^https?:\/\/localhost:3100\/?$/.test(baseURL)) {
  console.error('[e2e-local] The local workflow requires SolidOS at http://localhost:3100.')
  console.error('[e2e-local] Use npm run test:all with E2E_EXTERNAL_SERVER=true for an external target.')
  process.exit(1)
}
const publicProfileURL = process.env.E2E_PROFILE_URL || 'https://sharon.pivot-test.solidproject.org:3000/profile/card#me'
const runtimeFile = resolve(process.env.E2E_RUNTIME_FILE || '.e2e-runtime.json')
const pivotDataRoot = process.env.E2E_PIVOT_DATA_ROOT || resolve('../pivot/data')

function run(command, args, env) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env,
    stdio: 'inherit'
  })

  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status || 1)
}

const environment = {
  ...process.env,
  E2E_BASE_URL: baseURL,
  E2E_PIVOT_DATA_ROOT: pivotDataRoot,
  E2E_RUN_SMOKE: 'true',
  E2E_RUN_AUTH: 'true',
  E2E_RUN_LOCAL_PROFILE: 'true',
  E2E_USE_LOCAL_RUNTIME: 'true',
  E2E_RUN_PROFILE_NAVIGATION: 'true',
  E2E_RUN_DATABROWSER: 'true',
  E2E_RUN_HUMAN_READABLE: 'true',
  E2E_RUN_ACCESS_CONTROL_SERVER: 'true'
}

async function requireRunningApplication() {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)

  try {
    await fetch(baseURL, {
      signal: controller.signal,
      redirect: 'manual'
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error(`[e2e-local ${new Date().toISOString()}] Server is not running at ${baseURL}: ${reason}`)
    console.error('[e2e-local] Please start SolidOS at http://localhost:3100, then run the E2E suite again.')
    process.exit(1)
  } finally {
    clearTimeout(timeout)
  }
}

await requireRunningApplication()

let runtimeNeedsSetup = !existsSync(runtimeFile)
if (!runtimeNeedsSetup) {
  try {
    const existingRuntime = JSON.parse(readFileSync(runtimeFile, 'utf8'))
    const requiredRuntimeFields = [
      existingRuntime.authenticated === true,
      Boolean(existingRuntime.email && existingRuntime.password),
      Boolean(existingRuntime.profileFile && existsSync(existingRuntime.profileFile)),
      Boolean(existingRuntime.profileUrl && existingRuntime.podUrl && existingRuntime.webId),
      Boolean(existingRuntime.storageState && existsSync(existingRuntime.storageState))
    ]
    runtimeNeedsSetup = requiredRuntimeFields.some(value => !value)
    if (runtimeNeedsSetup) {
      console.log(`[e2e-local ${new Date().toISOString()}] Existing runtime is incomplete or unauthenticated; recreating disposable runtime`)
    }
  } catch {
    runtimeNeedsSetup = true
    console.log(`[e2e-local ${new Date().toISOString()}] Existing runtime state is unreadable; recreating disposable runtime`)
  }
}

if (runtimeNeedsSetup) {
  console.log(`[e2e-local ${new Date().toISOString()}] No runtime found; creating a disposable account`)
  run('npm', ['run', 'setup:local'], environment)
}

const runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'))
environment.E2E_RUN_PROFILE_READS = 'true'
environment.E2E_PROFILE_URL = publicProfileURL
console.log(`[e2e-local ${new Date().toISOString()}] Public profile reads use ${publicProfileURL}`)

console.log(`[e2e-local ${new Date().toISOString()}] Running all tests supported by ${baseURL}`)
run('npx', ['playwright', 'test'], environment)
