export interface WaitingDecision {
  key: string
  factoryName: string
  stepTitle: string
  /** What it asks of the person, in words (`gateLabel`). */
  asks: string
  since: number
}

export interface KitDecisionItem {
  id: string
  question: string
  detail: string
  options: { id: 'answer' | 'open'; label: string; recommended?: boolean }[]
}

/** How long something has waited, short: `3m`, `2h`, `1d`. */
export function waitedFor(since: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - since) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

/**
 * What waits on a person, as the kit's decision list takes it: the factory and step are the question, what it asks and for how
 * long the line under it, and two answers: answer it right there (the suggested one) or open the run.
 */
export function toInboxDecisions(decisions: readonly WaitingDecision[], now: number): KitDecisionItem[] {
  return decisions.map((d) => ({
    id: d.key,
    question: `${d.factoryName}: ${d.stepTitle}`,
    detail: `${d.asks} · waiting ${waitedFor(d.since, now)}`,
    options: [{ id: 'answer', label: 'Answer here', recommended: true }, { id: 'open', label: 'Open run' }]
  }))
}
