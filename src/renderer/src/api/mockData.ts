import type { Factory, FactoryTemplate, MemoryEntry, Project, ProviderView, Step, TreeNode } from '@shared/domain'
import { PRESET_PROVIDERS } from '@shared/provider-presets'

/** Seed content for the in-memory mock API used by `npm run dev:ui`. */

export const MOCK_PROJECT_PATH = '/home/dev/projects/acme-api'

const FENCE = '```'

function step(id: string, partial: Partial<Step> & Pick<Step, 'title' | 'kind'>): Step {
  return { prompt: '', system: '', gate: 'none', remember: false, disabled: false, ...partial, id }
}

const PLAN_PROMPT = 'Create a short plan for this task.\n\n## Task\n{{input}}\n\n## Project\n{{files}}\n\n## Memory\n{{memory}}'
const GENERATE_PROMPT = `Implement the plan. Return each file as a fenced block like ${FENCE}ts file=src/example.ts\n\n## Task\n{{input}}\n\n## Plan\n{{steps.plan.output}}\n\n{{files}}`
const REVIEW_PROMPT = 'Review the latest implementation. Reply LGTM when nothing needs to change.\n\n{{previous}}'
const REFINE_PROMPT = 'Apply the review feedback and return the updated files.\n\n## Feedback\n{{previous}}\n\nIteration {{iteration}}'
const DOCS_PROMPT = 'Write a changelog entry for this change.\n\n{{steps.generate.output}}'

