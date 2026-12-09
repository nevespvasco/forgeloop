import type { StepKind } from '@shared/domain'
import { KIND_ICON } from '@/lib/kindIcons'
import { Icon } from './Icon'

/**
 * The icon of a kind of step, with a small motion of its own: the plan writes its lines, the sparkles twinkle, the eye
 * blinks, the phone wobbles… It plays while `live` is set (a step that is running) and, in the editor, while its card is
 * hovered. Decoration only: the step's name carries the meaning, so the glyph is hidden from assistive technology, and
 * reduced motion keeps it still.
 */
export function KindGlyph({ kind, size = 14, live = false }: { kind: StepKind; size?: number; live?: boolean }) {
  return (
    <span className="kind-glyph" data-anim={kind} data-live={live || undefined} aria-hidden="true">
      <Icon name={KIND_ICON[kind]} size={size} />
    </span>
  )
}
