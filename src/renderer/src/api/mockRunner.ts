import type { Artifact, Step, StepRun } from '@shared/domain'
import { DEFAULT_NO_BELOW, DEFAULT_YES_ABOVE, judgeOutcome } from '@shared/condition-helpers'
import type { StepQuestion } from '@shared/questions'
import { mockProposedIndex } from './mockData'

/**
 * What the pretend model, shell and judge say in the UI preview (`dev:ui`). The run itself is the real engine and run manager
 * (`mockHost.ts`); this file only holds the text they are given back.
 *
 * Things you can trigger from the task text:
 *  - the word "fail" (not "failing"/"failures"): the first model step of kind `generate` breaks mid-stream
 *  - "failing tests": the first `npm test`-style command exits 1 even outside a loop
 *  - a command containing "fail" exits 1
 */

export const FENCE = '```'

export function slug(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'feature'
}

/** A step that reports follow-ups ends its answer with a block of two sample ones, so the demo shows what a real model would write. */
export function reportingOutput(text: string, step: Step, input: string, reporting: boolean): string {
  if (!reporting) return text
  const topic = input.trim().split('\n')[0]?.slice(0, 60) || 'the task'
  const items = [
    { title: `Cover the edge cases of ${topic}`, detail: 'The empty and the very large input each need a test.', reason: 'Not part of this step.' },
    { title: 'Document the new option in the README', detail: 'One short paragraph and an example.', reason: 'A separate change.' }
  ]
  return `${text}\n\n${FENCE}followups\n${JSON.stringify(items)}\n${FENCE}`
}

