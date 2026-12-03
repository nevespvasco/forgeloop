import { effectiveIgnore, BUILTIN_CONTEXT_IGNORE, isSecretPattern, missingSecretPatterns } from '@shared/context-defaults'
import { Icon } from '@/components/Icon'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'

interface Props {
  /** The factory's switched-off defaults. */
  disabled: readonly string[]
  onChange(disabled: string[]): void
}

/** The app-wide ignore list as chips; clicking one switches it off (or back on) for this factory only. */
export function DefaultIgnores({ disabled, onChange }: Props) {
  const list = useCatalog((s) => s.settings.data?.contextIgnore) ?? BUILTIN_CONTEXT_IGNORE
  const off = new Set(disabled)
  const exposed = missingSecretPatterns(effectiveIgnore(list, disabled))
  const toggle = (pattern: string): void => onChange(off.has(pattern) ? disabled.filter((p) => p !== pattern) : [...disabled, pattern])

  return (
    <div className="default-ignores">
      <span className="field__label" id="default-ignores-label">Ignored by default</span>
      <ul className="default-ignores__items" aria-labelledby="default-ignores-label">
        {list.map((pattern) => {
          const isOff = off.has(pattern)
          const secret = isSecretPattern(pattern)
          return (
            <li key={pattern}>
              <button
                type="button"
                className={`default-chip${isOff ? ' is-off' : ''}${secret ? ' is-secret' : ''}`}
                aria-pressed={isOff}
                title={isOff ? `${pattern} is not ignored in this factory. Click to ignore it again.` : `Click to stop ignoring ${pattern} in this factory.`}
                onClick={() => toggle(pattern)}
              >
                {secret ? <Icon name="lock" size={11} /> : null}
                <code>{pattern}</code>
              </button>
            </li>
          )
        })}
      </ul>
      <p className="field__hint">
        Click an entry to let it into this factory's context.{' '}
        <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'context' })}>Edit the defaults in Settings</button>
      </p>
      {exposed.length > 0 ? (
        <div className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            Credential files such as <code>{exposed.slice(0, 4).join(' ')}</code> are no longer ignored here. If you include one, its contents are sent to the model.
          </div>
        </div>
      ) : null}
    </div>
  )
}
