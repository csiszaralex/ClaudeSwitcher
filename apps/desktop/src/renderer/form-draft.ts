import type { FieldProblem, FormContent, FormField, FormValue, TextFormat } from '@claudeswitcher/core'
import { matchesPattern, valueProblem } from '@claudeswitcher/core/browser'
import { t } from '../shared/i18n.js'

/**
 * What the user has typed into an MCP server's form (`FormPanel`), and how it becomes the answer.
 * Pure functions. A draft holds what the controls hold: a text for a text, a number and a single
 * choice (empty: nothing chosen), a boolean for a check box, the values of a multiple choice.
 */
export type FormDraft = ReadonlyMap<string, string | boolean | readonly string[]>

/** A point in time as a `datetime-local` control holds it, in the local zone; empty for no valid time. */
function localDateTime(iso: string): string {
  const time = new Date(iso)
  if (Number.isNaN(time.getTime())) return ''
  const two = (part: number): string => String(part).padStart(2, '0')
  const day = `${String(time.getFullYear()).padStart(4, '0')}-${two(time.getMonth() + 1)}-${two(time.getDate())}`
  return `${day}T${two(time.getHours())}:${two(time.getMinutes())}`
}

function initialValue(field: FormField): string | boolean | readonly string[] {
  switch (field.type) {
    case 'text':
      return field.format === 'date-time' && field.initial !== undefined ? localDateTime(field.initial) : (field.initial ?? '')
    case 'number':
      return field.initial === undefined ? '' : String(field.initial)
    case 'boolean':
      return field.initial ?? false
    case 'choice':
      return field.options.some((option) => option.value === field.initial) ? (field.initial ?? '') : ''
    case 'choices':
      return field.options.map((option) => option.value).filter((value) => field.initial?.includes(value))
  }
}

/** The form as it opens: with the server's defaults filled in. */
export function initialDraft(fields: readonly FormField[]): FormDraft {
  return new Map(fields.map((field) => [field.key, initialValue(field)]))
}

/** The draft with an option of a multiple choice switched, the values kept in the options' order. */
export function toggleChoice(draft: FormDraft, field: Extract<FormField, { type: 'choices' }>, value: string): FormDraft {
  const chosen = draftChoices(draft, field.key)
  const next = field.options
    .map((option) => option.value)
    .filter((option) => (option === value ? !chosen.includes(option) : chosen.includes(option)))
  return new Map(draft).set(field.key, next)
}

export function draftText(draft: FormDraft, key: string): string {
  const value = draft.get(key)
  return typeof value === 'string' ? value : ''
}

export function draftChoices(draft: FormDraft, key: string): readonly string[] {
  const value = draft.get(key)
  return typeof value === 'object' ? value : []
}

/**
 * The field's value as the server gets it, or `undefined` when it is left empty. A number that is
 * none becomes `NaN` (`valueProblem` refuses it); a decimal comma is a decimal point.
 */
function fieldValue(field: FormField, draft: FormDraft): FormValue | undefined {
  switch (field.type) {
    case 'text': {
      const text = draftText(draft, field.key)
      if (text === '') return undefined
      if (field.format !== 'date-time') return text
      const time = new Date(text)
      return Number.isNaN(time.getTime()) ? text : time.toISOString()
    }
    case 'number': {
      const text = draftText(draft, field.key).trim()
      return text === '' ? undefined : Number(text.replace(',', '.'))
    }
    case 'boolean':
      return draft.get(field.key) === true
    case 'choice':
      return draftText(draft, field.key) || undefined
    case 'choices': {
      // None chosen is an answer of its own only where the server asks for one and takes an empty list.
      const chosen = [...draftChoices(draft, field.key)]
      return chosen.length > 0 || (field.required && (field.minItems ?? 0) === 0) ? chosen : undefined
    }
  }
}

export interface FilledForm {
  /** The answer; the fields left empty are not in it. */
  content: FormContent
  /** What is wrong, by the field's key: every bad field at once. */
  problems: ReadonlyMap<string, string>
}

/** The answer the draft gives, and everything wrong with it, in the active language. */
export function filledForm(fields: readonly FormField[], draft: FormDraft): FilledForm {
  const content: [string, FormValue][] = []
  const problems = new Map<string, string>()
  for (const field of fields) {
    const value = fieldValue(field, draft)
    if (value !== undefined) content.push([field.key, value])
    const problem = valueProblem(field, value) ?? (matchesPattern(field, value) ? undefined : ({ code: 'pattern' } as const))
    if (problem !== undefined) problems.set(field.key, problemText(problem))
  }
  return { content: Object.fromEntries(content), problems }
}

function formatText(format: TextFormat): string {
  switch (format) {
    case 'email':
      return t('form.problem.email')
    case 'uri':
      return t('form.problem.uri')
    case 'date':
    case 'date-time':
      return t('form.problem.date')
  }
}

function problemText(problem: FieldProblem): string {
  switch (problem.code) {
    case 'required':
      return t('form.problem.required')
    // A text or a check box always has its type, so only a number can have a wrong one here.
    case 'type':
      return t('form.problem.number')
    case 'integer':
      return t('form.problem.integer')
    case 'pattern':
      return t('form.problem.pattern')
    case 'option':
      return t('form.problem.option')
    case 'format':
      return formatText(problem.format)
    case 'min-length':
      return t('form.problem.minLength', { limit: problem.limit })
    case 'max-length':
      return t('form.problem.maxLength', { limit: problem.limit })
    case 'minimum':
      return t('form.problem.minimum', { limit: problem.limit })
    case 'maximum':
      return t('form.problem.maximum', { limit: problem.limit })
    case 'min-items':
      return t('form.problem.minItems', { limit: problem.limit })
    case 'max-items':
      return t('form.problem.maxItems', { limit: problem.limit })
  }
}
