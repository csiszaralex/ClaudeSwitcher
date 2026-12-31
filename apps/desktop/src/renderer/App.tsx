import type { BackgroundTaskView } from '@claudeswitcher/core'
import type { PendingDecisionView } from '@claudeswitcher/daemon'
import { t } from '../shared/i18n.js'
import { Fragment, useEffect, useRef, useState, type JSX } from 'react'
import {
  AUTO_ACCEPT_HOLD_MS,
  autoTagText,
  autoTagTitle,
  endsHold,
  holdText,
  isAutoAcceptKey,
  type AutoAcceptHold,
} from './auto-accept-hold.js'
import {
  isStoppable,
  isTasksBackKey,
  isTasksKey,
  isTaskStopKey,
  readTaskStopReply,
  runningTasks,
  stopBar,
  TASKS_TEXT,
  taskTag,
  viewTasks,
  type TasksView,
} from './background-tasks.js'
import { DecisionPanel } from './DecisionPanel.js'
import { ErrorBoundary } from './ErrorBoundary.js'
import { JumpButton } from './JumpButton.js'
import { KeyHelp } from './KeyHelp.js'
import type { FormDraft } from './form-draft.js'
import type { QuestionDraft } from './question-form.js'
import { isKeyHelpKey } from './key-help.js'
import { PeekPanel } from './PeekPanel.js'
import { TasksPanel } from './TasksPanel.js'
import type { QuestionFocus } from './QuestionForm.js'
import { isActivationTarget, isSubmitChord, isTypingTarget, readOverlaySettings } from './decision-actions.js'
import {
  formatDuration,
  promptedByNote,
  shortenPath,
  subagentLabel,
  subagentTooltip,
  summarize,
  waitsOnText,
} from './format.js'
import { armUntil, PULL_GRACE_MS, shortcutAllowed, userActive, type KeyHistory } from './key-guard.js'
import {
  doneKeyAction,
  dueMarkOf,
  dueTimes,
  EXCLUDED_GROUP_ID,
  EXCLUDED_TEXT,
  exclusionTags,
  groupArrow,
  isDoneKey,
  isTimedExcludeKey,
  keptRows,
  listView,
  selectionAfterChange,
  showsFinishMark,
  type ExclusionState,
  type RowPlace,
} from './list-cleanup.js'
import { isPeekKey, PEEK_TEXT, peekRequest, peekScrollTop } from './peek.js'
import { scrollPanel } from './panel-scroll.js'
import { activeDecision, buildRows, panelRequest, pendingBadge, rowFolder, waitsOutsideApp } from './rows.js'
import type { TaskStopReply } from '../shared/overlay-channels.js'
import { markOpenedLinks } from '../shared/request-kind.js'
import { pendingRowText, untakenRowText } from '../shared/row-text.js'
import { requestSource, type RequestSource, type SessionHost } from '../shared/request-source.js'
import { isMuteKey } from './mute-mark.js'
import { moveSelection, nextAfterDecision, resolveSelectedIndex, selectOnShow, trackArrivals, type Pull } from './selection.js'
import { isSearchChord, isSearchKey } from './session-search.js'
import { isRulesKey, isSettingsChord } from './settings-keys.js'
import { hasRemoteControl, outsideAppMessage } from './session-marker.js'
import { SourceLabel } from './SourceLabel.js'
import { agentLabel, type AgentLabel } from './agent-label.js'
import { ruleTagText, ruleTagTitle } from './app-rule-tag.js'
import { isTodoKey, nextTodoState } from './todo-mark.js'
import { UntilBar } from './UntilBar.js'
import { atUsageLimit, planUsageNote } from './plan-usage.js'
import { sessionUsageLimit, usageLimitStatusText } from './usage-limit.js'
import { useAppVersion, withAppVersion } from './useAppVersion.js'
import { useIntegrationNotice } from './useIntegrationNotice.js'
import { useReleaseKey } from './useReleaseKey.js'
import type { RowAllows } from './useAutoAccept.js'
import type { OverlayState } from './useDaemonState.js'
import type { SeenFinishes } from '../shared/session-finished.js'
import { nameTooltip } from '../shared/session-name.js'
import './styles.css'

/**
 * Stands in for the panel when the app cannot decide: one line of explanation and the jump to the
 * session's host, so the row is not a dead end. With `origin` it also shows the source line the
 * panel would have (its `decision-source`), for a stand-in while the status bar leaves the source
 * out (App's `panel`).
 */
function JumpNotice({
  text,
  host,
  onJump,
  origin,
}: {
  text: string
  host: SessionHost
  onJump: () => void
  origin?: { source: RequestSource; agent: AgentLabel | undefined; folder: string | undefined } | undefined
}): JSX.Element {
  return (
    <section className="decision">
      {origin !== undefined && (
        <p className="decision-source">
          <SourceLabel source={origin.source} agent={origin.agent} />
          {origin.folder !== undefined && (
            <span className="muted" title={origin.folder}>
              {origin.folder}
            </span>
          )}
        </p>
      )}
      <div className="decision-actions">
        <div className="decision-row">
          <span className="muted">{text}</span>
          <JumpButton host={host} onJump={onJump} />
        </div>
      </div>
    </section>
  )
}

/** The keys of the search field that act on the list (App's `onKey`); every other key is the query's. */
const SEARCH_FIELD_KEYS: ReadonlySet<string> = new Set(['ArrowDown', 'ArrowUp', 'Enter', 'Escape'])

/**
 * @param overlay The daemon's live state. It comes from outside (`main.tsx` `Root`) and is not read
 * here: so the connection lives on after a render error, and the next state can restore the UI.
 * @param seenFinishes The finishes the user has seen (`useSeenFinishes`), for the ✓ marker's color.
 * @param trackSeen Takes the reply of a request that answers with the seen finishes (a cleared ✓), so
 * the list redraws at once (`useSeenFinishes`).
 * @param exclusion The sessions moved out of the list, the ones that came back because they
 * started running or because their time passed, and the to-do marks (`useExcludedSessions`), for
 * the excluded group, the rows' tags and the time bar.
 * @param trackExcluded Takes the reply of an exclusion by the done key (Delete or Backspace), of a
 * time from the bar, of the done key on a due row or of T, which answer with the excluded sessions,
 * and calls `onApplied` with them in the same update (`useExcludedSessions`).
 * @param autoAccept The sessions in the auto-accept mode and their counts, and what the app rules
 * allowed for each session (`useAutoAccept`).
 * @param trackAutoAccept Takes the reply of a completed Shift+A hold or of a Shift+A that turns the
 * mode off, which answer with them (`useAutoAccept`).
 */
