import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import enText from '../languages/en.yml?raw'
import huText from '../languages/hu.yml?raw'
import { REFERENCE_LANGUAGE, builtInProblems, exampleFile, messageKeysModule, parseLanguageFile, type LanguageFile } from './language-file.js'

const BUILT_INS = [
  { code: 'hu', text: huText },
  { code: 'en', text: enText },
]

/** The parsed file, or the test fails with the reason. */
function parsed(text: string): LanguageFile {
  const result = parseLanguageFile(text)
  if (!result.ok) throw new Error(result.error)
  return result.file
}

/** An invented pair of files that pass every check; each test breaks one thing. */
const EN = ['name: "English"', 'messages:', '  a.plain: "Open"', '  a.named: "Hello, {name}"', '  a.count:', '    one: "{count} session"', '    other: "{count} sessions"'].join('\n')
const HU = ['name: "Magyar"', 'messages:', '  a.plain: "Megnyitás"', '  a.named: "Szia, {name}"', '  a.count:', '    other: "{count} session"'].join('\n')

describe('parseLanguageFile', () => {
  it('reads the name and every message', () => {
    expect(parsed(EN)).toEqual({
      name: 'English',
      messages: { 'a.plain': 'Open', 'a.named': 'Hello, {name}', 'a.count': { one: '{count} session', other: '{count} sessions' } },
    })
  })

  it('reads every value as text, so YAML never turns one into a boolean, a number or null', () => {
    const file = parsed(['name: 12', 'messages:', '  a: yes', '  b: 3', '  c: true', '  d: null', '  e: 0x1F'].join('\n'))
    expect(file).toEqual({ name: '12', messages: { a: 'yes', b: '3', c: 'true', d: 'null', e: '0x1F' } })
  })

  it('keeps the text of a quoted value whole, a colon, a hash and a brace at the start included', () => {
    const file = parsed(['name: "X"', 'messages:', '  a: "Key: value # not a comment"', '  b: "{count} left"', '  c: "line\\nbreak"'].join('\n'))
    expect(file.messages).toEqual({ a: 'Key: value # not a comment', b: '{count} left', c: 'line\nbreak' })
  })

  it('refuses a file that is not YAML', () => {
    const result = parseLanguageFile('name: "X"\nmessages:\n  a: "open\n')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/^not valid YAML: /)
  })

  it('refuses a key given twice', () => {
    const result = parseLanguageFile('name: "X"\nmessages:\n  a: "one"\n  a: "two"\n')
    expect(result.ok).toBe(false)
  })

  it('refuses a text that YAML reads as a mapping, the mistake of an unquoted "{count} …"', () => {
    expect(parseLanguageFile('name: "X"\nmessages:\n  a: {count} left\n').ok).toBe(false)
  })

  it('says what is missing or malformed', () => {
    const error = (text: string): string | undefined => {
      const result = parseLanguageFile(text)
      return result.ok ? undefined : result.error
    }
    expect(error('- a\n- b\n')).toBe('the file is not a mapping with "name" and "messages"')
    expect(error('')).toBe('the file is not a mapping with "name" and "messages"')
    expect(error('messages:\n  a: "x"\n')).toBe('"name" is missing or empty')
    expect(error('name: "  "\nmessages:\n  a: "x"\n')).toBe('"name" is missing or empty')
    expect(error('name: "X"\n')).toBe('"messages" is missing or not a mapping')
    expect(error('name: "X"\nmessages: "none"\n')).toBe('"messages" is missing or not a mapping')
    expect(error('name: "X"\nlanguage: "fr"\nmessages:\n  a: "x"\n')).toBe('unknown top-level key "language" (only "name" and "messages")')
    expect(error('name: "X"\nmessages:\n  a: ""\n')).toBe('message "a" is empty')
    expect(error('name: "X"\nmessages:\n  a:\n    one: "x"\n')).toBe('message "a" is a plural mapping without the "other" form')
    expect(error('name: "X"\nmessages:\n  a:\n    single: "x"\n    other: "y"\n')).toMatch(/^message "a" has an unknown plural form "single"/)
    expect(error('name: "X"\nmessages:\n  a:\n    - "x"\n')).toBe('message "a" is neither a text nor a mapping of plural forms')
    expect(error('name: "X"\nmessages:\n  a:\n    other: ""\n')).toBe('message "a" is empty')
  })

  it('trims the name', () => {
    expect(parsed('name: "  Français "\nmessages:\n  a: "x"\n').name).toBe('Français')
  })
})

