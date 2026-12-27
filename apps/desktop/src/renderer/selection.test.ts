import { describe, expect, it } from 'vitest'
import type { SessionStatus as Status } from '@claudeswitcher/core'
import {
  moveSelection,
  nextAfterDecision,
  resolveSelectedIndex,
  selectOnArrival,
  selectOnShow,
  trackArrivals,
} from './selection.js'

const view = (sessionId: string, status: Status): { sessionId: string; status: Status } => ({ sessionId, status })
const pending = (
  id: string,
  sessionId: string,
  released = false,
  createdAt = 0,
): { id: string; sessionId: string; createdAt: number; released: boolean } => ({ id, sessionId, createdAt, released })

describe('resolveSelectedIndex', () => {
  it('returns -1 for an empty list', () => {
    expect(resolveSelectedIndex([], 'a')).toBe(-1)
  })

  it('defaults to the first session when nothing is selected', () => {
    expect(resolveSelectedIndex(['a', 'b'], undefined)).toBe(0)
  })

  it('follows the selected session when the list re-sorts', () => {
    // `b` was at index 1; a `c` that starts waiting jumps to the top. Tracking by index, Enter
    // would now jump to `a`'s window.
    expect(resolveSelectedIndex(['c', 'a', 'b'], 'b')).toBe(2)
  })

  it('falls back to the first session when the selected one disappears', () => {
    expect(resolveSelectedIndex(['a', 'c'], 'b')).toBe(0)
  })
})

describe('moveSelection', () => {
  it('moves down and up by session, not by stale index', () => {
    expect(moveSelection(['a', 'b', 'c'], 'a', 1)).toBe('b')
    expect(moveSelection(['a', 'b', 'c'], 'c', -1)).toBe('b')
  })

  it('stops at both ends of the list', () => {
    expect(moveSelection(['a', 'b'], 'b', 1)).toBe('b')
    expect(moveSelection(['a', 'b'], 'a', -1)).toBe('a')
  })

  it('returns undefined for an empty list rather than an invalid position', () => {
    // Before the fix this set the selection to -1, where it got stuck.
    expect(moveSelection([], undefined, 1)).toBeUndefined()
  })
})

