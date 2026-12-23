import { useEffect, useState } from 'react'
import type { Settings } from '@shared/domain'
import { Button } from '@/components/Button'
import { Field, NumberField, Switch } from '@/components/Fields'
import { SettingsBlock } from '@/components/SettingsList'
import { useDebounced } from '@/lib/hooks'
import { saveSettings } from '@/state/theme'
import { useUi } from '@/state/ui'
import { DataBlock, StartOverBlock } from './DataBlock'
import { SettingsGate } from './SettingsGate'
import { SetupBlock } from './SetupBlock'
import { useFlushOnLeave } from './unsaved'
import { UpdatesBlock } from './UpdatesBlock'

function UiScale({ id, value }: { id: string; value: number }) {
  const [local, setLocal] = useState(value)
  const debounced = useDebounced(local, 350)
  const save = (uiScale: number): void => {
    if (uiScale !== value) void saveSettings({ uiScale })
  }
  useEffect(() => setLocal(value), [value])
  useEffect(() => {
    save(debounced)
    // Only a settled slider position is persisted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced])
  useFlushOnLeave(() => save(local))
  return (
    <div className="settings-line">
      <input id={id} type="range" className="range" min={0.8} max={1.5} step={0.05} value={local} aria-valuetext={`${Math.round(local * 100)} percent`} onChange={(e) => setLocal(Number(e.target.value))} />
      <span className="mono">{Math.round(local * 100)}%</span>
    </div>
  )
}

export function GeneralSection() {
  return (
    <div className="page__body">
      <SetupBlock />
      <SettingsGate>{(settings) => <Preferences settings={settings} />}</SettingsGate>
      <DataBlock />
      <StartOverBlock />
    </div>
  )
}

function Preferences({ settings }: { settings: Settings }) {
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen)
  const { forEach } = settings
  const saveForEach = (patch: Partial<Settings['forEach']>): void => void saveSettings({ forEach: { ...forEach, ...patch } })
  return (
    <>
      <SettingsBlock title="App" action={<Button size="sm" icon="command" onClick={() => setShortcutsOpen(true)}>Keyboard shortcuts</Button>}>
        <Field label="Text and interface size">{(id) => <UiScale id={id} value={settings.uiScale} />}</Field>
        <Field label="Runs kept in history" hint="Older runs are deleted. 0 keeps all of them.">
          {(id) => <NumberField id={id} min={0} max={100_000} step={50} value={settings.maxRunsKept} onCommit={(maxRunsKept) => void saveSettings({ maxRunsKept })} />}
        </Field>
      </SettingsBlock>

      <UpdatesBlock />

      <SettingsBlock title="For each item" description="Lets a step read a list and run the same steps once per item. A factory can turn it on or off for itself.">
        <Switch checked={forEach.enabled} onChange={(enabled) => saveForEach({ enabled })} label="Let factories run steps for each item" description="Each copy costs like a run of its own." />
        <div className="form-row">
          <Field label="Most items per step" hint="Up to 50.">
            {(id) => <NumberField id={id} min={1} max={50} value={forEach.maxItems} onCommit={(maxItems) => saveForEach({ maxItems })} />}
          </Field>
          <Field label="Most at the same time" hint="Up to 8.">
            {(id) => <NumberField id={id} min={1} max={8} value={forEach.maxConcurrency} onCommit={(maxConcurrency) => saveForEach({ maxConcurrency })} />}
          </Field>
        </div>
      </SettingsBlock>

      <SettingsBlock title="Editors" description="Run your factories from an editor that supports ACP. They run here, with the same approvals, and the editor answers the questions.">
        <Switch
          checked={settings.acpAgent === true}
          onChange={(acpAgent) => void saveSettings({ acpAgent })}
          label="Use Forgeloop from editors (ACP)"
          description={<>Opens a private socket that only a program with a random token can use. The command for your editor is saved in <code>acp-agent.json</code> in the data folder.</>}
        />
      </SettingsBlock>
    </>
  )
}
