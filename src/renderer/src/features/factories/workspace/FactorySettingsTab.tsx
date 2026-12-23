import { useEffect } from 'react'
import { SettingsBlock } from '@/components/SettingsList'
import type { FactorySettingsPart } from '@/lib/router'
import type { FactoryDraft } from '../useFactoryDraft'
import { AdvancedSettings, LimitSettings, PermissionSettings } from './SafetyPanel'
import { scrollToPart } from './scrollToPart'
import { ScheduleSettings } from './SchedulePanel'

/** Everything about a factory that is not its task, steps, models or skills, on one page: limits, permissions, schedule, advanced (ADR-0177). */
export function FactorySettingsTab({ draft, part }: { draft: FactoryDraft; part: FactorySettingsPart | undefined }) {
  // A link to one part (the schedule, the permissions) lands on it instead of at the top.
  useEffect(() => {
    if (part) scrollToPart(`factory-settings-${part}`)
  }, [part])
  const { factory } = draft
  if (!factory) return null
  return (
    <div className="factory-settings">
      <SettingsBlock id="factory-settings-limits" title="Limits" description="A run stops when it passes one of these.">
        <LimitSettings draft={draft} factory={factory} />
      </SettingsBlock>
      <SettingsBlock id="factory-settings-permissions" title="Permissions" description="They stay on this computer: an export never includes them and an import resets them.">
        <PermissionSettings draft={draft} factory={factory} />
      </SettingsBlock>
      <SettingsBlock id="factory-settings-schedule" title="Schedule">
        <ScheduleSettings draft={draft} factory={factory} />
      </SettingsBlock>
      <SettingsBlock id="factory-settings-advanced" title="Advanced">
        <AdvancedSettings draft={draft} factory={factory} />
      </SettingsBlock>
    </div>
  )
}
