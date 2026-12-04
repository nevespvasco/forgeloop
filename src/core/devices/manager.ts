import type { DeviceInfo, DeviceKind, DeviceTarget, DeviceUse } from '@shared/domain'
import { describeTarget } from '@shared/domain-helpers'
import { AppError } from '../errors'
import { KeyedMutex } from './mutex'
import { deviceKey } from './target'
import type { DeviceDriver, DeviceHandle, DeviceProvider, DriverLease, ReleasedDevice } from './types'

interface Held {
  key: string | null
  lease: DriverLease
  unlock: () => void
  /** Set for `keep: 'run'` leases: they live until `releaseRun`. */
  runId?: string
  device: DeviceUse
  disposed?: Promise<ReleasedDevice>
}

/**
 * Owns the devices Forgeloop prepared for command steps (ADR-0035).
 *
 * One holder per device at a time (a second step or run waits, and can be cancelled while it waits). A `keep: 'run'`
 * device is reused by the run's later steps (a test → fix loop boots once) and released when the run ends; a
 * `keep: 'step'` device is released by the engine right after the step. Only what Forgeloop started is shut down.
 */
export class DeviceManager implements DeviceProvider {
  private readonly mutex = new KeyedMutex()
  private readonly byRun = new Map<string, Map<string, Held>>()
  private readonly all = new Set<Held>()

  constructor(private readonly drivers: Partial<Record<DeviceKind, DeviceDriver>>) {}

  async list(): Promise<DeviceInfo[]> {
    const out: DeviceInfo[] = []
    for (const driver of Object.values(this.drivers)) {
      try {
        out.push(...(await driver.list()))
      } catch (error) {
        out.push({ kind: driver.kind, id: `${driver.kind}:*`, label: driver.kind, state: 'stopped', available: false, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    return out
  }

  async acquire(target: DeviceTarget, context: { runId: string; signal: AbortSignal }): Promise<DeviceHandle> {
    const driver = this.drivers[target.kind]
    if (!driver) throw new AppError(`Running on ${describeTarget(target)} is not available in this build.`, 'config')
    const key = deviceKey(target)
    // Devices that compete for one resource are tracked per run so a later step can reuse them; the rest are stateless.
    const scoped = target.keep === 'run' && key !== null

    if (scoped) {
      const existing = this.byRun.get(context.runId)?.get(key)
      if (existing) return this.handle(existing, { reused: true, bootMs: 0 }, scoped)
    }

    const unlock = key ? await this.mutex.lock(key, context.signal) : () => undefined
    try {
      const started = Date.now()
      const lease = await driver.acquire(target, { signal: context.signal })
      const bootMs = Date.now() - started
      const held: Held = { key, lease, unlock, device: { ...lease.device, reused: false, bootMs }, ...(scoped ? { runId: context.runId } : {}) }
      this.all.add(held)
      if (scoped) {
        const mine = this.byRun.get(context.runId) ?? new Map<string, Held>()
        mine.set(key, held)
        this.byRun.set(context.runId, mine)
      }
      return this.handle(held, { reused: false, bootMs }, scoped)
    } catch (error) {
      unlock()
      throw error
    }
  }

  /** Releases everything a run kept. Called before the run's final event, on success, failure and cancel alike. */
  async releaseRun(runId: string): Promise<ReleasedDevice[]> {
    const mine = this.byRun.get(runId)
    this.byRun.delete(runId)
    if (!mine) return []
    return Promise.all([...mine.values()].map((held) => this.dispose(held)))
  }

  /** App quit: release every device still held. */
  async releaseAll(): Promise<void> {
    this.byRun.clear()
    await Promise.all([...this.all].map((held) => this.dispose(held)))
  }

  private handle(held: Held, use: Pick<DeviceUse, 'reused' | 'bootMs'>, scoped: boolean): DeviceHandle {
    return {
      device: { ...held.device, ...use },
      env: { ...held.lease.env },
      pathDirs: [...held.lease.pathDirs],
      ...(held.lease.wrap ? { wrap: { file: held.lease.wrap.file, args: [...held.lease.wrap.args] } } : {}),
      ...(held.lease.actions ? { actions: held.lease.actions } : {}),
      release: async () => {
        if (!scoped) await this.dispose(held)
      }
    }
  }

  private dispose(held: Held): Promise<ReleasedDevice> {
    held.disposed ??= (async () => {
      let shutDown = false
      try {
        shutDown = (await held.lease.release()).shutDown
      } catch {
        /* a device that cannot be stopped must not fail the run; the next acquire re-checks its state */
      } finally {
        this.all.delete(held)
        held.unlock()
      }
      return { id: held.device.id, label: held.device.label, shutDown }
    })()
    return held.disposed
  }
}
