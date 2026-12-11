import { useEffect, useRef, useState } from 'react'
import { DecisionCardView } from '@nevespvasco/dark-ui-kit'
import type { StepRun } from '@shared/domain'
import { completeAnswers, nextQuestionIndex, recommendedOption, stripQuestions, type QuestionAnswer } from '@shared/questions'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Markdown } from '@/components/Markdown'
import { errorMessage } from '@/lib/errors'
import { confirm } from '@/state/confirm'

interface Props {
  runId: string
  step: StepRun
}

type Busy = 'answer' | 'approve' | 'stop'

/** What was picked for one question: an option, or the person's own words (`other`). */
type Pick = { option: number } | { other: string }

/** The picks as answers, for the helpers that decide which questions apply. */
const toPicks = (all: Record<string, Pick>): QuestionAnswer[] =>
  Object.entries(all).map(([id, pick]) => ('other' in pick ? { id, other: pick.other } : { id, option: pick.option }))

/**
 * A model step paused to ask questions (ADR-0061). One question at a time: each has the model's suggested options, the
 * recommended one marked, and a last choice to write an answer of your own. Choosing moves on to the next question, and
 * the answers to the last one go straight back to the model, which asks more or finishes. The question text and the options
 * are the model's own words, so they are shown as plain text.
 */
export function QuestionsPanel({ runId, step }: Props) {
  const questions = step.questions ?? []
  const [index, setIndex] = useState(0)
  const [picks, setPicks] = useState<Record<string, Pick>>({})
  const [busy, setBusy] = useState<Busy>()
  const [error, setError] = useState<string>()
  const headingRef = useRef<HTMLHeadingElement>(null)

  const question = questions[Math.min(index, Math.max(0, questions.length - 1))]
  // Questions that do not apply to the answers given so far are skipped; an unvisited one counts with its suggestion.
  const current = toPicks(picks)
  const applicableIds = new Set(completeAnswers(questions, current).map((a) => a.id))
  const applicable = questions.filter((q) => applicableIds.has(q.id))
  const total = applicable.length
  const position = Math.max(0, applicable.findIndex((q) => q.id === question?.id)) + 1
  const settled = stripQuestions(step.output).trim()
  const round = (step.questionRounds ?? 0) + 1

  // Each question takes focus when it appears, so a screen reader starts reading it.
  useEffect(() => {
    headingRef.current?.focus()
  }, [index, question?.id])

  if (!question) return null

  const toAnswers = (all: Record<string, Pick>): QuestionAnswer[] => completeAnswers(questions, toPicks(all))

  const send = async (answers: QuestionAnswer[]): Promise<void> => {
    setBusy('answer')
    setError(undefined)
    try {
      await api.runs.resolveApproval(runId, step.path, { action: 'answer', answers })
    } catch (e) {
      setError(errorMessage(e))
      setBusy(undefined)
    }
  }

  /** Records the answer to this question, then shows the next one, or sends everything after the last. */
  const choose = (pick: Pick): void => {
    const next = { ...picks, [question.id]: pick }
    setPicks(next)
    const nextIndex = nextQuestionIndex(questions, toPicks(next), index)
    if (nextIndex >= 0) setIndex(nextIndex)
    else void send(toAnswers(next))
  }

  const useSuggestedForRest = (): void => {
    const next: Record<string, Pick> = { ...picks }
    questions.forEach((q, i) => {
      if (i >= index) next[q.id] = { option: recommendedOption(q) }
    })
    setPicks(next)
    void send(toAnswers(next))
  }

  const approveWithoutAnswering = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Go on without answering?',
      message: 'The model’s questions stay unanswered and the step continues with what it wrote. To give your answers, close this and answer them instead.',
      confirmLabel: 'Go on anyway'
    })
    if (!ok) return
    setBusy('approve')
    try {
      await api.runs.resolveApproval(runId, step.path, { action: 'approve' })
    } catch (e) {
      setError(errorMessage(e))
      setBusy(undefined)
    }
  }

  const stopRun = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Stop the run?',
      message: 'This stops the run. You can resume it later.',
      confirmLabel: 'Stop run',
      danger: true
    })
    if (!ok) return
    setBusy('stop')
    try {
      await api.runs.resolveApproval(runId, step.path, { action: 'reject' })
    } catch (e) {
      setError(errorMessage(e))
      setBusy(undefined)
    }
  }

  const locked = busy !== undefined
  const previous = nextQuestionIndex(questions, current, index, -1)

  return (
    <section className="approval questions" aria-label="Questions from the model">
      <div className="approval__head">
        <Icon name="help" size={16} />
        <strong>{step.providerName ?? 'The model'} has questions</strong>
        <span className="muted">
          The step is paused. Pick an answer to go to the next question{round > 1 ? ` · round ${round}` : ''}.
        </span>
      </div>

      {settled ? (
        <details className="questions__settled">
          <summary>What is settled so far</summary>
          <div className="approval__rendered" role="region" aria-label="What is settled so far">
            <Markdown source={settled} />
          </div>
        </details>
      ) : null}

      <DecisionCardView
        className="questions__card"
        decision={{
          id: question.id,
          question: question.question,
          options: question.options.map((label, i) => ({ id: String(i), label, recommended: question.recommended === i }))
        }}
        index={position - 1}
        total={total}
        badgeLabel={round > 1 ? `Round ${round}` : 'Needs you'}
        recommendedLabel="Suggested"
        otherLabel="Write your own answer…"
        laterLabel=""
        disabled={locked}
        onAnswer={(answer) => choose(answer.kind === 'option' ? { option: Number(answer.option.id) } : { other: answer.text.trim() })}
        onPrev={previous >= 0 ? () => setIndex(previous) : undefined}
      />

      {error ? (
        <div className="callout callout--error" role="alert">
          <Icon name="errorCircle" size={16} />
          <div className="callout__body">{error}</div>
        </div>
      ) : null}

      <div className="approval__actions">
        <Button variant="danger" icon="x" loading={busy === 'stop'} disabled={locked && busy !== 'stop'} onClick={() => void stopRun()}>
          Stop run
        </Button>
        <span className="spacer" />
        <button type="button" className="link-button" disabled={locked} onClick={() => void approveWithoutAnswering()}>
          Go on without answering
        </button>
        {previous >= 0 ? (
          <Button variant="secondary" icon="chevronLeft" disabled={locked} onClick={() => setIndex(previous)}>
            Back
          </Button>
        ) : null}
        <Button variant="primary" icon="sparkles" disabled={locked} loading={busy === 'answer'} onClick={useSuggestedForRest}>
          {previous < 0 ? 'Use all suggested answers' : 'Use suggested for the rest'}
        </Button>
      </div>
    </section>
  )
}
