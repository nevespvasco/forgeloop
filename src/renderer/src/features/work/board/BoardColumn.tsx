import { ScrollArea } from '@nevespvasco/dark-ui-kit'
import type { RunSummary } from '@shared/domain'
import { Badge } from '@/components/Badge'
import { Card } from '@/components/Card'
import type { BoardColumn as Column } from '@/lib/board'
import { navigate } from '@/lib/router'
import { RunCard } from './RunCard'

/** One state of the board (needs you, running, failed, done): a titled card holding its runs. */
export function BoardColumn({ column, projectOf }: { column: Column; projectOf?: ((run: RunSummary) => string | undefined) | undefined }) {
  return (
    <Card as="section" className={`board__column board__column--${column.id}${column.total > 0 ? ' has-items' : ''}`} aria-labelledby={`board-${column.id}`}>
      <h2 id={`board-${column.id}`} className="board__title">
        {column.title} <Badge tone="neutral">{column.total}</Badge>
      </h2>
      {column.runs.length === 0 ? (
        <p className="board__empty faint">{column.empty}</p>
      ) : (
        <ScrollArea maxHeight="min(32rem, 60vh)" fade>
          <ul className="board__cards">{column.runs.map((run) => <RunCard key={run.id} run={run} project={projectOf?.(run)} />)}</ul>
        </ScrollArea>
      )}
      {column.total > column.runs.length ? (
        <p className="board__more faint">Showing the latest {column.runs.length} of {column.total}. <button type="button" className="link-button" onClick={() => navigate({ page: 'history' })}>See all in History</button></p>
      ) : null}
    </Card>
  )
}
