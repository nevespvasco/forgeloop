import { useEffect, useRef, useState } from 'react'
import { DecisionCardView, Disclosure } from 'aifactory-ui'
import type { StepRun } from '@shared/domain'
import { completeAnswers, nextQuestionIndex, recommendedOption, stripQuestions, type QuestionAnswer } from '@shared/questions'
import { Button } from '@/components/Button'
import { Markdown } from '@/components/Markdown'
import { confirm } from '@/state/confirm'
import { Gate } from './Gate'
import { useGateAnswer } from './gateAnswer'
import { StopRunButton } from './StopRunButton'

interface Props {
  runId: string
  step: StepRun
}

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
  const { busy, error, send } = useGateAnswer<'answer' | 'approve' | 'stop'>(runId, step.path)
  const cardRef = useRef<HTMLDivElement>(null)
  const shown = useRef(index)

  const question = questions[Math.min(index, Math.max(0, questions.length - 1))]
  // Questions that do not apply to the answers given so far are skipped; an unvisited one counts with its suggestion.
  const current = toPicks(picks)
  const applicableIds = new Set(completeAnswers(questions, current).map((a) => a.id))
  const applicable = questions.filter((q) => applicableIds.has(q.id))
  const total = applicable.length
  const position = Math.max(0, applicable.findIndex((q) => q.id === question?.id)) + 1
  const settled = stripQuestions(step.output).trim()
  const round = (step.questionRounds ?? 0) + 1

  // The next question takes the focus the answered one had. Not on first show: several panels can be open on one page.
  useEffect(() => {
    if (shown.current === index) return
    shown.current = index
    cardRef.current?.focus()
  }, [index])

  if (!question) return null

  const toAnswers = (all: Record<string, Pick>): QuestionAnswer[] => completeAnswers(questions, toPicks(all))

  const answer = (all: Record<string, Pick>): Promise<void> => send('answer', { action: 'answer', answers: toAnswers(all) })

  /** Records the answer to this question, then shows the next one, or sends everything after the last. */
  const choose = (pick: Pick): void => {
    const next = { ...picks, [question.id]: pick }
    setPicks(next)
    const nextIndex = nextQuestionIndex(questions, toPicks(next), index)
    if (nextIndex >= 0) setIndex(nextIndex)
    else void answer(next)
  }

  const useSuggestedForRest = (): void => {
    const next: Record<string, Pick> = { ...picks }
    questions.forEach((q, i) => {
      if (i >= index) next[q.id] = { option: recommendedOption(q) }
    })
    setPicks(next)
    void answer(next)
  }

  const approveWithoutAnswering = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Go on without answering?',
      message: 'The model’s questions stay unanswered and the step continues with what it wrote. To give your answers, close this and answer them instead.',
      confirmLabel: 'Go on anyway'
    })
    if (ok) await send('approve', { action: 'approve' })
  }

  const locked = busy !== undefined
  const previous = nextQuestionIndex(questions, current, index, -1)

  return (
    <Gate
      label="Questions from the model"
      icon="help"
      title={total > 1 ? `A few questions before it goes on (${position} of ${total})` : 'A question before it goes on'}
      note={round > 1 ? `Round ${round}: your last answers led to these.` : 'The step waits for your answers.'}
      busy={locked}
      error={error}
      actions={
        <>
          <StopRunButton askReason loading={busy === 'stop'} disabled={locked && busy !== 'stop'} onStop={(reason) => send('stop', { action: 'reject', ...(reason ? { reason } : {}) })} />
          <span className="spacer" />
          <Button variant="ghost" loading={busy === 'approve'} disabled={locked && busy !== 'approve'} onClick={() => void approveWithoutAnswering()}>
            Go on without answering
          </Button>
          <Button loading={busy === 'answer'} disabled={locked && busy !== 'answer'} onClick={useSuggestedForRest}>
            {previous < 0 ? 'Use all suggested answers' : 'Use suggested for the rest'}
          </Button>
        </>
      }
    >
      {settled ? (
        <Disclosure summary="What is settled so far">
          <div className="approval__rendered" role="region" tabIndex={0} aria-label="What is settled so far">
            <Markdown source={settled} />
          </div>
        </Disclosure>
      ) : null}
      <div ref={cardRef} tabIndex={-1} className="questions" aria-label={question.question} role="group">
        <DecisionCardView
          className="questions__card"
          decision={{
            id: question.id,
            question: question.question,
            options: question.options.map((label, i) => ({ id: String(i), label, recommended: question.recommended === i }))
          }}
          index={position - 1}
          total={total}
          badgeLabel=""
          recommendedLabel="Suggested"
          otherLabel="Write your own answer…"
          laterLabel=""
          disabled={locked}
          onAnswer={(a) => choose(a.kind === 'option' ? { option: Number(a.option.id) } : { other: a.text.trim() })}
          onPrev={previous >= 0 ? () => setIndex(previous) : undefined}
        />
      </div>
    </Gate>
  )
}
