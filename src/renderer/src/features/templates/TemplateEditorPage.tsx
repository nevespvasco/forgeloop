import { useEffect, useState } from 'react'
import type { FactoryTemplate, TemplateCategory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Select } from '@/components/Fields'
import { Link } from '@/components/Link'
import { MetaRow } from '@/components/MetaRow'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tabs, tabPanelProps } from '@/components/Tabs'
import { FactorySkills } from '@/features/factories/FactorySkills'
import { ModelSectionBody, StepsSectionBody } from '@/features/factories/FactorySections'
import { PatternList } from '@/features/factories/PatternList'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { CATEGORY_LABEL, CATEGORY_ORDER } from './categories'
import { TemplateDetailsDialog } from './TemplateDetailsDialog'
import { editedFrom } from './templateDraft'
import { useTemplateDraft } from './useTemplateDraft'
import './templates.css'

type Tab = 'details' | 'model' | 'steps' | 'skills' | 'files'
const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'details', label: 'Details' },
  { id: 'model', label: 'Model strategy' },
  { id: 'steps', label: 'Steps' },
  { id: 'skills', label: 'Skills' },
  { id: 'files', label: 'Files' }
]

/**
 * Edit a template: everything a factory sets up except what a template never keeps (project folder, task, schedule, trust).
 * Saving asks which: update this template (a shipped one becomes your copy), or save a new one (ADR-0045).
 */
export function TemplateEditorPage({ id }: { id: string }) {
  const { data, error, loading, reload } = useAsync(() => api.templates.list(), [id])
  const template = data?.find((t) => t.id === id)
  useDocumentTitle(template ? `Edit ${template.name} · Forgeloop` : 'Edit template · Forgeloop')

  if (error) return <div className="page"><div className="page__inner"><ErrorState title="Could not load the template" message={error} onRetry={reload} /></div></div>
  if (loading && !data) return <div className="page"><div className="page__inner"><SkeletonBlock rows={6} label="Loading template" /></div></div>
  if (!template || !data) {
    return (
      <div className="page">
        <div className="page__inner">
          <EmptyState icon="grid" title="Template not found" description="It may have been deleted, or replaced by your edited copy.">
            <Button variant="primary" onClick={() => navigate({ page: 'templates' })}>Back to templates</Button>
          </EmptyState>
        </div>
      </div>
    )
  }
  return <Editor template={template} all={data} />
}