export function App({
  overlay,
  seenFinishes,
  trackSeen,
  exclusion,
  trackExcluded,
  autoAccept,
  trackAutoAccept,
}: {
  overlay: OverlayState
  seenFinishes: SeenFinishes
  trackSeen: (reply: Promise<unknown>) => void
  exclusion: ExclusionState
  trackExcluded: (reply: Promise<unknown>, onApplied?: (exclusion: ExclusionState) => void) => void
  autoAccept: RowAllows
  trackAutoAccept: (reply: Promise<unknown>) => void
}): JSX.Element {
  const { sessions, connected, stopped, checkedAt, decisions, usage } = overlay
  const excluded = exclusion.excluded
  // A session id, not an index: when the list reorders, the selection moves with the session.
  // See the selection.ts documentation.
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [now, setNow] = useState(Date.now())
  const appVersion = useAppVersion()
  const integrationNotice = useIntegrationNotice()
  // The search (Ctrl+K, session-search.ts): `undefined` while it is closed, else the query typed.
  const [query, setQuery] = useState<string | undefined>()
  const searchField = useRef<HTMLInputElement | null>(null)
  // The peek (Space, peek.ts): the session whose conversation shows in place of the list, else
  // `undefined`. Its history's scroll box, which the keys scroll.
  const [peekId, setPeekId] = useState<string | undefined>()
  // The peeked session's unread answer when the peek opened (`PeekPanel` `answerAt`).
  const [peekAnswerAt, setPeekAnswerAt] = useState<number | undefined>()
  const peekHistory = useRef<HTMLDivElement | null>(null)
  // The details view of a session's background tasks (→, background-tasks.ts) in place of the list
  // or the peek, else `undefined`; the selected task's scroll box, which the keys scroll.
  const [tasksView, setTasksView] = useState<TasksView | undefined>()
  const tasksDetail = useRef<HTMLDivElement | null>(null)
  // The key help (?, key-help.ts) in place of the list, and its scroll box, which the keys scroll.
  const [helpOpen, setHelpOpen] = useState(false)
  const helpBody = useRef<HTMLDivElement | null>(null)
  // Whether the excluded group at the bottom of the list shows its rows (list-cleanup.ts).
  const [groupOpen, setGroupOpen] = useState(false)
  // The running Shift+A hold on the selected row (auto-accept-hold.ts), else `undefined`; and a
  // counter that redraws its countdown while it runs.
  const [hold, setHold] = useState<AutoAcceptHold | undefined>()
  const [, redrawHold] = useState(0)
  // The session whose time bar shows under its row (Shift+Delete, Shift+Backspace, `UntilBar`), else `undefined`.
  const [untilBarId, setUntilBarId] = useState<string | undefined>()

  // The MCP links the user opened from here (`link` requests, by request id), and when: their rows
  // have a tag and their panel offers "done". In memory only: after a reload the link opens again.
  const [openedLinks, setOpenedLinks] = useState<ReadonlyMap<string, number>>(new Map())
  // What the user typed into each `form` request, by request id: the panel is gone while another row
  // is selected, and the text must not be. Read only when a panel appears, so no render needs it.
  const formDrafts = useRef(new Map<string, FormDraft>())
  // Likewise the answers given to each `question` request.
  const questionDrafts = useRef(new Map<string, QuestionDraft>())
  // The link opened or the form edited last, until the next show, which selects its row while it is still held.
  const returnTo = useRef<PendingDecisionView | undefined>(undefined)

  /** The main process opened the request's link and hides the overlay. */
  function linkOpened(decision: PendingDecisionView): void {
    returnTo.current = decision
    setOpenedLinks((current) => {
      const held = new Set(latest.current.decisions.map((d) => d.id))
      return new Map([...current].filter(([id]) => held.has(id))).set(decision.id, Date.now())
    })
  }

  /** Keeps a request's draft while the request is held; the drafts of the requests gone are dropped. */
  function keepDraft<T>(drafts: Map<string, T>, requestId: string, draft: T): void {
    const held = new Set(latest.current.decisions.map((d) => d.id))
    for (const id of drafts.keys()) if (!held.has(id)) drafts.delete(id)
    drafts.set(requestId, draft)
  }

  /** The user changed a form: the draft is kept, and the next show selects its row. */
  function formEdited(decision: PendingDecisionView, draft: FormDraft): void {
    returnTo.current = decision
    keepDraft(formDrafts.current, decision.id, draft)
  }

  // All rows: the sessions, plus a row of its own for each pending request whose session the
  // snapshot does not know yet, in the list's order (rows.ts), the ones back from a timed exclusion
  // with the due mark right after the requests (list-cleanup.ts `dueTimes`).
  const allRows = buildRows(sessions, markOpenedLinks(decisions, openedLinks), seenFinishes, dueTimes(exclusion), exclusion.muted)
  // What the list shows (list-cleanup.ts `listView`): the rows not in the excluded group, or while
  // the search is open its matches among them and then its matches in the group, in the same order;
  // then, while the search is closed, the group's header and, while it is open, its rows. The
  // selection and the stepping work on its items (`ids`).
  const list = listView(allRows, excluded, query, groupOpen)
  const rows = list.rows
  const ids = list.ids
  const selected = resolveSelectedIndex(ids, selectedId)
  const selectedItem = selected === -1 ? undefined : ids[selected]
  const headerSelected = selectedItem === EXCLUDED_GROUP_ID
  /** Whether the item is a row of the open excluded group. */
  const inGroup = (id: string | undefined): boolean => list.group.some((row) => row.sessionId === id) && list.groupOpen
  const selectedRowView =
    selectedItem === undefined || headerSelected
      ? undefined
      : [...rows, ...list.excludedMatches, ...list.group].find((row) => row.sessionId === selectedItem)
  // The peeked row, among all rows: the search does not hide it. Only a row with a session has a
  // conversation; a row that only holds requests opens nothing.
  const peekRow = peekId === undefined ? undefined : allRows.find((row) => row.sessionId === peekId && row.session !== undefined)
  // The row of the open details view, among all rows, as the peek's; its running tasks and every
  // task the view shows (`viewTasks`: those that ended meanwhile stay, marked), and the selected one.
  const tasksRow =
    tasksView === undefined ? undefined : allRows.find((row) => row.sessionId === tasksView.sessionId && row.session !== undefined)
  const tasksRunning = runningTasks(tasksRow?.session)
  const tasksList = tasksView === undefined ? [] : viewTasks(tasksView.shown, tasksRunning)
  const tasksSelected = tasksList.find((entry) => entry.task.taskId === tasksView?.taskId) ?? tasksList[0]
  const tasksOpen = tasksView !== undefined && tasksRow !== undefined

  // The panel shows the oldest request the app can still decide (rows.ts `panelRequest`); the
  // status marker needs all of them. Computed once: it decides both the panel and the status bar.
  const panel = panelRequest(selectedRowView)
  // The status bar's left part, when no panel names them: where the selected session comes from,
  // and its folder. The source also names the host in the panel's and the notices' texts.
  const selectedSource = requestSource(selectedRowView?.session?.entrypoint)
  // The model and the effort of the selected session's main agent, after its source wherever that shows.
  const selectedAgent = agentLabel(selectedRowView?.session?.activity)
  const selectedFolder = selectedRowView === undefined ? undefined : rowFolder(selectedRowView)
  // The account's usage limit for the status bar, on the overlay's one-second clock (`now`).
  const limitNote = usageLimitStatusText(sessions, now)
  // The plan usage the daemon holds (`DaemonState.usage`) for the status bar, stale or not, and
  // whether the overlay gets its red border (plan-usage.ts), on the same clock: a reset or the stale
  // time takes effect without a new state.
  const usageNote = planUsageNote(usage, now)
  const limitReached = atUsageLimit(usage, sessions, now)

  // The latest state for the async handlers (show, the step after a decision, the search's typing).
  // A closure from render time can go stale before the decision's reply or the show: the step has
  // to be computed on the freshest list, else it could jump to a session that has disappeared
  // meanwhile. `rows` holds all rows above the excluded group, not only the search's matches: the
  // search and the group close on show, and a row in the group waits for nothing (list-cleanup.ts
  // `inExcludedGroup`), so neither the show nor the step after a decision selects one. `allRows`,
  // `excluded`, `ids`, `query` and `groupOpen` are for the search's first match (`onQuery`) and the
  // selection after an exclusion's reply (`setExcluded`).
  // `seenFinishes` is for the show's second selection (`showSeen`).
  const latest = useRef({ rows: keptRows(allRows, excluded), decisions, allRows, excluded, ids, query, groupOpen, seenFinishes })
  useEffect(() => {
    latest.current = { rows: keptRows(allRows, excluded), decisions, allRows, excluded, ids, query, groupOpen, seenFinishes }
  })

  // For the guard on the panel's key letters (key-guard.ts): when the overlay appeared, and when
  // the user last typed into a text field.
  const keyHistory = useRef<KeyHistory>({ shownArmedAt: 0, lastTypedAt: undefined, lastActedAt: 0 })
  // The question form or an MCP server's form while one shows: Tab enters it, Ctrl+Enter sends it, a show leaves it.
  const questionFocus = useRef<QuestionFocus | null>(null)
  // Only triggers a re-render on show: from it the panel dims the allowing buttons.
  const [, rerenderOnShow] = useState(0)

  // Another view, the search, the time bar or a running hold: the user is doing something there.
  const viewOpen =
    peekId !== undefined || tasksView !== undefined || helpOpen || query !== undefined || untilBarId !== undefined || hold !== undefined
  // On a new request the app can decide, the selection jumps to it if the selected row has no
  // decision and the user is not doing anything (selection.ts `selectOnArrival`). Runs when the list
  // of requests changed, and on every tick of the clock (`now`), so a request that came while the
  // user was busy pulls once they stop; `trackArrivals` keeps the requests already dealt with. The latest such
  // pull is remembered with the item the selection was on (selection.ts `Pull`), so the decision
  // of the pulling request can bring the selection back there (`afterDecision`). The user's own
  // move (`selectByUser`), a blur or a show forgets it.
  const arrivals = useRef(trackArrivals())
  const pull = useRef<Pull | undefined>(undefined)
  // Until when a row's key was meant for the row before the pull: Enter, Space and Delete still act on
  // that row (`rowBeforePull`), T, N and R do nothing (`letterAllowed`). The user's own move ends it.
  const pullGraceUntil = useRef(0)
  useEffect(() => {
    const next = arrivals.current({
      sessions: keptRows(allRows, excluded),
      decisions,
      selectedId: selectedRowView?.sessionId,
      busy: viewOpen || userActive(keyHistory.current.lastActedAt, Date.now()),
    })
    if (next === undefined) return
    if (selectedItem !== undefined && selectedItem !== next) pull.current = { from: selectedItem, to: next }
    if (selectedItem !== next) {
      pullGraceUntil.current = Date.now() + PULL_GRACE_MS
    }
    setSelectedId(next)
  }, [decisions, now])

  /**
   * The item the selection was on when a new request moved it within the last `PULL_GRACE_MS`, while
   * it is still listed; else `undefined`. A key pressed in that time was meant for that item: Enter,
   * Space and Delete act on it, and the selection goes back there.
   */
  function rowBeforePull(): string | undefined {
    const from = pull.current?.from
    return from !== undefined && Date.now() < pullGraceUntil.current && ids.includes(from) ? from : undefined
  }

  /** The row a key acts on: the selected one, or right after a pull the one before it (`rowBeforePull`), selected again. */
  function rowForKey(): typeof selectedRowView {
    const before = rowBeforePull()
    if (before === undefined) return selectedRowView
    selectByUser(before)
    return allRows.find((row) => row.sessionId === before)
  }

  /**
   * The seen finishes the list held when the overlay last appeared, while the show's selection
   * still waits for their fresh reply, else `undefined`. The show reads them again
   * (`useSeenFinishes`), but selects at once, on the old ones: a ✓ just opened from the list
   * (`focusSession` sees it in main) would still be green there, and the show would select it
   * again instead of the next one. So once the reply has changed them, the show selects again
   * (`selectOnShow`), unless the user has acted meanwhile (a key, a click): their choice stays.
   */
  const showSeen = useRef<SeenFinishes | undefined>(undefined)
  useEffect(() => {
    const before = showSeen.current
    if (before === undefined || before === seenFinishes) return
    showSeen.current = undefined
    setSelectedId((current) => selectOnShow(latest.current.rows, latest.current.decisions, current))
  }, [seenFinishes])

  /** The user moves the selection himself (the arrows, a click, the search): a remembered pull is forgotten. */
  function selectByUser(id: string | undefined): void {
    pull.current = undefined
    pullGraceUntil.current = 0
    showSeen.current = undefined
    setSelectedId(id)
  }

  // The overlay hides when it loses the focus (the main process), so a blur forgets the pull too,
  // and closes the key help.
  useEffect(() => {
    const forget = (): void => {
      pull.current = undefined
      setHelpOpen(false)
    }
    window.addEventListener('blur', forget)
    return () => {
      window.removeEventListener('blur', forget)
    }
  }, [])

  // On show, jump to the session that has been waiting longest (or the one a clicked notification
  // named, `notified`, or on the first show after opening a link or typing into a form, that
  // request's), and the panel arms again: the first keystroke could still go to the old selection. The signal is the main process's `show` event
  // (the reason is in `createOverlay` in the main process).
  useEffect(
    () =>
      window.claudeswitcher.onShown((notified) => {
        const back = returnTo.current
        returnTo.current = undefined
        const backHeld = back !== undefined && latest.current.decisions.some((d) => d.id === back.id)
        const preferred = notified ?? (backHeld ? back.sessionId : undefined)
        const armedAt = armUntil(Date.now())
        keyHistory.current.shownArmedAt = armedAt
        keyHistory.current.lastActedAt = Date.now()
        rerenderOnShow(armedAt)
        // The keys act on the list again on every show, not on a question form left focused.
        questionFocus.current?.leave()
        // The search, the peek, the details view, the key help, the excluded group and the time bar
        // start closed on every show, and no hold runs.
        setHold(undefined)
        setQuery(undefined)
        setPeekId(undefined)
        setTasksView(undefined)
        setHelpOpen(false)
        setGroupOpen(false)
        setUntilBarId(undefined)
        pull.current = undefined
        // The show's own pick deals with the requests so far; only later ones pull (`trackArrivals`).
        arrivals.current = trackArrivals(latest.current.decisions)
        // A notification's, an opened link's or a half-filled form's session stays selected: the second
        // selection is only for the show's own pick.
        showSeen.current = preferred === undefined ? latest.current.seenFinishes : undefined
        setSelectedId((current) => selectOnShow(latest.current.rows, latest.current.decisions, current, preferred))
      }),
    [],
  )

  // The time of every keystroke in a text field, in the capture phase: it is recorded even if the
  // field disappears the next moment (the request was settled elsewhere) and focus falls to the body.
  useEffect(() => {
    function onTyped(event: KeyboardEvent): void {
      if (isTypingTarget(event.target)) keyHistory.current.lastTypedAt = Date.now()
    }
    window.addEventListener('keydown', onTyped, true)
    return () => {
      window.removeEventListener('keydown', onTyped, true)
    }
  }, [])

  // The time of the user's last action, in the capture phase too, so a form that keeps its keys to
  // itself counts as well. While they act, a new request does not move the selection.
  useEffect(() => {
    const events = ['keydown', 'pointerdown', 'pointermove', 'wheel'] as const
    const onActed = (): void => {
      keyHistory.current.lastActedAt = Date.now()
    }
    for (const name of events) window.addEventListener(name, onActed, { capture: true, passive: true })
    return () => {
      for (const name of events) window.removeEventListener(name, onActed, { capture: true })
    }
  }, [])

  /**
   * After a SUCCESSFUL decision made in the app: steps to the next waiting one, back to the item a
   * pulling request took the selection from, to the first green ✓, or hides (selection.ts
   * `nextAfterDecision`). The remembered pull is used once: only a sibling request still to decide
   * keeps it. The decision ends the user's action: with nothing done since, the next new request
   * pulls the selection at once, without the wait of `ACTIVE_COOLDOWN_MS`.
   */
  async function afterDecision(decided: PendingDecisionView): Promise<void> {
    const actedAt = keyHistory.current.lastActedAt
    // Asked fresh on every decision: the tray checkbox can flip at any time, and a cache would need
    // its own notification channel for that. If the IPC fails, the default (hide) applies.
    const raw = await window.claudeswitcher.settings().catch((error: unknown) => {
      console.error('[overlay] could not read the settings', error)
      return undefined
    })
    const { hideAfterLastDecision } = readOverlaySettings(raw)
    const next = nextAfterDecision(
      latest.current.rows,
      latest.current.decisions,
      decided,
      hideAfterLastDecision,
      pull.current,
      latest.current.ids,
    )
    if (!next.staysOnSession) pull.current = undefined
    if (keyHistory.current.lastActedAt === actedAt) keyHistory.current.lastActedAt = 0
    if (next.select !== undefined) setSelectedId(next.select)
    if (next.hide) await window.claudeswitcher.hide()
  }

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      clearInterval(timer)
    }
  }, [])

  // Scrolls the selected row into view. The list scrolls, so without this the arrows could move
  // the selection out of the visible area, and Enter would activate a session the user cannot
  // even see. That is the worst kind of bug in this app, because it "works" just the same, it
  // just does not do what you expected.
  // The list comes back after the peek and the details view, so their closing scrolls too.
  const selectedRow = useRef<HTMLLIElement | null>(null)
  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' })
  }, [selected, peekId, tasksOpen])

  // The time bar belongs to the selected row: it closes when the selection leaves that row (a click
  // on another row, the row gone).
  const untilBarOff = untilBarId !== undefined && untilBarId !== selectedItem
  useEffect(() => {
    if (untilBarOff) setUntilBarId(undefined)
  }, [untilBarOff])

  // A session that went away while its peek was open: back to the list.
  const peekGone = peekId !== undefined && peekRow === undefined
  useEffect(() => {
    if (peekGone) setPeekId(undefined)
  }, [peekGone])

  // A session that went away while its details view was open: back to the list (its peek, if it
  // was opened from there, closes above).
  const tasksGone = tasksView !== undefined && tasksRow === undefined
  useEffect(() => {
    if (tasksGone) setTasksView(undefined)
  }, [tasksGone])

  // A task that starts while the view is open joins what it shows, so it stays once it ends too.
  const tasksJoined = tasksView !== undefined && tasksRunning.some((task) => !tasksView.shown.some((shown) => shown.taskId === task.taskId))
  useEffect(() => {
    if (!tasksJoined) return
    setTasksView((current) => current && { ...current, shown: viewTasks(current.shown, tasksRunning).map((entry) => entry.task) })
  }, [tasksJoined])

  // A running hold ends early, changing nothing, when the A or the Shift is released, the window
  // loses the focus, the selection leaves its row, or the peek, the details view or the key help opens. Otherwise it completes after
  // `AUTO_ACCEPT_HOLD_MS` from its first keydown (the key's auto-repeat does not restart it), and the
  // main process turns the mode on (`AutoAccept.set`). Turning it off needs no hold (`onKey`).
  const holdOff = hold !== undefined && (hold.sessionId !== selectedItem || peekId !== undefined || tasksView !== undefined || helpOpen)
  useEffect(() => {
    if (holdOff) setHold(undefined)
  }, [holdOff])
  useEffect(() => {
    if (hold === undefined) return
    const cancel = (): void => {
      setHold(undefined)
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (endsHold(event)) cancel()
    }
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', cancel)
    const done = setTimeout(() => {
      setHold(undefined)
      trackAutoAccept(window.claudeswitcher.setAutoAccept(hold.sessionId, true))
    }, Math.max(0, hold.startedAt + AUTO_ACCEPT_HOLD_MS - Date.now()))
    const countdown = setInterval(() => {
      redrawHold((count) => count + 1)
    }, 200)
    return () => {
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', cancel)
      clearTimeout(done)
      clearInterval(countdown)
    }
  }, [hold])

  // The Esc that hides the overlay hides it on its release, not on its press (`useReleaseKey`):
  // hiding gives the focus back to the window in front before (`main/focus-return.ts`), which would
  // otherwise get the key's release. The same for the list's jump to a session (Enter, and Tab on a
  // row without a request, also from the search field and the peek): the jump brings the session's
  // window to the front, which would otherwise get the release, and a held Enter's repeats.
  const escapeHides = useReleaseKey<undefined>(() => {
    void window.claudeswitcher.hide()
  })
  const jumpOnRelease = useReleaseKey<string>(jump)

  // The session whose jump found no window (`jump`), for the line above the status bar, until the
  // user's next key or click, or the next show. In the capture phase, so a form's keys count too.
  const [jumpFailedId, setJumpFailedId] = useState<string | undefined>()
  useEffect(() => {
    const clear = (): void => {
      setJumpFailedId(undefined)
    }
    window.addEventListener('keydown', clear, true)
    window.addEventListener('pointerdown', clear, true)
    const offShown = window.claudeswitcher.onShown(clear)
    return () => {
      window.removeEventListener('keydown', clear, true)
      window.removeEventListener('pointerdown', clear, true)
      offShown()
    }
  }, [])
  const jumpFailedRow = allRows.find((row) => row.sessionId === jumpFailedId)

  /**
   * Jumps to the session's window: every jump of the overlay goes through here. The main process
   * hides the overlay when a window came up; when none did, it stays and says so (`jumpFailedId`).
   */
  function jump(sessionId: string): void {
    window.claudeswitcher.focusSession(sessionId).then(
      (arrived) => {
        if (!arrived) setJumpFailedId(sessionId)
      },
      (error: unknown) => {
        console.error('[overlay] the jump failed', error)
        setJumpFailedId(sessionId)
      },
    )
  }

  /** Back from the peek to the list, with the peeked session selected (a new request may have moved the selection meanwhile). */
  function closePeek(id: string): void {
    setSelectedId(id)
    setPeekId(undefined)
  }

  /**
   * The keys while the peek is open: Space or Esc goes back to the list, Enter jumps to the session
   * as on its row, → opens the session's background tasks while any runs (`isTasksKey`), the
   * arrows, PageUp/PageDown and Home/End scroll the history. Every other key does nothing; the
   * decision panel is not drawn meanwhile, so its key letters do nothing either.
   */
  function onPeekKey(event: KeyboardEvent, id: string, tasks: readonly BackgroundTaskView[]): void {
    if (isPeekKey(event) || event.key === 'Escape') {
      event.preventDefault()
      closePeek(id)
      return
    }
    if (isTasksKey(event)) {
      event.preventDefault()
      openTasks(id, 'peek', tasks)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) jumpOnRelease.arm(event.key, id)
      return
    }
    const box = peekHistory.current
    const top = box === null ? undefined : peekScrollTop(event.key, box)
    if (box !== null && top !== undefined) {
      event.preventDefault()
      box.scrollTop = top
    }
  }

  /**
   * Opens the details view of the session's background tasks, the oldest selected, when any runs;
   * else nothing. As with the key help, an Esc or an Enter pressed before, still down, must not hide
   * the overlay or jump on its release meanwhile, and the focus leaves a focused button. The finish
   * is not counted as seen: the view does not show the turn's answer (the peek does).
   */
  function openTasks(sessionId: string, from: TasksView['from'], tasks: readonly BackgroundTaskView[]): void {
    const shown = viewTasks([], tasks).map((entry) => entry.task)
    const first = shown[0]
    if (first === undefined) return
    escapeHides.disarm()
    jumpOnRelease.disarm()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    setTasksView({ sessionId, from, taskId: first.taskId, shown })
  }

  /** Back from the details view to where it was opened: the peek, or the list with the session selected. */
  function closeTasks(view: TasksView): void {
    if (view.from === 'list') setSelectedId(view.sessionId)
    setTasksView(undefined)
  }

  /**
   * The keys while the details view is open (background-tasks.ts): ← or Esc goes back to where it
   * was opened (that Esc is not armed to hide the overlay, `escapeHides`), ↑ ↓ move between the
   * tasks, PageUp/PageDown and Home/End scroll the selected task, Enter jumps to the session as on
   * its row, Delete asks to stop the selected task when it can be stopped (`isStoppable`); while it
   * asks, Enter stops it (`sendStop`) and Esc closes the question. Every other key does nothing; the list, the peek and the decision panel are not drawn
   * meanwhile, so their keys and its letters rest.
   */
  function onTasksKey(event: KeyboardEvent, view: TasksView): void {
    // While the stop asks (Delete), only its two keys act, so it stops the task it asked about.
    if (view.stop?.phase === 'confirm') {
      event.preventDefault()
      if (event.key === 'Escape') setTasksView((current) => current && { ...current, stop: undefined })
      else if (event.key === 'Enter' && !event.repeat) sendStop(view.sessionId, view.stop.taskId)
      return
    }
    if (isTaskStopKey(event)) {
      event.preventDefault()
      const taskId = tasksSelected?.task.taskId
      if (taskId === undefined || !isStoppable(tasksSelected) || view.stop?.phase === 'sending') return
      // An Enter still down from before must not jump on its release after the question.
      jumpOnRelease.disarm()
      setTasksView((current) => current && { ...current, stop: { taskId, phase: 'confirm' } })
      return
    }
    if (isTasksBackKey(event)) {
      event.preventDefault()
      closeTasks(view)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) jumpOnRelease.arm(event.key, view.sessionId)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const taskIds = tasksList.map((entry) => entry.task.taskId)
      const next = moveSelection(taskIds, tasksSelected?.task.taskId, event.key === 'ArrowDown' ? 1 : -1)
      // A stop's result belongs to its task: another task selected drops it (not a stop that runs).
      if (next !== undefined) {
        setTasksView(
          (current) => current && { ...current, taskId: next, stop: current.stop?.phase === 'sending' ? current.stop : undefined },
        )
      }
      return
    }
    const box = tasksDetail.current
    const top = box === null ? undefined : peekScrollTop(event.key, box)
    if (box !== null && top !== undefined) {
      event.preventDefault()
      box.scrollTop = top
    }
  }

  /**
   * Sends the confirmed stop of a task (design §7.5) and shows its reply in the view's bar, if the
   * view still shows that stop when it comes. A failed call counts as a failed stop, never as stopped.
   */
  function sendStop(sessionId: string, taskId: string): void {
    setTasksView((current) => current && { ...current, stop: { taskId, phase: 'sending' } })
    void window.claudeswitcher
      .stopTask(sessionId, taskId)
      .then(readTaskStopReply, (error: unknown): TaskStopReply => {
        console.error('[overlay] could not stop the task', error)
        return { ok: false, reason: 'stop-failed' }
      })
      .then((reply) => {
        setTasksView((current) =>
          current?.sessionId === sessionId && current.stop?.taskId === taskId ? { ...current, stop: { taskId, phase: 'done', reply } } : current,
        )
      })
  }

  /**
   * The keys while the key help is open: `?` or Esc closes it (that Esc is not armed to hide the
   * overlay, `escapeHides`), the peek's scroll keys scroll it. Every other key does nothing; the
   * list and the decision panel are not drawn meanwhile, so their keys and its letters rest.
   */
  function onHelpKey(event: KeyboardEvent): void {
    if (isKeyHelpKey(event) || event.key === 'Escape') {
      event.preventDefault()
      setHelpOpen(false)
      return
    }
    const box = helpBody.current
    const top = box === null ? undefined : peekScrollTop(event.key, box)
    if (box !== null && top !== undefined) {
      event.preventDefault()
      box.scrollTop = top
    }
  }

  /**
   * Typing in the search: the list shows the matches, and the first match is selected, an excluded
   * one only when no other session matches (list-cleanup.ts `listView`).
   */
  function onQuery(next: string): void {
    setQuery(next)
    const { allRows: rowsNow, excluded: excludedNow } = latest.current
    const first = listView(rowsNow, excludedNow, next, false).ids[0]
    if (next.trim() !== '' && first !== undefined) selectByUser(first)
  }

  /**
   * Moves the session out of the list (`exclude`) or brings it back, by the done key (`isDoneKey`).
   * The direction is explicit, so a second press before the reply asks the same again, which the
   * main process ignores. When the reply has moved the selected row out of the list's items, the
   * selection goes to its neighbour (list-cleanup.ts `selectionAfterChange`), in the same update as
   * the list.
   */
  function setExcluded(sessionId: string, exclude: boolean): void {
    applyExclusion(sessionId, window.claudeswitcher.setExcluded(sessionId, exclude))
  }

  /**
   * Excludes the session until `until`, or gives an excluded one a new time: the time bar's
   * confirmation. The bar closes; the selection follows the reply as after the done key.
   */
  function excludeUntil(sessionId: string, until: number): void {
    setUntilBarId(undefined)
    applyExclusion(sessionId, window.claudeswitcher.setExcludedUntil(sessionId, until))
  }

  /** Takes a reply that may move the session's row, with the selection after it (`selectionAfterChange`). */
  function applyExclusion(sessionId: string, reply: Promise<unknown>): void {
    trackExcluded(reply, (next) => {
      const { allRows: rowsNow, ids: before, query: queryNow, groupOpen: openNow } = latest.current
      const after = listView(rowsNow, next.excluded, queryNow, openNow).ids
      setSelectedId((current) => selectionAfterChange(before, after, current, sessionId))
    })
  }

  /** Closes the time bar without a change (Esc in it, the focus leaving it, the window losing the focus). */
  function closeUntilBar(): void {
    setUntilBarId(undefined)
  }

  /** Opens the search; when it is open already, puts the focus back into its field. */
  function openSearch(): void {
    if (query === undefined) setQuery('')
    else searchField.current?.focus()
  }

  /**
   * The panel letters' guard (key-guard.ts `shortcutAllowed`) for a keydown of a row key (T, R): not
   * held, no modifier, not in a text field, not right after the overlay appeared or a new request
   * pulled the selection, not right after typing in a field.
   */
  function letterAllowed(event: KeyboardEvent): boolean {
    const key = {
      repeat: event.repeat,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      typingTarget: isTypingTarget(event.target),
    }
    const armedAt = Math.max(keyHistory.current.shownArmedAt, pullGraceUntil.current)
    return shortcutAllowed(key, { armedAt, lastTypedAt: keyHistory.current.lastTypedAt, now: Date.now() })
  }

  // No dependency list: the row list is a new array on every render, so the handler would be
  // replaced on every render anyway, and this way it surely sees the freshest rows.
  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      // A key acts on the selection as it is now: the show's second selection would undo it (`showSeen`).
      showSeen.current = undefined
      if (helpOpen) {
        onHelpKey(event)
        return
      }
      if (tasksView !== undefined && tasksOpen) {
        onTasksKey(event, tasksView)
        return
      }
      if (peekRow !== undefined) {
        onPeekKey(event, peekRow.sessionId, runningTasks(peekRow.session))
        return
      }
      const inSearch = searchField.current !== null && event.target === searchField.current
      // Ctrl+K opens the search, also from the search field itself (the focus stays there), but not
      // from another text field, whose keys are its own.
      if (isSearchChord(event)) {
        if (isTypingTarget(event.target) && !inSearch) return
        event.preventDefault()
        openSearch()
        return
      }
      // Ctrl+, opens the setup window on its settings tab (settings-keys.ts). Like Ctrl+K it works
      // from the search field, but not from another text field. A held key does not open it again.
      if (isSettingsChord(event)) {
        if (isTypingTarget(event.target) && !inSearch) return
        event.preventDefault()
        if (!event.repeat) void window.claudeswitcher.openSettings()
        return
      }
      // A plain `/` opens it too, but only outside every text field, the search field included,
      // where it is just a character of the query.
      if (isSearchKey(event) && !isTypingTarget(event.target)) {
        event.preventDefault()
        openSearch()
        return
      }
      // In another text field the typing belongs to the field: neither the arrows nor Enter nor
      // Esc control the list. In the search field only the arrows, Enter and Esc do; the rest is
      // the query (the panel's key letters skip a text field too, `isTypingTarget`).
      if (isTypingTarget(event.target) && !inSearch) return
      if (inSearch && !SEARCH_FIELD_KEYS.has(event.key)) return
      // ? opens the key help (key-help.ts) in place of the list, outside every text field (the
      // returns above). As with the peek, the focus leaves a focused button. An Esc or an Enter
      // pressed before, still down, must not hide the overlay or jump on its release meanwhile.
      if (isKeyHelpKey(event)) {
        event.preventDefault()
        escapeHides.disarm()
        jumpOnRelease.disarm()
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        setHelpOpen(true)
        return
      }
      // Shift+A on the selected row (auto-accept-hold.ts): on a session in the auto-accept mode it
      // turns the mode off at once; on another it starts the hold that turns it on. Only its first
      // keydown acts: the auto-repeat of the held key neither restarts the countdown nor, after an
      // off, starts a hold. The decision panel's letters skip it (Shift, key-guard.ts).
      if (isAutoAcceptKey(event)) {
        event.preventDefault()
        const row = selectedRowView
        if (!event.repeat && row !== undefined) {
          if (autoAccept.modes.has(row.sessionId)) {
            setHold(undefined)
            trackAutoAccept(window.claudeswitcher.setAutoAccept(row.sessionId, false))
          } else {
            const start: AutoAcceptHold = { sessionId: row.sessionId, startedAt: Date.now() }
            setHold((current) => current ?? start)
          }
        }
        return
      }
      // Space opens the peek of the selected session, also on a focused button or <summary>, which
      // it must not press: its default is prevented, the focus leaves the element, and the panel
      // with its buttons is not drawn while the peek is open. A text field keeps its Space (the
      // returns above).
      if (isPeekKey(event)) {
        event.preventDefault()
        const row = rowForKey()
        if (row?.session !== undefined) {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
          setPeekId(row.sessionId)
          setPeekAnswerAt(row.answerAt)
          // The peek shows the conversation: its finish counts as seen, and the ✓ turns blue at once
          // (main checks the session's state, `OVERLAY_CHANNELS.seeFinish`).
          trackSeen(window.claudeswitcher.seeFinish(row.sessionId))
        }
        return
      }
      // Shift+Delete or Shift+Backspace opens the time bar under the selected row (`UntilBar`), which
      // excludes its session until a time, or gives an excluded one a new time. It never excludes by
      // itself. A row without a session and the group's header do nothing. In the search field it
      // never gets here (the returns above): there it edits the text.
      if (isTimedExcludeKey(event)) {
        event.preventDefault()
        const row = selectedRowView
        if (row?.session !== undefined) {
          // An Esc or an Enter pressed before, still down, must not hide the overlay or jump on its
          // release later: the bar keeps its keys' releases from the window.
          escapeHides.disarm()
          jumpOnRelease.disarm()
          setUntilBarId(row.sessionId)
        }
        return
      }
      // Delete and Backspace, the one "done with it" key (list-cleanup.ts `doneKeyAction`): on the
      // selected row it first clears the ✓ and the `teendő` mark, each where there is one; on a row
      // without them it moves the session into the excluded group, and an excluded one back. A row
      // without a session and the group's header do nothing. Its default is prevented, so a focused
      // button is not pressed (Chromium presses a button only on Enter and Space anyway). The main
      // process checks the session's state when the request arrives (`clearFinish`, `exclude`), so
      // a row whose session started a new turn meanwhile keeps its ✓, and a press repeated before
      // the reply asks the same again, which changes nothing.
      if (isDoneKey(event)) {
        event.preventDefault()
        const row = rowForKey()
        const action = row === undefined ? undefined : doneKeyAction(row, exclusion)
        if (row === undefined || action === undefined) return
        if (action === 'clear') {
          if (showsFinishMark(row)) trackSeen(window.claudeswitcher.clearFinish(row.sessionId))
          if (dueMarkOf(row, exclusion) !== undefined) trackExcluded(window.claudeswitcher.clearDue(row.sessionId))
        } else setExcluded(row.sessionId, action === 'exclude')
        return
      }
      // T cycles the selected row's to-do mark (todo-mark.ts): none, one-shot, sticky, none. Behind
      // the panel letters' guard (key-guard.ts `shortcutAllowed`), so a T held, pressed right after
      // the overlay appeared or a new request pulled the selection, or right after typing in a field
      // does nothing. The next state is explicit, so a press repeated before the reply sets the same
      // again. A row without a session and the group's header do nothing.
      if (isTodoKey(event)) {
        event.preventDefault()
        const row = selectedRowView
        if (row?.session !== undefined && letterAllowed(event)) {
          trackExcluded(window.claudeswitcher.setTodo(row.sessionId, nextTodoState(exclusion.todo.get(row.sessionId), keyHistory.current.shownArmedAt)))
        }
        return
      }
      // N mutes the selected row's session or takes the mute off (mute-mark.ts), behind the same guard
      // as T. The new state is explicit too. A row without a session and the group's header do nothing.
      if (isMuteKey(event)) {
        event.preventDefault()
        const row = selectedRowView
        if (row?.session !== undefined && letterAllowed(event)) {
          trackExcluded(window.claudeswitcher.setMuted(row.sessionId, !exclusion.muted.has(row.sessionId)))
        }
        return
      }
      // R opens the setup window on the rules tab, on the selected row's project (settings-keys.ts),
      // behind the same guard as T. Main finds the folder from the session id. A row without a
      // session and the group's header do nothing.
      if (isRulesKey(event)) {
        event.preventDefault()
        const row = selectedRowView
        if (row?.session !== undefined && letterAllowed(event)) void window.claudeswitcher.openRules(row.sessionId)
        return
      }
      // PageUp and PageDown read on in the decision panel (panel-scroll.ts).
      if (scrollPanel(event)) {
        event.preventDefault()
        return
      }
      // On a focused button or <summary>, Enter belongs to the element (presses or opens it), not a jump.
      if (event.key === 'Enter' && isActivationTarget(event.target)) return
      if (event.key === 'Escape') {
        // The first Esc closes the search, with the full list back and the selection kept. Without a
        // search the Esc hides the overlay, but only on its release (`escapeHides`).
        if (query === undefined) {
          event.preventDefault()
          if (!event.repeat) escapeHides.arm(event.key, undefined)
        } else setQuery(undefined)
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        // Without this the arrow would also scroll the list besides moving the selection.
        event.preventDefault()
        selectByUser(moveSelection(ids, selectedId, event.key === 'ArrowDown' ? 1 : -1))
      }
      // → on a row whose session runs background tasks opens their details view (background-tasks.ts),
      // whatever its marker. A row without them, and the group's header, which has no session, leave
      // → to the group below. Not in the search field or a question form, as below.
      if (isTasksKey(event) && selectedRowView !== undefined && runningTasks(selectedRowView.session).length > 0) {
        event.preventDefault()
        openTasks(selectedRowView.sessionId, 'list', runningTasks(selectedRowView.session))
        return
      }
      // ←/→ on the excluded group, as in a tree view (`groupArrow`). Not in the search field, whose
      // arrows move the cursor (`SEARCH_FIELD_KEYS` returned above), and not in a question form,
      // which keeps its own keys.
      const arrow = groupArrow(event, headerSelected ? 'header' : inGroup(selectedItem) ? 'group-row' : 'other', list.groupOpen)
      if (arrow !== undefined) {
        event.preventDefault()
        if (arrow === 'open') setGroupOpen(true)
        else if (arrow === 'close') setGroupOpen(false)
        else selectByUser(EXCLUDED_GROUP_ID)
        return
      }
      // With a question form open, Tab moves the focus onto its active question; from then on its
      // keys are the form's own (`QuestionForm` `onKeyDown`), and the list's keys rest until Esc.
      // With another decision panel open, Tab moves between the buttons there, not a jump.
      if (event.key === 'Tab' && panel !== undefined) {
        const form = questionFocus.current
        if (form !== null) {
          event.preventDefault()
          form.enter()
        }
        return
      }
      // Ctrl+Enter from the list is the form's send button, never a jump: the focus is still on the
      // list after a click on an option, and after Esc. Right after a show or a pull the form is one
      // the user has not seen yet, so nothing happens then.
      if (panel !== undefined && questionFocus.current !== null && isSubmitChord(event)) {
        event.preventDefault()
        if (!event.repeat && Date.now() >= Math.max(keyHistory.current.shownArmedAt, pullGraceUntil.current)) questionFocus.current.submit()
        return
      }
      // Enter on a form the user has started goes back into it: a jump hands the request over to the
      // session (main `handOverElicitations`), and what was typed would be lost. Its button still jumps.
      if (event.key === 'Enter' && panel !== undefined && formDrafts.current.has(panel.decision.id) && rowBeforePull() === undefined) {
        event.preventDefault()
        if (!event.repeat) questionFocus.current?.enter()
        return
      }
      // In the search, Enter opens the selected match; without a match there is nothing to open. On
      // the excluded group's header Enter opens or closes the group, and Tab does nothing. An Enter
      // right after a new request moved the selection acts on the item before (`rowBeforePull`). The jump
      // goes on the key's release (`jumpOnRelease`), to the row selected at its press; the
      // auto-repeat of a held key does nothing.
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const before = rowBeforePull()
        if (before !== undefined) selectByUser(before)
        const item = before ?? selectedItem
        if (item === EXCLUDED_GROUP_ID) {
          if (event.key === 'Enter') setGroupOpen((open) => !open)
          return
        }
        if (item !== undefined && !event.repeat) jumpOnRelease.arm(event.key, item)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  })

  /**
   * One row of the list, at its `place`: above the excluded group, among the search's matches in the
   * group, or in the open group. The last two are dimmed. The tags of its exclusion
   * (list-cleanup.ts `exclusionTags`) follow its name.
   */
  function renderRow(row: (typeof allRows)[number], place: RowPlace): JSX.Element {
    const pending = activeDecision(row.decisions)
    // A muted row is dimmed (mute-mark.ts), but not while it waits for the user.
    const waitsForUser = row.decisions.length > 0 || row.status === 'waiting'
    const marker = row.marker
    const badge = pendingBadge(row.decisions)
    // The source tag shows only on a row with a request and only when it stands out (shared/request-source.ts).
    const source = requestSource(row.session?.entrypoint)
    const flagged = source.standsOut && row.decisions.length > 0
    // The tag names the session's main agent too, as the source line does (agent-label.ts).
    const agent = flagged ? agentLabel(row.session?.activity) : undefined
    const note = promptedByNote(row.promptedBy)
    const isSelected = !headerSelected && row.sessionId === selectedItem
    // In the auto-accept mode: the green `auto` tag with the mode's count.
    const autoAllowed = autoAccept.modes.get(row.sessionId)
    // What an app rule allowed since the last own prompt: a neutral tag only, never the mode's look.
    const ruleAllows = autoAccept.rules.get(row.sessionId)
    const rowHold = hold?.sessionId === row.sessionId ? hold : undefined
    // The grey `még fut: N` tag of a session whose turn is over but runs background tasks (background-tasks.ts).
    const tasksTag = taskTag(row)
    const session = row.session
    return (
      <Fragment key={row.sessionId}>
        <li
          ref={isSelected ? selectedRow : null}
          className={`session ${row.status} ${place === 'list' ? '' : 'excluded'} ${row.muted && !waitsForUser ? 'muted-row' : ''} ${isSelected ? 'selected' : ''}`}
          onClick={() => {
            selectByUser(row.sessionId)
          }}
          onDoubleClick={() => {
            jump(row.sessionId)
          }}
        >
          <span className={`marker tone-${marker.tone}`} title={marker.title}>
            {marker.glyph}
          </span>
          <span className="name">
            {/*
              Only the text is truncated (…), never the dot: it must show with a long name too.
              The tooltip also names the registry name when the row shows the tab title.
            */}
            <span className="name-text" title={row.session === undefined ? row.name : nameTooltip(row.session)}>
              {row.name}
            </span>
            {row.session !== undefined && hasRemoteControl(row.session) && (
              <span className="remote" title={t('row.remoteControl')}>
                ●
              </span>
            )}
            {flagged && (
              <span className="source-tag" title={agent === undefined ? source.title : `${source.title}\n${agent.title}`}>
                {source.label}
                {agent !== undefined && ` ${t('source.agent', { agent: agent.text })}`}
              </span>
            )}
            {badge !== undefined && (
              <span className="pending-count" title={t('row.pendingCountTitle')}>
                {badge}
              </span>
            )}
            {pending?.linkOpened === true && (
              <span className="task-tag" title={t('row.linkOpenedTitle')}>
                {t('row.linkOpened')}
              </span>
            )}
            {autoAllowed !== undefined && (
              <span className="auto-tag" title={autoTagTitle(autoAllowed)}>
                {autoTagText(autoAllowed)}
              </span>
            )}
            {ruleAllows !== undefined && ruleAllows.allowed > 0 && (
              <span className="rule-tag" title={ruleTagTitle(ruleAllows.lastRule)}>
                {ruleTagText(ruleAllows.allowed)}
              </span>
            )}
            {row.answerAt !== undefined && place === 'list' && (
              <span className="answer-tag" title={t('row.answerTitle')}>
                {t('row.answer')}
              </span>
            )}
            {tasksTag !== undefined && (
              <span className="task-tag" title={tasksTag.title}>
                {tasksTag.text}
              </span>
            )}
            {exclusionTags(row, place, exclusion, now).map((tag) => (
              <span key={tag.text} className={tag.due === true ? 'excluded-tag due-tag' : 'excluded-tag'} title={tag.title}>
                {tag.text}
              </span>
            ))}
          </span>
          <span
            className="summary"
            // A pending decision overrides the row; the tooltip still lists every active subagent.
            title={row.session === undefined ? undefined : subagentTooltip(row.session.subagents)}
          >
            {/* The sessions this one works for, first, so the end of a long text is what CSS cuts. */}
            {note !== undefined && (
              <span className="prompted-by" title={t('row.promptedByTitle', { names: row.promptedBy.join(', ') })}>
                {note}{' '}
              </span>
            )}
            {/* A running Shift+A hold's countdown takes the place of the row's text. */}
            {rowHold !== undefined ? (
              <span className="auto-hold">{holdText(rowHold, Date.now())}</span>
            ) : pending !== undefined ? (
              pendingRowText(pending)
            ) : row.session?.untakenTool !== undefined ? (
              untakenRowText(row.session.untakenTool, source.host)
            ) : row.waitsOn.length > 0 ? (
              waitsOnText(row.waitsOn)
            ) : row.session !== undefined ? (
              summarize(row.session, now)
            ) : (
              ''
            )}
          </span>
          {row.waitingSince !== undefined && <span className="age">{formatDuration(now - row.waitingSince)}</span>}
        </li>
        {isSelected && untilBarId === row.sessionId && session !== undefined && (
          <UntilBar
            now={now}
            weeklyReset={exclusion.weeklyReset}
            limitResetsAt={sessionUsageLimit(session)?.resetsAt}
            onConfirm={(until) => {
              excludeUntil(row.sessionId, until)
            }}
            onClose={closeUntilBar}
          />
        )}
      </Fragment>
    )
  }

  return (
    <div className={limitReached ? 'overlay at-limit' : 'overlay'}>
      {helpOpen ? (
        // In place of the list, the search, the panel and the peek: their keys rest meanwhile (App's `onKey`).
        <KeyHelp scrollRef={helpBody} />
      ) : tasksView !== undefined && tasksRow !== undefined ? (
        // In place of the list, the search, the panel and the peek: their keys rest meanwhile (App's `onKey`).
        <ErrorBoundary
          key={tasksRow.sessionId}
          label="background tasks"
          fallback={() => <p className="empty">{t('tasks.output.unreadable')}</p>}
        >
          <TasksPanel
            sessionId={tasksRow.sessionId}
            name={tasksRow.name}
            marker={tasksRow.marker}
            folder={rowFolder(tasksRow)}
            tasks={tasksList}
            selected={tasksSelected}
            now={now}
            subagents={tasksRow.session?.subagents}
            scrollRef={tasksDetail}
            stop={stopBar(tasksView.stop, tasksSelected?.task.taskId)}
          />
        </ErrorBoundary>
      ) : peekRow !== undefined ? (
        // In place of the list, the search and the panel: their keys rest meanwhile (App's `onKey`).
        <ErrorBoundary
          key={peekRow.sessionId}
          label="peek"
          fallback={() => <p className="empty">{PEEK_TEXT.unreadable}</p>}
        >
          <PeekPanel
            sessionId={peekRow.sessionId}
            name={peekRow.name}
            marker={peekRow.marker}
            folder={rowFolder(peekRow)}
            sessions={sessions}
            scrollRef={peekHistory}
            request={peekRequest(peekRow.decisions)}
            answerAt={peekAnswerAt}
            tasks={runningTasks(peekRow.session).length}
          />
        </ErrorBoundary>
      ) : (
        <>
          {query !== undefined && (
            <div className="search">
              {/* Its arrows, Enter and Esc are handled by App's window handler (`onKey`), as the list's. */}
              <input
                ref={searchField}
                className="search-field"
                type="text"
                value={query}
                placeholder={t('search.placeholder')}
                aria-label={t('search.label')}
                spellCheck={false}
                autoFocus
                onChange={(event) => {
                  onQuery(event.target.value)
                }}
              />
            </div>
          )}
          <ul className="sessions">
            {rows.length === 0 && list.excludedMatches.length === 0 && !list.groupShown && (
              // "No session", "the daemon cannot be reached" and "the search finds none" are not the
              // same: the user has to see which one it is.
              <li className="empty">
                {allRows.length > 0 ? t('list.noMatch') : connected ? t('list.noSession') : t('list.noDaemon')}
              </li>
            )}
            {rows.map((row) => renderRow(row, 'list'))}
            {list.excludedMatches.map((row) => renderRow(row, 'match'))}
            {list.groupShown && (
              <li
                key={EXCLUDED_GROUP_ID}
                ref={headerSelected ? selectedRow : null}
                className={`excluded-header ${headerSelected ? 'selected' : ''}`}
                title={EXCLUDED_TEXT.groupTitle}
                onClick={() => {
                  selectByUser(EXCLUDED_GROUP_ID)
                  setGroupOpen((open) => !open)
                }}
              >
                <span className="excluded-toggle">{list.groupOpen ? '▾' : '▸'}</span>
                <span>{EXCLUDED_TEXT.group(list.group.length)}</span>
              </li>
            )}
            {list.groupOpen && list.group.map((row) => renderRow(row, 'group'))}
          </ul>

          {panel !== undefined && (
            // A boundary of its own, keyed by the request id: a faulty request takes down only its own
            // panel, the list and the other requests keep working. Another request gets a new boundary.
            <ErrorBoundary
              key={panel.decision.id}
              label="decision panel"
              fallback={() => (
                // The status bar leaves the source out while `panel` is defined, so the stand-in names
                // it. The folder is the row's (`rowFolder`): the request that failed to render is not read.
                <JumpNotice
                  text={t('decision.unrenderable')}
                  host={selectedSource.host}
                  onJump={() => {
                    jump(panel.row.sessionId)
                  }}
                  origin={{ source: selectedSource, agent: selectedAgent, folder: selectedFolder }}
                />
              )}
            >
              <DecisionPanel
                decision={panel.decision}
                source={selectedSource}
                session={
                  panel.row.session === undefined
                    ? undefined
                    : { cwd: panel.row.session.cwd, entrypoint: panel.row.session.entrypoint }
                }
                sourceAgent={selectedAgent}
                agentLabel={subagentLabel(panel.decision, panel.row.session?.subagents)}
                remoteControl={panel.row.session !== undefined && hasRemoteControl(panel.row.session)}
                keyHistory={keyHistory}
                questionFocus={questionFocus}
                linkOpenedAt={openedLinks.get(panel.decision.id)}
                formDraft={formDrafts.current.get(panel.decision.id)}
                onFormDraft={(draft) => {
                  formEdited(panel.decision, draft)
                }}
                questionDraft={questionDrafts.current.get(panel.decision.id)}
                onQuestionDraft={(draft) => {
                  keepDraft(questionDrafts.current, panel.decision.id, draft)
                }}
                onLinkOpened={() => {
                  linkOpened(panel.decision)
                }}
                onDecided={() => {
                  afterDecision(panel.decision).catch((error: unknown) => {
                    console.error('[overlay] could not move on after the decision', error)
                  })
                }}
                onJump={() => {
                  // By the session id. For an unknown session the main process finds no window and does
                  // not jump. The native prompt is still there, in VS Code or in the terminal.
                  jump(panel.row.sessionId)
                }}
              />
            </ErrorBoundary>
          )}

          {panel === undefined && selectedRowView !== undefined && waitsOutsideApp(selectedRowView) && (
            // No held request, so nothing to decide, but the row must not be a dead end: the native
            // prompt is there, in VS Code or in the terminal.
            <JumpNotice
              text={outsideAppMessage(selectedSource.host, selectedRowView.session?.untakenTool)}
              host={selectedSource.host}
              onJump={() => {
                jump(selectedRowView.sessionId)
              }}
            />
          )}
        </>
      )}

      {integrationNotice !== undefined && <p className="overlay-notice">{integrationNotice}</p>}
      {jumpFailedRow !== undefined && (
        <p className="overlay-notice" role="alert">
          {t('overlay.jumpFailed', { name: jumpFailedRow.name })}
        </p>
      )}

      <div className="status-bar">
        {/*
          The selected session's source (as the panel shows it, shared/request-source.ts) and its
          folder, shortened in the middle, the full path in the tooltip. Not while a decision panel
          shows (`panel`): its source line names the source and the request's working folder, and
          the panel's error stand-in (`JumpNotice` with `origin`) the source and this folder. Nor
          while the peek or the details view shows: its header names the folder, and the selection may
          have moved to another session meanwhile. When the width runs short the parts give way one after the
          other, each cut with an ellipsis: the folder, then the plan usage, then the source; the
          right part never shrinks (`.status-bar` in styles.css).
        */}
        {selectedRowView !== undefined && panel === undefined && peekRow === undefined && !tasksOpen && (
          <span className="status-session">
            <SourceLabel source={selectedSource} agent={selectedAgent} />
            {selectedFolder !== undefined && (
              <span className="status-folder" title={selectedFolder}>
                {shortenPath(selectedFolder)}
              </span>
            )}
          </span>
        )}
        {/*
          The plan usage (plan-usage.ts `planUsageNote`), grey with its mark while stale. A flex item
          of its own between the two parts: when the width runs short it is cut with an ellipsis, the
          full text in its tooltip.
        */}
        {usageNote !== undefined && (
          <span className={usageNote.stale ? 'status-usage stale' : 'status-usage'} title={usageNote.title}>
            {usageNote.text}
          </span>
        )}
        <span className="status-checks">
          {/*
            The key help's own keys while it shows (`help.keys`), the details view's while it shows
            (`TASKS_TEXT.keysFor`), or the peek's while it shows (`PEEK_TEXT.keys`); the list has no hint here, the setup window tells about ? (`setup.keyHelp`).
            Then the account's usage limit while one runs (`usageLimitStatusText`), the app's version,
            then the time of the heartbeat. The heartbeat is the only sign that
            the list is ALIVE and just has no change. The daemon does not resend an identical
            snapshot, so on an idle machine a still list and a stopped poll would otherwise look
            exactly the same.
          */}
          {helpOpen ? (
            <span className="muted">{t('help.keys')}</span>
          ) : tasksOpen ? (
            // The details view's keys (`TASKS_TEXT.keysFor`), Delete only when the selected task can be stopped.
            <span className="muted">{TASKS_TEXT.keysFor(isStoppable(tasksSelected))}</span>
          ) : (
            peekRow !== undefined && <span className="muted">{PEEK_TEXT.keys}</span>
          )}
          {limitNote !== undefined && (
            <span className="status-limit" title={t('limit.statusTitle')}>
              {limitNote}
            </span>
          )}
          <span className="muted">
            {withAppVersion(
              appVersion,
              checkedAt === undefined ? t('status.notChecked') : t('status.checked', { ago: formatDuration(now - checkedAt) }),
            )}
          </span>
          {/* A daemon that stopped for good needs an app restart; reconnecting would promise what will not come. */}
          {!connected && <span className="muted">{stopped ? t('status.daemonStopped') : t('status.reconnecting')}</span>}
        </span>
      </div>
    </div>
  )
}
