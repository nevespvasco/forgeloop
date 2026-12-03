import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { DeviceInfo, DeviceTarget } from '@shared/domain'
import { AppError } from '../errors'
import { findExecutable } from '../providers/executable'
import type { DeviceDriver, DriverContext, DriverLease } from './types'

type BrowserTarget = Extract<DeviceTarget, { kind: 'browser' }>
const BROWSERS = [
  { id: 'chromium', label: 'Chromium' },
  { id: 'firefox', label: 'Firefox' },
  { id: 'webkit', label: 'WebKit' }
] as const

export interface BrowserDriverOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  homeDir?: string
  /** `xvfb-run` lookup; tests pass a fake. */
  findExecutable?: (command: string) => string | null
}

/** Folder where Playwright keeps the browsers it downloads (what most browser test runners use). */
function playwrightCache(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string | undefined {
  const custom = env.PLAYWRIGHT_BROWSERS_PATH
  if (custom && custom !== '0') return custom
  if (platform === 'darwin') return join(home, 'Library', 'Caches', 'ms-playwright')
  if (platform === 'linux') return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'ms-playwright')
  return undefined
}

/** Whether a headed browser has a screen to open on, and if not, what could provide one. */
export function headedSupport(options: BrowserDriverOptions = {}): { how: 'native' | 'display' | 'xvfb' | 'none'; xvfbRun?: string } {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') return { how: 'native' }
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return { how: 'display' }
  const xvfbRun = (options.findExecutable ?? ((c: string) => findExecutable(c)))('xvfb-run')
  return xvfbRun ? { how: 'xvfb', xvfbRun } : { how: 'none' }
}

/**
 * Browsers need no booting: the project's own test runner starts them. The driver prepares where they may open
 * (headless, the user's screen, or a virtual one) and tells the command which browser it was asked for.
 */
export function createBrowserDriver(options: BrowserDriverOptions = {}): DeviceDriver {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const home = options.homeDir ?? homedir()

  return {
    kind: 'browser',

    async list(): Promise<DeviceInfo[]> {
      const cache = playwrightCache(env, platform, home)
      let installed: string[] | undefined
      if (cache) installed = await readdir(cache).catch(() => undefined)
      return BROWSERS.map(({ id, label }) => ({
        kind: 'browser' as const,
        id: `browser:${id}`,
        label,
        state: 'ready' as const,
        available: platform === 'linux' || platform === 'darwin',
        ...(platform !== 'linux' && platform !== 'darwin' ? { reason: 'Device targets are available on Linux and macOS.' } : {}),
        ...(installed && !installed.some((name) => name.startsWith(`${id}-`) || (id === 'chromium' && name.startsWith('chromium_headless_shell-')))
          ? { note: `Not in the Playwright browser folder (${cache}). The project's own runner may bring its own.` }
          : {})
      }))
    },

    async acquire(target: DeviceTarget, _context: DriverContext): Promise<DriverLease> {
      const browser = target as BrowserTarget
      const label = BROWSERS.find((b) => b.id === browser.browser)?.label ?? browser.browser
      const leaseEnv: Record<string, string> = {
        FORGELOOP_BROWSER: browser.browser,
        FORGELOOP_HEADLESS: browser.headless ? '1' : '0'
      }
      if (env.PLAYWRIGHT_BROWSERS_PATH) leaseEnv.PLAYWRIGHT_BROWSERS_PATH = env.PLAYWRIGHT_BROWSERS_PATH
      let wrap: DriverLease['wrap']

      if (!browser.headless) {
        const support = headedSupport(options)
        if (support.how === 'none') {
          throw new AppError(
            'A headed browser needs a screen, and this session has none (no DISPLAY or WAYLAND_DISPLAY) and xvfb-run is not installed. Use a headless browser, or install xvfb (for example `sudo apt install xvfb`).',
            'config'
          )
        }
        if (support.how === 'display') {
          for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY'] as const) { const value = env[key]; if (value) leaseEnv[key] = value }
        } else if (support.how === 'xvfb') {
          wrap = { file: support.xvfbRun as string, args: ['-a'] }
        }
      }

      return {
        device: { kind: 'browser', id: `browser:${browser.browser}`, label: `${label} (${browser.headless ? 'headless' : 'headed'})`, bootedByForgeloop: false },
        env: leaseEnv,
        pathDirs: [],
        ...(wrap ? { wrap } : {}),
        release: async () => ({ shutDown: false })
      }
    }
  }
}
