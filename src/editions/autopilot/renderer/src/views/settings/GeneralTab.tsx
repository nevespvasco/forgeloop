import { useEffect, useState } from 'react'
import type { DoctorCheck, UpdateStatus } from '@shared/domain'
import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button, ErrorNote, LinkButton, Loading, Row, Section, Status, SwitchRow } from '../../components/ui'
import { errorText, useLoad } from '../../hooks'
import { isIntegration, type Route } from '../../lib/route'
import { fixRoute } from '../../lib/settings'
import type { Tone } from '../../lib/work'

export function GeneralTab({ go }: { go(route: Route): void }) {
  return (
    <>
      <Appearance />
      <ComputerCheck go={go} />
      <Updates />
      <Erase />
    </>
  )
}

const applyScale = (scale: number): void => document.documentElement.style.setProperty('--ui-scale', String(scale))

function Appearance() {
  const settings = useLoad(() => api.settings.get())
  const [moving, setMoving] = useState<number | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const saved = settings.data?.uiScale ?? 1
  const scale = moving ?? saved
  const save = (): void => {
    if (moving === undefined) return
    api.settings.set({ uiScale: moving }).then(
      async () => {
        await settings.reload()
        setMoving(undefined)
        setProblem(undefined)
      },
      (error: unknown) => {
        applyScale(saved)
        setMoving(undefined)
        setProblem(errorText(error))
      }
    )
  }
  return (
    <Section title="Appearance">
      <Row label="Interface size">
        <input
          type="range" className="ap-range" min={0.8} max={1.5} step={0.05} value={scale} disabled={!settings.data} aria-label="Interface size" aria-valuetext={`${Math.round(scale * 100)}%`}
          onChange={(e) => {
            setMoving(Number(e.target.value))
            applyScale(Number(e.target.value))
          }}
          onPointerUp={save} onKeyUp={save} onBlur={save}
        />
        <span className="ap-range__value">{Math.round(scale * 100)}%</span>
      </Row>
      {problem || settings.error ? <div className="ap-panel__body"><ErrorNote>{problem ?? settings.error}</ErrorNote></div> : null}
    </Section>
  )
}

const CHECK: Record<DoctorCheck['status'], { label: string; tone: Tone }> = { ok: { label: 'OK', tone: 'success' }, warn: { label: 'Look at this', tone: 'warning' }, fail: { label: 'Problem', tone: 'error' } }

/** What Autopilot needs from this computer, with what to do about what is missing and a way to the place that fixes it. */
function ComputerCheck({ go }: { go(route: Route): void }) {
  const checks = useLoad(() => api.app.doctor())
  const [busy, setBusy] = useState(false)
  const again = async (): Promise<void> => {
    setBusy(true)
    await checks.reload()
    setBusy(false)
  }
  return (
    <Section title="This computer" hint="What Autopilot needs to work here." action={<Button loading={busy} onClick={() => void again()}>Check again</Button>}>
      {checks.error ? <div className="ap-panel__body"><ErrorNote>{checks.error}</ErrorNote></div> : null}
      {!checks.data && !checks.error ? <div className="ap-panel__body"><Loading label="Checking this computer" /></div> : null}
      {checks.data ? (
        <ul>
          {checks.data.map((c) => {
            // A saved key is not a working one: only the integration's own test says that.
            const untested = c.status === 'ok' && isIntegration(c.id)
            const fix = untested ? { label: 'Open integration', route: { view: 'settings', tab: 'integrations', integration: c.id } as Route } : fixRoute(c)
            return (
              <li key={c.id}>
                <Row label={c.label} hint={<>{c.detail}{c.fix ? <span className="ap-state">{c.fix}</span> : null}</>}>
                  <Status tone={untested ? 'neutral' : CHECK[c.status].tone}>{untested ? 'Not tested' : CHECK[c.status].label}</Status>
                  {fix ? <Button aria-label={`${fix.label} for ${c.label}`} onClick={() => go(fix.route)}>{fix.label}</Button> : null}
                </Row>
              </li>
            )
          })}
        </ul>
      ) : null}
    </Section>
  )
}

function updateText(status: UpdateStatus | undefined): string {
  if (!status) return 'Reading the update status…'
  const { state } = status
  if (status.mode === 'unsupported' && (state.kind === 'idle' || state.kind === 'up-to-date')) return 'This copy cannot update itself. New versions are on the releases page.'
  switch (state.kind) {
    case 'up-to-date': return 'This is the latest version.'
    case 'checking': return 'Checking…'
    case 'downloading': return `Downloading ${state.version}${state.percent !== undefined ? ` (${Math.round(state.percent)}%)` : ''}…`
    case 'ready': return `${state.version} is ready to install.`
    case 'manual': return `${state.version} is available: ${state.reason}`
    case 'error': return `Could not check: ${state.message}`
    default: return 'Not checked yet.'
  }
}

function Updates() {
  const info = useLoad(() => api.app.info())
  const settings = useLoad(() => api.settings.get())
  const first = useLoad(() => api.updates.status())
  const [pushed, setPushed] = useState<UpdateStatus | undefined>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  useEffect(() => api.onUpdateStatus(setPushed), [])
  const status = pushed ?? first.data
  const act = async (what: () => Promise<UpdateStatus | void>): Promise<void> => {
    setBusy(true)
    try {
      const next = await what()
      if (next) setPushed(next)
      setProblem(undefined)
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section title="Version and updates">
      <Row label={`Forgeloop Autopilot ${info.data?.version ?? ''}`} hint={<span role="status">{first.error ? `Could not read the update status: ${first.error}` : updateText(status)}</span>}>
        {status ? <LinkButton variant="ghost" href={status.releaseUrl}>Releases</LinkButton> : null}
        {status?.mode === 'in-place' && status.state.kind !== 'ready' ? <Button loading={busy || status.state.kind === 'checking'} onClick={() => void act(() => api.updates.check())}>Check for updates</Button> : null}
        {status?.state.kind === 'ready' ? <Button variant="primary" loading={busy} onClick={() => void act(() => api.updates.install())}>Restart to update</Button> : null}
      </Row>
      {settings.data ? <SwitchRow label="Check for updates every day" checked={settings.data.checkForUpdates} onChange={(checkForUpdates) => void act(async () => { await api.settings.set({ checkForUpdates }); await settings.reload() })} /> : null}
      <Row label="Data folder" hint={info.data?.dataDir ?? info.error ?? ''} />
      {problem ? <div className="ap-panel__body"><ErrorNote onDismiss={() => setProblem(undefined)}>{problem}</ErrorNote></div> : null}
    </Section>
  )
}

function Erase() {
  const [open, setOpen] = useState(false)
  return (
    <Section title="Start over" tone="danger">
      <Row label="Erase everything" hint="Deletes the projects, tasks, runs, providers, keys and settings of this app, then restarts it empty. Your project folders and your tracker are not touched. This cannot be undone.">
        <Button variant="danger" onClick={() => setOpen(true)}>Erase everything…</Button>
      </Row>
      <ConfirmDialog
        open={open}
        title="Erase everything?"
        description="The projects, tasks, runs, providers, keys and settings of this app are deleted and it restarts empty. Your project folders and your tracker are not touched. This cannot be undone."
        confirmLabel="Erase everything"
        danger
        requireText="erase"
        onConfirm={() => api.app.resetAll()}
        onClose={() => setOpen(false)}
      >
        <p className="ap-muted">A code quality server you set up stays in Docker. Its password is erased here, so remove its Docker volumes before you set it up again.</p>
      </ConfirmDialog>
    </Section>
  )
}
