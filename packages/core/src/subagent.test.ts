import { describe, expect, it } from 'vitest'
import {
  SUBAGENT_RESUME_TOLERANCE_MS,
  SUBAGENT_SCAN_LIMIT,
  SUBAGENT_STALE_MS,
  parseSubagentMeta,
  pickRecentSubagentFiles,
  subagentFinished,
  subagentIdFromFile,
  subagentMetaFile,
  subagentTurnOpen,
  subagentWorking,
} from './subagent.js'

// Constructed meta files in the measured shape (Claude Code 2.1.30x, 2026-10-21), not real content.
const runningMeta = {
  agentType: 'general-purpose',
  description: 'Teszt hullám',
  toolUseId: 'toolu_constructed_1',
  spawnDepth: 1,
  requestShape: 'background',
  requestNonInteractive: true,
  model: 'sonnet',
}

describe('parseSubagentMeta', () => {
  it('reads the fields of a running subagent', () => {
    expect(parseSubagentMeta(runningMeta)).toEqual({
      agentType: 'general-purpose',
      description: 'Teszt hullám',
      toolUseId: 'toolu_constructed_1',
      finished: false,
    })
  })

  it('reports finished only for a literal true', () => {
    expect(parseSubagentMeta({ ...runningMeta, finished: true }).finished).toBe(true)
    expect(parseSubagentMeta({ ...runningMeta, finished: 'true' }).finished).toBe(false)
    expect(parseSubagentMeta({ ...runningMeta, finished: 1 }).finished).toBe(false)
  })

  it('flattens a multi-line description', () => {
    expect(parseSubagentMeta({ description: '  két\n  sor ' }).description).toBe('két sor')
  })

  it('treats missing or wrongly typed fields as no information, never throwing', () => {
    for (const raw of [undefined, null, 42, 'x', [], {}, { agentType: 5, description: null, toolUseId: {} }]) {
      expect(() => parseSubagentMeta(raw)).not.toThrow()
      expect(parseSubagentMeta(raw)).toEqual({ finished: false })
    }
  })
})

describe('subagentFinished', () => {
  const metaAt = 10_000_000
  const finished = { finished: true }

  it('is false while the meta does not say finished, whatever the times', () => {
    expect(subagentFinished({ finished: false }, metaAt, metaAt)).toBe(false)
    expect(subagentFinished({ finished: false }, undefined, metaAt)).toBe(false)
  })

  it('is true when the transcript was written with the meta or before it', () => {
    expect(subagentFinished(finished, metaAt, metaAt - 60_000)).toBe(true)
    expect(subagentFinished(finished, metaAt, metaAt + 177)).toBe(true)
    expect(subagentFinished(finished, metaAt, metaAt + SUBAGENT_RESUME_TOLERANCE_MS)).toBe(true)
  })

  it('is false when the transcript was written after the meta: the subagent was resumed', () => {
    expect(subagentFinished(finished, metaAt, metaAt + SUBAGENT_RESUME_TOLERANCE_MS + 1)).toBe(false)
    expect(subagentFinished(finished, metaAt, metaAt + 30 * 60_000)).toBe(false)
  })

  it('trusts the meta alone when its write time is unknown', () => {
    expect(subagentFinished(finished, undefined, metaAt + 30 * 60_000)).toBe(true)
  })
})

describe('subagentMetaFile', () => {
  it('names the meta file next to the transcript of the same subagent', () => {
    expect(subagentMetaFile('a0123456789abcdef')).toBe('agent-a0123456789abcdef.meta.json')
  })
})

describe('subagentIdFromFile', () => {
  it('takes the agent id from a transcript file name', () => {
    expect(subagentIdFromFile('agent-a13ed7046d58dcc2d.jsonl')).toBe('a13ed7046d58dcc2d')
  })

  it('ignores the meta file and anything else', () => {
    for (const name of ['agent-a1.meta.json', 'agent-.jsonl', 'other.jsonl', 'agent-a1.jsonl.tmp', 'tool-results']) {
      expect(subagentIdFromFile(name)).toBeUndefined()
    }
  })
})

