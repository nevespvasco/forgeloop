import type { SpendForecast } from '@shared/spend'
import { Icon } from '@/components/Icon'
import { SpendMeters } from '@/components/SpendMeters'
import { describeEstimate, forecastNotice, limitMeterRows } from '@/lib/spend'
import { navigate } from '@/lib/router'

/**
 * Daily limits before a run: today's use against the limits this run would draw on, and what a run of this factory
 * usually uses (from its recent runs). Says nothing when there is neither history nor a limit.
 */
export function SpendForecastNotice({ forecast }: { forecast: SpendForecast | undefined }) {
  if (!forecast) return null
  const notice = forecastNotice(forecast)
  const estimate = describeEstimate(forecast.estimate)
  const limited = [forecast.report.all, ...forecast.report.providers.filter((p) => p.providerId && forecast.providerIds.includes(p.providerId))].filter((l) => limitMeterRows(l).length > 0)
  if (!notice && !estimate && limited.length === 0) return null
  if (!notice)
    return (
      <p className="run-form__estimate faint" data-spend-estimate>
        {estimate}
        {limited.length > 0 ? ` Today: ${limited.map((l) => `${l.name} ${limitMeterRows(l).map((r) => r.label).join(', ')}`).join('; ')}.` : ''}
      </p>
    )
  const tone = notice.tone === 'blocked' ? 'callout--error' : notice.tone === 'warning' ? 'callout--warning' : 'callout--info'
  return (
    <div className={`callout ${tone} run-form__spend`} role="status" data-spend-notice={notice.tone}>
      <Icon name={notice.tone === 'caution' ? 'info' : 'alert'} size={16} />
      <div className="callout__body">
        <p><strong>{notice.title}</strong></p>
        <ul className="run-form__spend-list">
          {notice.lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
        {estimate && notice.tone !== 'blocked' ? <p className="muted">{estimate}</p> : null}
        <div className="row">
          {limited.map((line) => <SpendMeters key={line.providerId ?? 'all'} line={{ ...line, name: line.name }} showUsage={false} />)}
        </div>
        <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Daily limits in Settings</button>
      </div>
    </div>
  )
}
