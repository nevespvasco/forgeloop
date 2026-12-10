import { useEffect, useMemo, useState } from 'react'
import type { ProviderConfig, ProviderTestResult, ProviderView } from '@shared/domain'
import { isClaudeCli, isCommandProvider, newCommandAccess } from '@shared/domain-helpers'
import { globalCeilings, providerLimit, type SpendLine } from '@shared/spend'
import { deleteImpactLines, providerUsage } from '@shared/provider-usage'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { Combobox } from '@/components/Combobox'
import { SecretInput } from '@/components/SecretInput'
import { SectionHeading } from '@/components/SectionHeading'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { Tooltip } from '@/components/Tooltip'
import { Field, NumberField, Segmented, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { InfoTip } from '@/components/InfoTip'
import { LimitInput } from '@/components/LimitInput'
import { AllowanceMeter } from '@/components/AllowanceMeter'
import { SpendMeters } from '@/components/SpendMeters'
import { errorMessage } from '@/lib/errors'
import { useBusy } from '@/lib/useBusy'
import { ErrorState } from '@/components/EmptyState'
import { Skeleton } from '@/components/Skeleton'
import { describeSecretBackend, keyStoredLabel } from '@/lib/secretStorage'
import { testFailureHint } from '@/lib/providerStatus'
import { useAsync } from '@/lib/hooks'
import { useModelOptions, type ModelOptions } from '@/lib/useModelOptions'
import { CommandAccessEditor } from '../factories/CommandAccessEditor'
import { useRuns } from '@/state/runs'
import { FALLBACK_MODEL, parsePriceRows, rowsFromPricing, type PriceRow } from '@/lib/pricing'
import { useCatalog } from '@/state/catalog'
import { useDoctor } from '@/state/doctor'
import { useProviderTests } from '@/state/providerTests'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'

interface Props {
  provider: ProviderView | ProviderConfig
  isNew: boolean
  onSaved(provider: ProviderView): void
  onCancelNew(): void
  onDeleted(): void
  /** Lets the list ask before it throws away unsaved edits. */
  onDirtyChange?(dirty: boolean): void
}

type ProviderTab = 'connection' | 'models' | 'command' | 'access' | 'cost'

const lines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean)

function toConfig(provider: ProviderView | ProviderConfig): ProviderConfig {
  const { hasSecret: _hasSecret, ...config } = provider as ProviderView
  return config
}

