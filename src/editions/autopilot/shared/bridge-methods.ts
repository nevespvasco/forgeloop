import type { AutopilotApi } from './api'

type PushChannel = 'onRunEvent' | 'onUpdateStatus' | 'onWorkChanged' | 'setUnsaved'
type RequestApi = Omit<AutopilotApi, PushChannel>

/**
 * The request methods the Autopilot window may call over IPC, by namespace (ADR-0093). The preload is built from this table and
 * the main process refuses any other name; a method of `AutopilotApi` that is not listed fails the build, and so does a name
 * that is not in the API. The push channels and the one-way `setUnsaved` are not requests.
 */
export const AUTOPILOT_BRIDGE_METHODS = {
  app: ['info', 'doctor', 'resetAll', 'sibling', 'openSibling', 'openSiblingDownload'],
  providers: ['list', 'save', 'delete', 'setSecret', 'clearSecret', 'test', 'listModels'],
  integrations: ['status', 'setSecret', 'clearSecret', 'test'],
  quality: ['status', 'setup', 'stop'],
  settings: ['get', 'set'],
  updates: ['status', 'check', 'install'],
  spend: ['today', 'allowance'],
  autonomy: ['paused', 'setPaused'],
  project: ['pickDirectory'],
  runs: ['get', 'events'],
  failures: ['patterns'],
  work: ['board', 'evaluateNow', 'stopTask', 'steerTask', 'setTaskSize', 'resumeTask', 'acceptInherited', 'setProjectEnabled', 'usage'],
  taskApp: ['status', 'start', 'stop', 'open'],
  setup: ['addProject', 'removeProject', 'get', 'save', 'checklist', 'env', 'setEnvOverride', 'clearEnvOverride', 'commands', 'suggestApp', 'branches', 'createIntegrationBranch', 'promotionChoices', 'sourceStates']
} as const satisfies { [K in keyof RequestApi]: readonly (keyof RequestApi[K])[] }

type Missing = { [K in keyof RequestApi]: Exclude<keyof RequestApi[K], (typeof AUTOPILOT_BRIDGE_METHODS)[K][number]> }[keyof RequestApi]
/** `true` while every method of `AutopilotApi` is listed. */
export type AutopilotBridgeMatchesApi = [Missing] extends [never] ? true : { missing: Missing }
export type AutopilotRequestApi = RequestApi
