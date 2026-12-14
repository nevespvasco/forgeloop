/**
 * Tasks that ask only for a concept or a design. The agent writes a long document for them, and the reviewers meant for code (ui,
 * design, performance) then find something new in it every round. The scheduler asks the person before it starts one.
 * Pure and linear; the text is hostile and is only matched, never put in a prompt or a command.
 */

const MAX_SCAN = 20_000
/** Wording that says the deliverable is an idea, a design or a mock-up and not working code (Portuguese and English). */
const CONCEPT_PATTERNS: readonly RegExp[] = [
  /\bapenas\s+conce[ptc]+tual\b/i,
  /\bapenas\s+te[óo]ric[oa]s?\b/i,
  /\bapenas\s+(?:um\s+)?(?:design|desenho|esbo[cç]o|prot[óo]tipo)\b/i,
  /\bescopo\s*\(\s*(?:apenas\s+)?conce[ptc]+tual\s*\)/i,
  /\b(?:conceptual|conceptual)\s+(?:only|scope)\b/i,
  /\b(?:design|concept|mock-?up|wireframe)s?\s+only\b/i,
  /\bonly\s+(?:a\s+)?(?:concept|design|mock-?up|wireframe)\b/i,
  /\b(?:no|without)\s+(?:code|implementation)\b/i,
  /\bn[ãa]o\s+(?:[ée]\s+)?(?:para\s+)?implementar\b/i
]

/** The label that says the person already decided: the task goes ahead as written. Only compared, never used as text. */
export const SCOPE_CONFIRMED_LABEL = 'autopilot:scope-confirmed'

/** The words that matched (at most 80 characters), or undefined when the task asks for something to be built. */
export function conceptualScope(text: string, labels: readonly string[] = []): string | undefined {
  if (labels.some((l) => l.trim().toLowerCase() === SCOPE_CONFIRMED_LABEL)) return undefined
  const scan = text.slice(0, MAX_SCAN)
  for (const pattern of CONCEPT_PATTERNS) {
    const hit = pattern.exec(scan)
    if (hit) return hit[0].replace(/\s+/g, ' ').slice(0, 80)
  }
  return undefined
}

/** What the blocked task says to the person. Fixed wording around the matched words, which are shown quoted and capped. */
export function scopeQuestion(matched: string): string {
  const quoted = matched.replace(/["\n\r]/g, ' ')
  return `Needs your answer: the task says "${quoted}". Forgeloop would write a design document and review it like code, which tends to loop without end. Edit the task to say what to build, or that a document is the whole deliverable, then press Resume to go ahead.`
}
