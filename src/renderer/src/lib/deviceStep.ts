import type { AppPlatform, AppRunConfig, DeviceInfo, DeviceStepConfig, DeviceTarget, MobileTarget, Step } from '@shared/domain'
import { newWebConfig } from './steps'

/** `iOS-18-2`, `18.2` and `iOS 18.2` all name the same runtime (the driver reads them the same way). */
export const normalizeIosRuntime = (value: string): string => `iOS-${value.replace(/^iOS[-\s]?/i, '').replace(/\./g, '-')}`

/** The devices a step on this platform can pick from: real, named, and of the right kind. */
export const pickableDevices = (devices: readonly DeviceInfo[], platform: DeviceStepConfig['platform']): DeviceInfo[] =>
  devices.filter((d) => d.kind === platform && d.name !== undefined)

/** The line a device is listed with in the picker. */
export function deviceOptionLabel(device: DeviceInfo): string {
  if (!device.available) return `${device.label} — not available`
  return `${device.label} — ${device.state === 'running' ? 'running' : 'stopped'}`
}

/** The listed device a step's target names, or undefined when this computer does not have it (the file came from another machine). */
export function deviceForTarget(target: MobileTarget | undefined, devices: readonly DeviceInfo[]): DeviceInfo | undefined {
  if (!target) return undefined
  if (target.kind === 'android') return devices.find((d) => d.kind === 'android' && d.name === target.avd)
  const runtime = target.runtime ? normalizeIosRuntime(target.runtime) : undefined
  return devices.find((d) => d.kind === 'ios' && d.name === target.device && (!runtime || d.runtime === runtime))
}

/** The target for a picked device. Boot options the user already set (window, keep, time limit) carry over to the new device. */
export function targetForDevice(device: DeviceInfo, previous?: MobileTarget): MobileTarget | undefined {
  if (!device.name) return undefined
  const common = { bootTimeoutSec: previous?.bootTimeoutSec ?? 240, keep: previous?.keep ?? ('run' as const) }
  if (device.kind === 'android') {
    const before = previous?.kind === 'android' ? previous : undefined
    return { kind: 'android', avd: device.name, headless: before?.headless ?? true, coldBoot: before?.coldBoot ?? false, ...common }
  }
  if (device.kind === 'ios') return { kind: 'ios', device: device.name, ...(device.runtime ? { runtime: device.runtime } : {}), ...common }
  return undefined
}

/** The config without one optional setting (switching an action off removes it, so it leaves no trace in the file). */
export function withoutSetting<K extends keyof DeviceStepConfig>(config: DeviceStepConfig, key: K): DeviceStepConfig {
  const { [key]: _removed, ...rest } = config
  return rest as DeviceStepConfig
}

/** Switch the platform. A device of the other kind is dropped; every other setting stays, so switching back loses nothing. */
export function withPlatform(config: DeviceStepConfig, platform: DeviceStepConfig['platform']): DeviceStepConfig {
  if (config.platform === platform) return config
  const next = { ...config, platform }
  return config.target && config.target.kind !== platform ? withoutSetting(next, 'target') : next
}

/** Switch the tests off for the current platform (and drop an empty `test`). */
export function withoutTests(config: DeviceStepConfig): DeviceStepConfig {
  const { test } = config
  if (!test) return config
  const rest = config.platform === 'android' ? { ...(test.ios ? { ios: test.ios } : {}) } : { ...(test.android ? { android: test.android } : {}) }
  return Object.keys(rest).length > 0 ? { ...config, test: rest } : withoutSetting(config, 'test')
}

/** Switch the tests on for the current platform, with the usual Gradle defaults on Android. */
export function withTests(config: DeviceStepConfig): DeviceStepConfig {
  const test = config.platform === 'android' ? { ...config.test, android: { module: 'app', task: 'connectedDebugAndroidTest' } } : { ...config.test, ios: { container: '', scheme: '' } }
  return { ...config, test }
}

/** The id the command step's "Run on" list uses for a target: `browser:<name>`, or the listed device's own id. `''` is this computer. */
export function targetChoice(target: DeviceTarget | undefined, devices: readonly DeviceInfo[]): { value: string; missing: boolean } {
  if (!target) return { value: '', missing: false }
  if (target.kind === 'browser') return { value: `browser:${target.browser}`, missing: false }
  const device = deviceForTarget(target, devices)
  return device ? { value: device.id, missing: false } : { value: '__missing__', missing: true }
}

/** The target a choice in the command step's "Run on" list stands for. Settings the step already had carry over where they still apply. */
export function targetForChoice(value: string, devices: readonly DeviceInfo[], previous?: DeviceTarget): DeviceTarget | undefined {
  const common = { bootTimeoutSec: previous?.bootTimeoutSec ?? 240, keep: previous?.keep ?? ('run' as const) }
  if (value.startsWith('browser:')) {
    const browser = value.slice('browser:'.length)
    if (browser !== 'chromium' && browser !== 'firefox' && browser !== 'webkit') return undefined
    return { kind: 'browser', browser, headless: previous?.kind === 'browser' ? previous.headless : true, ...common }
  }
  const device = devices.find((d) => d.id === value)
  return device ? targetForDevice(device, previous?.kind === 'browser' ? undefined : previous) : undefined
}

/** The step with its "Run the app" settings replaced. An older step's `device` is folded into `app`, so there is one place to read. */
export function withApp(step: Step, app: AppRunConfig): Step {
  const { device: _device, ...rest } = step
  return { ...rest, app }
}

/** The settings with one platform switched on (with its starting point) or off. */
export function withPlatformOn(app: AppRunConfig, platform: AppPlatform, on: boolean): AppRunConfig {
  const { [platform]: _removed, ...rest } = app
  if (!on) return rest
  if (app[platform]) return app
  return platform === 'web' ? { ...rest, web: newWebConfig() } : { ...rest, [platform]: { platform, screenshot: false } }
}
