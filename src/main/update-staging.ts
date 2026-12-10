/** The slice of an event emitter the updater needs: electron-updater's `autoUpdater` and Electron's native one both fit. */
export interface UpdateEvents {
  on(event: string, listener: (...args: any[]) => void): unknown
  off(event: string, listener: (...args: any[]) => void): unknown
}

/**
 * Settles once a downloaded update is really ready to install; rejects with the first error before that.
 *
 * On Linux (and on a Mac that installs the update itself, ADR-0081) that is electron-updater's own `update-downloaded`.
 * When Squirrel installs it (a signed macOS build), electron-updater says "downloaded" as soon as the
 * zip is on disk, *before* Squirrel has checked its code signature and staged it. An unsigned app fails that check, so
 * trusting the first signal offered "Restart to update" for an update that could never install, and the button did
 * nothing. There the update is ready only when Squirrel (Electron's native updater) says `update-downloaded`; its failure
 * reaches us as electron-updater's `error` (it re-emits Squirrel's), which turns the offer into the download page.
 */
export function waitForStaged(
  updater: UpdateEvents,
  native: UpdateEvents | undefined,
  viaSquirrel: boolean
): { ready: Promise<void>; detach: () => void } {
  const source = viaSquirrel && native ? native : updater
  let detach = (): void => undefined
  const ready = new Promise<void>((resolve, reject) => {
    const done = (): void => {
      detach()
      resolve()
    }
    const failed = (error: unknown): void => {
      detach()
      reject(error instanceof Error ? error : new Error(String(error)))
    }
    detach = () => {
      source.off('update-downloaded', done)
      updater.off('error', failed)
    }
    source.on('update-downloaded', done)
    updater.on('error', failed)
  })
  return { ready, detach: () => detach() }
}
