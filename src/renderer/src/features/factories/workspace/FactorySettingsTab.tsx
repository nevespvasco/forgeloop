import { useEffect } from 'react'
import type { FactorySettingsPart } from '@/lib/router'
import type { FactoryDraft } from '../useFactoryDraft'
import { SafetyPanel } from './SafetyPanel'
import { SchedulePanel } from './SchedulePanel'

/** Everything about a factory that is not its task, steps, models or skills, on one page: limits, permissions, schedule, advanced (ADR-0177). */
export function FactorySettingsTab({ draft, part }: { draft: FactoryDraft; part: FactorySettingsPart | undefined }) {
  // A link to one part (the schedule, the permissions) lands on it instead of at the top.
  useEffect(() => {
    if (part) document.getElementById(`factory-settings-${part}`)?.scrollIntoView({ block: 'start' })
  }, [part])
  return (
    <div className="stack factory-settings">
      <div id="factory-settings-limits"><SafetyPanel draft={draft} part="budget" /></div>
      <div id="factory-settings-permissions"><SafetyPanel draft={draft} part="safety" /></div>
      <div id="factory-settings-schedule"><SchedulePanel draft={draft} /></div>
      <div id="factory-settings-advanced"><SafetyPanel draft={draft} part="agents" /></div>
    </div>
  )
}
