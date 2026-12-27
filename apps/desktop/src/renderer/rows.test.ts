import { describe, expect, it } from 'vitest'
import type { DecisionKind, SessionStatus as Status } from '@claudeswitcher/core'
import { activeDecision, buildRows, panelRequest, pendingBadge, rowFolder, waitsOutsideApp } from './rows.js'
import { moveSelection, nextAfterDecision, selectOnShow } from './selection.js'
import type { SeenFinish } from '../shared/session-finished.js'

const session = (
  sessionId: string,
  status: Status,
  waitingSince?: number,
  extra: { stoppedAt?: number; lastEventAt?: number; name?: string; usageLimit?: { kind?: string }; apiError?: true; buriedAnswerAt?: number } = {},
) => ({
  sessionId,
  status,
  name: extra.name ?? `name-${sessionId}`,
  waitingSince,
  stoppedAt: extra.stoppedAt,
  activity: { lastEventAt: extra.lastEventAt, usageLimit: extra.usageLimit, apiError: extra.apiError, buriedAnswerAt: extra.buriedAnswerAt },
})

const decision = (
  id: string,
  sessionId: string,
  createdAt: number,
  released = false,
  cwd = 'P:\\proj\\alpha',
  kind: DecisionKind = 'tool',
) => ({
  id,
  sessionId,
  createdAt,
  released,
  kind,
  cwd,
})

/** Nothing seen, unless a test says otherwise. */
const NONE_SEEN = new Map<string, SeenFinish>()

describe('activeDecision', () => {
  it('prefers the oldest request the app can still decide over an older released one', () => {
    const list = [decision('old', 's', 1, true), decision('live', 's', 2), decision('later', 's', 3)]
    expect(activeDecision(list)?.id).toBe('live')
  })

  it('falls back to the oldest released one when nothing is decidable', () => {
    expect(activeDecision([decision('r1', 's', 1, true), decision('r2', 's', 2, true)])?.id).toBe('r1')
  })

  it('returns undefined for no requests', () => {
    expect(activeDecision<{ released: boolean }>([])).toBeUndefined()
  })
})

describe('buildRows', () => {
  it('attaches each session\'s requests to its row', () => {
    const rows = buildRows([session('a', 'waiting', 5), session('b', 'idle')], [decision('d1', 'a', 5)], NONE_SEEN)
    expect(rows.map((r) => [r.sessionId, r.decisions.map((d) => d.id)])).toEqual([
      ['a', ['d1']],
      ['b', []],
    ])
    expect(rows[0]?.session?.name).toBe('name-a')
  })

  it('shows a held request whose session is not in the snapshot as its own waiting row', () => {
    // Design doc, section 8: approval works without the session discovery too, in a new session's
    // first seconds or when the registry format has changed.
    const rows = buildRows([session('known', 'idle')], [decision('d1', 'ghost', 7, false, 'P:\\08_Apps\\Ghost\\')], NONE_SEEN)
    const orphan = rows.find((r) => r.sessionId === 'ghost')
    expect(orphan).toMatchObject({ name: 'Ghost', status: 'waiting', waitingSince: 7, session: undefined })
    expect(orphan?.decisions.map((d) => d.id)).toEqual(['d1'])
  })

  it('places an orphan row among the waiting sessions by when it started waiting', () => {
    const rows = buildRows(
      [session('w1', 'waiting', 10), session('w2', 'waiting', 30), session('i', 'idle')],
      [decision('dw1', 'w1', 10), decision('o', 'ghost', 20), decision('dw2', 'w2', 30)],
      NONE_SEEN,
    )
    expect(rows.map((r) => r.sessionId)).toEqual(['w1', 'ghost', 'w2', 'i'])
  })

  it('puts an orphan row before the non-waiting sessions', () => {
    const rows = buildRows([session('i', 'idle'), session('k', 'working')], [decision('o', 'ghost', 99)], NONE_SEEN)
    expect(rows.map((r) => r.sessionId)).toEqual(['ghost', 'k', 'i'])
  })

  it('groups several orphan requests of one session into one row, named from the cwd', () => {
    const rows = buildRows([], [decision('o1', 'ghost', 4, false, '/home/u/proj'), decision('o2', 'ghost', 6)], NONE_SEEN)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ sessionId: 'ghost', name: 'proj', waitingSince: 4 })
    expect(rows[0]?.decisions.map((d) => d.id)).toEqual(['o1', 'o2'])
  })

  it('falls back to the session id when the request has no cwd', () => {
    expect(buildRows([], [decision('o', 'ghost', 1, false, '')], NONE_SEEN)[0]?.name).toBe('ghost')
  })

  it('gives each row the marker statusMarker gives it', () => {
    const rows = buildRows([session('f', 'idle', undefined, { stoppedAt: 5 })], [decision('o', 'ghost', 1)], new Map([['f', { stoppedAt: 5, cleared: false }]]))
    expect(rows.map((r) => [r.sessionId, r.marker.tone])).toEqual([
      ['ghost', 'waiting'],
      ['f', 'seen'],
    ])
  })
})

