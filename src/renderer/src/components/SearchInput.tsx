import { useRef, type InputHTMLAttributes } from 'react'
import { TextInput } from './Fields'
import { Icon } from './Icon'
import { Kbd } from './Kbd'

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value: string
  onChange(value: string): void
  /** Show the "/" hint while empty (the global hotkey focuses the first `data-search-input`). */
  hotkey?: boolean
  className?: string
}

/** Search box: icon on the left, a clear button inside on the right once there is text; Escape clears too. */
export function SearchInput({ value, onChange, hotkey, className, onKeyDown, ...rest }: Props) {
  const ref = useRef<HTMLInputElement>(null)
  const clear = (): void => {
    onChange('')
    ref.current?.focus()
  }
  return (
    <div className={`search${className ? ` ${className}` : ''}`}>
      <Icon name="search" />
      <TextInput
        ref={ref}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          onKeyDown?.(e)
          if (e.key === 'Escape' && value) {
            e.stopPropagation()
            onChange('')
          }
        }}
        {...rest}
      />
      {value ? (
        <button type="button" className="input-group__action" aria-label="Clear search" onClick={clear}>
          <Icon name="x" size={14} />
        </button>
      ) : hotkey ? (
        <span className="search__hint"><Kbd shortcut="/" /></span>
      ) : null}
    </div>
  )
}
