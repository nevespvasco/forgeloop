import { describe, expect, it } from 'vitest'
import { filterByWords, LIST_FILTER_THRESHOLD, pinSelectedFirst } from '../src/renderer/src/lib/listFilter'

describe('filterByWords', () => {
  const items = ['Release notes', 'Pull request description', 'Notes to release', 'Bug triage']
  it('keeps everything for an empty query', () => {
    expect(filterByWords(items, '  ', (s) => s)).toEqual(items)
  })
  it('needs every word, in any order, ignoring case', () => {
    expect(filterByWords(items, 'RELEASE notes', (s) => s)).toEqual(['Release notes', 'Notes to release'])
  })
  it('puts items that start with the query first', () => {
    expect(filterByWords(items, 'notes', (s) => s)).toEqual(['Notes to release', 'Release notes'])
  })
  it('returns nothing when a word is missing', () => {
    expect(filterByWords(items, 'release zebra', (s) => s)).toEqual([])
  })
  it('does not change the list it was given', () => {
    const copy = [...items]
    filterByWords(items, 'notes', (s) => s)
    expect(items).toEqual(copy)
  })
})

describe('pinSelectedFirst', () => {
  it('moves selected items up and keeps each group in order', () => {
    expect(pinSelectedFirst([1, 2, 3, 4, 5], (n) => n % 2 === 0)).toEqual([2, 4, 1, 3, 5])
  })
  it('keeps the order when nothing is selected', () => {
    expect(pinSelectedFirst([3, 1, 2], () => false)).toEqual([3, 1, 2])
  })
})

it('shows a filter only for lists longer than a handful', () => {
  expect(LIST_FILTER_THRESHOLD).toBe(6)
})
