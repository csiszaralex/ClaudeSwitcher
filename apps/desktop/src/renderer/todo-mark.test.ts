import { describe, expect, it } from 'vitest'
import { useBuiltInLanguage } from '../main/language-testing.js'
import { ACTION_BUTTONS } from './decision-actions.js'
import { isTodoKey, nextTodoState, TODO_KEY, todoTag } from './todo-mark.js'

const key = (name: string, extra: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
  key: name,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...extra,
})

describe('isTodoKey', () => {
  it('is a plain t, and T with Caps Lock', () => {
    expect(isTodoKey(key('t'))).toBe(true)
    expect(isTodoKey(key('T'))).toBe(true)
  })

  it('is not with a modifier, or another key', () => {
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey'] as const) {
      expect(isTodoKey(key('t', { [modifier]: true }))).toBe(false)
    }
    for (const other of ['a', 'd', 'Tab', ' ', 'Enter']) expect(isTodoKey(key(other))).toBe(false)
  })

  it('is no letter of the decision panel, so with a panel open it only marks the row', () => {
    const letters = Object.values(ACTION_BUTTONS).flatMap((buttons) => buttons.map((button) => button.key))
    expect(letters).not.toContain(TODO_KEY)
  })
})

describe('nextTodoState', () => {
  const SHOWN = 1_000_000
  it('cycles none, one-shot, sticky, none within one opening', () => {
    expect(nextTodoState(undefined, SHOWN)).toBe('once')
    expect(nextTodoState({ mark: 'once', markedAt: SHOWN }, SHOWN)).toBe('sticky')
    expect(nextTodoState({ mark: 'once', markedAt: SHOWN + 5_000 }, SHOWN)).toBe('sticky')
    expect(nextTodoState({ mark: 'sticky', markedAt: SHOWN + 5_000 }, SHOWN)).toBe('none')
  })

  it('takes a one-shot mark from an earlier opening off at once', () => {
    expect(nextTodoState({ mark: 'once', markedAt: SHOWN - 1 }, SHOWN)).toBe('none')
    expect(nextTodoState({ mark: 'sticky', markedAt: SHOWN - 1 }, SHOWN)).toBe('none')
  })
})

describe('todoTag', () => {
  it('tells the two marks apart, in Hungarian', () => {
    expect(todoTag('once')).toEqual({
      text: 'teendő',
      title: 'Teendőnek jelölted. A következő ugrás a sessionhöz vagy a következő promptod után eltűnik. T: tartós jelölés. Ha egy korábbi megnyitáskor jelölted, a T leveszi.',
    })
    expect(todoTag('sticky')).toEqual({
      text: 'teendő 📌',
      title: 'Tartós teendőnek jelölted: csak a T veszi le, az ugrás és az új prompt nem.',
    })
  })

  it('and in English', () => {
    useBuiltInLanguage('en')
    expect(todoTag('once').text).toBe('to do')
    expect(todoTag('sticky').text).toBe('to do 📌')
    expect(todoTag('sticky').title).toBe('You marked it as a lasting to-do: only T takes it off, not a jump or a new prompt.')
  })
})
