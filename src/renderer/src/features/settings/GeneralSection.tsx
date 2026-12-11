import { useEffect, useState } from 'react'
import type { Settings } from '@shared/domain'
import { supervisedPolicy } from '@shared/autonomy-helpers'
import { Card, CardHeader } from '@/components/Card'
import { Field, FieldGroup, NumberField, Segmented, Switch } from '@/components/Fields'
import { SectionHeading } from '@/components/SectionHeading'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { AutonomyEditor } from '@/features/factories/AutonomyEditor'
import { PauseAutonomy } from '@/features/factories/PauseAutonomy'
import { useDebounced } from '@/lib/hooks'
import { saveSettings } from '@/state/theme'
import { SettingsGate } from './SettingsGate'

/** KIT GAP: the kit has no Slider, so the range input stays raw; `id` lets a `Field` label it. */
function UiScale({ id, value }: { id: string; value: number }) {
  const [local, setLocal] = useState(value)
  const debounced = useDebounced(local, 350)
  useEffect(() => setLocal(value), [value])
  useEffect(() => {
    if (debounced !== value) void saveSettings({ uiScale: debounced })
    // Only a settled slider position is persisted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced])
  return (
    <div className="row">
      <input
        id={id}
        type="range"
        className="range"
        min={0.8}
        max={1.5}
        step={0.05}
        value={local}
        aria-valuetext={`${Math.round(local * 100)} percent`}
        onChange={(e) => setLocal(Number(e.target.value))}
      />
      <span className="mono">{Math.round(local * 100)}%</span>
    </div>
  )
}

type GeneralTab = 'appearance' | 'autonomy' | 'editors'

const TABS: readonly TabItem<GeneralTab>[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'autonomy', label: 'Autonomy' },
  { id: 'editors', label: 'Editors' }
]

export function GeneralSection() {
  return <SettingsGate narrow>{(settings) => <GeneralPanel settings={settings} />}</SettingsGate>
}

function GeneralPanel({ settings }: { settings: Settings }) {
  const [tab, setTab] = useState<GeneralTab>('appearance')
  return (
    <>
      <Tabs<GeneralTab> label="General settings" idPrefix="general" tabs={TABS} value={tab} onChange={setTab} />
      <div className="stack" {...tabPanelProps('general', tab)}>
        {tab === 'appearance' ? (
          <Card aria-labelledby="appearance-heading">
            <CardHeader id="appearance-heading" title="Appearance" />
            <FieldGroup legend="Theme">
              <Segmented
                label="Theme"
                value={settings.theme}
                options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'Follow system' }]}
                onChange={(theme) => void saveSettings({ theme })}
              />
            </FieldGroup>
            <Field label="Interface scale">{(id) => <UiScale id={id} value={settings.uiScale} />}</Field>
          </Card>
        ) : null}

        {tab === 'autonomy' ? (
          <Card aria-labelledby="autonomy-heading">
            <CardHeader
              id="autonomy-heading"
              title="Autonomy"
              topic="autonomy"
              tip="The default for every factory that does not choose its own: how much a run may do without you. It stays on this computer and is never exported."
            />
            <AutonomyEditor value={settings.autonomy ?? supervisedPolicy()} onChange={(autonomy) => void saveSettings({ autonomy })} />
            <Switch
              checked={settings.acceptImportedAutonomy}
              onChange={(on) => void saveSettings({ acceptImportedAutonomy: on })}
              label="Keep the autonomy policy of imported factories"
              description="Off by default: an imported factory always starts Supervised, whatever its file says. Turn this on only for files you wrote yourself."
            />
            <PauseAutonomy />
            <div className="settings-subsection">
              <SectionHeading as="h3" size="sub">For each item</SectionHeading>
              <Switch
                checked={settings.forEach.enabled}
                onChange={(on) => void saveSettings({ forEach: { ...settings.forEach, enabled: on } })}
                label="Let factories run steps for each item"
                description="Off by default. A “For each item” step reads a list from an earlier step and runs the same steps once per item, a few at a time. Each copy costs like a run of its own. A factory can turn it on or off for itself."
              />
              <div className="form-row">
                <Field label="Most items per step" hint="No step goes over this, whatever it says. Up to 50.">
                  {(id) => <NumberField id={id} min={1} max={50} value={settings.forEach.maxItems} onCommit={(maxItems) => void saveSettings({ forEach: { ...settings.forEach, maxItems } })} />}
                </Field>
                <Field label="Most copies at the same time" hint="Up to 8.">
                  {(id) => <NumberField id={id} min={1} max={8} value={settings.forEach.maxConcurrency} onCommit={(maxConcurrency) => void saveSettings({ forEach: { ...settings.forEach, maxConcurrency } })} />}
                </Field>
              </div>
            </div>
          </Card>
        ) : null}

        {tab === 'editors' ? (
          <Card aria-labelledby="acp-agent-heading">
            <CardHeader
              id="acp-agent-heading"
              title="Editors"
              topic="editors"
              tip="Let an editor or another ACP client run your factories. Each session is a project folder; its factories run here, with the same gates, and the editor answers the questions."
            />
            <Switch
              checked={settings.acpAgent === true}
              onChange={(on) => void saveSettings({ acpAgent: on })}
              label="Use Forgeloop from editors (ACP)"
              description="Off by default. While on, the app listens on a private socket that only a program holding a random token can use. The command to give the editor is saved in acp-agent.json in the app’s data folder."
            />
          </Card>
        ) : null}
      </div>
    </>
  )
}
