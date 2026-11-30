// The desktop tests' language (`vitest.config.ts` `setupFiles`): every test file starts with the
// built-in Hungarian active (`shared/i18n.ts` `setLanguage`), read by the app's own loader, so a
// test that pins a Hungarian text renders it in Hungarian. A test of another language sets it
// itself, through `setLanguage` or `formatMessage`.
import { setLanguage } from '../shared/i18n.js'
import huText from '../languages/hu.yml?raw'
import { parseLanguageFile } from './language-file.js'

const hungarian = parseLanguageFile(huText)
if (!hungarian.ok) throw new Error(`hu.yml: ${hungarian.error}`)
setLanguage({ code: 'hu', ...hungarian.file })
