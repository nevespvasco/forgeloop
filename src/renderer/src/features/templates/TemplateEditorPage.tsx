import { useState } from 'react'
import type { FactoryTemplate, TemplateCategory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Select, TextArea, TextInput } from '@/components/Fields'
import { Link } from '@/components/Link'
import { MoreOptions } from '@/components/MoreOptions'
import { PageHeader } from '@/components/PageHeader'
import { SettingsBlock } from '@/components/SettingsList'
import { SkeletonCards } from '@/components/Skeleton'
import { Tabs, tabPanelProps } from '@/components/Tabs'
import { FactorySkills } from '@/features/factories/skills/SkillsTab'
import { ModelSectionBody } from '@/features/factories/model/ModelTab'
import { StepsSectionBody } from '@/features/factories/steps/StepsTab'
import { PatternList } from '@/features/factories/PatternList'
import { errorMessage } from '@/lib/errors'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { toast } from '@/state/toasts'
import { CATEGORY_LABEL, CATEGORY_ORDER } from './categories'
import { TemplateDetailsDialog } from './TemplateDetailsDialog'
import { editedFrom, onlyCardChanged } from './templateDraft'
import { useLeaveGuard } from '@/lib/useLeaveGuard'
import { useTemplateDraft } from './useTemplateDraft'
import './templates.css'

type Tab = 'details' | 'steps' | 'model' | 'skills'
const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'details', label: 'Details' },
  { id: 'steps', label: 'Steps' },
  { id: 'model', label: 'Models' },
  { id: 'skills', label: 'Skills' }
]

const DEFAULT_KB = 60

/**
 * Edit a template: everything a factory sets up except what a template never keeps (project folder, task, schedule, trust).
 * Saving asks which: update this template (a shipped one becomes your copy), or save a new one (ADR-0045).
 */
export function TemplateEditorPage({ id }: { id: string }) {
  const { data, error, loading, reload } = useAsync(() => api.templates.list(), [id])
  const template = data?.find((t) => t.id === id)
  useDocumentTitle(template ? `Edit ${template.name} · Forgeloop` : 'Edit template · Forgeloop')

  if (error) return <div className="page"><div className="page__inner"><ErrorState title="Could not load the template" message={error} onRetry={reload} /></div></div>
  if (loading && !data) return <div className="page"><div className="page__inner"><SkeletonCards label="Loading template" /></div></div>
  if (!template || !data) {
    return (
      <div className="page">
        <div className="page__inner">
          <ErrorState title="Template not found" message="It may have been deleted, or replaced by your edited copy." onRetry={reload} />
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

  const changed = dirty || category !== template.category
  const letGo = useLeaveGuard('template', changed, { title: 'Discard your changes?', message: 'This template has edits you have not saved.', confirmLabel: 'Discard' })

  if (!factory) return null
  const close = (): void => navigate({ page: 'templates' })
  const { include, exclude, maxBytes } = factory.context
  const kb = Math.round(maxBytes / 1000)

  const update_ = async (): Promise<void> => {
    setBusy(true)
    try {
      const details = { name: factory.name.trim() || template.name, description: factory.description, category }
      const saved = onlyCardChanged(template, factory) ? await api.templates.update(template.id, details) : await api.templates.saveFromShape(factory, { mode: 'update', id: template.id }, details)
      toast.success(shipped ? 'Saved as your template' : 'Template updated', shipped ? `${saved.name} replaces the built-in one. You can restore the original.` : saved.name)
      letGo()
      close()
    } catch (e) {
      toast.error('Could not save the template', errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow={<Link to={{ page: 'templates' }} className="muted">← Templates</Link>}
        title={factory.name.trim() || template.name}
        subtitle={from ? `Your version of the built-in “${from}”.` : shipped ? 'A built-in template. Saving makes your own version, and you can go back to the original.' : undefined}
        actions={
          <>
            <Button onClick={close}>Close</Button>
            <Button icon="copy" onClick={() => setCopying(true)}>Save as new…</Button>
            <Button variant="primary" loading={busy} disabled={!changed} onClick={() => void update_()}>
              {shipped ? 'Save as my version' : 'Save'}
            </Button>
          </>
        }
      />
      <div className="page__inner template-editor">
        <Tabs<Tab> label="Template sections" idPrefix="tpl-edit" value={tab} onChange={setTab} tabs={TABS} />
        <div className="template-panel" {...tabPanelProps('tpl-edit', tab)}>
          {tab === 'details' ? (
            <>
              <SettingsBlock title="About this template" description="A template never keeps a project folder, a task, a schedule, a budget or command trust: factories made from it start without them.">
                <Field label="Name">
                  {(fid) => <TextInput id={fid} value={factory.name} maxLength={80} onChange={(e) => update((f) => ({ ...f, name: e.target.value }))} />}
                </Field>
                <Field label="Description">
                  {(fid) => <TextArea id={fid} rows={2} maxLength={500} value={factory.description} onChange={(e) => update((f) => ({ ...f, description: e.target.value }))} />}
                </Field>
                <Field label="Category">
                  {(fid) => (
                    <Select id={fid} value={category} onChange={(e) => setCategory(e.target.value as TemplateCategory)}>
                      {CATEGORY_ORDER.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                    </Select>
                  )}
                </Field>
                <Field label="Example shown in an empty task box">
                  {(fid) => <TextInput id={fid} value={factory.inputHint} onChange={(e) => update((f) => ({ ...f, inputHint: e.target.value }))} />}
                </Field>
              </SettingsBlock>
              <MoreOptions label="Files the model sees" changed={[include.length > 0 && `Only ${include.join(', ')}`, exclude.length > 0 && `Leaves out ${exclude.join(', ')}`, kb !== DEFAULT_KB && `Up to ${kb} KB`]}>
                <PatternList label="Include" patterns={include} placeholder="src, README.md" multi onChange={(next) => update((f) => ({ ...f, context: { ...f.context, include: next } }))} />
                <PatternList label="Leave out" patterns={exclude} placeholder="**/*.test.ts" multi onChange={(next) => update((f) => ({ ...f, context: { ...f.context, exclude: next } }))} />
                <Field label="Size limit (KB)">
                  {(fid) => <NumberField id={fid} value={kb} min={1} max={2000} onCommit={(next) => update((f) => ({ ...f, context: { ...f.context, maxBytes: Math.max(1024, next * 1000) } }))} />}
                </Field>
              </MoreOptions>
            </>
          ) : null}
          {tab === 'steps' ? <StepsSectionBody template draft={draft} /> : null}
          {tab === 'model' ? <ModelSectionBody template draft={draft} /> : null}
          {tab === 'skills' ? <FactorySkills template draft={draft} /> : null}
        </div>
      </div>
      <TemplateDetailsDialog
        open={copying}
        title="Save as a new template"
        description="This template stays as it is. The new one gets your edits."
        confirmLabel="Save new template"
        initial={{ name: `${factory.name} (copy)`, description: factory.description, category }}
        onSubmit={async (details) => {
          await api.templates.saveFromShape(factory, { mode: 'copy' }, details)
          toast.success('Template saved', details.name)
          letGo()
          close()
        }}
        onClose={() => setCopying(false)}
      />
    </div>
  )
}
