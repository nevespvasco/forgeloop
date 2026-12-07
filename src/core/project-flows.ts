import { isBuiltInPreset, stripLocalLevelRows, stripLocalLevels } from '@shared/model-presets'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { FactoryExportSchema, SCHEMA_VERSION, WORKFLOW_FORMAT, type Factory } from '@shared/domain'
import type { ProjectFlow } from '@shared/api'
import { writeArtifact } from './artifacts'
import { AppError } from './errors'
import { importFactory } from './portability'
import { readProjectFile } from './project-files'

/**
 * Workflows kept as files in the project (`.factory/flows/<name>.flow.json`), so they travel with the code
 * through git and review. Everything here goes through the same confined readers/writers as the rest of the
 * app, and a file in a repository is as untrusted as any other import: it never turns on commands or schedules.
 */

export const FLOW_DIR = '.factory/flows'
const FLOW_FILE = /^[\w.-]{1,100}\.flow\.json$/
const MAX_FLOWS = 100

export function flowFileFor(factory: Pick<Factory, 'id' | 'name'>): string {
  const slug = factory.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return `${FLOW_DIR}/${slug || factory.id.replace(/[^\w-]/g, '')}.flow.json`
}

/** A file that is stable across saves, so committing it twice does not produce a diff. */
export function stableFlowJson(factory: Factory): string {
  // Command access is a local decision (ADR-0034): a flow file that is committed and shared never carries it.
  const portable: Factory = {
    ...structuredClone(factory),
    context: { ...factory.context, projectPath: undefined },
    commandAccess: undefined,
    unattendedCommandAccess: undefined,
    autonomy: undefined,
    // A level the user made lives in this machine's Settings (ADR-0060).
    steps: stripLocalLevels(factory.steps),
    tierModels: stripLocalLevelRows(factory.tierModels),
    // A saved preset lives in this machine's Settings (ADR-0051); only the built-in ones are committed.
    modelPreset: isBuiltInPreset(factory.modelPreset) ? factory.modelPreset : undefined,
    pinned: false,
    createdAt: 0,
    updatedAt: 0
  }
  return JSON.stringify({ format: WORKFLOW_FORMAT, schemaVersion: SCHEMA_VERSION, exportedAt: 0, factory: portable }, null, 2) + '\n'
}

export async function writeProjectFlow(factory: Factory): Promise<{ file: string; created: boolean }> {
  const projectPath = factory.context.projectPath
  if (!projectPath) throw new AppError('Choose a project folder in Setup → Project before saving the workflow into it.', 'config')
  const { file, created } = await writeArtifact(projectPath, { file: flowFileFor(factory), content: stableFlowJson(factory) })
  return { file, created }
}

/** What is wrong with a workflow file, and where: JSON syntax errors carry line and column, schema errors the path. */
export function explainInvalidFlow(text: string): string {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return `Not valid JSON: ${error instanceof Error ? error.message : 'unreadable'}`
  }
  const parsed = FactoryExportSchema.safeParse(raw)
  if (parsed.success) return parsed.data.schemaVersion > SCHEMA_VERSION ? 'Made by a newer version of Forgeloop.' : 'Not a valid workflow.'
  const issue = parsed.error.issues[0]
  return issue ? `${issue.path.length ? issue.path.join('.') : '(root)'}: ${issue.message}` : 'Not a Forgeloop workflow.'
}

async function flowsDir(projectPath: string): Promise<string | null> {
  const root = await realpath(projectPath).catch(() => {
    throw new AppError(`Project folder not found: ${projectPath}`, 'not-found')
  })
  const dir = join(root, '.factory', 'flows')
  for (const part of [join(root, '.factory'), dir]) {
    const info = await lstat(part).catch(() => null)
    if (!info) return null
    if (info.isSymbolicLink() || !info.isDirectory()) return null
  }
  const real = await realpath(dir)
  return real === root || real.startsWith(root + sep) ? dir : null
}

export async function readFlowText(projectPath: string, file: string): Promise<string> {
  if (!new RegExp(`^${FLOW_DIR.replace(/[.]/g, '\\.')}/[\\w.-]{1,100}\\.flow\\.json$`).test(file))
    throw new AppError(`"${file}" is not a workflow file (expected ${FLOW_DIR}/<name>.flow.json).`, 'invalid')
  const content = await readProjectFile(projectPath, file)
  if (!content.exists) throw new AppError('That workflow file no longer exists.', 'not-found')
  if (content.binary || content.truncated || content.content === undefined) throw new AppError('That file is not a readable workflow (binary or too large).', 'invalid')
  return content.content
}

export async function listProjectFlows(projectPath: string, knownProviderIds?: ReadonlySet<string>): Promise<ProjectFlow[]> {
  const dir = await flowsDir(projectPath)
  if (!dir) return []
  const names = (await readdir(dir)).filter((n) => FLOW_FILE.test(n)).sort().slice(0, MAX_FLOWS)
  const flows: ProjectFlow[] = []
  for (const name of names) {
    const file = `${FLOW_DIR}/${name}`
    try {
      const text = await readFlowText(projectPath, file)
      try {
        flows.push({ file, name: importFactory(text, { knownProviderIds }).name })
      } catch {
        flows.push({ file, error: explainInvalidFlow(text) })
      }
    } catch (error) {
      flows.push({ file, error: error instanceof Error ? error.message : 'Unreadable.' })
    }
  }
  return flows
}
