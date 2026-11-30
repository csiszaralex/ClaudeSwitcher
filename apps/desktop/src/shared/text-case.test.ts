import { describe, expect, it } from 'vitest'
import { capitalized } from './text-case.js'

describe('capitalized', () => {
  it('starts a sentence with the phrase, accented letters included', () => {
    expect(capitalized('a terminálban')).toBe('A terminálban')
    expect(capitalized('in the terminal')).toBe('In the terminal')
    expect(capitalized('új')).toBe('Új')
    expect(capitalized('')).toBe('')
  })
})
