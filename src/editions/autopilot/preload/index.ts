import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/api'
import { bridgeFrom } from '@shared/bridge-methods'
import type { RunEvent, UpdateStatus } from '@shared/domain'
import type { AutopilotApi } from '@autopilot/shared/api'
import { AUTOPILOT_BRIDGE_METHODS, type AutopilotRequestApi } from '@autopilot/shared/bridge-methods'

type Envelope = { ok: true; value: unknown } | { ok: false; message: string }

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

/** `window.autopilot`: the request methods come from the edition's own table, plus three push channels and the one-way `setUnsaved`. */
const api: AutopilotApi = {
  ...bridgeFrom<AutopilotRequestApi>(AUTOPILOT_BRIDGE_METHODS, call),
  onRunEvent: (listener) => subscribe<RunEvent>(IPC.runEvent, listener),
  onUpdateStatus: (listener) => subscribe<UpdateStatus>(IPC.update, listener),
  onWorkChanged: (listener) => subscribe<void>('autopilot:work-changed', () => listener()),
  setUnsaved: (kinds) => ipcRenderer.send(IPC.unsaved, kinds)
}

contextBridge.exposeInMainWorld('autopilot', api)