describe('selectOnShow', () => {
  it('selects the session a clicked notification named, even when another one waits longer', () => {
    const sessions = [view('w1', 'waiting'), view('i', 'idle')]
    expect(selectOnShow(sessions, [], undefined, 'i')).toBe('i')
  })

  it('falls back to the longest waiting session when the named one is gone', () => {
    const sessions = [view('w1', 'waiting'), view('i', 'idle')]
    expect(selectOnShow(sessions, [], 'i', 'gone')).toBe('w1')
  })

  it('selects the first waiting session in list order when no wait start is known', () => {
    const sessions = [view('w1', 'waiting'), view('w2', 'waiting'), view('i', 'idle')]
    expect(selectOnShow(sessions, [], 'i')).toBe('w1')
  })

  it('selects the longest waiting session wherever the list puts it', () => {
    const sessions = [{ ...view('young', 'waiting'), waitingSince: 20 }, { ...view('old', 'waiting'), waitingSince: 10 }]
    expect(selectOnShow(sessions, [], undefined)).toBe('old')
  })

  it('counts a session with a held decision as waiting even if its status lags', () => {
    // The two pieces of data come in separate parts of the message; a held decision asks for attention regardless.
    expect(selectOnShow([view('a', 'idle'), view('b', 'working')], [pending('d1', 'b')], 'a')).toBe('b')
  })

  it('does not jump to a session whose decisions are all released while another one waits', () => {
    // Because of `#pending` the daemon shows a session with a released request as `waiting` too,
    // so the status must not lift it back to tier 1.
    const sessions = [view('r', 'waiting'), view('w', 'waiting')]
    expect(selectOnShow(sessions, [pending('d1', 'r', true), pending('d2', 'w')], 'w')).toBe('w')
  })

  it('counts a waiting session without any held decision (Notification wait)', () => {
    const sessions = [view('r', 'waiting'), view('n', 'waiting')]
    expect(selectOnShow(sessions, [pending('d1', 'r', true)], undefined)).toBe('n')
  })

  it('counts a session with a released and a still held decision as waiting', () => {
    const sessions = [view('x', 'idle'), view('m', 'waiting')]
    expect(selectOnShow(sessions, [pending('d1', 'm', true), pending('d2', 'm')], undefined)).toBe('m')
  })

  it('falls back to a released session only when nothing else waits, in list order between equal waits', () => {
    const sessions = [view('r1', 'waiting'), view('r2', 'waiting'), view('i', 'idle')]
    const decisions = [pending('d1', 'r1', true), pending('d2', 'r2', true)]
    expect(selectOnShow(sessions, decisions, 'i')).toBe('r1')
  })

  it('keeps the current selection when nothing is waiting', () => {
    expect(selectOnShow([view('a', 'idle'), view('b', 'working')], [], 'b')).toBe('b')
  })

  it('pins the first row by its id when nothing is waiting and nothing (or a gone row) is selected', () => {
    // An `undefined` selection would highlight whatever row is on top after the next reorder.
    expect(selectOnShow([view('a', 'idle'), view('b', 'working')], [], undefined)).toBe('a')
    expect(selectOnShow([view('a', 'idle'), view('b', 'working')], [], 'gone')).toBe('a')
    expect(selectOnShow([], [], undefined)).toBeUndefined()
  })

  it('counts a held request from its arrival: a later Notification wait does not make it younger', () => {
    // The request of `early` came first, but its permission_prompt Notification moved its `waitingSince` later.
    const sessions = [{ ...view('late', 'waiting'), waitingSince: 12 }, { ...view('early', 'waiting'), waitingSince: 16 }]
    const decisions = [pending('de', 'early', false, 10), pending('dl', 'late', false, 12)]
    expect(selectOnShow(sessions, decisions, undefined)).toBe('early')
  })

  it('does not count an old released request as the wait of a fresh held one', () => {
    // `mixed` carries the start of its released request as `waitingSince`, but what it holds is newer.
    const sessions = [{ ...view('mixed', 'waiting'), waitingSince: 1 }, { ...view('steady', 'waiting'), waitingSince: 20 }]
    const decisions = [pending('dr', 'mixed', true, 1), pending('dm', 'mixed', false, 50), pending('ds', 'steady', false, 20)]
    expect(selectOnShow(sessions, decisions, undefined)).toBe('steady')
  })
})

