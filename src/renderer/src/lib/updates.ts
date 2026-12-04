import type { UpdateStatus } from '@shared/domain'

export type UpdateAction = 'check' | 'install' | 'download'

export interface UpdateView {
  /** One sentence for the Updates card. */
  text: string
  tone: 'neutral' | 'info' | 'success' | 'warning' | 'error'
  /** The button that moves things on, if any. */
  action?: UpdateAction
  busy: boolean
}

/** What the Updates card says and offers for a status. Pure, so it is tested without a renderer. */
export function describeUpdate(status: UpdateStatus): UpdateView {
  if (status.mode === 'unsupported') {
    return {
      text: 'This copy of Forgeloop cannot update itself (a development build or an unpacked folder). Download new versions from the releases page.',
      tone: 'neutral',
      action: 'download',
      busy: false
    }
  }
  const state = status.state
  switch (state.kind) {
    case 'idle':
      return { text: 'Not checked yet.', tone: 'neutral', action: 'check', busy: false }
    case 'checking':
      return { text: 'Checking for updates…', tone: 'neutral', busy: true }
    case 'up-to-date':
      return { text: `You have the latest version (${status.currentVersion}).`, tone: 'success', action: 'check', busy: false }
    case 'downloading':
      return {
        text: `Downloading version ${state.version}${state.percent === undefined ? '…' : ` (${state.percent}%)`}`,
        tone: 'info',
        busy: true
      }
    case 'ready':
      return {
        text: `Version ${state.version} is ready. Restart to install it, or it installs the next time Forgeloop quits.`,
        tone: 'info',
        action: 'install',
        busy: false
      }
    case 'manual':
      return {
        text: `Version ${state.version} is available but could not be installed automatically (${state.reason}). Download it from the release page.`,
        tone: 'warning',
        action: 'download',
        busy: false
      }
    case 'error':
      return { text: state.message, tone: 'error', action: 'check', busy: false }
  }
}

/** The version waiting for a restart, if any: the sidebar offers it. */
export function readyVersion(status: UpdateStatus | null): string | undefined {
  return status?.state.kind === 'ready' ? status.state.version : undefined
}
