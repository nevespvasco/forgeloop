import { useState } from 'react'
import type { FactoryTemplate } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonCards } from '@/components/Skeleton'
import { openFactory } from '@/features/factories/newFactory'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { countLeafSteps } from '@/lib/steps'
import { toast } from '@/state/toasts'
import './templates.css'

const CATEGORY_LABEL: Record<FactoryTemplate['category'], string> = {
  build: 'Build',
  fix: 'Fix',
  quality: 'Quality',
  docs: 'Docs'
}
const CATEGORY_ORDER: FactoryTemplate['category'][] = ['build', 'fix', 'quality', 'docs']

function TemplateCard({ template }: { template: FactoryTemplate }) {
  const [busy, setBusy] = useState(false)
  const use = async (): Promise<void> => {
    setBusy(true)
    try {
      const factory = await api.factories.createFromTemplate(template.id)
      toast.success('Factory created', factory.name)
      openFactory(factory)
    } catch (error) {
      toast.error('Could not create the factory', errorMessage(error))
      setBusy(false)
    }
  }
  return (
    <li className="card template-card">
      <h3 className="template-card__title">{template.name}</h3>
      <p className="template-card__description">{template.description}</p>
      <ol className="template-card__outline">
        {template.outline.map((line) => <li key={line}>{line}</li>)}
      </ol>
      <div className="template-card__footer">
        <span className="faint">{pluralize(countLeafSteps(template.steps), 'step')}</span>
        <span className="spacer" />
        <Button size="sm" loading={busy} data-nav-item onClick={() => void use()} aria-label={`Use template ${template.name}`}>
          Use template
        </Button>
      </div>
    </li>
  )
}

export function TemplatesPage() {
  useDocumentTitle('Templates · AI Factory')
  const { data, error, loading, reload } = useAsync(() => api.templates.list(), [])

  return (
    <div className="page">
      <PageHeader title="Templates" subtitle="Ready-made workflows. Using one creates your own editable copy." />
      <div className="page__inner">
        {error ? (
          <ErrorState title="Could not load templates" message={error} onRetry={reload} />
        ) : loading && !data ? (
          <SkeletonCards label="Loading templates" />
        ) : !data || data.length === 0 ? (
          <EmptyState icon="grid" title="No templates available" description="Build a factory from scratch instead." />
        ) : (
          CATEGORY_ORDER.map((category) => {
            const items = data.filter((t) => t.category === category)
            if (items.length === 0) return null
            return (
              <section key={category} className="template-group" aria-labelledby={`tpl-${category}`}>
                <h2 id={`tpl-${category}`} className="section-title">{CATEGORY_LABEL[category]}</h2>
                <ul className="card-grid">{items.map((t) => <TemplateCard key={t.id} template={t} />)}</ul>
              </section>
            )
          })
        )}
      </div>
    </div>
  )
}
