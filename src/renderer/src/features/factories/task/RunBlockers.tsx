import type { Factory } from '@shared/domain'
import { Icon } from '@/components/Icon'
import { describeBlocker, type ProviderProblems, type runBlockers } from '@/lib/factoryFlow'
import { navigate } from '@/lib/router'

interface Props {
  factory: Factory
  blockers: ReturnType<typeof runBlockers>
  notReady: ProviderProblems['notReady']
  problems: ProviderProblems
  providers: Parameters<typeof describeBlocker>[1]
  levels: Parameters<typeof describeBlocker>[2]
}

/** Why a run would fail before it starts: a provider that is gone, not ready, or no provider at all. */
export function RunBlockers({ factory, blockers, notReady, problems, providers, levels }: Props) {
  return (
    <>
      {blockers.map((b) => (
        <div key={`${b.where}:${b.providerId}:${b.tier ?? ''}`} className="callout callout--error" role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            {describeBlocker(b, providers, levels)}{' '}
            {b.where === 'level' ? (
              <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'models' })}>Open Settings → Models</button>
            ) : (
              <button type="button" className="link-button" onClick={() => navigate({ page: 'factory', id: factory.id, tab: b.where === 'factory' ? 'model' : 'steps' })}>Choose another provider</button>
            )}
          </div>
        </div>
      ))}
      {notReady.map((p) => (
        <div key={p.id} className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            {p.name} is not ready ({p.reason}).{' '}
            {p.factoryDefault ? 'This factory names it as its provider' : 'A step or a tier row of this factory names it'}, so the run will fail until it is set up or another provider is chosen.{' '}
            <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Open settings</button>
            {p.factoryDefault ? (
              <>
                {' · '}
                <button type="button" className="link-button" onClick={() => navigate({ page: 'factory', id: factory.id, tab: 'model' })}>Choose another provider</button>
              </>
            ) : null}
          </div>
        </div>
      ))}
      {problems.noneReady ? (
        <div className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            No provider is ready, so the run will fail. Turn one on or add one.{' '}
            <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Open settings</button>
          </div>
        </div>
      ) : null}
    </>
  )
}
