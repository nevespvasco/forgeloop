import { readProjectFile, resolveProjectPath } from '../project-files'

export type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm'

/** Which package manager a project uses, by its lockfile; the first one found wins. */
export const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['bun.lock', 'bun'],
  ['package-lock.json', 'npm']
]

/** Commands that run a project's own scripts or binaries, so they need its packages installed first. */
const RUNNERS = new Set(['npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx'])

async function fileExists(projectPath: string, file: string): Promise<boolean> {
  try {
    return (await readProjectFile(projectPath, file)).exists === true
  } catch {
    return false
  }
}

/** The project's package manager, from its lockfile (npm when there is none). */
export async function packageManagerOf(projectPath: string): Promise<PackageManager> {
  for (const [lock, manager] of LOCKFILES) if (await fileExists(projectPath, lock)) return manager
  return 'npm'
}

/** True when the project's `package.json` lists any dependency. An unreadable or missing file counts as none. */
async function declaresDependencies(projectPath: string): Promise<boolean> {
  try {
    const file = await readProjectFile(projectPath, 'package.json')
    if (!file.exists || file.binary || file.truncated || typeof file.content !== 'string') return false
    const parsed: unknown = JSON.parse(file.content)
    if (!parsed || typeof parsed !== 'object') return false
    const pkg = parsed as Record<string, unknown>
    return [pkg.dependencies, pkg.devDependencies].some((group) => !!group && typeof group === 'object' && Object.keys(group as object).length > 0)
  } catch {
    return false
  }
}

async function hasInstall(projectPath: string): Promise<boolean> {
  // Yarn Plug'n'Play installs without a node_modules folder.
  if ((await fileExists(projectPath, '.pnp.cjs')) || (await fileExists(projectPath, '.pnp.js'))) return true
  try {
    await resolveProjectPath(projectPath, 'node_modules', 'directory')
    return true
  } catch {
    return false
  }
}

const installHint = (manager: PackageManager) => `Run "${manager} install" in the project folder, then try again.`

/**
 * Before a dev server starts: when the command runs the project's own packages (npm, pnpm, yarn, bun…) and
 * `package.json` lists dependencies that were never installed, the message to show instead of starting. Only reads the
 * project's files; it never installs anything (the command the user wrote is the only thing that runs).
 */
export async function missingDependencies(projectPath: string, program: string): Promise<string | undefined> {
  const name = program.split(/[\\/]/).pop() ?? program
  if (!RUNNERS.has(name)) return undefined
  if (!(await declaresDependencies(projectPath))) return undefined
  if (await hasInstall(projectPath)) return undefined
  return `This project's packages are not installed (there is no node_modules folder). ${installHint(await packageManagerOf(projectPath))}`
}

/**
 * After a dev server died: exit code 127 with "not found" in its output is the shell failing to find a program, which
 * for a script in `package.json` almost always means a package that is not installed. The hint to add, if any.
 */
export async function notFoundHint(projectPath: string, code: number | null, output: string): Promise<string | undefined> {
  if (code !== 127 || !/not found|command not found|is not recognized/i.test(output)) return undefined
  return `A program the command needs was not found. If it comes from the project's packages, they may be missing or out of date. ${installHint(await packageManagerOf(projectPath))}`
}
