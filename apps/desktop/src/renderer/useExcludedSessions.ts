import { isRecord } from '@claudeswitcher/core/browser'
import { useEffect } from 'react'
import { readDueEntries, readExcludedEntries, readSessionIds, readTodoEntries, readWeeklyReset } from '../shared/excluded-sessions.js'
import type { ExclusionState } from './list-cleanup.js'
import { useShownValue } from './useShownValue.js'

const NONE_EXCLUDED: ExclusionState = {
  excluded: new Set(),
  whileRunning: new Set(),
  returned: new Set(),
  until: new Map(),
  due: new Map(),
  todo: new Map(),
  muted: new Set(),
  weeklyReset: undefined,
}

/**
 * The excluded sessions from the IPC reply and the push (`OVERLAY_CHANNELS.excludedSessions`,
 * `setExcluded`, `setExcludedUntil`, `clearDue`, `setTodo`, `setMuted`, `excludedChanged`): a
 * `shared/excluded-sessions.ts` `ExcludedReply`. Never throws: an item that is not an entry, a due
 * mark, a to-do mark or a session id drops out (`readExcludedEntries`, `readDueEntries`,
 * `readTodoEntries`, `readSessionIds`), a malformed weekly reset counts as not
 * set (`readWeeklyReset`), and anything that is not such an object gives nothing excluded, so the
 * worst case is an excluded session shown in the list.
 */
export function readExcludedSessions(raw: unknown): ExclusionState {
  if (!isRecord(raw)) return NONE_EXCLUDED
  const entries = readExcludedEntries(raw['excluded'])
  const until = new Map<string, number>()
  for (const entry of entries) if (entry.until !== undefined) until.set(entry.sessionId, entry.until)
  return {
    excluded: new Set(entries.map((entry) => entry.sessionId)),
    whileRunning: new Set(entries.filter((entry) => entry.whileRunning).map((entry) => entry.sessionId)),
    returned: new Set(readSessionIds(raw['returned'])),
    until,
    due: new Map(readDueEntries(raw['due']).map((entry) => [entry.sessionId, entry.until])),
    todo: new Map(readTodoEntries(raw['todo']).map((entry) => [entry.sessionId, { mark: entry.sticky ? 'sticky' : 'once', markedAt: entry.markedAt }])),
    muted: new Set(readSessionIds(raw['muted'])),
    weeklyReset: readWeeklyReset(raw['weeklyReset']),
  }
}

function fetchExcludedSessions(): Promise<unknown> {
  return window.claudeswitcher.excludedSessions()
}

/**
 * The sessions the user moved out of the list, and the ones that came back because they started
 * running or because their time passed, and the to-do marks, as the main process keeps them
 * (`main/excluded-sessions.ts`). Read when the page loads and on every `shown`; the reply of an
 * exclusion (`setExcluded`), of a time from the bar (`setExcludedUntil`), of a Delete or Backspace
 * on a due row (`clearDue`) and of T (`setTodo`) answers with the whole value, which App passes to
 * the returned function, so the row moves at once; and every push of the main process (a session
 * that came back, a mark the first jump or a new prompt ended, a session gone) goes through the same
 * reply order (`useShownValue`), as `useAutoAccept`'s.
 */
export function useExcludedSessions(): [
  ExclusionState,
  (reply: Promise<unknown>, onApplied?: (exclusion: ExclusionState) => void) => void,
] {
  const [exclusion, track] = useShownValue(fetchExcludedSessions, readExcludedSessions, NONE_EXCLUDED, 'the excluded sessions')
  useEffect(
    () =>
      window.claudeswitcher.onExcludedChanged((raw) => {
        track(Promise.resolve(raw))
      }),
    [track],
  )
  return [exclusion, track]
}
