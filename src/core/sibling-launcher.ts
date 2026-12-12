/**
 * Finding and starting the other Forgeloop app on this machine (ADR-0111): Forgeloop looks for Forgeloop Autopilot and the other
 * way round. They are separate installs, so "not found" is a normal answer.
 *
 * Nothing here comes from the window. The descriptor is fixed by each app's entry point; the window can only ask "is it
 * installed", "open it" and "open its download page". A program is started as an argument vector, never through a shell, and a
 * `.desktop` file's `Exec=` line (which is shell text) is never read. The child gets a short allow-listed environment, which
 * matters in development: `ELECTRON_RENDERER_URL` must not leak into the other app and make it load this one's pages.
 */
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { execFile as nodeExecFile, spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { SiblingLauncher } from './app-services'

/** What identifies the other app. Every value is fixed in code. */
export interface SiblingDescriptor {
  /** Product name, as shown to the user and as the `.app` folder / AppImage name (`Forgeloop Autopilot`). */
  name: string
  /** macOS bundle id (`dev.forgeloop.autopilot`). */
  bundleId: string
  /** Linux executable name (`forgeloop-autopilot`). */
  executable: string
  /** The one page that offers the download. Must be https. */
  downloadUrl: string
}

/** What the launcher needs from the machine. Tests replace all of it. */
export interface SiblingDeps {
  platform: NodeJS.Platform
  home: string
  env: NodeJS.ProcessEnv
  /** A regular file the user may run. */
  isExecutableFile(path: string): boolean
  /** A folder (`.app` bundle). */
  isDirectory(path: string): boolean
  list(dir: string): string[]
  /** Run a program to completion and return what it printed. Rejects on a non-zero exit or a timeout. */
  execFile(file: string, args: readonly string[], timeoutMs: number): Promise<string>
  /** Start a program that outlives us. Resolves once it has started, rejects when it cannot. */
  spawnDetached(file: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<void>
  openExternal(url: string): Promise<void>
}

/** A bundle id or an executable name is a plain token; anything else would be a surprise in an argument or a query. */
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const SEMVER_NAME = /-(\d+)\.(\d+)\.(\d+)(?:[-.][A-Za-z0-9.]+)?-linux-/

/** The environment a GUI app needs to open a window, and nothing that could carry a secret or steer Electron. */
const LAUNCH_ENV = new Set([
  'HOME', 'USER', 'LOGNAME', 'LANG', 'LANGUAGE', 'TZ', 'TMPDIR', 'PATH',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
  'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_DESKTOP'
])

export function launchEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && (LAUNCH_ENV.has(key) || key.startsWith('LC_'))) safe[key] = value
  }
  return safe
}

const MDFIND_TIMEOUT_MS = 3000
const OPEN_TIMEOUT_MS = 10_000
const LAUNCH_SETTLE_MS = 400

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `Forgeloop Autopilot-0.16.1-linux-x86_64.AppImage`; a browser download often turns the space into a dot. */
function appImagePattern(name: string): RegExp {
  return new RegExp(`^${escapeRegExp(name).replace(/ /g, '[ .]')}-\\d+\\.\\d+\\.\\d+[^/]*-linux-[^/]*\\.AppImage$`)
}

function versionOf(file: string): number[] {
  const m = SEMVER_NAME.exec(file)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0]
}

function newestFirst(a: string, b: string): number {
  const [x, y] = [versionOf(a), versionOf(b)]
  for (let i = 0; i < 3; i++) {
    const d = (y[i] ?? 0) - (x[i] ?? 0)
    if (d !== 0) return d
  }
  return b.localeCompare(a)
}

