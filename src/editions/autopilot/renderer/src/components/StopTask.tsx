import type { TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import type { ProjectCard } from '@autopilot/shared/api'
import { sourceLabel } from '@autopilot/shared/source-label'
import { ConfirmDialog } from './ConfirmDialog'

/** Asks before a task is stopped, and says what that does. The same words wherever Stop is pressed. */
export function StopTaskDialog({ task, source, onClose, onStopped }: { source: ProjectCard['source'] | undefined; task: Pick<TaskRow, 'projectId' | 'taskId' | 'title' | 'pullRequest' | 'prerequisite'> | undefined; onClose(): void; onStopped(): void | Promise<void> }) {
  return (
    <ConfirmDialog
      open={task !== undefined}
      title="Stop this task?"
      description={task?.title}
      confirmLabel="Stop task"
      danger
      onClose={onClose}
      onConfirm={async () => {
        if (!task) return
        await api.work.stopTask(task.projectId, task.taskId)
        await onStopped()
      }}
    >
      <p>
        What is running now is cancelled{source && source !== 'obsidian' && !task?.prerequisite ? `, and a comment on the task in ${sourceLabel(source)} says so` : ''}. The work done so far is kept{task?.pullRequest ? ', and the pull request stays open' : ''}. It stays stopped until you resume it.
      </p>
    </ConfirmDialog>
  )
}
