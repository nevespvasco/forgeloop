import { useEffect, useMemo, useState } from 'react'
import { describeProjectPath, recentProjectChoices, removeRecentProject } from '@shared/recent-projects-helpers'
import { api } from '@/api'
import { Button, IconButton } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { MoreOptions } from '@/components/MoreOptions'
import { errorMessage } from '@/lib/errors'
import { formatRelative } from '@/lib/format'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { pickProjectFolder } from './factoryActions'

interface Props {
  value: string | undefined
  onChange(path: string): void
}

/**
 * The folder of a project: change it for one used lately (one click) or browse for another.
 */
export function ProjectFolderPicker({ value, onChange }: Props) {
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
          <Icon name="folder" />
          <code className="truncate" title={value}>{value}</code>
        </div>
      ) : null}

      <div className="row">
        <Button icon="folder" loading={picking} onClick={() => void browse()}>
          {value ? 'Change folder…' : 'Browse…'}
        </Button>
        {value ? (
          <Button variant="ghost" icon="external" onClick={() => void api.project.openInFileManager(value).catch((e: unknown) => toast.error('Could not open folder', errorMessage(e)))}>Open folder</Button>
        ) : null}
      </div>
      {choices.length > 0 ? (
        <MoreOptions label="Switch to a recent folder">
        <div className="folder-picker__recent" role="group" aria-label="Recent project folders">
          <ul>
            {choices.map((entry) => {
              const { name, parent } = describeProjectPath(entry.path)
              return (
                <li key={entry.path} className="folder-picker__item">
                  <button type="button" className="folder-picker__choose" title={entry.path} onClick={() => onChange(entry.path)}>
                    <Icon name="folder" size={16} />
                    <span className="folder-picker__text">
                      <span className="folder-picker__name truncate">{name}</span>
                      <span className="folder-picker__parent truncate">{parent}</span>
                    </span>
                    <span className="folder-picker__when">{formatRelative(entry.lastUsedAt)}</span>
                  </button>
                  <IconButton icon="x" size="sm" label={`Remove ${name} from recent folders`} onClick={() => forget(entry.path)} />
                </li>
              )
            })}
          </ul>
        </div>
        </MoreOptions>
      ) : null}
    </div>
  )
}
