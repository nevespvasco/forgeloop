import { BUILTIN_CONTEXT_IGNORE, isSecretPattern, missingSecretPatterns } from '@shared/context-defaults'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Field, NumberField } from '@/components/Fields'
import { ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { PatternList } from '@/features/factories/PatternList'
import { confirm } from '@/state/confirm'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { Card } from '@/components/Card'

/** The app-wide ignore list for the factory context. A project can switch single entries off. */
export function ContextSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings) return <SkeletonBlock rows={5} label="Loading settings" />

  const list = settings.contextIgnore ?? BUILTIN_CONTEXT_IGNORE
  const customised = settings.contextIgnore !== undefined
  const exposed = missingSecretPatterns(list)

  return (
    <div className="settings-general stack">
      <Card as="section"  aria-labelledby="ignore-heading">
        <h2 id="ignore-heading" className="design__heading">Files ignored by default</h2>
        <p className="muted">
          Files and folders that never go into <code>{'{{files}}'}</code> or the file tree, in every factory. A project can switch single entries off and add its own excludes.
        </p>
        {exposed.length > 0 ? (
          <div className="callout callout--warning" role="status">
            <Icon name="alert" size={16} />
            <div className="callout__body">
              These credential patterns are not ignored: <code>{exposed.join(' ')}</code>. A matching file that a factory includes is sent to the model.
            </div>
          </div>
        ) : null}
        <PatternList
          label="Ignored"
          patterns={list}
          placeholder="*.log, tmp/, !keep.log"
          onChange={(contextIgnore) => void saveSettings({ contextIgnore })}
          decorate={(pattern) => (isSecretPattern(pattern) ? <Badge tone="warning" icon="lock" title="Usually holds credentials">secret</Badge> : null)}
        />
        <p className="field__hint">
          <code>*</code> <code>**</code> <code>?</code> are wildcards, a trailing <code>/</code> matches folders only, and a leading <code>!</code> keeps what another entry in this list would ignore.
          Binary files (images, archives, fonts, media, compiled code) are always skipped.
        </p>
        <div className="row">
          <Button
            variant="danger"
            disabled={!customised}
            onClick={async () => {
              const ok = await confirm({ title: 'Reset the ignore list?', message: 'Your own entries are removed and the built-in list is used again.', confirmLabel: 'Reset', danger: true })
              if (ok) void saveSettings({ contextIgnore: undefined })
            }}
          >
            Reset to built-in defaults…
          </Button>
          {customised ? null : <span className="faint">Using the built-in list, which picks up additions in new versions.</span>}
        </div>
      </Card>

      <Card as="section"  aria-labelledby="memory-heading">
        <h2 id="memory-heading" className="design__heading">Memory in prompts</h2>
        <Field label="Memory budget (characters)" hint="Maximum amount of memory injected into a prompt through {{memory}}.">
          {(id) => <NumberField id={id} min={0} max={100_000} step={500} value={settings.memoryBudgetChars} onCommit={(memoryBudgetChars) => void saveSettings({ memoryBudgetChars })} />}
        </Field>
      </Card>
    </div>
  )
}
