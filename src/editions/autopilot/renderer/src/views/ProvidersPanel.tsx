import { useEffect, useState } from 'react'
import { Badge, Button, Callout, FieldInput, FormField, SecretField, SuggestInput, SwitchField } from '@nevespvasco/dark-ui-kit'
import type { DoctorCheck, ProviderConfig, ProviderKind, ProviderTestResult, ProviderView } from '@shared/domain'
import { isCommandProvider, isProviderAdded, listedProviders, newId } from '@shared/domain-helpers'
import { testFailureHint } from '@shared/provider-hints'
import { api } from '../api'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { errorText, useLoad } from '../hooks'

/** The shipped providers are offered first; these four are for anything else. */
const CUSTOM: { kind: ProviderKind; label: string; why: string }[] = [
  { kind: 'anthropic-api', label: 'Custom Anthropic-compatible API', why: 'A service that speaks the Anthropic API. Needs a key.' },
  { kind: 'openai-compatible', label: 'Custom OpenAI-compatible API', why: 'Any service that speaks the OpenAI API, hosted or local. Needs the base URL.' },
  { kind: 'cli', label: 'Custom CLI tool', why: 'Any command-line tool that reads a prompt and prints an answer.' },
  { kind: 'acp', label: 'Custom ACP agent', why: 'Any agent that speaks the Agent Client Protocol over stdio.' }
]

function blankProvider(kind: ProviderKind): ProviderConfig {
  const base = {
    id: newId('provider'),
    name: '',
    kind,
    enabled: true,
    description: '',
    defaultModel: '',
    models: [],
    requiresKey: true,
    args: [],
    promptVia: 'stdin' as const,
    timeoutSec: 900,
    builtin: false
  }
  if (kind === 'anthropic-api') return { ...base, baseUrl: 'https://api.anthropic.com' } as ProviderConfig
  if (kind === 'openai-compatible') return { ...base, baseUrl: '' } as ProviderConfig
  return { ...base, command: '', requiresKey: false } as ProviderConfig
}

/** Saving a provider sends its config back: the view's `hasSecret` is not part of it. */
function toConfig(provider: ProviderView): ProviderConfig {
  const { hasSecret: _hasSecret, ...config } = provider
  return config
}

interface Standing {
  ready: boolean
  label: string
  tone: 'success' | 'warning' | 'neutral'
}

/** Whether a provider can run now, from what the setup check found and the last test. A key is only known to exist, not to work, until it is tested. */
function standing(provider: ProviderView, checks: readonly DoctorCheck[], test: ProviderTestResult | undefined): Standing {
  if (!provider.enabled) return { ready: false, label: 'Disabled', tone: 'neutral' }
  if (test) return test.ok ? { ready: true, label: 'Connected', tone: 'success' } : { ready: false, label: 'Test failed', tone: 'warning' }
  if (isCommandProvider(provider)) {
    if (!provider.command?.trim()) return { ready: false, label: 'No command set', tone: 'warning' }
    const check = checks.find((c) => c.id === `cli:${provider.id}`)
    if (check && check.status !== 'ok') return { ready: false, label: 'Not installed', tone: 'warning' }
    return { ready: true, label: check ? 'Installed' : 'Ready', tone: 'success' }
  }
  return !provider.requiresKey || provider.hasSecret ? { ready: true, label: 'Ready', tone: 'success' } : { ready: false, label: 'No API key', tone: 'warning' }
}

