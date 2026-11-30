import { isRecord } from '@claudeswitcher/core/browser'
import type { MessageKey, MessageParams } from './message-keys.js'

/**
 * The GUI texts at run time: a language's messages, how one is filled in (`formatMessage`: the
 * `{name}` placeholders and the plural forms), and the one active language of a process (`t`,
 * `setLanguage`). Compiled by both the main and the renderer projects, so it imports no `node:`
 * module and no YAML: the language files are read in the main process (`main/language-file.ts`),
 * and the renderer gets the messages over IPC, checked with `readLanguage`.
 */

/** The plural categories of `Intl.PluralRules`; a plural message names some of them, `other` always. */
const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const

type PluralCategory = (typeof PLURAL_CATEGORIES)[number]

/** A message chosen by `{count}`: one text per plural category, `other` for every count without its own. */
export type PluralMessage = Partial<Record<PluralCategory, string>> & { other: string }

export type Message = string | PluralMessage

export type Messages = Readonly<Record<string, Message>>

/** A language as a process uses it: its code (the file name, `hu`), its display name and every message. */
export interface Language {
  code: string
  name: string
  messages: Messages
}

/** One language the setting offers (the setup window's select): its code and its display name. */
export interface LanguageChoice {
  code: string
  name: string
}

/** The placeholder parameter that picks a plural message's form. */
const COUNT_PARAM = 'count'

/** A placeholder: `{name}`, a letter followed by letters and digits. Any other brace is plain text. */
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g

function isPluralCategory(value: string): value is PluralCategory {
  return PLURAL_CATEGORIES.some((category) => category === value)
}

/**
 * A message from its parsed value, or why it is not one: a string, or a mapping of plural
 * categories to strings that has `other`. The language files and the IPC reply are both read with it.
 */
export function readMessage(raw: unknown): Message | { error: string } {
  if (typeof raw === 'string') return raw
  if (!isRecord(raw)) return { error: 'is neither a text nor a mapping of plural forms' }
  const forms: Partial<Record<PluralCategory, string>> = {}
  for (const [category, text] of Object.entries(raw)) {
    if (!isPluralCategory(category)) return { error: `has an unknown plural form "${category}" (known: ${PLURAL_CATEGORIES.join(', ')})` }
    if (typeof text !== 'string') return { error: `has a plural form "${category}" that is not a text` }
    forms[category] = text
  }
  const { other } = forms
  if (other === undefined) return { error: 'is a plural mapping without the "other" form' }
  return { ...forms, other }
}

/** True for a message chosen by `{count}`. */
export function isPlural(message: Message): message is PluralMessage {
  return typeof message !== 'string'
}

/**
 * The placeholder names a message uses, sorted, each once. A plural message's are those of all its
 * forms together, plus `count`, which picks the form even where no form shows it.
 */
export function placeholdersOf(message: Message): string[] {
  const texts = isPlural(message) ? Object.values(message) : [message]
  const names = new Set<string>(isPlural(message) ? [COUNT_PARAM] : [])
  for (const text of texts) for (const match of text.matchAll(PLACEHOLDER)) if (match[1] !== undefined) names.add(match[1])
  return [...names].sort()
}

/** The language code as `Intl` reads it, or English when the runtime does not know the tag. */
function pluralRules(code: string): Intl.PluralRules {
  try {
    return new Intl.PluralRules(code)
  } catch {
    return new Intl.PluralRules('en')
  }
}

const RULES = new Map<string, Intl.PluralRules>()

function pluralCategory(code: string, count: number): PluralCategory {
  let rules = RULES.get(code)
  if (rules === undefined) {
    rules = pluralRules(code)
    RULES.set(code, rules)
  }
  return rules.select(count)
}

export type MessageValues = Readonly<Record<string, string | number>>

/**
 * A message filled in: the plural form `Intl.PluralRules` of the language picks for `{count}` (the
 * `other` form when the message has no such form, or no count was given), then every `{name}` that
 * `values` has. A placeholder without a value stays as written. A message the language lacks
 * reads as its key, so a gap shows instead of an empty label.
 */
export function formatMessage(language: Language, key: string, values: MessageValues = {}): string {
  const message = language.messages[key]
  if (message === undefined) return key
  let text: string
  if (isPlural(message)) {
    const count = values[COUNT_PARAM]
    text = (typeof count === 'number' ? message[pluralCategory(language.code, count)] : undefined) ?? message.other
  } else {
    text = message
  }
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    const value = values[name]
    return value === undefined ? whole : String(value)
  })
}

/** The values a message takes: none for a message without placeholders (`message-keys.ts` `MessageParams`). */
export type MessageArgs<K extends MessageKey> = MessageParams[K] extends undefined ? [] : [values: MessageParams[K]]

/** The process's language until `setLanguage`: no messages, so every text reads as its key. */
let active: Language = { code: 'en', name: '', messages: {} }

/**
 * Makes `language` the one this process shows from now on (the main process: `main/languages.ts`;
 * a renderer: the language main sends it, `renderer/useLanguage.ts`; the tests: `hu`,
 * `main/i18n-test-setup.ts`). Texts built afterwards use it; a text built before keeps its words.
 */
export function setLanguage(language: Language): void {
  active = language
}

/** The language this process shows now. */
export function activeLanguage(): Language {
  return active
}

/** A GUI text in the active language. A key that is not in `en.yml`, or wrong values, fail the type check. */
export function t<K extends MessageKey>(key: K, ...args: MessageArgs<K>): string {
  const [values] = args
  return formatMessage(active, key, values)
}

/**
 * A number with the digit grouping of the active language (`12 345` in Hungarian, `12,345` in
 * English); English grouping for a code the runtime does not know.
 */
export function formatNumber(value: number): string {
  try {
    return value.toLocaleString(active.code)
  } catch {
    return value.toLocaleString('en')
  }
}

/**
 * A language from IPC, checked: a code, a name, and messages that are each a text or a plural
 * mapping. `undefined` when any part is malformed.
 */
export function readLanguage(raw: unknown): Language | undefined {
  if (!isRecord(raw)) return undefined
  const { code, name, messages } = raw
  if (typeof code !== 'string' || typeof name !== 'string' || !isRecord(messages)) return undefined
  const checked: Record<string, Message> = {}
  for (const [key, value] of Object.entries(messages)) {
    const message = readMessage(value)
    if (typeof message !== 'string' && 'error' in message) return undefined
    checked[key] = message
  }
  return { code, name, messages: checked }
}
