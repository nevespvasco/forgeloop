/**
 * The commands a task may run, found from the project's own files (ADR-0098). Each is an argument vector: it is spawned directly,
 * never through a shell, and nothing the task text says can add one.
 */
import { readdir, readFile, realpath } from 'node:fs/promises'
import { join, relative, isAbsolute } from 'node:path'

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
   * The project's other scripts that only run tests (`test:e2e`, `test:e2e:mobile`, `e2e`, `test:unit`), so a task can run them while it works. Never one of
   * the verification's checks, and never a script that writes, updates, watches or opens a window (ADR-0150).
   */
  extraTests?: Argv[]
  test?: Argv
  build?: Argv
  /** Where each came from, for the setup page. */
  source: string
}

/** A name made of these words (split on `:`, `-`, `_`, `.`) runs tests: `test:e2e:mobile`, `e2e`, `unit-tests`, `playwright:smoke`. */
const TEST_WORDS = new Set(['test', 'tests', 'testing', 'e2e', 'spec', 'specs', 'unit', 'integration', 'acceptance', 'smoke', 'visual', 'a11y', 'component', 'playwright', 'cypress', 'vitest', 'jest', 'mocha', 'ava', 'pytest'])
/** Words that make a script write, open something, install or never end: whole words, so `build`, `suite` and `device` are not caught by `ui` or `dev`. */
const NOT_A_PLAIN_RUN_WORDS = new Set(['update', 'updates', 'snapshot', 'snapshots', 'write', 'fix', 'watch', 'ui', 'headed', 'debug', 'record', 'codegen', 'install', 'clean', 'serve', 'dev', 'report', 'open', 'inspect', 'studio', 'deploy', 'publish', 'release', 'migrate', 'seed', 'reset', 'interactive'])
/** Test runners, as they appear in a script's own text. */
const TEST_RUNNER = /(?:^|[\s;&|(])(?:npx\s+|pnpm\s+(?:exec\s+)?|yarn\s+|bunx\s+)?(?:playwright\s+test|vitest|jest|mocha|cypress\s+run|ava|wdio|karma|pytest|phpunit|tap)(?=\s|$)/
/** What in a script's text writes snapshots, opens a window or a report server, or never ends. */
const NOT_A_PLAIN_RUN_TEXT = /(?:^|\s)(?:--update(?:-snapshots?)?|--updateSnapshot|-u|--ui|--watch(?:All)?|-w|--headed|--debug|--inspect(?:-brk)?|--fix|--write|show-report|show-trace|codegen|playwright\s+install|open-report)(?=\s|=|$)/
/** A bare `vitest` watches; only `vitest run` (or `--run`) ends. */
const BARE_VITEST = /(?:^|[\s;&|(])vitest(?![\w-])(?!\s+(?:run|bench|related|typecheck)\b)(?![^;&|]*--run\b)/

const words = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/**
 * Whether a script of `package.json` only runs tests, found by what it is called and by what it runs, not by one exact spelling:
 * `test:e2e:mobile` and a `check:browser` that runs `playwright test` both count, `test:e2e:update-snapshots`, `test:watch` and
 * `e2e:install` never do (ADR-0150). The text is read only to classify it; the command stays `npm run <name>`.
 */
export function isPlainTestScript(name: string, body: unknown): boolean {
  if (typeof body !== 'string' || name === 'test') return false
  const parts = words(name)
  if (parts.some((w) => NOT_A_PLAIN_RUN_WORDS.has(w))) return false
  if (NOT_A_PLAIN_RUN_TEXT.test(body) || BARE_VITEST.test(body)) return false
  return parts.some((w) => TEST_WORDS.has(w)) || TEST_RUNNER.test(body)
}

/** Enough for a project's end-to-end variants (all, mobile, desktop, one browser) without handing a task every script it has. */
const EXTRA_TEST_CAP = 12

async function text(root: string, name: string): Promise<string | undefined> {
  return readFile(join(root, name), 'utf8').catch(() => undefined)
}

/** What a person chose for a project's test scripts, by name (ADR-0151). */
export interface TestScriptChoice {
  allow: readonly string[]
  block: readonly string[]
}

type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

async function packageManager(root: string): Promise<PackageManager> {
  if ((await text(root, 'pnpm-lock.yaml')) !== undefined) return 'pnpm'
  if ((await text(root, 'yarn.lock')) !== undefined) return 'yarn'
  if ((await text(root, 'bun.lock')) !== undefined || (await text(root, 'bun.lockb')) !== undefined) return 'bun'
  return 'npm'
}

/**
 * The tools whose own installer fetches what the project's tests need and that npm's install does not (ADR-0157): the browsers of a
 * test runner. A fixed table, never text from the project, the task or a model: the program name is ours, the arguments are ours.
 */
const TEST_TOOLS = [
  { packages: ['@playwright/test', 'playwright'], bin: 'playwright' },
  { packages: ['cypress'], bin: 'cypress' }
] as const

/** How each package manager runs a binary that is already in `node_modules` and never fetches one from the registry. */
function runLocalBinary(pm: PackageManager, bin: string): string[] {
  if (pm === 'pnpm') return ['pnpm', 'exec', bin]
  if (pm === 'yarn') return ['yarn', bin]
  if (pm === 'bun') return ['bunx', '--no-install', bin]
  return ['npx', '--no', bin]
}

/**
 * The installers to run after the project's install, as argument vectors (ADR-0157). A tool counts only when `package.json` declares it
 * and its binary is really in the worktree's own `node_modules` after the install (real path inside the folder: a link out is refused).
 * Never `--with-deps` (that calls `sudo`), never a script of the project (`e2e:install` may hold either). Run it after the install.
 */
export async function detectTestTools(root: string): Promise<Argv[]> {
  const pkgText = await text(root, 'package.json')
  if (pkgText === undefined) return []
  let declared: Set<string>
  try {
    const parsed = JSON.parse(pkgText) as Record<string, unknown>
    declared = new Set(['dependencies', 'devDependencies'].flatMap((k) => (parsed[k] && typeof parsed[k] === 'object' ? Object.keys(parsed[k] as object) : [])))
  } catch {
    return []
  }
  const pm = await packageManager(root)
  const inside = async (path: string): Promise<boolean> => {
    try {
      const rel = relative(await realpath(root), await realpath(path))
      return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
    } catch {
      return false
    }
  }
  const found: Argv[] = []
  for (const tool of TEST_TOOLS) {
    if (!tool.packages.some((p) => declared.has(p))) continue
    if (!(await inside(join(root, 'node_modules', '.bin', tool.bin)))) continue
    found.push([...runLocalBinary(pm, tool.bin), 'install'])
  }
  return found
}

export async function detectCommands(root: string, choice?: TestScriptChoice): Promise<ProjectCommands> {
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
    const pm = await packageManager(root)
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
    // `pretest`-style hooks run by themselves around the script they belong to; asking for them by name adds nothing.
    const isHook = (name: string) => /^(?:pre|post)/.test(name) && has(name.replace(/^(?:pre|post)/, ''))
    const blocked = new Set(choice?.block ?? [])
    // A person's `allow` is a script they named and that exists; it is not read for words, so it may be one the words would have kept out.
    const chosen = (choice?.allow ?? []).filter((name) => has(name) && name !== 'test' && !blocked.has(name))
    const found = Object.keys(scripts).filter((name) => has(name) && !blocked.has(name) && !isHook(name) && isPlainTestScript(name, scripts[name]))
    const extra = [...new Set([...chosen, ...found])].slice(0, EXTRA_TEST_CAP)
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

/** A script name word that says it runs the end-to-end suite. */
const END_TO_END_SCRIPT_WORDS = new Set(['e2e', 'playwright', 'cypress', 'acceptance'])

/**
 * The listed test script the verification hands the changed end-to-end specs to (ADR-0156): of the project's extra test scripts, those
 * whose name says end-to-end, the plainest name first (`test:e2e` before `test:e2e:mobile`), then the order of `package.json`. A
 * person's `block` already took a script out of the list, and an `allow` put one in. Undefined when there is none.
 */
export function endToEndScript(commands: ProjectCommands): Argv | undefined {
  const named = (commands.extraTests ?? []).flatMap((argv, at) => {
    const name = argv[argv.length - 1] ?? ''
    const parts = words(name)
    return argv.length >= 2 && parts.some((w) => END_TO_END_SCRIPT_WORDS.has(w)) ? [{ argv, at, size: parts.length }] : []
  })
  named.sort((a, b) => a.size - b.size || a.at - b.at)
  return named[0]?.argv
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