describe('pickRecentSubagentFiles', () => {
  const now = 10_000_000

  it('keeps only files written within the staleness window, newest first', () => {
    const files = [
      { agentId: 'old', mtimeMs: now - SUBAGENT_STALE_MS - 1 },
      { agentId: 'mid', mtimeMs: now - 60_000 },
      { agentId: 'new', mtimeMs: now - 1_000 },
      { agentId: 'edge', mtimeMs: now - SUBAGENT_STALE_MS },
    ]
    expect(pickRecentSubagentFiles(files, now).map((f) => f.agentId)).toEqual(['new', 'mid', 'edge'])
  })

  it('looks at no more than the scan limit', () => {
    const files = Array.from({ length: 10 }, (_, i) => ({ agentId: `a${String(i)}`, mtimeMs: now - i * 1_000 }))
    const picked = pickRecentSubagentFiles(files, now)
    expect(picked).toHaveLength(SUBAGENT_SCAN_LIMIT)
    expect(picked.map((f) => f.agentId)).toEqual(['a0', 'a1', 'a2'])
  })

  it('keeps a file whose clock is slightly ahead of ours', () => {
    expect(pickRecentSubagentFiles([{ agentId: 'x', mtimeMs: now + 500 }], now)).toHaveLength(1)
  })

  it('carries extra fields through untouched', () => {
    const picked = pickRecentSubagentFiles([{ agentId: 'x', mtimeMs: now, path: '/p/x' }], now)
    expect(picked[0]?.path).toBe('/p/x')
  })
})

// Constructed subagent records in the measured shape (Claude Code 2.1.332, 2026-12-03), not real content.
const sidechain = { isSidechain: true, agentId: 'a0123456789abcdef', sessionId: 'sid-100' }
const rec = (fields: Record<string, unknown>): string => JSON.stringify({ ...sidechain, ...fields })
const apiRequest = rec({ type: 'api-request', timestamp: '2026-12-03T10:00:00.000Z' })
const toolUse = rec({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } })
const thinkingBlock = rec({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '' }] } })
const toolResult = rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_c1', content: 'kész' }] } })
const coordinatorMessage = rec({ type: 'user', isMeta: true, origin: { kind: 'coordinator' }, message: { content: 'Folytasd a teszttel.' } })
const handBack = rec({ type: 'user', toolEndsTurn: true, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_c2', content: 'ok' }] } })
const endTurn = rec({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Kész vagyok.' }] } })
const interrupted = rec({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })

describe('subagentTurnOpen', () => {
  it('is open while the subagent waits on the model after a tool_result', () => {
    expect(subagentTurnOpen([toolUse, toolResult, apiRequest])).toBe(true)
  })

  it('is open after the main agent continued it with a message', () => {
    expect(subagentTurnOpen([toolUse, handBack, coordinatorMessage, apiRequest])).toBe(true)
  })

  it('is open while the model answers with a block that does not end the turn', () => {
    expect(subagentTurnOpen([toolResult, apiRequest, thinkingBlock])).toBe(true)
    expect(subagentTurnOpen([toolResult, apiRequest, toolUse])).toBe(true)
  })

  it('is closed after a turn end, a hand-back or an interruption', () => {
    expect(subagentTurnOpen([toolResult, apiRequest, endTurn])).toBe(false)
    expect(subagentTurnOpen([toolUse, handBack])).toBe(false)
    expect(subagentTurnOpen([toolUse, interrupted])).toBe(false)
    expect(subagentTurnOpen([toolUse, rec({ type: 'user', message: { content: '[Request interrupted by user for tool use]' } })])).toBe(false)
  })

  it('is closed when the tail holds no user or assistant record, and skips broken lines', () => {
    expect(subagentTurnOpen([])).toBe(false)
    expect(subagentTurnOpen([apiRequest, '{ broken', 'null'])).toBe(false)
    expect(subagentTurnOpen([toolResult, '{ broken'])).toBe(true)
  })
})

describe('subagentWorking', () => {
  it('is true with a running tool or an open turn, false otherwise', () => {
    expect(subagentWorking({ runningTool: 'Bash' })).toBe(true)
    expect(subagentWorking({ runningTool: 'Bash', turnOpen: false })).toBe(true)
    expect(subagentWorking({ turnOpen: true })).toBe(true)
    expect(subagentWorking({ turnOpen: false })).toBe(false)
    expect(subagentWorking({ runningTool: undefined, turnOpen: undefined })).toBe(false)
  })
})
