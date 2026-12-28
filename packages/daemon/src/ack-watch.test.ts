import { describe, expect, it } from 'vitest'
import { ACK_TIMEOUT_MS, createAckWatch } from './ack-watch.js'
import type { BrokerClock } from './decision-broker.js'

/** A clock whose timers run only when the test advances it. */
function fakeClock(): BrokerClock & { advance(ms: number): void; pending(): number } {
  let now = 1_000
  let nextId = 1
  const timers = new Map<number, { at: number; callback: () => void }>()
  return {
    now: () => now,
    setTimeout: (callback, ms) => {
      const id = nextId++
      timers.set(id, { at: now + ms, callback })
      return id
    },
    clearTimeout: (handle) => {
      if (typeof handle === 'number') timers.delete(handle)
    },
    advance(ms) {
      now += ms
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id)
          timer.callback()
        }
      }
    },
    pending: () => timers.size,
  }
}

function setup(statusChangedAt: (sessionId: string) => number | undefined = () => undefined): {
  clock: ReturnType<typeof fakeClock>
  reports: string[]
  watch: ReturnType<typeof createAckWatch>
} {
  const clock = fakeClock()
  const reports: string[] = []
  const watch = createAckWatch({
    clock,
    statusChangedSince: (sessionId, since) => (statusChangedAt(sessionId) ?? 0) > since,
    report: (sessionId, toolName, allowed) => reports.push(`${sessionId} ${toolName}${allowed ? '' : ' denied'}`),
  })
  return { clock, reports, watch }
}

describe('createAckWatch', () => {
  it('reports a decision nothing acknowledged within ACK_TIMEOUT_MS, once', () => {
    const { clock, reports, watch } = setup()
    watch.decided('s1', 'Bash', true)
    clock.advance(ACK_TIMEOUT_MS - 1)
    expect(reports).toEqual([])
    clock.advance(1)
    expect(reports).toEqual(['s1 Bash'])
    clock.advance(ACK_TIMEOUT_MS)
    expect(reports).toEqual(['s1 Bash'])
  })

  it('says whether the decision was an allow', () => {
    const { clock, reports, watch } = setup()
    watch.decided('s1', 'Bash', false)
    clock.advance(ACK_TIMEOUT_MS)
    expect(reports).toEqual(['s1 Bash denied'])
  })

  it('ends every wait of the session on an acknowledgement, and only of that session', () => {
    const { clock, reports, watch } = setup()
    watch.decided('s1', 'Bash', true)
    watch.decided('s1', 'Edit', true)
    watch.decided('s2', 'Write', true)
    watch.acknowledged('s1')
    clock.advance(ACK_TIMEOUT_MS)
    expect(reports).toEqual(['s2 Write'])
  })

  it('counts a registry status change after the decision as an acknowledgement, not one from before', () => {
    let changedAt: number | undefined = 500
    const { clock, reports, watch } = setup(() => changedAt)
    watch.decided('s1', 'Bash', true)
    clock.advance(ACK_TIMEOUT_MS)
    expect(reports).toEqual(['s1 Bash'])

    watch.decided('s1', 'Bash', true)
    changedAt = clock.now() + 3_000
    clock.advance(ACK_TIMEOUT_MS)
    expect(reports).toEqual(['s1 Bash'])
  })

  it('keeps the later wait of a session when the earlier one ran out', () => {
    const { clock, reports, watch } = setup()
    watch.decided('s1', 'Bash', true)
    clock.advance(5_000)
    watch.decided('s1', 'Edit', true)
    clock.advance(5_000)
    expect(reports).toEqual(['s1 Bash'])
    clock.advance(5_000)
    expect(reports).toEqual(['s1 Bash', 's1 Edit'])
  })

  it('stops every wait without a report', () => {
    const { clock, reports, watch } = setup()
    watch.decided('s1', 'Bash', true)
    watch.decided('s2', 'Bash', true)
    watch.stop()
    expect(clock.pending()).toBe(0)
    clock.advance(ACK_TIMEOUT_MS)
    expect(reports).toEqual([])
  })
})
