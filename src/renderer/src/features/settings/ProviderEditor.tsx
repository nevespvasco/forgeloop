import { useMemo, useState } from 'react'
import type { ProviderConfig, ProviderTestResult, ProviderView } from '@shared/domain'
import { isClaudeCli, newCommandAccess } from '@shared/domain-helpers'
import { providerLimit, type SpendLine } from '@shared/spend'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { Combobox } from '@/components/Combobox'
import { Field, NumberField, Segmented, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { LimitInput } from '@/components/LimitInput'
import { SpendMeters } from '@/components/SpendMeters'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { CommandAccessEditor } from '../factories/CommandAccessEditor'
import { useRuns } from '@/state/runs'
import { FALLBACK_MODEL, parsePriceRows, rowsFromPricing, type PriceRow } from '@/lib/pricing'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { InfoTip } from '@/components/InfoTip'

interface Props {
  provider: ProviderView | ProviderConfig
  isNew: boolean
  onSaved(provider: ProviderView): void
  onCancelNew(): void
  onDeleted(): void
}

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
      <h3 id="pricing-heading" className="provider-section__title">Pricing</h3>
      <p className="muted">
        US dollars per <strong>million</strong> tokens, used to estimate run cost.{' '}
        <InfoTip topic="pricing" text="Prices also enforce factory budgets. Use * as the model for a fallback price. With no rows, runs on this provider are unpriced and show no cost." />
      </p>
      {rows.length > 0 ? (
        <table className="pricing">
          <caption className="sr-only">Price per million tokens by model</caption>
          <thead>
            <tr>
              <th scope="col">Model</th>
              <th scope="col">Input $/MTok</th>
              <th scope="col">Output $/MTok</th>
              <th scope="col"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const e = errors[index]
              return (
                <tr key={index}>
                  <td>
                    <input
                      className="input input--mono"
                      aria-label={`Model for row ${index + 1}`}
                      aria-invalid={e?.model ? true : undefined}
                      value={row.model}
                      placeholder="model id or *"
                      spellCheck={false}
                      list="pricing-models"
                      onChange={(ev) => patch(index, { model: ev.target.value })}
                    />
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
                    <IconButton icon="trash" label={`Remove price row ${index + 1}`} size="sm" onClick={() => onChange(rows.filter((_, i) => i !== index))} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : (
        <p className="faint">No prices set: cost is not estimated for this provider.</p>
      )}
      <datalist id="pricing-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
      <div className="row">
        <Button size="sm" icon="plus" onClick={() => onChange([...rows, { model: unpriced[0] ?? '', input: '', output: '' }])}>Add model</Button>
        {!hasFallback ? <Button size="sm" variant="ghost" onClick={() => onChange([...rows, { model: FALLBACK_MODEL, input: '', output: '' }])}>Add fallback (*)</Button> : null}
      </div>
    </section>
  )
}

function SecretSection({ provider }: { provider: ProviderView }) {
  const upsert = useCatalog((s) => s.upsertProvider)
  const [secret, setSecret] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)

  const run = async (task: () => Promise<ProviderView>, done: string): Promise<void> => {
    setBusy(true)
    try {
      upsert(await task())
      setSecret('')
      toast.success(done)
    } catch (error) {
      toast.error('Could not update the key', errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="provider-section" aria-labelledby="secret-heading">
      <div className="row">
        <h3 id="secret-heading" className="provider-section__title">API key</h3>
        {provider.hasSecret ? <Badge tone="success" icon="lock">Key stored securely</Badge> : <Badge tone={provider.requiresKey ? 'warning' : 'neutral'} icon="key">{provider.requiresKey ? 'No key stored' : 'No key (not required)'}</Badge>}
      </div>
      <p className="muted">
        Keys go straight to your OS keychain and are never shown again.{' '}
        <InfoTip topic="API keys" text="A key is never written to settings files and never exported." />
      </p>
      <div className="row">
        <input
          className="input input--mono"
          type={visible ? 'text' : 'password'}
          aria-label={provider.hasSecret ? 'Replace API key' : 'API key'}
          placeholder={provider.hasSecret ? 'Paste a new key to replace the stored one' : 'Paste your API key'}
          autoComplete="off"
          spellCheck={false}
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && secret.trim()) void run(() => api.providers.setSecret(provider.id, secret.trim()), 'Key stored')
            else if (e.key === 'Escape' && secret) {
              e.stopPropagation()
              setSecret('')
            }
          }}
        />
        <IconButton icon={visible ? 'eyeOff' : 'eye'} label={visible ? 'Hide key' : 'Show key'} active={visible} onClick={() => setVisible((v) => !v)} />
        <Button variant="primary" icon="lock" loading={busy} disabled={secret.trim() === ''} onClick={() => void run(() => api.providers.setSecret(provider.id, secret.trim()), 'Key stored')}>
          Save key
        </Button>
        {provider.hasSecret ? (
          <Button variant="danger" disabled={busy} onClick={() => void run(() => api.providers.clearSecret(provider.id), 'Key removed')}>Remove</Button>
        ) : null}
      </div>
    </section>
  )
}

