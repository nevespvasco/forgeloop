import { describe, expect, it } from 'vitest'
import { criteriaFindings, extractCriteria } from '@shared/task-criteria'

const note = `---\nid: MR-017\n---\n## Problema\nUm pai.\n\n## Critérios de aceitação\n- Um filme que já está no Jellyfin aparece marcado.\n- Numa série com a temporada 1 no Jellyfin, só dá para pedir as outras.\n  Também no picker.\n- [ ] Testes unitários com um cliente falso.\n\n## Notas\n- Falta a chave.\n`
const block = (criteria: unknown) => '```verification\n' + JSON.stringify({ category: 'acceptance', verdict: 'pass', findings: [], criteria }) + '\n```'

describe('task criteria', () => {
  it('reads the list under the criteria heading and stops at the next heading', () => {
    expect(extractCriteria(note)).toEqual([
      'Um filme que já está no Jellyfin aparece marcado.',
      'Numa série com a temporada 1 no Jellyfin, só dá para pedir as outras. Também no picker.',
      'Testes unitários com um cliente falso.'
    ])
  })
  it('reads english, numbered and bold headings, and finds nothing without one', () => {
    expect(extractCriteria('**Acceptance criteria**\n1. a\n2) b\n')).toEqual(['a', 'b'])
    expect(extractCriteria('## Notes\n- a')).toEqual([])
  })
  it('caps the list and removes control characters', () => {
    const many = '## Acceptance criteria\n' + Array.from({ length: 50 }, (_, i) => `- item ${i}\u0007`).join('\n')
    const list = extractCriteria(many)
    expect(list).toHaveLength(20)
    expect(list[0]).toBe('item 0')
  })

  const criteria = ['one', 'two']
  it('has no finding when every criterion is met with evidence', () => {
    expect(criteriaFindings(block([{ n: 1, status: 'met', evidence: 'a.ts' }, { n: 2, status: 'met', evidence: 'a.test.ts' }]), criteria)).toEqual([])
  })
  it('makes a partial, an unmet, a missing answer and a met without evidence into findings, with the task’s own words', () => {
    const out = criteriaFindings(block([{ n: 1, status: 'partial', evidence: 'x' }, { n: 2, status: 'met' }]), criteria)
    expect(out).toEqual(['Criterion 1 is only partly done: one', 'Criterion 2 is marked done without a file or a test that shows it: two'])
    expect(criteriaFindings(block([{ n: 2, status: 'unmet' }]), criteria)).toEqual(['The review did not answer criterion 1: one', 'Criterion 2 is not done: two'])
  })
  it('asks nothing when the task has no criteria, and treats a missing list as unanswered', () => {
    expect(criteriaFindings('no block', [])).toEqual([])
    expect(criteriaFindings('no block', ['one'])).toEqual(['The review did not answer criterion 1: one'])
  })
})
