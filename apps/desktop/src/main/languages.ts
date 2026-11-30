import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isNotFoundError } from '@claudeswitcher/core'
import { placeholdersOf, setLanguage, type Language, type LanguageChoice, type Message } from '../shared/i18n.js'
import { SYSTEM_LANGUAGE, isLanguageCode } from '../shared/settings.js'
import enText from '../languages/en.yml?raw'
import huText from '../languages/hu.yml?raw'
import { REFERENCE_LANGUAGE, exampleFile, parseLanguageFile, type LanguageFile, type LanguageSource } from './language-file.js'

/**
 * The languages of the GUI in the main process: the built-in files, the user's own files in the
 * `languages` folder of `userData`, which language the setting means (`resolveLanguageCode`), and
 * the one active language (`createLanguageService`, through `shared/i18n.ts` `setLanguage`). Every
 * file, built-in or not, goes through `main/language-file.ts` `parseLanguageFile`.
 */

/** The built-in language files, bundled as text into the main build (Vite's `?raw`). */
const BUILT_IN_SOURCES: readonly LanguageSource[] = [
  { code: 'hu', text: huText },
  { code: REFERENCE_LANGUAGE, text: enText },
]

/**
 * The built-in languages the setting offers, in the select's order. English is not offered while it
 * lacks the GUI's texts that are not in the language files yet; its file is still the reference for
 * the keys, `example.yml` and a custom file's missing messages.
 */
const OFFERED_BUILT_INS: readonly string[] = ['hu']

/**
 * The language when the setting names none that is available and no system language matches one.
 */
const FALLBACK_LANGUAGE = 'hu'

/** The folder under `userData` that holds the user's language files and `example.yml`. */
const LANGUAGES_DIR_NAME = 'languages'

/** The file the app writes at every start (`exampleFile`); never read as a language. */
export const EXAMPLE_FILE_NAME = 'example.yml'

/** The extension of a language file. */
const LANGUAGE_EXTENSION = '.yml'

/** The languages folder inside a `userData` directory. */
export function languagesDir(userData: string): string {
  return path.join(userData, LANGUAGES_DIR_NAME)
}

/** A language file with its code. */
interface CodedFile extends LanguageFile {
  code: string
}

/**
 * The built-in files, parsed. They cannot fail here: the build checks them (`builtInProblems`), so
 * a failure is a broken build and throws.
 */
function builtInFiles(): CodedFile[] {
  return BUILT_IN_SOURCES.map((source) => {
    const result = parseLanguageFile(source.text)
    if (!result.ok) throw new Error(`built-in ${source.code}.yml: ${result.error}`)
    return { code: source.code, ...result.file }
  })
}

/**
 * The user's language files in `dir`: every `<code>.yml` but `example.yml`, each parsed. A file
 * that is not a language file, has no usable code or takes the code of a built-in language is
 * skipped with a log line that says why. A missing folder has none.
 */
export async function readCustomLanguages(
  dir: string,
  builtInCodes: ReadonlySet<string>,
  log: (line: string) => void,
): Promise<CodedFile[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (error) {
    if (!isNotFoundError(error)) log(`[languages] could not list ${dir}: ${String(error)}`)
    return []
  }
  const files: CodedFile[] = []
  for (const name of names.sort()) {
    if (path.extname(name).toLowerCase() !== LANGUAGE_EXTENSION || name.toLowerCase() === EXAMPLE_FILE_NAME) continue
    const code = name.slice(0, -LANGUAGE_EXTENSION.length)
    if (!isLanguageCode(code)) {
      log(`[languages] skipped ${name}: "${code}" is not a language code (for example fr or pt-BR)`)
      continue
    }
    if ([...builtInCodes].some((builtIn) => builtIn.toLowerCase() === code.toLowerCase())) {
      log(`[languages] skipped ${name}: ${code} is a built-in language`)
      continue
    }
    let text: string
    try {
      text = await readFile(path.join(dir, name), 'utf8')
    } catch (error) {
      log(`[languages] skipped ${name}: could not read it: ${String(error)}`)
      continue
    }
    const result = parseLanguageFile(text)
    if (!result.ok) {
      log(`[languages] skipped ${name}: ${result.error}`)
      continue
    }
    files.push({ code, ...result.file })
  }
  return files
}

/**
 * Whether a custom message can stand for the reference's: the same shape is not required (a plain
 * text may stand for a plural message), but it may use only placeholders the reference's has, since
 * the app fills in no other.
 */
function fits(message: Message, reference: Message): boolean {
  const known = new Set(placeholdersOf(reference))
  return placeholdersOf(message).every((name) => known.has(name))
}

/**
 * The messages a language shows: for every key of the reference language, the language's own
 * message, else the reference's (a missing message, or one with a placeholder the reference's does
 * not have). Keys the reference does not have are left out. `report` gets every such key once per
 * call, for the log.
 */
