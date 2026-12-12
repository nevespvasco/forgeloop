import { Button, Meter } from '@nevespvasco/dark-ui-kit'
import { api } from '../api'
import { useLoad } from '../hooks'

const money = (usd: number): string => `$${usd.toFixed(2)}`

/** What was used today, and how much of each provider's allowance window is left. */
export function UsageView() {
  const today = useLoad(() => api.spend.today())
  const allowance = useLoad(() => api.spend.allowance())
  const reload = (): void => void Promise.all([today.reload(), allowance.reload()])

  return (
    <>
      <header className="ap-head">
        <h1>Usage</h1>
        <Button size="sm" onClick={reload}>Refresh</Button>
      </header>
      <section className="ap-card" aria-label="Allowance windows">
        <h2>Allowance windows</h2>
        {allowance.loading ? <p className="ap-muted" role="status">Loading…</p> : null}
        {allowance.error ? <p role="alert">Could not read the allowance: {allowance.error}</p> : null}
        {allowance.data && allowance.data.length === 0 ? <p className="ap-muted">No provider reports a window yet. It appears after the first run.</p> : null}
        <ul className="ap-list">
          {allowance.data?.map((a) => (
            <li key={a.providerId}>
              <strong>{a.name}</strong>
              {a.windows.length === 0 ? <p className="ap-faint">Nothing reported.</p> : null}
              {a.windows.map((w) => (
                <Meter
                  key={`${w.kind}-${w.label ?? ''}`}
                  label={`${a.name} ${w.kind}${w.label ? ` ${w.label}` : ''}`}
                  value={Math.min(w.usedFraction ?? 0, 1)}
                  max={1}
                  warnAt={0.8}
                  caption={`${w.kind}${w.label ? ` · ${w.label}` : ''}`}
                  trailing={`${Math.round((w.usedFraction ?? 0) * 100)}%${w.resetsAt ? ` · resets ${new Date(w.resetsAt).toLocaleString()}` : ''}${w.stale ? ' · out of date' : ''}`}
                />
              ))}
            </li>
          ))}
        </ul>
      </section>
      <section className="ap-card" aria-label="Today">
        <h2>Today</h2>
        {today.loading ? <p className="ap-muted" role="status">Loading…</p> : null}
        {today.error ? <p role="alert">Could not read today's usage: {today.error}</p> : null}
        {today.data ? (
          <table className="ap-table">
            <thead><tr><th>Provider</th><th>Runs</th><th>Tokens</th><th>Cost</th></tr></thead>
            <tbody>
              {[today.data.all, ...today.data.providers].map((line) => (
                <tr key={line.providerId ?? 'all'}>
                  <td>{line.name}</td>
                  <td>{line.runs}</td>
                  <td>{line.tokens.toLocaleString()}{line.unpricedTokens > 0 ? <span className="ap-faint"> ({line.unpricedTokens.toLocaleString()} unpriced)</span> : null}</td>
                  <td>{money(line.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </>
  )
}
