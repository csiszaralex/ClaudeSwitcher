import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tempDir } from '@claudeswitcher/core/testing'
import { afterEach, describe, expect, it } from 'vitest'
import enText from '../languages/en.yml?raw'
import { activeLanguage, setLanguage, t, type Message } from '../shared/i18n.js'
import { exampleFile, parseLanguageFile, type LanguageFile } from './language-file.js'
import {
  EXAMPLE_FILE_NAME,
  completeMessages,
  createLanguageService,
  languagesDir,
  readCustomLanguages,
  resolveLanguageCode,
} from './languages.js'

const before = activeLanguage()
afterEach(() => {
  setLanguage(before)
})

/** A French file that translates two messages, invented for the tests. */
const FRENCH = ['name: "Français"', 'messages:', '  setup.title.all: "Paramètres"', '  setup.save: "Enregistrer"'].join('\n')

function english(): LanguageFile {
  const result = parseLanguageFile(enText)
  if (!result.ok) throw new Error(result.error)
  return result.file
}

/** A `userData` directory with the given files in its languages folder. */
async function userDataWith(files: Record<string, string>): Promise<string> {
  const userData = await tempDir('cs-languages-')
  const dir = languagesDir(userData)
  await mkdir(dir, { recursive: true })
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text, 'utf8')
  return userData
}

function collect(): { lines: string[]; log: (line: string) => void } {
  const lines: string[] = []
  return {
    lines,
    log: (line) => {
      lines.push(line)
    },
  }
}

describe('languagesDir', () => {
  it('is the languages folder of userData', () => {
    expect(languagesDir(path.join('C:', 'data'))).toBe(path.join('C:', 'data', 'languages'))
  })
})

describe('readCustomLanguages', () => {
  const builtIn = new Set(['hu', 'en'])

  it('reads every <code>.yml with its code from the file name, but not example.yml', async () => {
    const userData = await userDataWith({
      'fr.yml': FRENCH,
      'pt-BR.yml': 'name: "Português"\nmessages:\n  setup.save: "Salvar"\n',
      [EXAMPLE_FILE_NAME]: exampleFile(english()),
      'notes.txt': 'not a language',
    })
    const { lines, log } = collect()
    const files = await readCustomLanguages(languagesDir(userData), builtIn, log)
    expect(files.map((file) => [file.code, file.name])).toEqual([
      ['fr', 'Français'],
      ['pt-BR', 'Português'],
    ])
    expect(files[0]?.messages['setup.save']).toBe('Enregistrer')
    expect(lines).toEqual([])
  })

  it('skips an invalid file with a log line that says why, and keeps the others', async () => {
    const userData = await userDataWith({ 'de.yml': 'name: "Deutsch"\nmessages:\n  a: {count} left\n', 'fr.yml': FRENCH })
    const { lines, log } = collect()
    const files = await readCustomLanguages(languagesDir(userData), builtIn, log)
    expect(files.map((file) => file.code)).toEqual(['fr'])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\[languages\] skipped de\.yml: /)
  })

  it('skips a file whose name is no language code, or the code of a built-in language', async () => {
    const userData = await userDataWith({ 'my language.yml': FRENCH, 'HU.yml': FRENCH, 'en.yml': FRENCH })
    const { lines, log } = collect()
    expect(await readCustomLanguages(languagesDir(userData), builtIn, log)).toEqual([])
    expect(lines.sort()).toEqual([
      '[languages] skipped HU.yml: HU is a built-in language',
      '[languages] skipped en.yml: en is a built-in language',
      '[languages] skipped my language.yml: "my language" is not a language code (for example fr or pt-BR)',
    ])
  })

  it('has none, silently, while the folder does not exist', async () => {
    const userData = await tempDir('cs-languages-')
    const { lines, log } = collect()
    expect(await readCustomLanguages(languagesDir(userData), builtIn, log)).toEqual([])
    expect(lines).toEqual([])
  })
})

