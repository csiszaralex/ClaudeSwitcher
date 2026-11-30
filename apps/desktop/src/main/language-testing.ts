// Tests only: a built-in language made active for the running test, read by the app's own loader.
import { readFileSync } from 'node:fs'
import { onTestFinished } from 'vitest'
import { activeLanguage, setLanguage } from '../shared/i18n.js'
import { parseLanguageFile } from './language-file.js'

/**
 * Makes the built-in `<code>.yml` the active language until the running test finishes, then puts
 * back the one before (the tests' Hungarian, `i18n-test-setup.ts`). Call it from a test.
 */
export function useBuiltInLanguage(code: 'hu' | 'en'): void {
  const result = parseLanguageFile(readFileSync(new URL(`../languages/${code}.yml`, import.meta.url), 'utf8'))
  if (!result.ok) throw new Error(`${code}.yml: ${result.error}`)
  const before = activeLanguage()
  setLanguage({ code, ...result.file })
  onTestFinished(() => {
    setLanguage(before)
  })
}
