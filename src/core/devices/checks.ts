import type { DoctorCheck } from '@shared/domain'
import { findAndroidTools, type AndroidDriverOptions } from './android'
import { headedSupport, type BrowserDriverOptions } from './browser'
import { iosCheck, type IosDriverOptions } from './ios'

/**
 * Setup rows for device targets. Names and what to do about a gap, never paths of the user's files. Every row looks at
 * files and PATH only, never starts a device tool, so the checklist stays instant.
 */
export function deviceChecks(options: BrowserDriverOptions & AndroidDriverOptions & IosDriverOptions = {}): DoctorCheck[] {
  const platform = options.platform ?? process.platform
  if (platform !== 'linux' && platform !== 'darwin') {
    return [{ id: 'devices-browser', label: 'Browser tests', status: 'warn', detail: 'Device targets are available on Linux and macOS.' }]
  }
  // iOS simulators exist only on macOS; elsewhere the row would only say so, on every check.
  return [browserCheck(options), androidCheck(options), ...(platform === 'darwin' ? [iosCheck(options)] : [])]
}

function browserCheck(options: BrowserDriverOptions): DoctorCheck {
  const headed = headedSupport(options)
  if (headed.how === 'none') {
    return {
      id: 'devices-browser',
      label: 'Browser tests',
      status: 'ok',
      detail: 'Headless browser tests are ready. Headed ones need a screen, and this session has none and no xvfb-run.',
      fix: 'Only if you want headed browser tests here: install xvfb (for example `sudo apt install xvfb`), then re-check.'
    }
  }
  const how = headed.how === 'native' ? 'on this screen' : headed.how === 'display' ? 'on the current display' : 'on a virtual display (xvfb-run)'
  return { id: 'devices-browser', label: 'Browser tests', status: 'ok', detail: `Headless and headed browser tests are ready (headed run ${how}).` }
}

/** The Android emulator is optional: a machine without it is not broken, it just cannot run Android steps. */
function androidCheck(options: AndroidDriverOptions): DoctorCheck {
  const tools = findAndroidTools(options)
  if (tools.emulator && tools.adb) {
    return { id: 'devices-android', label: 'Android emulator', status: 'ok', detail: 'The Android emulator and adb were found: steps can run on an Android Virtual Device.' }
  }
  return {
    id: 'devices-android',
    label: 'Android emulator',
    status: 'ok',
    detail: tools.emulator ? 'Not ready: the emulator was found but adb was not. Only needed for steps that run on an Android emulator.' : 'Not set up. Only needed for steps that run on an Android emulator.',
    fix: tools.emulator
      ? 'Install platform-tools from Android Studio’s SDK Manager, then re-check.'
      : 'Install Android Studio and create a virtual device in its Device Manager; set ANDROID_HOME if the SDK is not in the default folder. Then re-check.'
  }
}
