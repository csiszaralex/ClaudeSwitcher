import type { FormField } from '@claudeswitcher/core'
import { parsedForm } from '@claudeswitcher/core/testing'
import { describe, expect, it } from 'vitest'
import { draftChoices, draftText, filledForm, initialDraft, toggleChoice, type FormDraft } from './form-draft.js'

const FIELDS = parsedForm().fields ?? []
const draftOf = (values: Record<string, string | boolean | string[]>): FormDraft => new Map([...initialDraft(FIELDS), ...Object.entries(values)])
const base = { key: 'x', title: 'X', required: false }

describe('initialDraft', () => {
  it("opens with the server's defaults, and leaves the rest empty", () => {
    expect(Object.fromEntries(initialDraft(FIELDS))).toEqual({
      name: '',
      email: '',
      budget: '1000',
      start: '',
      platform: '',
      days: [],
      live: false,
    })
  })

  it('takes only a default that is one of the options', () => {
    const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]
    const start = (field: FormField): unknown => initialDraft([field]).get('x')
    expect(start({ ...base, type: 'choice', options, initial: 'b' })).toBe('b')
    expect(start({ ...base, type: 'choice', options, initial: 'z' })).toBe('')
    expect(start({ ...base, type: 'choices', options, initial: ['z', 'b', 'a'] })).toEqual(['a', 'b'])
  })
})

describe('toggleChoice', () => {
  it("switches one option and keeps the options' order", () => {
    const days = FIELDS.find((field) => field.type === 'choices')!
    const both = toggleChoice(toggleChoice(initialDraft(FIELDS), days, 'fri'), days, 'mon')
    expect(draftChoices(both, 'days')).toEqual(['mon', 'fri'])
    expect(draftChoices(toggleChoice(both, days, 'mon'), 'days')).toEqual(['fri'])
    expect(draftText(both, 'budget')).toBe('1000')
  })
})

describe('filledForm', () => {
  it('sends what is filled in, each in its type, and leaves the empty optional fields out', () => {
    const { content, problems } = filledForm(FIELDS, draftOf({ name: 'Spring', budget: ' 200 ', platform: 'g', days: ['wed'] }))
    expect(content).toEqual({ name: 'Spring', budget: 200, platform: 'g', days: ['wed'], live: false })
    expect(problems.size).toBe(0)
  })

  it('names every bad field at once, not only the first', () => {
    const { problems } = filledForm(FIELDS, draftOf({ name: 'ab', email: 'x', budget: '5', live: true }))
    expect(Object.fromEntries(problems)).toEqual({
      name: 'Legalább 3 karakter kell.',
      email: 'Ez nem érvényes email-cím.',
      budget: 'Legalább 100 legyen.',
      platform: 'Kötelező kitölteni.',
    })
  })

  it('takes a decimal comma, and says what is no number', () => {
    const number: FormField = { ...base, type: 'number', integer: false }
    const fill = (text: string, field: FormField = number) => filledForm([field], new Map([['x', text]]))
    expect(fill('1,5').content).toEqual({ x: 1.5 })
    expect(fill('sok').problems.get('x')).toBe('Ide szám kell.')
    expect(fill('1.5', { ...number, integer: true }).problems.get('x')).toBe('Ide egész szám kell.')
  })

  it('checks the pattern, which the daemon does not', () => {
    const code: FormField = { ...base, type: 'text', pattern: '^\\d{6}$' }
    expect(filledForm([code], new Map([['x', '12345']])).problems.get('x')).toBe('Nem a kért formátumú.')
    expect(filledForm([code], new Map([['x', '123456']])).problems.size).toBe(0)
  })

  it('sends a point in time in UTC, from and to the local time of its control', () => {
    const at: FormField = { ...base, type: 'text', format: 'date-time', initial: '2027-01-31T10:30:00Z' }
    const opened = initialDraft([at])
    expect(draftText(opened, 'x')).toMatch(/^2027-0[12]-[03]\dT\d{2}:\d{2}$/)
    expect(filledForm([at], opened)).toEqual({ content: { x: '2027-01-31T10:30:00.000Z' }, problems: new Map() })
  })

  it('sends an empty list only where one is required and allowed', () => {
    const list = (extra: object): FormField => ({ ...base, type: 'choices', options: [{ value: 'a', label: 'A' }], ...extra })
    expect(filledForm([list({})], new Map()).content).toEqual({})
    expect(filledForm([list({ required: true })], new Map())).toEqual({ content: { x: [] }, problems: new Map() })
    expect(filledForm([list({ required: true, minItems: 1 })], new Map()).problems.get('x')).toBe('Kötelező kitölteni.')
  })
})
