import { useEffect, useMemo, useState } from 'react'
import { SuggestInput } from 'aifactory-ui'
import type { ProviderConfig, ProviderView } from '@shared/domain'
import { isClaudeCli, isCommandProvider, newCommandAccess } from '@shared/domain-helpers'
import { deleteImpactLines, providerUsage } from '@shared/provider-usage'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Field, NumberField, Segmented, Switch, TextArea, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { MoreOptions } from '@/components/MoreOptions'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { CommandAccessEditor } from '@/features/factories/CommandAccessEditor'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { parsePriceRows, rowsFromPricing } from '@/lib/pricing'
import { useBusy } from '@/lib/useBusy'
import { useModelOptions, type ModelOptions } from '@/lib/useModelOptions'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { useReportUnsaved } from '@/state/unsaved'
import { toast } from '@/state/toasts'
import type { ProviderStatus } from '@/lib/providerStatus'
import { SettingsPane } from './SettingsFrame'
import { useProviderDraft, type ProviderDraft } from './providerDraft'
import { ProviderKey } from './ProviderKey'
import { ProviderLimits } from './ProviderLimits'
import { ProviderTest } from './ProviderTest'

interface Props {
  provider: ProviderView | ProviderConfig
  isNew: boolean
  /** Behind the daily limits: kept, so what was typed is still there. */
  hidden: boolean
  /** Whether a run could use it, as far as the app can tell. */
  status: ProviderStatus | undefined
  onSaved(provider: ProviderView): void
  onCancelNew(): void
  onDeleted(): void
  /** Lets the list ask before it throws away edits, or a typed key, that are not saved. */
  onUnsavedChange(unsaved: { edits: boolean; key: boolean }): void
}

type ProviderTab = 'connection' | 'models' | 'access' | 'limits'

const lines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean)

function toConfig(provider: ProviderView | ProviderConfig): ProviderConfig {
  const { hasSecret: _hasSecret, ...config } = provider as ProviderView
  return config
}

const startingDraft = (provider: ProviderView | ProviderConfig, isNew: boolean): ProviderDraft => {
  const kept = useProviderDraft.getState().draft
  if (kept && kept.config.id === provider.id) return { ...kept, config: { ...kept.config, enabled: provider.enabled } }
  const config = toConfig(provider)
  return { isNew, config, modelsText: config.models.join('\n'), priceRows: rowsFromPricing(config.pricing), argsText: config.args.join('\n'), editArgsText: (config.editArgs ?? []).join('\n') }
}

const withoutEmptyPrices = (c: ProviderConfig): ProviderConfig => ({ ...c, pricing: c.pricing && Object.keys(c.pricing).length > 0 ? c.pricing : undefined })

const KIND_LABEL: Record<ProviderConfig['kind'], string> = { 'anthropic-api': 'Anthropic API', 'openai-compatible': 'OpenAI-compatible API', cli: 'Command-line tool', acp: 'ACP agent' }