describe('completeMessages', () => {
  const reference: LanguageFile = {
    name: 'English',
    messages: { plain: 'Open', named: 'Hello, {name}', counted: { one: '{count} session', other: '{count} sessions' } },
  }

  it("fills a missing message with the reference's", () => {
    const problems: unknown[] = []
    const messages = completeMessages({ name: 'Français', messages: { plain: 'Ouvrir' } }, reference, (problem) => problems.push(problem))
    expect(messages).toEqual({ plain: 'Ouvrir', named: 'Hello, {name}', counted: { one: '{count} session', other: '{count} sessions' } })
    expect(problems).toEqual([])
  })

  it('leaves out and reports a key the reference does not have', () => {
    const problems: unknown[] = []
    const messages = completeMessages({ name: 'Français', messages: { plain: 'Ouvrir', extra: 'En plus' } }, reference, (problem) => problems.push(problem))
    expect('extra' in messages).toBe(false)
    expect(problems).toEqual([{ key: 'extra', kind: 'unknown' }])
  })

  it("takes the reference's message for one with a placeholder the app does not fill in, and reports it", () => {
    const problems: unknown[] = []
    const messages = completeMessages({ name: 'Français', messages: { named: 'Bonjour, {nom}' } }, reference, (problem) => problems.push(problem))
    expect(messages['named']).toBe('Hello, {name}')
    expect(problems).toEqual([{ key: 'named', kind: 'placeholder' }])
  })

  it('takes a message that uses fewer placeholders, or a plain text for a plural one', () => {
    const own: Record<string, Message> = { named: 'Bonjour', counted: 'Des sessions' }
    const messages = completeMessages({ name: 'Français', messages: own }, reference, () => undefined)
    expect(messages['named']).toBe('Bonjour')
    expect(messages['counted']).toBe('Des sessions')
  })
})

describe('resolveLanguageCode', () => {
  const available = ['hu', 'en', 'fr', 'pt-BR']

  it('takes a chosen code that is available, whatever the system says', () => {
    expect(resolveLanguageCode('fr', available, ['hu-HU'], 'en')).toBe('fr')
    expect(resolveLanguageCode('FR', available, [], 'en')).toBe('fr')
  })

  it('follows the system for "system": the first preferred tag that names an available code, by its primary subtag', () => {
    expect(resolveLanguageCode('system', available, ['hu-HU', 'en-US'], 'en')).toBe('hu')
    expect(resolveLanguageCode('system', available, ['de-DE', 'fr-CA', 'hu'], 'en')).toBe('fr')
    expect(resolveLanguageCode('system', available, ['pt-BR'], 'en')).toBe('pt-BR')
    expect(resolveLanguageCode('system', available, ['en-GB'], 'hu')).toBe('en')
  })

  it('falls back when no preferred language is available', () => {
    expect(resolveLanguageCode('system', available, ['de-DE', 'ja'], 'en')).toBe('en')
    expect(resolveLanguageCode('system', available, [], 'hu')).toBe('hu')
  })

  it('reads a chosen code whose file is gone as "system"', () => {
    expect(resolveLanguageCode('de', available, ['hu-HU'], 'en')).toBe('hu')
    expect(resolveLanguageCode('de', available, [], 'en')).toBe('en')
  })
})

