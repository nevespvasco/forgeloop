import { useMemo } from 'react'
import type { Factory } from '@shared/domain'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { describeMissingFolder, folderBlocksRun, missingFolderUses } from '@/lib/projectFolder'
import { navigate } from '@/lib/router'

/** Shown above the Run button when steps read the project but the factory has no folder, so the run never starts blind. */
export function MissingFolderNotice({ factory }: { factory: Factory }) {
  const uses = useMemo(() => missingFolderUses(factory), [factory])
  if (uses.length === 0) return null
  const blocks = folderBlocksRun(uses)
  const titles = uses.map((use) => use.title).join(', ')

  return (
    <div className={`callout ${blocks ? 'callout--warning' : 'callout--info'} run-form__folder`} role="status" data-missing-folder>
      <Icon name={blocks ? 'alert' : 'folder'} size={16} />
      <div className="callout__body">
        <p>
          <strong>No project folder.</strong> The project's folder is missing or the factory has no project. {describeMissingFolder(uses)}{' '}
          <span className="muted">({uses.length === 1 ? 'step' : 'steps'}: {titles})</span>
        </p>
        <div className="row">
          <Button size="sm" icon="folder" onClick={() => navigate({ page: 'projects', ...(factory.projectId ? { id: factory.projectId } : {}) })}>Open the project</Button>
        </div>
      </div>
    </div>
  )
}
