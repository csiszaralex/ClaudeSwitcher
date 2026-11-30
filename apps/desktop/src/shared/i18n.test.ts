import { afterEach, describe, expect, it } from 'vitest'
import {
  activeLanguage,
  formatNumber,
  formatMessage,
  isPlural,
  placeholdersOf,
  readLanguage,
  readMessage,
  setLanguage,
  t,
  type Language,
} from './i18n.js'

/** An invented language: the keys are the tests' own, the texts plain English. */
const TEST_LANGUAGE: Language = {
  code: 'en',
  name: 'Test',
  messages: {
    plain: 'Open',
    greeting: 'Hello, {name}!',
    twice: '{name} and {name}',
    sessions: { one: '{count} session waits', other: '{count} sessions wait' },
    onlyOther: { other: '{count} vár' },
    braces: 'a {not a placeholder} and {1x} stay',
  },
}

describe('readMessage', () => {
  it('takes a text, and a plural mapping with "other"', () => {
    expect(readMessage('Open')).toBe('Open')
    expect(readMessage({ one: 'a', other: 'b' })).toEqual({ one: 'a', other: 'b' })
    expect(readMessage({ other: 'b' })).toEqual({ other: 'b' })
    expect(readMessage({ zero: 'z', one: 'a', two: 'c', few: 'd', many: 'e', other: 'b' })).toEqual({
      zero: 'z',
      one: 'a',
      two: 'c',
      few: 'd',
      many: 'e',
      other: 'b',
    })
  })

  it('says why a malformed plural is none', () => {
    expect(readMessage({ one: 'a' })).toEqual({ error: 'is a plural mapping without the "other" form' })
    expect(readMessage({ other: 'b', single: 'a' })).toEqual({
      error: 'has an unknown plural form "single" (known: zero, one, two, few, many, other)',
    })
    expect(readMessage({ other: 3 })).toEqual({ error: 'has a plural form "other" that is not a text' })
    expect(readMessage({ other: { one: 'a' } })).toEqual({ error: 'has a plural form "other" that is not a text' })
  })

  it('says why a value that is neither is none', () => {
    for (const bad of [3, null, undefined, ['a'], true]) {
      expect(readMessage(bad)).toEqual({ error: 'is neither a text nor a mapping of plural forms' })
    }
  })
})

describe('placeholdersOf', () => {
  it('lists each placeholder once, sorted', () => {
    expect(placeholdersOf('{b} {a} {b}')).toEqual(['a', 'b'])
    expect(placeholdersOf('Open')).toEqual([])
  })

  it('counts only a letter followed by letters and digits as a placeholder', () => {
    expect(placeholdersOf('a {not a placeholder} {1x} {} {x1}')).toEqual(['x1'])
  })

  it('gives a plural message the placeholders of all its forms, and count', () => {
    expect(placeholdersOf({ one: 'one session', other: '{count} sessions of {name}' })).toEqual(['count', 'name'])
    expect(placeholdersOf({ other: 'sessions' })).toEqual(['count'])
  })
})

describe('isPlural', () => {
  it('tells a plural mapping from a text', () => {
    expect(isPlural({ other: 'x' })).toBe(true)
    expect(isPlural('x')).toBe(false)
  })
})

