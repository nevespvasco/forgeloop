import { useEffect, useRef, useState } from 'react'
import { isProviderAdded } from '@shared/domain-helpers'
import type { ModelLevel, ProviderTierModels, ProviderView, SavedPreset, Settings, TierModels } from '@shared/domain'
import { BUILT_IN_PRESETS, MAX_MODEL_LEVELS, MAX_SAVED_PRESETS, isBuiltInTier, isLocalLevel, type BuiltInPreset } from '@shared/domain-helpers'
import { PRESET_LABELS, presetKindTiers } from '@shared/model-presets'
import { unavailableTierRows } from '@shared/provider-usage'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Menu, type MenuItem } from '@/components/Menu'
import { SettingsBlock } from '@/components/SettingsList'
import { SkeletonBlock } from '@/components/Skeleton'
import { AssignPresetDialog } from '@/features/models/AssignPresetDialog'
import { deleteLevel, saveLevels } from '@/features/models/levelActions'
import { LevelEditorDialog } from '@/features/models/LevelEditorDialog'
import { levelUsage, newLevelId } from '@/features/models/levelHelpers'
import { addPreset, updatePreset } from '@/features/models/presetActions'
import { PresetEditorDialog } from '@/features/models/PresetEditorDialog'
import { ProviderTierTableEditor } from '@/features/models/ProviderTierTableEditor'
import { useDebounced } from '@/lib/hooks'
import { describeTierModels } from '@/lib/modelStrategy'
import { navigate } from '@/lib/router'
import { useLevels } from '@/lib/useLevels'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { SettingsGate } from './SettingsGate'
import { useFlushOnLeave } from './unsaved'

const BUILT_IN_USE: Record<BuiltInPreset, string> = {
  economy: 'Lowest cost.',
  balanced: 'Strong models only where they matter.',
  quality: 'The strongest models for most steps.'
}

/** Which model runs a step: presets, the levels they are made of, and each provider's own model per level (ADR-0051, ADR-0060). */
export function ModelsSection() {
  const providers = useCatalog((s) => s.providers)
  const loadProviders = useCatalog((s) => s.loadProviders)
  const loadFactories = useCatalog((s) => s.loadFactories)
  const factoriesState = useCatalog((s) => s.factories.state)
  // The editor knows which factories follow a preset, so they have to be loaded before an edit is saved.
  useEffect(() => {
    if (factoriesState === 'idle') void loadFactories()
  }, [factoriesState, loadFactories])

  if (providers.data.length === 0 && providers.state === 'error') return <ErrorState title="Could not load providers" message={providers.error ?? 'Unknown error'} onRetry={() => void loadProviders()} />
  if (providers.data.length === 0 && providers.state !== 'ready') return <SkeletonBlock rows={7} label="Loading models" />
  return (
    <SettingsGate>
      {(settings) => (
        <>
          <PresetsBlock settings={settings} providers={providers.data} />
          <LevelsBlock settings={settings} />
          <ProviderModelsBlock settings={settings} providers={providers.data} />
        </>
      )}
    </SettingsGate>
  )
}