export const MOCK_TEMPLATES: FactoryTemplate[] = [
  {
    id: 'feature-build',
    name: 'Plan, build and polish a feature',
    description: 'Turns a feature request into a plan, an implementation you approve, and a review loop.',
    category: 'build',
    outline: ['Draft a plan from the task and project files', 'Generate the code and pause for your approval', 'Review and refine until the reviewer says LGTM', 'Write a changelog entry'],
    inputHint: 'Describe the feature, e.g. "Add rate limiting to the public API"',
    steps: [
      step('plan', { title: 'Plan', kind: 'plan', prompt: PLAN_PROMPT }),
      step('generate', { title: 'Implement', kind: 'generate', prompt: GENERATE_PROMPT, gate: 'after' }),
      step('polish', {
        title: 'Review and refine',
        kind: 'loop',
        maxIterations: 3,
        stopWhen: 'LGTM',
        steps: [step('review', { title: 'Review', kind: 'review', prompt: REVIEW_PROMPT }), step('refine', { title: 'Refine', kind: 'refine', prompt: REFINE_PROMPT })]
      }),
      step('docs', { title: 'Changelog', kind: 'document', prompt: DOCS_PROMPT, remember: true })
    ],
    context: { include: ['src', 'README.md'] }
  },
  {
    id: 'bug-fix',
    name: 'Diagnose and fix a bug',
    description: 'Reasons about a bug report, proposes a fix and drafts a regression test.',
    category: 'fix',
    outline: ['Diagnose the likely cause', 'Propose the smallest fix', 'Write a regression test'],
    inputHint: 'Paste the bug report or failing stack trace',
    steps: [
      step('diagnose', { title: 'Diagnose', kind: 'plan', prompt: 'Find the most likely cause.\n\n## Report\n{{input}}\n\n{{files}}' }),
      step('fix', { title: 'Fix', kind: 'generate', prompt: 'Propose the smallest fix as files.\n\n{{previous}}', gate: 'before' }),
      step('regression', { title: 'Regression test', kind: 'test', prompt: 'Write a regression test for the fix.\n\n{{previous}}' })
    ],
    context: { include: ['src'] }
  },
  {
    id: 'spec-grilling',
    name: 'Spec after an interview',
    description: 'Get interviewed about a task until nothing is left unsettled, then turn the answers into a spec and check it.',
    category: 'docs',
    outline: ['Interview round: questions one at a time, with suggested answers', 'Write the spec from what was settled', 'Check the spec for gaps'],
    inputHint: 'Describe the idea or the work item, even roughly',
    skillHints: [{ label: 'Use an interviewing skill for the questions if one is available', keywords: ['grilling', 'grill', 'interview', 'stress-test'], stepIds: ['grill'] }],
    steps: [
      step('grill', { title: 'Interview round', kind: 'plan', prompt: 'Interview me about this task. Recommend an answer to each question.\n\n{{input}}', gate: 'after', askQuestions: true }),
      step('spec', { title: 'Write the spec', kind: 'document', prompt: 'Write a spec from what was settled.\n\n{{steps.grill.output}}', gate: 'after' }),
      step('check', { title: 'Check the spec', kind: 'review', prompt: 'List the gaps in this spec.\n\n{{steps.spec.output}}' })
    ]
  },
  {
    id: 'grill-domain-docs',
    name: 'Interview, then update the domain docs',
    description: 'Get interviewed about a plan against the words and decisions the project already has, then propose glossary and decision-record changes.',
    category: 'docs',
    outline: ['Interview round using the project’s own terms', 'Propose glossary and decision-record files'],
    inputHint: 'Describe the plan or design to sharpen',
    skillHints: [
      { label: 'Use an interviewing skill for the questions if one is available', keywords: ['grilling', 'grill', 'interview', 'stress-test'], stepIds: ['grill'] },
      { label: 'Use a domain-modelling skill for the documents if one is available', keywords: ['domain-modeling', 'domain', 'glossary', 'adr'], stepIds: ['docs'] }
    ],
    steps: [
      step('grill', { title: 'Interview round', kind: 'plan', prompt: 'Interview me about this plan using the project’s own terms.\n\n{{input}}\n\n{{files}}', gate: 'after', askQuestions: true }),
      step('docs', { title: 'Propose the documents', kind: 'generate', prompt: 'Propose glossary and decision-record changes from what was settled.\n\n{{steps.grill.output}}', gate: 'after' })
    ]
  },
  {
    id: 'pr-review',
    name: 'Review a change',
    description: 'A careful reviewer pass over a diff or file set, with follow-up questions.',
    category: 'quality',
    outline: ['Summarise what changed', 'List issues by severity', 'Suggest follow-ups'],
    inputHint: 'Paste a diff or describe the change to review',
    skillHint: { label: 'Use a security skill if one is available', keywords: ['security', 'vulnerab', 'audit', 'owasp'], stepIds: ['findings'] },
    steps: [
      step('summary', { title: 'Summarise', kind: 'custom', prompt: 'Summarise this change in five bullets.\n\n{{input}}' }),
      step('findings', { title: 'Findings', kind: 'review', prompt: 'List issues by severity.\n\n{{previous}}' })
    ]
  },
  {
    id: 'refactor',
    name: 'Refactor a module safely',
    description: 'Plans a behaviour-preserving refactor, applies it, and checks it with a review loop.',
    category: 'build',
    outline: ['Describe the current structure', 'Apply the refactor in small steps', 'Review until nothing is left to flag'],
    inputHint: 'Which module should be refactored, and why?',
    steps: [
      step('survey', { title: 'Survey', kind: 'plan', prompt: 'Describe the structure of the code to refactor.\n\n{{input}}\n\n{{files}}' }),
      step('apply', { title: 'Refactor', kind: 'generate', prompt: 'Refactor without changing behaviour.\n\n{{previous}}', gate: 'before' }),
      step('check', {
        title: 'Check',
        kind: 'loop',
        maxIterations: 2,
        stopWhen: 'LGTM',
        steps: [step('verify', { title: 'Verify', kind: 'review', prompt: 'Verify behaviour is preserved.\n\n{{previous}}' }), step('adjust', { title: 'Adjust', kind: 'refine', prompt: 'Fix what was flagged.\n\n{{previous}}' })]
      })
    ],
    context: { include: ['src'] }
  },
  {
    id: 'test-writer',
    name: 'Write tests for a module',
    description: 'Reads a module and drafts focused unit tests that match the project conventions.',
    category: 'quality',
    outline: ['Read the module and existing tests', 'Draft tests for the happy path and edge cases'],
    inputHint: 'Which file or function needs tests?',
    steps: [step('tests', { title: 'Draft tests', kind: 'test', prompt: 'Write unit tests for:\n\n{{input}}\n\n{{files}}' })],
    context: { include: ['src', 'tests'] }
  },
  {
    id: 'docs-refresh',
    name: 'Refresh documentation',
    description: 'Brings README and API docs in line with the current code.',
    category: 'docs',
    outline: ['Read the current docs and code', 'Rewrite what is outdated'],
    inputHint: 'Which docs should be updated?',
    steps: [step('docs', { title: 'Update docs', kind: 'document', prompt: 'Update the docs.\n\n{{input}}\n\n{{files}}' })],
    context: { include: ['README.md', 'docs'] }
  },
  {
    id: 'review-pull-request',
    name: 'Review a pull request',
    description: 'Reads a pull request from GitHub (description, comments and diff), lists findings by severity and drafts a review comment you can post back.',
    category: 'quality',
    outline: ['Summarise the change', 'List findings by severity', 'Draft a short review comment'],
    inputHint: 'Start it from the Work page, or paste a pull request link there',
    steps: [
      step('summary', { title: 'Summarise', kind: 'custom', prompt: 'Summarise this pull request in five bullets.\n\n{{item}}' }),
      step('findings', { title: 'Findings', kind: 'review', prompt: 'List problems by severity. Quote the lines you mean.\n\n{{item}}\n\n## Summary\n{{previous}}' }),
      step('comment', { title: 'Review comment', kind: 'custom', prompt: 'Write a short, friendly review comment for the author from these findings. No headings.\n\n{{previous}}', gate: 'after' })
    ],
    context: { includeTree: false }
  },
  {
    id: 'work-on-issue',
    name: 'Work on an issue',
    description: 'Turns a GitHub issue or Notion page into a plan and a proposed change, with your approval before anything is written.',
    category: 'build',
    outline: ['Plan from the issue text and project files', 'Propose the change and wait for your approval'],
    inputHint: 'Start it from the Work page, or describe the task',
    steps: [
      step('plan', { title: 'Plan', kind: 'plan', prompt: 'Plan how to resolve this.\n\n{{item}}\n\n## Task\n{{input}}\n\n{{files}}' }),
      step('generate', { title: 'Implement', kind: 'generate', prompt: `Implement the plan. Return each file as a fenced block like ${FENCE}ts file=src/example.ts\n\n{{steps.plan.output}}\n\n{{files}}`, gate: 'after' })
    ],
    context: { include: ['src'] }
  },
  {
    id: 'ci-fix',
    name: 'Fix failing CI',
    description: 'Finds the cause of failing checks in their logs and proposes a minimal fix that waits for your approval.',
    category: 'fix',
    outline: ['Find the cause in the failure logs', 'Propose the fix and wait for your approval'],
    inputHint: 'Filled in for you when a pull request starts this',
    steps: [
      step('diagnose', { title: 'Find the cause', kind: 'plan', prompt: '{{input}}\n\n{{item}}\n\n{{files}}\n\nName the most likely root cause.' }),
      step('fix', { title: 'Propose the fix', kind: 'generate', prompt: `Propose the smallest change that makes the checks pass. Return each file as a fenced block like ${FENCE}ts file=src/example.ts\n\n{{steps.diagnose.output}}\n\n{{files}}`, gate: 'after' })
    ],
    context: { include: ['src'] }
  },
  {
    id: 'pr-description-sync',
    name: 'Refresh the PR description',
    description: 'Writes the AI section of a pull request description; only that section is ever edited.',
    category: 'docs',
    outline: ['Summarise the pull request as it is now'],
    inputHint: 'Anything the description should emphasise (optional)',
    steps: [step('summary', { title: 'PR summary', kind: 'document', prompt: 'Write the generated part of the pull request description.\n\n{{item}}\n\n{{input}}' })]
  }
]

