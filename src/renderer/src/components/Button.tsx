import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { Icon, type IconName } from './Icon'
import { Kbd } from './Kbd'
import { Spinner } from './Spinner'
import { Tooltip } from './Tooltip'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: 'sm' | 'md'
  icon?: IconName
  loading?: boolean
  /** Shortcut hint shown on the button, e.g. `mod+enter`. Display only; bind the key elsewhere. */
  shortcut?: string
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, loading, shortcut, children, className, disabled, type = 'button', onClick, ...rest },
  ref
) {
  // A busy button keeps focus (it is not `disabled`, which would drop focus to the body mid-action); it ignores
  // clicks, including the implicit click of a form submitted with Enter, until the work settles.
  return (
    <button
      ref={ref}
      type={type}
      className={`btn btn--${variant} btn--${size}${loading ? ' btn--busy' : ''}${className ? ` ${className}` : ''}`}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      aria-keyshortcuts={shortcut ? shortcut.replace('mod', 'Control') : undefined}
      onClick={(event) => {
        if (loading) {
          event.preventDefault()
          return
        }
        onClick?.(event)
      }}
      {...rest}
    >
      {loading ? <Spinner /> : icon ? <Icon name={icon} /> : null}
      {children ? <span className="btn__label">{children}</span> : null}
      {shortcut ? <Kbd shortcut={shortcut} /> : null}
    </button>
  )
})

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: IconName
  /** Accessible name and tooltip text. */
  label: string
  shortcut?: string
  size?: 'sm' | 'md'
  variant?: 'ghost' | 'secondary' | 'danger'
  active?: boolean
  tooltipSide?: 'top' | 'bottom' | 'right'
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, shortcut, size = 'md', variant = 'ghost', active, tooltipSide, className, type = 'button', ...rest },
  ref
) {
  return (
    <Tooltip label={label} shortcut={shortcut} side={tooltipSide}>
      <button
        ref={ref}
        type={type}
        aria-label={label}
        aria-pressed={active}
        className={`btn btn--icon btn--${variant} btn--${size}${className ? ` ${className}` : ''}`}
        {...rest}
      >
        <Icon name={icon} size={size === 'sm' ? 14 : 16} />
      </button>
    </Tooltip>
  )
})
