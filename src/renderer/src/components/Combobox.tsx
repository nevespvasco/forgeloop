import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from './Icon'
import { TextInput } from '@/components/Fields'

interface ComboboxProps {
  value: string
  onChange(value: string): void
  options: readonly string[]
  placeholder?: string
  id?: string
  'aria-label'?: string
  disabled?: boolean
  /** Models are being looked up: the chevron stays usable and shows a spinner-free busy state. */
  loading?: boolean
}

/** Text input with a suggestion list. Any text is accepted; suggestions only help. */
export function Combobox({ value, onChange, options, placeholder, id, disabled, loading, ...aria }: ComboboxProps) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [up, setUp] = useState(false)

  const visible = useMemo(() => {
    const needle = value.trim().toLowerCase()
    if (!needle || options.some((o) => o.toLowerCase() === needle)) return [...options]
    return options.filter((o) => o.toLowerCase().includes(needle))
  }, [options, value])

  const choose = (option: string): void => {
    onChange(option)
    setOpen(false)
    setActive(-1)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
      setActive((a) => Math.min(a + 1, visible.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (event.key === 'Enter' && open && active >= 0 && visible[active]) {
      event.preventDefault()
      choose(visible[active])
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
  }

  const expanded = open && visible.length > 0
  // Opens upward when there is not room below inside the dialog body (or the window): a list cut off by its container is no list.
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!expanded || !root) return
    const box = root.getBoundingClientRect()
    const clip = root.closest('.modal__body')?.getBoundingClientRect()
    const bottom = Math.min(clip?.bottom ?? Infinity, window.innerHeight)
    const top = Math.max(clip?.top ?? 0, 0)
    const need = Math.min(visible.length * 30 + 16, 224) + 8
    setUp(bottom - box.bottom < need && box.top - top > bottom - box.bottom)
  }, [expanded, visible.length])
  return (
    <div ref={rootRef} className="combobox input-group">
      <TextInput
        ref={inputRef}
        id={id}
        
        role="combobox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        disabled={disabled}
        value={value}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
          setActive(-1)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        {...aria}
      />
      {value && !disabled ? (
        <button
          type="button"
          className="input-group__action input-group__action--clear"
          aria-label="Clear"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onChange('')
            inputRef.current?.focus()
          }}
        >
          <Icon name="x" size={14} />
        </button>
      ) : null}
      <button
        type="button"
        className="input-group__action input-group__chevron"
        aria-label="Show suggestions"
        tabIndex={-1}
        disabled={disabled || (options.length === 0 && !loading)}
        aria-busy={loading || undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (open) setOpen(false)
          else {
            setOpen(true)
            inputRef.current?.focus()
          }
        }}
      >
        <Icon name="chevronDown" size={14} />
      </button>
      {expanded ? (
        <ul id={listId} role="listbox" className={`combobox__list${up ? ' combobox__list--up' : ''}`}>
          {visible.map((option, i) => (
            <li
              key={option}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`combobox__option${i === active ? ' is-active' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault()
                choose(option)
              }}
              onMouseEnter={() => setActive(i)}
            >
              {option}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
