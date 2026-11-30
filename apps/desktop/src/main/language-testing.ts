// Tests only: a built-in language made active for the running test, read by the app's own loader.
import { onTestFinished } from 'vitest'
import { activeLanguage, setLanguage } from '../shared/i18n.js'
import enText from '../languages/en.yml?raw'
import huText from '../languages/hu.yml?raw'
import { parseLanguageFile } from './language-file.js'

/** The built-in files as the main build bundles them (Vite's `?raw`), in a Node or a happy-dom test alike. */
const BUILT_IN_TEXTS = { hu: huText, en: enText } as const

/**
 * Makes the built-in `<code>.yml` the active language until the running test finishes, then puts
 * back the one before (the tests' Hungarian, `i18n-test-setup.ts`). Call it from a test.
 */
export function useBuiltInLanguage(code: keyof typeof BUILT_IN_TEXTS): void {
  const result = parseLanguageFile(BUILT_IN_TEXTS[code])
  if (!result.ok) throw new Error(`${code}.yml: ${result.error}`)
  const before = activeLanguage()
  setLanguage({ code, ...result.file })
  onTestFinished(() => {
    setLanguage(before)
  })
}
