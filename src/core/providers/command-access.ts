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

/**
 * The `--settings` JSON for a level. `ask` rules win over `allow` rules, so a command on the ask list still waits at
 * the `all` level. `edits` returns nothing: it adds no rules.
 */
export function permissionSettings(access: CommandAccess): { permissions: { allow: string[]; ask: string[] } } | undefined {
  if (access.level === 'edits') return undefined
  const allow = access.level === 'all' ? ['Bash', 'WebFetch', 'WebSearch'] : bashRules(access.allowed)
  return { permissions: { allow, ask: bashRules(access.ask) } }
}

/**
 * Arguments that give the Claude CLI its command access, added after the provider's `editArgs`. With a bridge, anything the
 * rules do not settle (a command that is not on the allowed list, an ask-list entry) is sent to the app as a question
 * instead of being refused.
 */
export function commandAccessArgs(access: CommandAccess, bridge?: { mcpConfigFile: string }): string[] {
  const settings = permissionSettings(access)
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
