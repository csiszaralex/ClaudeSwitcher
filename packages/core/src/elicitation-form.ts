import { flatText, isRecord } from './guards.js'

/**
 * The form an MCP server asks the user to fill in: the fields of its `requested_schema` (the flat
 * JSON Schema subset of the MCP specification 2025-11-25, "Form Mode") and the check of the values.
 * Pure functions, no IO. Claude Code does not check what the hook answers (measured, design doc), so
 * the app has to.
 */

/** The text formats of the specification. */
const TEXT_FORMATS = ['email', 'uri', 'date', 'date-time'] as const
export type TextFormat = (typeof TEXT_FORMATS)[number]

interface FieldBase {
  /** The property's name: the key of the value in the answer. */
  key: string
  /** The schema's `title`, else the key. */
  title: string
  description?: string | undefined
  required: boolean
}

interface FormOption {
  value: string
  label: string
}

interface TextField extends FieldBase {
  type: 'text'
  format?: TextFormat | undefined
  minLength?: number | undefined
  maxLength?: number | undefined
  /** A regular expression that compiles (`parseFormFields`). */
  pattern?: string | undefined
  initial?: string | undefined
}

interface NumberField extends FieldBase {
  type: 'number'
  integer: boolean
  minimum?: number | undefined
  maximum?: number | undefined
  initial?: number | undefined
}

interface BooleanField extends FieldBase {
  type: 'boolean'
  initial?: boolean | undefined
}

interface ChoiceField extends FieldBase {
  type: 'choice'
  options: FormOption[]
  initial?: string | undefined
}

interface ChoicesField extends FieldBase {
  type: 'choices'
  options: FormOption[]
  minItems?: number | undefined
  maxItems?: number | undefined
  initial?: string[] | undefined
}

export type FormField = TextField | NumberField | BooleanField | ChoiceField | ChoicesField
export type FormValue = string | number | boolean | string[]
export type FormContent = Record<string, FormValue>

/** The keywords every field may have; `$comment` says nothing about the value. */
const COMMON_KEYWORDS = ['type', 'title', 'description', 'default', '$comment']

/** Whether the schema has only these keywords: one the app does not know could be a rule it would not check. */
function onlyKeywords(schema: Record<string, unknown>, known: readonly string[]): boolean {
  return Object.keys(schema).every((key) => COMMON_KEYWORDS.includes(key) || known.includes(key))
}

/** An optional number keyword: its value, or `null` when it is there but is no number. */
function limit(raw: unknown): number | undefined | null {
  if (raw === undefined) return undefined
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

function isStringList(raw: unknown): raw is string[] {
  return Array.isArray(raw) && raw.every((item) => typeof item === 'string')
}

/** The options of a choice: `enum` (with the older `enumNames` titles), or a list of `const` and `title`. */
function parseOptions(schema: Record<string, unknown>): FormOption[] | undefined {
  const names = schema['enumNames']
  const list = schema['enum']
  let options: FormOption[]
  if (list !== undefined) {
    if (!isStringList(list)) return undefined
    options = list.map((value, index) => ({ value, label: (isStringList(names) ? names[index] : undefined) ?? value }))
  } else {
    const titled = schema['oneOf'] ?? schema['anyOf']
    if (!Array.isArray(titled)) return undefined
    options = []
    for (const item of titled) {
      if (!isRecord(item) || typeof item['const'] !== 'string') return undefined
      options.push({ value: item['const'], label: flatText(item['title']) ?? item['const'] })
    }
  }
  return options.length > 0 && new Set(options.map(({ value }) => value)).size === options.length ? options : undefined
}

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern, 'u')
    return true
  } catch {
    return false
  }
}

function parseText(base: FieldBase, schema: Record<string, unknown>): TextField | undefined {
  const { format, pattern } = schema
  const minLength = limit(schema['minLength'])
  const maxLength = limit(schema['maxLength'])
  const knownFormat = TEXT_FORMATS.find((name) => name === format)
  if (!onlyKeywords(schema, ['format', 'pattern', 'minLength', 'maxLength'])) return undefined
  if (minLength === null || maxLength === null || (format !== undefined && knownFormat === undefined)) return undefined
  if (pattern !== undefined && (typeof pattern !== 'string' || !compiles(pattern))) return undefined
  const initial = schema['default']
  return {
    ...base,
    type: 'text',
    format: knownFormat,
    minLength,
    maxLength,
    pattern,
    initial: typeof initial === 'string' ? initial : undefined,
  }
}

