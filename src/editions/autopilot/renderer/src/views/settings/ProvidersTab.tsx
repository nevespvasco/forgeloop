import { useState } from 'react'
import { Badge, Callout, Dialog, DialogContent, FieldInput, FormField, SecretField, SuggestInput } from 'aifactory-ui'
import type { DoctorCheck, ProviderConfig, ProviderKind, ProviderTestResult, ProviderView } from '@shared/domain'
import { isCommandProvider, isProviderAdded, listedProviders, newId } from '@shared/domain-helpers'
import { testFailureHint } from '@shared/provider-hints'
import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button, ErrorNote, Loading, MoreMenu, Row, Section, Status, SwitchRow } from '../../components/ui'
import { errorText, useLoad } from '../../hooks'
import { nextDefault, providerStanding } from '../../lib/settings'
import { useReportUnsaved } from '../../lib/unsaved'
import { KeyStorageNote } from './KeyStorageNote'

/** The shipped providers are offered first; these three are for anything else. */
const CUSTOM: { kind: ProviderKind; label: string; why: string }[] = [
  { kind: 'anthropic-api', label: 'Anthropic-compatible API', why: 'A service that speaks the Anthropic API.' },
  { kind: 'openai-compatible', label: 'OpenAI-compatible API', why: 'Any service that speaks the OpenAI API, hosted or on this computer.' },
  { kind: 'cli', label: 'Command line tool', why: 'Any tool that reads a prompt and prints an answer.' }
]

function blankProvider(kind: ProviderKind): ProviderConfig {
  const base = { id: newId('provider'), name: '', kind, enabled: true, description: '', defaultModel: '', models: [], requiresKey: true, args: [], promptVia: 'stdin' as const, timeoutSec: 900, builtin: false }
  if (kind === 'anthropic-api') return { ...base, baseUrl: 'https://api.anthropic.com' } as ProviderConfig
  if (kind === 'openai-compatible') return { ...base, baseUrl: '' } as ProviderConfig
  return { ...base, command: '', requiresKey: false } as ProviderConfig
}

/** Saving a provider sends its config back: the view's `hasSecret` is not part of it. */
function toConfig(provider: ProviderView): ProviderConfig {
  const { hasSecret: _hasSecret, ...config } = provider
  return config
}

const askTest = async (id: string, model?: string): Promise<ProviderTestResult> => {
  try {
    return await api.providers.test(id, model?.trim() || undefined)
  } catch (error) {
    return { ok: false, message: errorText(error) }
  }
}

