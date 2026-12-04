import type { DeviceActionName, DeviceActionResult, DeviceStepConfig, ScreenshotRef } from '@shared/domain'
import { deviceActionsOf, deviceConfigIssues, describeDeviceTest } from '@shared/domain-helpers'
import { AppError } from '../errors'
import type { CommandResult } from '../exec'
import { resolveProjectPath } from '../project-files'
import { isExecutable } from './tools'
import type { ActionOutcome, DeviceHandle } from './types'

/** Real paths of the project files a Device step hands to its tools. Resolved after the approval, just before the device boots. */
export interface DevicePaths {
  /** The `.apk` or `.app` to install. */
  install?: string
  /** The `.xcworkspace` or `.xcodeproj` the iOS tests run from. */
  container?: string
  /** The project's Gradle wrapper. */
  gradlew?: string
}

/**
 * What can be wrong with a Device step without touching the disk or the device. The engine asks before the approval gate,
 * like the "command is empty" check, so a half-filled step fails at once and nothing waits for a yes first.
 */
export function checkDeviceStep(title: string, config: DeviceStepConfig | undefined): string | undefined {
  if (!config) return `Device step "${title}" has no settings.`
  if (!config.target) return `Choose an emulator or simulator for "${title}".`
  if (config.target.kind !== config.platform) return `"${title}" is set to ${config.platform === 'ios' ? 'iOS' : 'Android'} but its device is ${config.target.kind === 'ios' ? 'an iOS simulator' : 'an Android emulator'}. Pick a device again.`
  // The strict patterns (the schema only caps lengths, so a draft saves): the first problem, in the editor's own words.
  const issue = Object.values(deviceConfigIssues(config))[0]
  if (issue) return `Device step "${title}": ${issue}`
  return undefined
}

/**
 * Finds the project files the step's actions use, confined to the project folder (realpath, no symbolic links). A file an
 * earlier step builds is looked for now, after that step ran, and before the device boots, so a missing file never costs a boot.
 */
export async function resolveDevicePaths(config: DeviceStepConfig, projectPath: string | undefined): Promise<DevicePaths> {
  const paths: DevicePaths = {}
  const wantsTests = config.platform === 'android' ? config.test?.android : config.test?.ios
  if (!config.install && !wantsTests) return paths
  if (!projectPath) throw new AppError('This device step installs an app or runs tests, so it needs a project folder. Choose one on the Context tab.', 'config')
  const within = async <T>(what: string, work: Promise<T>): Promise<T> =>
    work.catch((error: unknown) => {
      throw new AppError(`${what}: ${error instanceof Error ? error.message : String(error)}`, 'not-found')
    })
  if (config.install) paths.install = await within('Install', resolveProjectPath(projectPath, config.install.path, config.platform === 'ios' ? 'directory' : 'file'))
  if (config.platform === 'android' && config.test?.android) {
    paths.gradlew = await within('Tests', resolveProjectPath(projectPath, 'gradlew', 'file').catch(() => {
      throw new Error('This project has no gradlew in its root folder. Add the Gradle wrapper (run `gradle wrapper`).')
    }))
    if (!isExecutable(paths.gradlew)) throw new AppError('Tests: gradlew is not executable. Run `chmod +x gradlew` in the project.', 'config')
  }
  if (config.platform === 'ios' && config.test?.ios) paths.container = await within('Tests', resolveProjectPath(projectPath, config.test.ios.container, 'directory'))
  return paths
}

/** The test program and its arguments, as a list: nothing here is ever joined into shell text. */
export function deviceTestArgv(config: DeviceStepConfig, paths: DevicePaths, deviceEnv: Record<string, string>): { file: string; args: string[] } | undefined {
  if (config.platform === 'android') {
    const test = config.test?.android
    if (!test || !paths.gradlew) return undefined
    return { file: paths.gradlew, args: [`:${test.module.replace(/^:/, '')}:${test.task}`] }
  }
  const test = config.test?.ios
  const udid = deviceEnv.SIMULATOR_UDID
  if (!test || !paths.container || !udid) return undefined
  const args = ['xcodebuild', 'test', /\.xcworkspace$/i.test(test.container) ? '-workspace' : '-project', paths.container, '-scheme', test.scheme]
  if (test.testPlan) args.push('-testPlan', test.testPlan)
  args.push('-destination', `id=${udid}`)
  return { file: 'xcrun', args }
}

const LABEL: Record<DeviceActionName, string> = {
  uninstall: 'Uninstall',
  install: 'Install',
  'clear-data': 'Clear data',
  launch: 'Launch',
  'open-url': 'Open link',
  test: 'Run tests',
  screenshot: 'Screenshot'
}