function parseNumber(base: FieldBase, schema: Record<string, unknown>): NumberField | undefined {
  const minimum = limit(schema['minimum'])
  const maximum = limit(schema['maximum'])
  if (!onlyKeywords(schema, ['minimum', 'maximum']) || minimum === null || maximum === null) return undefined
  return { ...base, type: 'number', integer: schema['type'] === 'integer', minimum, maximum, initial: limit(schema['default']) ?? undefined }
}

function parseChoices(base: FieldBase, schema: Record<string, unknown>): ChoicesField | undefined {
  const { items } = schema
  const minItems = limit(schema['minItems'])
  const maxItems = limit(schema['maxItems'])
  if (!onlyKeywords(schema, ['items', 'minItems', 'maxItems', 'uniqueItems']) || minItems === null || maxItems === null) return undefined
  if (!isRecord(items) || !onlyKeywords(items, ['enum', 'enumNames', 'anyOf', 'oneOf'])) return undefined
  const options = parseOptions(items)
  const initial = schema['default']
  if (options === undefined) return undefined
  return { ...base, type: 'choices', options, minItems, maxItems, initial: isStringList(initial) ? initial : undefined }
}

function parseField(key: string, schema: unknown, required: boolean): FormField | undefined {
  if (!isRecord(schema)) return undefined
  const description = schema['description']
  const base: FieldBase = {
    key,
    title: flatText(schema['title']) ?? key,
    description: typeof description === 'string' && description.trim() !== '' ? description.trim() : undefined,
    required,
  }
  const initial = schema['default']
  switch (schema['type']) {
    case 'string': {
      if (schema['enum'] === undefined && schema['oneOf'] === undefined) return parseText(base, schema)
      const options = onlyKeywords(schema, ['enum', 'enumNames', 'oneOf']) ? parseOptions(schema) : undefined
      return options && { ...base, type: 'choice', options, initial: typeof initial === 'string' ? initial : undefined }
    }
    case 'number':
    case 'integer':
      return parseNumber(base, schema)
    case 'boolean':
      return onlyKeywords(schema, []) ? { ...base, type: 'boolean', initial: typeof initial === 'boolean' ? initial : undefined } : undefined
    case 'array':
      return parseChoices(base, schema)
    default:
      return undefined
  }
}

/**
 * The fields of a `requested_schema`, in its order, or `undefined` when any part of it is not one the
 * app can show and check: then Claude Code's own card asks. Never throws.
 */
export function parseFormFields(schema: unknown): FormField[] | undefined {
  if (!isRecord(schema) || schema['type'] !== 'object') return undefined
  const { properties } = schema
  const required = schema['required'] ?? []
  if (!onlyKeywords(schema, ['properties', 'required', 'additionalProperties', '$schema'])) return undefined
  if (!isRecord(properties) || !isStringList(required) || !required.every((key) => Object.hasOwn(properties, key))) return undefined
  const fields: FormField[] = []
  for (const [key, property] of Object.entries(properties)) {
    const field = parseField(key, property, required.includes(key))
    if (field === undefined) return undefined
    fields.push(field)
  }
  return fields
}

/** Whether a value from the IPC is a field as `parseFormFields` makes it, as far as the form reads it. */
export function isFormField(value: unknown): value is FormField {
  if (!isRecord(value) || typeof value['key'] !== 'string' || typeof value['title'] !== 'string') return false
  if (value['description'] !== undefined && typeof value['description'] !== 'string') return false
  switch (value['type']) {
    case 'text':
    case 'number':
    case 'boolean':
      return true
    case 'choice':
    case 'choices': {
      const options = value['options']
      return (
        Array.isArray(options) &&
        options.every((option) => isRecord(option) && typeof option['value'] === 'string' && typeof option['label'] === 'string')
      )
    }
    default:
      return false
  }
}

/** Why a value does not fit its field; `limit` is the schema's number the text names. */
export type FieldProblem =
  | { code: 'required' | 'type' | 'integer' | 'pattern' | 'option' }
  | { code: 'format'; format: TextFormat }
  | { code: 'min-length' | 'max-length' | 'minimum' | 'maximum' | 'min-items' | 'max-items'; limit: number }

