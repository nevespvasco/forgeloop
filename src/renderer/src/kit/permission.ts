export interface AskedCommand {
  tool: string
  text: string
  canAlways?: boolean
}

export interface KitPermission {
  action: string
  target: string
  reason: string
  detailsTitle: string
  details: { id: string; text: string }[]
  scopes: { value: 'once' | 'always'; label: string; allowLabel: string }[]
}

/** The short words for what a CLI provider asked to do: a shell command, or another tool by its name. */
export function describeAsk(ask: Pick<AskedCommand, 'tool'>): { action: string; target: string } {
  return ask.tool === 'Bash' ? { action: 'run a command', target: 'Shell' } : { action: `use ${ask.tool}`, target: ask.tool }
}

/**
 * What the kit's permission prompt shows for a request: what it wants, the exact text it wrote (listed, since it is the one
 * thing to read before allowing), where it would run, and how long the answer holds. "Always" is only offered when the provider
 * lets the run remember it.
 */
export function toKitPermission(ask: AskedCommand, projectPath: string | undefined): KitPermission {
  const { action, target } = describeAsk(ask)
  const details = [{ id: 'text', text: ask.tool === 'Bash' ? `$ ${ask.text || '(nothing shown)'}` : ask.text || '(nothing shown)' }]
  if (projectPath) details.push({ id: 'cwd', text: `In ${projectPath}` })
  return {
    action,
    target,
    reason: 'This text was written by the model, not by you or Forgeloop. Read it before you allow it. Neither choice stops the run.',
    detailsTitle: ask.tool === 'Bash' ? 'Command' : 'Request',
    details,
    scopes: [
      { value: 'once', label: 'Just this once', allowLabel: 'Allow' },
      ...(ask.canAlways ? [{ value: 'always' as const, label: 'Rest of this run', allowLabel: 'Always allow this (this run)' }] : [])
    ]
  }
}
