import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsSchema, type Settings, type UpdateStatus } from '../src/shared/domain'
import { createUpdateService, InPlaceInstallUnavailable, isNewerVersion, RELEASES_URL, type FoundUpdate, type HostUpdater } from '../src/core/updates'
import { describeUpdate, readyVersion } from '../src/renderer/src/lib/updates'

function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function fakeUpdater(next: () => Promise<FoundUpdate | null>) {
  const progress: ((percent: number) => void)[] = []
  const updater: HostUpdater & { checks: number; installs: number; installError?: Error; emit(percent: number): void } = {
    mode: 'in-place',
    checks: 0,
    installs: 0,
    async check() {
      updater.checks++
      return next()
    },
    onProgress: (listener) => void progress.push(listener),
    async install() {
      updater.installs++
      if (updater.installError) throw updater.installError
    },
    emit: (percent) => progress.forEach((l) => l(percent))
  }
  return updater
}

function setup(updater: HostUpdater | undefined, options: { settings?: Partial<Settings>; active?: number; version?: string } = {}) {
  const published: UpdateStatus[] = []
  const state = { settings: SettingsSchema.parse(options.settings ?? {}), active: options.active ?? 0 }
  const service = createUpdateService({
    currentVersion: options.version ?? '0.8.0',
    updater,
    settings: async () => state.settings,
    activeRuns: () => state.active,
    publish: (s) => published.push(s),
    timing: { firstCheckDelayMs: 1000, intervalMs: 60_000 },
    now: () => new Date('2026-12-04T10:00:00Z')
  })
  return { service, published, state }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

describe('isNewerVersion', () => {
  it('compares semver, with a pre-release below its release', () => {
    expect(isNewerVersion('0.9.0', '0.8.0')).toBe(true)
    expect(isNewerVersion('0.8.1', '0.8.0')).toBe(true)
    expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true)
    expect(isNewerVersion('0.8.0', '0.8.0')).toBe(false)
    expect(isNewerVersion('0.7.9', '0.8.0')).toBe(false)
    expect(isNewerVersion('0.9.0-beta.1', '0.9.0')).toBe(false)
    expect(isNewerVersion('0.9.0', '0.9.0-beta.1')).toBe(true)
    expect(isNewerVersion('0.9.0-beta.10', '0.9.0-beta.2')).toBe(true)
  })

  it('treats anything that is not plain semver as not newer (the feed is untrusted)', () => {
    for (const v of ['v0.9.0', '0.9', '9.0.0/../../x', '0.9.0 ', '', '1.0.0-<script>']) expect(isNewerVersion(v, '0.8.0')).toBe(false)
  })
})

