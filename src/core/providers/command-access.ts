import type { CommandAccess } from '@shared/domain'

/** The MCP tool the Claude CLI asks when it needs a person's answer (`--permission-prompt-tool`). */
export const PERMISSION_SERVER = 'forgeloop_approval'
export const PERMISSION_TOOL = `mcp__${PERMISSION_SERVER}__approve`

/** The longest text of a tool call shown for approval. The text is the model's own, so it is capped, never trusted. */
export const MAX_ASK_TEXT = 2000

export { isClaudeCli } from '@shared/domain-helpers'

/**
 * Permission rules for one command prefix: the command itself and anything that continues it after a space, so
 * `git push` covers `git push origin main` but not `git pushx`. The patterns are validated (no parentheses or
 * wildcards), so a listed entry can never add rule syntax.
 */
function bashRules(prefixes: readonly string[]): string[] {
  const rules = new Set<string>()
  for (const raw of prefixes) {
    const prefix = raw.trim()
    if (!prefix) continue
    rules.add(`Bash(${prefix})`)
    rules.add(`Bash(${prefix} *)`)
  }
  return [...rules]
}

/** Hosts a sandboxed command may reach (ADR-0158): the package registries, so a tool the task needs can be installed. Fixed here, never from a file. */
export const SANDBOX_REGISTRY_DOMAINS: readonly string[] = ['registry.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org']

/** Commands that publish or push: always a question, so on an unattended run always refused, sandbox or not (ADR-0158). */
export const SANDBOX_ASK_COMMANDS: readonly string[] = ['npm publish', 'pnpm publish', 'yarn publish', 'yarn npm publish', 'bun publish', 'twine upload', 'cargo publish', 'gem push', 'gh']

/** Files a sandboxed command may not read: the worktree's environment file and the tokens package managers and git hosts keep in the home folder. */
export function sandboxHiddenFiles(folder: string): string[] {
  return [`${trimFolder(folder)}/.env`, '~/.npmrc', '~/.yarnrc.yml', '~/.pypirc', '~/.netrc', '~/.config/gh', '~/.docker/config.json', '~/.git-credentials']
}

function trimFolder(folder: string): string {
  let end = folder.length
  while (end > 1 && (folder[end - 1] === '/' || folder[end - 1] === '\\')) end--
  return folder.slice(0, end)
}

/**
 * Where a sandboxed command writes what it makes only to try something (ADR-0158): a folder next to the one it works in, never inside it, so
 * the project's own checks (a linter, a formatter) never read it and git never sees it.
 */
export function sandboxScratchFor(folder: string): string {
  return `${trimFolder(folder)}.forgeloop-tmp`
}

/** The variable that tells the agent where its scratch folder is. */
export const SCRATCH_ENV = 'FORGELOOP_TMP'

/**
 * What a sandboxed CLI is started with (ADR-0158): where its scratch folder is, and the package managers' caches moved into it, because
 * their usual place in the home folder cannot be written in the sandbox and an install would fail. Browser and other tool caches stay
 * where they are: they are only read.
 */
export function sandboxEnv(scratch: string): Record<string, string> {
  return { [SCRATCH_ENV]: scratch, npm_config_cache: `${scratch}/.npm`, YARN_CACHE_FOLDER: `${scratch}/.yarn`, PIP_CACHE_DIR: `${scratch}/.pip` }
}

/** Variables that hold a credential whatever the machine: hidden from sandboxed commands (ADR-0158). The CLI itself still has them. */
const SECRET_ENV_NAMES = ['NPM_TOKEN', 'NODE_AUTH_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'TWINE_PASSWORD', 'CARGO_REGISTRY_TOKEN']
const SECRET_ENV = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIALS?)$/i
const ENV_NAME = /^[A-Za-z_]\w{0,127}$/

/** The names (never the values) of the variables a sandboxed command may not see: the fixed list, and any present name that reads as a credential. */
export function sandboxHiddenEnv(names: Iterable<string>): string[] {
  const hidden = new Set(SECRET_ENV_NAMES)
  for (const name of names) if (ENV_NAME.test(name) && SECRET_ENV.test(name)) hidden.add(name)
  return [...hidden].slice(0, 200)
}