describe('nextAfterDecision', () => {
  it('moves to the first waiting session other than the decided one', () => {
    // The session just decided can still be "waiting" in the state if the broadcast comes after the
    // decision's reply: so it is excluded instead of waiting for the state.
    const sessions = [view('a', 'waiting'), view('b', 'waiting'), view('c', 'idle')]
    const decisions = [pending('da', 'a'), pending('db', 'b')]
    expect(nextAfterDecision(sessions, decisions, pending('da', 'a'), true)).toEqual({ select: 'b', hide: false, staysOnSession: false })
  })

  it('does not hide while another session still waits, even with auto-hide on', () => {
    const sessions = [view('a', 'idle'), view('n', 'waiting')]
    expect(nextAfterDecision(sessions, [], pending('da', 'a'), true)).toEqual({ select: 'n', hide: false, staysOnSession: false })
  })

  it('stays on the decided session when it has another held decision', () => {
    // Parallel tool calls: the same session can have several pending requests. Then the overlay
    // must not hide, and the next request is right here.
    const sessions = [view('a', 'waiting'), view('b', 'waiting')]
    const decisions = [pending('d1', 'a'), pending('d2', 'a'), pending('d3', 'b')]
    expect(nextAfterDecision(sessions, decisions, pending('d1', 'a'), true)).toEqual({ select: 'a', hide: false, staysOnSession: true })
  })

  it('hides after the last waiting session when auto-hide is on', () => {
    const sessions = [view('a', 'waiting'), view('b', 'idle')]
    expect(nextAfterDecision(sessions, [pending('da', 'a')], pending('da', 'a'), true)).toEqual({ hide: true, staysOnSession: false })
  })

  it('stays open after the last waiting session when auto-hide is off, the selection where it is without a green ✓', () => {
    const sessions = [view('a', 'waiting'), view('b', 'idle')]
    expect(nextAfterDecision(sessions, [pending('da', 'a')], pending('da', 'a'), false)).toEqual({ hide: false, staysOnSession: false })
  })

  it('moves to the first unseen finish in list order after the last decision when auto-hide is off', () => {
    const done = (sessionId: string) => ({ ...view(sessionId, 'idle'), marker: { tone: 'done' } })
    const sessions = [view('a', 'waiting'), { ...view('seen', 'idle'), marker: { tone: 'seen' } }, done('f1'), done('f2')]
    expect(nextAfterDecision(sessions, [pending('da', 'a')], pending('da', 'a'), false)).toEqual({
      select: 'f1',
      hide: false,
      staysOnSession: false,
    })
    // With auto-hide on, it hides as before.
    expect(nextAfterDecision(sessions, [pending('da', 'a')], pending('da', 'a'), true)).toEqual({ hide: true, staysOnSession: false })
  })

  it('does not stay for a released sibling of the decided session', () => {
    const sessions = [view('a', 'waiting'), view('b', 'waiting')]
    const decisions = [pending('d1', 'a'), pending('d2', 'a', true), pending('d3', 'b')]
    expect(nextAfterDecision(sessions, decisions, pending('d1', 'a'), true)).toEqual({ select: 'b', hide: false, staysOnSession: false })
  })

  it('skips a released-only session in favour of one that can be decided', () => {
    const sessions = [view('r', 'waiting'), view('a', 'waiting'), view('w', 'waiting')]
    const decisions = [pending('dr', 'r', true), pending('da', 'a'), pending('dw', 'w')]
    expect(nextAfterDecision(sessions, decisions, pending('da', 'a'), true)).toEqual({ select: 'w', hide: false, staysOnSession: false })
  })

  it('moves to the session whose held request is oldest, not the one with the earliest waitingSince', () => {
    const sessions = [
      { ...view('a', 'waiting'), waitingSince: 5 },
      { ...view('mixed', 'waiting'), waitingSince: 1 },
      { ...view('b', 'waiting'), waitingSince: 30 },
    ]
    const decisions = [
      pending('da', 'a', false, 5),
      pending('dr', 'mixed', true, 1),
      pending('dm', 'mixed', false, 40),
      pending('db', 'b', false, 30),
    ]
    expect(nextAfterDecision(sessions, decisions, pending('da', 'a', false, 5), true)).toEqual({ select: 'b', hide: false, staysOnSession: false })
  })

  it('moves to a released-only session when nothing else waits, without hiding', () => {
    const sessions = [view('a', 'waiting'), view('r', 'waiting')]
    const decisions = [pending('da', 'a'), pending('dr', 'r', true)]
    expect(nextAfterDecision(sessions, decisions, pending('da', 'a'), true)).toEqual({ select: 'r', hide: false, staysOnSession: false })
  })
})

