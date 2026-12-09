import { describe, expect, it } from 'vitest'
import { QuestionAnswersSchema, type ApprovalGateKind } from '../src/shared/domain'
import { executeRun } from '../src/core/engine/engine'
import { MAX_QUESTION_ROUNDS } from '../src/shared/questions'
import { factory, host, run, scripted, step, type ApprovalDecision, type EngineEvent } from './engine-helpers'

const ask = (...questions: { id: string; question: string; options: string[]; recommended?: number; when?: Record<string, number[]> }[]): string =>
  `Settled so far: nothing.\n\`\`\`questions\n${JSON.stringify(questions)}\n\`\`\``
const QUESTION = { id: 'where', question: 'Where do tasks live?', options: ['localStorage', 'a server'], recommended: 0 }
const signal = () => new AbortController().signal

/** Answers each gate in turn, remembering what the step looked like while it waited. */
function answering(decisions: ApprovalDecision[], r: ReturnType<typeof run>) {
  const seen: { gate: string; questions: unknown; status: string }[] = []
  const requestApproval = async (path: string, gate: ApprovalGateKind): Promise<ApprovalDecision> => {
    const s = r.stepRuns.find((x) => x.path === path)
    seen.push({ gate, questions: s?.questions, status: s?.status ?? '' })
    return decisions.shift() as ApprovalDecision
  }
  return { requestApproval, seen }
}

