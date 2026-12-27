import { describe, expect, it } from 'vitest'
import { ACTION_BUTTONS } from './decision-actions.js'
import { isMuteKey, MUTE_KEY } from './mute-mark.js'

const key = (name: string, extra: Partial<Record<'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey', boolean>> = {}) => ({
  key: name,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...extra,
})

describe('the mute key', () => {
  it('is n or N without a modifier', () => {
    expect(isMuteKey(key('n'))).toBe(true)
    expect(isMuteKey(key('N'))).toBe(true)
    expect(isMuteKey(key('m'))).toBe(false)
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey'] as const) expect(isMuteKey(key('n', { [modifier]: true }))).toBe(false)
  })

  it('is no letter of a decision panel button', () => {
    const letters = Object.values(ACTION_BUTTONS).flatMap((buttons) => buttons.map((button) => button.key.toLowerCase()))
    expect(letters).not.toContain(MUTE_KEY)
  })
})
