import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type FactoryApi, type MenuCommand } from '@shared/api'
import type { AppRunStatus, RunEvent, UpdateStatus } from '@shared/domain'

type Envelope = { ok: true; value: unknown } | { ok: false; message: string }

/** One IPC round trip. Failures become plain `Error`s carrying a user-presentable message. */
async function call<T>(method: string, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(IPC.invoke, method, args)) as Envelope
  if (!result.ok) throw new Error(result.message)
  return result.value as T
}

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

/** Explicitly typed against `FactoryApi`, so a missing or mistyped method fails the build. */
const api: FactoryApi = {
  app: { info: () => call('app.info'), doctor: () => call('app.doctor'), resetAll: () => call('app.resetAll') },
  devices: { list: () => call('devices.list') },
  appRun: {
    status: () => call('appRun.status'),
    suggest: (projectId) => call('appRun.suggest', projectId),
    start: (projectId) => call('appRun.start', projectId),
    stop: (projectId) => call('appRun.stop', projectId),
    open: (projectId) => call('appRun.open', projectId),
    output: (projectId) => call('appRun.output', projectId)
  },
  factories: {
    list: () => call('factories.list'),
    get: (id) => call('factories.get', id),
    save: (factory) => call('factories.save', factory),
    delete: (id, options) => call('factories.delete', id, options),
    archive: (id, archived) => call('factories.archive', id, archived),
    duplicate: (id, projectId) => call('factories.duplicate', id, projectId),
    createFromTemplate: (templateId, name, projectId) => call('factories.createFromTemplate', templateId, name, projectId),
    exportToFile: (id) => call('factories.exportToFile', id),
    importFromFile: (projectId) => call('factories.importFromFile', projectId),
    importFromText: (json, projectId) => call('factories.importFromText', json, projectId),
    exportToText: (id) => call('factories.exportToText', id),
    exportToProject: (id) => call('factories.exportToProject', id),
    suggestCommands: (id) => call('factories.suggestCommands', id),
    listProjectFlows: (projectPath) => call('factories.listProjectFlows', projectPath),
    importFromProject: (projectPath, file) => call('factories.importFromProject', projectPath, file)
  },
  projects: {
    list: () => call('projects.list'),
    get: (id) => call('projects.get', id),
    save: (project) => call('projects.save', project),
    delete: (id, options) => call('projects.delete', id, options),
    archive: (id, archived) => call('projects.archive', id, archived),
    createFromFolder: (path, name) => call('projects.createFromFolder', path, name),
    factoriesUsing: (id) => call('projects.factoriesUsing', id)
  },
  templates: {
    list: () => call('templates.list'),
    saveFromFactory: (factoryId, details) => call('templates.saveFromFactory', factoryId, details),
    update: (id, patch) => call('templates.update', id, patch),
    delete: (id) => call('templates.delete', id),
    saveFromShape: (shape, target, details) => call('templates.saveFromShape', shape, target, details),
    restoreShipped: (shippedId) => call('templates.restoreShipped', shippedId)
  },
  autonomy: {
    paused: () => call('autonomy.paused'),
    setPaused: (paused) => call('autonomy.setPaused', paused)
  },
  providers: {
    list: () => call('providers.list'),
    save: (provider) => call('providers.save', provider),
    delete: (id) => call('providers.delete', id),
    setSecret: (id, secret) => call('providers.setSecret', id, secret),
    clearSecret: (id) => call('providers.clearSecret', id),
    test: (id, model) => call('providers.test', id, model),
    listModels: (id) => call('providers.listModels', id)
  },
  runs: {
    start: (options) => call('runs.start', options),
    cancel: (runId) => call('runs.cancel', runId),
    resolveApproval: (runId, path, decision) => call('runs.resolveApproval', runId, path, decision),
    list: (filter) => call('runs.list', filter),
    get: (runId) => call('runs.get', runId),
    events: (runId) => call('runs.events', runId),
    delete: (runId) => call('runs.delete', runId),
    archive: (runIds, archived) => call('runs.archive', runIds, archived),
    deleteMany: (runIds) => call('runs.deleteMany', runIds),
    active: () => call('runs.active'),
    rerun: (runId) => call('runs.rerun', runId),
    resume: (runId) => call('runs.resume', runId),
    search: (query, limit) => call('runs.search', query, limit),
    exportToFile: (runId) => call('runs.exportToFile', runId),
    screenshot: (runId, name) => call('runs.screenshot', runId, name),
    artifacts: (runId, path) => call('runs.artifacts', runId, path),
    applyArtifact: (runId, artifact) => call('runs.applyArtifact', runId, artifact)
  },
  planner: {
    breakdown: (request) => call('planner.breakdown', request),
    suggestTiers: (request) => call('planner.suggestTiers', request),
    proposeSetup: (request) => call('planner.proposeSetup', request)
  },
  memory: {
    list: (scope) => call('memory.list', scope),
    save: (entry) => call('memory.save', entry),
    delete: (id) => call('memory.delete', id)
  },
  project: {
    pickDirectory: () => call('project.pickDirectory'),
    tree: (projectPath, depth, scope) => call('project.tree', projectPath, depth, scope),
    search: (projectPath, query, scope) => call('project.search', projectPath, query, scope),
    previewContext: (projectPath, context) => call('project.previewContext', projectPath, context),
    openInFileManager: (path) => call('project.openInFileManager', path),
    readFile: (projectPath, file) => call('project.readFile', projectPath, file)
  },
  git: {
    status: (projectPath) => call('git.status', projectPath),
    diff: (projectPath, file) => call('git.diff', projectPath, file),
    createBranch: (projectPath, name) => call('git.createBranch', projectPath, name),
    commit: (options) => call('git.commit', options),
    branches: (projectPath) => call('git.branches', projectPath),
    fetch: (projectPath, remote) => call('git.fetch', projectPath, remote),
    pull: (options) => call('git.pull', options)
  },
  scheduler: { list: () => call('scheduler.list') },
  spend: {
    today: () => call('spend.today'),
    forecast: (options) => call('spend.forecast', options)
  },
  integrations: {
    status: () => call('integrations.status'),
    setSecret: (kind, secret) => call('integrations.setSecret', kind, secret),
    clearSecret: (kind) => call('integrations.clearSecret', kind),
    test: (kind) => call('integrations.test', kind),
    listWork: (options) => call('integrations.listWork', options),
    getItem: (ref) => call('integrations.getItem', ref),
    previewPublish: (request) => call('integrations.previewPublish', request),
    publish: (request, digest) => call('integrations.publish', request, digest),
    getPrStatus: (ref) => call('integrations.getPrStatus', ref),
    ciWatches: () => call('integrations.ciWatches'),
    watchPr: (ref, options) => call('integrations.watchPr', ref, options),
    updateWatch: (ref, patch) => call('integrations.updateWatch', ref, patch),
    unwatchPr: (ref) => call('integrations.unwatchPr', ref),
    refreshWatch: (ref) => call('integrations.refreshWatch', ref),
    fixNow: (ref) => call('integrations.fixNow', ref),
    pushFix: (runId) => call('integrations.pushFix', runId)
  },
  skills: {
    list: (query) => call('skills.list', query),
    preview: (ref, query) => call('skills.preview', ref, query),
    trust: (ref, sha256, query) => call('skills.trust', ref, sha256, query),
    untrust: (ref, query) => call('skills.untrust', ref, query),
    previewImport: (url) => call('skills.previewImport', url),
    commitImport: (token) => call('skills.commitImport', token),
    removeImported: (name) => call('skills.removeImported', name)
  },
  settings: {
    get: () => call('settings.get'),
    set: (patch) => call('settings.set', patch)
  },
  updates: {
    status: () => call('updates.status'),
    check: () => call('updates.check'),
    install: () => call('updates.install')
  },
  onRunEvent: (listener) => subscribe<RunEvent>(IPC.runEvent, listener),
  onMenuCommand: (listener) => subscribe<MenuCommand>(IPC.menu, listener),
  onUpdateStatus: (listener) => subscribe<UpdateStatus>(IPC.update, listener),
  onAppRunStatus: (listener) => subscribe<AppRunStatus>(IPC.appRun, listener)
}

contextBridge.exposeInMainWorld('factory', api)
