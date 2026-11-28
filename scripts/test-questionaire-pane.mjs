import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const solidOsBaseUrl = 'http://localhost:3100'
const questionnaireBaseUrl = process.env.E2E_QUESTIONAIRE_BASE_URL || 'http://localhost:4200'
const studyCardEndpoint = process.env.E2E_STUDY_CARD_ENDPOINT || 'http://127.0.0.1:5001'
const runtimeFile = resolve(process.env.E2E_RUNTIME_FILE || '.e2e-runtime.json')
const pivotDataRoot = process.env.E2E_PIVOT_DATA_ROOT || resolve('../pivot/data')

function run (command, args, env) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env,
    stdio: 'inherit'
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status || 1)
}

async function requireRunningApplication (url, label) {
  try {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
  } catch (error) {
    throw new Error(`${label} is not running at ${url}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

await requireRunningApplication(solidOsBaseUrl, 'SolidOS')
await requireRunningApplication(`${questionnaireBaseUrl}/standalone/index.html`, 'Questionnaire pane')

const environment = {
  ...process.env,
  E2E_BASE_URL: solidOsBaseUrl,
  E2E_QUESTIONAIRE_BASE_URL: questionnaireBaseUrl,
  E2E_STUDY_CARD_ENDPOINT: studyCardEndpoint,
  E2E_PIVOT_DATA_ROOT: pivotDataRoot,
  E2E_RUN_QUESTIONAIRE_PANE: 'true',
  E2E_USE_LOCAL_RUNTIME: 'true'
}

if (!existsSync(runtimeFile)) {
  console.log('[e2e-questionaire-pane] Creating the disposable account on localhost:3100')
  run('npm', ['run', 'setup:local'], environment)
} else {
  try {
    const runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'))
    if (runtime.baseURL !== solidOsBaseUrl || !runtime.authenticated) {
      throw new Error('runtime is not an authenticated localhost:3100 runtime')
    }
  } catch {
    console.log('[e2e-questionaire-pane] Recreating the disposable localhost:3100 runtime')
    run('npm', ['run', 'setup:local'], environment)
  }
}

console.log(`[e2e-questionaire-pane] Account/runtime: ${solidOsBaseUrl}`)
console.log(`[e2e-questionaire-pane] Questionnaire app: ${questionnaireBaseUrl}`)
console.log(`[e2e-questionaire-pane] Study-card service: ${studyCardEndpoint}`)
run('npx', ['playwright', 'test', 'tests/questionaire-pane'], environment)