const NOW = Date.now()
const HOUR = 3_600_000

export function seedFactories(): Factory[] {
  const context = { projectPath: MOCK_PROJECT_PATH, include: ['src', 'README.md'], exclude: ['**/*.test.ts'], maxBytes: 60_000, includeTree: true }
  const feature = MOCK_TEMPLATES[0]
  const bug = MOCK_TEMPLATES[1]
  return [
    {
      id: 'fac_feature',
      name: 'Feature builder',
      description: 'Plan, implement with approval, then review until it is clean.',
      templateId: feature?.id,
      providerId: 'anthropic',
      model: 'claude-sonnet-4-5',
      context,
      inputHint: feature?.inputHint ?? '',
      steps: feature?.steps ?? [],
      budget: { maxCostUsd: 1, maxTokens: 400_000 },
      // In the Webshop project, which decides the folder and the files (ADR-0046).
      projectId: 'prj_webshop',
      createdAt: NOW - 9 * 24 * HOUR,
      updatedAt: NOW - 2 * HOUR,
      pinned: true
    },
    {
      id: 'fac_bug',
      name: 'Bug triage',
      description: 'Diagnose a report, approve the prompt, get a fix and a regression test.',
      templateId: bug?.id,
      context,
      projectId: 'prj_webshop',
      inputHint: bug?.inputHint ?? '',
      steps: bug?.steps ?? [],
      createdAt: NOW - 6 * 24 * HOUR,
      updatedAt: NOW - 30 * HOUR,
      pinned: false
    },
    {
      id: 'fac_notes',
      name: 'Release notes',
      description: 'Turn merged PR titles into customer-friendly release notes.',
      context: { include: [], exclude: [], maxBytes: 20_000, includeTree: false },
      projectId: 'prj_billing',
      inputHint: 'Paste the list of merged pull requests',
      steps: [step('notes', { title: 'Write release notes', kind: 'custom', prompt: 'Write friendly release notes for:\n\n{{input}}\n\nKeep it short. {{memory}}', remember: true })],
      schedule: { enabled: true, kind: 'daily', at: '09:00', input: 'Summarise the pull requests merged yesterday into release notes.' },
      createdAt: NOW - 3 * 24 * HOUR,
      updatedAt: NOW - 3 * 24 * HOUR,
      pinned: false
    },
    {
      id: 'fac_pipeline',
      name: 'Release pipeline (showcase)',
      description: 'Everything at once: a retry gate, parallel checks, commands that need approval, and conditional steps.',
      providerId: 'anthropic',
      model: 'claude-sonnet-4-5',
      projectId: 'prj_webshop',
      context,
      inputHint: 'Describe the change. Mention "failing tests" to see the fix step run.',
      steps: [
        step('plan', { title: 'Plan', kind: 'plan', prompt: PLAN_PROMPT }),
        step('implement', {
          title: 'Implement',
          kind: 'generate',
          prompt: `${GENERATE_PROMPT}\n\n## Reviewer feedback (set when the output is rejected and retried)\n{{feedback}}\n\n## Previously rejected output\n{{rejected}}`,
          gate: 'after'
        }),
        step('checks', {
          title: 'Parallel checks',
          kind: 'parallel',
          steps: [
            step('security', { title: 'Security review', kind: 'review', prompt: 'Review for security issues.\n\n{{steps.implement.output}}' }),
            step('coverage', { title: 'Test plan', kind: 'test', prompt: 'Propose the tests to add.\n\n{{steps.implement.output}}' }),
            step('docscheck', { title: 'Docs impact', kind: 'document', prompt: 'List docs that need updates.\n\n{{steps.implement.output}}' })
          ]
        }),
        step('tests', { title: 'Run tests', kind: 'command', command: 'npm test -- --run', allowFailure: true, timeoutSec: 120 }),
        step('fix', {
          title: 'Fix failing tests',
          kind: 'refine',
          prompt: 'The tests failed. Fix them.\n\n{{steps.tests.output}}',
          when: { source: 'tests', op: 'contains', value: 'failed' }
        }),
        step('changelog', {
          title: 'Changelog',
          kind: 'document',
          prompt: 'Write a changelog entry for this change.\n\n{{steps.implement.output}}',
          when: { source: 'previous', op: 'matches', value: 'LGTM|approved' }
        })
      ],
      createdAt: NOW - 2 * 24 * HOUR,
      updatedAt: NOW - 4 * HOUR,
      pinned: true
    },
    {
      id: 'fac_testfix',
      name: 'Test and fix loop',
      description: 'Runs the tests, asks the model to fix what fails, and repeats until they pass. Commands are trusted.',
      providerId: 'anthropic',
      context,
      inputHint: 'What should the tests prove?',
      steps: [
        step('loop', {
          title: 'Test and fix',
          kind: 'loop',
          maxIterations: 4,
          stopWhen: 'all tests passed',
          steps: [
            step('run', { title: 'Run tests', kind: 'command', command: 'npm test', allowFailure: true }),
            step('repair', { title: 'Fix the failures', kind: 'refine', prompt: 'Fix the failing tests.\n\n{{previous}}', when: { source: 'previous', op: 'not-contains', value: 'all tests passed' } })
          ]
        })
      ],
      trustCommands: true,
      createdAt: NOW - 1 * 24 * HOUR,
      updatedAt: NOW - 1 * 24 * HOUR,
      pinned: false
    },
    {
      id: 'fac_ship_pr',
      name: 'Ship a change as a pull request',
      description: 'Plans and builds a change on its own branch in a separate worktree, then asks before opening a pull request for it.',
      providerId: 'anthropic',
      context,
      // Its own project: where a run works (a worktree) is the project's setting (ADR-0046).
      projectId: 'prj_acme_pr',
      inputHint: 'Describe the change, or start it from an issue on the Work page',
      steps: [
        step('plan', { title: 'Plan', kind: 'plan', prompt: PLAN_PROMPT }),
        step('generate', { title: 'Implement', kind: 'generate', prompt: GENERATE_PROMPT, gate: 'after' }),
        step('pr', {
          title: 'Open pull request',
          kind: 'pull-request',
          prompt: '',
          pullRequest: { writer: 'template', title: 'Fix: {{input}}', body: '## What changed\n\n{{steps.plan.output}}', draft: true }
        })
      ],
      createdAt: NOW - 1 * 24 * HOUR,
      updatedAt: NOW - 2 * HOUR,
      pinned: false
    },
    {
      id: 'fac_pr_review',
      name: 'Pull request reviewer',
      description: 'Review a pull request from GitHub and draft the comment.',
      templateId: 'review-pull-request',
      providerId: 'anthropic',
      context: { include: [], exclude: [], maxBytes: 20_000, includeTree: false },
      inputHint: 'Start it from the Work page',
      steps: MOCK_TEMPLATES.find((t) => t.id === 'review-pull-request')?.steps ?? [],
      createdAt: NOW - 4 * 24 * HOUR,
      updatedAt: NOW - 6 * HOUR,
      pinned: false
    },
    {
      id: 'fac_issue',
      name: 'Issue worker',
      description: 'Plan and propose a change for an issue or a Notion task.',
      templateId: 'work-on-issue',
      providerId: 'anthropic',
      context,
      inputHint: 'Start it from the Work page',
      steps: MOCK_TEMPLATES.find((t) => t.id === 'work-on-issue')?.steps ?? [],
      createdAt: NOW - 4 * 24 * HOUR,
      updatedAt: NOW - 7 * HOUR,
      pinned: false
    },
    {
      id: 'fac_each',
      name: 'Fix failing tests one by one',
      description: 'Lists the failing tests, then fixes each one in its own copy, three at a time. For each item is on for this factory only.',
      providerId: 'anthropic',
      context,
      inputHint: 'Which test run to look at',
      forEach: 'on',
      projectId: 'prj_webshop',
      steps: [
        step('find-failing', { title: 'Find the failing tests', kind: 'custom', prompt: 'List the failing tests as a JSON array of names.\n\n{{input}}' }),
        {
          ...step('fix-each', { title: 'Fix each test', kind: 'for-each', prompt: '' }),
          forEach: { source: 'previous', maxItems: 10, concurrency: 3, onItemFail: 'continue' },
          steps: [step('fix-one', { title: 'Fix the test', kind: 'custom', prompt: 'Fix this failing test: {{each}} ({{each.index}} of {{each.total}}).' })]
        }
      ],
      createdAt: NOW - 3 * HOUR,
      updatedAt: NOW - 3 * HOUR,
      pinned: false
    },
    {
      id: 'fac_budget',
      name: 'Budget demo',
      description: 'A tight cost budget: the run stops with "Budget exceeded" after a step or two.',
      providerId: 'anthropic',
      context,
      inputHint: 'Any task',
      steps: [
        step('plan', { title: 'Plan', kind: 'plan', prompt: PLAN_PROMPT }),
        step('generate', { title: 'Implement', kind: 'generate', prompt: GENERATE_PROMPT }),
        step('docs', { title: 'Changelog', kind: 'document', prompt: DOCS_PROMPT })
      ],
      budget: { maxCostUsd: 0.05 },
      createdAt: NOW - 5 * HOUR,
      updatedAt: NOW - 5 * HOUR,
      pinned: false
    }
  ]
}

