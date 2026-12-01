import { describe, expect, it } from 'vitest'
import { agentLabel, shortModelName } from './agent-label.js'

describe('shortModelName', () => {
  it('names the family and the version', () => {
    expect(shortModelName('claude-opus-5-5')).toBe('Opus 5.5')
    expect(shortModelName('claude-sonnet-5-5-20261001')).toBe('Sonnet 5.5')
    expect(shortModelName('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
    expect(shortModelName('claude-opus-5')).toBe('Opus 5')
    expect(shortModelName('claude-fable-5-2')).toBe('Fable 5.2')
  })

  it('shows an id that does not fit the pattern raw', () => {
    for (const id of ['claude-opus-5-5[1m]', 'claude-3-5-sonnet-20240620', 'gpt-9', 'claude-opus', 'Claude-Opus-5-5', '']) {
      expect(shortModelName(id)).toBe(id)
    }
  })
})

describe('agentLabel', () => {
  it('joins the short model name and the effort, raw, with the raw id in the tooltip', () => {
    expect(agentLabel({ model: 'claude-opus-5-5', effort: 'medium' })).toEqual({
      text: 'Opus 5.5 · medium',
      title: 'A session fő agentjének modellje (claude-opus-5-5) és gondolkodási szintje.',
    })
    expect(agentLabel({ model: 'claude-opus-5-5', effort: 'xhigh' })?.text).toBe('Opus 5.5 · xhigh')
  })

  it('shows only the model without an effort', () => {
    expect(agentLabel({ model: 'claude-sonnet-5-5' })?.text).toBe('Sonnet 5.5')
    expect(agentLabel({ model: 'claude-sonnet-5-5', effort: '' })?.text).toBe('Sonnet 5.5')
  })

  it('gives nothing without a model', () => {
    expect(agentLabel(undefined)).toBeUndefined()
    expect(agentLabel({})).toBeUndefined()
    expect(agentLabel({ model: '', effort: 'medium' })).toBeUndefined()
    expect(agentLabel({ effort: 'medium' })).toBeUndefined()
  })
})
