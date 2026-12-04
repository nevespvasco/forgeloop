import type { FactoryApi } from '@shared/api'
import type { UpdateState, UpdateStatus } from '@shared/domain'

const RELEASES = 'https://github.com/nevespvasco/forgeloop/releases'
const MOCK_NEXT_VERSION = '0.9.0'

export type MockUpdateScenario = 'available' | 'none' | 'error' | 'manual' | 'unsupported'

/**
 * The app's self-update in `dev:ui`. `?update=` picks what "Check now" finds: `available` (the default: it downloads,
 * then offers "Restart to update"), `none`, `error`, `manual` (found but not installable in place) or `unsupported`.
 */
export function createMockUpdates(
  scenario: MockUpdateScenario,
  activeRuns: () => number
): { updates: FactoryApi['updates']; onUpdateStatus: FactoryApi['onUpdateStatus'] } {
  const listeners = new Set<(status: UpdateStatus) => void>()
  let state: UpdateState = { kind: 'idle' }
  let checkedAt: string | undefined
  const mode = scenario === 'unsupported' ? 'unsupported' : 'in-place'

  const status = (): UpdateStatus => ({
    mode,
    currentVersion: '0.1.0',
    state,
    checkedAt,
    releaseUrl: 'version' in state ? `${RELEASES}/tag/v${state.version}` : RELEASES
  })
  const set = (next: UpdateState): void => {
    state = next
    const snapshot = status()
    for (const listener of listeners) listener(snapshot)
  }
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  async function download(): Promise<void> {
    for (let percent = 0; percent <= 100; percent += 20) {
      set({ kind: 'downloading', version: MOCK_NEXT_VERSION, percent })
      await wait(300)
    }
    if (scenario === 'manual') set({ kind: 'manual', version: MOCK_NEXT_VERSION, reason: 'Could not get code signature for running application' })
    else set({ kind: 'ready', version: MOCK_NEXT_VERSION })
  }

  return {
    updates: {
      status: async () => status(),
      async check() {
        if (mode === 'unsupported' || state.kind === 'checking' || state.kind === 'downloading' || state.kind === 'ready') return status()
        set({ kind: 'checking' })
        await wait(600)
        checkedAt = new Date().toISOString()
        if (scenario === 'none') set({ kind: 'up-to-date' })
        else if (scenario === 'error') set({ kind: 'error', message: 'Could not check for updates: net::ERR_INTERNET_DISCONNECTED' })
        else void download()
        return status()
      },
      async install() {
        if (state.kind !== 'ready') throw new Error('There is no downloaded update to install yet.')
        const running = activeRuns()
        if (running > 0) throw new Error(`Finish or cancel the ${running === 1 ? 'run in progress' : `${running} runs in progress`} first: installing restarts Forgeloop.`)
        // The browser preview cannot restart: pretend the new version is now running.
        await wait(400)
        window.location.reload()
      }
    },
    onUpdateStatus(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

export function mockUpdateScenario(search: string): MockUpdateScenario {
  const value = new URLSearchParams(search).get('update')
  return value === 'none' || value === 'error' || value === 'manual' || value === 'unsupported' ? value : 'available'
}
