import { useEffect, useMemo, useState } from 'react'
import type { Factory, FactoryTemplate } from '@shared/domain'
import { SKILL_SOURCE_LABEL, suggestSkills } from '@shared/skills-helpers'
import { projectTemplatesFirst, projectsForTemplate } from '@shared/project-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Menu } from '@/components/Menu'
import { Field, Select } from '@/components/Fields'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { SearchInput } from '@/components/SearchInput'
import { Skeleton, SkeletonCards } from '@/components/Skeleton'
import { openFactory } from '@/features/factories/newFactory'
import { askFactoryIdentity } from '@/state/identity'
import { useSkillListing } from '@/features/skills/useSkillListing'
import { navigate } from '@/lib/router'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { filterByWords } from '@/lib/listFilter'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { countAllSteps } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { useTree } from '@/state/tree'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { CATEGORY_LABEL, CATEGORY_ORDER } from './categories'
import { TemplateDetailsDialog } from './TemplateDetailsDialog'
import { templateSkillHints, withSkills, type TemplateSkillHint } from '@/lib/templateSkills'
import './templates.css'

/**
 * "Use a skill if one is available": nothing is chosen until the user ticks the box, and the match is shown
 * (and can be changed or cleared) before anything is created. Project skills are not visible yet because the
 * factory has no project folder; they can be added per step afterwards.
 */
function SkillHint({ hint, group, selected, onSelect }: { hint: TemplateSkillHint; group: string; selected: string | undefined; onSelect(name: string | undefined): void }) {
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
              <input type="radio" name={`hint-${group}-${hint.stepIds.join('-')}`} checked={selected === m.name} onChange={() => onSelect(m.name)} />
              <span className="skill-row__text">
                <span className="skill-row__name">{m.name} <span className="muted">· {SKILL_SOURCE_LABEL[m.source]}{m.trusted ? '' : ' · needs review before it is used'}</span></span>
                <span className="skill-row__desc">{m.description}</span>
              </span>
            </label>
          ))}
          <label className="skill-row__main">
            <input type="radio" name={`hint-${group}-${hint.stepIds.join('-')}`} checked={selected === undefined} onChange={() => onSelect(undefined)} />
            <span className="skill-row__text"><span className="skill-row__name">None</span></span>
          </label>
        </fieldset>
      )}
    </div>
  )
}