export function ProvidersPanel() {
  const list = useLoad(() => api.providers.list())
  const checks = useLoad(() => api.app.doctor())
  const settings = useLoad(() => api.settings.get())
  const [draft, setDraft] = useState<ProviderConfig | undefined>()
  const [problem, setProblem] = useState<string | undefined>()

  const guard = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action()
      setProblem(undefined)
      await Promise.all([list.reload(), settings.reload()])
    } catch (error) {
      setProblem(errorText(error))
    }
  }
  const all = list.data ?? []
  const listed = listedProviders(all)
  const presets = all.filter((p) => !isProviderAdded(p))
  const defaultId = settings.data?.defaultProviderId

  /** The first provider that is added becomes the default, so a run never starts with none chosen. */
  const afterAdd = async (id: string): Promise<void> => {
    if (!defaultId) await api.settings.set({ defaultProviderId: id })
  }
  const addPreset = (preset: ProviderView): Promise<void> =>
    guard(async () => {
      await api.providers.save({ ...toConfig(preset), added: true, enabled: true })
      await afterAdd(preset.id)
    })
  const saveDraft = (): Promise<void> =>
    guard(async () => {
      if (!draft) return
      const { baseUrl, command, defaultModel } = draft
      const saved = await api.providers.save({
        ...draft,
        name: draft.name.trim(),
        defaultModel: defaultModel.trim(),
        models: defaultModel.trim() ? [defaultModel.trim()] : [],
        ...(baseUrl?.trim() ? { baseUrl: baseUrl.trim() } : {}),
        ...(command?.trim() ? { command: command.trim() } : {})
      })
      await afterAdd(saved.id)
      setDraft(undefined)
    })

  return (
    <section className="ap-card" aria-label="Providers">
      <h2>Providers</h2>
      <p className="ap-muted">Where the models come from: an API key, a CLI you are signed in to, or an ACP agent.</p>
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      {list.loading ? <p className="ap-muted" role="status">Loading…</p> : null}
      {list.error ? <Callout tone="danger">Could not read the providers: {list.error}</Callout> : null}
      {list.data && listed.length === 0 ? <Callout tone="warning">No provider yet. Pick one below: nothing can run without it.</Callout> : null}
      <ul className="ap-list">
        {listed.map((p) => (
          <ProviderRow
            key={p.id}
            provider={p}
            checks={checks.data ?? []}
            isDefault={defaultId === p.id}
            onSave={(next) => guard(() => api.providers.save(next))}
            onChanged={() => guard(async () => undefined)}
            onMakeDefault={() => guard(() => api.settings.set({ defaultProviderId: p.id }))}
            // A shipped provider goes back to the "add" list; one you made is deleted.
            onRemove={() => guard(() => (p.builtin ? api.providers.save({ ...toConfig(p), added: false, enabled: false }) : api.providers.delete(p.id)))}
          />
        ))}
      </ul>

      <h3>Add a provider</h3>
      {presets.length > 0 ? (
        <>
          <p className="ap-faint">Ready to use: one press adds it.</p>
          <ul className="ap-choices" aria-label="Providers you can add">
            {presets.map((preset) => (
              <li key={preset.id}>
                <button type="button" className="ap-choice" onClick={() => void addPreset(preset)}>
                  <span className="ap-choice__head">
                    <span className="ap-choice__name">{preset.name}</span>
                    <Badge size="sm">{isCommandProvider(preset) ? 'Command' : preset.requiresKey === false ? 'No key' : 'API key'}</Badge>
                  </span>
                  <span className="ap-choice__why">{preset.description}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="ap-faint">{presets.length > 0 ? 'Or set up your own:' : 'Set up your own:'}</p>
      <ul className="ap-choices" aria-label="Custom providers">
        {CUSTOM.map(({ kind, label, why }) => (
          <li key={kind}>
            <button type="button" className="ap-choice" aria-pressed={draft?.kind === kind} onClick={() => setDraft(blankProvider(kind))}>
              <span className="ap-choice__head"><span className="ap-choice__name">{label}</span></span>
              <span className="ap-choice__why">{why}</span>
            </button>
          </li>
        ))}
      </ul>
      {draft ? <NewProvider draft={draft} onChange={(patch) => setDraft({ ...draft, ...patch } as ProviderConfig)} onCancel={() => setDraft(undefined)} onSubmit={() => void saveDraft()} /> : null}
    </section>
  )
}

function NewProvider({ draft, onChange, onCancel, onSubmit }: { draft: ProviderConfig; onChange(patch: Partial<ProviderConfig>): void; onCancel(): void; onSubmit(): void }) {
  const command = isCommandProvider(draft)
  const needsUrl = draft.kind === 'openai-compatible'
  const ready = !!draft.name.trim() && (!needsUrl || !!draft.baseUrl?.trim()) && (!command || !!draft.command?.trim())
  return (
    <form className="ap-card ap-form" aria-label="New provider" onSubmit={(e) => { e.preventDefault(); if (ready) onSubmit() }}>
      <FormField label="Name" required>
        <FieldInput autoFocus value={draft.name} onChange={(e) => onChange({ name: e.target.value })} />
      </FormField>
      {draft.kind === 'anthropic-api' || needsUrl ? (
        <FormField label="Base URL" required={needsUrl} hint={draft.kind === 'anthropic-api' ? 'The address of the API, with no path.' : 'Usually ends in /v1. A local server such as Ollama is http://localhost:11434/v1.'}>
          <FieldInput value={draft.baseUrl ?? ''} placeholder="https://" onChange={(e) => onChange({ baseUrl: e.target.value })} />
        </FormField>
      ) : null}
      {command ? (
        <FormField label="Command" required hint="Executable name on your PATH, or an absolute path.">
          <FieldInput value={draft.command ?? ''} placeholder={draft.kind === 'acp' ? 'claude-agent-acp' : 'claude'} onChange={(e) => onChange({ command: e.target.value })} />
        </FormField>
      ) : null}
      <FormField label="Default model" optionalLabel="Optional">
        <FieldInput value={draft.defaultModel} onChange={(e) => onChange({ defaultModel: e.target.value })} />
      </FormField>
      {!command ? <SwitchField label="This provider needs an API key (turn off for local servers such as Ollama)" checked={draft.requiresKey} onCheckedChange={(requiresKey) => onChange({ requiresKey })} /> : null}
      <div className="ap-actions">
        <Button size="sm" variant="secondary" type="button" onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" disabled={!ready}>Add provider</Button>
      </div>
    </form>
  )
}

interface RowProps {
  provider: ProviderView
  checks: readonly DoctorCheck[]
  isDefault: boolean
  onSave(next: ProviderConfig): Promise<void>
  onChanged(): Promise<void>
  onMakeDefault(): Promise<void>
  onRemove(): Promise<void>
}

function ProviderRow({ provider, checks, isDefault, onSave, onChanged, onMakeDefault, onRemove }: RowProps) {
  const command = isCommandProvider(provider)
  const [secret, setSecret] = useState('')
  const [model, setModel] = useState(provider.defaultModel)
  const [busy, setBusy] = useState<'key' | 'test' | undefined>()
  const [result, setResult] = useState<ProviderTestResult | undefined>()
  const [keyNote, setKeyNote] = useState<{ ok: boolean; message: string } | undefined>()
  const [asking, setAsking] = useState<'key' | 'remove' | undefined>()
  // What the provider's own endpoint offers, next to the models saved on it. A command has no endpoint to ask.
  const detected = useLoad(() => (command ? Promise.resolve(undefined) : api.providers.listModels(provider.id)), [provider.id, provider.hasSecret, provider.baseUrl])
  const options = [...new Set([...(detected.data?.source === 'remote' ? detected.data.models : []), ...provider.models])]
  useEffect(() => {
    if (!model && options[0]) setModel(options[0])
  }, [model, options])
  const state = standing(provider, checks, result)

  const test = async (): Promise<ProviderTestResult> => {
    try {
      return await api.providers.test(provider.id, model.trim() || undefined)
    } catch (error) {
      return { ok: false, message: errorText(error) }
    }
  }
  const runTest = async (): Promise<void> => {
    setBusy('test')
    setResult(undefined)
    setResult(await test())
    setBusy(undefined)
  }
  /** Store the key, then prove it works at once: a key that was pasted wrongly is found here, not in the middle of a run. */
  const saveKey = async (): Promise<void> => {
    if (!secret.trim() || busy) return
    setBusy('key')
    setKeyNote(undefined)
    try {
      await api.providers.setSecret(provider.id, secret.trim())
      setSecret('')
      await onChanged()
      const checked = await test()
      setResult(checked)
      setKeyNote({ ok: checked.ok, message: checked.ok ? 'The key works.' : checked.message })
    } catch (error) {
      setKeyNote({ ok: false, message: errorText(error) })
    } finally {
      setBusy(undefined)
    }
  }
  const forgetKey = async (): Promise<void> => {
    setKeyNote(undefined)
    setResult(undefined)
    await api.providers.clearSecret(provider.id)
    await onChanged()
  }
  const hint = result && !result.ok ? testFailureHint(result.message) : undefined

  return (
    <li className="ap-card ap-provider">
      <div className="ap-provider__head">
        <strong>{provider.name}</strong>
        <Badge size="sm" variant={state.tone} dot>{state.label}</Badge>
        {isDefault ? <Badge size="sm" variant="accent">Default</Badge> : null}
        <span className="ap-faint ap-provider__meta">{command ? provider.command : provider.kind === 'anthropic-api' ? 'Anthropic API' : 'OpenAI-compatible API'}</span>
        <SwitchField label={<span className="sr-only">{provider.name} enabled</span>} aria-label={`${provider.name} enabled`} className="ap-provider__switch" checked={provider.enabled} onCheckedChange={(enabled) => void onSave({ ...toConfig(provider), enabled })} />
      </div>

      {!command && provider.requiresKey !== false ? (
        <div className="ap-row">
          <div className="ap-grow">
            <SecretField
              mono
              labels={{ show: 'Show key', hide: 'Hide key' }}
              aria-label={provider.hasSecret ? `Replace the API key for ${provider.name}` : `API key for ${provider.name}`}
              placeholder={provider.hasSecret ? 'Paste a new key to replace the saved one' : 'Paste your API key'}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveKey()
                else if (e.key === 'Escape' && secret) setSecret('')
              }}
            />
          </div>
          <Button size="sm" variant="primary" loading={busy === 'key'} disabled={!secret.trim()} onClick={() => void saveKey()}>Save and test key</Button>
          {provider.hasSecret ? <Button size="sm" variant="danger" onClick={() => setAsking('key')}>Remove key</Button> : null}
        </div>
      ) : null}
      {keyNote ? <Callout tone={keyNote.ok ? 'success' : 'danger'}>{keyNote.message}</Callout> : null}

      <div className="ap-row">
        <div className="ap-grow">
          <SuggestInput mono value={model} onValueChange={setModel} options={options} loading={detected.loading && !command} placeholder="Model (optional)" aria-label={`Model to test for ${provider.name}`} />
        </div>
        <Button size="sm" loading={busy === 'test'} onClick={() => void runTest()}>Test connection</Button>
        {!isDefault && provider.enabled ? <Button size="sm" variant="secondary" onClick={() => void onMakeDefault()}>Make default</Button> : null}
        <Button size="sm" variant="danger" onClick={() => setAsking('remove')}>{provider.builtin ? 'Remove' : 'Delete'}</Button>
      </div>
      <ConfirmDialog
        open={asking === 'key'}
        title={`Remove the key for ${provider.name}?`}
        description="Runs that use it fail until you add a key again."
        confirmLabel="Remove key"
        danger
        onConfirm={forgetKey}
        onClose={() => setAsking(undefined)}
      />
      <ConfirmDialog
        open={asking === 'remove'}
        title={provider.builtin ? `Remove ${provider.name} from the list?` : `Delete ${provider.name}?`}
        description={provider.builtin ? 'You can add it back from the list of providers you can add.' : 'Tasks that use it stop running until another provider is chosen. Its saved key is removed too.'}
        confirmLabel={provider.builtin ? 'Remove' : 'Delete'}
        danger
        onConfirm={onRemove}
        onClose={() => setAsking(undefined)}
      />
      {!command && detected.data && !detected.data.ok && options.length === 0 && detected.data.message ? <p className="ap-faint">{detected.data.message}</p> : null}

      {result ? (
        <Callout tone={result.ok ? 'success' : 'danger'} title={<>{result.ok ? 'Connected' : 'Connection failed'}{result.latencyMs !== undefined ? <span className="ap-faint"> · {result.latencyMs} ms</span> : null}</>}>
          <div>{result.message}</div>
          {hint ? <p className="ap-faint"><strong>Fix:</strong> {hint}</p> : null}
        </Callout>
      ) : null}
    </li>
  )
}