/** Where the models come from: what is set up, then what can be added. */
export function ProvidersTab() {
  const list = useLoad(() => api.providers.list())
  const checks = useLoad(() => api.app.doctor())
  const settings = useLoad(() => api.settings.get())
  const [editing, setEditing] = useState<{ provider: ProviderConfig; saved?: ProviderView } | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const [tests, setTests] = useState<Record<string, ProviderTestResult | undefined>>({})

  const all = list.data ?? []
  const listed = listedProviders(all)
  // The autonomous edition has no one to answer an agent's questions, so ACP agents are not offered here.
  const presets = all.filter((p) => !isProviderAdded(p) && p.kind !== 'acp')
  const defaultId = settings.data?.defaultProviderId
  const reload = async (): Promise<void> => void (await Promise.all([list.reload(), settings.reload(), checks.reload()]))
  const setTest = (id: string, result: ProviderTestResult | undefined): void => setTests((t) => ({ ...t, [id]: result }))

  const guard = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action()
      setProblem(undefined)
    } catch (error) {
      setProblem(errorText(error))
    }
    await reload()
  }
  /** The first provider that is added becomes the default, so a run never starts with none chosen. */
  const afterAdd = async (id: string): Promise<void> => {
    if (!listed.some((p) => p.id === defaultId)) await api.settings.set({ defaultProviderId: id })
  }
  const addPreset = (preset: ProviderView): Promise<void> =>
    guard(async () => {
      const saved = await api.providers.save({ ...toConfig(preset), added: true, enabled: true })
      await afterAdd(preset.id)
      if (preset.requiresKey && !preset.hasSecret && !isCommandProvider(preset)) setEditing({ provider: toConfig(saved), saved })
    })
  /** Another provider takes over as the default when this one leaves. */
  const handOver = async (id: string): Promise<void> => {
    const next = id === defaultId ? nextDefault(listed, id) : undefined
    if (next) await api.settings.set({ defaultProviderId: next })
  }
  // A shipped provider goes back to the "add" list; one the person made is deleted, with its key.
  const remove = async (p: ProviderView): Promise<void> => {
    await (p.builtin ? api.providers.save({ ...toConfig(p), added: false, enabled: false }) : api.providers.delete(p.id))
    await handOver(p.id)
    setTest(p.id, undefined)
    await reload()
  }

  if (list.error) return <ErrorNote title="Could not read the providers" onRetry={() => void list.reload()}>{list.error}</ErrorNote>
  if (!list.data) return <Loading label="Loading the providers" />
  return (
    <>
      {problem ? <ErrorNote onDismiss={() => setProblem(undefined)}>{problem}</ErrorNote> : null}
      {listed.length === 0 ? (
        <Callout tone="warning" title="No provider yet">Pick one below: nothing can run without it.</Callout>
      ) : (
        <Section title="Your providers" hint="Where the models come from. Tasks use the default one.">
          <ul>
            {listed.map((p) => (
              <ProviderLine
                key={p.id}
                provider={p}
                checks={checks.data}
                isDefault={defaultId === p.id}
                result={tests[p.id]}
                onResult={(r) => setTest(p.id, r)}
                onEdit={() => setEditing({ provider: toConfig(p), saved: p })}
                onSwitch={(enabled) => guard(() => api.providers.save({ ...toConfig(p), enabled }))}
                onMakeDefault={() => guard(() => api.settings.set({ defaultProviderId: p.id }))}
                onRemoveKey={async () => {
                  await api.providers.clearSecret(p.id)
                  setTest(p.id, undefined)
                  await reload()
                }}
                onRemove={() => remove(p)}
              />
            ))}
          </ul>
        </Section>
      )}

      {presets.length > 0 ? (
        <Section title="Add a provider">
          <ul aria-label="Providers you can add">
            {presets.map((p) => (
              <li key={p.id}><Row label={p.name} hint={p.description.replaceAll('`', '')}><Button aria-label={`Add ${p.name}`} onClick={() => void addPreset(p)}>Add</Button></Row></li>
            ))}
          </ul>
        </Section>
      ) : null}
      <Section title="Set up your own">
        <ul aria-label="Your own provider">
          {CUSTOM.map(({ kind, label, why }) => (
            <li key={kind}><Row label={label} hint={why}><Button aria-label={`Set up: ${label}`} onClick={() => setEditing({ provider: blankProvider(kind) })}>Set up</Button></Row></li>
          ))}
        </ul>
      </Section>

      {editing ? (
        <ProviderDialog
          key={editing.provider.id}
          start={editing.provider}
          saved={editing.saved}
          onClose={() => setEditing(undefined)}
          onSaved={async (id, result) => {
            if (!editing.saved) await afterAdd(id)
            setTest(id, result)
            await reload()
          }}
        />
      ) : null}
    </>
  )
}

interface LineProps {
  provider: ProviderView
  checks: readonly DoctorCheck[] | undefined
  isDefault: boolean
  result: ProviderTestResult | undefined
  onResult(result: ProviderTestResult | undefined): void
  onEdit(): void
  onSwitch(enabled: boolean): Promise<void>
  onMakeDefault(): Promise<void>
  onRemoveKey(): Promise<void>
  onRemove(): Promise<void>
}

