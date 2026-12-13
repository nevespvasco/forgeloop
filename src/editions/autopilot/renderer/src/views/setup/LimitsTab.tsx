import { FieldInput, FormField } from '@nevespvasco/dark-ui-kit'
import { parseBounded, parseLimit, parsePercent } from '../../lib/setup'
import { Group, TabHead, type TabProps } from './shared'

/** How much Autopilot may do at once, and how much of your allowance it keeps back. */
export function LimitsTab({ config, patch }: TabProps) {
  return (
    <>
      <TabHead title="Limits">How much work runs at the same time in this project, and how much of your provider allowance is kept for fixes.</TabHead>
      <Group title="At the same time">
        <FormField label="Tasks at once" hint="Tasks that are being worked on or waiting for their checks. Empty means no limit.">
          <FieldInput inputMode="numeric" placeholder="No limit" value={config.maxActiveTasks ?? ''} onChange={(e) => patch({ maxActiveTasks: parseLimit(e.target.value, config.maxActiveTasks) })} />
        </FormField>
        <FormField label="Sub-agents at most" hint="Helpers that one task may start in parallel. From 0 to 4.">
          <FieldInput type="number" inputMode="numeric" min={0} max={4} value={config.maxSubagents} onChange={(e) => patch({ maxSubagents: parseBounded(e.target.value, 0, 4, config.maxSubagents) })} />
        </FormField>
      </Group>
      <Group title="Allowance">
        <FormField label="Kept for fixes (%)" hint="Part of your provider allowance left free for pull requests that are already open: failing checks and reviews. From 0 to 60.">
          <FieldInput inputMode="numeric" value={Math.round(config.reserveFraction * 100)} onChange={(e) => patch({ reserveFraction: parsePercent(e.target.value, config.reserveFraction) })} />
        </FormField>
      </Group>
    </>
  )
}