describe('update service', () => {
  afterEach(() => vi.useRealTimers())

  it('reports unsupported and never checks without a host updater', async () => {
    const { service, published } = setup(undefined)
    expect(service.status()).toMatchObject({ mode: 'unsupported', currentVersion: '0.8.0', state: { kind: 'idle' }, releaseUrl: RELEASES_URL })
    expect((await service.check()).state.kind).toBe('idle')
    expect(published).toEqual([])
  })

  it('says up to date when there is no newer release', async () => {
    const updater = fakeUpdater(async () => null)
    const { service, published } = setup(updater)
    const status = await service.check()
    expect(status.state).toEqual({ kind: 'up-to-date' })
    expect(status.checkedAt).toBe('2026-12-04T10:00:00.000Z')
    expect(published.map((s) => s.state.kind)).toEqual(['checking', 'up-to-date'])
  })

  it('ignores a found version that is not newer than the running one', async () => {
    const updater = fakeUpdater(async () => ({ version: '0.8.0', downloaded: Promise.resolve() }))
    const { service } = setup(updater)
    expect((await service.check()).state).toEqual({ kind: 'up-to-date' })
  })

  it('downloads, reports progress, then is ready to install', async () => {
    const download = deferred()
    const updater = fakeUpdater(async () => ({ version: '0.9.0', downloaded: download.promise }))
    const { service, published } = setup(updater)
    const status = await service.check()
    expect(status.state).toEqual({ kind: 'downloading', version: '0.9.0' })
    expect(status.releaseUrl).toBe(`${RELEASES_URL}/tag/v0.9.0`)
    updater.emit(41.6)
    expect(service.status().state).toEqual({ kind: 'downloading', version: '0.9.0', percent: 42 })
    download.resolve()
    await flush()
    expect(service.status().state).toEqual({ kind: 'ready', version: '0.9.0' })
    expect(published.at(-1)?.state.kind).toBe('ready')
    // A staged update is not downloaded again.
    await service.check()
    expect(updater.checks).toBe(1)
  })

  it('falls back to the download page when the update cannot be installed in place', async () => {
    const download = deferred()
    const updater = fakeUpdater(async () => ({ version: '0.9.0', downloaded: download.promise }))
    const { service } = setup(updater)
    await service.check()
    download.reject(new Error('Could not get code signature for running application\n    at Squirrel'))
    await flush()
    expect(service.status().state).toEqual({ kind: 'manual', version: '0.9.0', reason: 'Could not get code signature for running application' })
  })

  it('turns a failed check into an error state, and a later check can succeed', async () => {
    let fail = true
    const updater = fakeUpdater(async () => {
      if (fail) throw new Error('net::ERR_INTERNET_DISCONNECTED')
      return null
    })
    const { service } = setup(updater)
    expect((await service.check()).state).toEqual({ kind: 'error', message: 'Could not check for updates: net::ERR_INTERNET_DISCONNECTED' })
    fail = false
    expect((await service.check()).state.kind).toBe('up-to-date')
  })

  it('runs one check at a time', async () => {
    const gate = deferred()
    const updater = fakeUpdater(async () => {
      await gate.promise
      return null
    })
    const { service } = setup(updater)
    const a = service.check()
    const b = service.check()
    gate.resolve()
    await Promise.all([a, b])
    expect(updater.checks).toBe(1)
  })

  it('installs only a staged update, and never while runs are in progress', async () => {
    const updater = fakeUpdater(async () => ({ version: '0.9.0', downloaded: Promise.resolve() }))
    const { service, state } = setup(updater, { active: 2 })
    await expect(service.install()).rejects.toThrow('no downloaded update')
    await service.check()
    await flush()
    await expect(service.install()).rejects.toThrow('Finish or cancel the 2 runs in progress first')
    expect(updater.installs).toBe(0)
    state.active = 0
    await service.install()
    expect(updater.installs).toBe(1)
  })

  it('installs nothing when the person keeps unsaved edits, or when a run started while they were asked (ADR-0179)', async () => {
    const updater = fakeUpdater(async () => ({ version: '0.9.0', downloaded: Promise.resolve() }))
    const { service, state } = setup(updater)
    await service.check()
    await flush()
    updater.mayQuit = async () => false
    await service.install()
    expect(updater.installs).toBe(0)
    expect(service.status().state).toEqual({ kind: 'ready', version: '0.9.0' })
    updater.mayQuit = async () => {
      state.active = 1
      return true
    }
    await expect(service.install()).rejects.toThrow('Finish or cancel the run in progress first')
    expect(updater.installs).toBe(0)
  })

  it('says why an install did not start, and keeps the update ready to try again', async () => {
    const updater = fakeUpdater(async () => ({ version: '0.9.0', downloaded: Promise.resolve() }))
    const { service } = setup(updater)
    await service.check()
    await flush()
    updater.installError = new Error('Command pkexec exited with code 126\n    at spawnSyncLog (stack)')
    const failure = service.install()
    await expect(failure).rejects.toThrow('Could not install the update: Command pkexec exited with code 126')
    await expect(failure).rejects.not.toThrow('stack')
    expect(service.status().state).toEqual({ kind: 'ready', version: '0.9.0' })
    updater.installError = undefined
    await service.install()
    expect(updater.installs).toBe(2)
  })

  it('links to the release page when this copy cannot be updated in place (ADR-0081)', async () => {
    const updater = fakeUpdater(async () => ({ version: '0.9.0', downloaded: Promise.resolve() }))
    const { service } = setup(updater)
    await service.check()
    await flush()
    updater.installError = new InPlaceInstallUnavailable('Forgeloop cannot write to /Applications')
    await expect(service.install()).rejects.toThrow('Download it from the release page')
    expect(service.status().state).toEqual({ kind: 'manual', version: '0.9.0', reason: 'Forgeloop cannot write to /Applications' })
    await expect(service.install()).rejects.toThrow('no downloaded update')
  })

  it('checks automatically after the first delay and then on the interval, only while the setting is on', async () => {
    vi.useFakeTimers()
    const updater = fakeUpdater(async () => null)
    const { service, state } = setup(updater)
    service.start()
    await vi.advanceTimersByTimeAsync(999)
    expect(updater.checks).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checks).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(updater.checks).toBe(2)
    state.settings = { ...state.settings, checkForUpdates: false }
    await vi.advanceTimersByTimeAsync(120_000)
    expect(updater.checks).toBe(2)
    // "Check now" works whatever the setting says.
    await service.check()
    expect(updater.checks).toBe(3)
    service.stop()
    state.settings = { ...state.settings, checkForUpdates: true }
    await vi.advanceTimersByTimeAsync(600_000)
    expect(updater.checks).toBe(3)
  })

  it('never schedules checks for a copy that cannot update itself', async () => {
    vi.useFakeTimers()
    const updater = { ...fakeUpdater(async () => null), mode: 'unsupported' as const }
    const { service } = setup(updater)
    service.start()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(updater.checks).toBe(0)
  })

  it('defaults the automatic check to on for existing settings files', () => {
    expect(SettingsSchema.parse({}).checkForUpdates).toBe(true)
    expect(SettingsSchema.parse({ checkForUpdates: false }).checkForUpdates).toBe(false)
  })
})