function TestSection({ config, ensureSaved }: { config: ProviderConfig; ensureSaved(): Promise<boolean> }) {
  const [model, setModel] = useState(config.defaultModel)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<ProviderTestResult>()

  const test = async (): Promise<void> => {
    setTesting(true)
    setResult(undefined)
    try {
      if (!(await ensureSaved())) return
      setResult(await api.providers.test(config.id, model.trim() || undefined))
    } catch (error) {
      setResult({ ok: false, message: errorMessage(error) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <section className="provider-section" aria-labelledby="test-heading">
      <h3 id="test-heading" className="provider-section__title">Test connection</h3>
      <p className="muted">Sends a tiny prompt with the saved settings{config.kind === 'cli' ? ' after probing the command' : ''}.</p>
      <div className="row">
        <div className="provider-section__model">
          <Combobox value={model} onChange={setModel} options={config.models} placeholder="Model (optional)" aria-label="Model to test" />
        </div>
        <Button icon="zap" loading={testing} onClick={() => void test()}>Test connection</Button>
      </div>
      {result ? (
        <div className={`callout ${result.ok ? 'callout--success' : 'callout--error'}`} role={result.ok ? 'status' : 'alert'}>
          <Icon name={result.ok ? 'checkCircle' : 'errorCircle'} size={16} />
          <div className="callout__body">
            <div className="callout__title">
              {result.ok ? 'Connected' : 'Connection failed'}
              {result.latencyMs !== undefined ? <span className="faint"> · {result.latencyMs} ms</span> : null}
            </div>
            <div>{result.message}</div>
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
  const line: SpendLine = { ...(used ?? { costUsd: 0, tokens: 0, unpricedTokens: 0, runs: 0 }), scope: 'provider', providerId: draft.id, name: draft.name, limit: providerLimit(draft) }
  return (
    <section className="provider-section" aria-labelledby="provider-daily-heading">
      <h3 id="provider-daily-heading" className="provider-section__title">Daily limits</h3>
      <p className="muted">
        Counted from local midnight for this provider alone.{' '}
        <InfoTip topic="this provider's daily limits" text="These come on top of the limits for all providers in Settings → General. A run that would call this provider is refused once one is reached. The token limit also works without prices, for example for a CLI on a subscription." />
      </p>
      <div className="form-row">
        <Field label="Daily budget (USD)" hint={draft.pricing ? 'Estimated cost today. Empty means no limit.' : 'Needs prices above: without them nothing is counted.'}>
          {(id) => <LimitInput id={id} label="The daily budget" prefix="$" value={draft.dailyBudgetUsd} placeholder="No limit" onCommit={(dailyBudgetUsd) => onChange({ dailyBudgetUsd })} />}
        </Field>
        <Field label="Daily tokens" hint="Input and output tokens today. Empty means no limit.">
          {(id) => <LimitInput id={id} label="The daily token limit" integer value={draft.dailyMaxTokens} placeholder="No limit" onCommit={(dailyMaxTokens) => onChange({ dailyMaxTokens })} />}
        </Field>
      </div>
      {!isNew && today.data ? <SpendMeters line={line} /> : null}
    </section>
  )
}

export function ProviderEditor({ provider, isNew, onSaved, onCancelNew, onDeleted }: Props) {
  const upsert = useCatalog((s) => s.upsertProvider)
  const removeProvider = useCatalog((s) => s.removeProvider)
  const defaultId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const [draft, setDraft] = useState<ProviderConfig>(() => toConfig(provider))
  const [modelsText, setModelsText] = useState(draft.models.join('\n'))
  const [priceRows, setPriceRows] = useState<PriceRow[]>(() => rowsFromPricing(draft.pricing))
  const priced = useMemo(() => parsePriceRows(priceRows), [priceRows])
  const [argsText, setArgsText] = useState(draft.args.join('\n'))
  const [editArgsText, setEditArgsText] = useState((draft.editArgs ?? []).join('\n'))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  // `draft.pricing` is whatever the (validated) table currently says; an empty table means "unpriced".
  const effective: ProviderConfig = { ...draft, pricing: priced.pricing }
  const normalize = (c: ProviderConfig): ProviderConfig => ({ ...c, pricing: c.pricing && Object.keys(c.pricing).length > 0 ? c.pricing : undefined })
  const stored = isNew ? undefined : normalize(toConfig(provider))
  const dirty = isNew || JSON.stringify(stored) !== JSON.stringify(normalize(effective))
  const set = (patch: Partial<ProviderConfig>): void => setDraft((d) => ({ ...d, ...patch }))
  const isCli = draft.kind === 'cli'
  const view = provider as ProviderView

  const save = async (): Promise<boolean> => {
    if (!draft.name.trim()) {
      setError('Give the provider a name.')
      return false
    }
    if (!priced.valid) {
      setError('Fix the highlighted prices in the pricing table first.')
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

  const wasDefault = defaultId === draft.id

  /** A shipped preset leaves the list (and the default) but stays available in the Add provider menu; a custom one is deleted. */
  const remove = async (): Promise<void> => {
    const builtin = draft.builtin
    const ok = await confirm({
      title: builtin ? `Remove “${draft.name}” from the list?` : `Delete “${draft.name}”?`,
      message: `${builtin ? 'You can add it again from Add provider. Its stored API key is kept.' : 'Its stored API key is removed too.'} Factories that use it fall back to the app default.${wasDefault ? ' It is the default provider, so no default is set afterwards.' : ''}`,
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
      if (wasDefault) await saveSettings({ defaultProviderId: undefined })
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
          <p className="muted">{draft.kind === 'anthropic-api' ? 'Anthropic API' : draft.kind === 'openai-compatible' ? 'OpenAI-compatible API' : 'CLI tool'}{draft.builtin ? ' · built in' : ''}</p>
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

      <div className="stack">
        <Switch checked={draft.enabled} onChange={(enabled) => set({ enabled })} label="Enabled" description="Disabled providers are hidden from pickers." />
        <div className="form-row">
          <Field label="Name">{(id) => <input id={id} className="input" value={draft.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
          <Field label="Description">{(id) => <input id={id} className="input" value={draft.description} onChange={(e) => set({ description: e.target.value })} />}</Field>
        </div>

        {isCli ? (
          <>
            <Field label="Command" hint="Executable name on your PATH, or an absolute path.">
              {(id) => <input id={id} className="input input--mono" value={draft.command ?? ''} placeholder="claude" spellCheck={false} onChange={(e) => set({ command: e.target.value })} />}
            </Field>
            <Field
              label="Arguments (one per line)"
              hint={<>Use <code>{'{model}'}</code> where the chosen model goes.</>}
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
            {isClaudeCli(draft) ? (
              <div className="field">
                <span className="field__label">Command access</span>
                <p className="field__hint">
                  The default for factories that do not choose their own (a factory can change it under Safety and budget on its Design tab). Lets the tool run shell commands such as your tests, and pauses for your answer on the ask-first list.
                  {draft.editArgs?.length ? '' : ' It needs the arguments that allow editing above: without them the tool stays read-only.'}
                </p>
                <CommandAccessEditor value={draft.commandAccess ?? newCommandAccess()} onChange={(commandAccess) => set({ commandAccess })} />
              </div>
            ) : null}
            <div className="form-row">
              <Field label="Model flag" hint="e.g. --model. Omitted when no model is chosen.">
                {(id) => <input id={id} className="input input--mono" value={draft.modelFlag ?? ''} placeholder="--model" spellCheck={false} onChange={(e) => set({ modelFlag: e.target.value || undefined })} />}
              </Field>
              <div className="field">
                <span className="field__label">Prompt delivery</span>
                <Segmented label="Prompt delivery" value={draft.promptVia} options={[{ value: 'stdin', label: 'Standard input' }, { value: 'arg', label: 'Last argument' }]} onChange={(promptVia) => set({ promptVia })} />
              </div>
              <Field label="Timeout (seconds)" hint="0 means no timeout.">
                {(id) => <NumberField id={id} min={0} max={86_400} step={30} value={draft.timeoutSec} onCommit={(timeoutSec) => set({ timeoutSec })} />}
              </Field>
            </div>
          </>
        ) : (
          <>
            <Field label="Base URL">
              {(id) => <input id={id} className="input input--mono" value={draft.baseUrl ?? ''} spellCheck={false} placeholder="https://api.example.com/v1" onChange={(e) => set({ baseUrl: e.target.value })} />}
            </Field>
            <div className="form-row">
              <Field label="Default model">
                {(id) => <Combobox id={id} value={draft.defaultModel} options={draft.models} placeholder="e.g. claude-sonnet-4-5" onChange={(defaultModel) => set({ defaultModel })} />}
              </Field>
              <Field label="Suggested models (one per line)" hint="Shown in model pickers. Free text is always allowed.">
                {(id) => (
                  <textarea
                    id={id}
                    className="input input--mono"
                    rows={3}
                    spellCheck={false}
                    value={modelsText}
                    onChange={(e) => {
                      setModelsText(e.target.value)
                      set({ models: lines(e.target.value) })
                    }}
                  />
                )}
              </Field>
            </div>
            <Switch checked={draft.requiresKey} onChange={(requiresKey) => set({ requiresKey })} label="Requires an API key" description="Turn off for local servers such as Ollama." />
          </>
        )}

        <PricingTable rows={priceRows} onChange={setPriceRows} errors={priced.errors} models={[...new Set([draft.defaultModel, ...draft.models].filter(Boolean))]} />

        <DailyLimitsSection draft={effective} isNew={isNew} onChange={set} />

        {error ? <div className="callout callout--error" role="alert"><Icon name="errorCircle" size={16} /><div className="callout__body">{error}</div></div> : null}

        <div className="provider-editor__actions">
          {isNew ? <Button onClick={onCancelNew}>Cancel</Button> : null}
          {!isNew ? <Button variant="danger" icon="trash" onClick={() => void remove()}>{draft.builtin ? 'Remove from list' : 'Delete'}</Button> : null}
          <span className="spacer" />
          {dirty && !isNew ? <span className="faint">Unsaved changes</span> : null}
          <Button variant="primary" loading={saving} disabled={!dirty || !priced.valid} onClick={() => void save()}>{isNew ? 'Add provider' : 'Save changes'}</Button>
        </div>
      </div>

      {!isNew ? (
        <>
          {!isCli ? <SecretSection provider={view} /> : null}
          <TestSection key={`${draft.id}-${draft.defaultModel}`} config={draft} ensureSaved={async () => (dirty ? save() : true)} />
        </>
      ) : (
        <p className="faint">Add the provider first, then you can store a key and test the connection.</p>
      )}
    </div>
  )
}
