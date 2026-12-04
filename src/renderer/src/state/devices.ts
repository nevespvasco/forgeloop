import type { DeviceInfo } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { hotStore } from './hot'

interface DevicesState {
  devices: DeviceInfo[]
  /** `idle` until the first look; `loading` keeps the previous list visible while looking again. */
  state: 'idle' | 'loading' | 'ready' | 'error'
  error?: string
  load(): Promise<void>
}

/** The browsers, emulators and simulators this computer has, for the Device step's picker. Asked for when a step is opened, never in the background. */
export const useDevices = hotStore<DevicesState>(import.meta.hot, 'devices', (set, get) => ({
  devices: [],
  state: 'idle',
  load: async () => {
    if (get().state === 'loading') return
    set({ state: 'loading', error: undefined })
    try {
      set({ devices: await api.devices.list(), state: 'ready' })
    } catch (error) {
      set({ state: 'error', error: errorMessage(error), devices: get().devices })
    }
  }
}))
