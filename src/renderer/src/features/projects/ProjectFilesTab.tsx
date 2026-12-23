import { effectiveIgnore, BUILTIN_CONTEXT_IGNORE, missingSecretPatterns } from '@shared/context-defaults'
import type { Project } from '@shared/domain'
import { Field, NumberField, Switch } from '@/components/Fields'
import { MoreOptions } from '@/components/MoreOptions'
import { SettingsBlock } from '@/components/SettingsList'
import { ContextInspector } from '@/features/factories/ContextInspector'
import { DefaultIgnores } from '@/features/factories/DefaultIgnores'
import { PatternList } from '@/features/factories/PatternList'
import { ProjectFiles } from '@/features/factories/ProjectFiles'
import { StandardExcludes } from '@/features/factories/StandardExcludes'
import { formatBytes, pluralize } from '@/lib/format'
import { useCatalog } from '@/state/catalog'

interface Props {
  draft: Project
  setContext(patch: Partial<Project['context']>): void
  revision: number
  onRefresh(): void
}

/** The files every factory of the project reads: tick them, see exactly what is sent. */
export function ProjectFilesTab({ draft, setContext, revision, onRefresh }: Props) {
  const ignoreList = useCatalog((s) => s.settings.data?.contextIgnore) ?? BUILTIN_CONTEXT_IGNORE
  const context = draft.context
  const disabled = context.disabledDefaults ?? []
  const exposed = missingSecretPatterns(effectiveIgnore(ignoreList, disabled)).length > 0
  const withFolder = { ...context, projectPath: draft.path }
  const toggle = (path: string): void => setContext({ include: context.include.includes(path) ? context.include.filter((p) => p !== path) : [...context.include, path] })

  return (
    <div>
      <SettingsBlock title="Files the model sees" description="Every factory in this project reads these.">
        <section aria-label="Project files">
          <ProjectFiles
            projectPath={draft.path}
            context={withFolder}
            revision={revision}
            onRefresh={onRefresh}
            onToggleInclude={toggle}
            onChange={(patch) => {
              const { projectPath: _folder, ...rest } = patch
              setContext(rest)
            }}
          />
        </section>
        <PatternList multi label="Chosen files, folders and patterns" patterns={context.include} placeholder="src/**/*.ts, README.md, docs" onChange={(include) => setContext({ include })} />
        <MoreOptions
          label="Leave out, size and folder overview"
          issue={exposed ? 'Credential files are no longer ignored' : undefined}
          changed={[
            context.exclude.length > 0 && `${pluralize(context.exclude.length, 'pattern')} left out`,
            disabled.length > 0 && `${pluralize(disabled.length, 'default')} switched off`,
            `up to ${formatBytes(context.maxBytes)}`,
            context.includeTree && 'folder overview on'
          ]}
        >
          <PatternList multi label="Leave out" patterns={context.exclude} placeholder="**/*.test.ts, dist" onChange={(exclude) => setContext({ exclude })} />
          <StandardExcludes exclude={context.exclude} onChange={(exclude) => setContext({ exclude })} />
          <DefaultIgnores disabled={disabled} onChange={(disabledDefaults) => setContext({ disabledDefaults })} />
          <Field label="Size limit (bytes)" hint={`${formatBytes(context.maxBytes)}. A larger limit costs more tokens.`}>
            {(id) => <NumberField id={id} min={1024} max={2_000_000} step={1024} value={context.maxBytes} onCommit={(maxBytes) => setContext({ maxBytes })} />}
          </Field>
          <Switch checked={context.includeTree} onChange={(includeTree) => setContext({ includeTree })} label="Include a folder overview" description="A list of the folders, before the file contents." />
        </MoreOptions>
      </SettingsBlock>

      <SettingsBlock title="Context inspector" description="Exactly what is sent to the model.">
        <ContextInspector projectPath={draft.path} context={withFolder} revision={revision} />
      </SettingsBlock>
    </div>
  )
}