describe('formatMessage', () => {
  it('fills in every placeholder, as often as it appears', () => {
    expect(formatMessage(TEST_LANGUAGE, 'greeting', { name: 'Ada' })).toBe('Hello, Ada!')
    expect(formatMessage(TEST_LANGUAGE, 'twice', { name: 'Ada' })).toBe('Ada and Ada')
    expect(formatMessage(TEST_LANGUAGE, 'plain')).toBe('Open')
  })

  it('writes a number as it is', () => {
    expect(formatMessage(TEST_LANGUAGE, 'greeting', { name: 3 })).toBe('Hello, 3!')
  })

  it('leaves a placeholder without a value, and braces that are no placeholder, as written', () => {
    expect(formatMessage(TEST_LANGUAGE, 'greeting')).toBe('Hello, {name}!')
    expect(formatMessage(TEST_LANGUAGE, 'braces', { not: 'x' })).toBe('a {not a placeholder} and {1x} stay')
  })

  it("picks the plural form by count with the language's rules", () => {
    expect(formatMessage(TEST_LANGUAGE, 'sessions', { count: 1 })).toBe('1 session waits')
    expect(formatMessage(TEST_LANGUAGE, 'sessions', { count: 0 })).toBe('0 sessions wait')
    expect(formatMessage(TEST_LANGUAGE, 'sessions', { count: 2 })).toBe('2 sessions wait')
  })

  it('takes "other" for a form the message lacks, so Hungarian needs only "other"', () => {
    const hungarian: Language = { ...TEST_LANGUAGE, code: 'hu' }
    expect(formatMessage(hungarian, 'onlyOther', { count: 1 })).toBe('1 vár')
    expect(formatMessage(hungarian, 'onlyOther', { count: 5 })).toBe('5 vár')
  })

  it('takes "other" without a numeric count', () => {
    expect(formatMessage(TEST_LANGUAGE, 'sessions')).toBe('{count} sessions wait')
    expect(formatMessage(TEST_LANGUAGE, 'sessions', { count: '1' })).toBe('1 sessions wait')
  })

  it('reads the plural rules of a code the runtime does not know as English', () => {
    const unknown: Language = { ...TEST_LANGUAGE, code: 'not a tag' }
    expect(formatMessage(unknown, 'sessions', { count: 1 })).toBe('1 session waits')
  })

  it('reads a key the language lacks as the key', () => {
    expect(formatMessage(TEST_LANGUAGE, 'missing.key')).toBe('missing.key')
  })
})

describe('t', () => {
  const before = activeLanguage()
  afterEach(() => {
    setLanguage(before)
  })

  it('uses the active language, and the one set later from then on', () => {
    expect(t('setup.title.all')).toBe('Beállítások')
    setLanguage({ code: 'en', name: 'English', messages: { 'setup.title.all': 'Settings' } })
    expect(t('setup.title.all')).toBe('Settings')
    expect(activeLanguage().name).toBe('English')
  })

  it('fails the type check on a key en.yml lacks, and on missing or extra values', () => {
    // @ts-expect-error: not a key of en.yml (`message-keys.ts`)
    expect(t('setup.noSuchKey')).toBe('setup.noSuchKey')
    // @ts-expect-error: the message takes `{ error }`
    t('setup.loadFailed')
    // @ts-expect-error: the message takes `{ error }`, not `{ reason }`
    t('setup.loadFailed', { reason: 'x' })
    // @ts-expect-error: the message takes no values
    t('setup.save', { error: 'x' })
    // @ts-expect-error: a plural message's count is a number
    t('integration.stale.missing', { count: '2' })
  })

  it('fills in the values and picks the plural form', () => {
    setLanguage({ code: 'en', name: 'English', messages: { 'integration.stale.missing': { one: '{count} missing hook', other: '{count} missing hooks' } } })
    expect(t('integration.stale.missing', { count: 1 })).toBe('1 missing hook')
    expect(t('integration.stale.missing', { count: 2 })).toBe('2 missing hooks')
  })
})

describe('formatNumber', () => {
  const before = activeLanguage()
  afterEach(() => {
    setLanguage(before)
  })

  it('groups the digits the way the active language does', () => {
    expect(formatNumber(12345)).toMatch(/^12\s345$/)
    setLanguage({ ...TEST_LANGUAGE, code: 'en' })
    expect(formatNumber(12345)).toBe('12,345')
    setLanguage({ ...TEST_LANGUAGE, code: 'not a tag' })
    expect(formatNumber(12345)).toBe('12,345')
  })
})

describe('readLanguage', () => {
  it('takes a language as IPC carries it', () => {
    expect(readLanguage(structuredClone(TEST_LANGUAGE))).toEqual(TEST_LANGUAGE)
  })

  it('rejects any malformed part', () => {
    expect(readLanguage({ ...TEST_LANGUAGE, code: 3 })).toBeUndefined()
    expect(readLanguage({ ...TEST_LANGUAGE, name: undefined })).toBeUndefined()
    expect(readLanguage({ ...TEST_LANGUAGE, messages: [] })).toBeUndefined()
    expect(readLanguage({ ...TEST_LANGUAGE, messages: { a: 3 } })).toBeUndefined()
    expect(readLanguage({ ...TEST_LANGUAGE, messages: { a: { one: 'x' } } })).toBeUndefined()
    for (const bad of [null, undefined, 'hu', []]) expect(readLanguage(bad)).toBeUndefined()
  })
})
