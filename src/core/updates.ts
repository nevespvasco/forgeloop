/**
 * The app's own updates (ADR-0038).
 *
 * Core owns the policy: when to look (at launch and once a day while the app is open, only if the user leaves
 * `checkForUpdates` on), what the UI is told, and when installing is allowed. The host owns the mechanism: Electron's
 * updater fetches the release feed from the project's GitHub releases, downloads the package and verifies its sha512.
 * Anything the feed says is untrusted: a version that is not plain semver, or is not newer than this one, is ignored.
 */
import type { Settings, UpdateMode, UpdateState, UpdateStatus } from '@shared/domain'
import { AppError } from './errors'

/** Where releases are published. Fixed: never taken from settings, a file or the feed. */
export const RELEASES_URL = 'https://github.com/nevespvasco/forgeloop/releases'

/** A release the host found that is newer than the running app. */
export interface FoundUpdate {
  version: string
  /** Settles when the package is downloaded, verified and staged; rejects when it cannot be installed in place. */
  downloaded: Promise<void>
}

/** What only the host can do: talk to the release feed and replace the app. */
export interface HostUpdater {
  mode: UpdateMode
  /** Look for a newer release; `null` when there is none. A found update starts downloading straight away. */
  check(): Promise<FoundUpdate | null>
  /** Download progress, 0–100. */
  onProgress(listener: (percent: number) => void): void
  /** Asked before installing: false when the person would rather keep edits that are not saved (ADR-0179). Absent: nothing to ask. */
  mayQuit?(): Promise<boolean>
  /**
   * Install the staged update and quit. Resolves once the app is on its way out; rejects with a display-safe reason when
   * the install did not start (the password prompt was dismissed, the package manager failed, nothing happened).
   */
  install(): Promise<void>
}

/**
 * Thrown by `HostUpdater.install` when this copy cannot be updated in place at all (macOS: a folder it may not write, a
 * copy run from the disk image). The offer then turns into the download page instead of a button that keeps failing.
 */
export class InPlaceInstallUnavailable extends Error {
  override name = 'InPlaceInstallUnavailable'
}

export interface UpdateTiming {
  /** Wait this long after start before the first automatic check (keeps it off the first paint). */
  firstCheckDelayMs: number
  intervalMs: number
}

export const DEFAULT_UPDATE_TIMING: UpdateTiming = { firstCheckDelayMs: 15_000, intervalMs: 24 * 60 * 60 * 1000 }

export interface UpdateServiceDeps {
  currentVersion: string
  /** Absent in tests and hosts that cannot update: the service then reports `unsupported` and never checks. */
  updater?: HostUpdater
  settings(): Promise<Settings>
  /** Runs in progress; installing quits the app, so it waits until there are none. */
  activeRuns(): number
  publish(status: UpdateStatus): void
  timing?: UpdateTiming
  now?: () => Date
}

export interface UpdateService {
  status(): UpdateStatus
  check(): Promise<UpdateStatus>
  install(): Promise<void>
  start(): void
  stop(): void
}

const SEMVER = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z.-]{1,64}))?$/

/** Strictly newer by semver (a pre-release sorts before its release). Anything that is not plain semver is not newer. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = SEMVER.exec(candidate)
  const b = SEMVER.exec(current)
  if (!a || !b) return false
  for (let i = 1; i <= 3; i++) {
    const diff = Number(a[i]) - Number(b[i])
    if (diff !== 0) return diff > 0
  }
  const pa = a[4]
  const pb = b[4]
  if (pa === pb) return false
  if (pa === undefined) return true // 1.0.0 > 1.0.0-beta
  if (pb === undefined) return false
  return comparePrerelease(pa, pb) > 0
}

function comparePrerelease(a: string, b: string): number {
  const xs = a.split('.')
  const ys = b.split('.')
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    const x = xs[i]
    const y = ys[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x) ? Number(x) : undefined
    const ny = /^\d+$/.test(y) ? Number(y) : undefined
    if (nx !== undefined && ny !== undefined) {
      if (nx !== ny) return nx - ny
    } else if (nx !== undefined) return -1
    else if (ny !== undefined) return 1
    else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** A short, display-safe reason from an updater error (no stack, no paths beyond what the message already shows). */
function shortReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const firstLine = raw.split('\n')[0]?.trim() ?? ''
  return (firstLine || 'Unknown error').slice(0, 300)
}

