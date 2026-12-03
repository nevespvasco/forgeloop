import type { Factory, ModelStrategy } from '@shared/domain'
import { Segmented } from '@/components/Fields'
import { Link } from '@/components/Link'
import { KindModelsEditor } from './KindModelsEditor'
import { StepModelTable } from './StepModelTable'
import { InfoTip } from '@/components/InfoTip'

interface Props {
  factory: Factory
  update(recipe: (factory: Factory) => Factory): void
}

/** Design tab: single model or by step kind, the factory's own kind mapping, and what each step will really use. */
export function ModelStrategyCard({ factory, update }: Props) {
  const strategy: ModelStrategy = factory.modelStrategy ?? 'by-kind'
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
            { value: 'by-kind', label: 'By step kind' }
          ]}
          onChange={setStrategy}
        />
      </div>
      {strategy === 'single' ? (
        <p className="muted">
          Every step uses the default provider and model above, unless it overrides them.{' '}
          <InfoTip topic="the single model strategy" text="Kind mappings, here and in Settings, are ignored while the strategy is Single model." />
        </p>
      ) : (
        <>
          <p className="muted">
            Each kind of step can use its own provider and model. Unset rows follow <Link to={{ page: 'settings', section: 'models' }}>Settings → Models</Link>.{' '}
            <InfoTip topic="the kind mapping" text="Rows left on Settings / default follow Settings → Models, then the default above. A step's own override always wins." />
          </p>
          <h3 id="factory-kind-models-heading" className="factory-settings__title">This factory’s mapping</h3>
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
        </>
      )}
      <h3 id="step-models-heading" className="factory-settings__title">What each step will use</h3>
      <StepModelTable factory={factory} labelledBy="step-models-heading" />
    </section>
  )
}
