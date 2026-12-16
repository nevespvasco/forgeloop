import type { QualityReport, QualityStatus } from './quality'

/**
 * A stand-in for the code quality server for the UI preview (`dev:ui`): the same answers in the same order, no Docker. Nothing here is
 * used by the app itself; the preview APIs of both apps import it.
 */
export function createPreviewQuality(wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
  let state: QualityStatus['state'] = 'image-missing'
  const status = (): QualityStatus => ({
    state,
    hasToken: state === 'ready' || state === 'stopped',
    message:
      state === 'image-missing'
        ? 'The first set-up downloads the SonarQube image (about 1 GB). Press Set up to start it.'
        : state === 'stopped'
          ? 'The local server is stopped. Press Set up to start it.'
          : state === 'starting'
            ? 'The local server is starting. The first start takes a minute or two.'
            : 'The local server is ready.'
  })
  return {
    status: async () => status(),
    async setup(options: { pull: boolean }): Promise<QualityStatus> {
      if (state === 'image-missing' && !options.pull) return status()
      state = 'starting'
      await wait(1200)
      state = 'ready'
      return status()
    },
    async stop(): Promise<QualityStatus> {
      if (state === 'ready') state = 'stopped'
      return status()
    },
    async analyse(): Promise<QualityReport> {
      if (state !== 'ready') throw new Error('The code quality server is not ready.')
      return { gate: 'OK', failedConditions: [], issues: [], total: 0, clean: true, text: 'Code quality: gate OK, 0 open issue(s).' }
    }
  }
}