export function generateOutput(step: Step, input: string, iteration: number | undefined, feedback: string): string {
  const topic = input.trim().split('\n')[0]?.slice(0, 80) || 'the task'
  const name = slug(input)
  const revised = feedback ? `> Revised after your feedback: “${feedback.slice(0, 160)}”\n\n` : ''
  switch (step.kind) {
    case 'plan':
      return `## Plan for ${topic}\n\n1. Read the existing handlers in \`src/routes\` and the shared error type.\n2. Add a small, well-tested module in \`src/lib/${name}.ts\`.\n3. Wire it into \`src/index.ts\` behind a config flag.\n4. Cover the edge cases with tests.\n\n**Risks**\n\n- Behaviour changes for existing clients if the defaults are too strict.\n- The module must stay free of global state so it is easy to test.\n\n> Open question: should limits be configurable per route?`
    case 'generate':
      return `${revised}I'll implement **${topic}** as a small module plus the wiring.\n\n${FENCE}ts file=src/lib/${name}.ts\nexport interface Options {\n  limit: number\n  windowMs: number\n}\n\nexport function create(options: Options) {\n  const hits = new Map<string, number[]>()\n  return function allow(key: string, now = Date.now()): boolean {\n    const recent = (hits.get(key) ?? []).filter((t) => now - t < options.windowMs)\n    if (recent.length >= options.limit) return false\n    hits.set(key, [...recent, now])\n    return true\n  }\n}\n${FENCE}\n\nAnd the wiring in the entry point:\n\n${FENCE}ts file=src/index.ts\n${mockProposedIndex(name)}${FENCE}\n\nNotes:\n\n- Time is injectable, so tests do not need fake timers.\n- Keys are plain strings; callers decide what to rate limit on.`
    case 'review':
      if (step.id === 'security') return `Security review:\n\n- **Low** — \`ip\` can be spoofed behind a proxy; document that \`X-Forwarded-For\` must be trusted explicitly.\n- No injection surface: keys are only used as Map keys.\n\n**approved** with one note.`
      if ((iteration ?? 1) >= 2) return `Re-read the updated files: the window is now pruned on every call and the limit is validated.\n\n**LGTM** — no blocking issues left.`
      return `Found two issues:\n\n1. **Medium** — \`hits\` grows without bound for keys that never return. Prune stale keys.\n2. **Low** — \`limit\` and \`windowMs\` are not validated; a zero window disables limiting silently.\n\nPlease address both before merging.`
    case 'refine':
      return `${revised}Addressed the feedback (iteration ${iteration ?? 1}).\n\n${FENCE}ts file=src/lib/${name}.ts\nexport interface Options {\n  limit: number\n  windowMs: number\n}\n\nexport function create(options: Options) {\n  if (options.limit < 1 || options.windowMs < 1) throw new RangeError('limit and windowMs must be positive')\n  const hits = new Map<string, number[]>()\n  return function allow(key: string, now = Date.now()): boolean {\n    for (const [k, times] of hits) {\n      if (times.every((t) => now - t >= options.windowMs)) hits.delete(k)\n    }\n    const recent = (hits.get(key) ?? []).filter((t) => now - t < options.windowMs)\n    if (recent.length >= options.limit) return false\n    hits.set(key, [...recent, now])\n    return true\n  }\n}\n${FENCE}`
    case 'test':
      return `Regression tests:\n\n${FENCE}ts file=tests/${name}.test.ts\nimport { describe, expect, it } from 'vitest'\nimport { create } from '../src/lib/${name}'\n\ndescribe('${name}', () => {\n  it('blocks after the limit', () => {\n    const allow = create({ limit: 2, windowMs: 1000 })\n    expect([allow('a', 0), allow('a', 1), allow('a', 2)]).toEqual([true, true, false])\n  })\n\n  it('recovers after the window', () => {\n    const allow = create({ limit: 1, windowMs: 1000 })\n    allow('a', 0)\n    expect(allow('a', 1001)).toBe(true)\n  })\n})\n${FENCE}`
    case 'document':
      return `## Changelog\n\n### Added\n\n- Request rate limiting for ${topic}. Defaults to **100 requests per minute** per client.\n\n### Notes\n\n| Setting | Default |\n| --- | --- |\n| \`limit\` | 100 |\n| \`windowMs\` | 60000 |\n\nSee \`src/lib/${name}.ts\`.`
    case 'pull-request':
      return `${name.replace(/-/g, ' ')}\n\nAdds ${topic}.\n\n- New module in \`src/lib/${name}.ts\`, wired into \`src/index.ts\`.\n- Covered by tests.${feedback ? `\n\n> Revised after your feedback: “${feedback.slice(0, 120)}”` : ''}`
    case 'custom':
      // The seeded for-each demo: a list, then one short fix per item (ADR-0072).
      if (step.id === 'find-failing') return 'The failing tests:\n\n```json\n["checkout › applies the discount once", "cart › empty cart returns 200", "orders › rejects a negative quantity", "auth › refreshes an expired token"]\n```'
      if (step.id === 'fix-one') return `Fixed **${input.split('\n')[0]?.slice(0, 60) ?? 'the test'}**: the assertion now matches the new behaviour, and the edge case has its own test.`
      return `${revised}Here is a draft based on your input:\n\n- ${topic}\n- Keep the tone friendly and concise.\n- Lead with what changes for the customer.\n\n*Edit freely before sharing.*`
    case 'loop':
    case 'parallel':
    case 'for-each':
    case 'command':
    case 'device':
    default:
      return `${revised}Here is a draft based on your input:\n\n- ${topic}\n- Keep the tone friendly and concise.\n- Lead with what changes for the customer.\n\n*Edit freely before sharing.*`
  }
}

/**
 * What a step that may ask questions says (ADR-0061). An interview step (its id or title says grill or interview) asks four to five questions (some only for certain answers),
 * then one follow-up, then closes with `NO MORE QUESTIONS`; any other step asks one doubt first and then gives its usual answer.
 */
