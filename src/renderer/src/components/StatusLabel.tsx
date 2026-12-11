import type { ReactNode } from 'react'
import type { StepKind } from '@shared/domain'
import { Icon, type IconName } from './Icon'
import { KindGlyph } from './KindGlyph'
import type { Tone } from './Badge'

/** A state in words, with an icon and a colour, without the pill: "Saved", "Unsaved changes", "Never run". Colour is never the only signal. */
export function StatusLabel({ tone = 'neutral', icon, children, className }: { tone?: Tone; icon?: IconName; children: ReactNode; className?: string }) {
  return (
    <span className={`status-label status-label--${tone}${className ? ` ${className}` : ''}`}>
      {icon ? <Icon name={icon} size={12} /> : null}
      {children}
    </span>
  )
}

/** A coloured dot: running, ready, off. Decoration unless it has a `label`, which names it for screen readers. */
export function StatusDot({ tone = 'neutral', live, label }: { tone?: Tone; live?: boolean; label?: string }) {
  return <span className={`status-dot status-dot--${tone}`} data-live={live || undefined} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />
}

/** The kind of a step: its glyph and its name, in one tag. */
export function KindBadge({ kind, label, live }: { kind: StepKind; label: string; live?: boolean }) {
  return (
    <span className="kind-badge" data-kind={kind}>
      <KindGlyph kind={kind} size={12} live={live} />
      {label}
    </span>
  )
}
