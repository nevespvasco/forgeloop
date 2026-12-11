import { Badge, Meter } from '@nevespvasco/dark-ui-kit'
import type { StepRun } from '@shared/domain'
import { contextMap } from '@/lib/contextMap'
import { formatCount } from '@/lib/format'

/** Greys from the biggest part to the smallest, the same ramp for the bar and for the legend dots. */
const SHADES = [85, 62, 45, 32, 22, 14]
const shade = (rank: number): string => `color-mix(in srgb, var(--text) ${SHADES[Math.min(rank, SHADES.length - 1)]}%, transparent)`

/** What filled this step's prompt, as one bar and a legend with the numbers: the biggest part is the first thing to trim. */
export function ContextMap({ step }: { step: StepRun }) {
  const { segments, total, cachedPercent } = contextMap(step.promptParts, step.usage)
  if (segments.length === 0) return null
  return (
    <section className="ctxmap" aria-label="What filled the prompt">
      <Meter
        label="What filled the prompt"
        valueText={segments.map((s) => `${s.label} ${Math.round(s.percent)}%`).join(', ')}
        segments={segments.map((s, i) => ({ id: s.source, label: s.label, value: s.percent, color: shade(i) }))}
        max={100}
      />
      <ul className="ctxmap__legend">
        {segments.map((s, i) => (
          <li key={s.source}>
            <Badge variant="neutral">
              <span className="ctxmap__key" style={{ background: shade(i) }} aria-hidden="true" />
              {s.label}
              <span className="faint">~{formatCount(s.tokens)}</span>
            </Badge>
          </li>
        ))}
      </ul>
      <p className="faint ctxmap__total">
        About {formatCount(total)} tokens in the prompt{cachedPercent !== undefined ? `, ${Math.round(cachedPercent)}% of the input read from the provider's cache` : ''}.
      </p>
    </section>
  )
}
