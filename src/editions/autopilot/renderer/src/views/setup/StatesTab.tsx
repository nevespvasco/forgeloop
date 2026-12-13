import { FieldInput, FormField } from '@nevespvasco/dark-ui-kit'
import type { StateEvent } from '@autopilot/shared/types'
import { EVENT_HINT, EVENT_LABEL, FLOW_EVENTS, setState, statePreview } from '../../lib/setup'
import { TabHead, type TabProps } from './shared'

/** The values Autopilot writes into a task as it goes, drawn as the path a task takes. */
export function StatesTab({ config, patch }: TabProps) {
  const field = (event: StateEvent) => (
    <FormField label={EVENT_LABEL[event]} required={event === 'taken'} optionalLabel={event === 'taken' ? undefined : 'optional'} hint={EVENT_HINT[event]}>
      <FieldInput value={config.stateMap[event] ?? ''} list="ap-states" onChange={(e) => patch({ stateMap: setState(config, event, e.target.value).stateMap })} />
    </FormField>
  )
  return (
    <>
      <TabHead title="States your tasks move through">As a task goes along, Autopilot writes these values into its state, so you can follow it in your own tool. A box left empty leaves the task where it is.</TabHead>
      <p className="ap-preview" aria-label="The path of a task">
        <span className="ap-faint">What you will see</span>
        <code>{statePreview(config)}</code>
      </p>
      <ol className="ap-flow-states" aria-label="Moments of a task">
        <li className="ap-flow-states__ready">
          <span className="ap-faint">Start</span>
          <strong>{config.readyStates[0] ?? 'ready'}</strong>
          <span className="ap-faint">A task in a ready state is taken.</span>
        </li>
        {FLOW_EVENTS.map((event) => <li key={event}>{field(event)}</li>)}
      </ol>
      <section className="ap-group" aria-label="If something goes wrong">
        <h4>If something goes wrong</h4>
        <div className="ap-grid">{field('blocked')}</div>
      </section>
    </>
  )
}