describe('createLanguageService', () => {
  it('makes the fallback language, English, active until the first apply', async () => {
    createLanguageService({ userData: await tempDir('cs-languages-'), preferred: () => [], log: () => undefined })
    expect(activeLanguage().code).toBe('en')
    expect(t('setup.save')).toBe('Save')
  })

  it('follows the system to Hungarian or English, and falls back to English', async () => {
    const userData = await tempDir('cs-languages-')
    const service = (preferred: string[]) => createLanguageService({ userData, preferred: () => preferred, log: () => undefined })
    expect(service(['hu-HU', 'en-US']).apply('system').code).toBe('hu')
    expect(service(['en-GB', 'hu-HU']).apply('system').code).toBe('en')
    expect(service(['de-DE', 'ja']).apply('system').code).toBe('en')
    expect(service(['de-DE']).apply('hu').code).toBe('hu')
  })

  it('writes example.yml with every English message, creating the folder, and rewrites it', async () => {
    const userData = await tempDir('cs-languages-')
    const service = createLanguageService({ userData, preferred: () => [], log: () => undefined })
    await service.writeExample()
    const file = path.join(languagesDir(userData), EXAMPLE_FILE_NAME)
    expect(await readFile(file, 'utf8')).toBe(exampleFile(english()))
    await writeFile(file, 'edited', 'utf8')
    await service.writeExample()
    expect(await readFile(file, 'utf8')).toBe(exampleFile(english()))
    expect(service.folder()).toBe(languagesDir(userData))
  })

  it('logs a write that fails and does not throw', async () => {
    const userData = await tempDir('cs-languages-')
    // A file where the folder should be: the folder cannot be created.
    await writeFile(languagesDir(userData), 'in the way', 'utf8')
    const { lines, log } = collect()
    const service = createLanguageService({ userData, preferred: () => [], log })
    await service.writeExample()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\[languages\] could not write example\.yml: /)
    await expect(service.ensureFolder()).rejects.toThrow()
  })

  it('offers the built-ins, then the user files by name, after a rescan', async () => {
    const userData = await userDataWith({ 'fr.yml': FRENCH, 'de.yml': 'name: "Deutsch"\nmessages:\n  setup.save: "Speichern"\n' })
    const service = createLanguageService({ userData, preferred: () => [], log: () => undefined })
    expect(service.choices()).toEqual([
      { code: 'hu', name: 'Magyar' },
      { code: 'en', name: 'English' },
    ])
    await service.rescan()
    expect(service.choices()).toEqual([
      { code: 'hu', name: 'Magyar' },
      { code: 'en', name: 'English' },
      { code: 'de', name: 'Deutsch' },
      { code: 'fr', name: 'Français' },
    ])
  })

  it('makes the language the setting means active, with English for what its file lacks', async () => {
    const userData = await userDataWith({ 'fr.yml': FRENCH })
    const service = createLanguageService({ userData, preferred: () => ['hu-HU'], log: () => undefined })
    await service.rescan()
    const french = service.apply('fr')
    expect(french.code).toBe('fr')
    expect(service.current()).toBe(french)
    expect(t('setup.save')).toBe('Enregistrer')
    expect(t('setup.showAll')).toBe('All settings')
    expect(Object.keys(french.messages).sort()).toEqual(Object.keys(english().messages).sort())
    expect(service.apply('system').code).toBe('hu')
    expect(t('setup.save')).toBe('Mentés')
  })

  it('finds a file copied into the folder at the next rescan, as the setup window loads', async () => {
    const userData = await userDataWith({})
    const service = createLanguageService({ userData, preferred: () => ['hu-HU'], log: () => undefined })
    await service.rescan()
    expect(service.apply('fr').code).toBe('hu')
    await writeFile(path.join(languagesDir(userData), 'fr.yml'), FRENCH, 'utf8')
    await service.rescan()
    expect(service.apply('fr').code).toBe('fr')
  })

  it('logs an unknown key once per file, however often the language is applied', async () => {
    const userData = await userDataWith({ 'fr.yml': `${FRENCH}\n  setup.unknownKey: "Inconnu"\n` })
    const { lines, log } = collect()
    const service = createLanguageService({ userData, preferred: () => [], log })
    await service.rescan()
    service.apply('fr')
    service.apply('fr')
    await service.rescan()
    service.apply('fr')
    expect(lines).toEqual(['[languages] fr.yml: ignored the unknown key "setup.unknownKey"'])
  })

  it('never writes anything but example.yml into the folder', async () => {
    const userData = await userDataWith({ 'fr.yml': FRENCH })
    const service = createLanguageService({ userData, preferred: () => [], log: () => undefined })
    await service.writeExample()
    await service.rescan()
    service.apply('fr')
    expect((await readdir(languagesDir(userData))).sort()).toEqual([EXAMPLE_FILE_NAME, 'fr.yml'])
  })
})
