import { forwardRef, useState, type InputHTMLAttributes } from 'react'
import { Icon } from './Icon'
import { TextInput } from './Fields'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>

/** Password input with its show/hide toggle inside the field. Pass the field's own label as `aria-label`. */
export const SecretInput = forwardRef<HTMLInputElement, Props>(function SecretInput({ className, ...rest }, ref) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="input-group">
      <TextInput
        ref={ref}
        mono
        className={className}
        type={visible ? 'text' : 'password'}
        autoComplete="off"
        spellCheck={false}
        {...rest}
      />
      <button
        type="button"
        className="input-group__action"
        aria-label={visible ? 'Hide key' : 'Show key'}
        aria-pressed={visible}
        disabled={rest.disabled}
        onClick={() => setVisible((v) => !v)}
      >
        <Icon name={visible ? 'eyeOff' : 'eye'} size={15} />
      </button>
    </div>
  )
})
