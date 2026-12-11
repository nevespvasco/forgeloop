import { useMemo, useState } from 'react'
import { DiffView as KitDiffView, type DiffRow as KitRow } from '@nevespvasco/dark-ui-kit'
import type { DiffRow, DiffStats } from '@/lib/diff'
import { pluralize } from '@/lib/format'

interface Props {
  rows: readonly DiffRow[]
  stats: DiffStats
  label: string
}

/**
 * Unified line diff with old/new line numbers; long unchanged stretches are folded and can be expanded. It is as tall as 70%
 * of the window (18rem at least), not the kit's fixed 18rem, so a big screen shows more of it; a very long diff scrolls inside.
 */
export function DiffView({ rows, stats, label }: Props) {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set())
  // Each entry remembers the index of the source row, so a fold that was opened turns into the lines it hid.
  const flat = useMemo(() => {
    const out: Array<KitRow & { source: number }> = []
    rows.forEach((row, index) => {
      if (row.kind === 'gap' && !expanded.has(index)) {
        out.push({ kind: 'gap', text: `⋯ ${pluralize(row.hidden.length, 'unchanged line')} · show`, source: index })
        return
      }
      for (const op of row.kind === 'gap' ? row.hidden : [row.op]) {
        out.push({
          kind: op.type === 'add' ? 'add' : op.type === 'del' ? 'del' : 'ctx',
          ...(op.oldLine !== undefined ? { oldLine: op.oldLine } : {}),
          ...(op.newLine !== undefined ? { newLine: op.newLine } : {}),
          text: op.text || ' ',
          source: index
        })
      }
    })
    return out
  }, [rows, expanded])
  return (
    <KitDiffView
      label={label}
      maxHeight="max(18rem, 70vh)"
      rows={flat}
      stats={{ added: stats.added, removed: stats.removed }}
      onGapExpand={(i) => setExpanded((current) => new Set(current).add(flat[i]?.source ?? -1))}
    />
  )
}
