import { useEffect, useState } from 'react'
import type { Factory, FactoryTemplate, Step } from '@shared/domain'
import { SKILL_SOURCE_LABEL, suggestSkills } from '@shared/skills'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonCards } from '@/components/Skeleton'
import { openFactory } from '@/features/factories/newFactory'
import { useSkillListing } from '@/features/skills/useSkillListing'
import { navigate } from '@/lib/router'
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

function withSkill(steps: Step[], ids: readonly string[], skill: string): Step[] {
  return steps.map((s) => ({
    ...s,
    ...(ids.includes(s.id) ? { skills: [skill] } : {}),
    ...(s.steps ? { steps: withSkill(s.steps, ids, skill) } : {})
  }))
}

/**
 * "Use a skill if one is available": nothing is chosen until the user ticks the box, and the match is shown
 * (and can be changed or cleared) before anything is created. Project skills are not visible yet because the
 * factory has no project folder; they can be added per step afterwards.
 */
function SkillHint({ hint, selected, onSelect }: { hint: NonNullable<FactoryTemplate['skillHint']>; selected: string | undefined; onSelect(name: string | undefined): void }) {
  const { listing, loading, error, reload } = useSkillListing({})
  const matches = listing ? suggestSkills(listing.skills, hint.keywords, 4) : []
  useEffect(() => {
    if (selected === undefined && matches[0]) onSelect(matches[0].name)
    // Preselect the best match once, when the listing arrives. The user can change it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing])
  return (
    <div className="skill-hint" aria-live="polite">
      {error ? (
        <p className="field__error" role="alert">{error} <Button size="sm" variant="ghost" onClick={reload}>Retry</Button></p>
      ) : loading || !listing ? (
        <p className="muted" role="status">Looking for skills…</p>
      ) : matches.length === 0 ? (
        <p className="muted">
          No matching skill found, so the factory will be created without one.{' '}
          <Button size="sm" variant="ghost" onClick={() => navigate({ page: 'settings', section: 'skills' })}>Import or enable skills</Button>
        </p>
      ) : (
        <fieldset className="skill-picker">
          <legend className="field__label">Skill for the {hint.stepIds.length === 1 ? 'step' : 'steps'} that use it</legend>
          {matches.map((m) => (
            <label key={`${m.source}:${m.name}`} className="skill-row__main">
              <input type="radio" name={`hint-${hint.stepIds.join('-')}`} checked={selected === m.name} onChange={() => onSelect(m.name)} />
              <span className="skill-row__text">
                <span className="skill-row__name">{m.name} <span className="muted">· {SKILL_SOURCE_LABEL[m.source]}{m.trusted ? '' : ' · needs review before it is used'}</span></span>
                <span className="skill-row__desc">{m.description}</span>
              </span>
            </label>
          ))}
          <label className="skill-row__main">
            <input type="radio" name={`hint-${hint.stepIds.join('-')}`} checked={selected === undefined} onChange={() => onSelect(undefined)} />
            <span className="skill-row__text"><span className="skill-row__name">None</span></span>
          </label>
        </fieldset>
      )}
    </div>
  )
}

function TemplateCard({ template }: { template: FactoryTemplate }) {
  const [busy, setBusy] = useState(false)
  const [wantSkill, setWantSkill] = useState(false)
  const [skill, setSkill] = useState<string>()
  const hint = template.skillHint
  const use = async (): Promise<void> => {
    setBusy(true)
    try {
      let factory: Factory = await api.factories.createFromTemplate(template.id)
      if (hint && wantSkill && skill) factory = await api.factories.save({ ...factory, steps: withSkill(factory.steps, hint.stepIds, skill) })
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
      {hint ? (
        <div className="template-card__skill">
          <label className="skill-row__main">
            <input type="checkbox" checked={wantSkill} onChange={(e) => setWantSkill(e.target.checked)} />
            <span className="skill-row__text"><span className="skill-row__name">{hint.label}</span></span>
          </label>
          {wantSkill ? <SkillHint hint={hint} selected={skill} onSelect={setSkill} /> : null}
        </div>
      ) : null}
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
