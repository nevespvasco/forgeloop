import { Checkbox as KitCheckbox } from '@nevespvasco/dark-ui-kit'

interface CheckboxProps {
  checked: boolean
  onChange(checked: boolean): void
  disabled?: boolean
  /** The accessible name, when the box is not inside a `<label>` with its text. */
  'aria-label'?: string
}

/**
 * A tick box, the kit's (Radix: role="checkbox", Space to toggle). Put it inside a `<label>` with its text and the text
 * toggles it too.
 */
export function Checkbox({ checked, onChange, disabled, 'aria-label': ariaLabel }: CheckboxProps) {
  return <KitCheckbox checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={ariaLabel} />
}
