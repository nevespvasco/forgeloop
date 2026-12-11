import { useEffect, useMemo, useState } from 'react'
import type { SavedPreset } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { FilterList } from '@/components/FilterList'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { Callout } from '@/features/settings/Callout'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { applyPresetToFactory, presetUse } from '@/lib/modelStrategy'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import './models.css'

interface Props {
  /** The preset to hand out; the dialog is closed while this is unset. */
  preset: SavedPreset | undefined
  saved: readonly SavedPreset[] | undefined
  onClose(): void
}

/** Ticks factories to use a saved preset; each ticked one gets the preset's tier on every model step when applied. */
export function AssignPresetDialog({ preset, saved, onClose }: Props) {
  const factories = useCatalog((s) => s.factories)
  const projects = useCatalog((s) => s.projects.data)
  const loadFactories = useCatalog((s) => s.loadFactories)
  const loadProjects = useCatalog((s) => s.loadProjects)
  const providers = useCatalog((s) => s.providers.data)
  const upsertFactory = useCatalog((s) => s.upsertFactory)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!preset) return
    setChosen(new Set())
    if (factories.state === 'idle') void loadFactories()
    if (useCatalog.getState().projects.state === 'idle') void loadProjects()
    // Only when the dialog opens for a preset.
  }, [preset?.id])

  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const active = useMemo(() => factories.data.filter((f) => f.archivedAt === undefined), [factories.data])
  const uses = useMemo(() => new Map(preset ? active.map((f) => [f.id, presetUse(f, preset.id, saved)]) : []), [active, preset, saved])
  const replacing = [...chosen].filter((id) => uses.get(id) === 'custom').length

  const toggle = (id: string): void =>
    setChosen((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const apply = async (): Promise<void> => {
    if (!preset || chosen.size === 0) return
    setBusy(true)
    const failed: string[] = []
    for (const factory of active.filter((f) => chosen.has(f.id))) {
      try {
        upsertFactory(await api.factories.save(applyPresetToFactory(factory, preset.id, saved, providers)))
      } catch (error) {
        failed.push(`${factory.name}: ${errorMessage(error)}`)
      }
    }
    setBusy(false)
    const done = chosen.size - failed.length
    if (done > 0) toast.success('Preset applied', `${pluralize(done, 'factory', 'factories')} now ${done === 1 ? 'uses' : 'use'} ${preset.name}.`)
    if (failed.length > 0) toast.error('Some factories were not changed', failed.join('\n'))
    else onClose()
  }

  return (
    <Modal
      open={!!preset}
      onClose={onClose}
      title={preset ? `Use “${preset.name}” in factories` : 'Use preset in factories'}
      description="Each ticked factory gets this preset’s tier on every model step. You can pick another preset in the factory later."
      size="md"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" disabled={chosen.size === 0} loading={busy} onClick={() => void apply()}>
            {chosen.size === 0 ? 'Apply' : `Apply to ${pluralize(chosen.size, 'factory', 'factories')}`}
          </Button>
        </>
      }
    >
      {factories.state === 'error' && active.length === 0 ? (
        <ErrorState compact title="Could not load factories" message={factories.error ?? 'Unknown error'} onRetry={() => void loadFactories()} />
      ) : factories.state !== 'ready' && active.length === 0 ? (
        <SkeletonBlock rows={3} label="Loading factories" />
      ) : active.length === 0 ? (
        <EmptyState compact icon="layers" title="No factories yet" description="A preset can also be picked in a factory’s Model strategy once you create one." />
      ) : (
        <div className="stack">
          <FilterList
            items={active}
            getKey={(f) => f.id}
            getText={(f) => `${f.name} ${projectName.get(f.projectId ?? '') ?? ''}`}
            isSelected={(f) => chosen.has(f.id) || uses.get(f.id) === 'uses'}
            label="Factories"
            noun="factory"
            nounPlural="factories"
            renderItem={(f) => {
              const use = uses.get(f.id)
              return (
                <span className="preset-assign__item" title={use === 'uses' ? 'Already uses this preset' : undefined}>
                  <Checkbox
                    checked={use === 'uses' || chosen.has(f.id)}
                    disabled={use === 'uses' || busy}
                    onChange={() => toggle(f.id)}
                    label={<span className="truncate">{f.name}</span>}
                    description={projectName.get(f.projectId ?? '') || undefined}
                    trailing={use === 'uses' ? <span className="faint">Uses it</span> : use === 'custom' ? <span className="faint">Tiers set by hand</span> : null}
                  />
                </span>
              )
            }}
          />
          {replacing > 0 ? (
            <Callout tone="warning" role="note">
              {replacing === 1 ? 'One ticked factory has' : `${replacing} ticked factories have`} tiers set by hand; applying replaces them with the preset’s.
            </Callout>
          ) : null}
        </div>
      )}
    </Modal>
  )
}
