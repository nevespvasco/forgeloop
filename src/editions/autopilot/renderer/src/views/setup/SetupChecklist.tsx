import type { ChecklistItem } from '@autopilot/shared/api'
import { SETUP_TABS, type SetupIssue, type SetupTab } from '../../lib/setup'

/**
 * Always beside the tabs: what is still missing before autonomy can be switched on (each one opens its tab), and what the
 * app found on this computer.
 */
export function SetupChecklist({ issues, checklist, enabled, current, onOpen }: { issues: SetupIssue[]; checklist: ChecklistItem[]; enabled: boolean; current: SetupTab; onOpen(tab: SetupTab): void }) {
  return (
    <aside className="ap-setup__aside" aria-label="What is left to do">
      <section>
        <h4>{enabled ? 'Setup' : 'Before you switch it on'}</h4>
        {issues.length === 0 ? (
          <p className="ap-muted">Nothing is missing.</p>
        ) : (
          <ul className="ap-list">
            {issues.map((issue) => (
              <li key={`${issue.tab}-${issue.text}`} className="ap-check" data-ok="false">
                <span className="ap-check__mark" aria-hidden="true">!</span>
                <span>
                  {issue.text}
                  {issue.tab === current ? null : (
                    <>
                      {' '}
                      <button type="button" className="ap-link" onClick={() => onOpen(issue.tab)}>Open {SETUP_TABS.find((t) => t.id === issue.tab)?.label}</button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h4>On this computer</h4>
        <ul className="ap-list" aria-label="Checklist">
          {checklist.map((c) => (
            <li key={c.id} className="ap-check" data-ok={c.ok}>
              <span className="ap-check__mark" aria-hidden="true">{c.ok ? '✓' : '!'}</span>
              <span>{c.label}{c.ok ? '' : c.hint ? <span className="ap-faint"> — {c.hint}</span> : null}<span className="sr-only">{c.ok ? ' (ok)' : ' (to do)'}</span></span>
            </li>
          ))}
        </ul>
      </section>
    </aside>
  )
}