describe('buildRows order', () => {
  const ids = (rows: { sessionId: string }[]): string[] => rows.map((r) => r.sessionId)

  it('orders the groups by marker: yes/no, choice, released, unseen done, usage limit, working, seen done, idle', () => {
    // The daemon's order is the reverse on purpose: the rows must not keep it.
    const sessions = [
      session('idle', 'idle'),
      session('limit', 'idle', undefined, { stoppedAt: 55, usageLimit: { kind: 'five_hour' } }),
      session('seen', 'idle', undefined, { stoppedAt: 50 }),
      session('working', 'working'),
      session('done', 'idle', undefined, { stoppedAt: 60 }),
      session('released', 'waiting', 30),
      session('choice', 'waiting', 40),
      session('yesno', 'waiting', 45),
    ]
    const decisions = [
      decision('dr', 'released', 30, true),
      decision('dc', 'choice', 40, false, 'P:\\proj\\alpha', 'question'),
      decision('dy', 'yesno', 45),
    ]
    const rows = buildRows(sessions, decisions, new Map([['seen', { stoppedAt: 50, cleared: false }]]))
    expect(rows.map((r) => r.marker.tone)).toEqual(['waiting', 'choice', 'released', 'done', 'limit', 'working', 'seen', 'idle'])
    expect(ids(rows)).toEqual(['yesno', 'choice', 'released', 'done', 'limit', 'working', 'seen', 'idle'])
  })

  it('puts the turns an API error ended above the green ✓ rows, and the seen ones among the blue ones', () => {
    const sessions = [
      session('done', 'idle', undefined, { stoppedAt: 10 }),
      session('failed', 'idle', undefined, { stoppedAt: 60, apiError: true }),
      session('seen', 'idle', undefined, { stoppedAt: 20 }),
      session('failed-seen', 'idle', undefined, { stoppedAt: 30, apiError: true }),
      session('working', 'working'),
    ]
    const seen = new Map([
      ['seen', { stoppedAt: 20, cleared: false }],
      ['failed-seen', { stoppedAt: 30, cleared: false }],
    ])
    expect(ids(buildRows(sessions, [], seen))).toEqual(['failed', 'done', 'working', 'failed-seen', 'seen'])
  })

  it('keeps the muted rows at the bottom by name, whatever they do, except one that waits on a request', () => {
    const sessions = [
      session('m-done', 'idle', undefined, { stoppedAt: 60 }),
      session('m-busy', 'working'),
      session('m-asks', 'waiting', 45),
      session('idle', 'idle'),
      session('done', 'idle', undefined, { stoppedAt: 70 }),
    ]
    const muted = new Set(['m-done', 'm-busy', 'm-asks'])
    const rows = buildRows(sessions, [decision('d', 'm-asks', 45)], NONE_SEEN, new Map([['m-done', 1]]), muted)
    expect(ids(rows)).toEqual(['m-asks', 'done', 'idle', 'm-busy', 'm-done'])
    expect(rows.at(-1)?.marker.tone).toBe('done')
  })

  describe('the rows back from a timed exclusion with the due mark', () => {
    // The due times (`list-cleanup.ts` `dueTimes`), invented epoch ms.
    const seenStop = new Map([['seen', { stoppedAt: 50, cleared: false }]])

    it('go right after the requests (yes/no, choice, released) and above everything else, whatever their marker', () => {
      const sessions = [
        session('idle', 'idle'),
        session('due-idle', 'idle'),
        session('done', 'idle', undefined, { stoppedAt: 60 }),
        session('due-working', 'working'),
        session('released', 'waiting', 30),
        session('due-seen', 'idle', undefined, { stoppedAt: 50 }),
        session('choice', 'waiting', 40),
        session('yesno', 'waiting', 45),
      ]
      const decisions = [
        decision('dr', 'released', 30, true),
        decision('dc', 'choice', 40, false, 'P:\\proj\\alpha', 'question'),
        decision('dy', 'yesno', 45),
      ]
      const due = new Map([
        ['due-idle', 300],
        ['due-working', 100],
        ['due-seen', 200],
      ])
      const rows = buildRows(sessions, decisions, new Map([['due-seen', { stoppedAt: 50, cleared: false }]]), due)
      // Within the group the earliest passed time first; the row keeps its own marker.
      expect(ids(rows)).toEqual(['yesno', 'choice', 'released', 'due-working', 'due-seen', 'due-idle', 'done', 'idle'])
      expect(rows.map((r) => r.marker.tone)).toEqual(['waiting', 'choice', 'released', 'working', 'seen', 'idle', 'done', 'idle'])
      expect(rows.map((r) => r.dueAt)).toEqual([undefined, undefined, undefined, 100, 200, 300, undefined, undefined])
    })

    it('stay in their request group while they wait on a request', () => {
      const sessions = [session('done', 'idle', undefined, { stoppedAt: 60 }), session('due-yesno', 'waiting', 20), session('due-released', 'waiting', 10), session('due-idle', 'idle')]
      const decisions = [decision('dy', 'due-yesno', 20), decision('dr', 'due-released', 10, true)]
      const due = new Map([
        ['due-yesno', 5],
        ['due-released', 5],
        ['due-idle', 9],
      ])
      const rows = buildRows(sessions, decisions, NONE_SEEN, due)
      expect(rows.map((r) => [r.sessionId, r.marker.tone])).toEqual([
        ['due-yesno', 'waiting'],
        ['due-released', 'released'],
        ['due-idle', 'idle'],
        ['done', 'done'],
      ])
    })

    it('go by their due time, the earliest first, then by name, whatever their activity', () => {
      const sessions = [
        session('late', 'idle', undefined, { lastEventAt: 1, name: 'alpha' }),
        session('early', 'idle', undefined, { lastEventAt: 900, name: 'omega' }),
        session('tie-b', 'idle', undefined, { name: 'kappa' }),
        session('tie-a', 'idle', undefined, { name: 'beta' }),
        session('seen', 'idle', undefined, { stoppedAt: 50 }),
      ]
      const due = new Map([
        ['late', 500],
        ['early', 100],
        ['tie-b', 300],
        ['tie-a', 300],
      ])
      expect(ids(buildRows(sessions, [], seenStop, due))).toEqual(['early', 'tie-a', 'tie-b', 'late', 'seen'])
    })

    it('without the due map no row is due', () => {
      expect(buildRows([session('i', 'idle')], [], NONE_SEEN).map((r) => r.dueAt)).toEqual([undefined])
    })
  })

  it('puts a session that waits on the sessions it prompted right after the working ones, naming them', () => {
    // Invented pipes in the measured shape (design doc "Cross-session messages").
    const pipe = String.raw`\\.\pipe\LOCAL\cc-msg-0a1b2c3d4e5f60718293a4b5c6d7e8f9`
    const other = String.raw`\\.\pipe\LOCAL\cc-msg-f9e8d7c6b5a4938271605f4e3d2c1b0a`
    const worksFor = (sessionId: string, name: string, status: Status, ...pipes: string[]) => ({
      ...session(sessionId, status, undefined, { name }),
      activity: { promptedBy: pipes.map((p) => ({ pipe: p })) },
    })
    const sessions = [
      session('seen', 'idle', undefined, { stoppedAt: 50 }),
      { ...session('hub', 'idle', undefined, { stoppedAt: 60, name: 'Orchestrator' }), messagingSocketPath: pipe },
      { ...session('peer', 'idle', undefined, { stoppedAt: 61, name: 'Reviewer' }), messagingSocketPath: other },
      worksFor('crm', 'CRM master', 'waiting', pipe),
      worksFor('app', 'BohemApp', 'working', pipe, other),
    ]
    const rows = buildRows(sessions, [], new Map([['seen', { stoppedAt: 50, cleared: false }]]))
    expect(rows.map((r) => [r.sessionId, r.marker.tone])).toEqual([
      ['crm', 'waiting'],
      ['app', 'working'],
      // Within the group the most recently touched first, as in the other finished groups.
      ['peer', 'waits-on'],
      ['hub', 'waits-on'],
      ['seen', 'seen'],
    ])
    const byId = new Map(rows.map((r) => [r.sessionId, r]))
    expect(byId.get('hub')!.waitsOn).toEqual(['BohemApp', 'CRM master'])
    expect(byId.get('peer')!.waitsOn).toEqual(['BohemApp'])
    expect(byId.get('app')!.promptedBy).toEqual(['Orchestrator', 'Reviewer'])
    expect(byId.get('crm')!.promptedBy).toEqual(['Orchestrator'])
    expect(byId.get('seen')!.waitsOn).toEqual([])
    expect(byId.get('seen')!.promptedBy).toEqual([])
  })

  it('counts a Notification wait without a request in the yes/no group', () => {
    const rows = buildRows([session('w', 'working'), session('n', 'waiting', 9)], [], NONE_SEEN)
    expect(ids(rows)).toEqual(['n', 'w'])
  })

  it('puts the longest waiting first in the yes/no and in the choice group', () => {
    const sessions = [session('y2', 'waiting', 20), session('c2', 'waiting', 25), session('y1', 'waiting', 10), session('c1', 'waiting', 15)]
    const decisions = [
      decision('dy2', 'y2', 20),
      decision('dc2', 'c2', 25, false, 'P:\\proj\\alpha', 'plan'),
      decision('dy1', 'y1', 10),
      decision('dc1', 'c1', 15, false, 'P:\\proj\\alpha', 'question'),
    ]
    expect(ids(buildRows(sessions, decisions, NONE_SEEN))).toEqual(['y1', 'y2', 'c1', 'c2'])
  })

  it('sorts an orphan row with the waiting rows by its oldest request', () => {
    const sessions = [session('w2', 'waiting', 30), session('w1', 'waiting', 10), session('i', 'idle')]
    const decisions = [decision('dw2', 'w2', 30), decision('o2', 'ghost', 25), decision('o1', 'ghost', 20), decision('dw1', 'w1', 10)]
    const rows = buildRows(sessions, decisions, NONE_SEEN)
    expect(ids(rows)).toEqual(['w1', 'ghost', 'w2', 'i'])
    expect(rows[1]?.waitingSince).toBe(20)
  })

  it('puts the most recently touched first in the other groups: the latest of activity, stop and wait', () => {
    const sessions = [
      // Last event at 100: older than the others' latest.
      session('a', 'idle', undefined, { lastEventAt: 100 }),
      // Its wait (300) is the latest of its values.
      session('b', 'idle', 300, { lastEventAt: 200 }),
      session('c', 'idle', undefined, { lastEventAt: 250 }),
    ]
    expect(ids(buildRows(sessions, [], NONE_SEEN))).toEqual(['b', 'c', 'a'])

    // The seen finishes (blue ✓) go the same way, and their stop counts too: s1's stop (400) is later
    // than s2's last event (395).
    const seen = [
      session('s2', 'idle', undefined, { stoppedAt: 380, lastEventAt: 395 }),
      session('s1', 'idle', undefined, { stoppedAt: 400, lastEventAt: 390 }),
    ]
    const seenAll = new Map([
      ['s1', { stoppedAt: 400, cleared: false }],
      ['s2', { stoppedAt: 380, cleared: false }],
    ])
    const seenRows = buildRows(seen, [], seenAll)
    expect(seenRows.map((r) => r.marker.tone)).toEqual(['seen', 'seen'])
    expect(ids(seenRows)).toEqual(['s1', 's2'])
  })

  it('puts the earliest finish first among the unseen finishes (green ✓), by the same latest time', () => {
    // d1's stop (400) is later than d2's last event (395): d2 has waited longer for the user.
    const done = [
      session('d1', 'idle', undefined, { stoppedAt: 400, lastEventAt: 390 }),
      session('d2', 'idle', undefined, { stoppedAt: 380, lastEventAt: 395 }),
      session('d3', 'idle', undefined, { stoppedAt: 410 }),
    ]
    const rows = buildRows(done, [], NONE_SEEN)
    expect(rows.map((r) => r.marker.tone)).toEqual(['done', 'done', 'done'])
    expect(ids(rows)).toEqual(['d2', 'd1', 'd3'])
  })

  it('sorts the working group by name, not by its activity, which moves with every event', () => {
    const sessions = [
      session('s1', 'working', undefined, { name: 'gamma', lastEventAt: 300 }),
      session('s2', 'working', undefined, { name: 'alpha', lastEventAt: 100 }),
      session('s3', 'working', undefined, { name: 'beta', lastEventAt: 200 }),
    ]
    expect(ids(buildRows(sessions, [], NONE_SEEN))).toEqual(['s2', 's3', 's1'])
    // A few seconds later: newer events in another order, the same rows.
    const later = sessions.map((s, i) => ({ ...s, activity: { lastEventAt: 400 - i * 50 } }))
    expect(ids(buildRows(later, [], NONE_SEEN))).toEqual(['s2', 's3', 's1'])
  })

  it('counts a held request from its arrival: a later Notification wait does not reorder the rows', () => {
    // The request of `early` came first, but its permission_prompt Notification moved its `waitingSince` later.
    const sessions = [session('late', 'waiting', 12), session('early', 'waiting', 16)]
    const decisions = [decision('de', 'early', 10), decision('dl', 'late', 12)]
    expect(ids(buildRows(sessions, decisions, NONE_SEEN))).toEqual(['early', 'late'])
  })

  it('does not count an old released request as the wait of a fresh held one', () => {
    // `mixed` carries the start of its released request as `waitingSince`, but what it holds is newer.
    const sessions = [session('mixed', 'waiting', 1), session('steady', 'waiting', 20)]
    const decisions = [decision('dr', 'mixed', 1, true), decision('dm', 'mixed', 50), decision('ds', 'steady', 20)]
    const rows = buildRows(sessions, decisions, NONE_SEEN)
    expect(rows.map((r) => [r.sessionId, r.marker.tone])).toEqual([
      ['steady', 'waiting'],
      ['mixed', 'waiting'],
    ])
    expect(selectOnShow(rows, decisions, undefined)).toBe('steady')
  })

  it('names a row by its tab title, and sorts and names the sessions it waits on by it too', () => {
    const pipe = String.raw`\\.\pipe\LOCAL\cc-msg-0a1b2c3d4e5f60718293a4b5c6d7e8f9`
    const titled = (sessionId: string, name: string, tabTitle: string | undefined, status: Status) => ({
      ...session(sessionId, status, undefined, { name }),
      activity: { tabTitle, promptedBy: [{ pipe }] },
    })
    const sessions = [
      // By the daemon names the order would be zeta-1a, then alpha-2b; by the tab titles it turns.
      titled('w1', 'alpha-2b', 'Zárás előkészítése', 'working'),
      titled('w2', 'zeta-1a', 'Ajánlatok átnézése', 'working'),
      titled('w3', 'mid-3c', undefined, 'working'),
      { ...session('hub', 'idle', undefined, { stoppedAt: 60, name: 'hub-4d' }), messagingSocketPath: pipe },
    ]
    const rows = buildRows(sessions, [], NONE_SEEN)
    expect(rows.map((r) => r.name)).toEqual(['Ajánlatok átnézése', 'mid-3c', 'Zárás előkészítése', 'hub-4d'])
    expect(rows.find((r) => r.sessionId === 'hub')?.waitsOn).toEqual(['Ajánlatok átnézése', 'mid-3c', 'Zárás előkészítése'])
  })

  it('ignores a tab title of the wrong type, which the daemon message may carry unchecked', () => {
    const odd = { ...session('o', 'idle', undefined, { name: 'omega-5e' }), activity: { tabTitle: 12 } }
    expect(buildRows([odd], [], NONE_SEEN)[0]?.name).toBe('omega-5e')
  })

  it('does not throw on a session without a name or an activity, which the daemon message may lack', () => {
    const bare = { sessionId: 'bare', status: 'working' as const }
    const rows = buildRows([bare, session('k', 'working', undefined, { name: 'kappa' })], [], NONE_SEEN)
    expect(ids(rows)).toEqual(['bare', 'k'])
    expect(rows[0]?.name).toBe('')
    const idle = buildRows([{ sessionId: 'quiet', status: 'idle' as const }, session('i', 'idle', undefined, { lastEventAt: 5 })], [], NONE_SEEN)
    expect(ids(idle)).toEqual(['i', 'quiet'])
  })

  it('sorts the released group by recent activity, not by its wait', () => {
    // r2 waits longer, r1 was active later.
    const sessions = [session('r2', 'waiting', 10, { lastEventAt: 40 }), session('r1', 'waiting', 20, { lastEventAt: 50 })]
    const decisions = [decision('d2', 'r2', 10, true), decision('d1', 'r1', 20, true)]
    expect(ids(buildRows(sessions, decisions, NONE_SEEN))).toEqual(['r1', 'r2'])
  })

  it('puts a row without any time after the touched ones of its group', () => {
    const sessions = [session('none', 'idle'), session('touched', 'idle', undefined, { lastEventAt: 5 })]
    expect(ids(buildRows(sessions, [], NONE_SEEN))).toEqual(['touched', 'none'])
  })

  it('breaks ties by name, then by session id, whatever the input order', () => {
    const sessions = [
      session('s3', 'idle', undefined, { name: 'beta' }),
      session('s2', 'idle', undefined, { name: 'alpha' }),
      session('s1', 'idle', undefined, { name: 'alpha' }),
    ]
    expect(ids(buildRows(sessions, [], NONE_SEEN))).toEqual(['s1', 's2', 's3'])
    expect(ids(buildRows([...sessions].reverse(), [], NONE_SEEN))).toEqual(['s1', 's2', 's3'])
  })
})