export function askingOutput(step: Step, input: string, round: number, settled: readonly string[], usual: string): string {
  const topic = input.trim().split('\n')[0]?.slice(0, 80) || 'the task'
  /** As the model writes it: `when` is an object of earlier ids to option indexes, which the parser turns into conditions. */
  const block = (questions: Array<Omit<StepQuestion, 'when'> & { when?: Record<string, number[]> }>): string => `${FENCE}questions\n${JSON.stringify(questions, null, 2)}\n${FENCE}`
  const settledText = settled.length > 0 ? `**Settled so far**\n\n${settled.map((line) => `- ${line}`).join('\n')}\n\n` : ''
  if (/grill|interview/i.test(`${step.id} ${step.title}`)) {
    if (round === 0)
      return `${settledText}I read the project context, so I will only ask what it cannot tell me about **${topic}**.\n\n${block([
        // The suggestion is written second on purpose: the app moves it to the top, and the "when" indexes below follow the options as written here.
        { id: 'persist', question: 'Where should the tasks be stored between visits?', options: ['In localStorage, in this browser only', 'In a small JSON file on a server', 'Nowhere: a reload starts empty'], recommended: 1 },
        { id: 'quota', question: 'What should happen when localStorage is full?', options: ['Tell the person and keep working in memory', 'Drop the oldest finished tasks', 'Stop saving silently'], recommended: 0, when: { persist: [0] } },
        { id: 'server', question: 'Which kind of server should hold the JSON file?', options: ['A tiny Node server in this repository', 'An existing backend the team already runs'], recommended: 0, when: { persist: [1] } },
        { id: 'filter', question: 'Should the selected filter (All / Active / Done) survive a reload?', options: ['Yes, remember it with the tasks', 'No, always start on All', 'Keep it in the URL so it can be shared'], recommended: 1 },
        { id: 'counter', question: 'What does the “items left” counter count?', options: ['Only tasks that are not done', 'Every task in the list', 'Only the tasks the current filter shows'], recommended: 0 }
      ])}`
    if (round === 1)
      return `${settledText}One decision depends on those answers.\n\n${block([
        { id: 'empty', question: 'What should the list show when the current filter matches nothing?', options: ['A short message such as “Nothing here yet”', 'An empty list, with no message', 'Switch back to All automatically'], recommended: 0 }
      ])}`
    return `${settledText}NO MORE QUESTIONS`
  }
  if (round === 0)
    return `Before I go on, one thing I cannot read from the project.\n\n${block([
      { id: 'scope', question: `How far should ${topic} go for now?`, options: ['The smallest version that works', 'Include the edge cases we know about', 'Also prepare it for the next feature'], recommended: 0 }
    ])}`
  return `${settledText}${usual}`
}

/** The pretend result of running a shell command. */
export function commandResult(command: string, input: string, iteration: number | undefined): { text: string; code: number } {
  const header = ''
  if (/fail/i.test(command)) {
    return { code: 1, text: `${header}Running checks...\nError: step "fail" always fails in the mock.\n` }
  }
  if (/\btest\b|vitest|jest/.test(command)) {
    const failing = iteration !== undefined ? iteration === 1 : /failing tests/i.test(input)
    if (failing) {
      return {
        code: 1,
        text: `${header}\n RUN  v3.0.0 /home/dev/projects/acme-api\n\n ✓ tests/users.test.ts (4)\n ✗ tests/orders.test.ts (6 | 2 failed)\n   × returns 400 for an empty cart\n     AssertionError: expected 500 to be 400\n   × keeps totals in cents\n     AssertionError: expected 10.5 to be 1050\n\n Test Files  1 failed | 1 passed (2)\n      Tests  2 failed | 8 passed (10)\n`
      }
    }
    return { code: 0, text: `${header}\n RUN  v3.0.0 /home/dev/projects/acme-api\n\n ✓ tests/users.test.ts (4)\n ✓ tests/orders.test.ts (6)\n\n Test Files  2 passed (2)\n      Tests  10 passed (10) - all tests passed\n` }
  }
  return { code: 0, text: `${header}ok  (0.4s)\n` }
}

export function extractArtifacts(
  runId: string,
  step: StepRun,
  exists: (file: string) => boolean
): Artifact[] {
  const found: Artifact[] = []
  for (const match of step.output.matchAll(/```([\w+-]*)[^\n]*?\bfile=(\S+)[^\n]*\n([\s\S]*?)```/g)) {
    const file = match[2] ?? ''
    found.push({ runId, path: step.path, file, language: match[1] || 'text', content: match[3] ?? '', exists: exists(file) })
  }
  return found
}

/**
 * A stand-in for TypeSafe's answer (ADR-0066): a probability that depends only on the question and the text, so the same
 * run reads the same twice. The real service is not contacted from the mock; the "ask a person" gate is not simulated either,
 * so an answer in between is treated as a no here.
 */
export function mockJudged(question: string, text: string): { probability: number; outcome: 'yes' | 'no' | 'unsure' } {
  let hash = 7
  for (const c of `${question}\n${text}`) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
  const probability = Math.round((hash % 101)) / 100
  return { probability, outcome: judgeOutcome(probability, DEFAULT_YES_ABOVE, DEFAULT_NO_BELOW) }
}

export function snippetAround(text: string, words: string[], radius = 70): string {
  const lower = text.toLowerCase()
  const index = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0))
  const start = Math.max(0, (Number.isFinite(index) ? index : 0) - radius)
  const end = Math.min(text.length, start + radius * 2 + (words[0]?.length ?? 0))
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`
}

