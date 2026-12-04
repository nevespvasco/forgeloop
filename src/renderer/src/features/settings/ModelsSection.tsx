import { useEffect, useRef, useState } from 'react'
import type { KindModels, TierModels } from '@shared/domain'
import { ErrorState } from '@/components/EmptyState'
import { Link } from '@/components/Link'
import { SkeletonBlock } from '@/components/Skeleton'
import { MODEL_STEP_KINDS } from '@shared/domain-helpers'
import { AdvancedSection } from '@/features/models/AdvancedSection'
import { KindModelsEditor } from '@/features/models/KindModelsEditor'
import { TierModelsEditor } from '@/features/models/TierModelsEditor'
import { useDebounced } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { InfoTip } from '@/components/InfoTip'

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

/** Settings → Models: the app-wide provider / model per difficulty tier and per step kind. */
export function ModelsSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const providers = useCatalog((s) => s.providers)

  const [kindDraft, setKindDraft] = useDraftSetting<KindModels>(settings?.kindModels, (kindModels) => void saveSettings({ kindModels }))
  const kindsMapped = MODEL_STEP_KINDS.filter((k) => kindDraft?.[k]?.providerId || kindDraft?.[k]?.model).length
  const [tierDraft, setTierDraft] = useDraftSetting<TierModels>(settings?.tierModels, (tierModels) => void saveSettings({ tierModels }))

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings || (providers.data.length === 0 && providers.state !== 'error' && providers.state !== 'ready')) return <SkeletonBlock rows={7} label="Loading model strategy" />

  return (
    <div className="stack">
      {providers.state === 'error' && providers.data.length === 0 ? (
        <p className="field__error" role="alert">Could not load providers: {providers.error ?? 'unknown error'}.</p>
      ) : null}
      <section className="card" aria-labelledby="tier-models-heading">
        <h2 id="tier-models-heading" className="design__heading">Model per tier</h2>
        <p className="muted">
          Three rows: the model for hard steps, for ordinary ones and for easy ones. Steps get a tier in the Design tab, from the planner or from Suggest tiers; steps left on Auto use the tier their kind usually needs.{' '}
          <InfoTip topic="the model per tier" text="Applies to steps that have a tier, in every factory whose strategy is Per step, unless the factory maps that tier itself or the step overrides it. Loops that escalate use Most capable for their later passes. Steps without a tier, and tiers left unset, use the kind mapping below." />
        </p>
        <TierModelsEditor labelledBy="tier-models-heading" inheritLabel="Kind mapping" value={tierDraft} onChange={setTierDraft} />
      </section>
      <section className="card" aria-label="Advanced model settings">
        <AdvancedSection title="model per step kind" status={kindsMapped ? `${kindsMapped} mapped` : 'not used'} initiallyOpen={kindsMapped > 0}>
          <h2 id="models-heading" className="design__heading">Model per step kind</h2>
          <p className="muted">
            Only for steps left on Auto: a kind mapped here wins over the tier that kind usually needs. Most people do not need it.{' '}
            <InfoTip topic="the model per step kind" text="Applies to every factory whose model strategy is Per step (the default), unless the factory maps that kind itself or the step overrides it. Rows left on Default fall back to the tier the kind usually needs, then the factory's default provider, then the app default (Settings → General)." />
          </p>
          <KindModelsEditor labelledBy="models-heading" inheritLabel="Default" value={kindDraft} onChange={setKindDraft} />
        </AdvancedSection>
      </section>
      <section className="card" aria-labelledby="models-order-heading">
        <h2 id="models-order-heading" className="design__heading">How a step’s model is chosen</h2>
        <ol className="models-order">
          <li>The step’s own provider override (Design tab, inside the step).</li>
          <li>The provider picked when starting the run.</li>
          <li>For a step with a tier (or a loop pass that escalates): the factory’s mapping for that tier, then the one here.</li>
          <li>The factory’s mapping for the step’s kind (Design tab → Model strategy).</li>
          <li>The mapping for the step’s kind here.</li>
          <li>For a step left on Auto: the tier its kind usually needs (plan and review most capable, document fast…), through the tier mappings.</li>
          <li>The factory’s default provider and model.</li>
          <li>The app default provider, then the first ready provider.</li>
        </ol>
        <p className="faint">
          Providers are set up in <Link to={{ page: 'settings', section: 'providers' }}>Providers</Link>.{' '}
          <InfoTip topic="model mappings" text="A mapping whose provider was deleted or disabled is skipped. Runs keep a copy of this mapping, so a resume or re-run uses the same models. The Design tab of each factory shows which model every step will use and why." />
        </p>
      </section>
    </div>
  )
}
