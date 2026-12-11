import { useEffect, useState } from 'react'
import type { CiWatchView, PrRef } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { ExternalLink, Sha } from '@/components/Bits'
import { SkeletonBlock } from '@/components/Skeleton'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { Field, Select, Switch } from '@/components/Fields'
import { errorMessage } from '@/lib/errors'
import { CI_BADGE, checkBadge, fixSummary, shortSha, sortChecks } from '@/lib/ci'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { assertProvidersAvailable } from '@/lib/runGuard'
import { toast } from '@/state/toasts'

const REFRESH_MS = 15_000

/** Starts the description run: finds the user's "Refresh the PR description" factory, or makes one from the template. */
async function startDescriptionRun(pr: PrRef): Promise<void> {
  const factories = await api.factories.list()
  const existing = factories.find((f) => f.templateId === 'pr-description-sync')
  // A new one goes into the first project (every factory belongs to one, ADR-0046); the user can copy it to another.
  const project = existing ? undefined : (await api.projects.list()).find((p) => p.archivedAt === undefined)
  if (!existing && !project) throw new Error('Add a project first: every factory belongs to one.')
  const factory = existing ?? (await api.factories.createFromTemplate('pr-description-sync', undefined, project?.id ?? ''))
  assertProvidersAvailable(factory)
  const { runId } = await api.runs.start({
    factoryId: factory.id,
    input: 'Describe the pull request as it is now.',
    origin: { source: 'github', repo: pr.repo, number: pr.number, kind: 'pr' },
    requestId: `description:${pr.repo}#${pr.number}:${Date.now().toString(36)}`
  })
  navigate({ page: 'factory', id: factory.id, tab: 'task', runId })
}

/**
 * Checks of a pull request, whether to follow them, automatic fixing, and the state of the AI part of the description.
 * Reading is on request; following (polling GitHub while the app is open) and fixing are separate, explicit switches.
 */
