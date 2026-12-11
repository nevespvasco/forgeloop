import type { ReactNode } from 'react'
import { Icon } from '@/components/Icon'

/** "Fix: …" under a failed check or test: the one line that says what to do next. */
export function FixNote({ children }: { children: ReactNode }) {
  return (
    <p className="fix-note">
      <Icon name="arrowRightSmall" size={13} /> <span><strong>Fix:</strong> {children}</span>
    </p>
  )
}