function Editor({ template, all }: { template: FactoryTemplate; all: readonly FactoryTemplate[] }) {
  const draft = useTemplateDraft(template)
  const { factory, update, dirty } = draft
  const [tab, setTab] = useState<Tab>('details')
  const [category, setCategory] = useState<TemplateCategory>(template.category)
  const [copying, setCopying] = useState(false)
  const [busy, setBusy] = useState(false)
  const shipped = !template.custom
  const from = editedFrom(template, all)

  // Closing the window with unsaved edits asks first.
  useEffect(() => {
    if (!dirty && category === template.category) return
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, category, template.category])

  if (!factory) return null
  const changed = dirty || category !== template.category

  const back = async (): Promise<void> => {
    if (changed) {
      const ok = await confirm({ title: 'Discard your changes?', message: 'This template has edits you have not saved.', confirmLabel: 'Discard', danger: true })
      if (!ok) return
    }
    navigate({ page: 'templates' })
  }

  const update_ = async (): Promise<void> => {
    setBusy(true)
    try {
      const saved = await api.templates.saveFromShape(factory, { mode: 'update', id: template.id }, { name: factory.name.trim() || template.name, description: factory.description, category })
      toast.success(shipped ? 'Saved as your template' : 'Template updated', shipped ? `${saved.name} replaces the built-in one. You can restore the original.` : saved.name)
      navigate({ page: 'templates' })
    } catch (e) {
      toast.error('Could not save the template', errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow={
          <nav className="template-crumbs" aria-label="Breadcrumb">
            <Link to={{ page: 'templates' }} onClick={(e) => { if (changed) { e.preventDefault(); void back() } }}>Templates</Link>
          </nav>
        }
        title={`Edit template`}
        subtitle={
          from
            ? `Your edited version of “${from}”. Update it, or save a separate copy.`
            : shipped
              ? 'A built-in template. Update saves your own version that replaces it in the gallery; Save as new keeps both.'
              : 'Change anything below, then update this template or save a copy.'
        }
        actions={
          <>
            <Button variant={changed ? 'danger' : 'secondary'} onClick={() => void back()}>{changed ? 'Discard' : 'Close'}</Button>
            <Button icon="copy" onClick={() => setCopying(true)}>Save as new template…</Button>
            <Button variant="primary" loading={busy} disabled={!changed} onClick={() => void update_()}>
              {shipped ? 'Save as my version' : 'Update template'}
            </Button>
          </>
        }
      />
      <div className="page__inner template-editor">
        <Tabs<Tab> label="Template sections" idPrefix="tpl-edit" value={tab} onChange={setTab} tabs={TABS} />
        <div className="stack" {...tabPanelProps('tpl-edit', tab)}>
          {tab === 'details' ? (
            <Card aria-labelledby="tpl-edit-details">
              <CardHeader id="tpl-edit-details" title="Details" />
              <Field label="Name">
                {(fid) => <input id={fid} className="input" value={factory.name} maxLength={80} onChange={(e) => update((f) => ({ ...f, name: e.target.value }))} />}
              </Field>
              <Field label="Description">
                {(fid) => <textarea id={fid} className="input" rows={2} value={factory.description} onChange={(e) => update((f) => ({ ...f, description: e.target.value }))} />}
              </Field>
              <Field label="Category">
                {(fid) => (
                  <Select id={fid} value={category} onChange={(e) => setCategory(e.target.value as TemplateCategory)}>
                    {CATEGORY_ORDER.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                  </Select>
                )}
              </Field>
              <Field label="Hint in the task box" hint="Shown as the placeholder where the task is written.">
                {(fid) => <input id={fid} className="input" value={factory.inputHint} onChange={(e) => update((f) => ({ ...f, inputHint: e.target.value }))} />}
              </Field>
              <MetaRow tone="muted" items={['A template never keeps a project folder, a task, a schedule, a budget or command trust: factories made from it start without them.']} />
            </Card>
          ) : null}
          {tab === 'model' ? <ModelSectionBody draft={draft} /> : null}
          {tab === 'steps' ? <StepsSectionBody draft={draft} /> : null}
          {tab === 'skills' ? <FactorySkills draft={draft} /> : null}
          {tab === 'files' ? (
            <Card aria-labelledby="tpl-edit-files">
              <CardHeader id="tpl-edit-files" title="Files the model sees" tip="Which files a factory made from this template sends to the model, once it has a project folder." />
              <PatternList label="Include" patterns={factory.context.include} placeholder="src, README.md" multi onChange={(include) => update((f) => ({ ...f, context: { ...f.context, include } }))} />
              <PatternList label="Leave out" patterns={factory.context.exclude} placeholder="**/*.test.ts" multi onChange={(exclude) => update((f) => ({ ...f, context: { ...f.context, exclude } }))} />
              <Field label="Size limit (bytes)" hint={`Currently ${formatBytes(factory.context.maxBytes)}. Larger limits cost more tokens.`}>
                {(fid) => <NumberField id={fid} value={factory.context.maxBytes} min={1024} max={2_000_000} step={1024} onCommit={(maxBytes) => update((f) => ({ ...f, context: { ...f.context, maxBytes } }))} />}
              </Field>
            </Card>
          ) : null}
        </div>
      </div>
      <TemplateDetailsDialog
        open={copying}
        title="Save as a new template"
        description="Keeps this template as it is and adds a new one with your edits."
        confirmLabel="Save new template"
        initial={{ name: `${factory.name} (copy)`, description: factory.description, category }}
        onSubmit={async (details) => {
          await api.templates.saveFromShape(factory, { mode: 'copy' }, details)
          toast.success('Template saved', details.name)
          navigate({ page: 'templates' })
        }}
        onClose={() => setCopying(false)}
      />
    </div>
  )
}