function PresetsBlock({ settings, providers }: { settings: Settings; providers: readonly ProviderView[] }) {
  const levels = useLevels()
  const saved = settings.savedPresets ?? []
  const [editing, setEditing] = useState<{ mode: 'new' | 'edit'; preset?: SavedPreset } | undefined>()
  const [assigning, setAssigning] = useState<SavedPreset | undefined>()
  const [editingBuiltIn, setEditingBuiltIn] = useState<BuiltInPreset | undefined>()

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
      message: 'Factories that use it keep the levels their steps have now, and go back to the provider’s model for each level.',
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    const rest = saved.filter((p) => p.id !== preset.id)
    void saveSettings({ savedPresets: rest.length ? rest : undefined })
  }

  const saveBuiltInModels = (id: BuiltInPreset, models: TierModels | undefined): void => {
    setEditingBuiltIn(undefined)
    const next = { ...(settings.builtInPresetModels ?? {}) }
    if (models) next[id] = models
    else delete next[id]
    void saveSettings({ builtInPresetModels: Object.keys(next).length > 0 ? next : undefined }).then((ok) => {
      if (ok) toast.success('Models saved', `Factories on ${PRESET_LABELS[id]} use them from their next run.`)
    })
  }
  const resetBuiltIn = async (id: BuiltInPreset): Promise<void> => {
    const ok = await confirm({ title: `Reset the ${PRESET_LABELS[id]} preset?`, message: 'Every level goes back to the factory’s provider, or the default one, with its model for that level.', confirmLabel: 'Reset', danger: true })
    if (ok) saveBuiltInModels(id, undefined)
  }

  const full = saved.length >= MAX_SAVED_PRESETS
  return (
    <SettingsBlock
      title="Presets"
      description="A preset picks the model for each kind of step. Factories that use it follow your changes."
      action={<Button size="sm" icon="plus" disabled={full} onClick={() => setEditing({ mode: 'new' })}>New preset…</Button>}
    >
      {full ? <p className="field__hint">{MAX_SAVED_PRESETS} presets is the most you can keep. Delete one to make another.</p> : null}
      <ul className="settings-rows" aria-label="Presets">
        {BUILT_IN_PRESETS.map((id) => (
          <PresetRow
            key={id}
            name={PRESET_LABELS[id]}
            use={BUILT_IN_USE[id]}
            models={settings.builtInPresetModels?.[id]}
            providers={providers}
            levels={levels}
            editLabel={`Edit the models of the ${PRESET_LABELS[id]} preset`}
            onEdit={() => setEditingBuiltIn(id)}
            menu={settings.builtInPresetModels?.[id] ? [{ id: 'reset', label: 'Reset its models…', icon: 'refresh', danger: true, onSelect: () => void resetBuiltIn(id) }] : []}
          />
        ))}
        {saved.map((preset) => {
          const gone = unavailableTierRows(preset.tierModels, providers, levels).length > 0
          return (
            <PresetRow
              key={preset.id}
              name={preset.name}
              own
              models={preset.tierModels}
              providers={providers}
              levels={levels}
              editLabel={`Edit preset ${preset.name}`}
              onEdit={() => setEditing({ mode: 'edit', preset })}
              menu={[
                { id: 'assign', label: 'Use in factories…', description: gone ? 'Choose another provider for its levels first.' : undefined, icon: 'flow', disabled: gone, onSelect: () => setAssigning(preset) },
                { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void removePreset(preset) }
              ]}
            />
          )
        })}
      </ul>

      <PresetEditorDialog
        open={!!editing}
        mode={editing?.mode ?? 'new'}
        initial={editing?.preset ? { id: editing.preset.id, name: editing.preset.name, kindTiers: presetKindTiers(editing.preset.id, saved), tierModels: editing.preset.tierModels, providerId: editing.preset.providerId, createdAt: editing.preset.createdAt } : undefined}
        taken={saved.filter((p) => p.id !== editing?.preset?.id).map((p) => p.name)}
        count={saved.length}
        onClose={() => setEditing(undefined)}
        onSave={savePreset}
      />
      <PresetEditorDialog
        open={!!editingBuiltIn}
        mode="builtin"
        {...(editingBuiltIn ? { builtIn: editingBuiltIn } : {})}
        initial={editingBuiltIn ? { name: PRESET_LABELS[editingBuiltIn], kindTiers: presetKindTiers(editingBuiltIn, undefined), tierModels: settings.builtInPresetModels?.[editingBuiltIn] } : undefined}
        taken={[]}
        count={saved.length}
        onClose={() => setEditingBuiltIn(undefined)}
        onSave={() => undefined}
        onSaveModels={(models) => editingBuiltIn && saveBuiltInModels(editingBuiltIn, models)}
      />
      <AssignPresetDialog preset={assigning} saved={settings.savedPresets} onClose={() => setAssigning(undefined)} />
    </SettingsBlock>
  )
}

interface PresetRowProps {
  name: string
  /** What it is for, in a few words. */
  use?: string
  own?: boolean
  models: TierModels | undefined
  providers: readonly ProviderView[]
  levels: readonly ModelLevel[]
  editLabel: string
  onEdit(): void
  menu: readonly MenuItem[]
}

function PresetRow({ name, use, own = false, models, providers, levels, editLabel, onEdit, menu }: PresetRowProps) {
  // A level that names a provider that was deleted or switched off: runs on it wait until another is chosen.
  const gone = unavailableTierRows(models, providers, levels).length
  return (
    <li className="settings-rows__row">
      <div className="settings-rows__text">
        <span className="settings-rows__name">{name}{own ? <Badge>Yours</Badge> : null}</span>
        <span className="settings-rows__detail">{[use, describeTierModels(models, providers, levels) ?? (use ? undefined : 'Uses the factory’s provider, or the default one')].filter(Boolean).join(' ')}</span>
        {gone > 0 ? (
          <p className="field__error" role="alert">
            {gone === 1 ? 'A level uses a provider' : `${gone} levels use a provider`} that was deleted or switched off. Edit the preset to choose another; factories on it cannot run until then.
          </p>
        ) : null}
      </div>
      <div className="settings-rows__actions">
        <Button size="sm" aria-label={editLabel} onClick={onEdit}>Edit…</Button>
        {menu.length > 0 ? <Menu iconOnly size="sm" align="end" label={`More for ${name}`} items={menu} /> : null}
      </div>
    </li>
  )
}

