/**
 * The request/response methods the renderer may call over IPC, by namespace. One list for the three places that need it:
 * the preload builds `window.factory` from it, the main process refuses any other name, and the tests check it against
 * what the services answer. Zod-free and without side effects, so a sandboxed preload can import it.
 *
 * Adding a method to `FactoryApi` fails the build until it is listed here (`BridgeMethodsMatchApi`); listing a name
 * that is not in `FactoryApi` fails it too (`satisfies`). The push channels (`onRunEvent` …) and the one-way `setUnsaved` are not requests.
 */
import type { FactoryApi } from './api'

type PushChannel = 'onRunEvent' | 'onMenuCommand' | 'onUpdateStatus' | 'onAppRunStatus' | 'setUnsaved'
type RequestApi = Omit<FactoryApi, PushChannel>

export const BRIDGE_METHODS = {
  app: ['info', 'doctor', 'resetAll', 'sibling', 'openSibling', 'openSiblingDownload'],
  devices: ['list'],
  appRun: ['status', 'suggest', 'start', 'stop', 'open', 'output'],
  factories: ['list', 'get', 'save', 'delete', 'versions', 'restoreVersion', 'archive', 'duplicate', 'createFromTemplate', 'templateUpdate', 'applyTemplateUpdate', 'exportToFile', 'importFromFile', 'importFromText', 'exportToText', 'exportToProject', 'suggestCommands', 'listProjectFlows', 'importFromProject'],
  projects: ['list', 'get', 'save', 'delete', 'archive', 'createFromFolder', 'factoriesUsing'],
  templates: ['list', 'saveFromFactory', 'update', 'delete', 'saveFromShape', 'restoreShipped'],
  autonomy: ['paused', 'setPaused'],
  providers: ['list', 'save', 'delete', 'setSecret', 'clearSecret', 'test', 'listModels'],
  runs: ['start', 'cancel', 'resolveApproval', 'list', 'get', 'events', 'delete', 'archive', 'deleteMany', 'active', 'rerun', 'compare', 'resume', 'dismissFollowUp', 'search', 'exportToFile', 'screenshot', 'artifacts', 'applyArtifact'],
  planner: ['breakdown', 'suggestTiers', 'proposeSetup', 'editSteps', 'refinePrompt'],
  failures: ['list', 'patterns', 'resolve', 'proposeNote', 'diagnose', 'applyFix'],
  scores: ['list'],
  memory: ['list', 'save', 'delete'],
  project: ['pickDirectory', 'tree', 'search', 'previewContext', 'openInFileManager', 'readFile'],
  git: ['status', 'diff', 'createBranch', 'commit', 'branches', 'fetch', 'pull'],
  scheduler: ['list'],
  spend: ['today', 'forecast', 'allowance'],
  integrations: ['status', 'setSecret', 'clearSecret', 'test', 'listWork', 'getItem', 'previewPublish', 'publish', 'getPrStatus', 'ciWatches', 'watchPr', 'updateWatch', 'unwatchPr', 'refreshWatch', 'fixNow', 'pushFix'],
  skills: ['list', 'preview', 'trust', 'untrust', 'trustMany', 'scannerStatus', 'setScannerToken', 'clearScannerToken', 'deepScan', 'previewImport', 'commitImport', 'removeImported'],
  quality: ['status', 'setup', 'stop', 'analyse'],
  settings: ['get', 'set'],
  updates: ['status', 'check', 'install'],
} as const satisfies { [K in keyof RequestApi]: readonly (keyof RequestApi[K])[] }

type Missing = { [K in keyof RequestApi]: Exclude<keyof RequestApi[K], (typeof BRIDGE_METHODS)[K][number]> }[keyof RequestApi]
/** `true` while every method of `FactoryApi` is listed; otherwise it names the ones that are not. */
export type BridgeMethodsMatchApi = [Missing] extends [never] ? true : { missing: Missing }

/** A table of request methods by namespace: the shape both editions list theirs in. */
export type MethodTable = Readonly<Record<string, readonly string[]>>

/** Whether `method` (`namespace.name`) is in `table`. Own names only: nothing inherited, no extra parts. */
export function isMethodIn(table: MethodTable, method: string): boolean {
  const parts = method.split('.')
  if (parts.length !== 2) return false
  const [namespace, name] = parts as [string, string]
  if (!Object.hasOwn(table, namespace)) return false
  return (table[namespace] as readonly string[]).includes(name)
}

/** The object of request methods for `table`: every listed method sends its name and arguments through `call`. */
export function bridgeFrom<T>(table: MethodTable, call: (method: string, ...args: unknown[]) => Promise<unknown>): T {
  const bridge: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>> = {}
  for (const [namespace, names] of Object.entries(table)) {
    const group: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
    for (const name of names) group[name] = (...args) => call(`${namespace}.${name}`, ...args)
    bridge[namespace] = group
  }
  return bridge as unknown as T
}

export const isBridgeMethod = (method: string): boolean => isMethodIn(BRIDGE_METHODS, method)

/** `window.factory` without its push channels. */
export const buildBridge = (call: (method: string, ...args: unknown[]) => Promise<unknown>): RequestApi => bridgeFrom<RequestApi>(BRIDGE_METHODS, call)
