import { isRecord } from '@claudeswitcher/core'
import { Document, parseDocument } from 'yaml'
import { isPlural, placeholdersOf, readMessage, type Message, type Messages } from '../shared/i18n.js'

/**
 * A language file, the one format of every language: the built-in ones (`src/languages/*.yml`) and
 * the user's own (`main/languages.ts`) are read by the same `parseLanguageFile`. The file is YAML
 * with two keys:
 *
 *     name: English
 *     messages:
 *       tray.open: "Open"
 *       tray.waiting:
 *         one: "{count} session waits for you"
 *         other: "{count} sessions wait for you"
 *
 * Every value is read as text (YAML's failsafe schema), so `yes` or `12` never turn into a boolean
 * or a number. The build checks the built-in files with `builtInProblems` (the Vite plugin in
 * `electron.vite.config.ts`), and their key list types the code (`message-keys.ts`, written by
 * `messageKeysModule`).
 */

/** The file of a language: its code (`hu` from `hu.yml`) and its text. */
export interface LanguageSource {
  code: string
  text: string
}

export interface LanguageFile {
  name: string
  messages: Messages
}

export type LanguageFileResult = { ok: true; file: LanguageFile } | { ok: false; error: string }

/** The language whose file is the reference: its keys type the code, and a missing key falls back to it. */
export const REFERENCE_LANGUAGE = 'en'

/** The language the Hungarian text rule applies to (`CONTRIBUTING.md` "Code"). */
const HUNGARIAN = 'hu'

/** An en dash or an em dash: the Hungarian texts never have one inside a sentence (`CLAUDE.md` "Language"). */
const DASH = /[–—]/

/** A file's text parsed and checked, or the first reason it is not a language file. */
export function parseLanguageFile(text: string): LanguageFileResult {
  const document = parseDocument(text, { schema: 'failsafe', uniqueKeys: true, prettyErrors: false })
  const [syntax] = document.errors
  if (syntax !== undefined) return { ok: false, error: `not valid YAML: ${syntax.message}` }
  const root: unknown = document.toJS()
  if (!isRecord(root)) return { ok: false, error: 'the file is not a mapping with "name" and "messages"' }
  const extra = Object.keys(root).filter((key) => key !== 'name' && key !== 'messages')
  if (extra.length > 0) return { ok: false, error: `unknown top-level key "${extra.join('", "')}" (only "name" and "messages")` }
  const { name, messages } = root
  if (typeof name !== 'string' || name.trim() === '') return { ok: false, error: '"name" is missing or empty' }
  if (!isRecord(messages)) return { ok: false, error: '"messages" is missing or not a mapping' }
  const read: Record<string, Message> = {}
  for (const [key, value] of Object.entries(messages)) {
    const message = readMessage(value)
    if (typeof message !== 'string' && 'error' in message) return { ok: false, error: `message "${key}" ${message.error}` }
    const texts = isPlural(message) ? Object.values(message) : [message]
    if (texts.some((form) => form.trim() === '')) return { ok: false, error: `message "${key}" is empty` }
    read[key] = message
  }
  return { ok: true, file: { name: name.trim(), messages: read } }
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}

/**
 * Everything wrong with the built-in language files, one line each; empty when they are fine. The
 * build fails on any line (`electron.vite.config.ts`), so a broken translation never ships: a file
 * that does not parse, a key set that differs from the reference's (`REFERENCE_LANGUAGE`), a
 * message whose placeholders or plural shape differ from the reference's, and in `hu.yml` an en or
 * em dash.
 */
