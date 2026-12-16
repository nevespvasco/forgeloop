import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { AppError } from '../errors'
import { commandEnv } from '../exec'
import { scrubSecrets } from '../integrations/ci-logs'
import { ApiHttp } from '../integrations/net'
import type { QualityIssue, QualityReport, QualityState, QualityStatus } from '@shared/quality'
import type { SecretStore } from '../store/secrets'

export type { QualityIssue, QualityReport, QualityState, QualityStatus }

/**
 * A SonarQube Community server on this machine, set up and used from the app (ADR-0137). Docker is the user's own and is only
 * ever started as an argument vector; the server is reached on loopback only; the administrator password and the token live in
 * the secret store and never leave this module except in a child's environment. Everything the server answers is hostile.
 */

export const SONAR_PORT = 9002
export const SONAR_CONTAINER = 'forgeloop-quality-sonarqube'
export const SONAR_IMAGE = 'sonarqube:community'
export const SCANNER_IMAGE = 'sonarsource/sonar-scanner-cli:latest'
export const ADMIN_SECRET = 'integration:sonarqube-admin'
export const TOKEN_SECRET = 'integration:sonarqube'
/** What Elasticsearch needs; below this the server stops at start. */
export const MIN_MAP_COUNT = 262_144
const MAX_ISSUES = 40
const START_TIMEOUT_MS = 5 * 60_000
const SCAN_TIMEOUT_MS = 20 * 60_000

export interface DockerResult {
  code: number
  stdout: string
  stderr: string
  /** The `docker` program is not installed or not on the path. */
  missing: boolean
}

export interface QualityDeps {
  secrets: SecretStore
  docker(args: string[], options?: { timeoutMs?: number; env?: Record<string, string> }): Promise<DockerResult>
  fetch?: typeof fetch
  platform?: NodeJS.Platform
  /** Linux only: the kernel's `vm.max_map_count`; undefined when it cannot be read. */
  mapCount?(): Promise<number | undefined>
  /** Tests only. */
  sleep?(ms: number): Promise<void>
  startTimeoutMs?: number
}

export interface QualityService {
  status(): Promise<QualityStatus>
  /** Starts Docker's container and makes the token. `pull` allows the one big download. */
  setup(options: { pull: boolean }): Promise<QualityStatus>
  stop(): Promise<QualityStatus>
  analyse(request: { projectPath: string; projectKey: string; projectName: string; lcov?: boolean }): Promise<QualityReport>
}

/** The real Docker: argument vector, allow-listed environment plus only what the caller adds. */
export function nodeDocker(): QualityDeps['docker'] {
  return (args, options = {}) =>
    new Promise((resolve) => {
      execFile('docker', args, { env: { ...commandEnv(), ...options.env }, timeout: options.timeoutMs ?? 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => { // NOSONAR: the user's own Docker from their PATH, an argument vector, no shell and an allow-listed environment (ADR-0137)
        const e = error as (NodeJS.ErrnoException & { code?: number | string }) | null
        resolve({ code: typeof e?.code === 'number' ? e.code : e ? 1 : 0, stdout: String(stdout), stderr: String(stderr), missing: e?.code === 'ENOENT' })
      })
    })
}

export const nodeMapCount = async (): Promise<number | undefined> => {
  const value = Number((await readFile('/proc/sys/vm/max_map_count', 'utf8').catch(() => '')).trim())
  return Number.isFinite(value) && value > 0 ? value : undefined
}

const oneLine = (text: unknown, max = 200, secrets: readonly string[] = []): string => scrubSecrets(String(text ?? ''), secrets).replace(/\s+/g, ' ').trim().slice(0, max)

const IssueSchema = z.object({
  component: z.string().max(500).catch(''),
  line: z.number().int().min(0).max(10_000_000).catch(0),
  severity: z.string().max(30).catch(''),
  impacts: z.array(z.object({ severity: z.string().max(30).catch('') })).max(5).catch([]),
  rule: z.string().max(120).catch(''),
  message: z.string().max(2000).catch('')
})

/** A file path from the server: relative, plain characters, never `..`. Only ever shown. */
function plainPath(component: string, projectKey: string): string {
  const raw = component.startsWith(`${projectKey}:`) ? component.slice(projectKey.length + 1) : component
  return raw.replace(/[^\w ./@+-]/g, '_').split('/').filter((part) => part !== '' && part !== '.' && part !== '..').join('/').slice(0, 200)
}

/** A project key is part of an API path and a scanner argument: letters, digits and a few signs only. */
export function safeProjectKey(raw: string): string {
  const key = raw.toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 80)
  let start = 0
  while (key[start] === '-') start++
  let end = key.length
  while (end > start && key[end - 1] === '-') end--
  return `forgeloop-${key.slice(start, end) || 'project'}`
}