describe('panelRequest', () => {
  it('gives the selected row and its active request, the one the panel shows', () => {
    const [row] = buildRows([session('a', 'waiting', 4)], [decision('old', 'a', 1, true), decision('live', 'a', 2)], NONE_SEEN)
    const panel = panelRequest(row)
    expect(panel?.row.sessionId).toBe('a')
    expect(panel?.decision.id).toBe('live')
  })

  it('is undefined without a selected row or without a request: then the status bar names the source', () => {
    const [row] = buildRows([session('i', 'idle')], [], NONE_SEEN)
    expect(panelRequest(row)).toBeUndefined()
    expect(panelRequest(undefined)).toBeUndefined()
  })
})

describe('waitsOutsideApp', () => {
  it('is true for a waiting session without a held request (registry or Notification wait)', () => {
    // E.g. the app restarted while the session was already waiting: the request went to the old daemon.
    const [row] = buildRows([session('r', 'waiting', 4)], [], NONE_SEEN)
    expect(row !== undefined && waitsOutsideApp(row)).toBe(true)
  })

  it('is false when the app holds a request for the row', () => {
    const [row] = buildRows([session('a', 'waiting', 4)], [decision('d', 'a', 4)], NONE_SEEN)
    expect(row !== undefined && waitsOutsideApp(row)).toBe(false)
  })

  it('is false for a session that is not waiting', () => {
    const rows = buildRows([session('i', 'idle'), session('k', 'working')], [], NONE_SEEN)
    expect(rows.map(waitsOutsideApp)).toEqual([false, false])
  })
})

