import { useState } from 'react'
import type { FactoryTemplate, TemplateCategory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Select, TextArea, TextInput } from '@/components/Fields'
import { PageHeader } from '@/components/PageHeader'
import { SettingsBlock } from '@/components/SettingsList'
import { SkeletonBlock } from '@/components/Skeleton'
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
import { onlyCardChanged } from './templateDraft'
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

/** Where this page hangs, whatever it shows. */
const PARENT = { label: 'Templates', to: { page: 'templates' } } as const

/**
 * Edit a template: everything a factory sets up except what a template never keeps (project folder, task, schedule, trust).
 * Saving asks which: update this template (a shipped one becomes your copy), or save a new one (ADR-0045).
 */
export function TemplateEditorPage({ id }: { id: string }) {
  const { data, error, loading, reload } = useAsync(() => api.templates.list(), [id])
  const template = data?.find((t) => t.id === id)
  useDocumentTitle(template ? `Edit ${template.name} · Forgeloop` : 'Edit template · Forgeloop')

  if (template && data) return <Editor template={template} />
  return (
    <div className="page">
      <PageHeader title="Edit template" parent={PARENT} />
      {error ? (
        <ErrorState title="Could not load the template" message={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="page__body"><SkeletonBlock rows={6} label="Loading template" /></div>
      ) : (
        <ErrorState title="Template not found" message="It may have been deleted, or replaced by your edited copy." onRetry={reload} />
      )}
    </div>
  )
}

function Editor({ template }: { template: FactoryTemplate }) {
  const draft = useTemplateDraft(template)
  const { factory, update, dirty } = draft
  const [tab, setTab] = useState<Tab>('details')
  const [category, setCategory] = useState<TemplateCategory>(template.category)
  const [copying, setCopying] = useState(false)
  const [busy, setBusy] = useState(false)
  const shipped = !template.custom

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
        parent={PARENT}
        title={factory.name.trim() || template.name}
        actions={
          <>
            <Button onClick={close}>Close</Button>
            <Button icon="copy" onClick={() => setCopying(true)}>Save as new…</Button>
            <Button variant="primary" loading={busy} disabled={!changed} onClick={() => void update_()}>
              {shipped ? 'Save as my version' : 'Save'}
            </Button>
          </>
        }
      >
        <Tabs<Tab> label="Template sections" idPrefix="tpl-edit" value={tab} onChange={setTab} tabs={TABS} />
      </PageHeader>
      {template.replaces || shipped ? (
        <p className="page__bar template-origin">{template.replaces ? 'Your version of a built-in template. Restore original, in the list of templates, brings the built-in one back.' : 'A built-in template. Saving makes your own version, and you can go back to the original.'}</p>
      ) : null}
      <div className={tab === 'steps' ? 'template-steps' : 'page__body'} key={tab} {...tabPanelProps('tpl-edit', tab)}>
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
              <SettingsBlock title="Files the model sees">
                <PatternList label="Include" patterns={include} placeholder="src, README.md" multi onChange={(next) => update((f) => ({ ...f, context: { ...f.context, include: next } }))} />
                <PatternList label="Leave out" patterns={exclude} placeholder="**/*.test.ts" multi onChange={(next) => update((f) => ({ ...f, context: { ...f.context, exclude: next } }))} />
                <Field label="Size limit (KB)">
                  {(fid) => <NumberField id={fid} value={kb} min={1} max={2000} onCommit={(next) => update((f) => ({ ...f, context: { ...f.context, maxBytes: Math.max(1024, next * 1000) } }))} />}
                </Field>
              </SettingsBlock>
            </>
          ) : null}
          {tab === 'steps' ? <StepsSectionBody template draft={draft} /> : null}
          {tab === 'model' ? <ModelSectionBody template draft={draft} /> : null}
          {tab === 'skills' ? <FactorySkills template draft={draft} /> : null}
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
