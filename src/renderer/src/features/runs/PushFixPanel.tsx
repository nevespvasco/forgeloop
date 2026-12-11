import { useEffect, useState } from 'react'
import type { Run, RunEvent } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Sha } from '@/components/Bits'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { ErrorState } from '@/components/EmptyState'
import { MetaRow } from '@/components/MetaRow'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { prRefOf, shortSha } from '@/lib/ci'
import { needsPush } from '@/lib/git'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'

/**
 * After a fix was applied and committed, offers to push it to the pull request's branch. The confirmation names the
 * repository, the branch and the folder; core takes all three from GitHub and the run, never from this component.
 */
export function PushFixPanel({ run }: { run: Run }) {
  const pr = run.origin ? prRefOf(run.origin.ref) : undefined
  const projectPath = run.factory.context.projectPath
  const [events, setEvents] = useState<RunEvent[]>([])
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [loaded, setLoaded] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const eligible = pr !== undefined && projectPath !== undefined && projectPath !== ''

  useEffect(() => {
    if (!eligible) return // nothing to push for this run: do not fetch its whole audit trail
    let cancelled = false
    setLoadError(undefined)
    void api.runs
      .events(run.id)
      .then((e) => !cancelled && setEvents(e))
      .catch((error: unknown) => !cancelled && setLoadError(errorMessage(error)))
      .finally(() => !cancelled && setLoaded(true))
    const off = api.onRunEvent((event) => {
      if (event.runId === run.id && (event.type === 'git.committed' || event.type === 'git.pushed')) setEvents((all) => [...all, event])
    })
    return () => {
      cancelled = true
      off()
    }
  }, [run.id, eligible, attempt])

  if (!pr || !projectPath) return null
  if (loadError) {
    return (
      <Card className="push-fix" aria-label="Push">
        <ErrorState compact title="Could not check whether the fix was pushed" message={loadError} onRetry={() => setAttempt((n) => n + 1)} />
      </Card>
    )
  }
  if (!loaded) return <SkeletonBlock rows={1} label="Checking whether the fix was pushed" />
  const { committed, pushed } = needsPush(events)
  if (!committed) return null
  if (pushed) {
    return (
      <Card className="push-fix" aria-label="Push">
        <div className="push-fix__done">
          <Badge tone="success" icon="check">Pushed</Badge>
          <MetaRow items={[pushed.repo, <code key="branch">{pushed.branch}</code>, <Sha key="sha" value={pushed.sha} />]} />
        </div>
      </Card>
    )
  }

  const push = async (): Promise<void> => {
    setBusy(true)
    try {
      const status = await api.integrations.getPrStatus(pr)
      const ok = await confirm({
        title: `Push to ${status.headRepo}?`,
        message: `Sends the commits of the branch checked out in\n${projectPath}\n\nto the branch "${status.headRef}" of ${status.headRepo}, which is the branch of ${pr.repo}#${pr.number}.\n\nNothing is forced: if the branch moved on GitHub, the push is refused. Your own git credentials are used, and your git hooks run as usual.`,
        confirmLabel: 'Push'
      })
      if (!ok) return
      const result = await api.integrations.pushFix(run.id)
      toast.success('Pushed', `${result.repo} · ${result.branch} · ${shortSha(result.sha)}`)
    } catch (error) {
      toast.error('Could not push', errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="push-fix" aria-label="Push">
      <CardHeader
        as="h3"
        title="Push the fix"
        actions={
          <>
            <span className="faint">Committed here, not on GitHub yet.</span>
            <Button size="sm" variant="primary" icon="upload" loading={busy} onClick={() => void push()}>Push to the pull request…</Button>
          </>
        }
      />
    </Card>
  )
}