describe('selectOnShow without a waiting row', () => {
  it('selects the earliest unseen finish, the top green ✓, over the current selection', () => {
    const sessions = [
      session('late', 'idle', undefined, { stoppedAt: 300 }),
      session('early', 'idle', undefined, { stoppedAt: 100 }),
      session('busy', 'working'),
      session('old', 'idle', undefined, { stoppedAt: 50 }),
    ]
    const rows = buildRows(sessions, [], new Map([['old', { stoppedAt: 50, cleared: false }]]))
    expect(rows.map((r) => [r.sessionId, r.marker.tone])).toEqual([
      ['early', 'done'],
      ['late', 'done'],
      ['busy', 'working'],
      ['old', 'seen'],
    ])
    expect(selectOnShow(rows, [], 'busy')).toBe('early')
  })

  it('keeps a waiting row first: a released request wins over an unseen finish', () => {
    const sessions = [session('r', 'waiting', 5), session('d', 'idle', undefined, { stoppedAt: 1 })]
    const decisions = [decision('dr', 'r', 5, true)]
    const rows = buildRows(sessions, decisions, NONE_SEEN)
    expect(selectOnShow(rows, decisions, 'd')).toBe('r')
  })

  it('keeps the current selection without an unseen finish, and a notification still wins', () => {
    const sessions = [session('busy', 'working'), session('i', 'idle'), session('d', 'idle', undefined, { stoppedAt: 1 })]
    const rows = buildRows(sessions.slice(0, 2), [], NONE_SEEN)
    expect(selectOnShow(rows, [], 'i')).toBe('i')
    const withFinish = buildRows(sessions, [], NONE_SEEN)
    expect(selectOnShow(withFinish, [], 'i', 'busy')).toBe('busy')
  })
})

