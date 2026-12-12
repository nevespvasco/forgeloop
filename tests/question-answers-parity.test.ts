import { describe, expect, it } from 'vitest'
import { QuestionAnswersSchema } from '../src/shared/domain'
import { parseQuestionAnswers } from '../src/shared/questions'

// The bridge contract (Zod) and the zod-free parser the run manager uses must accept and refuse the same answers.
const item = (patch: Record<string, unknown> = {}) => ({ id: 'q1', option: 0, ...patch })
const cases: Array<[string, unknown]> = [
  ['one valid answer', [item()]],
  ['an answer with only text', [{ id: 'q1', other: 'x' }]],
  ['an empty id', [item({ id: '' })]],
  ['an id of 60', [item({ id: 'a'.repeat(60) })]],
  ['an id of 61', [item({ id: 'a'.repeat(61) })]],
  ['option -1', [item({ option: -1 })]],
  ['option 5', [item({ option: 5 })]],
  ['option 6', [item({ option: 6 })]],
  ['option 1.5', [item({ option: 1.5 })]],
  ['option NaN', [item({ option: NaN })]],
  ['option as text', [item({ option: '1' })]],
  ['other of 2000', [item({ other: 'x'.repeat(2000) })]],
  ['other of 2001', [item({ other: 'x'.repeat(2001) })]],
  ['other not text', [item({ other: 3 })]],
  ['not an array', { id: 'q1' }],
  ['null', null],
  ['an empty array', []],
  ['10 items', Array.from({ length: 10 }, (_v, i) => item({ id: `q${i}` }))],
  ['11 items', Array.from({ length: 11 }, (_v, i) => item({ id: `q${i}` }))],
  ['a non-object item', ['q1']],
  ['an extra key', [item({ extra: true })]]
]

describe('question answers: the parser and the schema agree', () => {
  it.each(cases)('%s', (_name, value) => {
    const schema = QuestionAnswersSchema.safeParse(value)
    const parsed = parseQuestionAnswers(value)
    expect(parsed !== undefined).toBe(schema.success)
    if (schema.success) expect(parsed).toEqual(schema.data)
  })
})