describe('builtInProblems', () => {
  it('finds nothing in the built-in files', () => {
    expect(builtInProblems(BUILT_INS)).toEqual([])
  })

  it('finds nothing in a pair that passes every check', () => {
    expect(builtInProblems([{ code: 'hu', text: HU }, { code: 'en', text: EN }])).toEqual([])
  })

  it('reports a file that does not parse', () => {
    const problems = builtInProblems([{ code: 'hu', text: 'name: "Magyar"\nmessages: [' }, { code: 'en', text: EN }])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^hu\.yml: not valid YAML: /)
  })

  it('reports a missing reference file', () => {
    expect(builtInProblems([{ code: 'hu', text: HU }])).toEqual(['en.yml is missing'])
  })

  it('reports a key that is missing, and one the reference does not have', () => {
    const hu = HU.replace('  a.plain: "Megnyitás"', '  a.other: "Más"')
    expect(builtInProblems([{ code: 'hu', text: hu }, { code: 'en', text: EN }])).toEqual([
      'hu.yml: message "a.plain" is missing',
      'hu.yml: message "a.other" is not in en.yml',
    ])
  })

  it("reports a key whose placeholders differ from the reference's", () => {
    const hu = HU.replace('Szia, {name}', 'Szia, {nev}')
    expect(builtInProblems([{ code: 'hu', text: hu }, { code: 'en', text: EN }])).toEqual([
      'hu.yml: message "a.named" has the placeholders {nev}, en.yml {name}',
    ])
    const dropped = HU.replace('Szia, {name}', 'Szia')
    expect(builtInProblems([{ code: 'hu', text: dropped }, { code: 'en', text: EN }])).toEqual([
      'hu.yml: message "a.named" has the placeholders {}, en.yml {name}',
    ])
  })

  it('reports a plural in one file that is a plain text in the other', () => {
    const hu = HU.replace('  a.count:\n    other: "{count} session"', '  a.count: "{count} session"')
    expect(builtInProblems([{ code: 'hu', text: hu }, { code: 'en', text: EN }])).toEqual([
      'hu.yml: message "a.count" is not a plural mapping, unlike en.yml',
    ])
  })

  it('reports a malformed plural entry', () => {
    const hu = HU.replace('    other: "{count} session"', '    one: "{count} session"')
    expect(builtInProblems([{ code: 'hu', text: hu }, { code: 'en', text: EN }])).toEqual([
      'hu.yml: message "a.count" is a plural mapping without the "other" form',
    ])
  })

  it('reports an en or an em dash in hu.yml, and not in en.yml', () => {
    for (const dash of ['\u2013', '\u2014']) {
      const hu = HU.replace('Megnyitás', `Megnyitás ${dash} most`)
      expect(builtInProblems([{ code: 'hu', text: hu }, { code: 'en', text: EN }])).toEqual([
        'hu.yml: message "a.plain" has an en or em dash; use a comma or a new sentence',
      ])
      const en = EN.replace('"Open"', `"Open ${dash} now"`)
      expect(builtInProblems([{ code: 'hu', text: HU }, { code: 'en', text: en }])).toEqual([])
    }
  })

  it('reports the real hu.yml broken in each way', () => {
    const broken = huText.replace('setup.save: "Mentés"', 'setup.save: "Mentés \u2013 most {what}"')
    expect(builtInProblems([{ code: 'hu', text: broken }, { code: 'en', text: enText }])).toEqual([
      'hu.yml: message "setup.save" has the placeholders {what}, en.yml {}',
      'hu.yml: message "setup.save" has an en or em dash; use a comma or a new sentence',
    ])
    // `\r?`: a checkout with `core.autocrlf` (the Windows CI runner) gives the file CRLF line ends.
    const missing = huText.replace(/^ {2}setup\.save: .*\r?\n/m, '')
    expect(missing).not.toBe(huText)
    expect(builtInProblems([{ code: 'hu', text: missing }, { code: 'en', text: enText }])).toEqual(['hu.yml: message "setup.save" is missing'])
  })
})

describe('exampleFile', () => {
  const english = parsed(enText)
  const example = exampleFile(english)

  it('has every English message, and reads back as a language file', () => {
    const back = parsed(example)
    expect(back.messages).toEqual(english.messages)
    expect(back.name).toBe('English (example)')
  })

  it('starts with how to make a language of it', () => {
    const header = example.slice(0, example.indexOf('name:'))
    expect(header).toMatch(/^# /)
    expect(header).toContain('fr.yml')
    expect(header).toContain('"name"')
    expect(header).toContain('{placeholder}')
    expect(header).toContain('shown in English')
  })

  it('quotes every text', () => {
    for (const line of example.split('\n').filter((row) => /^ {2,}\S+: /.test(row))) expect(line).toMatch(/: ".*"$/)
  })
})

describe('messageKeysModule', () => {
  it('is what the committed src/shared/message-keys.ts holds (else run scripts/make-message-keys.mjs)', () => {
    const committed = readFileSync(new URL('../shared/message-keys.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    expect(committed).toBe(messageKeysModule(parsed(enText)))
  })

  it('gives each key its placeholder values, count as a number, in key order', () => {
    const text = messageKeysModule(parsed(EN))
    expect(text).toContain(
      ["  'a.count': { count: number }", "  'a.named': { name: string | number }", "  'a.plain': undefined"].join('\n'),
    )
    expect(text).toContain('export type MessageKey = keyof MessageParams')
  })

  it('is made from the reference language', () => {
    expect(REFERENCE_LANGUAGE).toBe('en')
  })
})