function TemplateCard({ template, projectId, onChanged }: { template: FactoryTemplate; projectId: string; onChanged(): void }) {
  const projects = useCatalog((s) => s.projects.data)
  const suggestedFor = projectsForTemplate(projects, template.id)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [wantSkill, setWantSkill] = useState(false)
  const [chosen, setChosen] = useState<Record<number, string | undefined>>({})
  const hints = templateSkillHints(template)
  const use = async (): Promise<void> => {
    setBusy(true)
    try {
      // The name and description are asked now, when the factory is created (ADR-0046).
      const identity = await askFactoryIdentity({ name: template.name, description: template.description }, { projectId })
      if (!identity) {
        setBusy(false)
        return
      }
      let factory: Factory = await api.factories.createFromTemplate(template.id, identity.name, projectId)
      if (identity.description !== factory.description) factory = await api.factories.save({ ...factory, description: identity.description })
      if (wantSkill && Object.values(chosen).some(Boolean)) factory = await api.factories.save({ ...factory, steps: withSkills(factory.steps, hints, chosen) })
      toast.success('Factory created', factory.name)
      // The project settles the folder, so the next thing to do is write the task.
      openFactory(factory, 'task')
    } catch (error) {
      toast.error('Could not create the factory', errorMessage(error))
      setBusy(false)
    }
  }
  const restore = async (): Promise<void> => {
    const ok = await confirm({
      title: `Restore the original “${template.name}”?`,
      message: 'Your edited version is deleted and the built-in template comes back. Factories already made from it are not affected.',
      confirmLabel: 'Restore original',
      danger: true
    })
    if (!ok || !template.replaces) return
    try {
      await api.templates.restoreShipped(template.replaces)
      toast.success('Original restored', template.name)
      onChanged()
    } catch (error) {
      toast.error('Could not restore the original', errorMessage(error))
    }
  }
  const remove = async (): Promise<void> => {
    const ok = await confirm({
      title: `Delete template “${template.name}”?`,
      message: 'Factories already created from it are not affected.',
      confirmLabel: 'Delete template',
      danger: true
    })
    if (!ok) return
    try {
      await api.templates.delete(template.id)
      toast.success('Template deleted', template.name)
      onChanged()
    } catch (error) {
      toast.error('Could not delete the template', errorMessage(error))
    }
  }
  return (
    <li className="card template-card">
      <div className="template-card__head">
        <h3 className="template-card__title">{template.name}</h3>
        <Menu
          iconOnly
          size="sm"
          align="end"
          label={`Actions for template ${template.name}`}
          items={[
            { id: 'edit', label: 'Edit template…', icon: 'edit', onSelect: () => navigate({ page: 'templates', id: template.id }) },
            ...(template.custom ? [{ id: 'details', label: 'Rename or recategorise…', icon: 'edit' as const, onSelect: () => setEditing(true) }] : []),
            ...(template.replaces ? [{ id: 'restore', label: 'Restore original', icon: 'refresh' as const, separated: true, onSelect: () => void restore() }] : []),
            ...(template.custom ? [{ id: 'delete', label: 'Delete…', icon: 'trash' as const, danger: true, separated: true, onSelect: () => void remove() }] : [])
          ]}
        />
      </div>
      <p className="template-card__description">{template.description || <span className="faint">No description</span>}</p>
      {template.replaces ? <p className="faint">Your edited version of a built-in template</p> : null}
      {suggestedFor.length > 0 ? <p className="faint template-card__projects">Suggested for {suggestedFor.map((p) => p.name).join(', ')}</p> : null}
      {template.custom ? (
        <TemplateDetailsDialog
          open={editing}
          title="Edit template"
          description="Only the card changes. Factories already made from this template are not touched."
          confirmLabel="Save"
          initial={{ name: template.name, description: template.description, category: template.category }}
          onSubmit={async (details) => {
            await api.templates.update(template.id, details)
            onChanged()
          }}
          onClose={() => setEditing(false)}
        />
      ) : null}
      <ol className="template-card__outline">
        {template.outline.map((line) => <li key={line}>{line}</li>)}
      </ol>
      {hints.length > 0 ? (
        <div className="template-card__skill">
          <label className="skill-row__main">
            <input type="checkbox" checked={wantSkill} onChange={(e) => setWantSkill(e.target.checked)} />
            <span className="skill-row__text"><span className="skill-row__name">{hints.length === 1 ? hints[0]?.label : 'Use skills if they are available'}</span></span>
          </label>
          {wantSkill
            ? hints.map((hint, i) => (
                <div key={i}>
                  {hints.length > 1 ? <p className="field__label">{hint.label}</p> : null}
                  <SkillHint hint={hint} group={`${template.id}-${i}`} selected={chosen[i]} onSelect={(name) => setChosen((c) => ({ ...c, [i]: name }))} />
                </div>
              ))
            : null}
        </div>
      ) : null}
      <div className="template-card__footer">
        <span className="faint">{pluralize(countAllSteps(template.steps), 'step')}</span>
        <span className="spacer" />
        <Button size="sm" loading={busy} disabled={!projectId} data-nav-item onClick={() => void use()} aria-label={`Use template ${template.name}`}>
          Use template
        </Button>
      </div>
    </li>
  )
}