export function seedProviders(): ProviderView[] {
  return [
    {
      id: 'anthropic',
      name: 'Anthropic API',
      kind: 'anthropic-api',
      enabled: true,
      description: 'Bring your own Anthropic key',
      billing: 'metered',
      baseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-sonnet-4-5',
      models: ['claude-opus-4-1', 'claude-sonnet-4-5', 'claude-haiku-4-5'],
      requiresKey: true,
      args: [],
      promptVia: 'stdin',
      timeoutSec: 900,
      pricing: {
        'claude-opus-4-1': { inputPerMTok: 15, outputPerMTok: 75 },
        'claude-sonnet-4-5': { inputPerMTok: 3, outputPerMTok: 15 },
        'claude-haiku-4-5': { inputPerMTok: 1, outputPerMTok: 5 },
        '*': { inputPerMTok: 3, outputPerMTok: 15 }
      },
      builtin: true,
      added: true,
      hasSecret: false
    },
    {
      id: 'claude-cli',
      name: 'Claude CLI',
      kind: 'cli',
      // On, so dev:ui shows more than one provider (a preset can mix them).
      enabled: true,
      description: 'Uses the `claude` command already signed in on this machine',
      billing: 'subscription',
      defaultModel: '',
      models: ['sonnet', 'opus'],
      requiresKey: false,
      command: 'claude',
      args: ['-p', '--output-format', 'text'],
      editArgs: ['--permission-mode', 'acceptEdits'],
      modelFlag: '--model',
      promptVia: 'stdin',
      timeoutSec: 900,
      builtin: true,
      added: true,
      hasSecret: false
    },
    // The other shipped presets, off until added from the Add provider menu (same as the real app).
    ...PRESET_PROVIDERS.filter((p) => !['anthropic', 'claude-cli'].includes(p.id)).map((p) => ({ ...structuredClone(p), hasSecret: false }))
  ]
}

