import type { Settings } from '@shared/domain'
import { BUILTIN_CONTEXT_IGNORE, isSecretPattern, missingSecretPatterns } from '@shared/context-defaults'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Icon } from '@/components/Icon'
import { SettingsBlock } from '@/components/SettingsList'
import { PatternList } from '@/features/factories/PatternList'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'

/** The app-wide ignore list for the files a run can send. A project can switch single entries off. */
export function IgnoredFilesBlock({ settings }: { settings: Settings }) {
  const list = settings.contextIgnore ?? BUILTIN_CONTEXT_IGNORE
  const customised = settings.contextIgnore !== undefined
  const exposed = missingSecretPatterns(list)

  const reset = async (): Promise<void> => {
    const ok = await confirm({ title: 'Reset the ignore list?', message: 'Your own entries are removed and the built-in list is used again.', confirmLabel: 'Reset', danger: true })
    if (ok) void saveSettings({ contextIgnore: undefined })
  }

  return (
    <SettingsBlock title="Ignored files" description="Never sent to the model, in any factory. A project can change this for itself.">
      {exposed.length > 0 ? (
        <Callout tone="warning" role="status" icon={<Icon name="alert" size={16} />}>
          These credential patterns are not ignored: <code>{exposed.join(' ')}</code>. A matching file that a factory includes is sent to the model.
        </Callout>
      ) : null}
      <PatternList
        label="Ignored"
        patterns={list}
        placeholder="*.log, tmp/, !keep.log"
        onChange={(contextIgnore) => void saveSettings({ contextIgnore })}
        decorate={(pattern) => (isSecretPattern(pattern) ? <Badge tone="warning" icon="lock" title="Usually holds credentials">secret</Badge> : null)}
      />
      <p className="field__hint">
        <code>*</code> <code>**</code> <code>?</code> are wildcards, a trailing <code>/</code> matches folders only, and a leading <code>!</code> keeps what another entry would ignore. Images,
        archives and other binary files are always skipped.
      </p>
      {customised ? (
        <div className="settings-line">
          <Button variant="danger" onClick={() => void reset()}>Reset to the built-in list…</Button>
        </div>
      ) : (
        <p className="field__hint">This is the built-in list. It picks up additions in new versions until you change it.</p>
      )}
    </SettingsBlock>
  )
}