export function TemplatesPage() {
  useDocumentTitle('Templates · Forgeloop')
  const { data, error, loading, reload } = useAsync(() => api.templates.list(), [])
  const allProjects = useCatalog((s) => s.projects.data)
  const projects = useMemo(() => allProjects.filter((p) => p.archivedAt === undefined), [allProjects])
  // From the sidebar's "New from template…" on a project: open with that project chosen.
  const [projectId, setProjectId] = useState(() => {
    const wanted = useTree.getState().templatesProjectId
    if (wanted) useTree.getState().setTemplatesProject(null)
    return wanted ?? projects[0]?.id ?? ''
  })
  const projectsState = useCatalog((s) => s.projects.state)
  // Projects may arrive after the page opened: pick the first one then, so "Use template" is not stuck disabled.
  useEffect(() => {
    if (projectId === '' && projects[0]) setProjectId(projects[0].id)
  }, [projectId, projects])
  const project = projects.find((p) => p.id === projectId)
  // With a project chosen, its templates come first (in its own order) and are not repeated below.
  const [query, setQuery] = useState('')
  const filtering = query.trim() !== ''
  const visible = useMemo(() => filterByWords(data ?? [], query, (t) => `${t.name} ${t.description ?? ''}`), [data, query])
  const ordered = projectTemplatesFirst(visible, project)
  const forProject = project ? ordered.filter((t) => project.templateIds.includes(t.id)) : []
  const rest = ordered.filter((t) => !forProject.includes(t))
  const mine = rest.filter((t) => t.custom)
  const shipped = rest.filter((t) => !t.custom)

  return (
    <div className="page">
      <PageHeader title="Templates" subtitle="Ready-made workflows. Using one creates your own editable copy." />
      <div className="page__inner">
        {projects.length === 0 && projectsState !== 'ready' && projectsState !== 'error' ? (
          <Skeleton width="18rem" height={32} />
        ) : projects.length === 0 ? (
          <p className="muted" role="status">Add a project first (Projects page): every factory belongs to one.</p>
        ) : (
          <div className="template-project">
            <Field label="For project" hint="A factory made here belongs to the project and uses its folder and settings. The project's own templates come first; every template works in every project.">
              {(id) => (
                <Select id={id} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        )}
        {error ? (
          <ErrorState title="Could not load templates" message={error} onRetry={reload} />
        ) : loading && !data ? (
          <SkeletonCards label="Loading templates" />
        ) : !data || data.length === 0 ? (
          <EmptyState icon="grid" title="No templates available" description="Build a factory from scratch instead." />
        ) : (
          <>
            <div className="toolbar">
              <SearchInput aria-label="Search templates" placeholder="Search templates" value={query} onChange={setQuery} hotkey data-search-input />
              <span className="muted" aria-live="polite">{filtering ? `${visible.length} of ${pluralize(data.length, 'template')}` : pluralize(data.length, 'template')}</span>
            </div>
            {filtering && visible.length === 0 ? (
              <EmptyState compact icon="search" title="No matching templates" description={`Nothing matches “${query.trim()}”.`}>
                <Button onClick={() => setQuery('')}>Clear search</Button>
              </EmptyState>
            ) : null}
            {project && !(filtering && forProject.length === 0) ? (
              <section className="template-group" aria-labelledby="tpl-project">
                <h2 id="tpl-project" className="section-title">For {project.name}</h2>
                {forProject.length === 0 ? (
                  <p className="muted">
                    No templates are linked to this project yet. <a href={`#/projects/${encodeURIComponent(project.id)}`}>Choose some on the project</a>, or use any template below.
                  </p>
                ) : (
                  <ul className="card-grid">{forProject.map((t) => <TemplateCard key={t.id} template={t} projectId={projectId} onChanged={reload} />)}</ul>
                )}
              </section>
            ) : null}
            {filtering && mine.length === 0 ? null : (
            <section className="template-group" aria-labelledby="tpl-mine">
              <h2 id="tpl-mine" className="section-title">Your templates</h2>
              {mine.length === 0 ? (
                <p className="muted">
                  Nothing saved yet. Open a factory&rsquo;s actions menu and choose <strong>Save as template…</strong> to reuse its steps later.
                </p>
              ) : (
                <ul className="card-grid">{mine.map((t) => <TemplateCard key={t.id} template={t} projectId={projectId} onChanged={reload} />)}</ul>
              )}
            </section>
            )}
            {CATEGORY_ORDER.map((category) => {
              const items = shipped.filter((t) => t.category === category)
              if (items.length === 0) return null
              return (
                <section key={category} className="template-group" aria-labelledby={`tpl-${category}`}>
                  <h2 id={`tpl-${category}`} className="section-title">{CATEGORY_LABEL[category]}</h2>
                  <ul className="card-grid">{items.map((t) => <TemplateCard key={t.id} template={t} projectId={projectId} onChanged={reload} />)}</ul>
                </section>
              )
            })}
          </>
        )}
      </div>
    </div>
  )
}