describe('selection with a registry-only wait', () => {
  it('selects the registry-only waiting session on show: it is the oldest waiting', () => {
    const rows = buildRows([session('r', 'waiting', 2), session('i', 'idle')], [], NONE_SEEN)
    expect(selectOnShow(rows, [], 'i')).toBe('r')
  })

  it('moves to it after a decision instead of hiding', () => {
    const decisions = [decision('d', 'a', 1)]
    const rows = buildRows([session('a', 'waiting', 1), session('r', 'waiting', 2), session('i', 'idle')], decisions, NONE_SEEN)
    expect(nextAfterDecision(rows, decisions, decisions[0]!, true)).toEqual({ select: 'r', hide: false, staysOnSession: false })
  })
})

describe('selection over merged rows', () => {
  it('selects, moves to and steps past an orphan row like any other row', () => {
    const decisions = [decision('o', 'ghost', 3)]
    const rows = buildRows([session('i', 'idle'), session('k', 'working')], decisions, NONE_SEEN)
    expect(selectOnShow(rows, decisions, 'k')).toBe('ghost')
    expect(moveSelection(rows.map((r) => r.sessionId), 'ghost', 1)).toBe('k')
    expect(nextAfterDecision(rows, decisions, decisions[0]!, true)).toEqual({ hide: true, staysOnSession: false })
  })

  it('preselects the longest waiting decidable row, even when a younger yes/no row is listed first', () => {
    const decisions = [decision('dy', 'yesno', 20), decision('dc', 'choice', 10, false, 'P:\\proj\\alpha', 'question')]
    const rows = buildRows([session('yesno', 'waiting', 20), session('choice', 'waiting', 10)], decisions, NONE_SEEN)
    expect(rows.map((r) => r.sessionId)).toEqual(['yesno', 'choice'])
    expect(selectOnShow(rows, decisions, undefined)).toBe('choice')
    expect(nextAfterDecision(rows, decisions, decisions[1]!, true)).toEqual({ select: 'yesno', hide: false, staysOnSession: false })
  })

  it('falls back to the longest waiting released row, not the most recently active one', () => {
    const decisions = [decision('d1', 'r1', 10, true), decision('d2', 'r2', 20, true)]
    const sessions = [session('r1', 'waiting', 10, { lastEventAt: 30 }), session('r2', 'waiting', 20, { lastEventAt: 40 })]
    const rows = buildRows(sessions, decisions, NONE_SEEN)
    expect(rows.map((r) => r.sessionId)).toEqual(['r2', 'r1'])
    expect(selectOnShow(rows, decisions, undefined)).toBe('r1')
  })
})

