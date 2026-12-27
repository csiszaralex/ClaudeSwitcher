import { describe, expect, it } from 'vitest'
import type { SessionStatus } from '@claudeswitcher/core'
import {
  doneKeyAction,
  dueMarkOf,
  dueTimes,
  EXCLUDED_GROUP_ID,
  EXCLUDED_TEXT,
  exclusionTags,
  groupArrow,
  inExcludedGroup,
  isDoneKey,
  isTimedExcludeKey,
  keptRows,
  listView,
  selectionAfterChange,
  showsExcludedTag,
  showsFinishMark,
  type ExclusionState,
} from './list-cleanup.js'
import type { MarkerTone } from './session-marker.js'
import { todoTag, type TodoMark, type TodoView } from './todo-mark.js'

const key = (name: string, extra: Partial<{ repeat: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
  key: name,
  repeat: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...extra,
})

describe('isDoneKey', () => {
  it('is a plain Delete and a plain Backspace, the same key', () => {
    expect(isDoneKey(key('Delete'))).toBe(true)
    expect(isDoneKey(key('Backspace'))).toBe(true)
  })

  it('is not with a modifier, held down, or another key', () => {
    for (const name of ['Delete', 'Backspace']) {
      for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'repeat'] as const) {
        expect(isDoneKey(key(name, { [modifier]: true }))).toBe(false)
      }
    }
    for (const other of ['b', 'd', 'Del', ' ', 'Enter', 'Insert']) expect(isDoneKey(key(other))).toBe(false)
  })
})

describe('showsFinishMark', () => {
  const SESSION = { sessionId: '6f1c2a3e-0000-4000-8000-000000000041' }
  const row = (tone: MarkerTone) => ({ session: SESSION, marker: { tone } })

  it('is true for the green and the blue ✓', () => {
    expect(showsFinishMark(row('done'))).toBe(true)
    expect(showsFinishMark(row('seen'))).toBe(true)
  })

  it('is false for every other marker, the usage limit included', () => {
    for (const tone of ['waiting', 'choice', 'released', 'working', 'waits-on', 'limit', 'idle'] as const) {
      expect(showsFinishMark(row(tone))).toBe(false)
    }
  })

  it('is false for a row without a session', () => {
    expect(showsFinishMark({ session: undefined, marker: { tone: 'done' } })).toBe(false)
  })
})

describe('doneKeyAction', () => {
  const ID = '6f1c2a3e-0000-4000-8000-000000000042'
  const SESSION = { sessionId: ID }
  const row = (tone: MarkerTone) => ({ sessionId: ID, session: SESSION, marker: { tone } })
  const exclusion = (excluded: string[], due: [string, number][] = []): ExclusionState => ({
    excluded: new Set(excluded),
    whileRunning: new Set(),
    returned: new Set(),
    until: new Map(),
    due: new Map(due),
    todo: new Map(),
    muted: new Set(),
    weeklyReset: undefined,
  })

  it('clears first: on a row with a ✓, green or blue, or with the due mark', () => {
    expect(doneKeyAction(row('done'), exclusion([]))).toBe('clear')
    expect(doneKeyAction(row('seen'), exclusion([]))).toBe('clear')
    expect(doneKeyAction(row('idle'), exclusion([], [[ID, 1_000]]))).toBe('clear')
    expect(doneKeyAction(row('working'), exclusion([], [[ID, 1_000]]))).toBe('clear')
  })

  it('excludes a row without a ✓ and a due mark, a ◷ row included', () => {
    for (const tone of ['waiting', 'choice', 'released', 'working', 'waits-on', 'limit', 'idle'] as const) {
      expect(doneKeyAction(row(tone), exclusion([]))).toBe('exclude')
    }
  })

  it('brings an excluded row back at once, a ✓ or not', () => {
    expect(doneKeyAction(row('done'), exclusion([ID]))).toBe('include')
    expect(doneKeyAction(row('idle'), exclusion([ID]))).toBe('include')
  })

  it('does nothing on a row without a session', () => {
    expect(doneKeyAction({ sessionId: ID, session: undefined, marker: { tone: 'done' } }, exclusion([]))).toBeUndefined()
  })
})

describe('isTimedExcludeKey', () => {
  it('is Shift+Delete and Shift+Backspace, which the plain done key (isDoneKey) is not', () => {
    for (const name of ['Delete', 'Backspace']) {
      expect(isTimedExcludeKey(key(name, { shiftKey: true }))).toBe(true)
      expect(isDoneKey(key(name, { shiftKey: true }))).toBe(false)
      expect(isTimedExcludeKey(key(name))).toBe(false)
    }
  })

  it('is not with Ctrl, Alt or Meta, held down, or another key', () => {
    for (const name of ['Delete', 'Backspace']) {
      for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'repeat'] as const) {
        expect(isTimedExcludeKey(key(name, { shiftKey: true, [modifier]: true }))).toBe(false)
      }
    }
    for (const other of ['D', 'Del', 'Insert']) expect(isTimedExcludeKey(key(other, { shiftKey: true }))).toBe(false)
  })
})

