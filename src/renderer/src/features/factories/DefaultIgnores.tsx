import { effectiveIgnore, BUILTIN_CONTEXT_IGNORE, isSecretPattern, missingSecretPatterns } from '@shared/context-defaults'
import { useState } from 'react'
import { Button } from '@/components/Button'
import { FieldGroup } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Tooltip } from '@/components/Tooltip'
import { CHIP_LIMIT } from '@/lib/listFilter'
import { useCatalog } from '@/state/catalog'

interface Props {
  /** The factory's switched-off defaults. */
  disabled: readonly string[]
  onChange(disabled: string[]): void
}

/** The app-wide ignore list as chips; clicking one switches it off (or back on) for this factory only. */
export function DefaultIgnores({ disabled, onChange }: Props) {
  const list = useCatalog((s) => s.settings.data?.contextIgnore) ?? BUILTIN_CONTEXT_IGNORE
  const [expanded, setExpanded] = useState(false)
  const off = new Set(disabled)
  const exposed = missingSecretPatterns(effectiveIgnore(list, disabled))
  const toggle = (pattern: string): void => onChange(off.has(pattern) ? disabled.filter((p) => p !== pattern) : [...disabled, pattern])

  return (
    <FieldGroup legend="Ignored by default" className="default-ignores">
      <ul className="default-ignores__items" aria-label="Ignored by default">
        {list.filter((pattern, index) => expanded || index < CHIP_LIMIT || off.has(pattern) || isSecretPattern(pattern)).map((pattern) => {
          const isOff = off.has(pattern)
          const secret = isSecretPattern(pattern)
          return (
            <li key={pattern}>
              <Tooltip label={isOff ? `${pattern} is not ignored in this factory. Click to ignore it again.` : `Click to stop ignoring ${pattern} in this factory.`} side="top">
                <button
                  type="button"
                  className={`default-chip${isOff ? ' is-off' : ''}${secret ? ' is-secret' : ''}`}
                  aria-pressed={isOff}
                  onClick={() => toggle(pattern)}
                >
                  {secret ? <Icon name="lock" size={11} /> : null}
                  <code>{pattern}</code>
                </button>
              </Tooltip>
            </li>
          )
        })}
      </ul>
      {list.length > CHIP_LIMIT ? (
        <Button variant="link" className="pattern-list__more" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Show fewer' : `Show all ${list.length}`}
        </Button>
      ) : null}
      <p className="field__hint">
        Click an entry to let it into this factory's context.{' '}
        <Link to={{ page: 'settings', section: 'context' }}>Edit the defaults in Settings</Link>
      </p>
      {exposed.length > 0 ? (
        <div className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            Credential files such as <code>{exposed.slice(0, 4).join(' ')}</code> are no longer ignored here. If you include one, its contents are sent to the model.
          </div>
        </div>
      ) : null}
    </FieldGroup>
  )
}