describe('rowFolder', () => {
  it('is the session\'s cwd', () => {
    expect(rowFolder({ session: { cwd: 'P:\\proj\\alpha' }, decisions: [{ cwd: 'P:\\proj\\beta' }] })).toBe('P:\\proj\\alpha')
  })

  it('is the oldest request\'s cwd for a row without a session', () => {
    expect(rowFolder({ decisions: [{ cwd: 'P:\\proj\\beta' }, { cwd: 'P:\\proj\\gamma' }] })).toBe('P:\\proj\\beta')
  })

  it('is undefined when the app knows no folder', () => {
    expect(rowFolder({ session: { cwd: '' }, decisions: [] })).toBeUndefined()
    expect(rowFolder({ decisions: [{ cwd: '' }] })).toBeUndefined()
    expect(rowFolder({ decisions: [] })).toBeUndefined()
  })
})

describe('pendingBadge', () => {
  it('counts the requests the app can still decide once there is more than one', () => {
    expect(pendingBadge([decision('a', 's', 1), decision('b', 's', 2)])).toBe('2 vár')
    expect(pendingBadge([decision('a', 's', 1), decision('b', 's', 2), decision('c', 's', 3)])).toBe('3 vár')
  })

  it('has no badge for one request or none', () => {
    expect(pendingBadge([decision('a', 's', 1)])).toBeUndefined()
    expect(pendingBadge([])).toBeUndefined()
  })

  it('leaves out released requests, which only VS Code can decide', () => {
    expect(pendingBadge([decision('a', 's', 1, true), decision('b', 's', 2)])).toBeUndefined()
    expect(pendingBadge([decision('a', 's', 1, true), decision('b', 's', 2), decision('c', 's', 3)])).toBe('2 vár')
  })
})