describe('nextAfterDecision: back to the row a request pulled the selection from', () => {
  const done = { ...view('f', 'idle'), marker: { tone: 'done' } }
  const sessions = [view('a', 'waiting'), view('home', 'working'), done]
  const pull = { from: 'home', to: 'a' }

  it('goes back to the remembered row after the pulled request is decided, before a ✓ and instead of hiding', () => {
    expect(nextAfterDecision(sessions, [pending('da', 'a')], pending('da', 'a'), false, pull)).toEqual({
      select: 'home',
      hide: false,
      staysOnSession: false,
    })
    expect(nextAfterDecision(sessions, [pending('da', 'a')], pending('da', 'a'), true, pull)).toEqual({
      select: 'home',
      hide: false,
      staysOnSession: false,
    })
  })

  it('goes back to an item of the list that is not a session row, such as the excluded group header', () => {
    const header = { from: 'excluded-group', to: 'a' }
    const listed = ['a', 'home', 'f', 'excluded-group']
    expect(nextAfterDecision(sessions, [pending('da', 'a')], pending('da', 'a'), false, header, listed).select).toBe('excluded-group')
  })

  it('does not go back while another request waits', () => {
    const decisions = [pending('da', 'a'), pending('dw', 'w')]
    const withWaiting = [...sessions, view('w', 'waiting')]
    expect(nextAfterDecision(withWaiting, decisions, pending('da', 'a'), false, pull)).toEqual({
      select: 'w',
      hide: false,
      staysOnSession: false,
    })
  })

  it('does not go back while the decided session has another request it can decide, and keeps the pull for it', () => {
    const decisions = [pending('d1', 'a'), pending('d2', 'a')]
    expect(nextAfterDecision(sessions, decisions, pending('d1', 'a'), false, pull)).toEqual({
      select: 'a',
      hide: false,
      staysOnSession: true,
    })
  })

  it('does not go back when the remembered row is gone, or the decided request is not the one that pulled', () => {
    const gone = { from: 'gone', to: 'a' }
    expect(nextAfterDecision(sessions, [pending('da', 'a')], pending('da', 'a'), false, gone).select).toBe('f')
    const homeWaits = [view('a', 'idle'), view('home', 'waiting'), done]
    expect(nextAfterDecision(homeWaits, [pending('dh', 'home')], pending('dh', 'home'), false, { from: 'a', to: 'other' })).toEqual({
      select: 'f',
      hide: false,
      staysOnSession: false,
    })
    expect(nextAfterDecision(sessions, [pending('da', 'a')], pending('da', 'a'), true, { from: 'f', to: 'other' })).toEqual({
      hide: true,
      staysOnSession: false,
    })
  })
})

describe('selectOnArrival', () => {
  const calm = { busy: false }

  it('jumps to a new decidable request when the selected row holds no decision', () => {
    const sessions = [view('a', 'idle'), view('b', 'waiting')]
    expect(
      selectOnArrival({ sessions, decisions: [pending('db', 'b')], known: new Set(), selectedId: 'a', ...calm }),
    ).toBe('b')
  })

  it('stays when nothing new arrived', () => {
    const sessions = [view('a', 'idle'), view('b', 'waiting')]
    expect(
      selectOnArrival({ sessions, decisions: [pending('db', 'b')], known: new Set(['db']), selectedId: 'a', ...calm }),
    ).toBeUndefined()
  })

  it('never pulls the selection away from a row with a held decision, the user is reading it', () => {
    const sessions = [view('a', 'waiting'), view('b', 'waiting')]
    const decisions = [pending('da', 'a'), pending('db', 'b')]
    expect(selectOnArrival({ sessions, decisions, known: new Set(['da']), selectedId: 'a', ...calm })).toBeUndefined()
  })

  it('stays on a row whose held decision is released too', () => {
    const sessions = [view('a', 'waiting'), view('b', 'waiting')]
    const decisions = [pending('da', 'a', true), pending('db', 'b')]
    expect(selectOnArrival({ sessions, decisions, known: new Set(['da']), selectedId: 'a', ...calm })).toBeUndefined()
  })

  it('stays while the user is busy', () => {
    const sessions = [view('a', 'idle'), view('b', 'waiting')]
    const input = { sessions, decisions: [pending('db', 'b')], known: new Set<string>(), selectedId: 'a' }
    expect(selectOnArrival({ ...input, busy: true })).toBeUndefined()
    expect(selectOnArrival({ ...input, busy: false })).toBe('b')
  })

  it('never jumps to a released request', () => {
    const sessions = [view('a', 'idle'), view('r', 'waiting')]
    expect(
      selectOnArrival({ sessions, decisions: [pending('dr', 'r', true)], known: new Set(), selectedId: 'a', ...calm }),
    ).toBeUndefined()
  })

  it('picks the first row in list order when several requests arrive together', () => {
    const sessions = [view('a', 'idle'), view('c', 'waiting'), view('b', 'waiting')]
    const decisions = [pending('db', 'b'), pending('dc', 'c')]
    expect(selectOnArrival({ sessions, decisions, known: new Set(), selectedId: 'a', ...calm })).toBe('c')
  })

  it('jumps from a row that waits outside the app (no held decision)', () => {
    const sessions = [view('n', 'waiting'), view('b', 'waiting')]
    expect(
      selectOnArrival({ sessions, decisions: [pending('db', 'b')], known: new Set(), selectedId: 'n', ...calm }),
    ).toBe('b')
  })
})

