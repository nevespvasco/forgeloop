import { describe, expect, it } from 'vitest'
import { MAX_OPTIONS, MAX_QUESTIONS, formatAnswers, parseQuestions, recommendedAnswers, resolveAnswers, stripQuestions } from '../src/shared/questions'

const block = (json: unknown, info = 'questions'): string => `\`\`\`${info}\n${typeof json === 'string' ? json : JSON.stringify(json)}\n\`\`\``

describe('parseQuestions', () => {
  it('reads a well-formed block with the suggested option', () => {
    const text = `Settled so far: nothing.\n\n${block([{ id: 'a', question: 'Where?', options: ['Here', 'There'], recommended: 1 }])}`
    expect(parseQuestions(text)).toEqual([{ id: 'a', question: 'Where?', options: ['Here', 'There'], recommended: 1 }])
  })

  it('uses the last well-formed block and skips broken JSON', () => {
    const first = block([{ id: 'old', question: 'Old?', options: ['x', 'y'] }])
    const broken = block('[{ nope')
    expect(parseQuestions(`${first}\n${broken}`).map((q) => q.id)).toEqual(['old'])
    const second = block([{ id: 'new', question: 'New?', options: ['x', 'y'] }])
    expect(parseQuestions(`${first}\n${second}`).map((q) => q.id)).toEqual(['new'])
  })

  it('accepts an object with a questions list', () => {
    expect(parseQuestions(block({ questions: [{ question: 'Q?', options: ['a', 'b'] }] }))).toEqual([{ id: 'q1', question: 'Q?', options: ['a', 'b'] }])
  })

  it('returns nothing when there is no block, or the block is not a questions block', () => {
    expect(parseQuestions('No questions here.')).toEqual([])
    expect(parseQuestions(block([{ question: 'Q?', options: ['a', 'b'] }], 'json'))).toEqual([])
  })

  it('treats the block as hostile: drops bad entries, caps sizes, removes control characters', () => {
    const many = Array.from({ length: MAX_QUESTIONS + 5 }, (_, i) => ({ id: `q${i}`, question: `Question ${i}`, options: ['a', 'b'] }))
    expect(parseQuestions(block(many))).toHaveLength(MAX_QUESTIONS)

    const parsed = parseQuestions(
      block([
        { id: 'one', question: 'Only one option', options: ['solo'] },
        { id: 'two', question: 'Not options', options: 'nope' },
        { id: 'three', question: 'x'.repeat(5000), options: Array.from({ length: 20 }, (_, i) => `opt ${i}`.padEnd(400, '.')), recommended: 99 },
        { id: 'four', question: 'Bad\u0000 control\u0007s', options: ['a\nb', 'a b', 'c'] },
        'text',
        null
      ])
    )
    expect(parsed.map((q) => q.id)).toEqual(['three', 'four'])
    expect(parsed[0]?.question).toHaveLength(1000)
    expect(parsed[0]?.options).toHaveLength(MAX_OPTIONS)
    expect(parsed[0]?.options.every((o) => o.length <= 300)).toBe(true)
    expect(parsed[0]?.recommended).toBeUndefined()
    expect(parsed[1]?.question).toBe('Bad controls')
    expect(parsed[1]?.options).toEqual(['a b', 'c']) // the repeated option collapses
  })

  it('gives repeated or missing ids a fresh one', () => {
    const q = parseQuestions(block([{ id: 'a', question: 'A?', options: ['1', '2'] }, { id: 'a', question: 'B?', options: ['1', '2'] }, { question: 'C?', options: ['1', '2'] }]))
    expect(new Set(q.map((x) => x.id)).size).toBe(3)
  })
})

describe('stripQuestions', () => {
  it('removes the block and keeps the text around it', () => {
    const text = `Settled so far\n\n- a\n\n${block([{ question: 'Q?', options: ['a', 'b'] }])}\n\nThanks.`
    expect(stripQuestions(text)).toBe('Settled so far\n\n- a\n\nThanks.')
    expect(stripQuestions('plain')).toBe('plain')
  })
})

describe('resolveAnswers', () => {
  const questions = [
    { id: 'a', question: 'A?', options: ['one', 'two'], recommended: 1 },
    { id: 'b', question: 'B?', options: ['x', 'y'] }
  ]

  it('takes the option text from the stored questions, and marks suggestions and own words', () => {
    const result = resolveAnswers(questions, [{ id: 'a', option: 1 }, { id: 'b', other: '  my own  ' }])
    expect(result).toEqual({
      ok: true,
      answered: [
        { question: 'A?', answer: 'two', recommended: true, other: false },
        { question: 'B?', answer: 'my own', recommended: false, other: true }
      ]
    })
  })

  it('refuses answers that do not fit', () => {
    expect(resolveAnswers(questions, [{ id: 'a', option: 1 }]).ok).toBe(false) // one missing
    expect(resolveAnswers(questions, [{ id: 'a', option: 1 }, { id: 'zzz', option: 0 }]).ok).toBe(false) // unknown id
    expect(resolveAnswers(questions, [{ id: 'a', option: 1 }, { id: 'a', option: 0 }, { id: 'b', option: 0 }]).ok).toBe(false) // twice
    expect(resolveAnswers(questions, [{ id: 'a', option: 2 }, { id: 'b', option: 0 }]).ok).toBe(false) // out of range
    expect(resolveAnswers(questions, [{ id: 'a', option: 0 }, { id: 'b', other: '   ' }]).ok).toBe(false) // empty own words
    expect(resolveAnswers(questions, [{ id: 'a' }, { id: 'b', option: 0 }]).ok).toBe(false) // nothing chosen
  })

  it('suggested answers pick the recommendation, else the first option', () => {
    expect(recommendedAnswers(questions)).toEqual([{ id: 'a', option: 1 }, { id: 'b', option: 0 }])
  })

  it('writes the answers as numbered pairs', () => {
    const result = resolveAnswers(questions, [{ id: 'a', option: 1 }, { id: 'b', other: 'mine' }])
    if (!result.ok) throw new Error('expected ok')
    expect(formatAnswers(result.answered)).toBe('1. A?\n   Answer: two (your recommendation)\n2. B?\n   Answer: mine (the person’s own words)')
  })
})