export function completeMessages(
  file: LanguageFile,
  reference: LanguageFile,
  report: (problem: { key: string; kind: 'unknown' | 'placeholder' }) => void,
): Record<string, Message> {
  const messages: Record<string, Message> = {}
  for (const [key, fallback] of Object.entries(reference.messages)) {
    const own = file.messages[key]
    if (own !== undefined && !fits(own, fallback)) report({ key, kind: 'placeholder' })
    messages[key] = own !== undefined && fits(own, fallback) ? own : fallback
  }
  for (const key of Object.keys(file.messages)) if (!(key in reference.messages)) report({ key, kind: 'unknown' })
  return messages
}

/**
 * The language code the setting means. A code that is available is itself. `system`, and a code
 * that is no longer available (a deleted file), go by the system's preferred languages, in their
 * order: the first one whose tag is an available code (`pt-BR`), or whose primary subtag is one
 * (`hu-HU` gives `hu`). Else `fallback`. Codes compare without case.
 */
export function resolveLanguageCode(
  setting: string,
  available: readonly string[],
  preferred: readonly string[],
  fallback: string,
): string {
  const find = (tag: string): string | undefined => available.find((code) => code.toLowerCase() === tag.toLowerCase())
  if (setting !== SYSTEM_LANGUAGE) {
    const chosen = find(setting)
    if (chosen !== undefined) return chosen
  }
  for (const tag of preferred) {
    const match = find(tag) ?? find(tag.split('-')[0] ?? '')
    if (match !== undefined) return match
  }
  return fallback
}

export interface LanguageService {
  /** Creates the languages folder if it is missing. Rejects when the disk refuses. */
  ensureFolder(): Promise<void>
  /** Writes `example.yml` into the folder, creating the folder first. Never throws; logs a failure. */
  writeExample(): Promise<void>
  /** Reads the folder's language files again (`readCustomLanguages`). Never throws. */
  rescan(): Promise<void>
  /** The languages the setting offers: the offered built-ins, then the user's own by name. */
  choices(): LanguageChoice[]
  /**
   * Makes the language the setting means the active one (`setLanguage`) and returns it, with every
   * message of the reference language (`completeMessages`).
   */
  apply(setting: string): Language
  /** The active language, as `apply` returned it. */
  current(): Language
  /** The languages folder; created by `writeExample`. */
  folder(): string
}

/**
 * The main process's languages. The built-ins are known at once, the user's files after the first
 * `rescan`. Until the first `apply`, the fallback language is the active one, so a text shown
 * before the settings are read (a dialog at startup) has words. A key a file has that the
 * reference does not, or a message with a placeholder the reference's lacks, is logged once per
 * file and key for the life of the service.
 */
export function createLanguageService(deps: {
  userData: string
  /** The system's preferred languages, most preferred first (`app.getPreferredSystemLanguages`). */
  preferred: () => readonly string[]
  log: (line: string) => void
}): LanguageService {
  const folder = languagesDir(deps.userData)
  const builtIns = builtInFiles()
  const reference = builtIns.find((file) => file.code === REFERENCE_LANGUAGE)
  if (reference === undefined) throw new Error(`the built-in ${REFERENCE_LANGUAGE}.yml is missing`)
  const offered = builtIns.filter((file) => OFFERED_BUILT_INS.includes(file.code))
  const builtInCodes = new Set(builtIns.map((file) => file.code))
  let custom: CodedFile[] = []
  const reported = new Set<string>()
  const languageOf = (file: CodedFile): Language => ({
    code: file.code,
    name: file.name,
    messages: completeMessages(file, reference, ({ key, kind }) => {
      const id = `${file.code}\u0000${key}\u0000${kind}`
      if (reported.has(id)) return
      reported.add(id)
      deps.log(
        kind === 'unknown'
          ? `[languages] ${file.code}.yml: ignored the unknown key "${key}"`
          : `[languages] ${file.code}.yml: message "${key}" has a placeholder the app does not fill in; showing it in English`,
      )
    }),
  })
  const available = (): CodedFile[] => [...offered, ...custom]
  let active = languageOf(offered.find((file) => file.code === FALLBACK_LANGUAGE) ?? reference)
  setLanguage(active)
  const ensureFolder = async (): Promise<void> => {
    await mkdir(folder, { recursive: true })
  }

  return {
    ensureFolder,
    async writeExample() {
      try {
        await ensureFolder()
        await writeFile(path.join(folder, EXAMPLE_FILE_NAME), exampleFile(reference), 'utf8')
      } catch (error) {
        deps.log(`[languages] could not write ${EXAMPLE_FILE_NAME}: ${String(error)}`)
      }
    },
    async rescan() {
      custom = await readCustomLanguages(folder, builtInCodes, deps.log)
    },
    choices: () => [
      ...offered.map(({ code, name }) => ({ code, name })),
      ...custom.map(({ code, name }) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name)),
    ],
    apply(setting) {
      const files = available()
      const code = resolveLanguageCode(setting, files.map((file) => file.code), deps.preferred(), FALLBACK_LANGUAGE)
      const file = files.find((candidate) => candidate.code === code) ?? reference
      active = languageOf(file)
      setLanguage(active)
      return active
    },
    current: () => active,
    folder: () => folder,
  }
}