/** What a call gives to run in the sandbox: its folder, the names of its variables, and the folders outside it the tools must read. */
export interface SandboxRequest {
  folder: string
  envNames?: Iterable<string>
  readable?: readonly string[]
}

export interface SandboxSettings {
  enabled: true
  failIfUnavailable: true
  autoAllowBashIfSandboxed: true
  allowUnsandboxedCommands: false
  filesystem: { allowWrite: string[]; denyRead: string[]; allowRead: string[] }
  network: { allowedDomains: string[] }
  credentials: { envVars: { name: string; mode: 'deny' }[] }
}

/**
 * The CLI's sandbox for a folder (ADR-0158). Every value is set, because several of the CLI's defaults run a command outside the sandbox:
 * one that cannot start fails the call instead of running unsandboxed, and the model cannot ask to leave it. Reads outside the working
 * folders are blocked as well (`blockReadsOutsideWorkingDirectories`, in the permissions); `readable` reopens, for reading only, what the
 * tools need there (`sandboxReadable`).
 */
export function sandboxSettings(folder: string, envNames: Iterable<string> = [], readable: readonly string[] = []): SandboxSettings {
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: { allowWrite: [sandboxScratchFor(folder)], denyRead: sandboxHiddenFiles(folder), allowRead: [...readable] },
    network: { allowedDomains: [...SANDBOX_REGISTRY_DOMAINS] },
    credentials: { envVars: sandboxHiddenEnv(envNames).map((name) => ({ name, mode: 'deny' as const })) }
  }
}

/**
 * The `--settings` JSON for a level. `ask` rules win over `allow` rules, so a command on the ask list still waits at
 * the `all` level. `edits` returns nothing: it adds no rules. With `sandbox` (a folder, given only when the access asks for a sandbox and
 * one can start), every other command runs without asking inside it; the ask list still applies.
 */
export function permissionSettings(
  access: CommandAccess,
  sandbox?: SandboxRequest
): { permissions: { allow: string[]; ask: string[]; blockReadsOutsideWorkingDirectories?: true }; sandbox?: SandboxSettings } | undefined {
  if (access.level === 'edits') return undefined
  const allow = access.level === 'all' ? ['Bash', 'WebFetch', 'WebSearch'] : bashRules(access.allowed)
  if (!sandbox) return { permissions: { allow, ask: bashRules(access.ask) } }
  return {
    permissions: { allow, ask: bashRules([...access.ask, ...SANDBOX_ASK_COMMANDS]), blockReadsOutsideWorkingDirectories: true },
    sandbox: sandboxSettings(sandbox.folder, sandbox.envNames, sandbox.readable)
  }
}

/**
 * Arguments that give the Claude CLI its command access, added after the provider's `editArgs`. With a bridge, anything the
 * rules do not settle (a command that is not on the allowed list, an ask-list entry) is sent to the app as a question
 * instead of being refused.
 */
export function commandAccessArgs(access: CommandAccess, bridge?: { mcpConfigFile: string }, sandbox?: SandboxRequest): string[] {
  const settings = permissionSettings(access, sandbox)
  if (!settings) return []
  const args = ['--settings', JSON.stringify(settings)]
  // `--mcp-config` takes a list; the `=` form keeps it from swallowing whatever argument follows.
  if (bridge) args.push(`--mcp-config=${bridge.mcpConfigFile}`, '--permission-prompt-tool', PERMISSION_TOOL)
  return args
}

/** What a tool call is about, as one capped line for the person who is asked. */
export function describeToolCall(tool: string, input: unknown): string {
  const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  let text: string
  if (typeof record.command === 'string') text = record.command
  else if (typeof record.file_path === 'string') text = record.file_path
  else if (typeof record.url === 'string') text = record.url
  else {
    try {
      text = JSON.stringify(input) ?? ''
    } catch {
      text = ''
    }
  }
  return (text.length > MAX_ASK_TEXT ? `${text.slice(0, MAX_ASK_TEXT)}…` : text) || tool
}
