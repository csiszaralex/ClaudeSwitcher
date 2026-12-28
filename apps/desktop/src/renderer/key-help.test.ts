import { describe, expect, it } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import { ACTION_BUTTONS } from './decision-actions.js'
import { isKeyHelpKey, keyHelpGroups, panelLetters } from './key-help.js'
import { RULES_KEY } from './settings-keys.js'
import { TODO_KEY } from './todo-mark.js'

const key = (overrides: Partial<{ key: string; repeat: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({
  key: '?',
  repeat: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...overrides,
})

describe('isKeyHelpKey', () => {
  it('takes a plain ?, with or without Shift (it is Shift+, on the Hungarian layout)', () => {
    expect(isKeyHelpKey(key())).toBe(true)
    // A keydown event carries Shift; the predicate does not read it.
    const shifted = { ...key(), shiftKey: true }
    expect(isKeyHelpKey(shifted)).toBe(true)
  })

  it('refuses a held ?, Ctrl, Alt (AltGr) or Meta, and any other key', () => {
    expect(isKeyHelpKey(key({ repeat: true }))).toBe(false)
    expect(isKeyHelpKey(key({ ctrlKey: true }))).toBe(false)
    expect(isKeyHelpKey(key({ altKey: true }))).toBe(false)
    expect(isKeyHelpKey(key({ ctrlKey: true, altKey: true }))).toBe(false)
    expect(isKeyHelpKey(key({ metaKey: true }))).toBe(false)
    expect(isKeyHelpKey(key({ key: '/' }))).toBe(false)
    expect(isKeyHelpKey(key({ key: ',' }))).toBe(false)
  })

  it('is no decision panel letter', () => {
    const letters = Object.values(ACTION_BUTTONS).flatMap((buttons) => buttons.map((button) => button.key))
    expect(letters.length).toBeGreaterThan(0)
    expect(letters.some((letter) => isKeyHelpKey(key({ key: letter })))).toBe(false)
  })
})

describe('the help', () => {
  it("names the decision panel's letters once each, upper case, in the button order", () => {
    expect(panelLetters()).toBe('A D S P G I E O')
  })

  it('fills its placeholders from their homes: the search keys, the hold time and the due tag', () => {
    const list = keyHelpGroups()[0]
    expect(list?.title).toBe('A lista')
    expect(list?.lines).toContainEqual({ keys: '/ vagy Ctrl+K', text: 'keresés' })
    expect(list?.lines).toContainEqual({ keys: 'Shift+A', text: 'automatikus engedélyezés: 3 mp nyomva tartva be, egy nyomással ki' })
    expect(list?.lines).toContainEqual({
      keys: 'Delete, Backspace',
      text: 'előbb a ✓ és a „teendő” jelölés levétele, utána kizárás a listából, vagy visszahozás',
    })
  })

  it('names Delete and Backspace as one key, and Shift with either for the time bar', () => {
    const keys = keyHelpGroups()[0]?.lines.map((line) => line.keys)
    expect(keys).toContain('Delete, Backspace')
    expect(keys).toContain('Shift+Delete, Shift+Backspace')
    expect(keys).not.toContain('Delete')
    expect(keys).not.toContain('Backspace')
  })

  it('names the to-do key from its home, upper case as on the keyboard', () => {
    expect(keyHelpGroups()[0]?.lines).toContainEqual({ keys: TODO_KEY.toUpperCase(), text: 'teendő jelölés: egyszeri, tartós, nincs' })
    expect(TODO_KEY.toUpperCase()).toBe('T')
  })

  it('names the settings chord and the rules key in the list group, the rules key from its home', () => {
    const lines = keyHelpGroups()[0]?.lines
    expect(lines).toContainEqual({ keys: 'Ctrl+,', text: 'beállítások' })
    expect(lines).toContainEqual({ keys: RULES_KEY.toUpperCase(), text: 'a sor projektjének szabályai' })
    expect(RULES_KEY.toUpperCase()).toBe('R')
    useBuiltInLanguage('en')
    expect(keyHelpGroups()[0]?.lines).toContainEqual({ keys: 'R', text: "the rules of the row's project" })
  })

  it("names → on the list and in the peek, and the background tasks view's keys in a group after the peek", () => {
    const groups = keyHelpGroups()
    expect(groups[0]?.lines).toContainEqual({ keys: '→', text: 'a session háttérfeladatai, ha futnak' })
    expect(groups[2]?.title).toBe('Betekintés')
    expect(groups[2]?.lines).toContainEqual({ keys: '→', text: 'a session háttérfeladatai, ha futnak' })
    expect(groups[3]).toEqual({
      title: 'Háttérfeladatok',
      lines: [
        { keys: '←, Esc', text: 'vissza oda, ahonnan megnyitottad' },
        { keys: '↑ ↓', text: 'a feladatok között' },
        { keys: 'PageUp PageDown Home End', text: 'a kimenet görgetése' },
        { keys: 'Enter', text: 'ugrás a sessionhöz' },
        { keys: 'Delete', text: 'a kijelölt Bash-feladat leállítása, megerősítés után' },
      ],
    })
  })

  it('has every group and line in English too', () => {
    const hungarian = keyHelpGroups()
    useBuiltInLanguage('en')
    const english = keyHelpGroups()
    expect(english.map((group) => group.title)).toEqual(['The list', 'Search', 'Peek', 'Background tasks', 'Decision panel', 'Question'])
    expect(english.map((group) => group.lines.length)).toEqual(hungarian.map((group) => group.lines.length))
    expect(english[0]?.lines).toContainEqual({ keys: '/ or Ctrl+K', text: 'search' })
  })
})
