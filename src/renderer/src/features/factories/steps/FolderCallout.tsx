import type { ReactNode } from 'react'
import { Icon } from '@/components/Icon'
import { Callout } from '@nevespvasco/dark-ui-kit'

/** Shown above a step that works in the project folder when the project has none. */
export function FolderCallout({ children }: { children: ReactNode }) {
  return (
    <Callout tone="warning" role="alert" icon={<Icon name="alert" size={16} />} title="This step needs a project folder">
{children}
      
</Callout>
  )
}