export function ProviderEditor({ provider, isNew, hidden, status, onSaved, onCancelNew, onDeleted, onUnsavedChange }: Props) {
  const upsert = useCatalog((s) => s.upsertProvider)
  const removeProvider = useCatalog((s) => s.removeProvider)
  const defaultId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const [form, setForm] = useState<ProviderDraft>(() => startingDraft(provider, isNew))
  const draft = form.config
  const edit = (patch: Partial<ProviderDraft>): void => setForm((f) => ({ ...f, ...patch }))
  const set = (patch: Partial<ProviderConfig>): void => setForm((f) => ({ ...f, config: { ...f.config, ...patch } }))
  // The list can switch this provider on or off without remounting the editor: follow it, keep the other edits.
  useEffect(() => setForm((f) => (f.config.enabled === provider.enabled ? f : { ...f, config: { ...f.config, enabled: provider.enabled } })), [provider.enabled])
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [tab, setTab] = useState<ProviderTab>('connection')

  const priced = useMemo(() => parsePriceRows(form.priceRows), [form.priceRows])
  // `pricing` is whatever the (validated) table currently says; an empty table means no prices.
  const effective: ProviderConfig = { ...draft, pricing: priced.pricing }
  const edited = !priced.valid || JSON.stringify(withoutEmptyPrices(toConfig(provider))) !== JSON.stringify(withoutEmptyPrices(effective))
  const dirty = isNew || edited
  const keyTyped = secret.trim() !== ''

  // Edits outlive this page: they are offered again when the person comes back, until they are saved or dropped.
  const { keep, clear } = useProviderDraft.getState()
  useEffect(() => {
    if (dirty) keep({ ...form, isNew })
    else if (useProviderDraft.getState().draft?.config.id === provider.id) clear()
  }, [dirty, form, isNew, provider.id, keep, clear])
  useEffect(() => {
    onUnsavedChange({ edits: dirty, key: keyTyped })
  }, [dirty, keyTyped, onUnsavedChange])

  // The draft is counted from its store; a typed key is never kept there.
  useReportUnsaved('provider', keyTyped)

  const isCommand = isCommandProvider(draft)
  const isAcp = draft.kind === 'acp'
  const view = provider as ProviderView
  const discovered = useModelOptions(isNew ? undefined : view, !isNew)
  const tabs: readonly TabItem<ProviderTab>[] = [
    { id: 'connection', label: 'Connection' },
    { id: 'models', label: 'Models' },
    ...(isClaudeCli(draft) || isAcp ? [{ id: 'access' as const, label: 'Command access' }] : []),
    { id: 'limits', label: 'Limits', badge: priced.valid ? undefined : Math.max(1, Object.keys(priced.errors).length) }
  ]

  const save = async (): Promise<boolean> => {
    if (!draft.name.trim()) {
      setError('Give the provider a name.')
      setTab('connection')
      return false
    }
    if (!priced.valid) {
      setError('Fix the highlighted prices first.')
      setTab('limits')
      return false
    }
    setSaving(true)
    setError(undefined)
    try {
      const saved = await api.providers.save(effective)
      clear()
      setForm(startingDraft(saved, false))
      upsert(saved)
      toast.success('Provider saved', saved.name)
      onSaved(saved)
      return true
    } catch (e) {
      setError(errorMessage(e))
      return false
    } finally {
      setSaving(false)
    }
  }

  /** A shipped provider leaves the list (and the default) but stays available under Add provider; one the person made is deleted. */
  const removing = useBusy()
  const remove = async (): Promise<void> => {
    const builtin = draft.builtin
    const catalog = useCatalog.getState()
    if (catalog.factories.state === 'idle') await catalog.loadFactories().catch(() => undefined)
    const usage = providerUsage(draft.id, useCatalog.getState().settings.data ?? {}, useCatalog.getState().factories.data)
    const impacts = deleteImpactLines(usage)
    const ok = await confirm({
      title: builtin ? `Remove “${draft.name}” from the list?` : `Delete “${draft.name}”?`,
      message: [
        builtin ? 'You can add it again from Add provider. Its stored API key is kept.' : 'Its stored API key is removed too.',
        ...(impacts.length > 0 ? ['', 'This affects:', ...impacts] : ['Nothing uses it.'])
      ].join('\n'),
      confirmLabel: builtin ? 'Remove from list' : 'Delete provider',
      danger: true
    })
    if (!ok) return
    try {
      if (builtin) {
        upsert(await api.providers.save({ ...toConfig(provider), added: false, enabled: false }))
      } else {
        await api.providers.delete(draft.id)
        removeProvider(draft.id)
      }
      if (usage.appDefault) await saveSettings({ defaultProviderId: undefined })
      if (usage.newFactoryDefault) {
        const defaults = useCatalog.getState().settings.data?.factoryDefaults
        await saveSettings({ factoryDefaults: { ...defaults, providerId: undefined } })
      }
      onDeleted()
      toast.success(builtin ? 'Provider removed from the list' : 'Provider deleted')
    } catch (e) {
      toast.error(builtin ? 'Could not remove' : 'Could not delete', errorMessage(e))
    }
  }

  const nameField = <Field label="Name">{(id) => <TextInput id={id} value={draft.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
  const addressField = (
    <Field label="Address (base URL)" hint={draft.kind === 'anthropic-api' ? 'With no path, for example https://api.anthropic.com.' : 'Usually ends in /v1. A local Ollama is http://localhost:11434/v1.'}>
      {(id) => <TextInput id={id} mono value={draft.baseUrl ?? ''} spellCheck={false} placeholder={draft.kind === 'anthropic-api' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'} onChange={(e) => set({ baseUrl: e.target.value })} />}
    </Field>
  )
  const needsKeySwitch = <Switch checked={draft.requiresKey} onChange={(requiresKey) => set({ requiresKey })} label="Needs an API key" description="Turn off for local servers such as Ollama." />
  const argumentsField = (
    <Field label="Arguments (one per line)" hint={isAcp ? 'Only if the agent needs them to speak ACP over stdio, for example --acp.' : 'Use {model} where the chosen model goes.'}>
      {(id) => (
        <TextArea
          id={id}
          mono
          rows={4}
          spellCheck={false}
          value={form.argsText}
          placeholder={isAcp ? '--acp' : '-p\n--output-format\ntext'}
          onChange={(e) => edit({ argsText: e.target.value, config: { ...draft, args: lines(e.target.value) } })}
        />
      )}
    </Field>
  )

  return (
    <SettingsPane
      hidden={hidden}
      title={draft.name || 'Untitled provider'}
      sub={
        <>
          {KIND_LABEL[draft.kind]}
          {status && provider.enabled ? <span className={status.ready ? undefined : 'is-warn'}> · {status.label}</span> : status ? ' · Off' : null}
        </>
      }
      action={
        isNew ? null : defaultId === draft.id ? (
          <span className="muted">Default provider</span>
        ) : (
          <Button size="sm" onClick={() => void saveSettings({ defaultProviderId: draft.id })}>Set as default</Button>
        )
      }
    >
      <div className="settings-pane__tabs">
        <Tabs<ProviderTab> label="Provider settings" idPrefix="provider" tabs={tabs} value={tab} onChange={setTab} />
      </div>

      <div className="pane__scroll" {...tabPanelProps('provider', tab)}>
        <div className="pane__body settings-form">
        {tab === 'connection' ? (
          <>
            {draft.builtin ? null : nameField}
            {isCommand ? (
              <>
                <Field label="Command" hint="A program on your PATH, or its full path.">
                  {(id) => <TextInput id={id} mono value={draft.command ?? ''} placeholder={isAcp ? 'claude-agent-acp' : 'claude'} spellCheck={false} onChange={(e) => set({ command: e.target.value })} />}
                </Field>
                {draft.builtin ? null : argumentsField}
              </>
            ) : (
              <>
                {draft.builtin ? null : addressField}
                {draft.builtin ? null : needsKeySwitch}
                {isNew ? null : <ProviderKey provider={view} requiresKey={draft.requiresKey} secret={secret} onSecretChange={setSecret} />}
              </>
            )}
            {isNew ? (
              <p className="muted">{isCommand ? 'Add it first, then test the connection here.' : 'Add it first, then store a key and test the connection here.'}</p>
            ) : (
              <ProviderTest key={`${draft.id}-${draft.defaultModel}`} config={draft} models={discovered} ensureSaved={async () => (dirty ? save() : true)} unsaved={dirty} />
            )}
            {draft.builtin || isCommand ? (
              <MoreOptions label="Advanced" changed={isCommand ? [draft.editArgs?.length ? 'May edit files in runs you start' : !isAcp && 'Read-only'] : [draft.baseUrl]}>
                {draft.builtin ? nameField : null}
                {isCommand ? (
                  <>
                    {draft.builtin ? argumentsField : null}
                    {isAcp ? null : (
                      <Field label="Arguments that allow editing (one per line)" hint="Lets the tool edit files, only in runs you start yourself. Empty keeps it read-only: it then proposes files you apply.">
                        {(id) => (
                          <TextArea
                            id={id}
                            mono
                            rows={2}
                            spellCheck={false}
                            value={form.editArgsText}
                            placeholder={'--permission-mode\nacceptEdits'}
                            onChange={(e) => edit({ editArgsText: e.target.value, config: { ...draft, editArgs: lines(e.target.value) } })}
                          />
                        )}
                      </Field>
                    )}
                    {isAcp ? null : (
                      <>
                        <Field label="Model flag" hint="For a tool that takes the model as a flag instead of {model} in its arguments.">
                          {(id) => <TextInput id={id} mono value={draft.modelFlag ?? ''} placeholder="--model" spellCheck={false} onChange={(e) => set({ modelFlag: e.target.value || undefined })} />}
                        </Field>
                        <Field label="How the prompt is sent" hint="Most tools read standard input.">
                          {() => <Segmented label="How the prompt is sent" value={draft.promptVia} options={[{ value: 'stdin', label: 'Standard input' }, { value: 'arg', label: 'Last argument' }]} onChange={(promptVia) => set({ promptVia })} />}
                        </Field>
                      </>
                    )}
                    <Field label="Stop after this long without output (seconds)" hint={isAcp ? '0 means never. Waiting for your answer does not count.' : '0 means never.'}>
                      {(id) => <NumberField id={id} min={0} max={86_400} step={30} value={draft.timeoutSec} onCommit={(timeoutSec) => set({ timeoutSec })} />}
                    </Field>
                  </>
                ) : (
                  <>
                    {addressField}
                    {needsKeySwitch}
                  </>
                )}
              </MoreOptions>
            ) : null}
          </>
        ) : null}

        {tab === 'models' ? (
          <>
            <Field label="Default model" hint="Used when neither the step nor its level names one.">
              {(id) => <SuggestInput id={id} value={draft.defaultModel} mono options={discovered.options.length ? discovered.options : draft.models} loading={discovered.loading} placeholder={isCommand ? 'The tool’s own default' : draft.kind === 'anthropic-api' ? 'e.g. claude-sonnet-5-5' : 'e.g. gpt-5'} onValueChange={(defaultModel) => set({ defaultModel })} />}
            </Field>
            <MoreOptions label="Models offered in lists" changed={[draft.models.length > 0 && pluralize(draft.models.length, 'model')]}>
              {!isCommand && !isNew ? (
                <DetectedModels
                  models={discovered}
                  saved={draft.models}
                  onUse={(detected) => {
                    const models = [...new Set([...draft.models, ...detected])]
                    edit({ modelsText: models.join('\n'), config: { ...draft, models, ...(draft.defaultModel || !detected[0] ? {} : { defaultModel: detected[0] }) } })
                  }}
                />
              ) : null}
              <Field label="Suggested models (one per line)" hint="Any other name can still be typed.">
                {(id) => <TextArea id={id} mono rows={4} spellCheck={false} value={form.modelsText} onChange={(e) => edit({ modelsText: e.target.value, config: { ...draft, models: lines(e.target.value) } })} />}
              </Field>
            </MoreOptions>
          </>
        ) : null}

        {tab === 'access' ? (
          <>
            <p className="muted">What the tool may run while it works on a step, unless a factory has its own setting.</p>
            {isAcp || draft.editArgs?.length ? null : (
              <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />}>The tool is read-only until “Arguments that allow editing” is filled in, under Connection → Advanced.</Callout>
            )}
            <CommandAccessEditor value={draft.commandAccess ?? newCommandAccess()} onChange={(commandAccess) => set({ commandAccess })} />
          </>
        ) : null}

        {tab === 'limits' ? (
          <ProviderLimits
            draft={effective}
            isNew={isNew}
            onChange={set}
            priceRows={form.priceRows}
            onPriceRowsChange={(priceRows) => edit({ priceRows })}
            priced={priced}
            models={[...new Set([draft.defaultModel, ...draft.models, ...discovered.detected].filter(Boolean))]}
          />
        ) : null}
        </div>
      </div>

      {error ? <div className="settings-pane__error"><Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />}>{error}</Callout></div> : null}

      <div className="pane__foot">
        {isNew ? (
          <Button onClick={onCancelNew}>Cancel</Button>
        ) : (
          <Button variant="danger" icon="trash" loading={removing.busy !== undefined} onClick={() => void removing.run('remove', remove)}>{draft.builtin ? 'Remove from list…' : 'Delete…'}</Button>
        )}
        <span className="spacer" />
        {dirty && !isNew ? <span className="muted">Unsaved changes</span> : null}
        <Button variant="primary" loading={saving} disabled={!dirty} onClick={() => void save()}>{isNew ? 'Add provider' : 'Save changes'}</Button>
      </div>
    </SettingsPane>
  )
}

/** What the provider's own endpoint says it serves, with a way to look again and to keep the list as suggestions. */
function DetectedModels({ models, saved, onUse }: { models: ModelOptions; saved: readonly string[]; onUse(detected: string[]): void }) {
  const fresh = models.detected.filter((id) => !saved.includes(id))
  return (
    <div className="settings-line">
      <span className="field__hint" role="status">
        {models.loading
          ? 'Asking the provider for its models…'
          : models.detected.length === 0
            ? (models.message ?? 'The provider reported no models.')
            : `The provider reports ${pluralize(models.detected.length, 'model')}${fresh.length === 0 ? ', all in the list below.' : `, ${fresh.length} not in the list below.`}`}
      </span>
      {fresh.length > 0 ? <Button size="sm" onClick={() => onUse(fresh)}>Add them</Button> : null}
      <Button size="sm" icon="refresh" loading={models.loading} onClick={models.refresh}>Look again</Button>
    </div>
  )
}