describe('a row with an unread answer', () => {
  const answered = (lastEventAt: number) => session('answered', 'working', undefined, { buriedAnswerAt: 50, lastEventAt })
  const order = (rows: readonly { sessionId: string }[]): string[] => rows.map((row) => row.sessionId)

  it('keeps the working marker, among the green ✓ rows by the time of the answer', () => {
    const others = [session('early', 'idle', undefined, { stoppedAt: 40 }), session('late', 'idle', undefined, { stoppedAt: 60 }), session('busy', 'working')]
    for (const lastEventAt of [55, 900]) {
      const rows = buildRows([...others, answered(lastEventAt)], [], NONE_SEEN)
      expect(order(rows)).toEqual(['early', 'answered', 'late', 'busy'])
      expect(rows[1]).toMatchObject({ answerAt: 50, marker: { tone: 'working' } })
    }
  })

  it('is selected when the overlay appears, but not over a request', () => {
    const rows = buildRows([session('busy', 'working'), answered(900)], [], NONE_SEEN)
    expect(selectOnShow(rows, [], 'busy')).toBe('answered')
    const waiting = decision('d1', 'busy', 5)
    expect(selectOnShow(buildRows([session('busy', 'waiting', 5), answered(900)], [waiting], NONE_SEEN), [waiting], undefined)).toBe('busy')
  })

  it('is a plain working row once the answer was seen, and a muted one keeps no answer', () => {
    const seen = new Map<string, SeenFinish>([['answered', { stoppedAt: 50, cleared: false }]])
    expect(order(buildRows([session('busy', 'working', undefined, { name: 'a' }), answered(900)], [], seen))).toEqual(['busy', 'answered'])
    const [muted] = buildRows([answered(900)], [], NONE_SEEN, new Map(), new Set(['answered']))
    expect(muted?.answerAt).toBeUndefined()
  })
})
