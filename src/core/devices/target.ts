import type { DeviceTarget } from '@shared/domain'

/**
 * What identifies the physical (or virtual) device a target needs, or `null` when targets do not compete for one.
 * Two steps (or runs) with the same key never use the device at the same time; browsers are not exclusive.
 */
export function deviceKey(target: DeviceTarget): string | null {
  switch (target.kind) {
    case 'browser':
      return null
    case 'android':
      return `android:${target.avd}`
    case 'ios':
      return `ios:${target.device}${target.runtime ? `@${target.runtime}` : ''}`
  }
}
