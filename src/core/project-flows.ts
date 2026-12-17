import { toPortable } from '@shared/factory-portability'
import { trimChars } from '@shared/paths'
import { lstat, readdir, realpath, unlink } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { FactoryExportSchema, SCHEMA_VERSION, WORKFLOW_FORMAT, type Factory } from '@shared/domain'
import { FLOW_PROMPTS_DIR, flowFileReferences, joinFlowFolder, splitFlowFolder } from '@shared/flow-folder'
import type { ProjectFlow } from '@shared/api'
import { writeArtifact } from './artifacts'
import { AppError } from './errors'
import { importFactory } from './portability'
import { readProjectFile } from './project-files'

/**
 * Workflows kept as files in the project, so they travel with the code
 * through git and review. Everything here goes through the same confined readers/writers as the rest of the
 * app, and a file in a repository is as untrusted as any other import: it never turns on commands or schedules.
 *
 * Two shapes are read: `.factory/flows/<name>.flow.json` (ADR-0018) and the folder `.factory/flows/<name>/flow.json` with its prompts as
 * Markdown files in `prompts/` (ADR-0143). A new save writes the folder; a factory whose single file is already there keeps that file.
 */

export const FLOW_DIR = '.factory/flows'
const FLOW_FILE = /^[\w.-]{1,100}\.flow\.json$/
const FLOW_FOLDER = /^[\w.-]{1,100}$/
const SINGLE_FILE_PATH = /^\.factory\/flows\/[\w.-]{1,100}\.flow\.json$/
const FOLDER_FILE_PATH = /^\.factory\/flows\/([\w.-]{1,100})\/flow\.json$/
const MAX_FLOWS = 100

function flowSlug(factory: Pick<Factory, 'id' | 'name'>): string {
  const slug = trimChars(factory.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 60)
  return slug || factory.id.replace(/[^\w-]/g, '')
}

/** The single-file shape (ADR-0018). */
export function flowFileFor(factory: Pick<Factory, 'id' | 'name'>): string {
  return `${FLOW_DIR}/${flowSlug(factory)}.flow.json`
}

/** The folder shape (ADR-0143): the path of its `flow.json`. */
export function flowFolderFileFor(factory: Pick<Factory, 'id' | 'name'>): string {
  return `${FLOW_DIR}/${flowSlug(factory)}/flow.json`
}

function stableEnvelope(factory: Factory): Record<string, unknown> {
  // The same copy an export makes: what is local to this machine or its owner (command access, autonomy, project,
  // archive state, worktree folder, own skills, local levels, saved presets) never reaches a committed file.
  const portable: Factory = { ...toPortable(factory), createdAt: 0, updatedAt: 0 }
  return { format: WORKFLOW_FORMAT, schemaVersion: SCHEMA_VERSION, exportedAt: 0, factory: portable }
}

/** A file that is stable across saves, so committing it twice does not produce a diff. */
export function stableFlowJson(factory: Factory): string {
  return JSON.stringify(stableEnvelope(factory), null, 2) + '\n'
}

/** The folder shape, stable across saves like the single file: `flow.json` and the prompt files, by path inside the folder. */
export function stableFlowFolder(factory: Factory): { flowJson: string; files: Map<string, string> } {
  return splitFlowFolder(stableEnvelope(factory))
}

export async function writeProjectFlow(factory: Factory): Promise<{ file: string; created: boolean }> {
  const projectPath = factory.context.projectPath
  if (!projectPath) throw new AppError('Choose a project folder in Setup → Project before saving the workflow into it.', 'config')
  // A factory already committed as one file keeps that file, so a save never leaves two copies of it.
  const single = flowFileFor(factory)
  if ((await readProjectFile(projectPath, single).catch(() => ({ exists: false }))).exists) {
    const { file, created } = await writeArtifact(projectPath, { file: single, content: stableFlowJson(factory) })
    return { file, created }
  }
  const flowFile = flowFolderFileFor(factory)
  const folder = flowFile.slice(0, -'/flow.json'.length)
  const { flowJson, files } = stableFlowFolder(factory)
  for (const [name, content] of files) await writeArtifact(projectPath, { file: `${folder}/${name}`, content })
  await removeStalePrompts(projectPath, folder, new Set([...files.keys()].map((name) => name.slice(FLOW_PROMPTS_DIR.length + 1))))
  const { created } = await writeArtifact(projectPath, { file: flowFile, content: flowJson })
  return { file: flowFile, created }
}

