#!/usr/bin/env node
// A SonarQube Community server on this machine (Docker, loopback only), its scanner, and its findings as short plain text.
// Nothing here talks to anything but 127.0.0.1. The token lives in sonar-project.local.properties at the repository root,
// which is git-ignored: never in a command, a flow file or the committed sonar-project.properties (that one is for CI).
//
//   node tools/quality/sonar-local.mjs up        start the server (first time: creates the container), wait until it answers
//   node tools/quality/sonar-local.mjs scan      run the tests with coverage, analyse the repository, then print the quality gate and the open issues
//                                                (--no-coverage skips the tests and reuses coverage/lcov.info if it is there)
//   node tools/quality/sonar-local.mjs issues    print the gate and the open issues of the last analysis, without scanning
//   node tools/quality/sonar-local.mjs down      stop the server (its data stays in Docker volumes)
//   add --max N to list at most N issues (default 40)
//
// scan / issues: exit 0 and a last line SONAR_LOCAL_CLEAN when the gate passed and nothing is open, 1 when something is,
// 2 when the server, the token or Docker is missing.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const LOCAL_SETTINGS = join(root, 'sonar-project.local.properties')
const CONTAINER = 'forgeloop-sonarqube'
const SERVER_IMAGE = 'sonarqube:community'
const SCANNER_IMAGE = 'sonarsource/sonar-scanner-cli:latest'
// Its own server on 9001, so a SonarQube another project runs on 9000 is never touched. sonar.host.url in the local settings
// may point elsewhere, on loopback only.
const DEFAULT_HOST = 'http://127.0.0.1:9001'
const PORT = 9001
const MAX_MESSAGE = 200

const args = process.argv.slice(2)
const command = args[0] ?? 'scan'
const maxIndex = args.indexOf('--max')
function localHost() {
  if (!existsSync(LOCAL_SETTINGS)) return DEFAULT_HOST
  const match = /^\s*sonar\.host\.url\s*=\s*(\S+)\s*$/m.exec(readFileSync(LOCAL_SETTINGS, 'utf8'))
  if (!match) return DEFAULT_HOST
  const url = new URL(match[1])
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('sonar.host.url must be http on 127.0.0.1 or localhost: this script only talks to a server on this machine.')
  }
  return url.origin
}
const HOST = localHost()
const max = maxIndex >= 0 ? Math.max(1, Math.min(500, Number(args[maxIndex + 1]) || 40)) : 40

class Missing extends Error {}

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE)
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() // NOSONAR: the developer's own tool from their PATH, run with an argument vector and no shell

