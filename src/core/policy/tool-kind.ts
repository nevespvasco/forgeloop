import type { ToolKind } from './decide'

/** The kind of a tool by the name the Claude CLI gives it. Anything unknown is `other`, which is judged like a command. */
export function toolKindOf(tool: string): ToolKind {
  switch (tool) {
    case 'Read':
    case 'Glob':
    case 'Grep':
    case 'LS':
    case 'NotebookRead':
      return 'read'
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return 'edit'
    case 'WebFetch':
    case 'WebSearch':
      return 'fetch'
    case 'Bash':
      return 'execute'
    default:
      return 'other'
  }
}
