import type { AutopilotApi } from '@autopilot/shared/api'

declare const __MOCK_API__: boolean

declare global {
  interface Window {
    autopilot: AutopilotApi
  }
}

/**
 * The only door to the app (ADR-0093): the preload's `window.autopilot` in Electron, the in-memory mock in `npm run dev:ui:autopilot`.
 * The mock is dead code in the Electron build (`__MOCK_API__` is false), so it never reaches the packaged app.
 */
export const api: AutopilotApi = __MOCK_API__ ? (await import('./mock')).createMockApi() : window.autopilot