export function nodeSiblingDeps(openExternal: (url: string) => Promise<void>): SiblingDeps {
  return {
    platform: process.platform,
    home: homedir(),
    env: process.env,
    isExecutableFile(path) {
      try {
        if (!statSync(path).isFile()) return false
        accessSync(path, constants.X_OK)
        return true
      } catch {
        return false
      }
    },
    isDirectory(path) {
      try {
        return statSync(path).isDirectory()
      } catch {
        return false
      }
    },
    list(dir) {
      try {
        return readdirSync(dir)
      } catch {
        return []
      }
    },
    execFile: (file, args, timeoutMs) =>
      new Promise<string>((resolve, reject) => {
        nodeExecFile(file, [...args], { timeout: timeoutMs, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
      }),
    spawnDetached: (file, args, env) =>
      new Promise<void>((resolve, reject) => {
        let child: ChildProcess
        try {
          child = nodeSpawn(file, [...args], { detached: true, stdio: 'ignore', env, windowsHide: true })
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
          return
        }
        let settled = false
        const done = (error?: Error): void => {
          if (settled) return
          settled = true
          if (error) reject(error)
          else {
            child.unref()
            resolve()
          }
        }
        child.once('error', done)
        // A program that cannot be executed reports it right away; one that started keeps running and is let go.
        child.once('exit', (code) => done(code === 0 || code === null ? undefined : new Error(`It exited with code ${code}.`)))
        setTimeout(() => done(), LAUNCH_SETTLE_MS)
      }),
    openExternal
  }
}

export function createSiblingLauncher(descriptor: SiblingDescriptor, deps: SiblingDeps): SiblingLauncher {
  if (!TOKEN.test(descriptor.bundleId) || !TOKEN.test(descriptor.executable)) throw new Error('Invalid sibling descriptor.')
  if (!/^https:\/\//.test(descriptor.downloadUrl)) throw new Error('The download page must be an https address.')

  const bundleDirs = (): string[] => [join('/Applications', `${descriptor.name}.app`), join(deps.home, 'Applications', `${descriptor.name}.app`)]

  /** Where the app is, or undefined. macOS answers with the bundle id, so only whether it exists is needed there. */
  async function locateMac(): Promise<string | undefined> {
    const known = bundleDirs().find((dir) => deps.isDirectory(dir))
    if (known) return known
    try {
      const out = await deps.execFile('/usr/bin/mdfind', [`kMDItemCFBundleIdentifier == "${descriptor.bundleId}"`], MDFIND_TIMEOUT_MS)
      return out.split('\n').map((l) => l.trim()).find((l) => l.endsWith('.app') && deps.isDirectory(l))
    } catch {
      return undefined
    }
  }

  function locateLinux(): string | undefined {
    const fixed = [join('/usr/bin', descriptor.executable), join('/opt', descriptor.name, descriptor.executable)]
    const onPath = (deps.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, descriptor.executable))
    const direct = [...fixed, ...onPath, join(deps.home, '.local', 'bin', descriptor.executable)].find((p) => deps.isExecutableFile(p))
    if (direct) return direct
    const pattern = appImagePattern(descriptor.name)
    const folders = [...new Set([deps.env.APPIMAGE ? dirname(deps.env.APPIMAGE) : '', join(deps.home, 'Applications'), join(deps.home, 'Downloads'), join(deps.home, '.local', 'bin')].filter(Boolean))]
    for (const folder of folders) {
      const best = deps.list(folder).filter((f) => pattern.test(f)).sort(newestFirst).find((f) => deps.isExecutableFile(join(folder, f)))
      if (best) return join(folder, best)
    }
    return undefined
  }

  async function locate(): Promise<string | undefined> {
    if (deps.platform === 'darwin') return locateMac()
    if (deps.platform === 'linux') return locateLinux()
    return undefined
  }

  return {
    name: descriptor.name,
    async locate() {
      return (await locate()) !== undefined
    },
    async open() {
      if (deps.platform === 'darwin') {
        // Launch Services starts it, or brings it to the front when it already runs.
        await deps.execFile('/usr/bin/open', ['-b', descriptor.bundleId], OPEN_TIMEOUT_MS)
        return
      }
      const path = await locate()
      if (!path) throw new Error('It is not installed.')
      await deps.spawnDetached(path, [], launchEnv(deps.env))
    },
    openDownload: () => deps.openExternal(descriptor.downloadUrl)
  }
}