/** Rows with a model id and the two prices. A `*` row is the fallback for any model without its own row. */
function PricingTable({ rows, onChange, errors, models }: { rows: PriceRow[]; onChange(rows: PriceRow[]): void; errors: ReturnType<typeof parsePriceRows>['errors']; models: string[] }) {
  const patch = (index: number, change: Partial<PriceRow>): void => onChange(rows.map((r, i) => (i === index ? { ...r, ...change } : r)))
  const hasFallback = rows.some((r) => r.model.trim() === FALLBACK_MODEL)
  const unpriced = models.filter((m) => !rows.some((r) => r.model.trim() === m))
  return (
    <section className="provider-section" aria-labelledby="pricing-heading">
      <SectionHeading id="pricing-heading" className="provider-section__title" topic="pricing" tip="US dollars per million tokens, used to estimate run cost. Prices also enforce factory budgets. With no rows, runs on this provider are unpriced and show no cost.">Pricing</SectionHeading>
      {rows.length > 0 ? (
        <table className="pricing">
          <caption className="sr-only">Price per million tokens by model</caption>
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">Input<span className="sr-only"> $ per million tokens</span></th>
              <th scope="col">Output<span className="sr-only"> $ per million tokens</span></th>
              <th scope="col"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const e = errors[index]
              return (
                <tr key={index}>
                  <td>
                    {row.model.trim() === FALLBACK_MODEL ? (
                      <span className="pricing__model-all" aria-label={`Model for row ${index + 1}: all other models`}>All other models</span>
                    ) : (
                      <input
                        className="input input--mono"
                        aria-label={`Model for row ${index + 1}`}
                        aria-invalid={e?.model ? true : undefined}
                        value={row.model}
                        placeholder="model id"
                        spellCheck={false}
                        list="pricing-models"
                        onChange={(ev) => patch(index, { model: ev.target.value })}
                      />
                    )}
                    {e?.model ? <p className="field__error" role="alert">{e.model}</p> : null}
                  </td>
                  <td>
                    <input
                      className="input input--number"
                      aria-label={`Input price per million tokens for ${row.model || `row ${index + 1}`}`}
                      aria-invalid={e?.input ? true : undefined}
                      inputMode="decimal"
                      value={row.input}
                      placeholder="3"
                      onChange={(ev) => patch(index, { input: ev.target.value })}
                    />
                    {e?.input ? <p className="field__error" role="alert">{e.input}</p> : null}
                  </td>
                  <td>
                    <input
                      className="input input--number"
                      aria-label={`Output price per million tokens for ${row.model || `row ${index + 1}`}`}
                      aria-invalid={e?.output ? true : undefined}
                      inputMode="decimal"
                      value={row.output}
                      placeholder="15"
                      onChange={(ev) => patch(index, { output: ev.target.value })}
                    />
                    {e?.output ? <p className="field__error" role="alert">{e.output}</p> : null}
                  </td>
                  <td>
                    <IconButton icon="trash" variant="danger" label={`Remove price row ${index + 1}`} size="sm" onClick={() => onChange(rows.filter((_, i) => i !== index))} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : (
        <p className="faint">No prices — cost isn’t estimated.</p>
      )}
      <datalist id="pricing-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
      <div className="row">
        <Button size="sm" icon="plus" onClick={() => onChange([...rows, { model: unpriced[0] ?? '', input: '', output: '' }])}>Add model</Button>
        {!hasFallback ? (
          <Tooltip label="One price for any model that has no row of its own." side="top">
            <Button size="sm" variant="ghost" onClick={() => onChange([...rows, { model: FALLBACK_MODEL, input: '', output: '' }])}>Add price for other models</Button>
          </Tooltip>
        ) : null}
      </div>
    </section>
  )
}

function SecretSection({ provider, requiresKey, onRequiresKeyChange }: { provider: ProviderView; requiresKey: boolean; onRequiresKeyChange(value: boolean): void }) {
  const upsert = useCatalog((s) => s.upsertProvider)
  const defaultId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const backendId = useCatalog((s) => s.appInfo?.secretBackend)
  const recheck = useDoctor((s) => s.load)
  const backend = describeSecretBackend(backendId)
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [check, setCheck] = useState<{ ok: boolean; message: string }>()
  const [addAnyway, setAddAnyway] = useState(false)

  const run = async (task: () => Promise<ProviderView>, done: string): Promise<ProviderView | undefined> => {
    setBusy(true)
    try {
      const updated = await task()
      upsert(updated)
      setSecret('')
      toast.success(done)
      void recheck()
      return updated
    } catch (error) {
      toast.error('Could not update the key', errorMessage(error))
      return undefined
    } finally {
      setBusy(false)
    }
  }

  /** Store the key, make this provider the default if there is none yet, and prove the key works right away. */
  const saveKey = async (): Promise<void> => {
    setCheck(undefined)
    const updated = await run(() => api.providers.setSecret(provider.id, secret.trim()), 'Key stored')
    if (!updated) return
    if (!defaultId) await saveSettings({ defaultProviderId: provider.id })
    setBusy(true)
    try {
      const result = await api.providers.test(provider.id, undefined)
      useProviderTests.getState().record(provider.id, result)
      setCheck({ ok: result.ok, message: result.ok ? 'The key works. Next: create a factory from a template.' : result.message })
    } catch (error) {
      setCheck({ ok: false, message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const removeKey = async (): Promise<void> => {
    const ok = await confirm({
      title: `Remove the key for “${provider.name}”?`,
      message: 'The key is deleted from this computer and cannot be shown again. Runs that use this provider fail until you add a key again. Revoke the key with the provider if you no longer need it.',
      confirmLabel: 'Remove key',
      danger: true
    })
    if (!ok) return
    setCheck(undefined)
    await run(() => api.providers.clearSecret(provider.id), 'Key removed')
  }

  const unavailable = backendId === 'unavailable'
  // A server that needs no key does not lead with a key field and a "Save and test key" button.
  const keyless = !requiresKey && !provider.hasSecret && !addAnyway

  return (
    <section className="provider-section" aria-labelledby="secret-heading">
      <SectionHeading
        id="secret-heading"
        className="provider-section__title"
        topic="API keys"
        tip={`${backend.where} A key is never written to settings files and never exported.`}
        aside={provider.hasSecret ? <Badge tone={backendId === 'basic-text' ? 'warning' : 'success'} icon="lock">{keyStoredLabel(backendId)}</Badge> : <Badge tone={requiresKey ? 'warning' : 'neutral'} icon="key">{requiresKey ? 'No key stored' : 'No key needed'}</Badge>}
      >
        API key
      </SectionHeading>
      <Switch checked={requiresKey} onChange={onRequiresKeyChange} label="This provider needs an API key" description="Turn off for local servers such as Ollama." showDescription />
      {keyless ? (
        <p className="provider-section__note">
          No key needed, so there is nothing to store. <Button size="sm" variant="ghost" onClick={() => setAddAnyway(true)}>Add a key anyway</Button>
        </p>
      ) : (
        <>
      {backend.tone !== 'success' ? (
        <div className={`callout callout--${backend.tone}`} role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">{backend.text}</div>
        </div>
      ) : null}
      <div className="row">
        <div className="provider-section__grow">
          <SecretInput
            aria-label={provider.hasSecret ? 'Replace API key' : 'API key'}
            placeholder={provider.hasSecret ? 'Paste a new key to replace the stored one' : 'Paste your API key'}
            disabled={unavailable}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && secret.trim() && !unavailable) void saveKey()
              else if (e.key === 'Escape' && secret) {
                e.stopPropagation()
                setSecret('')
              }
            }}
          />
        </div>
        {provider.hasSecret ? (
          <Button variant="danger" disabled={busy} onClick={() => void removeKey()}>Remove</Button>
        ) : null}
        <Button variant="primary" icon="lock" loading={busy} disabled={secret.trim() === '' || unavailable} onClick={() => void saveKey()}>
          Save and test key
        </Button>
      </div>
      {check ? (
        <div className={`callout ${check.ok ? 'callout--success' : 'callout--error'}`} role={check.ok ? 'status' : 'alert'}>
          <Icon name={check.ok ? 'checkCircle' : 'errorCircle'} size={16} />
          <div className="callout__body">
            <div className="callout__title">{check.ok ? 'Key works' : 'The key did not work'}</div>
            {check.message}
          </div>
        </div>
      ) : null}
        </>
      )}
    </section>
  )
}

function TestSection({ config, models, ensureSaved, unsaved }: { config: ProviderConfig; models: ModelOptions; ensureSaved(): Promise<boolean>; unsaved?: boolean }) {
  const [model, setModel] = useState(config.defaultModel)
  // A provider with no default model (a local server, say) tests with the first model it reports.
  const firstModel = models.options[0]
  useEffect(() => {
    if (firstModel) setModel((current) => current || firstModel)
  }, [firstModel])
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<ProviderTestResult>()

  const test = async (): Promise<void> => {
    setTesting(true)
    setResult(undefined)
    try {
      if (!(await ensureSaved())) return
      const tested = await api.providers.test(config.id, model.trim() || undefined)
      useProviderTests.getState().record(config.id, tested, isCommandProvider(config) ? config.command : undefined)
      setResult(tested)
    } catch (error) {
      setResult({ ok: false, message: errorMessage(error) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <section className="provider-section" aria-labelledby="test-heading">
      <SectionHeading id="test-heading" className="provider-section__title" topic="the connection test" tip={`Sends a tiny prompt with the saved settings${isCommandProvider(config) ? ' after probing the command' : ''}.`}>Test connection</SectionHeading>
      <div className="row">
        <div className="provider-section__model">
          <Combobox value={model} onChange={setModel} options={models.options} loading={models.loading} placeholder="Model (optional)" aria-label="Model to test" />
        </div>
        <Button icon="zap" loading={testing} onClick={() => void test()}>{unsaved ? 'Save and test' : 'Test connection'}</Button>
      </div>
      {models.loading ? <p className="field__hint" role="status">Detecting models…</p> : null}
      {!models.loading && models.message && models.options.length === 0 ? <p className="field__hint">{models.message}</p> : null}
      {result ? (
        <div className={`callout ${result.ok ? 'callout--success' : 'callout--error'}`} role={result.ok ? 'status' : 'alert'}>
          <Icon name={result.ok ? 'checkCircle' : 'errorCircle'} size={16} />
          <div className="callout__body">
            <div className="callout__title">
              {result.ok ? 'Connected' : 'Connection failed'}
              {result.latencyMs !== undefined ? <span className="faint"> · {result.latencyMs} ms</span> : null}
            </div>
            <div>{result.message}</div>
            {!result.ok && testFailureHint(result.message) ? <p className="check__fix"><Icon name="arrowRightSmall" size={13} /> <span><strong>Fix:</strong> {testFailureHint(result.message)}</span></p> : null}
            {result.sample ? <pre className="provider-section__sample">{result.sample}</pre> : null}
          </div>
        </div>
      ) : null}
    </section>
  )
}

/** This provider's own daily limits (saved with the provider) and what it used today, measured against the limits being edited. */
function DailyLimitsSection({ draft, isNew, onChange }: { draft: ProviderConfig; isNew: boolean; onChange(patch: Partial<ProviderConfig>): void }) {
  const finished = useRuns((s) => s.finishedTick)
  const today = useAsync(() => (isNew ? Promise.resolve(undefined) : api.spend.today()), [finished, isNew, draft.id])
  const used = today.data?.providers.find((p) => p.providerId === draft.id)
  const allowance = useAsync(() => (isNew ? Promise.resolve(undefined) : api.spend.allowance()), [finished, isNew, draft.id])
  const mine = allowance.data?.find((a) => a.providerId === draft.id)
  const line: SpendLine = { ...(used ?? { costUsd: 0, tokens: 0, unpricedTokens: 0, runs: 0 }), scope: 'provider', providerId: draft.id, name: draft.name, limit: providerLimit(draft) }
  // A provider's own limit cannot be looser than the one for all providers (ADR-0058).
  const settings = useCatalog((st) => st.settings.data)
  const ceilings = globalCeilings(settings)
  return (
    <>
    <section className="provider-section" aria-labelledby="provider-allowance-heading">
      <SectionHeading id="provider-allowance-heading" className="provider-section__title" topic="this provider's allowance" tip="How much of what this provider lets you use is spent, and when it resets. A subscription (such as the Claude CLI) reports its own 5-hour and weekly limits when a run uses it, so the figures are as old as the last run. An API key has no balance a key can read: set a daily limit below instead.">Allowance</SectionHeading>
      <Field label="Billed" hint="Per token (an API key), or by subscription with limits that reset. Decides whether a cost the provider reports counts against a dollar limit.">
        {() => (
          <Segmented
            label="How this provider is billed"
            value={draft.billing ?? 'unset'}
            options={[{ value: 'unset', label: 'Not set' }, { value: 'metered', label: 'Per token' }, { value: 'subscription', label: 'Subscription' }]}
            onChange={(billing) => onChange({ billing: billing === 'unset' ? undefined : billing })}
          />
        )}
      </Field>
      {mine ? (
        <AllowanceMeter allowance={mine} />
      ) : allowance.error ? (
        <ErrorState compact title="Could not read the allowance" message={allowance.error} onRetry={allowance.reload} />
      ) : allowance.loading ? (
        <Skeleton width="60%" height={28} />
      ) : null}
    </section>
    <section className="provider-section" aria-labelledby="provider-daily-heading">
      <SectionHeading id="provider-daily-heading" className="provider-section__title" topic="this provider's daily limits" tip="Counted from local midnight for this provider alone. These come on top of the limits for all providers in the overview at the top of Settings → Providers. A run that would call this provider is refused once one is reached. The token limit also works without prices, for example for a CLI on a subscription.">Daily limits</SectionHeading>
      <div className="form-row">
        <Field label="Daily budget (USD)" hint="Estimated cost today. Empty means no limit.">
          {(id) => (
            <>
              <LimitInput id={id} label="The daily budget" prefix="$" value={draft.dailyBudgetUsd} placeholder="No limit" ceilings={ceilings} onCommit={(dailyBudgetUsd) => onChange({ dailyBudgetUsd })} />
              {draft.pricing ? null : <Badge tone="warning" icon="alert">Add prices first: nothing is counted without them</Badge>}
            </>
          )}
        </Field>
        <Field label="Daily tokens" hint="Input and output tokens today. Empty means no limit.">
          {(id) => <LimitInput id={id} label="The daily token limit" integer value={draft.dailyMaxTokens} placeholder="No limit" ceilings={ceilings} onCommit={(dailyMaxTokens) => onChange({ dailyMaxTokens })} />}
        </Field>
      </div>
      {!isNew && today.error ? (
        <ErrorState compact title="Could not read what this provider used today" message={today.error} onRetry={today.reload} />
      ) : !isNew && today.data ? (
        <SpendMeters line={line} />
      ) : null}
    </section>
    </>
  )
}

export function ProviderEditor({ provider, isNew, onSaved, onCancelNew, onDeleted, onDirtyChange }: Props) {
  const upsert = useCatalog((s) => s.upsertProvider)
  const removeProvider = useCatalog((s) => s.removeProvider)
  const defaultId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const [draft, setDraft] = useState<ProviderConfig>(() => toConfig(provider))
  // The list can switch this provider on or off without remounting the editor: follow it, keep the other edits.
  useEffect(() => setDraft((d) => (d.enabled === provider.enabled ? d : { ...d, enabled: provider.enabled })), [provider.enabled])
  const [modelsText, setModelsText] = useState(draft.models.join('\n'))
  const [priceRows, setPriceRows] = useState<PriceRow[]>(() => rowsFromPricing(draft.pricing))
  const priced = useMemo(() => parsePriceRows(priceRows), [priceRows])
  const [argsText, setArgsText] = useState(draft.args.join('\n'))
  const [editArgsText, setEditArgsText] = useState((draft.editArgs ?? []).join('\n'))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [tab, setTab] = useState<ProviderTab>(isCommandProvider(draft) ? 'command' : 'connection')

  // `draft.pricing` is whatever the (validated) table currently says; an empty table means "unpriced".
  const effective: ProviderConfig = { ...draft, pricing: priced.pricing }
  const normalize = (c: ProviderConfig): ProviderConfig => ({ ...c, pricing: c.pricing && Object.keys(c.pricing).length > 0 ? c.pricing : undefined })
  const stored = isNew ? undefined : normalize(toConfig(provider))
  const dirty = isNew || JSON.stringify(stored) !== JSON.stringify(normalize(effective))
  const set = (patch: Partial<ProviderConfig>): void => setDraft((d) => ({ ...d, ...patch }))
  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])
  const isCli = isCommandProvider(draft)
  const isAcp = draft.kind === 'acp'
  const view = provider as ProviderView
  const discovered = useModelOptions(isNew ? undefined : view, !isNew)
  const priceProblems = priced.valid ? 0 : Math.max(1, Object.keys(priced.errors).length)
  const tabs: readonly TabItem<ProviderTab>[] = isCli
    ? [
        { id: 'command', label: 'Command' },
        ...(isClaudeCli(draft) || isAcp ? [{ id: 'access' as const, label: 'Command access' }] : []),
        { id: 'cost', label: 'Cost & limits', badge: priceProblems || undefined }
      ]
    : [
        { id: 'connection', label: 'Connection' },
        { id: 'models', label: 'Models' },
        { id: 'cost', label: 'Cost & limits', badge: priceProblems || undefined }
      ]

  const save = async (): Promise<boolean> => {
    if (!draft.name.trim()) {
      setError('Give the provider a name.')
      return false
    }
    if (!priced.valid) {
      setError('Fix the highlighted prices in the pricing table first.')
      setTab('cost')
      return false
    }
    setSaving(true)
    setError(undefined)
    try {
      const saved = await api.providers.save(effective)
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

  /** A shipped preset leaves the list (and the default) but stays available in the Add provider menu; a custom one is deleted. */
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

  return (
    <div className="provider-editor">
      <header className="provider-editor__head">
        <Icon name={isCli ? 'terminal' : 'cloud'} size={20} />
        <div>
          <h2 className="provider-editor__title">{draft.name || 'Untitled provider'}</h2>
          <p className="muted">{draft.kind === 'anthropic-api' ? 'Anthropic API' : draft.kind === 'openai-compatible' ? 'OpenAI-compatible API' : isAcp ? 'ACP agent' : 'CLI tool'}{draft.builtin ? ' · built in' : ''}</p>
        </div>
        <span className="spacer" />
        {!isNew ? (
          defaultId === draft.id ? (
            <span className="btn btn--secondary btn--sm btn--current" aria-label="This is the default provider">
              <Icon name="check" />
              <span className="btn__label">Default provider</span>
            </span>
          ) : (
            <Button size="sm" onClick={() => void saveSettings({ defaultProviderId: draft.id })}>Set as default</Button>
          )
        ) : null}
      </header>

      <Tabs<ProviderTab> label="Provider settings" idPrefix="provider" tabs={tabs} value={tab} onChange={setTab} />

      <div className="stack provider-tab" {...tabPanelProps('provider', tab)}>
        {tab === 'connection' || tab === 'command' ? (
          <>
            <Field label="Name">{(id) => <input id={id} className="input" value={draft.name} onChange={(e) => set({ name: e.target.value })} />}</Field>

            {!isCli ? (
              <Field label="Base URL" hint={draft.kind === 'anthropic-api' ? 'The address of the API, with no path (for example https://api.anthropic.com).' : 'Usually ends in /v1. A local server such as Ollama is http://localhost:11434/v1.'}>
                {(id) => <input id={id} className="input input--mono" value={draft.baseUrl ?? ''} spellCheck={false} placeholder={draft.kind === 'anthropic-api' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'} onChange={(e) => set({ baseUrl: e.target.value })} />}
              </Field>
            ) : null}

            {!isNew && !isCli ? (
              <SecretSection provider={view} requiresKey={draft.requiresKey} onRequiresKeyChange={(requiresKey) => set({ requiresKey })} />
            ) : null}
            {isNew && !isCli ? (
              <section className="provider-section" aria-label="API key">
                <Switch checked={draft.requiresKey} onChange={(requiresKey) => set({ requiresKey })} label="This provider needs an API key" description="Turn off for local servers such as Ollama." showDescription />
              </section>
            ) : null}

            {isCli ? (
              <>
                <Field label="Command" hint="Executable name on your PATH, or an absolute path.">
                  {(id) => <input id={id} className="input input--mono" value={draft.command ?? ''} placeholder={isAcp ? 'claude-agent-acp' : 'claude'} spellCheck={false} onChange={(e) => set({ command: e.target.value })} />}
                </Field>
                <Field
                  label="Arguments (one per line)"
                  hint={isAcp ? 'Only if the agent needs them to speak ACP over stdio, for example --acp.' : 'Use {model} where the chosen model goes.'}
                  info="Leave {model} out and use the model flag below instead if the tool prefers that."
                >
                  {(id) => (
                    <textarea
                      id={id}
                      className="input input--mono"
                      rows={4}
                      spellCheck={false}
                      value={argsText}
                      placeholder={'-p\n--output-format\ntext'}
                      onChange={(e) => {
                        setArgsText(e.target.value)
                        set({ args: lines(e.target.value) })
                      }}
                    />
                  )}
                </Field>
                {!isAcp ? (
                <Field
                  label="Arguments that allow editing (one per line)"
                  hint="Added only to runs you start yourself in a factory with a project folder. Leave empty to keep the tool read-only: it then proposes files you apply."
                  info="Without these a command-line tool that runs without a person at the keyboard is refused every file edit. Scheduled and CI-started runs never get them."
                >
                  {(id) => (
                    <textarea
                      id={id}
                      className="input input--mono"
                      rows={2}
                      spellCheck={false}
                      value={editArgsText}
                      placeholder={'--permission-mode\nacceptEdits'}
                      onChange={(e) => {
                        setEditArgsText(e.target.value)
                        set({ editArgs: lines(e.target.value) })
                      }}
                    />
                  )}
                </Field>
                ) : null}
                {!isAcp ? (
                <div className="form-row">
                  <Field label="Model flag" hint="e.g. --model. Omitted when no model is chosen.">
                    {(id) => <input id={id} className="input input--mono" value={draft.modelFlag ?? ''} placeholder="--model" spellCheck={false} onChange={(e) => set({ modelFlag: e.target.value || undefined })} />}
                  </Field>
                  <div className="field">
                    <div className="field__head">
                      <span className="field__label">How the prompt is sent</span>
                      <InfoTip topic="how the prompt is sent" text="Piped (stdin) sends the prompt into the tool's standard input; Last argument adds it at the end of the command line. Use what the tool's own docs say: most read standard input." />
                    </div>
                    <Segmented label="How the prompt is sent" value={draft.promptVia} options={[{ value: 'stdin', label: 'Piped (stdin)' }, { value: 'arg', label: 'Last argument' }]} onChange={(promptVia) => set({ promptVia })} />
                  </div>
                  <Field label="Time without output (seconds)" hint="The step stops only if the tool writes nothing for this long. 0 means never.">
                    {(id) => <NumberField id={id} min={0} max={86_400} step={30} value={draft.timeoutSec} onCommit={(timeoutSec) => set({ timeoutSec })} />}
                  </Field>
                </div>
                ) : (
                  <Field label="Time without output (seconds)" hint="The step stops only if the tool writes nothing for this long. 0 means never. Time spent waiting for your answer to a permission request does not count.">
                    {(id) => <NumberField id={id} min={0} max={86_400} step={30} value={draft.timeoutSec} onCommit={(timeoutSec) => set({ timeoutSec })} />}
                  </Field>
                )}
              </>
            ) : null}

            {isNew ? (
              <p className="faint">Add the provider first, then you can {isCli ? '' : 'store a key and '}test the connection.</p>
            ) : (
              <TestSection key={`${draft.id}-${draft.defaultModel}`} config={draft} models={discovered} ensureSaved={async () => (dirty ? save() : true)} unsaved={dirty} />
            )}
          </>
        ) : null}

        {tab === 'models' ? (
          <>
            <Field label="Default model">
              {(id) => <Combobox id={id} value={draft.defaultModel} options={discovered.options.length ? discovered.options : draft.models} loading={discovered.loading} placeholder={draft.kind === 'anthropic-api' ? 'e.g. claude-sonnet-5-5' : 'e.g. gpt-5'} onChange={(defaultModel) => set({ defaultModel })} />}
            </Field>
            {!isCli && !isNew ? (
              <DetectedModels
                models={discovered}
                saved={draft.models}
                onUse={(detected) => {
                  const next = [...new Set([...draft.models, ...detected])]
                  setModelsText(next.join('\n'))
                  set({ models: next, ...(draft.defaultModel || !detected[0] ? {} : { defaultModel: detected[0] }) })
                }}
              />
            ) : null}
            <Field label="Suggested models (one per line)" hint="Shown in model pickers. Free text is always allowed.">
              {(id) => (
                <textarea
                  id={id}
                  className="input input--mono"
                  rows={4}
                  spellCheck={false}
                  value={modelsText}
                  onChange={(e) => {
                    setModelsText(e.target.value)
                    set({ models: lines(e.target.value) })
                  }}
                />
              )}
            </Field>
          </>
        ) : null}

        {tab === 'access' ? (
          <div className="field">
            <div className="field__head">
              <span className="field__label">Command access</span>
              <InfoTip
                topic="command access"
                text={`The default for factories that do not choose their own (a factory can change it under Safety and budget on its Safety and budget tab). Lets the tool run shell commands such as your tests, and pauses for your answer on the ask-first list.${isAcp || draft.editArgs?.length ? '' : ' It needs the arguments that allow editing on the Command tab: without them the tool stays read-only.'}`}
              />
            </div>
            <CommandAccessEditor value={draft.commandAccess ?? newCommandAccess()} onChange={(commandAccess) => set({ commandAccess })} />
          </div>
        ) : null}

        {tab === 'cost' ? (
          <>
            <PricingTable rows={priceRows} onChange={setPriceRows} errors={priced.errors} models={[...new Set([draft.defaultModel, ...draft.models, ...discovered.detected].filter(Boolean))]} />
            <DailyLimitsSection draft={effective} isNew={isNew} onChange={set} />
          </>
        ) : null}
      </div>

      {error ? <div className="callout callout--error" role="alert"><Icon name="errorCircle" size={16} /><div className="callout__body">{error}</div></div> : null}

      <div className="provider-editor__actions">
        {isNew ? <Button onClick={onCancelNew}>Cancel</Button> : null}
        {!isNew ? <Button variant="danger" icon="trash" loading={removing.busy !== undefined} onClick={() => void removing.run('remove', remove)}>{draft.builtin ? 'Remove from list' : 'Delete'}</Button> : null}
        <span className="spacer" />
        {dirty && !isNew ? <span className="faint">Unsaved changes</span> : null}
        <Button variant="primary" loading={saving} disabled={!dirty || !priced.valid} onClick={() => void save()}>{isNew ? 'Add provider' : 'Save changes'}</Button>
      </div>
    </div>
  )
}

/** What the provider's own endpoint says it serves, with a way to look again and to keep the list as suggestions. */
function DetectedModels({ models, saved, onUse }: { models: ModelOptions; saved: readonly string[]; onUse(detected: string[]): void }) {
  const fresh = models.detected.filter((id) => !saved.includes(id))
  return (
    <section className="provider-section" aria-labelledby="detected-heading">
      <div className="row">
        <SectionHeading id="detected-heading" className="provider-section__title" topic="detected models" tip="Asked of this provider's own endpoint with the saved settings. Nothing is sent but the request for the list.">Detected models</SectionHeading>
        <Button icon="refresh" loading={models.loading} onClick={models.refresh}>Refresh</Button>
      </div>
      {models.detected.length > 0 ? (
        <>
          <p className="field__hint">{models.detected.length} found · {fresh.length === 0 ? 'all are already in your suggestions.' : `${fresh.length} not yet in your suggestions.`}</p>
          <div className="row">
            <Button disabled={fresh.length === 0} onClick={() => onUse(fresh)}>Add to suggestions</Button>
          </div>
        </>
      ) : (
        <p className="field__hint">{models.loading ? 'Detecting models…' : (models.message ?? 'No models reported. Type a model name below.')}</p>
      )}
    </section>
  )
}