export function CiPanel({ pr, fallbackCi }: { pr: PrRef; fallbackCi: keyof typeof CI_BADGE }) {
  const settings = useCatalog((s) => s.settings.data)
  const github = settings?.integrations.github
  const watchOn = github?.ci?.watch ?? false
  const autoFixOn = github?.ci?.autoFix ?? false
  const factories = useCatalog((s) => s.factories.data)
  const factoriesState = useCatalog((s) => s.factories.state)
  const loadFactories = useCatalog((s) => s.loadFactories)
  useEffect(() => {
    if (factoriesState === 'idle') void loadFactories()
  }, [factoriesState, loadFactories])
  const [view, setView] = useState<CiWatchView>()
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  // Until the first answer, "Follow checks" would be a guess: the pull request may already be followed.
  const [loaded, setLoaded] = useState(false)

  const load = async (): Promise<void> => {
    try {
      const watches = await api.integrations.ciWatches()
      setView(watches.find((w) => w.watch.ref.repo.toLowerCase() === pr.repo.toLowerCase() && w.watch.ref.number === pr.number))
      setError(undefined)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoaded(true)
    }
  }
  useEffect(() => {
    void load()
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, REFRESH_MS)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pr.repo, pr.number])

  const run = async (name: string, work: () => Promise<void>): Promise<void> => {
    setBusy(name)
    setError(undefined)
    try {
      await work()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  const status = view?.status
  const ci = CI_BADGE[status?.ci ?? fallbackCi]
  const watch = view?.watch

  const fixRun = (): void => {
    void api.runs.get(watch?.lastFixRunId as string).then((r) => r && navigate({ page: 'factory', id: r.factoryId, tab: 'task', runId: r.id }))
  }

  return (
    <Card aria-labelledby="ci-heading">
      <CardHeader
        id="ci-heading"
        as="h3"
        title="Checks"
        actions={
          loaded ? (
            <>
              {watch ? (
                <Button size="sm" variant="ghost" loading={busy === 'stop'} onClick={() => void run('stop', async () => { await api.integrations.unwatchPr(pr); setView(undefined) })}>Stop following</Button>
              ) : null}
              {watch ? (
                <Button size="sm" icon="refresh" loading={busy === 'refresh'} onClick={() => void run('refresh', async () => setView(await api.integrations.refreshWatch(pr)))}>Refresh</Button>
              ) : (
                <Button size="sm" icon="eye" disabled={!watchOn} loading={busy === 'follow'} onClick={() => void run('follow', async () => setView(await api.integrations.watchPr(pr)))}>Follow checks</Button>
              )}
            </>
          ) : null
        }
      />
      <MetaRow items={[<Badge key="ci" tone={ci.tone}>{ci.label}</Badge>, status ? <Sha key="sha" value={status.headSha} /> : null]} />

      {!loaded ? <SkeletonBlock rows={3} label="Loading checks" /> : null}

      {loaded && !watchOn && !watch ? (
        <EmptyState inline title="Following checks is off. It polls GitHub while the app is open, only for pull requests you choose.">
          <Button variant="link" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Turn it on in Settings</Button>
        </EmptyState>
      ) : null}

      {error ? <div className="callout callout--error" role="alert"><Icon name="errorCircle" size={16} /><div className="callout__body">{error}</div></div> : null}
      {view?.error ? <div className="callout callout--warning" role="status"><Icon name="alert" size={16} /><div className="callout__body">The last check of GitHub failed: {view.error}. It will be tried again.</div></div> : null}

      {status ? (
        status.checks.length === 0 ? (
          <EmptyState inline title="No checks on this commit." />
        ) : (
          <ul className="ci-checks" aria-label="Check runs">
            {sortChecks(status.checks).map((check, i) => {
              const badge = checkBadge(check)
              return (
                <ListRow
                  key={`${check.name}:${i}`}
                  leading={<Badge tone={badge.tone}>{badge.label}</Badge>}
                  title={check.detailsUrl ? <ExternalLink href={check.detailsUrl}>{check.name}</ExternalLink> : check.name}
                />
              )
            })}
          </ul>
        )
      ) : null}

      {watch && status ? (
        <>
          <div className="ci-panel__fix">
            <Switch
              checked={watch.autoFix}
              disabled={!autoFixOn}
              onChange={(autoFix) => void run('autofix', async () => setView(await api.integrations.updateWatch(pr, { autoFix })))}
              label="Propose a fix when checks fail"
              description={
                autoFixOn
                  ? `Starts one run per failing commit and waits for your approval before anything is applied. ${fixSummary(watch)}.`
                  : 'Automatic fixing is off in Settings → Integrations. Nothing starts by itself.'
              }
            />
            <Field label="Fix with" hint="The factory that proposes the fix. Chosen for this pull request; nothing is inferred.">
              {(id) => (
                <Select
                  id={id}
                  // An old watch may have none and fall back to the app-wide choice kept from before (ADR-0039).
                  value={watch.factoryId ?? github?.ci?.factoryId ?? ''}
                  onChange={(e) => void run('factory', async () => setView(await api.integrations.updateWatch(pr, { factoryId: e.target.value })))}
                >
                  <option value="">Choose a factory…</option>
                  {factories.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </Select>
              )}
            </Field>
            {status.ci === 'failure' ? (
              <Button size="sm" variant="primary" icon="zap" disabled={!autoFixOn} loading={busy === 'fix'} onClick={() => void run('fix', async () => {
                const result = await api.integrations.fixNow(pr)
                if ('runId' in result) toast.success('Fix run started', 'It stops at its approval step.')
                else toast.info('No fix started', result.skipped)
                await load()
              })}>Fix now</Button>
            ) : null}
            {watch.lastFixRunId ? <span className="faint">Last fix run: <Button variant="link" onClick={fixRun}>open</Button></span> : null}
          </div>

          {view?.descriptionStale ? (
            <div className="callout callout--warning" role="status">
              <Icon name="alert" size={16} />
              <div className="callout__body">
                The AI-written part of the description was written for an earlier commit ({shortSha(status.descriptionSha ?? watch.describedAtSha)}); the branch is now at {shortSha(status.headSha)}.{' '}
                <Button variant="link" disabled={busy === 'describe'} onClick={() => void run('describe', () => startDescriptionRun(pr))}>Draft a new one</Button>. You preview it before anything changes, and only that section is edited.
              </div>
            </div>
          ) : !status.hasAiSection ? (
            <EmptyState inline title="The description has no AI section.">
              <Button variant="link" disabled={busy === 'describe'} onClick={() => void run('describe', () => startDescriptionRun(pr))}>Draft one</Button>; you preview it first, and what people wrote is never changed.
            </EmptyState>
          ) : (
            <EmptyState inline title="The AI section of the description is up to date." />
          )}
        </>
      ) : null}
    </Card>
  )
}