describe('groupArrow', () => {
  it('opens the closed group from its header with →, and closes the open one with ←', () => {
    expect(groupArrow(key('ArrowRight'), 'header', false)).toBe('open')
    expect(groupArrow(key('ArrowLeft'), 'header', true)).toBe('close')
  })

  it('takes ← on a row of the open group to the header first', () => {
    expect(groupArrow(key('ArrowLeft'), 'group-row', true)).toBe('to-header')
  })

  it('does nothing otherwise: → on an open header or a row, ← on a closed header or outside the group', () => {
    expect(groupArrow(key('ArrowRight'), 'header', true)).toBeUndefined()
    expect(groupArrow(key('ArrowRight'), 'group-row', true)).toBeUndefined()
    expect(groupArrow(key('ArrowLeft'), 'header', false)).toBeUndefined()
    expect(groupArrow(key('ArrowLeft'), 'other', true)).toBeUndefined()
    expect(groupArrow(key('ArrowRight'), 'other', false)).toBeUndefined()
  })

  it('acts once on a held arrow, and not with a modifier', () => {
    expect(groupArrow(key('ArrowLeft', { repeat: true }), 'group-row', true)).toBeUndefined()
    expect(groupArrow(key('ArrowLeft', { repeat: true }), 'header', true)).toBeUndefined()
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey'] as const) {
      expect(groupArrow(key('ArrowRight', { [modifier]: true }), 'header', false)).toBeUndefined()
    }
  })
})

