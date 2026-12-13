import { describe, expect, it } from 'vitest'
import { createSiblingLauncher, launchEnv, type SiblingDeps, type SiblingDescriptor } from '../src/core/sibling-launcher'

const AUTOPILOT: SiblingDescriptor = {
  name: 'Forgeloop Autopilot',
  bundleId: 'dev.forgeloop.autopilot',
  executable: 'forgeloop-autopilot',
  downloadUrl: 'https://github.com/example/forgeloop/releases/tag/autopilot-latest'
}

interface Calls {
  exec: Array<{ file: string; args: readonly string[] }>
  spawned: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }>
  opened: string[]
}

/** A machine described by the files on it: executables, folders and the contents of a few directories. */
function machine(opts: { platform: NodeJS.Platform; files?: string[]; dirs?: string[]; listing?: Record<string, string[]>; mdfind?: string; env?: NodeJS.ProcessEnv }): { deps: SiblingDeps; calls: Calls } {
  const calls: Calls = { exec: [], spawned: [], opened: [] }
  const files = new Set(opts.files ?? [])
  const dirs = new Set(opts.dirs ?? [])
  const deps: SiblingDeps = {
    platform: opts.platform,
    home: '/home/dev',
    env: opts.env ?? { PATH: '/usr/local/bin:/usr/bin' },
    isExecutableFile: (p) => files.has(p),
    isDirectory: (p) => dirs.has(p),
    list: (dir) => opts.listing?.[dir] ?? [],
    async execFile(file, args) {
      calls.exec.push({ file, args })
      if (file === '/usr/bin/mdfind') return opts.mdfind ?? ''
      return ''
    },
    async spawnDetached(file, args, env) {
      calls.spawned.push({ file, args, env })
    },
    async openExternal(url) {
      calls.opened.push(url)
    }
  }
  return { deps, calls }
}

