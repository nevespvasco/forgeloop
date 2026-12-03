import { isValidCommandPattern } from '@shared/domain-helpers'
import { readProjectFile } from '../project-files'

/** Tools that only read: safe to offer by default, and what a model most often reaches for to look around. */
const READ_ONLY_COMMANDS = ['git status', 'git diff', 'git log', 'git show', 'ls', 'cat', 'grep', 'find', 'head', 'tail', 'wc'] as const

/** A script name that is safe to turn into a command: a plain word. Anything else in `package.json` is ignored. */
const SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,59}$/

const MAX_SCRIPTS = 40

type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm'

const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['bun.lock', 'bun'],
  ['package-lock.json', 'npm']
]

async function exists(projectPath: string, file: string): Promise<boolean> {
  try {
    return (await readProjectFile(projectPath, file)).exists === true
  } catch {
    return false
  }
}

/** The package manager the project uses, judged by its lockfile; `npm` when there is none. */
async function detectPackageManager(projectPath: string): Promise<PackageManager> {
  for (const [file, manager] of LOCKFILES) if (await exists(projectPath, file)) return manager
  return 'npm'
}

/**
 * Commands worth allowing for a project, to start the "allowed commands" list from: the package manager's
 * test command, each script in `package.json`, the test runner the project depends on, and a few read-only tools.
 * `package.json` is the project's own file and not trusted: only plain script names are used, and only as text the
 * user then reads and chooses from. Nothing here runs anything.
 */
export async function suggestCommands(projectPath: string | undefined): Promise<string[]> {
  if (!projectPath) return []
  const suggestions: string[] = []
  const add = (command: string) => {
    if (isValidCommandPattern(command) && !suggestions.includes(command)) suggestions.push(command)
  }

  let scripts: string[] = []
  let dependencies = new Set<string>()
  let manager: PackageManager = 'npm'
  try {
    const file = await readProjectFile(projectPath, 'package.json')
    if (file.exists && !file.binary && !file.truncated && typeof file.content === 'string') {
      const parsed: unknown = JSON.parse(file.content)
      const pkg = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
      const names = pkg.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts as object) : []
      scripts = names.filter((name) => SCRIPT_NAME.test(name)).slice(0, MAX_SCRIPTS)
      const deps = [pkg.dependencies, pkg.devDependencies].flatMap((group) => (group && typeof group === 'object' ? Object.keys(group as object) : []))
      dependencies = new Set(deps)
      manager = await detectPackageManager(projectPath)
    }
  } catch {
    /* no readable package.json: only the read-only tools below are offered */
  }

  if (scripts.length > 0 || dependencies.size > 0) {
    if (scripts.includes('test')) add(`${manager} test`)
    for (const name of scripts) add(`${manager} run ${name}`)
    const exec = manager === 'npm' ? 'npx' : `${manager} exec`
    for (const tool of ['vitest', 'jest', 'tsc', 'eslint', 'prettier'] as const) if (dependencies.has(tool === 'tsc' ? 'typescript' : tool)) add(`${exec} ${tool}`)
  }
  for (const command of READ_ONLY_COMMANDS) add(command)
  return suggestions
}