describe('the excluded group', () => {
  // Invented session ids in the registry's UUID shape.
  const A = '6f1c2a3e-0000-4000-8000-000000000081'
  const B = '6f1c2a3e-0000-4000-8000-000000000082'
  const C = '6f1c2a3e-0000-4000-8000-000000000083'
  const D = '6f1c2a3e-0000-4000-8000-000000000084'
  const E = '6f1c2a3e-0000-4000-8000-000000000085'
  const row = (sessionId: string, name: string, extra: { status?: SessionStatus; decisions?: unknown[]; session?: boolean } = {}) => ({
    sessionId,
    name,
    status: extra.status ?? 'idle',
    decisions: extra.decisions ?? [],
    session: extra.session === false ? undefined : { name, cwd: `p:\\proj\\${name}` },
  })

  it('takes an excluded session that waits for nothing', () => {
    expect(inExcludedGroup(row(A, 'alpha'), new Set([A]))).toBe(true)
    expect(inExcludedGroup(row(A, 'alpha', { status: 'working' }), new Set([A]))).toBe(true)
    expect(inExcludedGroup(row(A, 'alpha'), new Set([B]))).toBe(false)
  })

  it('never takes a session with a pending request or a wait: it stays in the list with the tag', () => {
    const excluded = new Set([A])
    for (const waiting of [row(A, 'alpha', { status: 'waiting', decisions: [{}] }), row(A, 'alpha', { decisions: [{}] }), row(A, 'alpha', { status: 'waiting' })]) {
      expect(inExcludedGroup(waiting, excluded)).toBe(false)
      expect(showsExcludedTag(waiting, excluded)).toBe(true)
    }
    expect(showsExcludedTag(row(A, 'alpha'), excluded)).toBe(false)
    expect(showsExcludedTag(row(B, 'beta', { decisions: [{}] }), excluded)).toBe(false)
  })

  it('never takes a row without a session', () => {
    const orphan = row(A, 'alpha', { session: false })
    expect(inExcludedGroup(orphan, new Set([A]))).toBe(false)
    expect(showsExcludedTag(orphan, new Set([A]))).toBe(false)
  })

  it('lists the kept rows, then the header, then the rows of the open group, in their order', () => {
    const rows = [row(A, 'alpha'), row(B, 'beta'), row(C, 'gamma'), row(D, 'delta', { decisions: [{}] })]
    const excluded = new Set([B, C, D])
    expect(keptRows(rows, excluded).map((r) => r.sessionId)).toEqual([A, D])
    const closed = listView(rows, excluded, undefined, false)
    expect(closed.ids).toEqual([A, D, EXCLUDED_GROUP_ID])
    expect(closed.group.map((r) => r.sessionId)).toEqual([B, C])
    expect(closed.groupShown).toBe(true)
    expect(closed.groupOpen).toBe(false)
    expect(listView(rows, excluded, undefined, true).ids).toEqual([A, D, EXCLUDED_GROUP_ID, B, C])
  })

  it('shows no header without a row in the group', () => {
    const view = listView([row(A, 'alpha'), row(B, 'beta', { decisions: [{}] })], new Set([B]), undefined, true)
    expect(view.groupShown).toBe(false)
    expect(view.groupOpen).toBe(false)
    expect(view.ids).toEqual([A, B])
  })

  it('searches the kept rows first, then the rows of the group, and hides the header while the search is open', () => {
    const rows = [row(D, 'alder'), row(A, 'alpha'), row(B, 'alpine'), row(C, 'altitude', { decisions: [{}] }), row(E, 'beta')]
    const view = listView(rows, new Set([D, B, C]), 'al', true)
    expect(view.rows.map((r) => r.sessionId)).toEqual([A, C])
    expect(view.excludedMatches.map((r) => r.sessionId)).toEqual([D, B])
    expect(view.groupShown).toBe(false)
    expect(view.groupOpen).toBe(false)
    expect(view.group).toEqual([])
    expect(view.ids).toEqual([A, C, D, B])
  })

  it('lists only an excluded match when no other row matches, and none with the search closed', () => {
    const rows = [row(A, 'alpha'), row(B, 'beta')]
    expect(listView(rows, new Set([B]), 'bet', false).ids).toEqual([B])
    expect(listView(rows, new Set([B]), 'zeta', false).ids).toEqual([])
    expect(listView(rows, new Set([B]), undefined, false).excludedMatches).toEqual([])
  })

  describe('the tags of a row', () => {
    const none: ReadonlySet<string> = new Set()
    const state = (
      excluded: string[],
      whileRunning: string[] = [],
      returned: string[] = [],
      until: [string, number][] = [],
      due: [string, number][] = [],
      todo: [string, TodoMark][] = [],
    ) => ({
      excluded: new Set(excluded),
      whileRunning: new Set(whileRunning),
      returned: new Set(returned),
      until: new Map(until),
      due: new Map(due),
      todo: new Map(todo.map(([id, mark]): [string, TodoView] => [id, { mark, markedAt: 0 }])),
      muted: new Set<string>(),
      weeklyReset: undefined,
    })
    // An invented moment in local time, and a time three days later, both at a known clock time.
    const NOW = new Date(2026, 10, 23, 10, 0).getTime()
    const LATER = new Date(2026, 10, 26, 8, 0).getTime()
    const KIZART = { text: EXCLUDED_TEXT.tag, title: EXCLUDED_TEXT.tagTitle }
    const FOUND = { text: EXCLUDED_TEXT.tag, title: EXCLUDED_TEXT.matchTitle }
    const STAYS_OUT = { text: EXCLUDED_TEXT.whileRunningTag, title: EXCLUDED_TEXT.whileRunningTitle }
    const RETURNED = { text: EXCLUDED_TEXT.returnedTag, title: EXCLUDED_TEXT.returnedTitle }

    it('tags an excluded row outside the open group: one that waits, and one the search found', () => {
      const exclusion = state([A])
      expect(exclusionTags(row(A, 'alpha', { status: 'waiting' }), 'list', exclusion, NOW)).toEqual([KIZART])
      expect(exclusionTags(row(A, 'alpha'), 'match', exclusion, NOW)).toEqual([FOUND])
      expect(exclusionTags(row(A, 'alpha'), 'group', exclusion, NOW)).toEqual([])
      expect(exclusionTags(row(B, 'beta'), 'list', exclusion, NOW)).toEqual([])
    })

    it('adds the tag of a session excluded while running wherever it shows, in the group alone', () => {
      const exclusion = state([A], [A])
      expect(exclusionTags(row(A, 'alpha', { decisions: [{}] }), 'list', exclusion, NOW)).toEqual([KIZART, STAYS_OUT])
      expect(exclusionTags(row(A, 'alpha'), 'match', exclusion, NOW)).toEqual([FOUND, STAYS_OUT])
      expect(exclusionTags(row(A, 'alpha'), 'group', exclusion, NOW)).toEqual([STAYS_OUT])
      // Only an excluded id counts: a stale flag without the exclusion tags nothing.
      expect(exclusionTags(row(A, 'alpha'), 'list', { ...state([]), whileRunning: new Set([A]) }, NOW)).toEqual([])
    })

    it('tags a session that came back because it started running, only while it is not excluded', () => {
      expect(exclusionTags(row(A, 'alpha', { status: 'working' }), 'list', state([], [], [A]), NOW)).toEqual([RETURNED])
      expect(exclusionTags(row(A, 'alpha'), 'group', state([A], [], [A]), NOW)).toEqual([])
      expect(exclusionTags(row(B, 'beta'), 'list', state([], [], [A]), NOW)).toEqual([])
    })

    it('tags no row without a session', () => {
      const orphan = row(A, 'alpha', { session: false, decisions: [{}] })
      expect(exclusionTags(orphan, 'list', { ...state([A], [A], [], [[A, LATER]], [[A, LATER]]), returned: none }, NOW)).toEqual([])
      expect(exclusionTags(orphan, 'list', state([], [], [A]), NOW)).toEqual([])
    })

    it('tags a session excluded until a time with until when, wherever it shows, beside its other tags', () => {
      const UNTIL = { text: EXCLUDED_TEXT.untilTag(LATER, NOW), title: EXCLUDED_TEXT.untilTitle(LATER, NOW) }
      expect(UNTIL.text).toBe('csütörtök 08:00-ig')
      const exclusion = state([A], [A], [], [[A, LATER]])
      expect(exclusionTags(row(A, 'alpha'), 'group', exclusion, NOW)).toEqual([UNTIL, STAYS_OUT])
      expect(exclusionTags(row(A, 'alpha'), 'match', exclusion, NOW)).toEqual([FOUND, UNTIL, STAYS_OUT])
      expect(exclusionTags(row(A, 'alpha', { status: 'waiting' }), 'list', exclusion, NOW)).toEqual([KIZART, UNTIL, STAYS_OUT])
      // A stale time without the exclusion tags nothing.
      expect(exclusionTags(row(A, 'alpha'), 'list', state([], [], [], [[A, LATER]]), NOW)).toEqual([])
    })

    it('names the day of the until tag from now on', () => {
      expect(EXCLUDED_TEXT.untilTag(new Date(2026, 10, 23, 18, 30).getTime(), NOW)).toBe('ma 18:30-ig')
      expect(EXCLUDED_TEXT.untilTag(new Date(2026, 10, 24, 8, 0).getTime(), NOW)).toBe('holnap 08:00-ig')
      expect(EXCLUDED_TEXT.untilTag(new Date(2026, 10, 30, 8, 0).getTime(), NOW)).toBe('2026. 11. 30. 08:00-ig')
    })

    it('tags a session whose time has passed as teendő, only while it is not excluded again', () => {
      // `due` gives the tag its own colour (App's `due-tag` class).
      const DUE = { text: EXCLUDED_TEXT.dueTag, title: EXCLUDED_TEXT.dueTitle(LATER, NOW), due: true }
      expect(exclusionTags(row(A, 'alpha'), 'list', state([], [], [], [], [[A, LATER]]), NOW)).toEqual([DUE])
      expect(exclusionTags(row(A, 'alpha'), 'group', state([A], [], [], [], [[A, LATER]]), NOW)).toEqual([])
      expect(EXCLUDED_TEXT.dueTitle(LATER, NOW)).toBe('Eddig zártad ki: csütörtök 08:00. Az első Enter, Delete vagy Backspace után eltűnik ez a jelölés.')
    })

    it('reads the due mark of a row only with a session and while it is not excluded', () => {
      expect(dueMarkOf(row(A, 'alpha'), state([], [], [], [], [[A, LATER]]))).toBe(LATER)
      expect(dueMarkOf(row(A, 'alpha'), state([A], [], [], [], [[A, LATER]]))).toBeUndefined()
      expect(dueMarkOf(row(A, 'alpha', { session: false }), state([], [], [], [], [[A, LATER]]))).toBeUndefined()
      expect(dueMarkOf(row(B, 'beta'), state([], [], [], [], [[A, LATER]]))).toBeUndefined()
    })

    it('tags a row with a to-do mark set by hand wherever it shows, one-shot and sticky apart', () => {
      expect(exclusionTags(row(A, 'alpha'), 'list', state([], [], [], [], [], [[A, 'once']]), NOW)).toEqual([todoTag('once')])
      expect(exclusionTags(row(A, 'alpha'), 'list', state([], [], [], [], [], [[A, 'sticky']]), NOW)).toEqual([todoTag('sticky')])
      expect(exclusionTags(row(A, 'alpha'), 'group', state([A], [], [], [], [], [[A, 'sticky']]), NOW)).toEqual([todoTag('sticky')])
      expect(exclusionTags(row(A, 'alpha', { session: false }), 'list', state([], [], [], [], [], [[A, 'once']]), NOW)).toEqual([])
      expect(todoTag('once').text).not.toBe(todoTag('sticky').text)
    })

    it('shows one to-do tag on a row with both marks: the one set by hand, whose due mark the done key then skips', () => {
      const both = state([], [], [], [], [[A, LATER]], [[A, 'once']])
      expect(exclusionTags(row(A, 'alpha'), 'list', both, NOW)).toEqual([todoTag('once')])
      expect(dueMarkOf(row(A, 'alpha'), both)).toBeUndefined()
      expect(doneKeyAction({ ...row(A, 'alpha'), marker: { tone: 'idle' } }, both)).toBe('exclude')
    })

    it('gives the list the due times of the sessions not excluded again, a hidden due mark included', () => {
      const EARLIER = new Date(2026, 10, 25, 8, 0).getTime()
      // B has a to-do mark set by hand over its due mark: it still sorts as due, so T never moves a row.
      const exclusion = state([C], [], [], [], [[A, LATER], [B, EARLIER], [C, LATER]], [[B, 'once']])
      expect([...dueTimes(exclusion)]).toEqual([
        [A, LATER],
        [B, EARLIER],
      ])
      expect(dueTimes(state([]))).toEqual(new Map())
    })

    it('keeps its texts free of an en or em dash', () => {
      for (const text of Object.values(EXCLUDED_TEXT)) {
        const shown = typeof text === 'string' ? text : text(LATER, NOW)
        expect(shown).not.toMatch(/[–—]/)
      }
    })
  })

  it('names the header with the number of its rows', () => {
    expect(EXCLUDED_TEXT.group(3)).toBe('Kizárt (3)')
  })
})