export function createQualityService(deps: QualityDeps): QualityService {
  const platform = deps.platform ?? process.platform
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const base = `http://127.0.0.1:${SONAR_PORT}`
  let setupRunning: Promise<QualityStatus> | undefined

  const client = (auth: () => Promise<string | undefined>, secrets: () => string[] = () => []): ApiHttp =>
    new ApiHttp({
      base,
      service: 'SonarQube',
      fetch: deps.fetch,
      timeoutMs: 15_000,
      secrets,
      headers: async (): Promise<Record<string, string>> => {
        const value = await auth()
        return value ? { Authorization: `Basic ${Buffer.from(`${value}:`).toString('base64')}` } : {}
      }
    })
  const basic = (login: string, password: string): ApiHttp =>
    new ApiHttp({
      base,
      service: 'SonarQube',
      fetch: deps.fetch,
      timeoutMs: 15_000,
      secrets: () => [password],
      headers: async () => ({ Authorization: `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}` })
    })

  /** The API is read through its own retry: the server drops a connection now and then while it settles. */
  async function withRetry<T>(run: () => Promise<T>): Promise<T> {
    let last: unknown
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await run()
      } catch (error) {
        last = error
        if (!(error instanceof AppError) || !error.retryable) throw error
        await sleep(1000)
      }
    }
    throw last
  }

  const serverUp = async (): Promise<boolean> => {
    try {
      const response = await client(async () => undefined).send({ path: '/api/system/status' })
      return response.ok && (JSON.parse(response.text) as { status?: string }).status === 'UP'
    } catch {
      return false
    }
  }

  const containerState = async (): Promise<'missing' | 'running' | 'stopped'> => {
    const result = await deps.docker(['container', 'inspect', '-f', '{{.State.Running}}', SONAR_CONTAINER])
    if (result.code !== 0) return 'missing'
    return result.stdout.trim() === 'true' ? 'running' : 'stopped'
  }

  const tokenWorks = async (token: string): Promise<boolean> => {
    try {
      const response = await client(async () => token, () => [token]).send({ path: '/api/authentication/validate' })
      return response.ok && (JSON.parse(response.text) as { valid?: boolean }).valid === true
    } catch {
      return false
    }
  }

  async function status(): Promise<QualityStatus> {
    const hasToken = await deps.secrets.has(TOKEN_SECRET)
    const out = (state: QualityState, message: string): QualityStatus => ({ state, message, hasToken })
    const version = await deps.docker(['version', '--format', '{{.Server.Version}}'])
    if (version.missing) return out('no-docker', 'Docker is not installed. Install Docker, then press Set up.')
    if (version.code !== 0) return out('no-docker', 'Docker is installed but not running. Start it, then press Set up.')
    const container = await containerState()
    if (container === 'missing') {
      const image = await deps.docker(['image', 'inspect', SONAR_IMAGE])
      if (image.code !== 0) return out('image-missing', 'The first set-up downloads the SonarQube image (about 1 GB). Press Set up to start it.')
    }
    if (platform === 'linux') {
      const count = await deps.mapCount?.()
      if (count !== undefined && count < MIN_MAP_COUNT && container !== 'running')
        return out('low-map-count', `SonarQube needs a higher kernel limit. Run once in a terminal: sudo sysctl -w vm.max_map_count=${MIN_MAP_COUNT * 2}`)
    }
    if (container !== 'running') return out('stopped', 'The local server is stopped. Press Set up to start it.')
    if (!(await serverUp())) return out('starting', 'The local server is starting. The first start takes a minute or two.')
    const token = await deps.secrets.get(TOKEN_SECRET)
    if (token && (await tokenWorks(token))) return out('ready', 'The local server is ready.')
    const admin = await deps.secrets.get(ADMIN_SECRET)
    if (!admin && !(await defaultLoginWorks())) return out('password-unknown', 'A server from an earlier set-up answers, but its administrator password is not known to this app. Remove the Docker volumes named forgeloop-quality-sonarqube-* and set up again.')
    return out('no-token', 'The server is running. Press Set up to finish.')
  }

  const defaultLoginWorks = async (): Promise<boolean> => {
    try {
      const response = await basic('admin', 'admin').send({ path: '/api/authentication/validate' })
      return response.ok && (JSON.parse(response.text) as { valid?: boolean }).valid === true
    } catch {
      return false
    }
  }

  async function makeToken(): Promise<void> {
    let password = await deps.secrets.get(ADMIN_SECRET)
    if (!password) {
      // The new password is saved before it is used, so a crash between the two never leaves a server nobody can open.
      const fresh = randomBytes(18).toString('base64url')
      await deps.secrets.set(ADMIN_SECRET, fresh)
      try {
        await withRetry(() => basic('admin', 'admin').ok({ method: 'POST', path: `/api/users/change_password?login=admin&previousPassword=admin&password=${encodeURIComponent(fresh)}` }))
      } catch (error) {
        await deps.secrets.delete(ADMIN_SECRET)
        // A wrong previous password is a 400, not a 401: any refusal here means the server has a password this app does not know.
        throw error instanceof AppError && !error.retryable
          ? new AppError('The local server already has an administrator password this app does not know. Remove the Docker volumes named forgeloop-quality-sonarqube-* and set up again.', 'config')
          : error
      }
      password = fresh
    }
    const name = `forgeloop-${Date.now().toString(36)}`
    const body = await withRetry(() => basic('admin', password as string).json({ method: 'POST', path: `/api/user_tokens/generate?name=${name}&type=USER_TOKEN` }))
    const token = z.object({ token: z.string().min(8).max(200) }).safeParse(body)
    if (!token.success) throw new AppError('SonarQube did not return a token.', 'bad-request')
    await deps.secrets.set(TOKEN_SECRET, token.data.token)
  }

  async function runSetup(pull: boolean): Promise<QualityStatus> {
    const first = await status()
    if (first.state === 'no-docker' || first.state === 'low-map-count' || first.state === 'password-unknown' || first.state === 'ready') return first
    if (first.state === 'image-missing' && !pull) return first
    const container = await containerState()
    if (container === 'stopped') {
      const started = await deps.docker(['start', SONAR_CONTAINER])
      if (started.code !== 0) throw new AppError(`Docker could not start the server: ${oneLine(started.stderr)}`, 'unknown')
    } else if (container === 'missing') {
      if (first.state === 'image-missing') {
        const pulled = await deps.docker(['pull', SONAR_IMAGE], { timeoutMs: 30 * 60_000 })
        if (pulled.code !== 0) throw new AppError(`Docker could not download the image: ${oneLine(pulled.stderr)}`, 'network')
      }
      const run = await deps.docker([
        'run', '-d', '--name', SONAR_CONTAINER,
        '-p', `127.0.0.1:${SONAR_PORT}:9000`,
        '-v', `${SONAR_CONTAINER}-data:/opt/sonarqube/data`,
        '-v', `${SONAR_CONTAINER}-extensions:/opt/sonarqube/extensions`,
        '-v', `${SONAR_CONTAINER}-logs:/opt/sonarqube/logs`,
        SONAR_IMAGE
      ])
      if (run.code !== 0) throw new AppError(`Docker could not create the server: ${oneLine(run.stderr)}`, 'unknown')
    }
    const deadline = Date.now() + (deps.startTimeoutMs ?? START_TIMEOUT_MS)
    while (!(await serverUp())) {
      if ((await containerState()) !== 'running') throw new AppError('The server stopped while starting. On Linux the usual cause is a low vm.max_map_count.', 'unknown')
      if (Date.now() > deadline) throw new AppError('The server did not answer in time. Press Set up again to keep waiting.', 'timeout', { retryable: true })
      await sleep(3000)
    }
    const token = await deps.secrets.get(TOKEN_SECRET)
    if (!token || !(await tokenWorks(token))) await makeToken()
    return status()
  }

  return {
    status,
    setup(options) {
      // One set-up at a time: a second press joins the first.
      setupRunning ??= runSetup(options.pull).finally(() => (setupRunning = undefined))
      return setupRunning
    },
    async stop() {
      if ((await containerState()) === 'running') await deps.docker(['stop', SONAR_CONTAINER], { timeoutMs: 120_000 })
      return status()
    },
    async analyse(request) {
      const key = safeProjectKey(request.projectKey)
      const current = await status()
      if (current.state !== 'ready') throw new AppError(`The code quality server is not ready: ${current.message}`, 'config')
      const token = (await deps.secrets.get(TOKEN_SECRET)) as string
      const hostUrl = platform === 'linux' ? `http://127.0.0.1:${SONAR_PORT}` : `http://host.docker.internal:${SONAR_PORT}`
      const uid = typeof process.getuid === 'function' && platform === 'linux' ? [`${process.getuid()}:${process.getgid?.()}`] : []
      const args = [
        'run', '--rm', ...(platform === 'linux' ? ['--network', 'host'] : []), ...(uid[0] ? ['--user', uid[0]] : []),
        '-e', 'SONAR_TOKEN', '-e', 'SONAR_USER_HOME=/usr/src/.scannerwork/home',
        '-v', `${request.projectPath}:/usr/src`,
        SCANNER_IMAGE,
        `-Dsonar.host.url=${hostUrl}`, `-Dsonar.projectKey=${key}`, `-Dsonar.projectName=${request.projectName.replace(/[^\w .-]/g, '_').slice(0, 100)}`,
        ...(request.lcov ? ['-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info'] : []),
        '-Dsonar.qualitygate.wait=true', '-Dsonar.qualitygate.timeout=600'
      ]
      const result = await deps.docker(args, { timeoutMs: SCAN_TIMEOUT_MS, env: { SONAR_TOKEN: token } })
      const output = scrubSecrets(`${result.stdout}${result.stderr}`, [token])
      // A failing quality gate also exits non-zero: that is a result, read below. Anything else is a scanner failure.
      if (result.code !== 0 && !/QUALITY GATE STATUS: FAILED/i.test(output)) {
        const tail = output.split('\n').filter((l) => /ERROR/.test(l)).slice(-6).map((l) => oneLine(l)).join(' | ')
        throw new AppError(`The scanner failed (exit ${result.code}). ${tail}`.trim(), 'unknown')
      }
      return readReport(client(async () => token, () => [token]), key, [token])
    }
  }
}

