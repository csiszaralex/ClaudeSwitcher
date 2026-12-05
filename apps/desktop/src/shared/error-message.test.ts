import { describe, expect, it } from 'vitest'
import { errorMessage, jsonProblem } from './error-message.js'

describe('errorMessage', () => {
  it("takes an Error's message", () => {
    expect(errorMessage(new Error('a daemon nem válaszol'))).toBe('a daemon nem válaszol')
    expect(errorMessage(new TypeError('rossz típus'))).toBe('rossz típus')
  })

  it('turns anything else into a string', () => {
    expect(errorMessage('kész szöveg')).toBe('kész szöveg')
    expect(errorMessage(42)).toBe('42')
    expect(errorMessage(undefined)).toBe('undefined')
  })
})

describe('jsonProblem', () => {
  it('keeps the position of a JSON parse error and none of the text it quotes', () => {
    let error: unknown
    try {
      JSON.parse('{ "a": 1,\n "marker-7d1f": hunter2 }')
    } catch (caught) {
      error = caught
    }
    const problem = jsonProblem(error)
    expect(problem).toMatch(/^not valid JSON( \(line \d+, column \d+\))?$/)
    expect(problem).not.toContain('hunter2')
    expect(problem).not.toContain('marker-7d1f')
  })

  it('gives the plain words when the error names no position', () => {
    expect(jsonProblem(new Error('Unexpected token x'))).toBe('not valid JSON')
    expect(jsonProblem(new Error('Bad (line 3 column 9)'))).toBe('not valid JSON (line 3, column 9)')
  })
})
