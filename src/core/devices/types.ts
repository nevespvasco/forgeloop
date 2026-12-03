import type { DeviceInfo, DeviceKind, DeviceTarget, DeviceUse } from '@shared/domain'

/** What a driver hands back once a device is ready. Everything a command needs to run against it. */
export interface DriverLease {
  device: Omit<DeviceUse, 'bootMs' | 'reused'>
  /** Added to the command's environment. Only names in `DEVICE_ENV_KEYS` or `FORGELOOP_*` are accepted by `runCommand`. */
  env: Record<string, string>
  /** Absolute folders put in front of PATH. */
  pathDirs: string[]
  /** A program the command is started through (e.g. `xvfb-run -a`). */
  wrap?: { file: string; args: string[] }
  /** Stops what Forgeloop started. `shutDown` is false when the device was already running. */
  release(): Promise<{ shutDown: boolean }>
}

export interface DriverContext {
  signal: AbortSignal
}

/** One kind of target (browser, Android emulator, iOS simulator). Drivers never see the command text. */
export interface DeviceDriver {
  readonly kind: DeviceKind
  list(): Promise<DeviceInfo[]>
  acquire(target: DeviceTarget, context: DriverContext): Promise<DriverLease>
}

/** What the engine gets from `DeviceManager.acquire`: the device, how to run against it, and how to let go. */
export interface DeviceHandle {
  device: DeviceUse
  env: Record<string, string>
  pathDirs: string[]
  wrap?: { file: string; args: string[] }
  /** Releases a `keep: 'step'` device; for `keep: 'run'` the manager releases at the end of the run, so this does nothing. */
  release(): Promise<void>
}

export interface ReleasedDevice {
  id: string
  label: string
  shutDown: boolean
}

/** The part of `DeviceManager` the engine and run manager depend on (a fake in tests). */
export interface DeviceProvider {
  acquire(target: DeviceTarget, context: { runId: string; signal: AbortSignal }): Promise<DeviceHandle>
  releaseRun(runId: string): Promise<ReleasedDevice[]>
}
