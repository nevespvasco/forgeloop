import { effectiveIgnore, BUILTIN_CONTEXT_IGNORE, isSecretPattern, missingSecretPatterns } from '@shared/context-defaults'
import { useState } from 'react'
import { Icon } from '@/components/Icon'
import { CHIP_LIMIT } from '@/lib/listFilter'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { Callout } from '@/components/Callout'

interface Props {
  /** The defaults this project switched off. */
  disabled: readonly string[]
  onChange(disabled: string[]): void
}

/** The app-wide ignore list as chips; clicking one switches it off (or back on) for this project only. */
export function DefaultIgnores({ disabled, onChange }: Props) {
  const list = useCatalog((s) => s.settings.data?.contextIgnore) ?? BUILTIN_CONTEXT_IGNORE
  const [expanded, setExpanded] = useState(false)
  const off = new Set(disabled)
  const exposed = missingSecretPatterns(effectiveIgnore(list, disabled))
  const toggle = (pattern: string): void => onChange(off.has(pattern) ? disabled.filter((p) => p !== pattern) : [...disabled, pattern])

  return (
    <div className="default-ignores">
      <span className="field__label" id="default-ignores-label">Ignored by default</span>
      <ul className="default-ignores__items" aria-labelledby="default-ignores-label">
        {list.filter((pattern, index) => expanded || index < CHIP_LIMIT || off.has(pattern) || isSecretPattern(pattern)).map((pattern) => {
          const isOff = off.has(pattern)
          const secret = isSecretPattern(pattern)
          return (
            <li key={pattern}>
              <button
                type="button"
                className={`default-chip${isOff ? ' is-off' : ''}${secret ? ' is-secret' : ''}`}
                aria-pressed={isOff}
                title={isOff ? `${pattern} is not ignored in this project. Click to ignore it again.` : `Click to stop ignoring ${pattern} in this project.`}
                onClick={() => toggle(pattern)}
              >
                {secret ? <Icon name="lock" size={11} /> : null}
                <code>{pattern}</code>
              </button>
            </li>
          )
        })}
      </ul>
      {list.length > CHIP_LIMIT ? (
        <button type="button" className="link-button pattern-list__more" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Show fewer' : `Show all ${list.length}`}
        </button>
      ) : null}
      <p className="field__hint">
        Never sent to the model. Click an entry to allow it in this project.{' '}
        <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'runs' })}>Change the list for every project</button>
      </p>
      {exposed.length > 0 ? (
        <Callout tone="warning" role="status" icon={<Icon name="alert" size={16} />}>
          Credential files such as <code>{exposed.slice(0, 4).join(' ')}</code> are no longer ignored here. If you include one, its contents are sent to the model.
        </Callout>
      ) : null}
    </div>
  )
}
