import { describe, expect, it } from 'vitest'
import { MAX_CONDITIONS, MAX_OPTIONS, MAX_QUESTIONS, applicableQuestions, completeAnswers, formatAnswers, nextQuestionIndex, parseQuestions, recommendedAnswers, resolveAnswers, stripQuestions, type StepQuestion } from '../src/shared/questions'

const block = (json: unknown, info = 'questions'): string => `\`\`\`${info}\n${typeof json === 'string' ? json : JSON.stringify(json)}\n\`\`\``

describe('parseQuestions', () => {
  it('reads a well-formed block and puts the suggested option first', () => {
    const text = `Settled so far: nothing.\n\n${block([{ id: 'a', question: 'Where?', options: ['Here', 'There', 'Elsewhere'], recommended: 1 }])}`
    expect(parseQuestions(text)).toEqual([{ id: 'a', question: 'Where?', options: ['There', 'Here', 'Elsewhere'], recommended: 0 }])
  })

  it('keeps the suggestion pointing at the right option when others repeat or are dropped', () => {
    const q = parseQuestions(block([{ id: 'a', question: 'A?', options: ['x', '', 'x', 'y', 'z'], recommended: 4 }]))
    expect(q[0]).toMatchObject({ options: ['z', 'x', 'y'], recommended: 0 })
    // A suggestion that points at a repeat means the first copy.
    expect(parseQuestions(block([{ id: 'a', question: 'A?', options: ['x', 'y', 'y'], recommended: 2 }]))[0]).toMatchObject({ options: ['y', 'x'], recommended: 0 })
    // No usable suggestion: the order stays and nothing is marked.
    expect(parseQuestions(block([{ id: 'a', question: 'A?', options: ['x', '', 'y'], recommended: 1 }]))[0]).toEqual({ id: 'a', question: 'A?', options: ['x', 'y'] })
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

describe('conditional questions', () => {
  const framework = { id: 'fw', question: 'Which framework?', options: ['React', 'Vue'], recommended: 0 }
  const reactUi = { id: 'react-ui', question: 'Which React component library?', options: ['A', 'B'], when: { fw: [0] } }
  const vueUi = { id: 'vue-ui', question: 'Which Vue component library?', options: ['C', 'D'], when: { fw: [1] } }
  const parsed = (...q: unknown[]): StepQuestion[] => parseQuestions(block(q))

  it('reads when as conditions on earlier questions', () => {
    const q = parsed(framework, reactUi, vueUi)
    expect(q[1]?.when).toEqual([{ id: 'fw', options: [0] }])
    expect(q[2]?.when).toEqual([{ id: 'fw', options: [1] }])
    expect(q[0]?.when).toBeUndefined()
  })

  it('follows the options when the referenced question was reordered', () => {
    // The suggestion (Vue, index 1 as written) moves to the front, so "Vue" is now option 0 and "React" option 1.
    const q = parsed({ ...framework, recommended: 1 }, reactUi, vueUi)
    expect(q[0]?.options).toEqual(['Vue', 'React'])
    expect(q[1]?.when).toEqual([{ id: 'fw', options: [1] }])
    expect(q[2]?.when).toEqual([{ id: 'fw', options: [0] }])
  })

  it('drops a condition that does not hold up, so the question always applies', () => {
    const q = parsed(
      { ...framework, when: { fw: [0] } }, // the first question cannot depend on anything
      { id: 'future', question: 'Later?', options: ['a', 'b'], when: { after: [0] } }, // a question that comes later
      { id: 'after', question: 'After?', options: ['a', 'b'], when: { nobody: [0] } }, // an id nobody wrote
      { id: 'range', question: 'Range?', options: ['a', 'b'], when: { fw: [7, -1, 0.5, 'x'] } }, // no valid index
      { id: 'shape', question: 'Shape?', options: ['a', 'b'], when: [0] }
    )
    expect(q.map((x) => x.when)).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  it('keeps only the valid indexes and a few conditions', () => {
    const many = Array.from({ length: MAX_CONDITIONS + 2 }, (_, i) => ({ id: `p${i}`, question: `P${i}?`, options: ['a', 'b', 'c'] }))
    const when = Object.fromEntries(many.map((m) => [m.id, [2, 2, 9]]))
    const q = parsed(...many, { id: 'last', question: 'Last?', options: ['a', 'b'], when })
    expect(q[q.length - 1]?.when).toHaveLength(MAX_CONDITIONS)
    expect(q[q.length - 1]?.when?.[0]).toEqual({ id: 'p0', options: [2] })
  })

  it('skips a question when an earlier answer rules it out, and chains', () => {
    const q = parsed(framework, reactUi, { id: 'react-theme', question: 'Theme?', options: ['light', 'dark'], when: { 'react-ui': [0] } }, vueUi)
    expect(applicableQuestions(q, [{ id: 'fw', option: 0 }, { id: 'react-ui', option: 0 }]).map((x) => x.id)).toEqual(['fw', 'react-ui', 'react-theme'])
    expect(applicableQuestions(q, [{ id: 'fw', option: 0 }, { id: 'react-ui', option: 1 }]).map((x) => x.id)).toEqual(['fw', 'react-ui'])
    expect(applicableQuestions(q, [{ id: 'fw', option: 1 }, { id: 'react-ui', option: 0 }]).map((x) => x.id)).toEqual(['fw', 'vue-ui']) // a stale answer to a skipped question changes nothing
  })

  it('asks when in doubt: own words and unanswered questions keep dependent ones', () => {
    const q = parsed(framework, reactUi, vueUi)
    expect(applicableQuestions(q, [{ id: 'fw', other: 'Svelte' }]).map((x) => x.id)).toEqual(['fw', 'react-ui', 'vue-ui'])
    expect(applicableQuestions(q, []).map((x) => x.id)).toEqual(['fw', 'react-ui', 'vue-ui'])
  })

  it('suggested answers follow the suggestions through the conditions', () => {
    const q = parsed({ ...framework, recommended: 1 }, reactUi, vueUi)
    expect(recommendedAnswers(q)).toEqual([{ id: 'fw', option: 0 }, { id: 'vue-ui', option: 0 }])
  })

  it('resolves only the questions that apply, and refuses an answer to one that does not', () => {
    const q = parsed(framework, reactUi, vueUi)
    const ok = resolveAnswers(q, [{ id: 'fw', option: 1 }, { id: 'vue-ui', option: 1 }])
    expect(ok).toEqual({
      ok: true,
      answered: [
        { question: 'Which framework?', answer: 'Vue', recommended: false, other: false },
        { question: 'Which Vue component library?', answer: 'D', recommended: false, other: false }
      ]
    })
    expect(resolveAnswers(q, [{ id: 'fw', option: 1 }, { id: 'react-ui', option: 0 }, { id: 'vue-ui', option: 0 }])).toEqual({ ok: false, error: 'An answer is for a question that does not apply.' })
    expect(resolveAnswers(q, [{ id: 'fw', option: 1 }]).ok).toBe(false) // the one that applies is missing
  })

  it('completes the picks for the screen: suggestions for the unvisited, nothing for what is skipped', () => {
    const q = parsed({ ...framework, recommended: 1 }, reactUi, vueUi)
    expect(completeAnswers(q, [])).toEqual([{ id: 'fw', option: 0 }, { id: 'vue-ui', option: 0 }])
    expect(completeAnswers(q, [{ id: 'fw', option: 1 }, { id: 'react-ui', option: 1 }])).toEqual([{ id: 'fw', option: 1 }, { id: 'react-ui', option: 1 }])
  })

  it('finds the next and the previous question that applies', () => {
    const q = parsed(framework, reactUi, vueUi, { id: 'tests', question: 'Tests?', options: ['yes', 'no'] })
    const react = [{ id: 'fw', option: 0 }]
    expect(nextQuestionIndex(q, react, 0)).toBe(1)
    expect(nextQuestionIndex(q, react, 1)).toBe(3) // Vue's question is skipped
    expect(nextQuestionIndex(q, react, 3)).toBe(-1)
    expect(nextQuestionIndex(q, react, 3, -1)).toBe(1)
    expect(nextQuestionIndex(q, react, 0, -1)).toBe(-1)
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