describe('trackArrivals', () => {
  const calm = { busy: false }

  it('jumps once per new request: the same state again does not move the selection', () => {
    const track = trackArrivals()
    const sessions = [view('a', 'idle'), view('b', 'waiting')]
    expect(track({ sessions, decisions: [], selectedId: 'a', ...calm })).toBeUndefined()
    expect(track({ sessions, decisions: [pending('db', 'b')], selectedId: 'a', ...calm })).toBe('b')
    // The user stepped back to `a`: the same request does not pull the selection away again.
    expect(track({ sessions, decisions: [pending('db', 'b')], selectedId: 'a', ...calm })).toBeUndefined()
  })

  it('jumps to a request that arrived while the user was busy, once they stop', () => {
    const track = trackArrivals()
    const sessions = [view('a', 'idle'), view('b', 'waiting')]
    const state = { sessions, decisions: [pending('db', 'b')], selectedId: 'a' }
    expect(track({ ...state, busy: true })).toBeUndefined()
    expect(track({ ...state, busy: true })).toBeUndefined()
    expect(track({ ...state, busy: false })).toBe('b')
    expect(track({ ...state, busy: false })).toBeUndefined()
  })

  it('does not bring back an old request because the user is busy', () => {
    const track = trackArrivals()
    const sessions = [view('a', 'idle'), view('b', 'waiting')]
    const state = { sessions, decisions: [pending('db', 'b')], selectedId: 'a' }
    expect(track({ ...state, busy: false })).toBe('b')
    expect(track({ ...state, busy: true })).toBeUndefined()
    expect(track({ ...state, busy: false })).toBeUndefined()
  })

  it('does not jump later to a request the user has stepped onto and left while busy', () => {
    const track = trackArrivals()
    const sessions = [view('a', 'idle'), view('b', 'waiting')]
    const decisions = [pending('db', 'b')]
    expect(track({ sessions, decisions, selectedId: 'a', busy: true })).toBeUndefined()
    expect(track({ sessions, decisions, selectedId: 'b', busy: true })).toBeUndefined()
    expect(track({ sessions, decisions, selectedId: 'a', busy: false })).toBeUndefined()
  })

  it('does not jump later to a request that arrived while it had to stay', () => {
    const track = trackArrivals()
    const sessions = [view('a', 'waiting'), view('b', 'waiting')]
    expect(track({ sessions, decisions: [pending('da', 'a')], selectedId: 'a', ...calm })).toBe(undefined)
    expect(track({ sessions, decisions: [pending('da', 'a'), pending('db', 'b')], selectedId: 'a', ...calm })).toBeUndefined()
    // `a`'s request was settled: `b` is no longer new, so the selection does not jump to it afterwards.
    expect(track({ sessions, decisions: [pending('db', 'b')], selectedId: 'a', ...calm })).toBeUndefined()
  })
})
