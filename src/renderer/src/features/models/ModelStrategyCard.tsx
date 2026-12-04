import { useState } from 'react'
import type { Factory, ModelStrategy } from '@shared/domain'
import type { ModelTier } from '@shared/domain-helpers'
import { Button } from '@/components/Button'
import { Segmented } from '@/components/Fields'
import { Link } from '@/components/Link'
import { setStepTier } from '@/lib/modelStrategy'
import { MODEL_STEP_KINDS } from '@shared/domain-helpers'
import { AdvancedSection } from './AdvancedSection'
import { KindModelsEditor } from './KindModelsEditor'
import { StepModelTable } from './StepModelTable'
import { SuggestTiersDialog } from './SuggestTiersDialog'
import { TierModelsEditor } from './TierModelsEditor'
import { InfoTip } from '@/components/InfoTip'

interface Props {
  factory: Factory
  update(recipe: (factory: Factory) => Factory): void
}

/**
 * Design tab: single model or per step, what each step will use (with its difficulty tier, editable right there), the
 * factory's own tier and kind mappings, and a way to have a model rate the steps (ADR-0025, ADR-0037).
 */
export function ModelStrategyCard({ factory, update }: Props) {
  const [suggesting, setSuggesting] = useState(false)
  const strategy: ModelStrategy = factory.modelStrategy ?? 'by-kind'
  const kindsMapped = MODEL_STEP_KINDS.filter((k) => factory.kindModels?.[k]?.providerId || factory.kindModels?.[k]?.model).length
  const setStrategy = (next: ModelStrategy): void =>
    update((f) => {
      const { modelStrategy: _old, ...rest } = f
      return next === 'single' ? { ...rest, modelStrategy: 'single' } : rest
    })

  return (
    <section className="card model-strategy" aria-labelledby="model-strategy-heading">
      <div className="model-strategy__head">
        <h2 id="model-strategy-heading" className="design__heading">Model strategy</h2>
        <Segmented<ModelStrategy>
          label="Model strategy"
          size="sm"
          value={strategy}
          options={[
            { value: 'single', label: 'Single model' },
            { value: 'by-kind', label: 'Per step' }
          ]}
          onChange={setStrategy}
        />
      </div>
      {strategy === 'single' ? (
        <p className="muted">
          Every step uses the default provider and model above, unless it overrides them.{' '}
          <InfoTip topic="the single model strategy" text="Tier and kind mappings, here and in Settings, are ignored while the strategy is Single model." />
        </p>
      ) : (
        <p className="muted">
          Give each step a tier for how hard it is; the tier mapping turns it into a model. Auto steps use their kind’s mapping, or else the tier their kind usually needs.{' '}
          <InfoTip
            topic="tiers"
            text="A step that follows a detailed plan is usually Balanced: the plan holds the hard decisions. Loops can escalate their later passes to Most capable. Unset rows follow Settings → Models. A step's own provider override always wins."
          />
        </p>
      )}

      <div className="model-strategy__head">
        <h3 id="step-models-heading" className="factory-settings__title">What each step will use</h3>
        {strategy === 'single' ? null : (
          <div className="model-strategy__actions">
            <Button size="sm" icon="sparkles" onClick={() => setSuggesting(true)}>Suggest tiers…</Button>
          </div>
        )}
      </div>
      <StepModelTable
        factory={factory}
        labelledBy="step-models-heading"
        {...(strategy === 'single' ? {} : { onTierChange: (id: string, tier: ModelTier | undefined) => update((f) => ({ ...f, steps: setStepTier(f.steps, id, tier) })) })}
      />

      {strategy === 'single' ? null : (
        <>
          <h3 id="factory-tier-models-heading" className="factory-settings__title">This factory’s model per tier</h3>
          <TierModelsEditor
            labelledBy="factory-tier-models-heading"
            inheritLabel="Settings / kind"
            value={factory.tierModels}
            onChange={(next) =>
              update((f) => {
                const { tierModels: _old, ...rest } = f
                return next ? { ...rest, tierModels: next } : rest
              })
            }
          />
          <AdvancedSection title="model per step kind" status={kindsMapped ? `${kindsMapped} mapped` : 'not used'} initiallyOpen={kindsMapped > 0}>
            <h3 id="factory-kind-models-heading" className="factory-settings__title">This factory’s model per step kind</h3>
            <p className="faint">
              Only for steps left on Auto, and it wins over the tier their kind usually needs. Most factories do not need it: the
              model per tier covers them. Unset rows follow <Link to={{ page: 'settings', section: 'models' }}>Settings → Models</Link>.
            </p>
            <KindModelsEditor
              labelledBy="factory-kind-models-heading"
              inheritLabel="Settings / default"
              value={factory.kindModels}
              onChange={(next) =>
                update((f) => {
                  const { kindModels: _old, ...rest } = f
                  return next ? { ...rest, kindModels: next } : rest
                })
              }
            />
          </AdvancedSection>
        </>
      )}
      <SuggestTiersDialog open={suggesting} factory={factory} onClose={() => setSuggesting(false)} onApply={(steps) => update((f) => ({ ...f, steps }))} />
    </section>
  )
}
