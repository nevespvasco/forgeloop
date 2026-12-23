import { FieldInput, FormField } from 'aifactory-ui'
import { Section, SwitchRow } from '../../components/ui'
import { Fields, NumberField, type TabProps } from './shared'

/** How much runs at once, how much of the allowance is kept back, when to give up, and when to be told. */
export function LimitsTab({ config, patch }: TabProps) {
  const { notify } = config
  return (
    <>
      <Section title="How much runs at once">
        <div className="ap-panel__body">
          <Fields>
            <NumberField label="Tasks at once" hint="Being worked on or waiting for their checks. Empty means no limit." placeholder="No limit" value={config.maxActiveTasks} min={1} max={50} onChange={(maxActiveTasks) => patch({ maxActiveTasks })} />
            <NumberField label="Helpers per task" hint="Sub-agents one task may start side by side." value={config.maxSubagents} min={0} max={4} onChange={(n) => patch({ maxSubagents: n ?? config.maxSubagents })} />
            <NumberField label="Allowance kept for fixes (%)" hint="Left free for pull requests that are already open: failing checks and reviews." value={Math.round(config.reserveFraction * 100)} min={0} max={60} onChange={(n) => patch({ reserveFraction: (n ?? 0) / 100 })} />
            <NumberField label="Fix attempts" hint="A fix of a failing check, a review or a conflict is one attempt. After this many the task is blocked and needs you." value={config.maxFixAttempts} min={1} max={10} onChange={(n) => patch({ maxFixAttempts: n ?? config.maxFixAttempts })} />
          </Fields>
        </div>
      </Section>
      <Section title="Heads-ups">
        <SwitchRow label="Tell me how much a task has used" hint="Only a heads-up: nothing is ever stopped or failed for tokens or time. You can mute it for one task on its page." checked={notify.enabled} onChange={(enabled) => patch({ notify: { ...notify, enabled } })} />
        {notify.enabled ? (
          <div className="ap-panel__body">
            <Fields>
              <FormField label="Every so many million tokens" hint="0 switches this part off.">
                <FieldInput type="number" min={0} max={1000} step={0.5} value={notify.everyTokens / 1_000_000} onChange={(e) => patch({ notify: { ...notify, everyTokens: Math.min(1e9, Math.max(0, Math.round(Number(e.target.value || 0) * 1_000_000))) } })} />
              </FormField>
              <NumberField label="Every so many minutes" hint="0 switches this part off." value={notify.everyMinutes} min={0} max={10_080} onChange={(n) => patch({ notify: { ...notify, everyMinutes: n ?? 0 } })} />
            </Fields>
          </div>
        ) : null}
      </Section>
    </>
  )
}
