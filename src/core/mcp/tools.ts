/**
 * What Forgeloop's MCP tools do (ADR-0056). The engine hands over small, already-scoped capabilities; this turns the agent's
 * arguments into plain validated values and caps what goes back. The agent is untrusted: nothing here executes anything, writes a
 * path or renders a template.
 */
import type { ToolAnswer } from './stdio'

const MAX_TEXT = 8_000
const MAX_NOTE = 2_000
const MAX_QUESTION = 1_000
const MAX_RESULT = 60_000

export interface ToolCapabilities {
  context(): { task: string; factory: string; step: string; kind: string; previous: string }
  memoryRead(): Promise<string>
  /** Saves a note; resolves to a reason when it is not allowed. */
  memorySave(text: string): Promise<{ saved: true } | { saved: false; reason: string }>
  /** Trusted skills only: an untrusted one is never listed or served. */
  skills(): { name: string; description: string; text: string }[]
  /** Asks the person; `undefined` when nobody can answer. */
  ask(question: string): Promise<string | undefined>
}

const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const cap = (s: string): string => (s.length > MAX_RESULT ? `${s.slice(0, MAX_RESULT)}\n[cut]` : s)
const ok = (result: string): ToolAnswer => ({ ok: true, result: cap(result) })
const err = (error: string): ToolAnswer => ({ ok: false, error })

export function createToolHandler(caps: ToolCapabilities): (tool: string, input: unknown) => Promise<ToolAnswer> {
  return async (tool, input) => {
    const args = object(input)
    switch (tool) {
      case 'run_context': {
        const c = caps.context()
        return ok(`Task:\n${c.task.slice(0, MAX_TEXT)}\n\nFactory: ${c.factory}\nStep: ${c.step} (${c.kind})\n\nPrevious step output:\n${c.previous.slice(0, MAX_TEXT) || '(none)'}`)
      }
      case 'memory_read':
        return ok((await caps.memoryRead()) || '(no notes yet)')
      case 'memory_save': {
        const text = str(args.text, MAX_NOTE)
        if (!text) return err('Give the note as "text".')
        const result = await caps.memorySave(text)
        return result.saved ? ok('Saved.') : err(result.reason)
      }
      case 'skills_list': {
        const skills = caps.skills()
        return ok(skills.length ? skills.map((s) => `- ${s.name}: ${s.description}`).join('\n') : '(no trusted skills)')
      }
      case 'skills_get': {
        const name = str(args.name, 200)
        const skill = name ? caps.skills().find((s) => s.name === name) : undefined
        return skill ? ok(skill.text) : err('No trusted skill with that name.')
      }
      case 'human_ask': {
        const question = str(args.question, MAX_QUESTION)
        if (!question) return err('Give the question as "question".')
        const answer = await caps.ask(question)
        return answer === undefined ? err('Nobody is available to answer.') : ok(answer.slice(0, MAX_TEXT))
      }
      default:
        return err('Unknown tool.')
    }
  }
}
