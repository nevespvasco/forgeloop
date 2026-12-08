import type { AppRunConfig } from '@shared/domain'
import { AppError } from '../errors'
import { listTree } from '../context/project-context'
import { readProjectFile } from '../project-files'

const SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,59}$/

type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm'

const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['bun.lock', 'bun'],
  ['package-lock.json', 'npm']
]

/** The scripts a web project starts with, best first, and the port their tool listens on by default. */
const DEV_SCRIPTS = ['dev', 'start', 'serve'] as const

/** Default port by the tool the project depends on. The first dependency found wins; 3000 when none is known. */
const PORTS: ReadonlyArray<readonly [string, number]> = [
  ['vite', 5173],
  ['astro', 4321],
  ['@angular/cli', 4200],
  ['@sveltejs/kit', 5173],
  ['nuxt', 3000],
  ['next', 3000],
  ['react-scripts', 3000],
  ['@remix-run/dev', 3000],
  ['webpack-dev-server', 8080],
  ['parcel', 1234]
]

async function exists(projectPath: string, file: string): Promise<boolean> {
  try {
    return (await readProjectFile(projectPath, file)).exists === true
  } catch {
    return false
  }
}

/**
 * What a project would run, judged by its files: a `dev`/`start`/`serve` script in `package.json` (web), a Gradle wrapper
 * (Android), an Xcode project in the root (iOS). Only a suggestion for the user to read and change; nothing is run, and
 * `package.json` is the project's own file, so only plain script names are used. The mobile blocks come back with nothing
 * switched on except what is needed to get the device ready: the user picks the emulator or simulator.
 */
export async function suggestAppRun(projectPath: string): Promise<AppRunConfig> {
  if (!projectPath) throw new AppError('This project has no folder.', 'config')
  const config: AppRunConfig = {}

  try {
    const file = await readProjectFile(projectPath, 'package.json')
    if (file.exists && !file.binary && !file.truncated && typeof file.content === 'string') {
      const parsed: unknown = JSON.parse(file.content)
      const pkg = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts as object).filter((name) => SCRIPT_NAME.test(name)) : []
      const script = DEV_SCRIPTS.find((name) => scripts.includes(name))
      if (script) {
        let manager: PackageManager = 'npm'
        for (const [lock, candidate] of LOCKFILES)
          if (await exists(projectPath, lock)) {
            manager = candidate
            break
          }
        const deps = new Set([pkg.dependencies, pkg.devDependencies].flatMap((group) => (group && typeof group === 'object' ? Object.keys(group as object) : [])))
        const port = PORTS.find(([name]) => deps.has(name))?.[1] ?? 3000
        const command = script === 'start' && manager === 'npm' ? 'npm start' : `${manager} run ${script}`
        config.web = { command, url: `http://localhost:${port}`, readyTimeoutSec: 60, keep: 'until-stopped', open: true, screenshot: false }
      }
    }
  } catch {
    /* no readable package.json: no web suggestion */
  }

  if (await exists(projectPath, 'gradlew')) config.android = { platform: 'android', screenshot: false }

  const root = await listTree(projectPath, 1).catch(() => undefined)
  if (root?.children?.some((node) => node.type === 'dir' && /\.(xcodeproj|xcworkspace)$/i.test(node.name))) config.ios = { platform: 'ios', screenshot: false }

  return config
}
