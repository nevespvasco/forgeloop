import type { StepRun } from '@shared/domain'
import { contextMap } from '@/lib/contextMap'
import { formatCount } from '@/lib/format'

/** What filled this step's prompt, as one bar and a legend with the numbers: the biggest part is the first thing to trim. */
export function ContextMap({ step }: { step: StepRun }) {
  const { segments, total, cachedPercent } = contextMap(step.promptParts, step.usage)
  if (segments.length === 0) return null
  return (
    <section className="ctxmap" aria-label="What filled the prompt">
      <div className="ctxmap__bar" role="img" aria-label={segments.map((s) => `${s.label} ${Math.round(s.percent)}%`).join(', ')}>
        {segments.map((s, i) => (
          <span key={s.source} className="ctxmap__seg" data-rank={Math.min(i, 5)} style={{ width: `${s.percent}%` }} />
        ))}
      </div>
      <ul className="ctxmap__legend">
        {segments.map((s, i) => (
          <li key={s.source}>
            <span className="ctxmap__key" data-rank={Math.min(i, 5)} aria-hidden="true" />
            <span>{s.label}</span>
            <span className="faint">~{formatCount(s.tokens)}</span>
          </li>
        ))}
      </ul>
      <p className="faint ctxmap__total">
        About {formatCount(total)} tokens in the prompt{cachedPercent !== undefined ? `, ${Math.round(cachedPercent)}% of the input read from the provider's cache` : ''}.
      </p>
    </section>
  )
}