export function seedMemory(): MemoryEntry[] {
  return [
    { id: 'mem_style', scope: 'global', title: 'Code style', text: 'TypeScript strict mode, no default exports, prefer small pure functions. Two-space indentation, single quotes, no semicolons.', pinned: true, createdAt: NOW - 20 * 24 * HOUR },
    { id: 'mem_api', scope: 'fac_feature', title: 'API conventions', text: 'All HTTP handlers live in src/routes and return { data, error }. Errors use the AppError class from src/errors.ts and never leak stack traces.', pinned: false, createdAt: NOW - 5 * 24 * HOUR },
    // A run report saved as a note: what the page flags as long (ADR-0080).
    {
      id: 'mem_report',
      scope: 'fac_feature',
      title: 'Feature builder · Write README',
      text: 'Wrote README.md for the new export endpoint. It covers what the endpoint does, the request and response shapes, the error codes, pagination, rate limits, an example with curl, an example with the TypeScript client, how to run it locally with the seeded database, the environment variables it reads, how to enable it behind the feature flag, the migration that adds the export table, troubleshooting for timeouts and empty results, and a note on large exports. I checked every section against the source. I did not run the app, the tests, or the docs build, so the examples may need a pass once the endpoint is deployed to staging.',
      pinned: false,
      createdAt: NOW - 1 * 24 * HOUR
    },
    { id: 'mem_release', scope: 'fac_notes', title: 'Tone for release notes', text: 'Friendly, short sentences. Lead with the customer benefit. Mention breaking changes first, in bold.', pinned: false, createdAt: NOW - 2 * 24 * HOUR }
  ]
}

