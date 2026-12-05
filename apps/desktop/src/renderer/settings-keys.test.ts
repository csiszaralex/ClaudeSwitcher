import { describe, expect, it } from 'vitest'
import { isRulesKey, isSettingsChord, RULES_KEY } from './settings-keys.js'

const NONE = { ctrlKey: false, altKey: false, metaKey: false, shiftKey: false }
const CTRL = { ...NONE, ctrlKey: true }

describe('isSettingsChord', () => {
  it('is Ctrl with the comma character', () => {
    expect(isSettingsChord({ key: ',', code: 'Comma', ...CTRL })).toBe(true)
    // The character decides, not the position: the same key on another layout is another character.
    expect(isSettingsChord({ key: ',', code: 'KeyW', ...CTRL })).toBe(true)
    expect(isSettingsChord({ key: 'w', code: 'Comma', ...CTRL })).toBe(false)
  })

  it('falls back to the position only when the key is no single character', () => {
    for (const key of ['Process', 'Unidentified', 'Dead']) {
      expect(isSettingsChord({ key, code: 'Comma', ...CTRL }), key).toBe(true)
      expect(isSettingsChord({ key, code: 'KeyK', ...CTRL }), key).toBe(false)
    }
  })

  it('needs Ctrl, and refuses Alt (AltGr), Meta and Shift', () => {
    expect(isSettingsChord({ key: ',', code: 'Comma', ...NONE })).toBe(false)
    expect(isSettingsChord({ key: ',', code: 'Comma', ...CTRL, altKey: true })).toBe(false)
    expect(isSettingsChord({ key: ',', code: 'Comma', ...CTRL, metaKey: true })).toBe(false)
    expect(isSettingsChord({ key: '?', code: 'Comma', ...CTRL, shiftKey: true })).toBe(false)
  })
})

describe('isRulesKey', () => {
  it('is r or R without a modifier', () => {
    expect(RULES_KEY).toBe('r')
    expect(isRulesKey({ key: 'r', ...NONE })).toBe(true)
    expect(isRulesKey({ key: 'R', ...NONE })).toBe(true)
  })

  it('refuses Ctrl, Alt (AltGr), Meta and Shift, and other letters', () => {
    expect(isRulesKey({ key: 'r', ...CTRL })).toBe(false)
    expect(isRulesKey({ key: 'r', ...NONE, altKey: true })).toBe(false)
    expect(isRulesKey({ key: 'r', ...NONE, metaKey: true })).toBe(false)
    expect(isRulesKey({ key: 'R', ...NONE, shiftKey: true })).toBe(false)
    expect(isRulesKey({ key: 't', ...NONE })).toBe(false)
  })
})