describe('selectionAfterChange', () => {
  const H = EXCLUDED_GROUP_ID

  it('keeps a selection on another row while it is listed', () => {
    expect(selectionAfterChange(['a', 'b', H], ['a', H], 'a', 'b')).toBe('a')
    expect(selectionAfterChange(['a', 'b', H], ['b', 'a', H], 'a', 'b')).toBe('a')
    expect(selectionAfterChange(['a'], [], undefined, 'a')).toBeUndefined()
  })

  it('goes to the next row after Delete, so a second Delete acts on what is selected then', () => {
    expect(selectionAfterChange(['a', 'b', 'c'], ['a', 'c', H], 'b', 'b')).toBe('c')
  })

  it('does not follow the row into the open group: a second Delete does not bring it back', () => {
    expect(selectionAfterChange(['a', 'b', 'c', H, 'x'], ['a', 'c', H, 'b', 'x'], 'b', 'b')).toBe('c')
  })

  it('goes to the header after the last row above it: a second Delete then does nothing', () => {
    expect(selectionAfterChange(['a', 'b', H], ['a', H], 'b', 'b')).toBe(H)
    expect(selectionAfterChange(['a', 'b', H, 'x'], ['a', H, 'b', 'x'], 'b', 'b')).toBe(H)
  })

  it('goes to the next row of the open group when a row is brought back, else the one before', () => {
    expect(selectionAfterChange(['a', H, 'x', 'y'], ['a', 'x', H, 'y'], 'x', 'x')).toBe('y')
    expect(selectionAfterChange(['a', H, 'x', 'y'], ['a', 'y', H, 'x'], 'y', 'y')).toBe('x')
    expect(selectionAfterChange(['a', H, 'x'], ['a', 'x'], 'x', 'x')).toBe('a')
  })

  it('stays on a tagged row brought back: it stays in the list', () => {
    expect(selectionAfterChange(['a', 'b', H, 'x'], ['a', 'b', H, 'x'], 'b', 'b')).toBe('b')
  })

  it('stays on a row the main process did not move (a session that ended meanwhile)', () => {
    expect(selectionAfterChange(['a', 'b', H], ['a', 'b', H], 'b', 'b')).toBe('b')
  })

  it('goes to the nearest one before when nothing after it is listed', () => {
    expect(selectionAfterChange(['a', 'b'], ['a'], 'b', 'b')).toBe('a')
    expect(selectionAfterChange(['a'], [], 'a', 'a')).toBeUndefined()
  })

  it('stays on a row Delete moved while the search is open: without a header it stays among the matches', () => {
    // Brought back: from the excluded matches to the kept ones; excluded: the other way.
    expect(selectionAfterChange(['a', 'x'], ['a', 'x'], 'x', 'x')).toBe('x')
    expect(selectionAfterChange(['a', 'b', 'x'], ['a', 'x', 'b'], 'b', 'b')).toBe('b')
  })

  it('leaves a selection it does not know', () => {
    expect(selectionAfterChange(['a'], ['a'], 'z', 'a')).toBe('z')
  })
})
