/**
 * Prompt template rendering.
 *
 * Syntax: `{{name}}`, `{{steps.<stepId>.output}}` or `{{steps.<stepId>.notes}}` (ADR-0133). Rendering is a single pass, so text that is
 * injected into a variable (file contents, model output) is never re-interpreted as a template.
 */

const VARIABLE = /\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/g

export interface RenderResult {
  text: string
  /** Variables referenced in the template but not provided. They render as empty strings. */
  missing: string[]
}

export function renderTemplate(template: string, vars: Readonly<Record<string, string>>): RenderResult {
  const missing = new Set<string>()
  const text = template.replace(VARIABLE, (_match, name: string) => {
    const value = vars[name]
    if (value === undefined) {
      missing.add(name)
      return ''
    }
    return value
  })
  return { text, missing: [...missing] }
}

/** A rendered template split into the text that was written and the value each variable was replaced with. */
export type TemplatePart = { kind: 'text'; text: string } | { kind: 'variable'; name: string; text: string }

/** Like `renderTemplate`, but keeps which part of the result came from which variable. Same single pass: values are never re-expanded. */
export function renderTemplateParts(template: string, vars: Readonly<Record<string, string>>): TemplatePart[] {
  const parts: TemplatePart[] = []
  let last = 0
  for (const match of template.matchAll(VARIABLE)) {
    const at = match.index ?? 0
    if (at > last) parts.push({ kind: 'text', text: template.slice(last, at) })
    const name = match[1] as string
    parts.push({ kind: 'variable', name, text: vars[name] ?? '' })
    last = at + match[0].length
  }
  if (last < template.length) parts.push({ kind: 'text', text: template.slice(last) })
  return parts
}

/** Names of all variables referenced by a template, in order of first appearance. */
export function listVariables(template: string): string[] {
  const seen = new Set<string>()
  for (const match of template.matchAll(VARIABLE)) seen.add(match[1] as string)
  return [...seen]
}

/** The built-in, always-available variables. `steps.<id>.output` and `steps.<id>.notes` are dynamic. */
export const BUILTIN_VARIABLES = ['input', 'memory', 'files', 'vault', 'previous', 'iteration', 'diff', 'item', 'feedback', 'rejected', 'each', 'each.index', 'each.total', 'each.done', 'each.todo'] as const
