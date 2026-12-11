import { useEffect, useMemo, useState } from 'react'
import { describeProjectPath, recentProjectChoices, removeRecentProject } from '@shared/recent-projects-helpers'
import { api } from '@/api'
import { PathLabel } from '@/components/Bits'
import { Button, IconButton } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { RelativeTime } from '@/components/RelativeTime'
import { SectionHeading } from '@/components/SectionHeading'
import { errorMessage } from '@/lib/errors'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { pickProjectFolder } from './factoryActions'

interface Props {
  value: string | undefined
  onChange(path: string | undefined): void
  /** Shown while no folder is chosen. */
  emptyHint?: string
  /** Reveal in the file manager and Clear, for a folder that is already set. Off where it is only a chooser. */
  manage?: boolean
  autoFocusBrowse?: boolean
}

/**
 * The one way to choose a factory's project folder: the folders used lately first (one click), then Browse.
 * Used by the project page.
 */
export function ProjectFolderPicker({ value, onChange, emptyHint, manage = true, autoFocusBrowse }: Props) {
  const recents = useCatalog((s) => s.settings.data?.recentProjects)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const [picking, setPicking] = useState(false)
  // Saving a factory updates the list in core; read it again whenever a picker appears.
  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  const choices = useMemo(() => recentProjectChoices(recents, value), [recents, value])

  const browse = async (): Promise<void> => {
    setPicking(true)
    try {
      const picked = await pickProjectFolder()
      if (picked) onChange(picked)
    } finally {
      setPicking(false)
    }
  }

  const forget = (path: string): void => {
    void saveSettings({ recentProjects: removeRecentProject(recents, path) }).catch((error: unknown) => toast.error('Could not update the list', errorMessage(error)))
  }

  return (
    <div className="folder-picker">
      {value ? (
        <div className="project-path">
          <PathLabel path={value} />
        </div>
      ) : emptyHint ? (
        <EmptyState inline title={emptyHint} />
      ) : null}

      {choices.length > 0 ? (
        <div className="folder-picker__recent" role="group" aria-label="Recent project folders">
          <SectionHeading as="h3" size="overline">{value ? 'Switch to a recent folder' : 'Recent folders'}</SectionHeading>
          <ul className="folder-picker__list">
            {choices.map((entry) => {
              const { name, parent } = describeProjectPath(entry.path)
              return (
                <ListRow
                  key={entry.path}
                  className="folder-picker__item"
                  leading="folder"
                  title={<span title={entry.path}>{name}</span>}
                  meta={<MetaRow items={[<span key="parent" className="truncate" title={entry.path}>{parent}</span>, <RelativeTime key="when" at={entry.lastUsedAt} />]} />}
                  onSelect={() => onChange(entry.path)}
                  trailing={<IconButton icon="x" size="sm" label={`Remove ${name} from recent folders`} onClick={() => forget(entry.path)} />}
                />
              )
            })}
          </ul>
        </div>
      ) : null}

      <div className="row">
        <Button icon="folder" variant={value || choices.length > 0 ? 'secondary' : 'primary'} loading={picking} autoFocus={autoFocusBrowse} onClick={() => void browse()}>
          {value ? 'Change folder…' : 'Browse…'}
        </Button>
        {value && manage ? (
          <>
            <Button variant="ghost" icon="external" onClick={() => void api.project.openInFileManager(value).catch((e: unknown) => toast.error('Could not open folder', errorMessage(e)))}>Reveal</Button>
            <Button variant="ghost" onClick={() => onChange(undefined)}>Clear</Button>
          </>
        ) : null}
      </div>
    </div>
  )
}
