import { useEffect, useRef, useState } from 'react'
import type { StepRun } from '@shared/domain'
import { MAX_OTHER_CHARS, completeAnswers, nextQuestionIndex, recommendedOption, stripQuestions, type QuestionAnswer } from '@shared/questions'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Markdown } from '@/components/Markdown'
import { errorMessage } from '@/lib/errors'
import { confirm } from '@/state/confirm'
import { TextArea } from '@/components/Fields'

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
  const [writing, setWriting] = useState(false)
  /** The option the arrow keys are on. A click or Enter chooses it; moving with the keys only marks it. */
  const [marked, setMarked] = useState<number | undefined>()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<Busy>()
  const [error, setError] = useState<string>()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const otherRef = useRef<HTMLTextAreaElement>(null)

  const question = questions[Math.min(index, Math.max(0, questions.length - 1))]
  // Questions that do not apply to the answers given so far are skipped; an unvisited one counts with its suggestion.
  const current = toPicks(picks)
  const applicableIds = new Set(completeAnswers(questions, current).map((a) => a.id))
  const applicable = questions.filter((q) => applicableIds.has(q.id))
  const total = applicable.length
  const position = Math.max(0, applicable.findIndex((q) => q.id === question?.id)) + 1
  const settled = stripQuestions(step.output).trim()
  const round = (step.questionRounds ?? 0) + 1

  // Each question starts with its saved pick (coming back with Back) or the suggestion, and focus moves to it for screen readers.
  useEffect(() => {
    if (!question) return
    const saved = picks[question.id]
    setWriting(saved !== undefined && 'other' in saved)
    setMarked(saved !== undefined && 'option' in saved ? saved.option : question.recommended)
    setDraft(saved !== undefined && 'other' in saved ? saved.other : '')
    headingRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, question?.id])

  // Choosing "Other" moves focus into the box so the person can type at once (set by hand, not with `autoFocus`).
  useEffect(() => {
    if (writing) otherRef.current?.focus()
  }, [writing, question?.id])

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

  const picked = picks[question.id]
  const selectedOption = writing ? -1 : (marked ?? (picked && 'option' in picked ? picked.option : -1))
  const locked = busy !== undefined
  const last = nextQuestionIndex(questions, current, index) < 0
  const previous = nextQuestionIndex(questions, current, index, -1)

  return (
    <section
      className="approval questions"
      aria-label="Questions from the model"
      onKeyDown={(e) => {
        const target = e.target as HTMLElement
        if (locked || target.tagName === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return
        // Enter chooses the option the arrow keys are on.
        if (e.key === 'Enter' && target.tagName === 'INPUT' && !writing && marked !== undefined) {
          e.preventDefault()
          choose({ option: marked })
          return
        }
        // 1 to 9 pick that option.
        const n = Number(e.key)
        if (Number.isInteger(n) && n >= 1 && n <= question.options.length) {
          e.preventDefault()
          choose({ option: n - 1 })
        }
      }}>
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

      <div className="questions__progress" role="status" aria-live="polite">
        Question {position} of {total}
        <span className="questions__dots" aria-hidden="true">
          {applicable.map((q, i) => (
            <span key={q.id} className={`questions__dot${i + 1 === position ? ' questions__dot--now' : i + 1 < position ? ' questions__dot--done' : ''}`} />
          ))}
        </span>
      </div>

      <h4 className="questions__text" tabIndex={-1} ref={headingRef}>
        {question.question}
      </h4>

      <div className="questions__options" role="radiogroup" aria-label={question.question}>
        {question.options.map((option, i) => (
          <label key={i} className={`questions__option${selectedOption === i ? ' questions__option--on' : ''}`}>
            <input
              type="radio"
              name={`${step.path}:${question.id}`}
              checked={selectedOption === i}
              disabled={locked}
              onChange={() => {
                setWriting(false)
                setMarked(i)
              }}
              // A click always chooses, even on the option that is already marked (the suggestion). The arrow keys also send a click, with no pointer, and only mark.
              onClick={(e) => {
                if (e.detail > 0) choose({ option: i })
              }}
            />
            <span className="questions__key" aria-hidden="true">{i + 1}</span>
            <span className="questions__label">{option}</span>
            {question.recommended === i ? <Badge tone="accent">Suggested</Badge> : null}
          </label>
        ))}
        <label className={`questions__option${writing ? ' questions__option--on' : ''}`}>
          <input
            type="radio"
            name={`${step.path}:${question.id}`}
            checked={writing}
            disabled={locked}
            onChange={() => setWriting(true)}
          />
          <span className="questions__key" aria-hidden="true"><Icon name="edit" size={12} /></span>
          <span className="questions__label">Other: write your own answer</span>
        </label>
        {writing ? (
          <div className="questions__other">
            <TextArea
              
              ref={otherRef}
              rows={3}
              maxLength={MAX_OTHER_CHARS}
              aria-label="Your own answer"
              placeholder="Write the answer you think is best"
              value={draft}
              disabled={locked}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && draft.trim()) {
                  e.preventDefault()
                  choose({ other: draft.trim() })
                }
              }}
            />
            <Button variant="primary" icon="check" disabled={locked || !draft.trim()} loading={busy === 'answer'} onClick={() => choose({ other: draft.trim() })}>
              {last ? 'Send answers' : 'Next question'}
            </Button>
          </div>
        ) : null}
      </div>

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
        <Button variant="primary" icon="sparkles" disabled={locked} loading={busy === 'answer' && !writing} onClick={useSuggestedForRest}>
          {previous < 0 ? 'Use all suggested answers' : 'Use suggested for the rest'}
        </Button>
      </div>
    </section>
  )
}
