// Writes `src/shared/message-keys.ts`, the message keys of `src/languages/en.yml` and the values each
// takes (`messageKeysModule` in `src/main/language-file.ts`), which type the GUI's `t`. Run it from
// `apps/desktop` after changing the messages of en.yml: `node scripts/make-message-keys.mjs`. The
// output is committed, and the build fails until the committed file is what en.yml gives
// (`electron.vite.config.ts`).
//
// Node runs the TypeScript itself (type stripping). Its relative imports name `.js` files, as the
// bundler wants; the hook below resolves such an import to the `.ts` file next to it.
import { readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith('.') || !specifier.endsWith('.js')) return nextResolve(specifier, context)
    try {
      return nextResolve(specifier, context)
    } catch {
      return nextResolve(`${specifier.slice(0, -'.js'.length)}.ts`, context)
    }
  },
})

const { messageKeysModule, parseLanguageFile } = await import('../src/main/language-file.ts')
const result = parseLanguageFile(readFileSync(new URL('../src/languages/en.yml', import.meta.url), 'utf8'))
if (!result.ok) {
  console.error(`en.yml: ${result.error}`)
  process.exit(1)
}
const text = messageKeysModule(result.file)
writeFileSync(new URL('../src/shared/message-keys.ts', import.meta.url), text)
console.log(`wrote src/shared/message-keys.ts (${Object.keys(result.file.messages).length} keys)`)
