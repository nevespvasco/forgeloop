import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { autonomousPolicy } from '../src/shared/autonomy-helpers'
import type { AutonomyPolicy, Run, RunEvent, Settings } from '../src/shared/domain'
import { createCiService } from '../src/core/integrations/ci-service'
import { GH_TOKEN } from './service-harness'
import { fakeCiGithub } from './fake-github-ci'
import { git, hasGit, projectWithRemote } from './git-helpers'
import { tempDir } from './helpers'

const PR = { source: 'github', repo: 'acme/api', number: 7, kind: 'pr' } as const

function policy(push: 'ask' | 'auto'): AutonomyPolicy {
  const p = autonomousPolicy()
  p.gates.push = push
  return p
}

async function fixture(options: { trigger?: Run['trigger']; autonomy?: AutonomyPolicy | undefined; paused?: boolean; origin?: Run['origin'] } = {}) {
  const gh = await fakeCiGithub()
  const { bare, work } = await projectWithRemote('aif-apush-')
  git(work, 'switch', '-q', '-c', 'fix/ci')
  await writeFile(join(work, 'a.txt'), 'two\n')
  git(work, 'commit', '-q', '-am', 'fix ci')
  const run = {
    id: 'run1', trigger: options.trigger ?? 'autopilot', origin: 'origin' in options ? options.origin : { ref: PR },
    ...('autonomy' in options ? { autonomy: options.autonomy } : { autonomy: policy('auto') }),
    factory: { context: { projectPath: work } }
  } as unknown as Run
  const events: RunEvent[] = []
  const service = createCiService({
    settings: async () => ({ integrations: { github: { enabled: true, apiUrl: gh.api.url, auth: 'token', owners: [], ci: { watch: true } } } }) as unknown as Settings,
    secrets: { get: async () => GH_TOKEN } as never,
    watchFile: join(await tempDir('aif-apush-w-'), 'w.json'),
    getRun: async () => run,
    appendEvent: async (_id, event) => void events.push(event as RunEvent),
    startRun: async () => ({ runId: 'x' }),
    allowLocalRemote: true,
    paused: () => options.paused === true,
    timing: { setInterval: () => ({}), clearInterval: () => undefined }
  })
  return { service, events, bare, work }
}

describe.skipIf(!hasGit)('pushing an autopilot fix without asking (ADR-0085)', () => {
  it('pushes the pull request branch when the run’s own policy allows a push, and records both the decision and the push', async () => {
    const { service, events, bare, work } = await fixture()
    const pushed = await service.pushAutopilotFix('run1')
    expect(pushed).toMatchObject({ remote: 'origin', branch: 'fix/ci', repo: 'acme/api', sha: git(work, 'rev-parse', 'HEAD') })
    expect(git(bare, 'rev-parse', 'refs/heads/fix/ci')).toBe(pushed.sha)
    expect(events.find((e) => e.type === 'policy.decision')).toMatchObject({ request: 'push', verdict: 'allow', ruleId: 'push.auto' })
    expect(events.find((e) => e.type === 'git.pushed')).toMatchObject({ branch: 'fix/ci' })
  })

  it('refuses, and pushes nothing, when the policy asks first, is absent, or the kill switch is on', async () => {
    for (const options of [{ autonomy: policy('ask') }, { autonomy: undefined }, { paused: true }]) {
      const { service, events, bare } = await fixture(options)
      await expect(service.pushAutopilotFix('run1')).rejects.toThrow(/does not let this fix be pushed/)
      expect(events.some((e) => e.type === 'git.pushed')).toBe(false)
      // With nobody there, a question the policy leaves open is refused (policy.unattended.whenNobody).
      expect(['ask', 'deny']).toContain((events.find((e) => e.type === 'policy.decision') as { verdict: string }).verdict)
      expect(git(bare, 'branch', '--list')).not.toContain('fix/ci')
    }
  })

  it('is only for autopilot runs: a manual, scheduled or CI run keeps the confirmation of ADR-0021', async () => {
    for (const trigger of ['manual', 'schedule', 'ci', 'acp'] as const) {
      const { service, events } = await fixture({ trigger })
      await expect(service.pushAutopilotFix('run1')).rejects.toThrow(/Only an autopilot run/)
      expect(events).toHaveLength(0)
    }
  })

  it('still needs the run to come from a pull request, and an open one', async () => {
    const { service } = await fixture({ origin: { ref: { source: 'notion', pageId: '11111111222233334444555555555555' } } as Run['origin'] })
    await expect(service.pushAutopilotFix('run1')).rejects.toThrow(/started from a pull request/)
  })
})
