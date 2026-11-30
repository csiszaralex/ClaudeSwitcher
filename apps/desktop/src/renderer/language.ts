import { useEffect, useState } from 'react'
import { activeLanguage, readLanguage, setLanguage } from '../shared/i18n.js'

/**
 * The renderer's side of the GUI language. A page cannot read the language files, so the main
 * process sends it the active language (`main/languages.ts`): once before the page renders
 * (`loadLanguage`), and again whenever it changes (`useLanguageChanges`). Both windows use it.
 */

/**
 * Makes a language from IPC this page's (`setLanguage`, and the page's `lang`). A malformed one is
 * logged and changes nothing. True when it was taken.
 */
export function adoptLanguage(raw: unknown): boolean {
  const language = readLanguage(raw)
  if (language === undefined) {
    console.error('[renderer] the language from the main process has an unexpected shape')
    return false
  }
  setLanguage(language)
  document.documentElement.lang = language.code
  return true
}

/**
 * Asks the main process for the active language and adopts it. Never rejects: without a language
 * the page still renders, with every text as its key, and the log says why.
 */
export async function loadLanguage(load: () => Promise<unknown>): Promise<void> {
  try {
    adoptLanguage(await load())
  } catch (error) {
    console.error('[renderer] could not read the language', error)
  }
}

/**
 * Adopts every language the main process pushes, and returns a value that changes with each one.
 * The page's root keys its content with it, so a change draws every text again in the new
 * language, the memoized ones too (the content mounts anew; its state goes, as on the overlay's
 * every `shown`).
 */
export function useLanguageChanges(subscribe: (callback: (raw: unknown) => void) => () => void): string {
  const [version, setVersion] = useState(0)
  useEffect(
    () =>
      subscribe((raw) => {
        if (adoptLanguage(raw)) setVersion((previous) => previous + 1)
      }),
    [subscribe],
  )
  return `${activeLanguage().code}:${String(version)}`
}
