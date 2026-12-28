import { describe, expect, it } from 'vitest'
import { asksForChoice, markOpenedLinks } from './request-kind.js'

describe('asksForChoice', () => {
  it('is false for the yes/no kinds and true for a question, a plan and a form', () => {
    expect(asksForChoice({ kind: 'tool' })).toBe(false)
    expect(asksForChoice({ kind: 'edit' })).toBe(false)
    expect(asksForChoice({ kind: 'question' })).toBe(true)
    expect(asksForChoice({ kind: 'plan' })).toBe(true)
    expect(asksForChoice({ kind: 'form' })).toBe(true)
  })

  it('is true for a link until the user has opened it', () => {
    const links = [{ id: 'a', kind: 'link' as const }, { id: 'b', kind: 'link' as const }]
    expect(markOpenedLinks(links, new Set(['b'])).map(asksForChoice)).toEqual([true, false])
  })
})
