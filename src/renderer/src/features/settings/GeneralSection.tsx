import { CardHeader } from 'aifactory-ui'
import { useEffect, useState } from 'react'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import { useDebounced } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { supervisedPolicy } from '@shared/autonomy-helpers'
import { Field, NumberField, Switch } from '@/components/Fields'
import { AutonomyEditor } from '@/features/factories/AutonomyEditor'
import { PauseAutonomy } from '@/features/factories/PauseAutonomy'
import { AboutSection } from './AboutSection'
import { SetupSection } from './SetupSection'
import { Card } from '@/components/Card'

function UiScale({ value }: { value: number }) {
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
        id="ui-scale"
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
  return (
    <div className="stack">
      <SetupSection />
      <Preferences />
      <AboutSection />
    </div>
  )
}

function Preferences() {
  const [tab, setTab] = useState<GeneralTab>('appearance')
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings) return <SkeletonBlock rows={5} label="Loading settings" />

  return (
    <div className="settings-general stack">
      <Tabs<GeneralTab> label="General settings" idPrefix="general" tabs={TABS} value={tab} onChange={setTab} />
      <div className="stack" {...tabPanelProps('general', tab)}>
        {tab === 'appearance' ? (
          <Card as="section"  aria-label="Appearance">
            <CardHeader title="Appearance" />
            <div className="field">
              <label className="field__label" htmlFor="ui-scale">Interface scale</label>
              <UiScale value={settings.uiScale} />
            </div>
          </Card>
        ) : null}

        {tab === 'autonomy' ? (
          <Card as="section"  aria-label="Autonomy">
            <CardHeader title="Autonomy" />
            <p className="muted">The default for every factory that does not choose its own: how much a run may do without you. It stays on this computer and is never exported.</p>
            <AutonomyEditor value={settings.autonomy ?? supervisedPolicy()} onChange={(autonomy) => void saveSettings({ autonomy })} />
            <Switch
              checked={settings.acceptImportedAutonomy}
              onChange={(on) => void saveSettings({ acceptImportedAutonomy: on })}
              label="Keep the autonomy policy of imported factories"
              description="Off by default: an imported factory always starts Supervised, whatever its file says. Turn this on only for files you wrote yourself."
            />
            <PauseAutonomy />
            <div className="settings-subsection">
              <CardHeader title="For each item" />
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
          <Card as="section"  aria-label="Editors">
            <CardHeader title="Editors" />
            <p className="muted">Let an editor or another ACP client run your factories. Each session is a project folder; its factories run here, with the same gates, and the editor answers the questions.</p>
            <Switch
              checked={settings.acpAgent === true}
              onChange={(on) => void saveSettings({ acpAgent: on })}
              label="Use Forgeloop from editors (ACP)"
              description="Off by default. While on, the app listens on a private socket that only a program holding a random token can use. The command to give the editor is saved in acp-agent.json in the app’s data folder."
            />
          </Card>
        ) : null}
      </div>
    </div>
  )
}
