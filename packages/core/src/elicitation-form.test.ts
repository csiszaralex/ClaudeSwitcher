import { describe, expect, it } from 'vitest'
import {
  contentProblem,
  isFormField,
  matchesPattern,
  parseFormContent,
  parseFormFields,
  valueProblem,
  type FormField,
  type FormValue,
} from './elicitation-form.js'
import { parsedForm } from './testing.js'

/** The one field of a schema with this property, required or not. */
function field(property: Record<string, unknown>, required = false): FormField {
  const fields = parse(property, required)
  if (fields?.[0] === undefined) throw new Error('the field did not parse')
  return fields[0]
}

function parse(property: unknown, required = false): FormField[] | undefined {
  return parseFormFields({ type: 'object', properties: { x: property }, required: required ? ['x'] : [] })
}

describe('parseFormFields', () => {
  it('reads one field of every type, in order, with its limits and default', () => {
    expect(parsedForm().fields).toEqual([
      { key: 'name', title: 'Name', description: 'At least 3 letters', required: true, type: 'text', minLength: 3 },
      { key: 'email', title: 'Email', required: false, type: 'text', format: 'email' },
      { key: 'budget', title: 'Budget', required: true, type: 'number', integer: true, minimum: 100, maximum: 5000, initial: 1000 },
      { key: 'start', title: 'Start', required: false, type: 'text', format: 'date' },
      {
        key: 'platform',
        title: 'Platform',
        required: true,
        type: 'choice',
        options: [
          { value: 'g', label: 'Google' },
          { value: 'm', label: 'Meta' },
        ],
      },
      {
        key: 'days',
        title: 'Days',
        required: false,
        type: 'choices',
        options: ['mon', 'wed', 'fri'].map((day) => ({ value: day, label: day })),
      },
      { key: 'live', title: 'Live', required: false, type: 'boolean', initial: false },
    ])
  })

  it('names a field without a title by its key, and takes the older enumNames as the labels', () => {
    expect(field({ type: 'string', enum: ['a', 'b'], enumNames: ['Alpha'] })).toMatchObject({
      title: 'x',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'b' },
      ],
    })
  })

  it('takes a form without fields, and the titled options of a multiple choice', () => {
    expect(parseFormFields({ type: 'object', properties: {} })).toEqual([])
    expect(field({ type: 'array', items: { anyOf: [{ const: 'a', title: 'Alpha' }] }, minItems: 1, maxItems: 2 })).toMatchObject({
      type: 'choices',
      options: [{ value: 'a', label: 'Alpha' }],
      minItems: 1,
      maxItems: 2,
    })
  })

  it('drops a default of the wrong type', () => {
    expect(field({ type: 'string', default: 3 })).toMatchObject({ initial: undefined })
    expect(field({ type: 'number', default: '3' })).toMatchObject({ initial: undefined })
    expect(field({ type: 'boolean', default: 'yes' })).toMatchObject({ initial: undefined })
    expect(field({ type: 'array', items: { enum: ['a'] }, default: 'a' })).toMatchObject({ initial: undefined })
  })

  it.each([
    ['a nested object', { type: 'object', properties: {} }],
    ['no type', { title: 'X' }],
    ['a list of types', { type: ['string', 'null'] }],
    ['an unknown format', { type: 'string', format: 'ipv4' }],
    ['an unknown keyword of a text', { type: 'string', contentEncoding: 'base64' }],
    ['an unknown keyword of a number', { type: 'number', multipleOf: 5 }],
    ['an unknown keyword of a yes/no', { type: 'boolean', const: true }],
    ['a rule next to the options', { type: 'string', enum: ['a'], minLength: 3 }],
    ['a pattern that does not compile', { type: 'string', pattern: '(' }],
    ['a limit that is no number', { type: 'string', minLength: '3' }],
    ['a number limit that is no number', { type: 'number', maximum: null }],
    ['an empty choice', { type: 'string', enum: [] }],
    ['the same option twice', { type: 'string', enum: ['a', 'a'] }],
    ['an option that is no text', { type: 'string', enum: ['a', 1] }],
    ['a titled option without a value', { type: 'string', oneOf: [{ title: 'A' }] }],
    ['a list of free texts', { type: 'array', items: { type: 'string' } }],
    ['an item limit that is no number', { type: 'array', items: { enum: ['a'] }, minItems: '1' }],
    ['no schema', 'string'],
  ])('leaves the whole form to Claude Code for %s', (_name, property) => {
    expect(parse(property)).toBeUndefined()
  })

  it('leaves to Claude Code a schema that is no flat object, or requires a field it does not have', () => {
    const properties = { x: { type: 'string' } }
    expect(parseFormFields(undefined)).toBeUndefined()
    expect(parseFormFields({ type: 'array', properties })).toBeUndefined()
    expect(parseFormFields({ type: 'object' })).toBeUndefined()
    expect(parseFormFields({ type: 'object', properties, required: ['y'] })).toBeUndefined()
    expect(parseFormFields({ type: 'object', properties, required: 'x' })).toBeUndefined()
    expect(parseFormFields({ type: 'object', properties, dependentRequired: {} })).toBeUndefined()
    expect(parseFormFields({ type: 'object', properties, $schema: 's', additionalProperties: false })).toHaveLength(1)
  })
})