/** Prompt files an earlier save wrote and this one did not: only regular `.md` files directly in the folder's `prompts/`, never a link. */
async function removeStalePrompts(projectPath: string, folder: string, keep: ReadonlySet<string>): Promise<void> {
  const root = await realpath(projectPath)
  const dir = join(root, ...folder.split('/'), FLOW_PROMPTS_DIR)
  const info = await lstat(dir).catch(() => null)
  if (!info || info.isSymbolicLink() || !info.isDirectory()) return
  const real = await realpath(dir)
  if (!real.startsWith(root + sep)) return
  for (const name of await readdir(real)) {
    if (keep.has(name) || !/^[a-z0-9][a-z0-9.-]{0,119}\.md$/.test(name)) continue
    const entry = await lstat(join(real, name)).catch(() => null)
    if (entry?.isFile() && !entry.isSymbolicLink()) await unlink(join(real, name))
  }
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

async function readText(projectPath: string, file: string, what: string): Promise<string> {
  const content = await readProjectFile(projectPath, file)
  if (!content.exists) throw new AppError(`${what} no longer exists.`, 'not-found')
  if (content.binary || content.truncated || content.content === undefined) throw new AppError(`${what} is not readable (binary or too large).`, 'invalid')
  return content.content
}

/**
 * The workflow's text, as one export envelope. For a folder, the prompt files are read through the same confined reader and put back
 * in place of their references; the result is imported like any other workflow text.
 */
export async function readFlowText(projectPath: string, file: string): Promise<string> {
  if (SINGLE_FILE_PATH.test(file)) return readText(projectPath, file, 'That workflow file')
  const folder = FOLDER_FILE_PATH.exec(file)
  if (!folder) throw new AppError(`"${file}" is not a workflow file (expected ${FLOW_DIR}/<name>.flow.json or ${FLOW_DIR}/<name>/flow.json).`, 'invalid')
  const text = await readText(projectPath, file, 'That workflow file')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return text // the import explains the syntax error with its line and column
  }
  const refs = flowFileReferences(raw)
  if (!refs.ok) throw new AppError(refs.error, 'invalid')
  const texts = new Map<string, string>()
  for (const ref of refs.files) texts.set(ref, await readText(projectPath, `${FLOW_DIR}/${folder[1]}/${ref}`, ref))
  const joined = joinFlowFolder(raw, texts)
  if (!joined.ok) throw new AppError(joined.error, 'invalid')
  return JSON.stringify(joined.envelope)
}

export async function listProjectFlows(projectPath: string, knownProviderIds?: ReadonlySet<string>): Promise<ProjectFlow[]> {
  const dir = await flowsDir(projectPath)
  if (!dir) return []
  const files: string[] = []
  for (const name of await readdir(dir)) {
    if (FLOW_FILE.test(name)) files.push(`${FLOW_DIR}/${name}`)
    else if (FLOW_FOLDER.test(name)) {
      const info = await lstat(join(dir, name)).catch(() => null)
      const inner = info?.isDirectory() && !info.isSymbolicLink() ? await lstat(join(dir, name, 'flow.json')).catch(() => null) : null
      if (inner?.isFile() && !inner.isSymbolicLink()) files.push(`${FLOW_DIR}/${name}/flow.json`)
    }
  }
  const flows: ProjectFlow[] = []
  for (const file of files.sort((a, b) => a.localeCompare(b)).slice(0, MAX_FLOWS)) {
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