function file(path: string, size: number): TreeNode {
  return { name: path.slice(path.lastIndexOf('/') + 1), path, type: 'file', size }
}

function dir(path: string, children: TreeNode[]): TreeNode {
  return { name: path.slice(path.lastIndexOf('/') + 1), path, type: 'dir', children }
}

export function mockTree(projectPath: string): TreeNode {
  return {
    name: projectPath.slice(projectPath.lastIndexOf('/') + 1) || projectPath,
    path: '',
    type: 'dir',
    children: [
      dir('src', [
        file('src/index.ts', 1840),
        file('src/errors.ts', 920),
        dir('src/routes', [file('src/routes/users.ts', 3120), file('src/routes/orders.ts', 4210), file('src/routes/health.ts', 410)]),
        dir('src/lib', [file('src/lib/db.ts', 2380), file('src/lib/logger.ts', 760)])
      ]),
      dir('tests', [file('tests/users.test.ts', 2210), file('tests/orders.test.ts', 3050)]),
      dir('docs', [file('docs/architecture.md', 5200)]),
      file('README.md', 2400),
      file('CHANGELOG.md', 1300),
      file('package.json', 980),
      dir('public', [file('public/logo.png', 18400)]),
      file('tsconfig.json', 420),
      file('.env', 310),
      file('.env.example', 140),
      dir('vendor', [file('vendor/acme-sdk.js', 22800)]),
      dir('node_modules', [dir('node_modules/acme', [file('node_modules/acme/index.js', 5400)])])
    ]
  }
}

