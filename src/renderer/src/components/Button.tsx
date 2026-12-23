import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { Button as KitButton, IconButton as KitIconButton } from 'aifactory-ui'
import { Icon, type IconName } from './Icon'
import { Kbd } from './Kbd'
import { Tooltip } from './Tooltip'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: 'sm' | 'md'
  icon?: IconName
  /** A busy button keeps focus and ignores clicks (including the implicit click of Enter in a form) until the work settles. */
  loading?: boolean
  /** Shortcut hint shown on the button, e.g. `mod+enter`. Display only; bind the key elsewhere. */
  shortcut?: string
  /** Give the child element (a link) the button's look instead of rendering a `<button>`. */
  asChild?: boolean
}

/**
 * The kit's button (ADR-0086). `btn--sm` and `btn--md` carry the app's compact control heights (kit-bridge.css); `btn` is a hook for feature layout rules.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, loading, shortcut, asChild, children, className, ...rest },
  ref
) {
  return (
    <KitButton
      ref={ref}
      variant={variant}
      size={size}
      loading={loading}
      asChild={asChild}
      aria-keyshortcuts={shortcut ? shortcut.replace('mod', 'Control') : undefined}
      leadingIcon={icon ? <Icon name={icon} /> : undefined}
      trailingIcon={shortcut ? <Kbd shortcut={shortcut} /> : undefined}
      className={`btn btn--${size}${variant === 'primary' ? ' btn--primary' : ''}${loading ? ' btn--busy' : ''}${className ? ` ${className}` : ''}`}
      {...rest}
    >
      {asChild ? children : children ? <span className="btn__label">{children}</span> : null}
    </KitButton>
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
  { icon, label, shortcut, size = 'md', variant = 'ghost', active, tooltipSide, className, ...rest },
  ref
) {
  return (
    <Tooltip label={label} shortcut={shortcut} side={tooltipSide}>
      {/* The kit's icon buttons are 28px (sm) and 32px (md); `btn--icon-*` in kit-bridge.css makes them the app's compact 24 and 28px. */}
      <KitIconButton ref={ref} aria-label={label} pressed={active} variant={variant} size={size === 'sm' ? 'sm' : 'md'} className={`btn btn--icon-${size}${className ? ` ${className}` : ''}`} {...rest}>
        <Icon name={icon} />
      </KitIconButton>
    </Tooltip>
  )
})
