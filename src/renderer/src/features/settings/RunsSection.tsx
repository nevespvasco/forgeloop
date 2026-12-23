import type { Settings } from '@shared/domain'
import { supervisedPolicy } from '@shared/autonomy-helpers'
import { Field, NumberField, Switch } from '@/components/Fields'
import { SettingsBlock } from '@/components/SettingsList'
import { AutonomyEditor } from '@/features/factories/AutonomyEditor'
import { PauseAutonomy } from '@/features/factories/PauseAutonomy'
import { saveSettings } from '@/state/theme'
import { IgnoredFilesBlock } from './IgnoredFilesBlock'
import { NewFactoriesBlock } from './NewFactoriesBlock'
import { SettingsGate } from './SettingsGate'

/** What runs may do and what they start from: autonomy, schedules, new-factory defaults, ignored files, memory (ADR-0177). */
export function RunsSection() {
  return (
    <div className="settings-general">
      <SettingsGate>
        {(settings) => (
          <>
            <AutonomyBlock settings={settings} />
            <SettingsBlock title="Schedules">
              <Switch
                checked={settings.schedulerEnabled}
                onChange={(schedulerEnabled) => void saveSettings({ schedulerEnabled })}
                label="Run scheduled factories"
                description="Turn off to pause every schedule. Schedules only run while Forgeloop is open."
              />
            </SettingsBlock>
            <NewFactoriesBlock settings={settings} />
            <IgnoredFilesBlock settings={settings} />
            <SettingsBlock title="Memory">
              <Field label="Most memory in a prompt (characters)" hint="What does not fit is left out.">
                {(id) => <NumberField id={id} min={0} max={100_000} step={500} value={settings.memoryBudgetChars} onCommit={(memoryBudgetChars) => void saveSettings({ memoryBudgetChars })} />}
              </Field>
            </SettingsBlock>
          </>
        )}
      </SettingsGate>
    </div>
  )
}

function AutonomyBlock({ settings }: { settings: Settings }) {
  return (
    <SettingsBlock title="Autonomy" description="How much a run may do without asking you, unless a factory has its own setting.">
      <PauseAutonomy />
      <AutonomyEditor value={settings.autonomy ?? supervisedPolicy()} onChange={(autonomy) => void saveSettings({ autonomy })} />
      <Switch
        checked={settings.acceptImportedAutonomy}
        onChange={(acceptImportedAutonomy) => void saveSettings({ acceptImportedAutonomy })}
        label="Keep the autonomy setting of imported factories"
        description="Off: an imported factory always starts Supervised. Turn on only for files you wrote yourself."
      />
    </SettingsBlock>
  )
}
