import type { ReactNode } from 'react'
import { Icon } from '@/components/Icon'

/** Shown above a step that works in the project folder when the project has none. */
export function FolderCallout({ children }: { children: ReactNode }) {
  return (
    <div className="callout callout--warning" role="alert">
      <Icon name="alert" size={16} />
      <div className="callout__body">
        <div className="callout__title">This step needs a project folder</div>
        {children}
      </div>
    </div>
  )
}