describe('finding and starting the other app (ADR-0111)', () => {
  describe('macOS', () => {
    it('finds the app in /Applications and opens it by bundle id, as an argument vector', async () => {
      const { deps, calls } = machine({ platform: 'darwin', dirs: ['/Applications/Forgeloop Autopilot.app'] })
      const sibling = createSiblingLauncher(AUTOPILOT, deps)
      expect(await sibling.locate()).toBe(true)
      await sibling.open()
      expect(calls.exec).toEqual([{ file: '/usr/bin/open', args: ['-b', 'dev.forgeloop.autopilot'] }])
      expect(calls.spawned).toEqual([])
    })

    it('finds it in the user\'s own Applications folder', async () => {
      const { deps } = machine({ platform: 'darwin', dirs: ['/home/dev/Applications/Forgeloop Autopilot.app'] })
      expect(await createSiblingLauncher(AUTOPILOT, deps).locate()).toBe(true)
    })

    it('asks Spotlight, by bundle id, when it is somewhere else, and only believes an .app folder that exists', async () => {
      const found = machine({ platform: 'darwin', dirs: ['/Volumes/Tools/Forgeloop Autopilot.app'], mdfind: '/Volumes/Tools/Forgeloop Autopilot.app\n' })
      expect(await createSiblingLauncher(AUTOPILOT, found.deps).locate()).toBe(true)
      expect(found.calls.exec[0]).toEqual({ file: '/usr/bin/mdfind', args: ['kMDItemCFBundleIdentifier == "dev.forgeloop.autopilot"'] })
      const wrong = machine({ platform: 'darwin', mdfind: '/tmp/not-an-app\n/Volumes/Gone/Forgeloop Autopilot.app\n' })
      expect(await createSiblingLauncher(AUTOPILOT, wrong.deps).locate()).toBe(false)
    })

    it('says it is not installed when nothing is found', async () => {
      expect(await createSiblingLauncher(AUTOPILOT, machine({ platform: 'darwin' }).deps).locate()).toBe(false)
    })
  })

  describe('Linux', () => {
    it('finds the installed executable on the PATH and starts it without a shell and without arguments', async () => {
      const { deps, calls } = machine({ platform: 'linux', files: ['/usr/bin/forgeloop-autopilot'] })
      const sibling = createSiblingLauncher(AUTOPILOT, deps)
      expect(await sibling.locate()).toBe(true)
      await sibling.open()
      expect(calls.spawned).toHaveLength(1)
      expect(calls.spawned[0]).toMatchObject({ file: '/usr/bin/forgeloop-autopilot', args: [] })
      expect(calls.exec).toEqual([])
    })

    it('finds the newest AppImage in ~/Applications, ignoring other versions that are not runnable and the other app\'s files', async () => {
      const dir = '/home/dev/Applications'
      const { deps, calls } = machine({
        platform: 'linux',
        files: [`${dir}/Forgeloop Autopilot-0.9.0-linux-x86_64.AppImage`, `${dir}/Forgeloop Autopilot-0.16.1-linux-x86_64.AppImage`, `${dir}/Forgeloop-0.9.0-linux-x86_64.AppImage`],
        listing: {
          [dir]: ['Forgeloop Autopilot-0.9.0-linux-x86_64.AppImage', 'Forgeloop Autopilot-0.16.1-linux-x86_64.AppImage', 'Forgeloop Autopilot-0.17.0-linux-x86_64.AppImage', 'Forgeloop-0.9.0-linux-x86_64.AppImage', 'notes.txt']
        }
      })
      await createSiblingLauncher(AUTOPILOT, deps).open()
      // 0.17.0 is listed but is not an executable file, so the newest runnable one is 0.16.1.
      expect(calls.spawned[0]?.file).toBe(`${dir}/Forgeloop Autopilot-0.16.1-linux-x86_64.AppImage`)
    })

    it('accepts the dotted name a browser gives a downloaded AppImage, and looks beside the running AppImage', async () => {
      const { deps } = machine({
        platform: 'linux',
        env: { PATH: '/usr/bin', APPIMAGE: '/opt/tools/Forgeloop-0.9.0-linux-x86_64.AppImage' },
        files: ['/opt/tools/Forgeloop.Autopilot-0.16.1-linux-x86_64.AppImage'],
        listing: { '/opt/tools': ['Forgeloop.Autopilot-0.16.1-linux-x86_64.AppImage'] }
      })
      expect(await createSiblingLauncher(AUTOPILOT, deps).locate()).toBe(true)
    })

    it('does not mistake Forgeloop for Forgeloop Autopilot, or the other way round', async () => {
      const dir = '/home/dev/Applications'
      const files = { files: [`${dir}/Forgeloop-0.9.0-linux-x86_64.AppImage`], listing: { [dir]: ['Forgeloop-0.9.0-linux-x86_64.AppImage'] } }
      expect(await createSiblingLauncher(AUTOPILOT, machine({ platform: 'linux', ...files }).deps).locate()).toBe(false)
      const forgeloop = { name: 'Forgeloop', bundleId: 'dev.forgeloop.app', executable: 'forgeloop', downloadUrl: 'https://github.com/example/forgeloop/releases/latest' }
      expect(await createSiblingLauncher(forgeloop, machine({ platform: 'linux', ...files }).deps).locate()).toBe(true)
    })

    it('refuses to open an app that is not there, so a stale button never starts anything', async () => {
      const { deps, calls } = machine({ platform: 'linux' })
      await expect(createSiblingLauncher(AUTOPILOT, deps).open()).rejects.toThrow(/not installed/)
      expect(calls.spawned).toEqual([])
    })

    it('hands the other app only an allow-listed environment: no Electron settings, no tokens', async () => {
      const { deps, calls } = machine({
        platform: 'linux',
        files: ['/usr/bin/forgeloop-autopilot'],
        env: { PATH: '/usr/bin', HOME: '/home/dev', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', LC_ALL: 'C', ELECTRON_RENDERER_URL: 'http://localhost:5173', ELECTRON_RUN_AS_NODE: '1', GITHUB_TOKEN: 'ghp_x', ANTHROPIC_API_KEY: 'sk-x' }
      })
      await createSiblingLauncher(AUTOPILOT, deps).open()
      const env = calls.spawned[0]?.env ?? {}
      expect(env).toMatchObject({ PATH: '/usr/bin', HOME: '/home/dev', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', LC_ALL: 'C' })
      expect(Object.keys(env).filter((k) => /ELECTRON|TOKEN|KEY/.test(k))).toEqual([])
    })
  })

  it('is never installed on a platform without releases', async () => {
    expect(await createSiblingLauncher(AUTOPILOT, machine({ platform: 'win32', files: ['/usr/bin/forgeloop-autopilot'] }).deps).locate()).toBe(false)
  })

  it('opens only the download page it was given, never an address from anywhere else', async () => {
    const { deps, calls } = machine({ platform: 'linux' })
    await createSiblingLauncher(AUTOPILOT, deps).openDownload()
    expect(calls.opened).toEqual([AUTOPILOT.downloadUrl])
  })

  it('refuses a descriptor that is not a plain token or whose download page is not https', () => {
    const { deps } = machine({ platform: 'linux' })
    expect(() => createSiblingLauncher({ ...AUTOPILOT, bundleId: 'dev.x"; rm -rf ~' }, deps)).toThrow()
    expect(() => createSiblingLauncher({ ...AUTOPILOT, executable: '../evil' }, deps)).toThrow()
    expect(() => createSiblingLauncher({ ...AUTOPILOT, downloadUrl: 'http://example.com' }, deps)).toThrow(/https/)
    expect(() => createSiblingLauncher({ ...AUTOPILOT, downloadUrl: 'file:///etc/passwd' }, deps)).toThrow(/https/)
  })

  it('launchEnv keeps only the allow-list', () => {
    expect(launchEnv({ HOME: '/h', FOO: 'bar', LC_CTYPE: 'x', ELECTRON_ENABLE_LOGGING: '1' })).toEqual({ HOME: '/h', LC_CTYPE: 'x' })
  })
})