function readSettings() {
  if (!existsSync(LOCAL_SETTINGS)) {
    throw new Missing(
      'sonar-project.local.properties is missing. Copy tools/quality/sonar-project.local.properties.example to the repository root ' +
        'as sonar-project.local.properties and put your token in it (see tools/quality/README.md).'
    )
  }
  if ((statSync(LOCAL_SETTINGS).mode & 0o077) !== 0) console.error('Note: sonar-project.local.properties holds a token; chmod 600 it.')
  const settings = {}
  for (const line of readFileSync(LOCAL_SETTINGS, 'utf8').split('\n')) {
    const match = /^\s*([\w.]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (match && !line.trimStart().startsWith('#')) settings[match[1]] = match[2]
  }
  const token = settings['sonar.token'] ?? ''
  const projectKey = settings['sonar.projectKey'] || 'forgeloop-local'
  if (!token || token.startsWith('<')) throw new Missing('sonar.token is not set in sonar-project.local.properties.')
  if (!/^[\w.:-]{1,400}$/.test(projectKey)) throw new Missing('sonar.projectKey in sonar-project.local.properties is not a valid key.')
  return { token, projectKey }
}

async function api(path, token) {
  // A connection can drop once right after the scanner container exits: try again a few times before giving up.
  let response
  for (let attempt = 1; ; attempt++) {
    try {
      response = await fetch(`${HOST}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(15_000) })
      break
    } catch (error) {
      if (attempt >= 4) throw new Error(`${path.split('?')[0]}: ${error instanceof Error ? (error.cause?.code ?? error.message) : String(error)}`)
      await new Promise((r) => setTimeout(r, 2000 * attempt))
    }
  }
  if (response.status === 401) throw new Missing('The server refused the token in sonar-project.local.properties (401). Generate a new one.')
  if (!response.ok) throw new Error(`${path.split('?')[0]} answered ${response.status}`)
  return response.json()
}

async function serverUp() {
  try {
    const status = await api('/api/system/status')
    return status.status === 'UP'
  } catch (error) {
    if (error instanceof Missing) throw error
    return false
  }
}

async function up() {
  if (await serverUp()) {
    console.log(`SonarQube is already up at ${HOST}.`)
    return 0
  }
  const exists = spawnSync('docker', ['container', 'inspect', CONTAINER], { stdio: 'ignore' }).status === 0 // NOSONAR: the developer's own tool from their PATH, run with an argument vector and no shell
  if (exists) docker('start', CONTAINER)
  else
    docker(
      'run', '-d', '--name', CONTAINER,
      '-p', `127.0.0.1:${PORT}:9000`,
      '-v', 'forgeloop-sonarqube-data:/opt/sonarqube/data',
      '-v', 'forgeloop-sonarqube-extensions:/opt/sonarqube/extensions',
      '-v', 'forgeloop-sonarqube-logs:/opt/sonarqube/logs',
      SERVER_IMAGE
    )
  console.log('Waiting for SonarQube to start (the first start takes a minute or two)...')
  const deadline = Date.now() + 5 * 60_000
  while (Date.now() < deadline) {
    if (await serverUp()) {
      console.log(`SonarQube is up at ${HOST}.`)
      return 0
    }
    const running = spawnSync('docker', ['container', 'inspect', '-f', '{{.State.Running}}', CONTAINER], { encoding: 'utf8' }).stdout.trim() // NOSONAR: the developer's own tool from their PATH, run with an argument vector and no shell
    if (running === 'false') break
    await new Promise((r) => setTimeout(r, 3000))
  }
  console.error(`SonarQube did not come up. Look at: docker logs ${CONTAINER}`)
  console.error('On Linux the usual cause is "vm.max_map_count is too low": sudo sysctl -w vm.max_map_count=524288')
  return 2
}

/** The tests with coverage (vitest, V8), so the analysis can read coverage/lcov.info. Failing tests do not stop the analysis: the report still counts. */
function coverage() {
  console.log('Running the tests with coverage...')
  const result = spawnSync('npm', ['run', 'test:coverage'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) // NOSONAR: the developer's own tool from their PATH, run with an argument vector and no shell
  if (result.status !== 0) console.error('Note: the tests did not all pass, so coverage may be incomplete. Run npm test to see why.')
}

function scanner({ token, projectKey }) {
  // The committed sonar-project.properties (sources, tests, exclusions) is read as it is; only where to send it changes.
  const uid = typeof process.getuid === 'function' ? `${process.getuid()}:${process.getgid()}` : undefined
  const argv = [
    'run', '--rm', '--network', 'host',
    ...(uid ? ['--user', uid] : []),
    '-e', 'SONAR_TOKEN',
    '-e', 'SONAR_USER_HOME=/usr/src/.scannerwork/home',
    '-v', `${root}:/usr/src`,
    SCANNER_IMAGE,
    `-Dsonar.host.url=${HOST}`,
    `-Dsonar.projectKey=${projectKey}`,
    '-Dsonar.projectName=Forgeloop (local)',
    ...(existsSync(join(root, 'coverage', 'lcov.info')) ? ['-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info'] : []),
    '-Dsonar.qualitygate.wait=true',
    '-Dsonar.qualitygate.timeout=600'
  ]
  console.log('Scanning (this takes a few minutes)...')
  const result = spawnSync('docker', argv, { env: { ...process.env, SONAR_TOKEN: token }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) // NOSONAR: the developer's own tool from their PATH, run with an argument vector and no shell
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  // A failing quality gate also exits non-zero: that is a result, read below. Anything else is a scanner failure.
  if (result.status !== 0 && !/QUALITY GATE STATUS: FAILED/i.test(output)) {
    const tail = output.split('\n').filter((l) => /ERROR|error/.test(l)).slice(-8).map(oneLine).join('\n')
    throw new Error(`the scanner failed (exit ${result.status}).\n${tail}`)
  }
}

async function report({ token, projectKey }) {
  const key = encodeURIComponent(projectKey)
  const gate = await api(`/api/qualitygates/project_status?projectKey=${key}`, token)
  const status = gate.projectStatus?.status ?? 'NONE'
  const failed = (gate.projectStatus?.conditions ?? []).filter((c) => c.status === 'ERROR')
  const issues = []
  let total = 0
  for (let page = 1; page <= 5 && issues.length < max; page++) {
    const data = await api(`/api/issues/search?componentKeys=${key}&resolved=false&ps=100&p=${page}&s=SEVERITY&asc=false`, token)
    total = data.paging?.total ?? data.total ?? 0
    issues.push(...(data.issues ?? []))
    if ((data.issues ?? []).length < 100) break
  }
  const hotspots = await api(`/api/hotspots/search?projectKey=${key}&status=TO_REVIEW&ps=1`, token).catch(() => null)
  const hotspotTotal = hotspots?.paging?.total ?? 0

  console.log(`SonarQube (local, ${projectKey}): quality gate ${status}, ${total} open issue(s), ${hotspotTotal} security hotspot(s) to review.`) // NOSONAR: every value is one line and capped by oneLine() before it is printed
  for (const c of failed) console.log(`Gate condition failed: ${oneLine(c.metricKey)} is ${oneLine(c.actualValue)} (limit ${oneLine(c.errorThreshold)})`)
  if (issues.length) {
    console.log('')
    console.log('Issues (file:line severity rule: message):')
    for (const i of issues.slice(0, max)) {
      const file = oneLine(String(i.component ?? '').replace(`${projectKey}:`, ''))
      const severity = oneLine(i.severity ?? i.impacts?.[0]?.severity ?? '')
      console.log(`${file}:${i.line ?? 0} ${severity} ${oneLine(i.rule)}: ${oneLine(i.message)}`)
    }
    if (total > max) console.log(`... and ${total - max} more (${HOST}/project/issues?id=${key}).`)
  }
  if (total === 0 && (status === 'OK' || status === 'NONE')) {
    console.log('SONAR_LOCAL_CLEAN')
    return 0
  }
  return 1
}

async function main() {
  if (command === 'up') return up()
  if (command === 'down') {
    if (spawnSync('docker', ['container', 'inspect', CONTAINER], { stdio: 'ignore' }).status !== 0) { // NOSONAR: the developer's own tool from their PATH, run with an argument vector and no shell
      console.log(`There is no ${CONTAINER} container. A server already on ${HOST} belongs to something else and is left running.`)
      return 0
    }
    docker('stop', CONTAINER)
    console.log('SonarQube stopped.')
    return 0
  }
  if (command !== 'scan' && command !== 'issues') throw new Missing(`Unknown command "${command}". Use up, scan, issues or down.`)
  const settings = readSettings()
  if (!(await serverUp())) throw new Missing(`SonarQube is not running at ${HOST}. Start it with: node tools/quality/sonar-local.mjs up`)
  if (command === 'scan') {
    if (!args.includes('--no-coverage')) coverage()
    scanner(settings)
  }
  return report(settings)
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Missing ? error.message : `SonarQube report failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
)
