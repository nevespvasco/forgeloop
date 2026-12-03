import type { FactoryApi } from '@shared/api'

/**
 * Every renderer action goes through this object. Inside Electron it is the preload bridge; in a plain
 * browser (`npm run dev:ui`) it falls back to an in-memory mock so every screen can be demonstrated.
 */
const bridge = (window as { factory?: FactoryApi }).factory

export const isMockApi = bridge === undefined

async function resolveApi(): Promise<FactoryApi> {
  if (bridge) return bridge
  // `__MOCK_API__` is a build-time constant (false in the Electron build), so the mock chunk is tree-shaken out.
  if (__MOCK_API__) return (await import('./mock')).createMockApi()
  throw new Error('The preload bridge (window.factory) is missing.')
}

export const api: FactoryApi = await resolveApi()
