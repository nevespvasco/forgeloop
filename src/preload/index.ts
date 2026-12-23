import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type FactoryApi, type MenuCommand } from '@shared/api'
import { buildBridge } from '@shared/bridge-methods'
import type { AppRunStatus, RunEvent, UpdateStatus } from '@shared/domain'

type Envelope = { ok: true; value: unknown } | { ok: false; message: string }

/** One IPC round trip. Failures become plain `Error`s carrying a user-presentable message. */
async function call(method: string, ...args: unknown[]): Promise<unknown> {
  const result = (await ipcRenderer.invoke(IPC.invoke, method, args)) as Envelope
  if (!result.ok) throw new Error(result.message)
  return result.value
}

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

/**
 * `window.factory`: the request methods come from the shared method table (`BRIDGE_METHODS`, checked against `FactoryApi`
 * at build time, so a missed method fails the build), plus the four push channels and the one-way `setUnsaved`.
 */
const api: FactoryApi = {
  ...buildBridge(call),
  onRunEvent: (listener) => subscribe<RunEvent>(IPC.runEvent, listener),
  onMenuCommand: (listener) => subscribe<MenuCommand>(IPC.menu, listener),
  onUpdateStatus: (listener) => subscribe<UpdateStatus>(IPC.update, listener),
  onAppRunStatus: (listener) => subscribe<AppRunStatus>(IPC.appRun, listener),
  setUnsaved: (kinds) => ipcRenderer.send(IPC.unsaved, kinds)
}

contextBridge.exposeInMainWorld('factory', api)