function ProviderLine({ provider: p, checks, isDefault, result, onResult, onEdit, onSwitch, onMakeDefault, onRemoveKey, onRemove }: LineProps) {
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<'key' | 'remove' | undefined>()
  const command = isCommandProvider(p)
  const state = providerStanding(p, checks, result)
  const needsKey = !command && p.requiresKey !== false && !p.hasSecret
  const test = async (): Promise<void> => {
    setBusy(true)
    onResult(undefined)
    onResult(await askTest(p.id))
    setBusy(false)
  }
  const hint = [command ? p.command : p.baseUrl?.replace(/^https?:\/\//, ''), p.defaultModel].filter(Boolean).join(' · ')
  return (
    <li>
      <div className="ap-item">
        <div className="ap-item__text">
          <span className="ap-item__label ap-inline">{p.name} <Status tone={state.tone}>{state.label}</Status>{isDefault && p.enabled ? <Badge>Default</Badge> : null}</span>
          {hint ? <span className="ap-item__hint">{hint}</span> : null}
        </div>
        <div className="ap-item__control">
          {!p.enabled ? <Button aria-label={`Switch on ${p.name}`} onClick={() => void onSwitch(true)}>Switch on</Button> : needsKey ? null : <Button aria-label={`Test ${p.name}`} loading={busy} onClick={() => void test()}>Test</Button>}
          <Button variant={needsKey && p.enabled ? 'primary' : 'secondary'} aria-label={`${needsKey ? 'Add a key for' : 'Edit'} ${p.name}`} onClick={onEdit}>{needsKey ? 'Add a key' : 'Edit'}</Button>
          <MoreMenu
            label={`More actions for ${p.name}`}
            items={[
              ...(!isDefault && p.enabled ? [{ id: 'default', label: 'Make default', onSelect: () => void onMakeDefault() }] : []),
              ...(p.enabled ? [{ id: 'off', label: 'Switch off', onSelect: () => void onSwitch(false) }] : []),
              ...(p.hasSecret ? [{ id: 'key', label: 'Remove key…', danger: true, onSelect: () => setAsking('key') }] : []),
              { id: 'remove', label: p.builtin ? 'Remove…' : 'Delete…', danger: true, onSelect: () => setAsking('remove') }
            ]}
          />
        </div>
      </div>
      {result ? <div className="ap-item__below"><TestNote result={result} /></div> : null}
      <ConfirmDialog open={asking === 'key'} title={`Remove the key for ${p.name}?`} description="Runs that use it fail until you add a key again." confirmLabel="Remove key" danger onConfirm={onRemoveKey} onClose={() => setAsking(undefined)} />
      <ConfirmDialog
        open={asking === 'remove'}
        title={p.builtin ? `Remove ${p.name} from the list?` : `Delete ${p.name}?`}
        description={`${p.builtin ? `You can add it back from the list below.${p.hasSecret ? ' Its key stays saved on this computer; to delete it, choose Remove key first.' : ''}` : 'Its saved key is removed too.'} Tasks use another provider that is ready; with none, they stop until you add one.`}
        confirmLabel={p.builtin ? 'Remove' : 'Delete'}
        danger
        onConfirm={onRemove}
        onClose={() => setAsking(undefined)}
      />
    </li>
  )
}

function TestNote({ result }: { result: ProviderTestResult }) {
  const hint = result.ok ? undefined : testFailureHint(result.message)?.replace(' in the API key section above', '').replace(' under Command line details', ' with Edit')
  return <Callout tone={result.ok ? 'success' : 'danger'} title={result.ok ? 'It works' : 'The test failed'}>{result.message}{hint ? ` ${hint}` : ''}</Callout>
}

/** Everything one provider is set up with, new or saved. A key is tested as soon as it is saved, so a wrong paste is found here and not in a run. */
function ProviderDialog({ start, saved, onClose, onSaved }: { start: ProviderConfig; saved: ProviderView | undefined; onClose(): void; onSaved(id: string, result: ProviderTestResult | undefined): Promise<void> }) {
  const [draft, setDraft] = useState(start)
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  useReportUnsaved('provider', secret.trim() !== '' || JSON.stringify(draft) !== JSON.stringify(start))
  const command = isCommandProvider(draft)
  const url = draft.kind === 'openai-compatible' || (draft.kind === 'anthropic-api' && !draft.builtin)
  const needsUrl = draft.kind === 'openai-compatible'
  const asksKey = !command && draft.requiresKey !== false
  // A saved provider's own endpoint says which models it has. A command has none to ask, and a new one has no address yet.
  const found = useLoad(async () => (!saved || command ? undefined : api.providers.listModels(saved.id)), [saved?.id, saved?.hasSecret])
  const models = [...new Set([...(found.data?.source === 'remote' ? found.data.models : []), ...draft.models])]
  const set = (patch: Partial<ProviderConfig>): void => setDraft({ ...draft, ...patch } as ProviderConfig)
  const missing = !draft.name.trim() ? 'Give it a name.' : needsUrl && !draft.baseUrl?.trim() ? 'Give its base URL.' : command && !draft.command?.trim() ? 'Give its command.' : undefined

  const save = async (): Promise<void> => {
    if (missing || busy) return
    setBusy(true)
    setProblem(undefined)
    try {
      const model = draft.defaultModel.trim()
      const { baseUrl, command: program, ...rest } = draft
      const provider = await api.providers.save({
        ...rest,
        name: draft.name.trim(),
        defaultModel: model,
        models: model && !draft.models.includes(model) ? [...draft.models, model] : draft.models,
        ...(baseUrl?.trim() ? { baseUrl: baseUrl.trim() } : {}),
        ...(program?.trim() ? { command: program.trim() } : {})
      } as ProviderConfig)
      let result: ProviderTestResult | undefined
      if (secret.trim() && asksKey) {
        await api.providers.setSecret(provider.id, secret.trim())
        setSecret('')
        result = provider.enabled ? await askTest(provider.id, model) : undefined
      }
      await onSaved(provider.id, result)
      onClose()
    } catch (error) {
      setProblem(errorText(error))
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent
        size="lg"
        title={saved ? saved.name : 'Your own provider'}
        footer={
          <>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={Boolean(missing)} onClick={() => void save()}>{secret.trim() ? 'Save and test' : saved ? 'Save' : 'Add provider'}</Button>
          </>
        }
      >
        <form className="ap-form" aria-label={saved ? `Set up ${saved.name}` : 'New provider'} onSubmit={(e) => { e.preventDefault(); void save() }}>
          {!draft.builtin ? <FormField label="Name" required><FieldInput autoFocus={!saved} value={draft.name} onChange={(e) => set({ name: e.target.value })} /></FormField> : null}
          {url ? (
            <FormField label="Base URL" required={needsUrl} hint={needsUrl ? 'Usually ends in /v1. A local server such as Ollama is http://localhost:11434/v1.' : 'The address of the API, with no path.'}>
              <FieldInput value={draft.baseUrl ?? ''} placeholder="https://" onChange={(e) => set({ baseUrl: e.target.value })} />
            </FormField>
          ) : null}
          {command ? <FormField label="Command" required hint="The name of the program, or its full path when it is not found."><FieldInput value={draft.command ?? ''} placeholder="claude" onChange={(e) => set({ command: e.target.value })} /></FormField> : null}
          {!command && !draft.builtin ? <SwitchRow label="It needs an API key" hint="Not for a server on this computer, such as Ollama." checked={draft.requiresKey} onChange={(requiresKey) => set({ requiresKey })} /> : null}
          {asksKey ? (
            <>
              <FormField label="API key" hint={saved?.hasSecret ? 'One is saved. A new one replaces it.' : 'Kept in this computer’s key storage, never in a file of the project.'}>
                <SecretField mono autoComplete="off" autoFocus={Boolean(saved) && !saved?.hasSecret} labels={{ show: 'Show key', hide: 'Hide key' }} value={secret} onChange={(e) => setSecret(e.target.value)} />
              </FormField>
              <KeyStorageNote />
            </>
          ) : null}
          <FormField label="Default model" optionalLabel="optional" hint={found.data && !found.data.ok ? found.data.message : undefined}>
            <SuggestInput mono value={draft.defaultModel} onValueChange={(defaultModel) => set({ defaultModel })} options={models} loading={found.loading && Boolean(saved) && !command} />
          </FormField>
          {problem ? <ErrorNote>{problem}</ErrorNote> : null}
          {missing && draft.name ? <p className="ap-muted">{missing}</p> : null}
          <button type="submit" hidden />
        </form>
      </DialogContent>
    </Dialog>
  )
}