function LevelsBlock({ settings }: { settings: Settings }) {
  const levels = useLevels()
  const factories = useCatalog((s) => s.factories.data)
  const [editing, setEditing] = useState<{ level?: ModelLevel } | undefined>()

  const saveLevel = (label: string, description: string): void => {
    const current = editing?.level
    setEditing(undefined)
    const next: ModelLevel[] = current
      ? levels.map((l) => (l.id === current.id ? { id: l.id, label, ...(description ? { description } : {}) } : l))
      : [...levels, { id: newLevelId(), label, ...(description ? { description } : {}) }]
    void saveLevels(next).then((ok) => {
      if (ok) toast.success(current ? 'Level saved' : 'Level created', current ? undefined : `${label} can now be chosen for steps and given a model in every preset.`)
    })
  }

  const removeLevel = async (level: ModelLevel): Promise<void> => {
    const usage = levelUsage(level.id, settings, factories)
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

  const full = levels.length >= MAX_MODEL_LEVELS
  return (
    <SettingsBlock
      title="Levels"
      description="How demanding a step is. Presets and providers choose the model for each level."
      action={<Button size="sm" icon="plus" disabled={full} onClick={() => setEditing({})}>New level…</Button>}
    >
      {full ? <p className="field__hint">{MAX_MODEL_LEVELS} levels is the most you can have. Delete one to make another.</p> : null}
      <ul className="settings-rows" aria-label="Levels">
        {levels.map((level) => (
          <li key={level.id} className="settings-rows__row">
            <div className="settings-rows__text">
              <span className="settings-rows__name">{level.label}{isBuiltInTier(level.id) ? null : <Badge>Yours</Badge>}</span>
              {level.description ? <span className="settings-rows__detail">{level.description}</span> : null}
            </div>
            <div className="settings-rows__actions">
              {isLocalLevel(level.id) ? <Button size="sm" variant="danger" aria-label={`Delete level ${level.label}`} onClick={() => void removeLevel(level)}>Delete…</Button> : null}
              <Button size="sm" aria-label={`Edit level ${level.label}`} onClick={() => setEditing({ level })}>Edit…</Button>
            </div>
          </li>
        ))}
      </ul>
      <LevelEditorDialog open={!!editing} level={editing?.level} taken={levels.filter((l) => l.id !== editing?.level?.id).map((l) => l.label)} onClose={() => setEditing(undefined)} onSave={saveLevel} />
    </SettingsBlock>
  )
}

/** Edited locally and saved once typing settles or the page is left, so a slow save can never overwrite what is being typed. */
function useDraftSetting<T>(saved: T | undefined, save: (value: T | undefined) => void): [T | undefined, (next: T | undefined) => void] {
  const [draft, setDraft] = useState<T | undefined>(saved)
  const dirty = useRef(false)
  useEffect(() => {
    if (!dirty.current) setDraft(saved)
  }, [saved])
  const debounced = useDebounced(draft, 500)
  const flush = (value: T | undefined): void => {
    if (!dirty.current) return
    dirty.current = false
    save(value)
  }
  useEffect(() => {
    flush(debounced)
    // Only the settled value matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced])
  useFlushOnLeave(() => flush(draft))
  return [
    draft,
    (next) => {
      dirty.current = true
      setDraft(next)
    }
  ]
}

function ProviderModelsBlock({ settings, providers }: { settings: Settings; providers: readonly ProviderView[] }) {
  const [tables, setTables] = useDraftSetting<ProviderTierModels>(settings.providerTierModels, (providerTierModels) => void saveSettings({ providerTierModels }))
  const usable = providers.filter((p) => p.enabled && isProviderAdded(p))
  return (
    <SettingsBlock title="Default model per level, for each provider" description="Used when a preset does not name a model. Empty uses the model shown in grey.">
      {usable.length === 0 ? (
        <div className="row">
          <span className="muted">Turn on a provider to choose its models.</span>
          <Button size="sm" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Open providers</Button>
        </div>
      ) : (
        usable.map((provider) => (
          <section key={provider.id} className="provider-models" aria-label={provider.name}>
            <h3 className="settings-group-title">{provider.name}</h3>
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
          </section>
        ))
      )}
    </SettingsBlock>
  )
}
