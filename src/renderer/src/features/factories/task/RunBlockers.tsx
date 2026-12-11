import type { Factory } from '@shared/domain'
import { Icon } from '@/components/Icon'
import { describeBlocker, type ProviderProblems, type runBlockers } from '@/lib/factoryFlow'
import { navigate } from '@/lib/router'
import { Callout } from '@nevespvasco/dark-ui-kit'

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
        <Callout tone="danger" key={`${b.where}:${b.providerId}:${b.tier ?? ''}`} role="alert" icon={<Icon name="alert" size={16} />}>
            {describeBlocker(b, providers, levels)}{' '}
            {b.where === 'level' ? (
              <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'models' })}>Open Settings → Models</button>
            ) : (
              <button type="button" className="link-button" onClick={() => navigate({ page: 'factory', id: factory.id, tab: b.where === 'factory' ? 'model' : 'steps' })}>Choose another provider</button>
            )}
          
</Callout>
      ))}
      {notReady.map((p) => (
        <Callout tone="warning" key={p.id} role="status" icon={<Icon name="alert" size={16} />}>
            {p.name} is not ready ({p.reason}).{' '}
            {p.factoryDefault ? 'This factory names it as its provider' : 'A step or a tier row of this factory names it'}, so the run will fail until it is set up or another provider is chosen.{' '}
            <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Open settings</button>
            {p.factoryDefault ? (
              <>
                {' · '}
                <button type="button" className="link-button" onClick={() => navigate({ page: 'factory', id: factory.id, tab: 'model' })}>Choose another provider</button>
              </>
            ) : null}
          
</Callout>
      ))}
      {problems.noneReady ? (
        <Callout tone="warning" role="status" icon={<Icon name="alert" size={16} />}>
            No provider is ready, so the run will fail. Turn one on or add one.{' '}
            <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Open settings</button>
          
</Callout>
      ) : null}
    </>
  )
}
