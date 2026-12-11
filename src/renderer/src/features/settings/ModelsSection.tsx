import { CardHeader, DataTable } from '@nevespvasco/dark-ui-kit'
import { useEffect, useRef, useState } from 'react'
import { isProviderAdded } from '@shared/domain-helpers'
import type { ModelLevel, ProviderTierModels, SavedPreset, TierModels } from '@shared/domain'
import { BUILT_IN_PRESETS, MAX_MODEL_LEVELS, MAX_SAVED_PRESETS, isBuiltInTier, isLocalLevel, type BuiltInPreset } from '@shared/domain-helpers'
import { PRESET_LABELS, presetKindTiers } from '@shared/model-presets'
import { Button } from '@/components/Button'
import { describeTierModels } from '@/lib/modelStrategy'
import { unavailableTierRows } from '@shared/provider-usage'
import { confirm } from '@/state/confirm'
import { ErrorState } from '@/components/EmptyState'
import { Link } from '@/components/Link'
import { SkeletonBlock } from '@/components/Skeleton'
import { AssignPresetDialog } from '@/features/models/AssignPresetDialog'
import { LevelEditorDialog } from '@/features/models/LevelEditorDialog'
import { deleteLevel, saveLevels } from '@/features/models/levelActions'
import { levelUsage, newLevelId } from '@/features/models/levelHelpers'
import { PresetEditorDialog } from '@/features/models/PresetEditorDialog'
import { addPreset, updatePreset } from '@/features/models/presetActions'
import { describePresetTiers } from '@/features/models/presetSummary'
import { ProviderTierTableEditor } from '@/features/models/ProviderTierTableEditor'
import { useDebounced } from '@/lib/hooks'
import { useLevels } from '@/lib/useLevels'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { SectionHeading } from '@/components/SectionHeading'
import { Card } from '@/components/Card'

/** Edited locally and saved once typing settles, so a slow save can never overwrite what is being typed. */
function useDraftSetting<T>(saved: T | undefined, save: (value: T | undefined) => void): [T | undefined, (next: T | undefined) => void] {
  const [draft, setDraft] = useState<T | undefined>(saved)
  const dirty = useRef(false)
  useEffect(() => {
    if (!dirty.current) setDraft(saved)
  }, [saved])
  const debounced = useDebounced(draft, 500)
  useEffect(() => {
    if (!dirty.current) return
    dirty.current = false
    save(debounced)
    // `save` is a fresh closure every render; only the settled value matters.
  }, [debounced])
  return [
    draft,
    (next) => {
      dirty.current = true
      setDraft(next)
    }
  ]
}