/** The tree as the app lists it: ignored entries stay, marked with the pattern, and ignored folders are not opened. */
export function markIgnored(node: TreeNode, ignored: (rel: string, name: string, isDir: boolean) => string | undefined): TreeNode {
  return {
    ...node,
    children: (node.children ?? []).map((child) => {
      const ignoredBy = ignored(child.path, child.name, child.type === 'dir')
      if (child.type === 'dir') return { ...child, children: ignoredBy ? [] : (markIgnored(child, ignored).children ?? []), ...(ignoredBy ? { ignoredBy } : {}) }
      return ignoredBy ? { ...child, ignoredBy } : child
    })
  }
}

/** The tree without what an ignore rule removes (directories are dropped whole, like the real walk does). */
export function pruneTree(node: TreeNode, ignored?: (rel: string, name: string, isDir: boolean) => string | undefined): TreeNode {
  if (!ignored) return node
  const keep = (child: TreeNode): boolean => !ignored(child.path, child.name, child.type === 'dir')
  return { ...node, children: (node.children ?? []).filter(keep).map((child) => (child.type === 'dir' ? pruneTree(child, ignored) : child)) }
}

export function flattenTree(node: TreeNode): TreeNode[] {
  return [node, ...(node.children ?? []).flatMap(flattenTree)]
}


/* -------------------------------------------------------------------------- */
/* Project files the mock "reads" (project.readFile) and the model "rewrites"  */
/* -------------------------------------------------------------------------- */

