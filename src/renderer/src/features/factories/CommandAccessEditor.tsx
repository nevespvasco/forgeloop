import { useState } from 'react'
import type { CommandAccess } from '@shared/domain'
import { DEFAULT_ASK_COMMANDS, MAX_COMMAND_PATTERNS, isValidCommandPattern, type CommandAccessLevel } from '@shared/domain-helpers'
import { Button } from '@/components/Button'
import { Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { confirm } from '@/state/confirm'
import { PatternList } from './PatternList'

const LEVELS: readonly { value: CommandAccessLevel; label: string }[] = [
  { value: 'edits', label: 'Edits only' },
  { value: 'allowed', label: 'Allowed commands' },
  { value: 'all', label: 'Everything' }
]

const LEVEL_TEXT: Record<CommandAccessLevel, string> = {
  edits: 'The tool may edit files in the project. Every shell command it tries is refused.',
  allowed: 'It may also run the commands you list. Any other command, and anything on the ask-first list, waits for your answer.',
  all: 'It may run any command. Only the commands on the ask-first list wait for your answer.'
}

const SAME_AS_DEFAULT = (ask: readonly string[]): boolean => ask.length === DEFAULT_ASK_COMMANDS.length && DEFAULT_ASK_COMMANDS.every((c, i) => ask[i] === c)

interface Props {
  value: CommandAccess
  onChange(next: CommandAccess): void
  /** Commands worth allowing for this project; each is a button that adds it to the allowed list. */
  suggestions?: readonly string[]
}

/** Asked before anything gives the tool unlimited commands, the same way trusting commands asks. */
export function confirmEverything(): Promise<boolean> {
  return confirm({
    title: 'Let the tool run any command?',
    message:
      'It could run any command with your permissions and read the environment the app was started with. Only commands on the ask-first list still wait for you, and that list is a safety net, not a wall. Only choose this for projects and factories you trust.',
    confirmLabel: 'Allow any command',
    danger: true
  })
}

/**
 * Edits what a CLI provider may run (ADR-0034): the level, the commands it may run without asking, and the commands
 * that always wait for the user. Used for a provider's default and for a factory's own setting.
 */
export function CommandAccessEditor({ value, onChange, suggestions = [] }: Props) {
  // Which list the last refused entry was typed into, so the explanation sits right under it.
  const [rejected, setRejected] = useState<'allowed' | 'ask'>()

  // The list editor adds whatever is typed; the schema refuses what would add permission-rule syntax, so it is refused here, where it can be explained.
  const setList = (key: 'allowed' | 'ask', next: string[]): void => {
    const valid = next.filter(isValidCommandPattern).slice(0, MAX_COMMAND_PATTERNS)
    setRejected(valid.length < next.length ? key : undefined)
    onChange({ ...value, [key]: valid })
  }
  const refusal = (key: 'allowed' | 'ask') =>
    rejected === key ? (
      <p className="field__error" role="alert">
        Not added. Parentheses, * and line breaks are not allowed, and an entry can be at most 200 characters.
      </p>
    ) : null

  const open = suggestions.filter((s) => !value.allowed.includes(s))

  return (
    <div className="stack">
      <Segmented label="Command access" value={value.level} options={LEVELS} onChange={async (level) => {
          if (level === 'all' && value.level !== 'all' && !(await confirmEverything())) return
          onChange({ ...value, level })
        }}
      />
      <p className="field__hint">{LEVEL_TEXT[value.level]}</p>

      {value.level === 'all' ? (
        <div className="callout callout--warning" role="note">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            <div className="callout__title">Commands run as you, with no limit beyond the ask-first list</div>
            The tool can run any command with your permissions and read the environment it was started with. The ask-first list is a safety net, not a wall: a
            command can be wrapped (<code>sh -c "…"</code>) in a way a prefix does not catch. Only use this on projects and factories you trust.
          </div>
        </div>
      ) : null}

      {value.level === 'allowed' ? (
        <>
          <PatternList
            label="Allowed commands"
            patterns={value.allowed}
            placeholder="e.g. pnpm test"
            onChange={(next) => setList('allowed', next)}
          />
          {refusal('allowed')}
          <p className="field__hint">
            Each entry is the start of a command: <code>pnpm test</code> covers <code>pnpm test</code> and <code>pnpm test --run</code>.
          </p>
          {open.length > 0 ? (
            <div className="stack">
              <span className="field__label">Suggested for this project</span>
              <div className="row" role="group" aria-label="Suggested commands">
                {open.map((command) => (
                  <button key={command} type="button" className="chip chip--mono" aria-label={`Allow ${command}`} onClick={() => setList('allowed', [...value.allowed, command])}>
                    + {command}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {value.level !== 'edits' ? (
        <>
          <PatternList
            label="Always ask first"
            patterns={value.ask}
            placeholder="e.g. git push"
            onChange={(next) => setList('ask', next)}
          />
          {refusal('ask')}
          <div className="row">
            <p className="field__hint">
              {value.ask.length === 0 ? 'Empty: nothing waits for you beyond what the level above already says.' : 'These always wait for your answer, whatever the level, even on scheduled runs.'}
            </p>
            <span className="spacer" />
            <Button size="sm" variant="ghost" disabled={SAME_AS_DEFAULT(value.ask)} onClick={() => setList('ask', [...DEFAULT_ASK_COMMANDS])}>
              Restore defaults
            </Button>
          </div>
        </>
      ) : null}
    </div>
  )
}
