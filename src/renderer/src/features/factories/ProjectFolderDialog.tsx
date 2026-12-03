import { useMemo, useRef, useState } from 'react'
import type { Factory } from '@shared/domain'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Modal } from '@/components/Modal'
import { describeMissingFolder, stepsUsingFolder } from '@/lib/projectFolder'
import { ContextInspector } from './ContextInspector'
import { pickProjectFolder } from './factoryActions'

interface Props {
  open: boolean
  factory: Factory
  onProjectPath(path: string): void
  /** Closes the step, whether a folder was chosen or skipped. */
  onClose(): void
}

/** The first step for a new factory without a project folder: pick one (with a preview of `{{files}}`) or skip. */
export function ProjectFolderDialog({ open, factory, onProjectPath, onClose }: Props) {
  const chooseRef = useRef<HTMLButtonElement>(null)
  const [picking, setPicking] = useState(false)
  const projectPath = factory.context.projectPath
  const uses = useMemo(() => stepsUsingFolder(factory.steps), [factory.steps])

  const choose = async (): Promise<void> => {
    setPicking(true)
    try {
      const picked = await pickProjectFolder()
      if (picked) onProjectPath(picked)
    } finally {
      setPicking(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Choose the project folder"
      description="The folder this factory reads code from, runs commands in and applies proposed files to. You can change it later on the Context tab."
      size="lg"
      initialFocus={chooseRef}
      footer={
        <>
          {projectPath ? null : <Button variant="ghost" onClick={onClose}>Skip for now</Button>}
          <Button variant="primary" disabled={!projectPath} onClick={onClose}>Continue</Button>
        </>
      }
    >
      <div className="stack folder-setup">
        {uses.length > 0 ? (
          <div className="callout callout--info">
            <Icon name="info" size={16} />
            <div className="callout__body">
              <p>
                {uses.length === 1 ? 'One step uses' : `${uses.length} steps use`} the project:{' '}
                {uses.map((use) => use.title).join(', ')}.
              </p>
              {projectPath ? null : <p className="muted">Without a folder: {lowerFirst(describeMissingFolder(uses))}</p>}
            </div>
          </div>
        ) : (
          <p className="muted">None of this factory's steps read the project yet, so you can skip this and choose a folder later.</p>
        )}

        <div className="row">
          <Button ref={chooseRef} icon="folder" variant={projectPath ? 'secondary' : 'primary'} loading={picking} onClick={() => void choose()}>
            {projectPath ? 'Change folder…' : 'Choose folder…'}
          </Button>
          {projectPath ? (
            <span className="project-path">
              <Icon name="folder" />
              <code className="truncate" title={projectPath}>{projectPath}</code>
            </span>
          ) : null}
        </div>

        {projectPath ? (
          <section className="folder-setup__preview" aria-labelledby="folder-setup-preview">
            <h3 id="folder-setup-preview" className="design__heading">What the steps receive as <code>{'{{files}}'}</code></h3>
            <ContextInspector projectPath={projectPath} context={factory.context} />
          </section>
        ) : null}
      </div>
    </Modal>
  )
}

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1)
