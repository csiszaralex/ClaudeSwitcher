// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { activeLanguage, setLanguage, t, type Language } from '../shared/i18n.js'
import { adoptLanguage, loadLanguage, useLanguageChanges } from './language.js'

const before = activeLanguage()
afterEach(() => {
  setLanguage(before)
  vi.restoreAllMocks()
})

/** An invented language with one message the tests read back. */
const ENGLISH: Language = { code: 'en', name: 'English', messages: { 'setup.save': 'Save' } }

describe('adoptLanguage', () => {
  it("makes the language the page's, with its lang attribute", () => {
    expect(adoptLanguage(structuredClone(ENGLISH))).toBe(true)
    expect(t('setup.save')).toBe('Save')
    expect(document.documentElement.lang).toBe('en')
  })

  it('logs a malformed language and keeps the one before', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(adoptLanguage({ code: 'en', name: 'English', messages: { 'setup.save': 3 } })).toBe(false)
    expect(t('setup.save')).toBe('Mentés')
    expect(error).toHaveBeenCalledOnce()
  })
})

describe('loadLanguage', () => {
  it('adopts the language the main process answers', async () => {
    await loadLanguage(() => Promise.resolve(ENGLISH))
    expect(t('setup.save')).toBe('Save')
  })

  it('never rejects: a failed request is logged and the page renders with the language before', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(loadLanguage(() => Promise.reject(new Error('gone')))).resolves.toBeUndefined()
    expect(t('setup.save')).toBe('Mentés')
    expect(error).toHaveBeenCalledOnce()
  })
})

describe('useLanguageChanges', () => {
  it('adopts every pushed language and changes its value with each, so the page draws again', () => {
    let push: ((raw: unknown) => void) | undefined
    const unsubscribe = vi.fn()
    const subscribe = vi.fn((callback: (raw: unknown) => void) => {
      push = callback
      return unsubscribe
    })
    const { result, unmount } = renderHook(() => useLanguageChanges(subscribe))
    const first = result.current
    act(() => {
      push?.(structuredClone(ENGLISH))
    })
    expect(t('setup.save')).toBe('Save')
    expect(result.current).not.toBe(first)
    const second = result.current
    act(() => {
      push?.(structuredClone(ENGLISH))
    })
    expect(result.current).not.toBe(second)
    unmount()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('ignores a malformed push', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let push: ((raw: unknown) => void) | undefined
    const { result } = renderHook(() =>
      useLanguageChanges((callback) => {
        push = callback
        return () => undefined
      }),
    )
    const first = result.current
    act(() => {
      push?.('not a language')
    })
    expect(result.current).toBe(first)
    expect(t('setup.save')).toBe('Mentés')
  })
})
