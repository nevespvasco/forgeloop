/**
 * The commands a task may run, found from the project's own files (ADR-0098). Each is an argument vector: it is spawned directly,
 * never through a shell, and nothing the task text says can add one.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export type Argv = readonly string[]

export interface ProjectCommands {
  install?: Argv
  lint?: Argv
  typecheck?: Argv
  /** A formatting check that changes nothing (`format:check`), when the project has one (ADR-0141). */
  format?: Argv
  /**
   * What writes the files a formatting or lint check names (`format`, `format:write`, `lint:fix`). Never one of the checks and never run
   * by a task: only a task the app makes to put a check of the base right may run it (ADR-0150).
   */
  fixers?: Argv[]
  /**
   * The project's other scripts that only run tests (`test:e2e`, `e2e`, `test:unit`), so a task can run them while it works. Never one of
   * the verification's checks, and never a script that writes, updates, watches or opens a window (ADR-0150).
   */
  extraTests?: Argv[]
  test?: Argv
  build?: Argv
  /** Where each came from, for the setup page. */
  source: string
}

/** Script names that only run tests: `e2e`, `test:unit`, `e2e:chromium`. */
const TEST_SCRIPT = /^(?:test|e2e)(?::[A-Za-z0-9_-]{1,30})?$/
/** Names that write snapshots, fix files, watch for changes or open a window or a debugger: never given to a task without a person. */
const NOT_A_PLAIN_RUN = /update|snapshot|write|fix|watch|ui|headed|debug|record|codegen|install|clean|serve|dev|coverage-open/i

async function text(root: string, name: string): Promise<string | undefined> {
  return readFile(join(root, name), 'utf8').catch(() => undefined)
}

export async function detectCommands(root: string): Promise<ProjectCommands> {
  const pkgText = await text(root, 'package.json')
  if (pkgText !== undefined) {
    let scripts: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(pkgText) as { scripts?: Record<string, unknown> }
      if (parsed && typeof parsed.scripts === 'object' && parsed.scripts) scripts = parsed.scripts
    } catch {
      /* unreadable package.json: no commands from it */
    }
    const has = (name: string) => typeof scripts[name] === 'string'
    const pm = (await text(root, 'pnpm-lock.yaml')) !== undefined ? 'pnpm' : (await text(root, 'yarn.lock')) !== undefined ? 'yarn' : (await text(root, 'bun.lock')) !== undefined || (await text(root, 'bun.lockb')) !== undefined ? 'bun' : 'npm'
    const install: Argv = pm === 'npm' ? ((await text(root, 'package-lock.json')) !== undefined ? ['npm', 'ci'] : ['npm', 'install']) : pm === 'pnpm' ? ['pnpm', 'install', '--frozen-lockfile'] : pm === 'yarn' ? ['yarn', 'install', '--frozen-lockfile'] : ['bun', 'install']
    const script = (name: string): Argv => (pm === 'npm' ? ['npm', 'run', name] : [pm, 'run', name])
    const result: ProjectCommands = { install, source: 'package.json' }
    if (has('lint')) result.lint = script('lint')
    if (has('typecheck')) result.typecheck = script('typecheck')
    // Only the read-only check: a `format` script rewrites files, so it is never one of the checks.
    if (has('format:check')) result.format = script('format:check')
    // The scripts that write what the checks only read: found here so a prerequisite can run them and nothing else can.
    const fixers = [has('format:check') && has('format') ? script('format') : undefined, has('format:write') ? script('format:write') : undefined, has('lint:fix') ? script('lint:fix') : undefined].filter((c): c is Argv => !!c)
    if (fixers.length > 0) result.fixers = fixers
    if (has('test')) result.test = pm === 'npm' ? ['npm', 'test'] : [pm, 'test']
    const extra = Object.keys(scripts).filter((name) => has(name) && TEST_SCRIPT.test(name) && !NOT_A_PLAIN_RUN.test(name) && name !== 'test').slice(0, 8)
    if (extra.length > 0) result.extraTests = extra.map(script)
    if (has('build')) result.build = script('build')
    return result
  }
  const make = await text(root, 'Makefile')
  if (make !== undefined) {
    const targets = new Set([...make.matchAll(/^([A-Za-z][\w-]*)\s*:/gm)].map((m) => m[1] as string))
    const result: ProjectCommands = { source: 'Makefile' }
    for (const name of ['lint', 'test', 'build'] as const) if (targets.has(name)) result[name] = ['make', name]
    // `make install` means "copy the build into PREFIX" by convention, often /usr/local: never run it unattended. Only a target that is named for dependencies counts.
    for (const name of ['deps', 'setup'] as const)
      if (targets.has(name)) {
        result.install = ['make', name]
        break
      }
    return result
  }
  if ((await text(root, 'Cargo.toml')) !== undefined) return { build: ['cargo', 'build'], test: ['cargo', 'test'], lint: ['cargo', 'clippy'], source: 'Cargo.toml' }
  if ((await text(root, 'go.mod')) !== undefined) return { build: ['go', 'build', './...'], test: ['go', 'test', './...'], lint: ['go', 'vet', './...'], source: 'go.mod' }
  const composerText = await text(root, 'composer.json')
  if (composerText !== undefined) {
    let scripts: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(composerText) as { scripts?: Record<string, unknown> }
      if (parsed && typeof parsed.scripts === 'object' && parsed.scripts) scripts = parsed.scripts
    } catch {
      /* unreadable composer.json: no commands from it */
    }
    const result: ProjectCommands = { install: ['composer', 'install', '--no-interaction'], source: 'composer.json' }
    for (const name of ['lint', 'test'] as const) if (name in scripts) result[name] = ['composer', name === 'test' ? 'test' : 'run-script', ...(name === 'test' ? [] : [name])]
    return result
  }
  // A monorepo keeps its project files one folder down: say so, so "nothing found" is not read as "nothing to check".
  const nested = await readdir(root, { withFileTypes: true }).catch(() => [])
  const folders: string[] = []
  for (const entry of nested) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
    if ((await text(join(root, entry.name), 'package.json')) !== undefined || (await text(join(root, entry.name), 'composer.json')) !== undefined) folders.push(entry.name)
  }
  return { source: folders.length ? `none found at the top; project files are in ${folders.slice(0, 4).join(', ')}` : 'none found' }
}

/** The commands the verification may run, in order, as a flat list. */
export function verifyCommands(commands: ProjectCommands): Argv[] {
  return [commands.lint, commands.typecheck, commands.format, commands.test, commands.build].filter((c): c is Argv => !!c)
}

/** The same commands with the fixed name each has, for the script that runs them apart (ADR-0150). */
export function namedChecks(commands: ProjectCommands): { name: 'lint' | 'typecheck' | 'format' | 'test' | 'build'; argv: Argv }[] {
  const all = [['lint', commands.lint], ['typecheck', commands.typecheck], ['format', commands.format], ['test', commands.test], ['build', commands.build]] as const
  return all.flatMap(([name, argv]) => (argv ? [{ name, argv }] : []))
}
