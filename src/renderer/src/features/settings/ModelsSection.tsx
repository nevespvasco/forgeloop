import { useEffect, useRef, useState } from 'react'
import type { KindModels } from '@shared/domain'
import { ErrorState } from '@/components/EmptyState'
import { Link } from '@/components/Link'
import { SkeletonBlock } from '@/components/Skeleton'
import { KindModelsEditor } from '@/features/models/KindModelsEditor'
import { useDebounced } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { InfoTip } from '@/components/InfoTip'

/** Settings → Models: the app-wide provider / model per step kind. */
export function ModelsSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const providers = useCatalog((s) => s.providers)

  // Edited locally and saved once typing settles, so a slow save can never overwrite what is being typed.
  const [draft, setDraft] = useState<KindModels | undefined>(settings?.kindModels)
  const dirty = useRef(false)
  useEffect(() => {
    if (!dirty.current) setDraft(settings?.kindModels)
  }, [settings?.kindModels])
  const debounced = useDebounced(draft, 500)
  useEffect(() => {
    if (!dirty.current) return
    dirty.current = false
    void saveSettings({ kindModels: debounced })
  }, [debounced])

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings || (providers.data.length === 0 && providers.state !== 'error' && providers.state !== 'ready')) return <SkeletonBlock rows={7} label="Loading model strategy" />

  return (
    <div className="stack">
      <section className="card" aria-labelledby="models-heading">
        <h2 id="models-heading" className="design__heading">Model per step kind</h2>
        <p className="muted">
          A provider and model for each kind of step, such as a strong one to plan and a balanced one to write code.{' '}
          <InfoTip topic="the model per step kind" text="Applies to every factory whose model strategy is By step kind (the default), unless the factory maps that kind itself or the step overrides it. Rows left on Default use the factory's default provider, then the app default (Settings → General)." />
        </p>
        {providers.state === 'error' && providers.data.length === 0 ? (
          <p className="field__error" role="alert">Could not load providers: {providers.error ?? 'unknown error'}.</p>
        ) : null}
        <KindModelsEditor
          labelledBy="models-heading"
          inheritLabel="Default"
          value={draft}
          onChange={(next) => {
            dirty.current = true
            setDraft(next)
          }}
        />
      </section>
      <section className="card" aria-labelledby="models-order-heading">
        <h2 id="models-order-heading" className="design__heading">How a step’s model is chosen</h2>
        <ol className="models-order">
          <li>The step’s own provider override (Design tab, inside the step).</li>
          <li>The provider picked when starting the run.</li>
          <li>The factory’s mapping for the step’s kind (Design tab → Model strategy).</li>
          <li>The mapping for the step’s kind here.</li>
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