export interface RunDeviceActionsInput {
  config: DeviceStepConfig
  device: DeviceHandle
  paths: DevicePaths
  signal: AbortSignal
  /** A non-zero test exit code is recorded instead of failing the step (a test → fix loop). */
  allowFailure: boolean
  testTimeoutSec: number
  /** Runs the tests: `display` is the text the user saw, `argv` what actually runs. */
  runTests(display: string, argv: { file: string; args: string[] }, onData: (text: string) => void): Promise<CommandResult>
  /** Stores one screenshot with the run. Undefined when this build cannot. */
  saveScreenshot(png: Buffer): Promise<ScreenshotRef | undefined>
  /** Called after each action, so it is in the audit trail as it happens. */
  record(result: DeviceActionResult): Promise<void>
  /** Called with the text the step shows (one line per action, and the tests' own output). */
  write(text: string): void
}

export interface RunDeviceActionsResult {
  /** Why the step failed; unset when everything that had to work did. */
  failure?: string
  /** The tests' exit code, when they ran. */
  exitCode?: number | null
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`

/** Waits `ms`, or less if the signal aborts first. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * Runs the actions the step switched on, in their fixed order, on a device that is ready. The first action that fails stops
 * the rest, except the screenshot: a picture of the screen after a failure is the most useful one. Every action is reported
 * as it finishes. A cancel throws; everything else is an outcome.
 */
export async function runDeviceActions(input: RunDeviceActionsInput): Promise<RunDeviceActionsResult> {
  const { config, device, paths, signal } = input
  const actions = device.actions
  const planned = deviceActionsOf(config)
  if (planned.length > 0 && !actions) throw new AppError('This device cannot run actions.', 'config')
  const appId = config.appId ?? ''
  let failure: string | undefined
  let exitCode: number | null | undefined

  for (const action of planned) {
    if (signal.aborted) throw new AppError('Cancelled', 'cancelled')
    if (failure && action !== 'screenshot') continue
    const started = Date.now()
    let outcome: ActionOutcome
    try {
      outcome = await perform(action)
    } catch (error) {
      if (signal.aborted) throw new AppError('Cancelled', 'cancelled')
      outcome = { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
    if (signal.aborted) throw new AppError('Cancelled', 'cancelled')
    const ms = Date.now() - started
    if (!outcome.ok && !failure && !(action === 'test' && input.allowFailure)) failure = `${LABEL[action]} failed${outcome.detail ? `: ${outcome.detail.split('\n')[0]}` : '.'}`
    const first = outcome.detail?.split('\n')[0]
    input.write(`${outcome.ok ? '✓' : '✗'} ${LABEL[action]} (${seconds(ms)})${first ? ` — ${first}` : ''}\n`)
    const rest = outcome.ok ? [] : (outcome.detail ?? '').split('\n').slice(1).filter(Boolean)
    if (rest.length > 0) input.write(rest.map((line) => `    ${line}\n`).join(''))
    await input.record({ action, ok: outcome.ok, ms, ...(outcome.detail ? { detail: outcome.detail } : {}) })
  }
  return { ...(failure ? { failure } : {}), ...(exitCode !== undefined ? { exitCode } : {}) }

  async function perform(action: DeviceActionName): Promise<ActionOutcome> {
    const on = actions as NonNullable<typeof actions>
    switch (action) {
      case 'uninstall': {
        const result = await on.uninstall(appId, signal)
        // An app that is not there is the state the step wanted.
        return result.ok ? result : { ok: true, detail: 'It was not installed.' }
      }
      case 'install':
        return on.install(paths.install as string, signal)
      case 'clear-data':
        return on.clearData(appId, signal)
      case 'launch':
        return on.launch(appId, config.launch?.activity, signal)
      case 'open-url':
        return on.openUrl(config.openUrl?.url ?? '', signal)
      case 'screenshot': {
        // Let a screen that just opened finish drawing (a splash screen, an animation). A cancel ends the wait at once.
        if (config.screenshotDelaySec) await wait(config.screenshotDelaySec * 1000, signal)
        if (signal.aborted) throw new AppError('Cancelled', 'cancelled')
        const shot = await on.screenshot(signal)
        if (!shot.ok || !shot.png) return { ok: false, ...(shot.detail ? { detail: shot.detail } : {}) }
        const saved = await input.saveScreenshot(shot.png)
        return saved ? { ok: true, detail: `Saved ${saved.name}` } : { ok: false, detail: 'This build cannot keep screenshots.' }
      }
      case 'test': {
        const argv = deviceTestArgv(config, paths, device.env)
        const display = describeDeviceTest(config)
        if (!argv || !display) return { ok: false, detail: 'The tests are not set up.' }
        input.write(`▶ ${display}\n`)
        let streamed = ''
        const result = await input.runTests(display, argv, (text) => {
          streamed += text
          input.write(text)
        })
        exitCode = result.exitCode
        if (signal.aborted) throw new AppError('Cancelled', 'cancelled')
        // The live stream stops after a while and a host may not stream at all: the rest of the output still belongs in the log.
        if (result.output.startsWith(streamed) && result.output.length > streamed.length) input.write(result.output.slice(streamed.length))
        if (result.output && !result.output.endsWith('\n')) input.write('\n')
        if (result.timedOut) return { ok: false, detail: `Timed out after ${input.testTimeoutSec}s` }
        return result.exitCode === 0 ? { ok: true } : { ok: false, detail: `Exit code ${result.exitCode ?? 'none (terminated)'}` }
      }
    }
  }
}