describe('valueProblem', () => {
  const problem = (property: Record<string, unknown>, value: FormValue | undefined): unknown => valueProblem(field(property), value)

  it('asks for a required field only', () => {
    expect(valueProblem(field({ type: 'string' }, true), undefined)).toEqual({ code: 'required' })
    expect(valueProblem(field({ type: 'string' }), undefined)).toBeUndefined()
  })

  it('counts characters, and names the limit', () => {
    const text = { type: 'string', minLength: 2, maxLength: 3 }
    expect(problem(text, 'a')).toEqual({ code: 'min-length', limit: 2 })
    expect(problem(text, 'ab')).toBeUndefined()
    // Three characters in six UTF-16 units.
    expect(problem(text, '\u{1F600}\u{1F600}\u{1F600}')).toBeUndefined()
    expect(problem(text, 'abcd')).toEqual({ code: 'max-length', limit: 3 })
  })

  it.each([
    ['email', 'a@b.example', ['a', 'a@b', 'a b@c.example', 'a@b@c.example']],
    ['uri', 'https://a.example/x', ['a.example', '/x']],
    ['date', '2028-02-29', ['2027-02-29', '2027-2-1', '2027-13-01', '2027-01-01T00:00:00Z']],
    ['date-time', '2027-01-31T10:00:00+01:00', ['2027-01-31', '2027-01-31T10:00:00', '2027-02-30T10:00:00Z', '2027-01-31T25:00:00Z']],
  ])('checks the format %s', (format, good, bad) => {
    expect(problem({ type: 'string', format }, good)).toBeUndefined()
    for (const value of bad) expect(problem({ type: 'string', format }, value), value).toEqual({ code: 'format', format })
  })

  it('checks a number against its limits, which are allowed themselves', () => {
    const number = { type: 'integer', minimum: 1, maximum: 3 }
    expect(problem(number, 1)).toBeUndefined()
    expect(problem(number, 3)).toBeUndefined()
    expect(problem(number, 0)).toEqual({ code: 'minimum', limit: 1 })
    expect(problem(number, 4)).toEqual({ code: 'maximum', limit: 3 })
    expect(problem(number, 1.5)).toEqual({ code: 'integer' })
    expect(problem({ type: 'number' }, 1.5)).toBeUndefined()
    expect(problem({ type: 'number' }, Number.NaN)).toEqual({ code: 'type' })
  })

  it('takes only the options, each once, and as many as asked', () => {
    expect(problem({ type: 'string', enum: ['a'] }, 'a')).toBeUndefined()
    expect(problem({ type: 'string', enum: ['a'] }, 'b')).toEqual({ code: 'option' })
    const days = { type: 'array', items: { enum: ['a', 'b', 'c'] }, minItems: 1, maxItems: 2 }
    expect(problem(days, ['a', 'c'])).toBeUndefined()
    expect(problem(days, [])).toEqual({ code: 'min-items', limit: 1 })
    expect(problem(days, ['a', 'b', 'c'])).toEqual({ code: 'max-items', limit: 2 })
    expect(problem(days, ['a', 'a'])).toEqual({ code: 'option' })
    expect(problem(days, ['x'])).toEqual({ code: 'option' })
  })

  it('refuses a value of another type', () => {
    expect(problem({ type: 'string' }, 1)).toEqual({ code: 'type' })
    expect(problem({ type: 'number' }, '1')).toEqual({ code: 'type' })
    expect(problem({ type: 'boolean' }, 'true')).toEqual({ code: 'type' })
    expect(problem({ type: 'array', items: { enum: ['a'] } }, 'a')).toEqual({ code: 'type' })
  })
})

describe('matchesPattern', () => {
  it('tests a text against its pattern, anywhere in it, and an empty field never', () => {
    const code = field({ type: 'string', pattern: '\\d{3}' })
    expect(matchesPattern(code, 'x123')).toBe(true)
    expect(matchesPattern(code, 'x12')).toBe(false)
    expect(matchesPattern(code, undefined)).toBe(true)
  })
})

describe('contentProblem', () => {
  const fields = parsedForm().fields ?? []

  it('names the first field that does not fit, or a key the form does not have', () => {
    const good = { name: 'Spring', budget: 200, platform: 'g' }
    expect(contentProblem(fields, good)).toBeUndefined()
    expect(contentProblem(fields, { ...good, budget: 5 })).toBe('Budget')
    expect(contentProblem(fields, { budget: 200, platform: 'g' })).toBe('Name')
    expect(contentProblem(fields, { ...good, extra: 'x' })).toBe('extra')
  })

  it('does not take an inherited name for a value', () => {
    const inherited = parseFormFields({ type: 'object', properties: { constructor: { type: 'string' } }, required: ['constructor'] })
    expect(contentProblem(inherited ?? [], {})).toBe('constructor')
    const optional = parseFormFields({ type: 'object', properties: { constructor: { type: 'string' } } })
    expect(contentProblem(optional ?? [], {})).toBeUndefined()
  })
})

describe('what comes over the IPC', () => {
  it('reads a content of the four value types, and refuses any other', () => {
    const content = { a: 'x', b: 1, c: false, d: ['y'] }
    expect(parseFormContent(content)).toEqual(content)
    expect(parseFormContent({ a: null })).toBeUndefined()
    expect(parseFormContent({ a: [1] })).toBeUndefined()
    expect(parseFormContent({ a: { b: 'x' } })).toBeUndefined()
    expect(parseFormContent('x')).toBeUndefined()
  })

  it('takes every parsed field for one, and nothing the form could not render', () => {
    for (const parsed of parsedForm().fields ?? []) expect(isFormField(parsed), parsed.key).toBe(true)
    const text = { key: 'x', title: 'X', type: 'text', required: false }
    expect(isFormField(text)).toBe(true)
    expect(isFormField({ ...text, title: undefined })).toBe(false)
    expect(isFormField({ ...text, description: {} })).toBe(false)
    expect(isFormField({ ...text, type: 'file' })).toBe(false)
    expect(isFormField({ ...text, type: 'choice' })).toBe(false)
    expect(isFormField({ ...text, type: 'choices', options: [{ value: 'a' }] })).toBe(false)
  })
})