/** Settings → Models: each provider’s model per difficulty tier. */
export function ModelsSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const providers = useCatalog((s) => s.providers)

  const [tables, setTables] = useDraftSetting<ProviderTierModels>(settings?.providerTierModels, (providerTierModels) => void saveSettings({ providerTierModels }))

  const loadFactories = useCatalog((s) => s.loadFactories)
  const factoriesState = useCatalog((s) => s.factories.state)
  // The editor knows which factories follow a preset, so they have to be loaded before an edit is saved.
  useEffect(() => {
    if (factoriesState === 'idle') void loadFactories()
  }, [factoriesState, loadFactories])

  const [editing, setEditing] = useState<{ mode: 'new' | 'edit'; preset?: SavedPreset } | undefined>()
  const [assigning, setAssigning] = useState<SavedPreset | undefined>()
  const [editingBuiltIn, setEditingBuiltIn] = useState<BuiltInPreset | undefined>()
  const [editingLevel, setEditingLevel] = useState<{ level?: ModelLevel } | undefined>()
  const levels = useLevels()
  const factories = useCatalog((s) => s.factories.data)
  const savedPresets = settings?.savedPresets ?? []

  const savePreset = (preset: SavedPreset): void => {
    const mode = editing?.mode
    setEditing(undefined)
    void (mode === 'edit' ? updatePreset(preset) : addPreset(preset)).then((ok) => {
      if (!ok) return
      if (mode === 'edit') toast.success('Preset saved', `Factories that use ${preset.name} follow the change.`)
      else {
        toast.success('Preset created', `${preset.name} is now in the preset list of every factory.`)
        // Straight on to choosing the factories that should use it.
        setAssigning(preset)
      }
    })
  }

  const removePreset = async (preset: SavedPreset): Promise<void> => {
    const ok = await confirm({
      title: `Delete the preset “${preset.name}”?`,
      message: 'Factories that use it keep the tiers their steps have now (they show as Custom or as the preset they match) and go back to the provider’s default model for each level.',
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    const rest = (settings?.savedPresets ?? []).filter((p) => p.id !== preset.id)
    void saveSettings({ savedPresets: rest.length ? rest : undefined })
  }
  const saveLevel = (label: string, description: string): void => {
    const current = editingLevel?.level
    setEditingLevel(undefined)
    const next: ModelLevel[] = current
      ? levels.map((l) => (l.id === current.id ? { id: l.id, label, ...(description ? { description } : {}) } : l))
      : [...levels, { id: newLevelId(), label, ...(description ? { description } : {}) }]
    void saveLevels(next).then((ok) => {
      if (ok) toast.success(current ? 'Level saved' : 'Level created', current ? undefined : `${label} can now be chosen for steps and given a model in every preset.`)
    })
  }

  const removeLevel = async (level: ModelLevel): Promise<void> => {
    const usage = levelUsage(level.id, settings ?? {}, factories)
    const used = [
      usage.presets > 0 ? `${usage.presets} ${usage.presets === 1 ? 'preset gives' : 'presets give'} it a model or a kind of step` : '',
      usage.factories > 0 ? `${usage.factories} ${usage.factories === 1 ? 'factory has' : 'factories have'} steps on it` : ''
    ].filter(Boolean)
    const ok = await confirm({
      title: `Delete the level “${level.label}”?`,
      message: `${used.length ? `${used.join(' and ')}. ` : ''}Its models are removed, a preset's kinds of step on it go back to the Balanced preset's level, and steps still on it run as Automatic until you choose another level.`,
      confirmLabel: 'Delete',
      danger: true
    })
    if (ok) void deleteLevel(level.id)
  }

  const saveBuiltInModels = (id: BuiltInPreset, models: TierModels | undefined): void => {
    setEditingBuiltIn(undefined)
    const next = { ...(settings?.builtInPresetModels ?? {}) }
    if (models) next[id] = models
    else delete next[id]
    void saveSettings({ builtInPresetModels: Object.keys(next).length > 0 ? next : undefined }).then((ok) => {
      if (ok) toast.success('Models saved', `Factories on ${PRESET_LABELS[id]} use them from their next run.`)
    })
  }
  const usable = providers.data.filter((p) => p.enabled && isProviderAdded(p))

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings || (providers.data.length === 0 && providers.state !== 'error' && providers.state !== 'ready')) return <SkeletonBlock rows={7} label="Loading model strategy" />

  return (
    <div className="stack">
      {providers.state === 'error' && providers.data.length === 0 ? (
        <p className="field__error" role="alert">Could not load providers: {providers.error ?? 'unknown error'}.</p>
      ) : null}
      <Card as="section"  aria-labelledby="levels-heading">
        <div className="row">
          <SectionHeading
            as="h2"
            id="levels-heading"
            className="design__heading"
            topic="levels"
            tip="A level says how demanding a step is. Each preset decides which provider and model a level means, and each provider has a default model per level below. Rename the three built-in levels or add your own: a loop that escalates always goes to Most capable."
          >
            Levels
          </SectionHeading>
          <span className="spacer" />
          <Button size="sm" icon="plus" disabled={levels.length >= MAX_MODEL_LEVELS} onClick={() => setEditingLevel({})}>New level…</Button>
        </div>
        <DataTable<ModelLevel>
          className="levels-table"
          columns={[
            { id: 'level', header: 'Level', width: '30%', cell: (level) => <span className="kind-models__name">{level.label}</span>, sortValue: (level) => level.label },
            { id: 'source', header: 'Kind', width: '9rem', cell: (level) => <span className="faint">{isBuiltInTier(level.id) ? 'Built in' : 'Yours'}</span> },
            { id: 'description', header: 'Description', cell: (level) => <span className="muted" title={level.description ?? undefined}>{level.description ?? 'No description'}</span> },
            {
              id: 'actions',
              header: <span className="sr-only">Actions</span>,
              width: '13rem',
              cell: (level) => (
                <span className="row">
                  <Button size="sm" aria-label={`Edit level ${level.label}`} onClick={() => setEditingLevel({ level })}>Edit…</Button>
                  {isLocalLevel(level.id) ? <Button size="sm" variant="danger" icon="trash" aria-label={`Delete level ${level.label}`} onClick={() => void removeLevel(level)}>Delete</Button> : null}
                </span>
              )
            }
          ]}
          rows={levels}
          getRowId={(level) => level.id}
        />
      </Card>
      <LevelEditorDialog
        open={!!editingLevel}
        level={editingLevel?.level}
        taken={levels.filter((l) => l.id !== editingLevel?.level?.id).map((l) => l.label)}
        onClose={() => setEditingLevel(undefined)}
        onSave={saveLevel}
      />
      <Card as="section"  aria-label="Presets">
        <div className="row">
          <CardHeader title="Presets" />
          <span className="spacer" />
          <Button size="sm" icon="plus" disabled={savedPresets.length >= MAX_SAVED_PRESETS} onClick={() => setEditing({ mode: 'new' })}>New preset…</Button>
        </div>
        <p className="muted">A preset says how demanding each kind of step is and which provider and model each level uses, so one preset can mix every provider you have connected. A factory just picks one, and follows it when you change it here.</p>
        <ul className="kind-models__rows" aria-label="Presets">
          {BUILT_IN_PRESETS.map((id) => (
            <li key={id} className="kind-models__row">
              <div className="kind-models__kind">
                <span className="kind-models__name">{PRESET_LABELS[id]}</span>
                <span className="faint kind-models__tier">Built in</span>
              </div>
              <div className="stack">
                <span className="muted">{describePresetTiers(id, undefined)}</span>
                <span className="faint">{describeTierModels(settings.builtInPresetModels?.[id], providers.data, levels) ?? 'Models: the factory’s or app’s provider, with its default model for each level'}</span>
                <GoneProviders rows={unavailableTierRows(settings.builtInPresetModels?.[id], providers.data, levels)} />
                <div className="row">
                  <Button size="sm" aria-label={`Edit the models of the ${PRESET_LABELS[id]} preset`} onClick={() => setEditingBuiltIn(id)}>Edit models…</Button>
                  <span className="spacer" />
                  {settings.builtInPresetModels?.[id] ? (
                    <Button
                      size="sm"
                      variant="danger"
                      aria-label={`Reset the models of the ${PRESET_LABELS[id]} preset`}
                      onClick={async () => {
                        const ok = await confirm({ title: `Reset the ${PRESET_LABELS[id]} preset?`, message: 'Its models go back to the factory’s or app’s provider, with its default model for each level.', confirmLabel: 'Reset', danger: true })
                        if (ok) saveBuiltInModels(id, undefined)
                      }}
                    >
                      Reset…
                    </Button>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
          {savedPresets.map((preset) => {
            const models = describeTierModels(preset.tierModels, providers.data, levels)
            const gone = unavailableTierRows(preset.tierModels, providers.data, levels)
            return (
              <li key={preset.id} className="kind-models__row">
                <div className="kind-models__kind">
                  <span className="kind-models__name">{preset.name}</span>
                  <span className="faint kind-models__tier">Yours</span>
                </div>
                <div className="stack">
                  <span className="muted">{describePresetTiers(preset.id, savedPresets)}</span>
                  <span className="faint">{models ?? 'Models: the factory’s or app’s provider, with its default model for each level'}</span>
                  <GoneProviders rows={gone} />
                  <div className="row">
                    <Button size="sm" aria-label={`Edit preset ${preset.name}`} onClick={() => setEditing({ mode: 'edit', preset })}>Edit…</Button>
                    <Button size="sm" aria-label={`Use preset ${preset.name} in factories`} disabled={gone.length > 0} title={gone.length > 0 ? 'Choose another provider for its levels first' : undefined} onClick={() => setAssigning(preset)}>Use in factories…</Button>
                    <span className="spacer" />
                    <Button size="sm" variant="danger" icon="trash" aria-label={`Delete preset ${preset.name}`} onClick={() => void removePreset(preset)}>Delete</Button>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      </Card>
      <PresetEditorDialog
        open={!!editing}
        mode={editing?.mode ?? 'new'}
        initial={editing?.preset ? { id: editing.preset.id, name: editing.preset.name, kindTiers: presetKindTiers(editing.preset.id, savedPresets), tierModels: editing.preset.tierModels, providerId: editing.preset.providerId, createdAt: editing.preset.createdAt } : undefined}
        taken={savedPresets.filter((p) => p.id !== editing?.preset?.id).map((p) => p.name)}
        count={savedPresets.length}
        onClose={() => setEditing(undefined)}
        onSave={savePreset}
      />
      <PresetEditorDialog
        open={!!editingBuiltIn}
        mode="builtin"
        {...(editingBuiltIn ? { builtIn: editingBuiltIn } : {})}
        initial={editingBuiltIn ? { name: PRESET_LABELS[editingBuiltIn], kindTiers: presetKindTiers(editingBuiltIn, undefined), tierModels: settings.builtInPresetModels?.[editingBuiltIn] } : undefined}
        taken={[]}
        count={savedPresets.length}
        onClose={() => setEditingBuiltIn(undefined)}
        onSave={() => undefined}
        onSaveModels={(models) => editingBuiltIn && saveBuiltInModels(editingBuiltIn, models)}
      />
      <AssignPresetDialog preset={assigning} saved={settings.savedPresets} onClose={() => setAssigning(undefined)} />
      <Card as="section"  aria-labelledby="tier-models-heading">
        <SectionHeading
          as="h2"
          id="tier-models-heading"
          className="design__heading"
          topic="the model per level"
          tip="Each provider has one row per level: the model it uses for that level. It applies when a preset names this provider for a level but no model, or names no provider and this one is the factory's or the app's default. A row left empty uses the model suggested for the three built-in levels, or the provider's default. A step names its own provider or model in the Steps tab, which wins over everything here. Runs keep a copy of these tables, so a resume or re-run uses the same models; the Task tab of each factory shows which model every step will use and why."
        >
          Default model per level, for each provider
        </SectionHeading>
        {usable.length === 0 ? (
          <p className="faint">Add and enable a provider in <Link to={{ page: 'settings', section: 'providers' }}>Providers</Link> to choose its models.</p>
        ) : (
          usable.map((provider) => (
            <div key={provider.id} className="stack">
              <h3 className="factory-settings__title">{provider.name}</h3>
              <ProviderTierTableEditor
                provider={provider}
                value={tables?.[provider.id]}
                onChange={(table) => {
                  const next = { ...(tables ?? {}) }
                  if (table) next[provider.id] = table
                  else delete next[provider.id]
                  setTables(Object.keys(next).length ? next : undefined)
                }}
              />
            </div>
          ))
        )}
      </Card>
    </div>
  )
}

/** Under a preset whose level names a provider that was deleted or switched off: runs on it wait until another is chosen. */
function GoneProviders({ rows }: { rows: readonly { tier: string }[] }) {
  if (rows.length === 0) return null
  return (
    <p className="field__error" role="alert">
      {rows.length === 1 ? 'A level uses a provider' : `${rows.length} levels use a provider`} that was deleted or switched off. Edit the preset to choose another; factories on it cannot run until then.
    </p>
  )
}
