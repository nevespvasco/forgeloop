import { useMemo, useState } from 'react'
import { SearchField } from 'aifactory-ui'
import type { Factory, Project } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { FactoryCard, useLastRuns, useSchedules } from '@/features/factories/list/FactoryCard'
import { factoryState } from '@/lib/factoryBoard'
import { useAsync } from '@/lib/hooks'
import { filterByWords, LIST_FILTER_THRESHOLD } from '@/lib/listFilter'
import { useBusy } from '@/lib/useBusy'
import { newFactoryFromTemplateInProject, newFactoryInProject } from './projectActions'

/** The factories of one project, and the templates picked for it. */
export function ProjectFactories({ project, factories }: { project: Project; factories: readonly Factory[] }) {
  const lastRuns = useLastRuns()
  const schedules = useSchedules()
  const [query, setQuery] = useState('')
  const start = useBusy()
  const { data: templates } = useAsync(() => api.templates.list(), [])
  const suggested = (templates ?? []).filter((t) => project.templateIds.includes(t.id))
  const long = factories.length > LIST_FILTER_THRESHOLD
  const shown = useMemo(() => filterByWords(factories, long ? query : '', (f) => `${f.name} ${f.description ?? ''}`), [factories, long, query])

  return (
    <>
      {long ? (
        <div className="page__bar">
          <SearchField wrapperClassName="project-search" aria-label="Search factories in this project" placeholder="Search factories" value={query} onValueChange={setQuery} data-search-input />
        </div>
      ) : null}
      <div className="page__body page__body--flush">
        {factories.length === 0 ? (
          <EmptyState icon="layers" title="No factories in this project yet" description="A factory is a set of AI steps you can run again and again.">
            <Button icon="plus" variant="primary" onClick={() => newFactoryInProject(project)}>New factory</Button>
          </EmptyState>
        ) : shown.length === 0 ? (
          <EmptyState compact icon="search" title="No matching factories" description={`Nothing matches “${query.trim()}”.`}>
            <Button onClick={() => setQuery('')}>Clear search</Button>
          </EmptyState>
        ) : (
          <Rows label="Factories in this project">
            {shown.map((factory) => {
              const lastRun = lastRuns?.get(factory.id)
              return <FactoryCard key={factory.id} factory={factory} state={factoryState(factory, lastRun)} lastRun={lastRun} runsKnown={lastRuns !== undefined} schedule={schedules.get(factory.id)} showProject={false} />
            })}
          </Rows>
        )}
        {suggested.length > 0 ? (
          <section aria-label="Start from a template">
            <RowsHeading count={suggested.length}>Start from a template</RowsHeading>
            <Rows label="Start from a template">
              {suggested.map((t) => (
                <Row
                  key={t.id}
                  icon={<Icon name="grid" size={16} />}
                  title={t.name}
                  sub={t.description}
                  end={start.busy === t.id ? 'Opening…' : 'Use template'}
                  onSelect={() => { if (!start.busy) void start.run(t.id, () => newFactoryFromTemplateInProject(t.id, project)) }}
                />
              ))}
            </Rows>
          </section>
        ) : null}
      </div>
    </>
  )
}