describe('renderer: describeUpdate', () => {
  const base = { mode: 'in-place' as const, currentVersion: '0.8.0', releaseUrl: RELEASES_URL }

  it('offers the action that moves each state on', () => {
    expect(describeUpdate({ ...base, state: { kind: 'idle' } }).action).toBe('check')
    const checking = describeUpdate({ ...base, state: { kind: 'checking' } })
    expect(checking.busy).toBe(true)
    expect(checking.action).toBeUndefined()
    expect(describeUpdate({ ...base, state: { kind: 'up-to-date' } })).toMatchObject({ tone: 'success', action: 'check' })
    expect(describeUpdate({ ...base, state: { kind: 'downloading', version: '0.9.0', percent: 30 } }).text).toContain('(30%)')
    expect(describeUpdate({ ...base, state: { kind: 'ready', version: '0.9.0' } }).action).toBe('install')
    expect(describeUpdate({ ...base, state: { kind: 'manual', version: '0.9.0', reason: 'unsigned' } })).toMatchObject({ tone: 'warning', action: 'download' })
    expect(describeUpdate({ ...base, state: { kind: 'error', message: 'offline' } })).toMatchObject({ tone: 'error', action: 'check', text: 'offline' })
    expect(describeUpdate({ ...base, mode: 'unsupported', state: { kind: 'idle' } }).action).toBe('download')
  })

  it('names the version waiting for a restart', () => {
    expect(readyVersion(null)).toBeUndefined()
    expect(readyVersion({ ...base, state: { kind: 'ready', version: '0.9.0' } })).toBe('0.9.0')
    expect(readyVersion({ ...base, state: { kind: 'downloading', version: '0.9.0' } })).toBeUndefined()
  })
})
