import { describe, expect, it } from 'vitest'
import { hostRefusal, isRefusalCode, refusalText } from './decision-refusal.js'
import { activeLanguage, setLanguage } from './i18n.js'

describe('hostRefusal', () => {
  it('names the host refusal by its code, with the English reason for the log', () => {
    expect(hostRefusal('host-not-running')).toEqual({ ok: false, code: 'host-not-running', reason: 'The daemon is not running now.' })
    expect(hostRefusal('host-no-reply')).toEqual({ ok: false, code: 'host-no-reply', reason: 'The daemon did not answer in time.' })
    expect(hostRefusal('host-exited')).toEqual({ ok: false, code: 'host-exited', reason: 'The daemon stopped before it answered.' })
  })
})

describe('isRefusalCode', () => {
  it('knows the codes of the core, the daemon and the host, and nothing else', () => {
    for (const code of ['unreadable-request', 'missing-answer', 'request-closed', 'request-released', 'host-exited']) {
      expect(isRefusalCode(code), code).toBe(true)
    }
    for (const bad of ['', 'nope', 'constructor', 'toString', 3, undefined]) expect(isRefusalCode(bad), String(bad)).toBe(false)
  })
})

describe('refusalText', () => {
  it('shows a refusal in the active language, by its code', () => {
    expect(refusalText({ code: 'request-closed' })).toBe('Ez a kérés már lezárult.')
    expect(refusalText({ code: 'host-no-reply' })).toBe('A daemon nem válaszolt időben.')
    expect(refusalText({ code: 'plan-approval-unsupported' })).toBe('Tervet a hookból nem lehet jóváhagyni (Claude Code-korlát).')
  })

  it('names the question it is about', () => {
    expect(refusalText({ code: 'missing-answer', subject: 'Mi a kedvenc színed?' })).toBe('Hiányzik a válasz: „Mi a kedvenc színed?”')
    expect(refusalText({ code: 'unknown-question', subject: 'Nincs ilyen' })).toBe('Nincs ilyen kérdés: „Nincs ilyen”')
  })

  it('follows a language set later', () => {
    const before = activeLanguage()
    try {
      setLanguage({ code: 'en', name: 'English', messages: { 'refusal.request-closed': 'This request is already closed.' } })
      expect(refusalText({ code: 'request-closed' })).toBe('This request is already closed.')
    } finally {
      setLanguage(before)
    }
  })
})
