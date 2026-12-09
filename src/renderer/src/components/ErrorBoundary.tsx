import { Component, type ErrorInfo, type ReactNode } from 'react'
import { errorMessage } from '@/lib/errors'
import { Button } from './Button'
import { CopyButton } from './CopyButton'
import { Icon } from './Icon'

interface Props {
  children: ReactNode
  /** Changing this value clears a caught error (e.g. the route). */
  resetKey?: string
  fullPage?: boolean
}

interface State {
  error: unknown
}

function errorDetails(error: unknown): string {
  return error instanceof Error && error.stack ? error.stack : errorMessage(error)
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: unknown): State {
    return { error }
  }

  override componentDidUpdate(previous: Props): void {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('Renderer error', error, info.componentStack)
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className={`crash${this.props.fullPage ? ' crash--page' : ''}`} role="alert">
        <span className="empty__icon crash__icon"><Icon name="alert" size={22} /></span>
        <h2>This view crashed</h2>
        <p>{errorMessage(this.state.error)}</p>
        <p className="crash__note">Your factories and runs are saved. Trying again only redraws this view.</p>
        <div className="crash__actions">
          <Button variant="primary" icon="refresh" onClick={() => this.setState({ error: null })}>Try again</Button>
          <Button onClick={() => window.location.reload()}>Reload app</Button>
          <CopyButton text={() => errorDetails(this.state.error)} label="Copy error details" />
        </div>
      </div>
    )
  }
}