async function readReport(http: ApiHttp, key: string, secrets: readonly string[]): Promise<QualityReport> {
  const encoded = encodeURIComponent(key)
  const gate = z.object({ projectStatus: z.object({ status: z.string().max(20).catch('NONE'), conditions: z.array(z.object({ status: z.string().max(20).catch(''), metricKey: z.string().max(80).catch(''), actualValue: z.string().max(40).catch(''), errorThreshold: z.string().max(40).catch('') })).max(40).catch([]) }).catch({ status: 'NONE', conditions: [] }) }).catch({ projectStatus: { status: 'NONE', conditions: [] } }).parse(await http.json({ path: `/api/qualitygates/project_status?projectKey=${encoded}` }))
  const status = gate.projectStatus.status === 'OK' || gate.projectStatus.status === 'ERROR' ? gate.projectStatus.status : 'NONE'
  const failedConditions = gate.projectStatus.conditions.filter((c) => c.status === 'ERROR').map((c) => `${oneLine(c.metricKey, 80, secrets)} is ${oneLine(c.actualValue, 40, secrets)} (limit ${oneLine(c.errorThreshold, 40, secrets)})`)
  const issues: QualityIssue[] = []
  let total = 0
  for (let page = 1; page <= 5 && issues.length < MAX_ISSUES; page++) {
    const data = z.object({ paging: z.object({ total: z.number().int().min(0).catch(0) }).catch({ total: 0 }), issues: z.array(z.unknown()).max(100).catch([]) }).parse(await http.json({ path: `/api/issues/search?componentKeys=${encoded}&resolved=false&ps=100&p=${page}&s=SEVERITY&asc=false` }))
    total = data.paging.total
    for (const raw of data.issues) {
      const parsed = IssueSchema.safeParse(raw)
      if (!parsed.success) continue
      const i = parsed.data
      issues.push({ file: plainPath(i.component, key), line: i.line, severity: oneLine(i.severity || i.impacts[0]?.severity, 30, secrets), rule: oneLine(i.rule, 120, secrets), message: oneLine(i.message, 200, secrets) })
    }
    if (data.issues.length < 100) break
  }
  const shown = issues.slice(0, MAX_ISSUES)
  const clean = total === 0 && (status === 'OK' || status === 'NONE')
  const lines = [`Code quality: gate ${status}, ${total} open issue(s).`, ...failedConditions.map((c) => `Gate condition failed: ${c}`)]
  if (shown.length) lines.push('', 'Issues (file:line severity rule: message):', ...shown.map((i) => `${i.file}:${i.line} ${i.severity} ${i.rule}: ${i.message}`))
  if (total > shown.length) lines.push(`... and ${total - shown.length} more.`)
  return { gate: status, failedConditions, issues: shown, total, clean, text: lines.join('\n') }
}