describe('questions with suggested answers (ADR-0061)', () => {
  it('stops for the answers, then asks the model again with them', async () => {
    const provider = scripted((_req, n) => (n === 1 ? ask(QUESTION) : 'Settled: localStorage.\nNO MORE QUESTIONS'))
    const r = run(factory([step({ id: 'grill', prompt: 'Interview me about {{input}}', kind: 'plan', askQuestions: true })]))
    const { requestApproval, seen } = answering([{ action: 'answer', answers: [{ id: 'where', option: 1 }] }], r)
    const { h, events } = host(provider, { requestApproval })
    await executeRun({ run: r, host: h, signal: signal() })

    expect(r.status).toBe('succeeded')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ gate: 'after', status: 'awaiting-approval' })
    expect(seen[0]?.questions).toEqual([QUESTION])
    expect(provider.requests).toHaveLength(2)
    // The answer's text comes from the stored option, and reaches the model through {{feedback}}.
    expect(provider.requests[1]?.prompt).toContain('Where do tasks live?')
    expect(provider.requests[1]?.prompt).toContain('Answer: a server')
    expect(provider.requests[0]?.system).toContain('questions')
    expect(r.stepRuns[0]?.output).toBe('Settled: localStorage.\nNO MORE QUESTIONS')
    expect(r.stepRuns[0]?.questions).toBeUndefined()
    expect(r.stepRuns[0]?.questionRounds).toBe(1)
    const answered = events.filter((e): e is Extract<EngineEvent, { type: 'questions.answered' }> => e.type === 'questions.answered')
    expect(answered).toHaveLength(1)
    expect(answered[0]).toMatchObject({ round: 1, auto: false, answers: [{ question: 'Where do tasks live?', answer: 'a server', recommended: false, other: false }] })
  })

  it('resume goes on from the answers already given instead of asking again (ADR-0074)', async () => {
    // First run: the person answers, then the model call that follows fails (an account out of credit).
    const failing = scripted((_req, n) => (n === 1 ? ask(QUESTION) : new Error('credit balance is too low')))
    const first = run(factory([step({ id: 'grill', prompt: 'Interview me about {{input}}', kind: 'plan', askQuestions: true })]))
    const { requestApproval } = answering([{ action: 'answer', answers: [{ id: 'where', option: 1 }] }], first)
    await executeRun({ run: first, host: host(failing, { requestApproval }).h, signal: signal() })
    expect(first.status).toBe('failed')
    expect(first.stepRuns[0]).toMatchObject({ status: 'failed', questionRounds: 1 })
    expect(first.stepRuns[0]?.answeredReview?.feedback).toContain('Answer: a server')

    // Resume with another provider: the first request already carries the answers, and nobody is asked again.
    const healthy = scripted(() => 'Settled: a server.\nNO MORE QUESTIONS')
    const second = run(factory([step({ id: 'grill', prompt: 'Interview me about {{input}}', kind: 'plan', askQuestions: true })]))
    const asked: string[] = []
    const requestApprovalAgain = async (path: string): Promise<ApprovalDecision> => {
      asked.push(path)
      return { action: 'approve' }
    }
    await executeRun({ run: second, host: host(healthy, { requestApproval: requestApprovalAgain }).h, signal: signal(), seed: first.stepRuns })
    expect(second.status).toBe('succeeded')
    expect(asked).toEqual([])
    expect(healthy.requests).toHaveLength(1)
    expect(healthy.requests[0]?.prompt).toContain('Answer: a server')
    expect(second.stepRuns[0]?.questionRounds).toBe(1)
  })

  it('keeps the person’s own words as the answer', async () => {
    const provider = scripted((_req, n) => (n === 1 ? ask(QUESTION) : 'done'))
    const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true })]))
    const { requestApproval } = answering([{ action: 'answer', answers: [{ id: 'where', other: 'IndexedDB' }] }], r)
    await executeRun({ run: r, host: host(provider, { requestApproval }).h, signal: signal() })
    expect(provider.requests[1]?.prompt).toContain('Answer: IndexedDB (the person’s own words)')
  })

  it('asks again when an answer does not fit, and never trusts what the UI sent for an option', async () => {
    const provider = scripted((_req, n) => (n === 1 ? ask(QUESTION) : 'done'))
    const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true })]))
    const { requestApproval, seen } = answering([{ action: 'answer', answers: [{ id: 'where', option: 9 }] }, { action: 'answer', answers: [{ id: 'where', option: 0 }] }], r)
    await executeRun({ run: r, host: host(provider, { requestApproval }).h, signal: signal() })
    expect(seen).toHaveLength(2)
    expect(provider.requests[1]?.prompt).toContain('Answer: localStorage')
  })

  it('goes on without answering when the person approves, keeping the text but not the block', async () => {
    const provider = scripted(() => ask(QUESTION))
    const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true, gate: 'after' })]))
    const { requestApproval, seen } = answering([{ action: 'approve' }], r)
    await executeRun({ run: r, host: host(provider, { requestApproval }).h, signal: signal() })
    expect(r.status).toBe('succeeded')
    expect(seen).toHaveLength(1) // the ordinary after gate does not ask a second time
    expect(r.stepRuns[0]?.output).toBe('Settled so far: nothing.')
    expect(provider.requests).toHaveLength(1)
  })

  it('stops the run when the person stops it at the questions', async () => {
    const provider = scripted(() => ask(QUESTION))
    const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true })]))
    const { requestApproval } = answering([{ action: 'reject', reason: 'not now' }], r)
    await executeRun({ run: r, host: host(provider, { requestApproval }).h, signal: signal() })
    expect(r.status).toBe('cancelled')
  })

  it('does not read questions, or add the rule, when the setting is off', async () => {
    const provider = scripted(() => ask(QUESTION))
    const r = run(factory([step({ id: 'a', prompt: 'p' })]))
    let asked = 0
    await executeRun({ run: r, host: host(provider, { requestApproval: async () => (asked++, { action: 'approve' }) }).h, signal: signal() })
    expect(asked).toBe(0)
    expect(provider.requests[0]?.system ?? '').not.toContain('questions')
    expect(r.stepRuns[0]?.output).toContain('```questions')
  })

  it('does not stop at all when the model asked nothing and the step has no gate', async () => {
    const provider = scripted(() => 'All clear, no doubts.')
    const r = run(factory([step({ id: 'a', prompt: 'p', askQuestions: true })]))
    let asked = 0
    await executeRun({ run: r, host: host(provider, { requestApproval: async () => (asked++, { action: 'approve' }) }).h, signal: signal() })
    expect(asked).toBe(0)
    expect(r.status).toBe('succeeded')
  })

  it('still shows the ordinary gate for the final round of a step that pauses after', async () => {
    const provider = scripted((_req, n) => (n === 1 ? ask(QUESTION) : 'Settled.\nNO MORE QUESTIONS'))
    const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true, gate: 'after' })]))
    const { requestApproval, seen } = answering([{ action: 'answer', answers: [{ id: 'where', option: 0 }] }, { action: 'approve', editedOutput: 'Settled, edited.' }], r)
    await executeRun({ run: r, host: host(provider, { requestApproval }).h, signal: signal() })
    expect(seen.map((s) => Boolean(s.questions))).toEqual([true, false])
    expect(r.stepRuns[0]?.output).toBe('Settled, edited.')
  })

  it('takes the suggested answers when nobody is there, and says so', async () => {
    const provider = scripted((_req, n) => (n === 1 ? ask(QUESTION, { id: 'two', question: 'Second?', options: ['p', 'q'] }) : 'done'))
    const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true })]))
    r.trigger = 'schedule'
    let asked = 0
    const { h, events } = host(provider, { requestApproval: async () => (asked++, { action: 'approve' }) })
    await executeRun({ run: r, host: h, signal: signal() })
    expect(asked).toBe(0)
    expect(r.status).toBe('succeeded')
    expect(provider.requests[1]?.prompt).toContain('Answer: localStorage (your recommendation)')
    expect(provider.requests[1]?.prompt).toContain('Answer: p')
    expect(events.find((e) => e.type === 'questions.answered')).toMatchObject({ auto: true, round: 1 })
  })

  describe('conditional questions', () => {
    const FRAMEWORK = { id: 'fw', question: 'Which framework?', options: ['React', 'Vue'], recommended: 1 }
    const REACT_UI = { id: 'react-ui', question: 'Which React component library?', options: ['A', 'B'], when: { fw: [0] } }
    const VUE_UI = { id: 'vue-ui', question: 'Which Vue component library?', options: ['C', 'D'], when: { fw: [1] } }
    const scriptFor = () => scripted((_req, n) => (n === 1 ? ask(FRAMEWORK, REACT_UI, VUE_UI) : 'done'))

    it('shows the suggestion first, refuses an answer to a skipped question, and tells the model only what applies', async () => {
      const provider = scriptFor()
      const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true })]))
      // The suggestion (Vue) is shown first, so option 0 is Vue. The React library question then does not apply.
      const { requestApproval, seen } = answering([{ action: 'answer', answers: [{ id: 'fw', option: 0 }, { id: 'react-ui', option: 0 }] }, { action: 'answer', answers: [{ id: 'fw', option: 0 }, { id: 'vue-ui', option: 1 }] }], r)
      await executeRun({ run: r, host: host(provider, { requestApproval }).h, signal: signal() })
      expect((seen[0]?.questions as { options: string[] }[])[0]?.options).toEqual(['Vue', 'React'])
      expect(seen).toHaveLength(2) // the first answer was refused and the gate stayed open
      const prompt = provider.requests[1]?.prompt ?? ''
      expect(prompt).toContain('Which framework?\n   Answer: Vue (your recommendation)')
      expect(prompt).toContain('Which Vue component library?\n   Answer: D')
      expect(prompt).not.toContain('Which React component library?\n   Answer:')
    })

    it('takes only the applicable suggestions when nobody is there', async () => {
      const provider = scriptFor()
      const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true })]))
      r.trigger = 'schedule'
      const { h, events } = host(provider)
      await executeRun({ run: r, host: h, signal: signal() })
      const answered = events.find((e): e is Extract<EngineEvent, { type: 'questions.answered' }> => e.type === 'questions.answered')
      expect(answered?.auto).toBe(true)
      expect(answered?.answers.map((a) => a.answer)).toEqual(['Vue', 'C'])
    })
  })

  it('waits for the person when nobody is there but the step says to wait', async () => {
    const provider = scripted((_req, n) => (n === 1 ? ask(QUESTION) : 'done'))
    const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true, whenNobodyAnswers: 'wait' })]))
    r.trigger = 'ci'
    const { requestApproval, seen } = answering([{ action: 'answer', answers: [{ id: 'where', option: 0 }] }], r)
    await executeRun({ run: r, host: host(provider, { requestApproval }).h, signal: signal() })
    expect(seen).toHaveLength(1)
    expect(r.status).toBe('succeeded')
  })

  it('moves on after the round limit instead of asking forever', async () => {
    const provider = scripted(() => ask(QUESTION))
    const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true })]))
    r.trigger = 'schedule'
    await executeRun({ run: r, host: host(provider).h, signal: signal() })
    expect(r.status).toBe('succeeded')
    expect(provider.requests).toHaveLength(MAX_QUESTION_ROUNDS + 1)
    expect(r.stepRuns[0]?.questionRounds).toBe(MAX_QUESTION_ROUNDS)
  })

  it('does not let the autonomy policy answer for the person', async () => {
    const provider = scripted((_req, n) => (n === 1 ? ask(QUESTION) : 'done'))
    const r = run(factory([step({ id: 'grill', prompt: 'p', askQuestions: true })]))
    const { requestApproval, seen } = answering([{ action: 'answer', answers: [{ id: 'where', option: 0 }] }], r)
    const { h, events } = host(provider, { requestApproval })
    await executeRun({ run: r, host: h, signal: signal() })
    expect(seen).toHaveLength(1)
    expect(events.some((e) => e.type === 'policy.decision')).toBe(false)
  })
})

describe('QuestionAnswersSchema', () => {
  it('bounds what the UI sends', () => {
    expect(QuestionAnswersSchema.safeParse([{ id: 'a', option: 0 }]).success).toBe(true)
    expect(QuestionAnswersSchema.safeParse([]).success).toBe(false)
    expect(QuestionAnswersSchema.safeParse([{ id: 'a', option: -1 }]).success).toBe(false)
    expect(QuestionAnswersSchema.safeParse([{ id: 'a', other: 'x'.repeat(5000) }]).success).toBe(false)
    expect(QuestionAnswersSchema.safeParse([{ option: 1 }]).success).toBe(false)
  })
})
