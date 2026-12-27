import type { SessionStatus } from '@claudeswitcher/core'
import type { WeeklyReset } from '../shared/excluded-sessions.js'
import { t } from '../shared/i18n.js'
import type { MarkerTone } from './session-marker.js'
import { muteTag } from './mute-mark.js'
import { filterRows, type SearchableRow } from './session-search.js'
import { todoTag, type TodoView } from './todo-mark.js'
import { untilClock } from './until-time.js'

/**
 * The list's cleanup keys: Delete and Backspace are one "done with it" key (`isDoneKey`), which
 * first clears a finish's ✓ and the due mark of a session back from a timed exclusion, then moves
 * the session out of the list into the excluded group at its bottom, or brings it back
 * (`doneKeyAction`); Shift with either opens the bar that excludes it until a time (`UntilBar.tsx`).
 * Pure; App owns the keys (in its window handler `onKey`, outside every text field, so the keys
 * still edit the search field and a deny reason, and not in the peek), the group's open state
 * (closed on every `shown`), and sends the changes to the main process, which checks them against
 * the daemon's state.
 */

/** The fields of a keydown the keys read. */
interface KeyLike {
  key: string
  repeat: boolean
  ctrlKey: boolean
  altKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

/** A plain key: no Ctrl, Alt (AltGr) or Meta, and no Shift either, so Shift+Delete is not taken; not held. */
function isPlain(event: KeyLike, key: string): boolean {
  return event.key === key && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
}

/**
 * The keys of "done with it", which do the same (the owner, 2026-12-03: "a delete és a backspace
 * legyen ugyanaz"). No letter: the decision panel's buttons are letters (`decision-actions.ts`
 * `ACTION_BUTTONS`).
 */
const DONE_KEYS: ReadonlySet<string> = new Set(['Delete', 'Backspace'])

/**
 * The key that opens the time bar under the selected row (`UntilBar.tsx`), to exclude its session
 * until a time, or to give an excluded one a new time: Shift with Delete or Backspace (`DONE_KEYS`),
 * no Ctrl, Alt or Meta, not held. It never excludes by itself: only a time the bar confirms does.
 */
export function isTimedExcludeKey(event: KeyLike): boolean {
  return DONE_KEYS.has(event.key) && event.shiftKey && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey
}

/**
 * The "done with it" key on the selected row: a plain Delete or Backspace (`isPlain`), each doing
 * what `doneKeyAction` says.
 */
export function isDoneKey(event: KeyLike): boolean {
  return [...DONE_KEYS].some((key) => isPlain(event, key))
}

/** The markers of a finish's ✓: green unseen, blue seen (`session-marker.ts`). */
const FINISH_TONES: ReadonlySet<MarkerTone> = new Set<MarkerTone>(['done', 'seen', 'failed', 'failed-seen'])

/**
 * Whether the row shows a finish's ✓ that the done key clears: a row with a session whose marker is
 * the green or the blue ✓, or the ⚠ of a failed turn, or with an unread answer (rows.ts
 * `Row.answerAt`), whose `✓ válasz` tag it takes off. Not a usage limit row (◷), whose turn finished too but which shows no ✓.
 */
export function showsFinishMark(row: { session?: unknown; marker: { tone: MarkerTone }; answerAt?: number | undefined }): boolean {
  return row.session !== undefined && (FINISH_TONES.has(row.marker.tone) || row.answerAt !== undefined)
}

/**
 * What the done key (`isDoneKey`) does on a row: `clear` takes its ✓ (`showsFinishMark`) and its due
 * mark (`dueMarkOf`) off, each where there is one; on a row without either, `exclude` moves its
 * session into the excluded group; on an excluded row, `include` brings it back at once, a ✓ or
 * not (an excluded row carries no due mark, `dueMarkOf`, and a ✓ in the group is no reason to keep
 * it out). So a finished row takes two presses to leave the list, and a second press never undoes
 * the first. A ◷ row has no ✓ to take off (`showsFinishMark`), so its first press excludes it
 * unless it has the due mark. A row without a session: `undefined`, nothing happens.
 */
export function doneKeyAction(
  row: { sessionId: string; session?: unknown; marker: { tone: MarkerTone }; answerAt?: number | undefined },
  exclusion: ExclusionState,
): 'clear' | 'exclude' | 'include' | undefined {
  if (row.session === undefined) return undefined
  if (exclusion.excluded.has(row.sessionId)) return 'include'
  return showsFinishMark(row) || dueMarkOf(row, exclusion) !== undefined ? 'clear' : 'exclude'
}

/** What ←/→ do around the excluded group (`groupArrow`). */
export type GroupArrow = 'open' | 'close' | 'to-header'

/**
 * ←/→ on the excluded group, as in a tree view (asked by the owner, 2026-11-22): → on the closed
 * group's header opens it; ← on one of the open group's rows selects the header; ← on the open
 * group's header closes it. `place` is where the selection is. Anything else: `undefined`, the
 * arrow does nothing. Only a plain arrow (`isPlain`): a held arrow acts once, so a held ← on a row
 * selects the header and does not go on to close the group.
 */
export function groupArrow(event: KeyLike, place: 'header' | 'group-row' | 'other', open: boolean): GroupArrow | undefined {
  if (isPlain(event, 'ArrowRight')) return place === 'header' && !open ? 'open' : undefined
  if (isPlain(event, 'ArrowLeft')) {
    if (place === 'group-row') return 'to-header'
    if (place === 'header' && open) return 'close'
  }
  return undefined
}

/** The excluded group's texts, each read in the active language when it is used. */
export const EXCLUDED_TEXT = {
  /** The group's header, with the number of its rows. */
  group: (count: number): string => t('excluded.group', { count }),
  get groupTitle(): string {
    return t('excluded.groupTitle')
  },
  /** The tag of an excluded session's row outside the group: one that waits, or one the search found. */
  get tag(): string {
    return t('excluded.tag')
  },
  get tagTitle(): string {
    return t('excluded.tagTitle')
  },
  /** The title of the tag on a row the search found in the group (`ListView.excludedMatches`). */
  get matchTitle(): string {
    return t('excluded.matchTitle')
  },
  /** The tag of a session that came back because it started running, until the first jump to it. */
  get returnedTag(): string {
    return t('excluded.returnedTag')
  },
  get returnedTitle(): string {
    return t('excluded.returnedTitle')
  },
  /** The tag of a session excluded while running, wherever its row shows. */
  get whileRunningTag(): string {
    return t('excluded.whileRunningTag')
  },
  get whileRunningTitle(): string {
    return t('excluded.whileRunningTitle')
  },
  /** The tag of a session excluded until a time, wherever its row shows: until when (`untilClock`). */
  untilTag: (until: number, now: number): string => t('until.until', { when: untilClock(until, now) }),
  untilTitle: (until: number, now: number): string => t('excluded.untilTitle', { when: untilClock(until, now) }),
  /** The tag of a session whose exclusion time has passed, until the first jump to it or a done key on its row. */
  get dueTag(): string {
    return t('excluded.dueTag')
  },
  dueTitle: (until: number, now: number): string => t('excluded.dueTitle', { when: untilClock(until, now) }),
}

/** The excluded sessions as the list reads them (`renderer/useExcludedSessions.ts` `readExcludedSessions`). */
export interface ExclusionState {
  /** The excluded session ids. */
  excluded: ReadonlySet<string>
  /** Those of them excluded while running (`whileRunning`), which stay out when they run again. */
  whileRunning: ReadonlySet<string>
  /** The sessions that came back because they started running, until the first jump to each. */
  returned: ReadonlySet<string>
  /** Those of the excluded sessions excluded until a time, to the time (epoch ms). */
  until: ReadonlyMap<string, number>
  /**
   * The sessions whose exclusion time has passed, to that time: back in the list with the due mark,
   * until the first jump to each or a done key (`isDoneKey`) on its row.
   */
  due: ReadonlyMap<string, number>
  /**
   * The sessions with a to-do mark set by hand (T, `todo-mark.ts`), to the mark and when it was set;
   * the done key and an exclusion leave it alone.
   */
  todo: ReadonlyMap<string, TodoView>
  /** The sessions muted by hand (N, `mute-mark.ts`). */
  muted: ReadonlySet<string>
  /** The weekly reset from `config.json`, for the bar's preset and the `limit` phrase; `undefined` while not set. */
  weeklyReset: WeeklyReset | undefined
}

/**
 * The selection id of the excluded group's header. Not a session id: the registry's ids are UUIDs,
 * and no UUID starts with a NUL.
 */
export const EXCLUDED_GROUP_ID = '\u0000excluded-group'

/** The part of a row the excluded group reads; `rows.ts` `Row` fits it. */
interface GroupableRow extends SearchableRow {
  sessionId: string
  status: SessionStatus
  decisions: readonly unknown[]
}

/**
 * Whether the row goes into the excluded group: its session is excluded, and nothing of it waits
 * for the user. The safety rule: a session with a pending request (`decisions`, a released one
 * included) or a wait the app holds no request for (`status` `waiting`, `rows.ts` `waitsOutsideApp`)
 * stays in the list, with the `kizárt` tag (`showsExcludedTag`), so it never blocks unseen; once
 * nothing waits, it goes back into the group. A row without a session (only its requests) is never
 * excluded.
 */
export function inExcludedGroup(row: GroupableRow, excluded: ReadonlySet<string>): boolean {
  return row.session !== undefined && excluded.has(row.sessionId) && row.decisions.length === 0 && row.status !== 'waiting'
}

/** Whether the row shows in the list with the `kizárt` tag: its session is excluded, but something of it waits (`inExcludedGroup`). */
export function showsExcludedTag(row: GroupableRow, excluded: ReadonlySet<string>): boolean {
  return row.session !== undefined && excluded.has(row.sessionId) && !inExcludedGroup(row, excluded)
}

/** Where a row shows (`listView`): above the group, among the search's matches in the group, or in the open group. */
export type RowPlace = 'list' | 'match' | 'group'

/** A small tag after a row's name, with its tooltip. */
export interface RowTag {
  text: string
  title: string
  /** The due tag (`dueMarkOf`), which App colours so it stands out from the to-do mark set by hand. */
  due?: true
}

/**
 * The time of the row's due mark, while it shows one: its session's exclusion time has passed, it
 * is not excluded again, and it has no to-do mark set by hand, whose tag wins (`exclusionTags`).
 * `undefined` otherwise, and on a row without a session. A due mark behind a to-do mark still ends
 * with the first jump or a new exclusion (`main/excluded-sessions.ts`), but the done key
 * (`doneKeyAction`) does not spend a press on a mark the row does not show.
 */
export function dueMarkOf(row: { sessionId: string; session?: unknown }, exclusion: ExclusionState): number | undefined {
  if (row.session === undefined || exclusion.todo.has(row.sessionId)) return undefined
  return dueTimes(exclusion).get(row.sessionId)
}

/**
 * The sessions with the due mark, to the time their exclusion passed, for the list's due group
 * (`rows.ts` `buildRows`): every session whose time has passed and that is not excluded again. A
 * to-do mark set by hand (`todo`) hides the due tag (`dueMarkOf`) but not the mark under it, which
 * still ends with the first jump or a new exclusion (`main/excluded-sessions.ts`), so such a row
 * keeps its place: pressing T never moves a row.
 */
export function dueTimes(exclusion: ExclusionState): ReadonlyMap<string, number> {
  return new Map([...exclusion.due].filter(([sessionId]) => !exclusion.excluded.has(sessionId)))
}

/**
 * The tags a row carries for its exclusion, in their order, at `now` (the until tag names its day
 * relative to today). The `kizárt` tag on an excluded row that stays in the list because something
 * of it waits (`showsExcludedTag`), and on a row the search found in the group, which shows dimmed
 * among the matches; none in the open group, whose header says it already. After it, on a session
 * excluded until a time, the until tag (`csütörtök 08:00-ig`), and on a session excluded while
 * running, the `futáskor se jön vissza` tag, both wherever the row shows, so in the group alone
 * too. On a session that came back because it started running (not excluded any more), the
 * `kizárt, de fut` tag; on one whose time has passed (`dueMarkOf`), the `teendő` tag; on one with a
 * to-do mark set by hand, wherever the row shows, its own tag (`todo-mark.ts` `todoTag`), which
 * takes the due tag's place, so a row shows one to-do tag; and on a muted one the `néma` tag. A row without a session carries none.
 */
export function exclusionTags(row: GroupableRow, place: RowPlace, exclusion: ExclusionState, now: number): RowTag[] {
  if (row.session === undefined) return []
  const tags: RowTag[] = []
  if (place === 'match') tags.push({ text: EXCLUDED_TEXT.tag, title: EXCLUDED_TEXT.matchTitle })
  else if (place === 'list' && showsExcludedTag(row, exclusion.excluded)) tags.push({ text: EXCLUDED_TEXT.tag, title: EXCLUDED_TEXT.tagTitle })
  const excluded = exclusion.excluded.has(row.sessionId)
  const until = excluded ? exclusion.until.get(row.sessionId) : undefined
  if (until !== undefined) tags.push({ text: EXCLUDED_TEXT.untilTag(until, now), title: EXCLUDED_TEXT.untilTitle(until, now) })
  if (excluded && exclusion.whileRunning.has(row.sessionId)) {
    tags.push({ text: EXCLUDED_TEXT.whileRunningTag, title: EXCLUDED_TEXT.whileRunningTitle })
  }
  if (!excluded && exclusion.returned.has(row.sessionId)) {
    tags.push({ text: EXCLUDED_TEXT.returnedTag, title: EXCLUDED_TEXT.returnedTitle })
  }
  const due = dueMarkOf(row, exclusion)
  if (due !== undefined) tags.push({ text: EXCLUDED_TEXT.dueTag, title: EXCLUDED_TEXT.dueTitle(due, now), due: true })
  const todo = exclusion.todo.get(row.sessionId)
  if (todo !== undefined) tags.push(todoTag(todo.mark))
  if (exclusion.muted.has(row.sessionId)) tags.push(muteTag())
  return tags
}

/** The rows the list shows above the excluded group, in their order: every row not in the group. */
export function keptRows<R extends GroupableRow>(rows: readonly R[], excluded: ReadonlySet<string>): R[] {
  return rows.filter((row) => !inExcludedGroup(row, excluded))
}

/** What the list shows. */
export interface ListView<R> {
  /** The rows above the group (`keptRows`), or while the search is open, its matches among them. */
  rows: R[]
  /**
   * While the search is open, its matches among the excluded group's rows, in the list's order,
   * after `rows`; empty while it is closed.
   */
  excludedMatches: R[]
  /** The excluded group's rows, in the list's order; empty while the group's header does not show. */
  group: R[]
  /** Whether the group's header shows: it has rows, and the search is closed. */
  groupShown: boolean
  /** Whether the group's rows show under the header. */
  groupOpen: boolean
  /**
   * The selectable items in order (`selection.ts` works on them): the rows, the search's matches
   * in the group, the header (`EXCLUDED_GROUP_ID`), then the group's rows while it is open.
   */
  ids: string[]
}

/**
 * The list from all rows (`rows.ts` `buildRows`), the excluded session ids, the search's query
 * (`undefined` while it is closed) and whether the group is open. The search finds the rows above
 * the group first, the tagged ones included, then the group's rows (`excludedMatches`, which App
 * dims and tags), so the first match, the one the search selects and Enter opens, is a session
 * that is not excluded whenever one matches. The group's header does not show while the search is
 * open: its matches are among the search's rows already.
 */
export function listView<R extends GroupableRow>(
  allRows: readonly R[],
  excluded: ReadonlySet<string>,
  query: string | undefined,
  open: boolean,
): ListView<R> {
  const kept = keptRows(allRows, excluded)
  const inGroup = allRows.filter((row) => inExcludedGroup(row, excluded))
  const rows = query === undefined ? kept : filterRows(kept, query)
  const excludedMatches = query === undefined ? [] : filterRows(inGroup, query)
  const groupShown = query === undefined && inGroup.length > 0
  const groupOpen = groupShown && open
  const ids = [
    ...rows.map((row) => row.sessionId),
    ...excludedMatches.map((row) => row.sessionId),
    ...(groupShown ? [EXCLUDED_GROUP_ID] : []),
    ...(groupOpen ? inGroup.map((row) => row.sessionId) : []),
  ]
  return { rows, excludedMatches, group: groupShown ? inGroup : [], groupShown, groupOpen, ids }
}

/** Where an item is among the list's items (`ListView.ids`): above the group's header, in the group, or not listed. */
function sideOf(ids: readonly string[], id: string): 'list' | 'group' | 'gone' {
  const at = ids.indexOf(id)
  if (at === -1) return 'gone'
  const header = ids.indexOf(EXCLUDED_GROUP_ID)
  return header === -1 || at < header ? 'list' : 'group'
}

/**
 * Where the selection goes when the done key (Delete or Backspace, `isDoneKey`) has moved the row
 * `moved` and the list's items change from `before` to `after`. A selection on another row stays
 * while that row is listed. A selection on the moved row stays only while the row stays on its side
 * of the group's header (a waiting row, which keeps its place and only gains or loses its tag,
 * `showsExcludedTag`); a row that went into the group or came out of it leaves the selection behind,
 * on the next item after it that is still listed, else on the nearest one before it. So after the
 * key the selection is on the row below; after the last row it is on the group's header when the
 * group was there already (where a second press does nothing), else, on the first exclusion, which
 * only now adds the header, on the row above. Never on a row the user did not see selected, and a
 * second press does not undo the first, except on a row that stays in place (a waiting one, whose
 * tag shows the change). While the search is open there is no header, so a row moved by the key
 * stays among the matches, on the same side, and keeps
 * the selection: it only changes between the kept matches and the excluded ones, and its look and
 * tag show the change.
 */
export function selectionAfterChange(
  before: readonly string[],
  after: readonly string[],
  selected: string | undefined,
  moved: string,
): string | undefined {
  if (selected === undefined) return undefined
  const stays = selected === moved ? sideOf(before, moved) === sideOf(after, moved) : after.includes(selected)
  if (stays) return selected
  const at = before.indexOf(selected)
  if (at === -1) return selected
  const listed = new Set(after.filter((id) => id !== moved))
  return before.slice(at + 1).find((id) => listed.has(id)) ?? before.slice(0, at).findLast((id) => listed.has(id))
}