/** `date` as the specification means it: a real day, `YYYY-MM-DD`. */
function isDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false
  const time = Date.parse(`${text}T00:00:00Z`)
  // A day the month does not have rolls over in some engines and is NaN in others.
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(text)
}

function hasFormat(text: string, format: TextFormat): boolean {
  switch (format) {
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)
    case 'uri':
      return URL.canParse(text)
    case 'date':
      return isDate(text)
    case 'date-time':
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(text) && isDate(text.slice(0, 10)) && !Number.isNaN(Date.parse(text))
  }
}

function textProblem(field: TextField, value: string): FieldProblem | undefined {
  // JSON Schema counts characters, not UTF-16 units.
  const { length } = Array.from(value)
  if (field.minLength !== undefined && length < field.minLength) return { code: 'min-length', limit: field.minLength }
  if (field.maxLength !== undefined && length > field.maxLength) return { code: 'max-length', limit: field.maxLength }
  if (field.format !== undefined && !hasFormat(value, field.format)) return { code: 'format', format: field.format }
  return undefined
}

function numberProblem(field: NumberField, value: number): FieldProblem | undefined {
  if (!Number.isFinite(value)) return { code: 'type' }
  if (field.integer && !Number.isInteger(value)) return { code: 'integer' }
  if (field.minimum !== undefined && value < field.minimum) return { code: 'minimum', limit: field.minimum }
  if (field.maximum !== undefined && value > field.maximum) return { code: 'maximum', limit: field.maximum }
  return undefined
}

function choicesProblem(field: ChoicesField, value: readonly string[]): FieldProblem | undefined {
  if (new Set(value).size !== value.length || !value.every((item) => field.options.some((option) => option.value === item))) {
    return { code: 'option' }
  }
  if (field.minItems !== undefined && value.length < field.minItems) return { code: 'min-items', limit: field.minItems }
  if (field.maxItems !== undefined && value.length > field.maxItems) return { code: 'max-items', limit: field.maxItems }
  return undefined
}

/**
 * What is wrong with the field's value (`undefined`: left empty), or `undefined` when it fits. All
 * but the `pattern`, which `matchesPattern` checks.
 */
export function valueProblem(field: FormField, value: FormValue | undefined): FieldProblem | undefined {
  if (value === undefined) return field.required ? { code: 'required' } : undefined
  switch (field.type) {
    case 'text':
      return typeof value === 'string' ? textProblem(field, value) : { code: 'type' }
    case 'number':
      return typeof value === 'number' ? numberProblem(field, value) : { code: 'type' }
    case 'boolean':
      return typeof value === 'boolean' ? undefined : { code: 'type' }
    case 'choice':
      return field.options.some((option) => option.value === value) ? undefined : { code: 'option' }
    case 'choices':
      return Array.isArray(value) ? choicesProblem(field, value) : { code: 'type' }
  }
}

/**
 * Whether the text fits the field's `pattern`. Only the overlay asks: the expression is the server's,
 * and a slow one would block the process that runs it, which must not be the daemon.
 */
export function matchesPattern(field: FormField, value: FormValue | undefined): boolean {
  if (field.type !== 'text' || field.pattern === undefined || typeof value !== 'string') return true
  return new RegExp(field.pattern, 'u').test(value)
}

/** The first thing wrong with a filled-in form, by the name of its field (without the patterns, `matchesPattern`). */
export function contentProblem(fields: readonly FormField[], content: FormContent): string | undefined {
  const unknown = Object.keys(content).find((key) => !fields.some((field) => field.key === key))
  if (unknown !== undefined) return unknown
  return fields.find((field) => valueProblem(field, Object.hasOwn(content, field.key) ? content[field.key] : undefined) !== undefined)?.title
}

/** The `content` of a decision from the IPC, or `undefined` when a value is of no type a field can have. */
export function parseFormContent(raw: unknown): FormContent | undefined {
  if (!isRecord(raw)) return undefined
  const entries: [string, FormValue][] = []
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean' && !isStringList(value)) return undefined
    entries.push([key, value])
  }
  // Not by assignment: a server may name a field `__proto__`.
  return Object.fromEntries(entries)
}