export function createUpdateService(deps: UpdateServiceDeps): UpdateService {
  const timing = deps.timing ?? DEFAULT_UPDATE_TIMING
  const now = deps.now ?? (() => new Date())
  const mode: UpdateMode = deps.updater?.mode ?? 'unsupported'
  let state: UpdateState = { kind: 'idle' }
  let checkedAt: string | undefined
  let version: string | undefined
  let inFlight: Promise<UpdateStatus> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = true

  const status = (): UpdateStatus => ({
    mode,
    currentVersion: deps.currentVersion,
    state,
    checkedAt,
    releaseUrl: version ? `${RELEASES_URL}/tag/v${version}` : RELEASES_URL
  })

  const setState = (next: UpdateState): void => {
    state = next
    deps.publish(status())
  }

  deps.updater?.onProgress((percent) => {
    if (state.kind !== 'downloading' || !Number.isFinite(percent)) return
    const rounded = Math.max(0, Math.min(100, Math.round(percent)))
    if (rounded !== state.percent) setState({ ...state, percent: rounded })
  })

  async function runCheck(updater: HostUpdater): Promise<UpdateStatus> {
    setState({ kind: 'checking' })
    let found: FoundUpdate | null
    try {
      found = await updater.check()
    } catch (error) {
      checkedAt = now().toISOString()
      setState({ kind: 'error', message: `Could not check for updates: ${shortReason(error)}` })
      return status()
    }
    checkedAt = now().toISOString()
    if (!found || !isNewerVersion(found.version, deps.currentVersion)) {
      // The host's updater applies the same rule; this guards against a feed it would let through.
      found?.downloaded.catch(() => undefined)
      setState({ kind: 'up-to-date' })
      return status()
    }
    const next = found.version
    version = next
    setState({ kind: 'downloading', version: next })
    found.downloaded.then(
      () => setState({ kind: 'ready', version: next }),
      (error: unknown) => setState({ kind: 'manual', version: next, reason: shortReason(error) })
    )
    return status()
  }

  async function check(): Promise<UpdateStatus> {
    const updater = deps.updater
    if (!updater || mode === 'unsupported') return status()
    // One check at a time, and never re-download what is already on its way or staged.
    if (inFlight) return inFlight
    if (state.kind === 'downloading' || state.kind === 'ready') return status()
    inFlight = runCheck(updater).finally(() => {
      inFlight = undefined
    })
    return inFlight
  }

  const schedule = (delay: number): void => {
    if (stopped) return
    timer = setTimeout(() => {
      void (async () => {
        try {
          if ((await deps.settings()).checkForUpdates) await check()
        } catch {
          // reported through the state; the next tick tries again
        }
        schedule(timing.intervalMs)
      })()
    }, delay)
    timer.unref?.()
  }

  const refuseWhileRunning = (): void => {
    const running = deps.activeRuns()
    if (running === 0) return
    throw new AppError(
      `Finish or cancel the ${running === 1 ? 'run in progress' : `${running} runs in progress`} first: installing restarts Forgeloop.`,
      'invalid'
    )
  }

  return {
    status,
    check,
    async install() {
      if (state.kind !== 'ready') throw new AppError('There is no downloaded update to install yet.', 'invalid')
      refuseWhileRunning()
      // Before the install, not at the quit: on Linux the package is replaced first. The update stays ready when the person stays.
      if ((await deps.updater?.mayQuit?.()) === false) return
      refuseWhileRunning() // one may have started while the question was open
      try {
        await deps.updater?.install()
      } catch (error) {
        if (error instanceof InPlaceInstallUnavailable) {
          // Trying again would fail the same way: link to the release page instead (ADR-0081).
          setState({ kind: 'manual', version: state.version, reason: shortReason(error) })
          throw new AppError(`Could not install the update here: ${shortReason(error)}. Download it from the release page.`, 'invalid')
        }
        // The staged package is still there: the button stays, so the user can try again or download it by hand.
        throw new AppError(`Could not install the update: ${shortReason(error)}`, 'unknown', { retryable: true })
      }
    },
    start() {
      if (mode === 'unsupported' || !stopped) return
      stopped = false
      schedule(timing.firstCheckDelayMs)
    },
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = undefined
    }
  }
}