export function builtInProblems(sources: readonly LanguageSource[]): string[] {
  const problems: string[] = []
  const parsed = new Map<string, LanguageFile>()
  for (const source of sources) {
    const result = parseLanguageFile(source.text)
    if (result.ok) parsed.set(source.code, result.file)
    else problems.push(`${source.code}.yml: ${result.error}`)
  }
  const reference = parsed.get(REFERENCE_LANGUAGE)
  if (reference === undefined) {
    if (!sources.some((source) => source.code === REFERENCE_LANGUAGE)) problems.push(`${REFERENCE_LANGUAGE}.yml is missing`)
    return problems
  }
  for (const [code, file] of parsed) {
    if (code !== REFERENCE_LANGUAGE) {
      for (const key of Object.keys(reference.messages)) {
        if (!(key in file.messages)) problems.push(`${code}.yml: message "${key}" is missing`)
      }
      for (const [key, message] of Object.entries(file.messages)) {
        const expected = reference.messages[key]
        if (expected === undefined) {
          problems.push(`${code}.yml: message "${key}" is not in ${REFERENCE_LANGUAGE}.yml`)
          continue
        }
        if (isPlural(message) !== isPlural(expected)) {
          problems.push(`${code}.yml: message "${key}" is ${isPlural(message) ? '' : 'not '}a plural mapping, unlike ${REFERENCE_LANGUAGE}.yml`)
        }
        const names = placeholdersOf(message)
        const expectedNames = placeholdersOf(expected)
        if (!sameList(names, expectedNames)) {
          problems.push(
            `${code}.yml: message "${key}" has the placeholders {${names.join('}, {')}}, ${REFERENCE_LANGUAGE}.yml {${expectedNames.join('}, {')}}`,
          )
        }
      }
    }
    if (code === HUNGARIAN) {
      for (const [key, message] of Object.entries(file.messages)) {
        const texts = isPlural(message) ? Object.values(message) : [message]
        if (texts.some((text) => DASH.test(text))) problems.push(`${code}.yml: message "${key}" has an en or em dash; use a comma or a new sentence`)
      }
    }
  }
  return problems
}

/** The header of `example.yml`: how to make a language of one's own from it. */
const EXAMPLE_HEADER = [
  ' A ClaudeSwitcher language file, with every message in English.',
  '',
  ' The app writes this file again at every start, so do not edit it here. To add a language:',
  ' 1. Copy it in this folder to a file named after the language code, for example fr.yml.',
  '    The file name gives the code; the select in the settings window shows "name".',
  ' 2. Set "name" to the name of the language in that language, for example Français.',
  ' 3. Translate the texts. Keep every {placeholder} as it is: the app fills it in.',
  '    A message with "one" and "other" (and the other plural forms of the language) is picked by {count}.',
  '    Keep a text in double quotes, so a ":" or a "#" in it stays part of the text.',
  ' 4. Choose the language in the settings window (Settings in the tray menu).',
  '',
  ' A message the file leaves out is shown in English, and a key the app does not know is ignored.',
  ' A file that cannot be read is skipped; the log (Open log in the tray menu) says why.',
].join('\n')

/**
 * The text of `example.yml`: the header, then the reference language's messages under a placeholder
 * name, every text double-quoted and on one line.
 */
export function exampleFile(reference: LanguageFile): string {
  const document = new Document({ name: 'English (example)', messages: reference.messages })
  document.commentBefore = EXAMPLE_HEADER
  return document.toString({ defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN', lineWidth: 0 })
}

/** The TypeScript type of one placeholder: `count` picks a plural form, so it is a number. */
function placeholderType(name: string): string {
  return name === 'count' ? 'number' : 'string | number'
}

/**
 * The text of `src/shared/message-keys.ts`: every message key of the reference language with the
 * values it takes, so `t` (`shared/i18n.ts`) rejects an unknown key or a missing value at type
 * check time. `scripts/make-message-keys.mjs` writes it, and the build fails while the committed
 * file differs (`electron.vite.config.ts`).
 */
export function messageKeysModule(reference: LanguageFile): string {
  const lines = Object.entries(reference.messages)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, message]) => {
      const names = placeholdersOf(message)
      const shape = names.length === 0 ? 'undefined' : `{ ${names.map((name) => `${name}: ${placeholderType(name)}`).join('; ')} }`
      return `  '${key}': ${shape}`
    })
  return [
    '// Written by `scripts/make-message-keys.mjs` from `src/languages/en.yml`: do not edit by hand.',
    '// After changing the messages of en.yml, run `node scripts/make-message-keys.mjs` in `apps/desktop`;',
    '// the build fails while this file differs (`main/language-file.ts` `messageKeysModule`).',
    '',
    '/** Every message key and the placeholder values it takes; `undefined` for a message without one. */',
    'export interface MessageParams {',
    ...lines,
    '}',
    '',
    'export type MessageKey = keyof MessageParams',
    '',
  ].join('\n')
}