const INDEX_TS = [
  "import { createServer } from 'node:http'",
  "import { logger } from './lib/logger'",
  "import { db } from './lib/db'",
  "import { users } from './routes/users'",
  "import { orders } from './routes/orders'",
  "import { health } from './routes/health'",
  '',
  'const PORT = Number(process.env.PORT ?? 3000)',
  '',
  'export interface Request {',
  '  method: string',
  '  url: string',
  '  ip: string',
  '}',
  '',
  'export interface Response {',
  '  status: number',
  '  data?: unknown',
  '  error?: string',
  '}',
  '',
  'const routes = [users, orders, health]',
  '',
  'export function handle(request: Request): Response {',
  '  const route = routes.find((r) => r.match(request))',
  "  if (!route) return { status: 404, error: 'Not found' }",
  '  try {',
  '    return route.handle(request)',
  '  } catch (error) {',
  "    logger.error('request failed', error)",
  "    return { status: 500, error: 'Internal error' }",
  '  }',
  '}',
  '',
  'export function start(): void {',
  '  const server = createServer((req, res) => {',
  "    const result = handle({ method: req.method ?? 'GET', url: req.url ?? '/', ip: req.socket.remoteAddress ?? '' })",
  '    res.statusCode = result.status',
  "    res.setHeader('content-type', 'application/json')",
  '    res.end(JSON.stringify(result))',
  '  })',
  '  server.listen(PORT, () => logger.info(`listening on ${PORT}`))',
  '  void db',
  '}',
  '',
  "if (process.env.NODE_ENV !== 'test') start()"
]

/** `src/index.ts` as it exists in the mock project. */
export function mockExistingIndex(): string {
  return `${INDEX_TS.join('\n')}\n`
}

/** What the mock model proposes for `src/index.ts`: the existing file with a rate limiter wired in (three small hunks). */
export function mockProposedIndex(moduleName: string): string {
  const lines = [...INDEX_TS]
  const after = (needle: string, ...added: string[]): void => {
    const i = lines.findIndex((l) => l === needle)
    if (i !== -1) lines.splice(i + 1, 0, ...added)
  }
  after("import { health } from './routes/health'", `import { create } from './lib/${moduleName}'`)
  after('const PORT = Number(process.env.PORT ?? 3000)', '', 'const allow = create({ limit: 100, windowMs: 60_000 })')
  after("  if (!route) return { status: 404, error: 'Not found' }", "  if (!allow(request.ip)) return { status: 429, error: 'Too many requests' }")
  return `${lines.join('\n')}\n`
}

/** Plausible contents for any other file in the mock tree. */
export function mockFileContent(file: string): string {
  if (file === 'src/index.ts') return mockExistingIndex()
  if (file.endsWith('.md')) return `# ${file}\n\nThis file is part of the mock project.\n\n- It exists so diffs have something to compare against.\n`
  if (file.endsWith('.json')) return '{\n  "name": "acme-api",\n  "version": "1.0.0"\n}\n'
  return `// ${file}\nexport const placeholder = true\n`
}

/** A file in the mock tree that `readFile` reports as binary. */
export const MOCK_BINARY_FILES = new Set(['public/logo.png'])

/** Two saved projects for `dev:ui`, each with the templates that suit it (ADR-0043). */
export function seedProjects(): Project[] {
  const now = Date.now()
  const context = { include: [], exclude: [], maxBytes: 60_000, includeTree: true }
  return [
    { id: 'prj_webshop', name: 'Webshop', path: MOCK_PROJECT_PATH, context: { ...context, include: ['src', 'README.md'], exclude: ['coverage', 'storybook-static', '**/*.test.ts'] }, templateIds: ['feature-build', 'bug-fix', 'pr-review'], createdAt: now - 30 * 86_400_000, updatedAt: now - 2 * 86_400_000 },
    { id: 'prj_acme_pr', name: 'Acme API', path: '/home/dev/projects/acme-pr', context: { ...context, include: ['src', 'README.md'] }, workspace: { mode: 'worktree', branchPattern: 'forgeloop/{item}-{run}', worktreeRoot: '/home/dev/worktrees/acme-api' }, templateIds: [], createdAt: now - 10 * 86_400_000, updatedAt: now - 3 * 86_400_000 },
    { id: 'prj_billing', name: 'Billing service', path: '/home/dev/projects/billing-service', context, workspace: { mode: 'worktree' }, templateIds: ['refactor', 'test-writer'], createdAt: now - 20 * 86_400_000, updatedAt: now - 5 * 86_400_000 }
  ]
}
