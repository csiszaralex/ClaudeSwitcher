// @vitest-environment happy-dom
import type { AskQuestion } from '@claudeswitcher/core'
import type { PendingDecisionView } from '@claudeswitcher/daemon'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { pendingRowText } from '../shared/row-text.js'
import { useBuiltInLanguage } from '../main/language-testing.js'
import { ACTION_BUTTONS } from './decision-actions.js'
import { ACTIVE_COOLDOWN_MS, PULL_GRACE_MS } from './key-guard.js'
import { EXCLUDED_TEXT } from './list-cleanup.js'
import { todoTag } from './todo-mark.js'
import { parseUntil, UNTIL_TEXT } from './until-time.js'
import {
  bashRequest,
  formRequest,
  linkRequest,
  questionRequest,
  renderOverlay,
  type OverlaySetup,
  type RenderedOverlay,
  row,
  rowNames,
  rows,
  searchField,
  selectedName,
  session,
  sessionId,
  START,
} from './test-helpers.js'

/**
 * The overlay's key paths end to end: the real App with the real hooks, the daemon's state
 * delivered as `useDaemonState` gets it, and a fake preload API that records every call
 * (`test-helpers.tsx`). Each test would fail if the wiring of its keys in App's `onKey`, the peek
 * or the decision panel broke, even where the pure helpers behind them still pass.
 */

const LIST = [session(1, 'alpha'), session(2, 'beta'), session(3, 'gamma')]

/** The allow button of a tool request (`ACTION_BUTTONS`). */
const ALLOW = ACTION_BUTTONS.tool[0]!

/** The peek, while it shows. */
function peek(): HTMLElement | null {
  return document.querySelector('section.peek')
}

/** Whether the row carries the green tag of the auto-accept mode. */
function hasAutoTag(name: string): boolean {
  return row(name).querySelector('.auto-tag') !== null
}

/** The excluded group's header, while it shows. */
function header(): HTMLElement | null {
  return document.querySelector('li.excluded-header')
}

describe('the list keys', () => {
  it('moves the selection with the arrows and jumps to the selected row on Enter', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])
    expect(selectedName()).toBe('alpha')

    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}')
    expect(selectedName()).toBe('beta')
    await user.keyboard('{Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(2)]])
  })

  it('shows the line about an outdated integration until a show after it is fixed', async () => {
    const overlay = await renderOverlay({ sessions: LIST, integrationNotice: 'Integráció elavult' })
    const notice = (): string | null | undefined => document.querySelector('.overlay-notice')?.textContent
    expect(notice()).toBe('Integráció elavult')
    await overlay.user.keyboard('{ArrowDown}')
    expect(notice()).toBe('Integráció elavult')
    overlay.api.integrationNotice.mockResolvedValue(undefined)
    await overlay.show()
    expect(notice()).toBeUndefined()
  })

  it('says so when a jump finds no window, until the next key, click or show', async () => {
    const overlay = await renderOverlay({ sessions: LIST })
    const { api, user } = overlay
    const notice = (): string | null | undefined => document.querySelector('.overlay-notice')?.textContent
    await user.keyboard('{Enter}')
    await overlay.settle()
    expect(notice()).toBeUndefined()

    api.focusSession.mockResolvedValue(false)
    await user.keyboard('{Enter}')
    await overlay.settle()
    expect(notice()).toBe('Nem jött elő ablak ehhez: alpha. Szóközzel itt is elolvashatod a beszélgetést.')
    await user.keyboard('{ArrowDown}')
    expect(notice()).toBeUndefined()

    await user.dblClick(row('gamma'))
    await overlay.settle()
    expect(notice()).toContain('gamma')
    await user.click(row('gamma'))
    expect(notice()).toBeUndefined()

    api.focusSession.mockRejectedValue(new Error('gone'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await user.keyboard('{Enter}')
    await overlay.settle()
    expect(notice()).toContain('gamma')
    expect(logged).toHaveBeenCalled()
    logged.mockRestore()
    await overlay.show()
    expect(notice()).toBeUndefined()
  })

  it('selects the next green ✓ on the next show after a jump to one, not the one just opened', async () => {
    // The jump sees the finish in main; the show reads the seen finishes again, and only that reply
    // turns alpha's ✓ blue, after the show's own selection.
    const sessions = [
      session(1, 'alpha', { stoppedAt: Date.parse('2026-11-21T09:58:00.000Z') }),
      session(2, 'beta', { stoppedAt: Date.parse('2026-11-21T09:59:00.000Z') }),
    ]
    const { api, user, show } = await renderOverlay({ sessions })
    await show()
    expect(selectedName()).toBe('alpha')
    await user.keyboard('{Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)]])
    await show()
    expect(selectedName()).toBe('beta')
  })

  it('keeps the row the user moved to before the show had read the seen finishes', async () => {
    const sessions = [
      session(1, 'alpha', { stoppedAt: Date.parse('2026-11-21T09:58:00.000Z') }),
      session(2, 'beta', { stoppedAt: Date.parse('2026-11-21T09:59:00.000Z') }),
      session(3, 'gamma'),
    ]
    const { api, user, show } = await renderOverlay({ sessions })
    await show()
    await user.keyboard('{Enter}')
    // The seen finishes' reply of the next show lands only after the user's arrow.
    let answer: (raw: unknown) => void = () => undefined
    api.finishesSeen.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    await show()
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(selectedName()).toBe('gamma')
    await act(async () => {
      answer([[sessionId(1), Date.parse('2026-11-21T09:58:00.000Z'), false]])
      await Promise.resolve()
    })
    expect(selectedName()).toBe('gamma')
  })

  it('jumps on the release of Enter, not on its press, so the session window never gets the key', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('{Enter>}')
    expect(api.focusSession).not.toHaveBeenCalled()
    await user.keyboard('{/Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)]])
  })

  it('jumps once on the release of a held Enter: the auto-repeats do nothing', async () => {
    const { api } = await renderOverlay({ sessions: LIST })
    fireEvent.keyDown(document.body, { key: 'Enter' })
    fireEvent.keyDown(document.body, { key: 'Enter', repeat: true })
    fireEvent.keyDown(document.body, { key: 'Enter', repeat: true })
    expect(api.focusSession).not.toHaveBeenCalled()
    fireEvent.keyUp(document.body, { key: 'Enter' })
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)]])
  })

  it('ignores an Enter release whose press it did not see, and a press the focus left meanwhile', async () => {
    const { api } = await renderOverlay({ sessions: LIST })
    fireEvent.keyUp(document.body, { key: 'Enter' })
    fireEvent.keyDown(document.body, { key: 'Enter' })
    fireEvent.blur(window)
    fireEvent.keyUp(document.body, { key: 'Enter' })
    expect(api.focusSession).not.toHaveBeenCalled()
  })

  it('jumps to the row selected at the press, and on the release of Tab on a row without a request', async () => {
    const { api } = await renderOverlay({ sessions: LIST })
    fireEvent.keyDown(document.body, { key: 'Enter' })
    fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    fireEvent.keyUp(document.body, { key: 'Enter' })
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)]])

    fireEvent.keyDown(document.body, { key: 'Tab' })
    expect(api.focusSession.mock.calls).toHaveLength(1)
    fireEvent.keyUp(document.body, { key: 'Tab' })
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)], [sessionId(2)]])
  })

  it('jumps from the search field and from the peek on the release of Enter too', async () => {
    const { api, user, settle } = await renderOverlay({ sessions: LIST })
    await user.keyboard('/amm{Enter>}')
    expect(api.focusSession).not.toHaveBeenCalled()
    await user.keyboard('{/Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(3)]])

    await user.keyboard('{Escape} ')
    await settle()
    expect(peek()).not.toBeNull()
    await user.keyboard('{Enter>}')
    expect(api.focusSession.mock.calls).toHaveLength(1)
    await user.keyboard('{/Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(3)], [sessionId(3)]])
  })

  it('jumps from a focused jump button on the release of Enter, once, and on a click', async () => {
    const released = { ...bashRequest(1, 'pnpm test'), released: true }
    const { api, user } = await renderOverlay({ sessions: [session(1, 'alpha', { status: 'waiting' })], decisions: [released] })
    const button = screen.getByRole('button', { name: /^Ugrás/ })
    button.focus()
    fireEvent.keyDown(button, { key: 'Enter' })
    fireEvent.keyDown(button, { key: 'Enter', repeat: true })
    expect(api.focusSession).not.toHaveBeenCalled()
    fireEvent.keyUp(button, { key: 'Enter' })
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)]])
    await user.click(button)
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)], [sessionId(1)]])
    // The press does not click the button either.
    button.focus()
    await user.keyboard('{Enter>}')
    expect(api.focusSession.mock.calls).toHaveLength(2)
    await user.keyboard('{/Enter}')
    expect(api.focusSession.mock.calls).toHaveLength(3)
  })
})

describe('a turn an API error ended', () => {
  it('shows ⚠, is selected on show, and Delete takes the mark off', async () => {
    const stoppedAt = START - 60_000
    const failed = session(2, 'beta', { stoppedAt, activity: { apiError: true, lastAssistantText: 'API Error: 500' } })
    const { api, user, show } = await renderOverlay({ sessions: [session(1, 'alpha', { stoppedAt: stoppedAt - 1 }), failed] })
    await show()
    expect(row('beta').querySelector('.marker')?.textContent).toBe('⚠')
    expect(selectedName()).toBe('beta')
    await user.keyboard('{Delete}')
    expect(api.clearFinish.mock.calls).toEqual([[sessionId(2)]])
    expect(api.setExcluded).not.toHaveBeenCalled()
  })
})

describe('the mute mark (N)', () => {
  const stoppedAt = START - 60_000

  it('moves the row to the bottom, dimmed and tagged, and N takes it off', async () => {
    const { api, user, armKeys, show } = await renderOverlay({ sessions: LIST })
    await show()
    armKeys()
    await user.keyboard('n')
    expect(rowNames()).toEqual(['beta', 'gamma', 'alpha'])
    expect(row('alpha').classList.contains('muted-row')).toBe(true)
    expect(row('alpha').textContent).toContain('némítva')
    expect(selectedName()).toBe('alpha')
    await user.keyboard('n')
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])
    expect(api.setMuted.mock.calls).toEqual([[sessionId(1), true], [sessionId(1), false]])
  })

  it('does not select a muted finish on show, and shows a muted request as any', async () => {
    const beta = session(2, 'beta')
    const { show, sendState } = await renderOverlay({ sessions: [session(1, 'alpha', { stoppedAt }), beta], muted: [sessionId(1)] })
    await show()
    expect(rowNames()).toEqual(['beta', 'alpha'])
    expect(selectedName()).toBe('beta')
    sendState({ sessions: [session(1, 'alpha', { status: 'waiting' }), beta], decisions: [bashRequest(1, 'pnpm test')] })
    expect(rowNames()).toEqual(['alpha', 'beta'])
    expect(row('alpha').classList.contains('muted-row')).toBe(false)
  })
})

describe('the waiting time', () => {
  it('takes a place only on a row that waits', async () => {
    await renderOverlay({ sessions: [session(1, 'alpha', { status: 'waiting', waitingSince: START - 60_000 }), session(2, 'beta')] })
    expect(row('alpha').querySelector('.age')?.textContent).toBe('1:00')
    expect(row('beta').querySelector('.age')).toBeNull()
  })
})

describe('the search', () => {
  it('opens on / with the field focused, filters while typing, and opens the first match on Enter', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('/')
    expect(searchField()).not.toBeNull()
    expect(document.activeElement).toBe(searchField())

    await user.keyboard('amm')
    expect(rowNames()).toEqual(['gamma'])
    await user.keyboard('{Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(3)]])
  })

  it('finds an excluded session after the others, dimmed and tagged, opens it on Enter, and brings it back on Delete', async () => {
    const { api, user, settle } = await renderOverlay({ sessions: [...LIST, session(4, 'gamma-2')], excluded: [sessionId(3)] })
    await user.keyboard('/gam')
    expect(rowNames()).toEqual(['gamma-2', 'gamma'])
    expect(header()).toBeNull()
    expect(selectedName()).toBe('gamma-2')
    expect(row('gamma').classList.contains('excluded')).toBe(true)
    expect(row('gamma').querySelector('.excluded-tag')?.textContent).toBe(EXCLUDED_TEXT.tag)
    expect(row('gamma-2').querySelector('.excluded-tag')).toBeNull()

    await user.keyboard('{ArrowDown}{Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(3)]])

    // A click takes the cursor out of the field, so Delete is the list's key again.
    await user.click(row('gamma'))
    await user.keyboard('{Delete}')
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(3), false]])
    await settle()
    expect(rowNames()).toEqual(['gamma', 'gamma-2'])
    expect(row('gamma').classList.contains('excluded')).toBe(false)
    expect(selectedName()).toBe('gamma')
  })

  it('selects an excluded match when it is the only one', async () => {
    const { user } = await renderOverlay({ sessions: LIST, excluded: [sessionId(3)] })
    await user.keyboard('/gam')
    expect(rowNames()).toEqual(['gamma'])
    expect(selectedName()).toBe('gamma')
  })

  it('opens on Ctrl+K with the field focused', async () => {
    const { user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('{Control>}k{/Control}')
    expect(searchField()).not.toBeNull()
    expect(document.activeElement).toBe(searchField())
  })

  it('closes on the first Esc with the selection kept, and the second Esc hides the overlay', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('/gam')
    expect(selectedName()).toBe('gamma')

    await user.keyboard('{Escape}')
    expect(searchField()).toBeNull()
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])
    expect(selectedName()).toBe('gamma')
    expect(api.hide).not.toHaveBeenCalled()

    await user.keyboard('{Escape}')
    expect(api.hide).toHaveBeenCalledTimes(1)
  })

  it('hides the overlay on the release of Esc, not on its press, so the window behind never gets the key', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('{Escape>}')
    expect(api.hide).not.toHaveBeenCalled()
    await user.keyboard('{/Escape}')
    expect(api.hide).toHaveBeenCalledTimes(1)
  })

  it('ignores an Esc release whose press it did not see, and a press the focus left meanwhile', async () => {
    const { api } = await renderOverlay({ sessions: LIST })
    // The press went to another window before the overlay showed.
    fireEvent.keyUp(window, { key: 'Escape' })
    expect(api.hide).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.blur(window)
    fireEvent.keyUp(window, { key: 'Escape' })
    expect(api.hide).not.toHaveBeenCalled()

    // Held: the auto-repeat presses change nothing, the one release hides once.
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'Escape', repeat: true })
    fireEvent.keyUp(window, { key: 'Escape' })
    expect(api.hide).toHaveBeenCalledTimes(1)
  })

  it('lets Backspace and Delete edit the query and types / as a character, without touching the list', async () => {
    // The selected row shows a ✓ and is a session: outside the field, Backspace or Delete would
    // clear the ✓.
    const finished = session(1, 'alpha', { stoppedAt: Date.parse('2026-11-21T09:59:00.000Z') })
    const { api, user } = await renderOverlay({ sessions: [finished, session(2, 'beta')] })
    expect(selectedName()).toBe('alpha')

    await user.keyboard('/al/')
    expect(searchField()?.value).toBe('al/')
    await user.keyboard('{Backspace}')
    expect(searchField()?.value).toBe('al')
    await user.keyboard('{Home}{Delete}')
    expect(searchField()?.value).toBe('l')

    expect(api.clearFinish).not.toHaveBeenCalled()
    expect(api.setExcluded).not.toHaveBeenCalled()
  })
})

describe('the peek', () => {
  const request = bashRequest(1, 'pnpm test')
  const setup = (): OverlaySetup => ({
    sessions: [session(1, 'alpha'), session(2, 'beta')],
    decisions: [request],
    conversation: {
      ok: true,
      version: 'v1',
      entries: [{ kind: 'prompt', text: 'Futtasd a teszteket.', images: 0, truncated: false }],
    },
  })

  it('turns a green ✓ blue when Space opens the peek: the finish counts as seen', async () => {
    const finished = session(1, 'alpha', { stoppedAt: Date.parse('2026-11-21T09:59:00.000Z') })
    const { api, user, settle } = await renderOverlay({ sessions: [finished, session(2, 'beta')] })
    expect(row('alpha').querySelector('.marker')?.className).toContain('tone-done')
    await user.keyboard(' ')
    await settle()
    expect(api.seeFinish.mock.calls).toEqual([[sessionId(1)]])
    expect(peek()).not.toBeNull()
    await user.keyboard('{Escape}')
    expect(row('alpha').querySelector('.marker')?.className).toContain('tone-seen')
  })

  it('tags an unread answer of a running session, opens the peek at it, and takes the tag off', async () => {
    const at = Date.parse('2026-11-21T09:59:00.000Z')
    const answered = session(1, 'alpha', { status: 'working', activity: { buriedAnswerAt: at } })
    const { api, user, settle } = await renderOverlay({
      sessions: [answered, session(2, 'beta')],
      conversation: {
        ok: true,
        version: 'v1',
        entries: [
          { kind: 'answer', text: 'A tesztek zöldek.', truncated: false, at },
          { kind: 'message', sender: { pipe: 'p' }, text: 'Nézd meg ezt is.', truncated: false },
          { kind: 'answer', text: 'Megnéztem.', truncated: false, at: at + 5_000 },
        ],
      },
    })
    expect(row('alpha').querySelector('.marker')?.className).toContain('tone-working')
    expect(row('alpha').querySelector('.answer-tag')?.textContent).toBe('✓ válasz')
    expect(row('beta').querySelector('.answer-tag')).toBeNull()
    // jsdom has no layout: the answer is 120 px below the top of the history, everything else at 0.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return new DOMRect(0, this.className === 'peek-unread' ? 120 : 0, 0, 0)
    })
    await user.keyboard(' ')
    await settle()
    rect.mockRestore()
    expect(document.querySelector('.peek-history')?.scrollTop).toBe(120)
    expect(api.seeFinish.mock.calls).toEqual([[sessionId(1)]])
    // The row has no unread answer any more, but the open peek still marks it.
    expect(document.querySelector('.peek-unread .peek-answer')?.textContent).toBe('A tesztek zöldek.')
    await user.keyboard('{Escape}')
    expect(row('alpha').querySelector('.answer-tag')).toBeNull()
  })

  it('takes an unread answer off with Delete first, and only then excludes', async () => {
    const answered = session(1, 'alpha', { status: 'working', activity: { buriedAnswerAt: 1_000 } })
    const { api, user, settle } = await renderOverlay({ sessions: [answered, session(2, 'beta')] })
    await user.keyboard('{Delete}')
    await settle()
    expect(api.clearFinish.mock.calls).toEqual([[sessionId(1)]])
    expect(api.setExcluded).not.toHaveBeenCalled()
    expect(row('alpha').querySelector('.answer-tag')).toBeNull()
  })

  it('opens on Space, shows the pending request, decides nothing, and jumps on Enter', async () => {
    const { api, user, armKeys, settle } = await renderOverlay(setup())
    expect(selectedName()).toBe('alpha')
    // Armed, so on the list A would allow and D would open the deny reason.
    armKeys()

    await user.keyboard(' ')
    await settle()
    expect(api.conversation.mock.calls).toEqual([[sessionId(1)]])
    expect(peek()).not.toBeNull()
    expect(rows()).toEqual([])
    expect(screen.getByText('Futtasd a teszteket.')).toBeTruthy()
    expect(document.querySelector('.peek-request-text')?.textContent).toBe(pendingRowText(request))

    await user.keyboard('ad')
    expect(api.decide).not.toHaveBeenCalled()

    await user.keyboard('{Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)]])
  })

  it('goes back to the list on Space or Esc with the peeked row selected', async () => {
    const { api, user, settle } = await renderOverlay(setup())
    await user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('beta')

    await user.keyboard(' ')
    await settle()
    expect(peek()).not.toBeNull()
    await user.keyboard(' ')
    expect(peek()).toBeNull()
    expect(selectedName()).toBe('beta')

    await user.keyboard(' ')
    await settle()
    expect(peek()).not.toBeNull()
    await user.keyboard('{Escape}')
    expect(peek()).toBeNull()
    expect(selectedName()).toBe('beta')
    expect(api.hide).not.toHaveBeenCalled()
  })

  it('opens on Space from a focused decision panel button without pressing it', async () => {
    const { api, user, armKeys, settle } = await renderOverlay(setup())
    armKeys()
    const allow = screen.getByRole('button', { name: new RegExp(ALLOW.label) })
    // Enabled once the panel re-renders after its arming time.
    await waitFor(() => {
      expect((allow as HTMLButtonElement).disabled).toBe(false)
    })
    allow.focus()
    expect(document.activeElement).toBe(allow)
    // user-event presses a focused button on Space, as a browser does: had App left the key to the
    // button, `decide` would be called.

    await user.keyboard(' ')
    await settle()
    expect(api.conversation.mock.calls).toEqual([[sessionId(1)]])
    expect(peek()).not.toBeNull()
    expect(api.decide).not.toHaveBeenCalled()
  })
})

describe('the cleanup keys', () => {
  it.each(['{Backspace}', '{Delete}'])('takes the ✓ off a finished row on the first %s and excludes it on the next', async (key) => {
    const finished = session(1, 'alpha', { stoppedAt: Date.parse('2026-11-21T09:59:00.000Z') })
    const { api, user, settle } = await renderOverlay({ sessions: [finished, session(2, 'beta')] })
    expect(row('alpha').querySelector('.marker')?.textContent).toBe('✓')

    await user.keyboard(key)
    expect(api.clearFinish.mock.calls).toEqual([[sessionId(1)]])
    expect(api.setExcluded).not.toHaveBeenCalled()
    await settle()
    expect(row('alpha').querySelector('.marker')?.textContent).not.toBe('✓')
    expect(selectedName()).toBe('alpha')

    await user.keyboard(key)
    expect(api.clearFinish).toHaveBeenCalledTimes(1)
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(1), true]])
    await settle()
    expect(rowNames()).toEqual(['beta'])
  })

  it('excludes a working row at once with Backspace as with Delete, and brings it back from the group with Backspace', async () => {
    const working = session(1, 'alpha', { status: 'working', activity: { runningTool: 'Bash' } })
    const { api, user, settle } = await renderOverlay({ sessions: [working, session(2, 'beta'), session(3, 'gamma')] })
    expect(selectedName()).toBe('alpha')
    await user.keyboard('{Backspace}')
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(1), true]])
    expect(api.clearFinish).not.toHaveBeenCalled()
    await settle()

    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}{ArrowDown}')
    expect(selectedName()).toBe('alpha')
    await user.keyboard('{Backspace}')
    expect(api.setExcluded.mock.calls.at(-1)).toEqual([sessionId(1), false])
  })

  it('excludes a ◷ row on the first press: it shows no ✓ to take off', async () => {
    const limited = session(1, 'alpha', { activity: { usageLimit: { kind: 'five_hour', resetsAt: Date.now() + 60_000 } } })
    const { api, user } = await renderOverlay({ sessions: [limited] })
    expect(row('alpha').querySelector('.marker')?.textContent).toBe('◷')
    await user.keyboard('{Delete}')
    expect(api.clearFinish).not.toHaveBeenCalled()
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(1), true]])
  })

  it('brings an excluded row back at once, even while it shows a ✓', async () => {
    const finished = session(3, 'gamma', { stoppedAt: Date.parse('2026-11-21T09:59:00.000Z') })
    const { api, user } = await renderOverlay({ sessions: [LIST[0]!, LIST[1]!, finished], excluded: [sessionId(3)] })
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}{ArrowDown}')
    expect(selectedName()).toBe('gamma')
    expect(row('gamma').querySelector('.marker')?.textContent).toBe('✓')
    await user.keyboard('{Delete}')
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(3), false]])
    expect(api.clearFinish).not.toHaveBeenCalled()
  })

  it('moves a row into the closed excluded group on Delete, opens the group on Enter, and brings the row back on Delete', async () => {
    const { api, user, settle } = await renderOverlay({ sessions: LIST })
    await user.keyboard('{ArrowDown}{ArrowDown}{Delete}')
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(3), true]])
    await settle()

    expect(header()?.textContent).toContain(EXCLUDED_TEXT.group(1))
    expect(header()?.textContent).toContain('▸')
    expect(rowNames()).toEqual(['alpha', 'beta'])

    await user.keyboard('{ArrowDown}')
    expect(header()?.classList.contains('selected')).toBe(true)
    await user.keyboard('{Enter}')
    expect(header()?.textContent).toContain('▾')
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])
    expect(row('gamma').classList.contains('excluded')).toBe(true)
    expect(api.focusSession).not.toHaveBeenCalled()

    await user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('gamma')
    await user.keyboard('{Delete}')
    expect(api.setExcluded.mock.calls).toEqual([
      [sessionId(3), true],
      [sessionId(3), false],
    ])
    await settle()
    expect(header()).toBeNull()
    expect(row('gamma').classList.contains('excluded')).toBe(false)
  })

  it('opens the closed group with → on its header, takes ← from its row to the header, and closes it with ←', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST, excluded: [sessionId(3)] })
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(header()?.classList.contains('selected')).toBe(true)
    await user.keyboard('{ArrowRight}')
    expect(header()?.textContent).toContain('▾')

    await user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('gamma')
    await user.keyboard('{ArrowLeft}')
    expect(header()?.classList.contains('selected')).toBe(true)
    expect(header()?.textContent).toContain('▾')
    await user.keyboard('{ArrowLeft}')
    expect(header()?.textContent).toContain('▸')

    // ← on the closed header and → on the open one do nothing.
    await user.keyboard('{ArrowLeft}{ArrowRight}{ArrowRight}')
    expect(header()?.textContent).toContain('▾')
    expect(api.focusSession).not.toHaveBeenCalled()
  })

  it('acts once on a held ←: from a row of the open group to the header, without closing it', async () => {
    const { user } = await renderOverlay({ sessions: LIST, excluded: [sessionId(3)] })
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowRight}{ArrowDown}')
    expect(selectedName()).toBe('gamma')
    await user.keyboard('{ArrowLeft>4/}')
    expect(header()?.classList.contains('selected')).toBe(true)
    expect(header()?.textContent).toContain('▾')
  })

  it('moves a session that came back because it started running into the list at the push, with its tag until the next push', async () => {
    const { pushExcluded, settle } = await renderOverlay({ sessions: LIST, excluded: [sessionId(3)] })
    expect(rowNames()).toEqual(['alpha', 'beta'])

    pushExcluded({ excluded: [], returned: [sessionId(3)], due: [], todo: [], muted: [] })
    await settle()
    expect(header()).toBeNull()
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])
    expect(row('gamma').classList.contains('excluded')).toBe(false)
    expect(row('gamma').querySelector('.excluded-tag')?.textContent).toBe(EXCLUDED_TEXT.returnedTag)

    // The first jump ends the mark in the main process, which pushes again.
    pushExcluded({ excluded: [], returned: [], due: [], todo: [], muted: [] })
    await settle()
    expect(row('gamma').querySelector('.excluded-tag')).toBeNull()
  })

  it('tags a session excluded while running in the group alone, and beside the kizárt tag in the search', async () => {
    const { user } = await renderOverlay({ sessions: LIST, excludedWhileRunning: [sessionId(3)] })
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    const tags = (): string[] => [...row('gamma').querySelectorAll('.excluded-tag')].map((tag) => tag.textContent)
    expect(tags()).toEqual([EXCLUDED_TEXT.whileRunningTag])

    await user.keyboard('/gam')
    expect(tags()).toEqual([EXCLUDED_TEXT.tag, EXCLUDED_TEXT.whileRunningTag])
  })

  it('excludes a working session as excluded while running: its row carries that tag in the group', async () => {
    const { api, user, settle } = await renderOverlay({ sessions: [session(1, 'alpha'), session(2, 'beta', { status: 'working' })] })
    // The working session is the first row.
    expect(selectedName()).toBe('beta')
    await user.keyboard('{Delete}')
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(2), true]])
    await settle()
    await user.keyboard('{ArrowDown}{Enter}')
    expect(row('beta').querySelector('.excluded-tag')?.textContent).toBe(EXCLUDED_TEXT.whileRunningTag)
  })

  it('keeps an excluded session with a pending request in the list, with the tag, out of the group', async () => {
    await renderOverlay({
      sessions: [session(1, 'alpha'), session(2, 'beta')],
      decisions: [bashRequest(1, 'pnpm test')],
      excluded: [sessionId(1)],
    })
    expect(rowNames()).toEqual(['alpha', 'beta'])
    expect(row('alpha').querySelector('.excluded-tag')?.textContent).toBe(EXCLUDED_TEXT.tag)
    expect(row('alpha').classList.contains('excluded')).toBe(false)
    expect(header()).toBeNull()
  })
})

describe('the decision panel letters', () => {
  const request = bashRequest(1, 'pnpm test')

  it('allows on A only once the panel is armed', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: [session(1, 'alpha')], decisions: [request] })
    await user.keyboard('a')
    expect(api.decide).not.toHaveBeenCalled()

    armKeys()
    await user.keyboard('a')
    expect(api.decide.mock.calls).toEqual([[request.id, { type: 'allow' }]])
  })

  it('opens the deny reason on D, where the letters are text, and denies with the reason on Enter', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: [session(1, 'alpha')], decisions: [request] })
    armKeys()
    await user.keyboard('d')
    const reason = document.activeElement as HTMLInputElement
    expect(reason.tagName).toBe('INPUT')
    expect(api.decide).not.toHaveBeenCalled()

    await user.keyboard('ad')
    expect(reason.value).toBe('ad')
    expect(api.decide).not.toHaveBeenCalled()

    await user.keyboard('{Enter}')
    expect(api.decide.mock.calls).toEqual([[request.id, { type: 'deny', message: 'ad' }]])
  })
})

describe('"Itt mindig" (I)', () => {
  // An interactive session in its project, with a request inside it and Claude Code's suggestion.
  const alpha = session(1, 'alpha', { entrypoint: 'claude-vscode' })
  const request: PendingDecisionView = {
    ...bashRequest(1, 'git commit -m x'),
    cwd: alpha.cwd,
    suggestedRules: [{ toolName: 'Bash', ruleContent: 'git commit *' }],
  }
  /** The rule editor's field, while it shows. */
  const field = (): HTMLTextAreaElement | null => document.querySelector<HTMLTextAreaElement>('form.rule-editor textarea')

  it('opens the editor on I only once armed, and sends the edited rules with the request id, no folder', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: [alpha], decisions: [request] })
    await user.keyboard('i')
    expect(field()).toBeNull()

    armKeys()
    await user.keyboard('i')
    expect(field()?.value).toBe('Bash(git commit *)')
    expect(document.querySelector('form.rule-editor')?.textContent).toContain('ebben a projektben (P:\\proj\\alpha)')

    await user.clear(field()!)
    await user.type(field()!, 'Bash(git commit -m *){Enter}Bash(git add *)')
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(api.allowWithAppRule.mock.calls).toEqual([[request.id, ['Bash(git commit -m *)', 'Bash(git add *)']]])
    expect(api.decide).not.toHaveBeenCalled()
  })

  it('shows a refused save and allows nothing', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: [alpha], decisions: [request] })
    api.allowWithAppRule.mockResolvedValueOnce({ ok: false, reason: 'A szabályt nem sikerült menteni.' })
    armKeys()
    await user.keyboard('i')
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(api.allowWithAppRule).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.decision-error')?.textContent).toBe('A szabályt nem sikerült menteni.')
    expect(api.decide).not.toHaveBeenCalled()
    expect(field()).not.toBeNull()
  })

  it('does nothing on I for a session whose source stands out', async () => {
    const headless = session(1, 'alpha', { entrypoint: 'sdk-cli' })
    const { api, user, armKeys } = await renderOverlay({ sessions: [headless], decisions: [request] })
    armKeys()
    await user.keyboard('i')
    expect(field()).toBeNull()
    expect(api.allowWithAppRule).not.toHaveBeenCalled()
  })

  it('is on the key help', async () => {
    const { user } = await renderOverlay({ sessions: [alpha] })
    await user.keyboard('?')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('A D S P G I E O')
  })
})

describe("the panel's small forms", () => {
  const text = (): string => (document.activeElement as HTMLInputElement).value

  it('keep the deny reason from the list keys on a button, and Space presses the button', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST, decisions: [bashRequest(1, 'echo a')] })
    armKeys()
    await user.keyboard('dnem kell{Tab}{ArrowDown}n?{Shift>}{Tab}{/Shift}')
    expect(selectedName()).toBe('alpha')
    expect(text()).toBe('nem kell')
    await user.keyboard('{Tab}{Tab} ')
    expect(peek()).toBeNull()
    expect(screen.queryByPlaceholderText(/indok/i)).toBeNull()
    expect(screen.getByRole('button', { name: /Tiltás/ })).toBeTruthy()
    expect(api.decide).not.toHaveBeenCalled()
    expect(api.setMuted).not.toHaveBeenCalled()
  })

  it('cancel on Esc from a button too, without hiding the overlay', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST, decisions: [bashRequest(1, 'echo a')] })
    armKeys()
    await user.keyboard('s{Tab}{Escape}')
    expect(document.querySelector('.rule-editor')).toBeNull()
    expect(api.hide).not.toHaveBeenCalled()
  })

  it("send the rule by Ctrl+Enter from its button, once, and never jump", async () => {
    const request = { ...bashRequest(1, 'echo a'), suggestedRules: [{ toolName: 'Bash', ruleContent: 'echo a' }] }
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST, decisions: [request] })
    armKeys()
    await user.keyboard('s{Tab}')
    fireEvent.keyDown(document.activeElement!, { key: 'Enter', ctrlKey: true, repeat: true })
    expect(api.decide).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement!, { key: 'Enter', ctrlKey: true })
    expect(api.decide).toHaveBeenCalledTimes(1)
    expect(api.focusSession).not.toHaveBeenCalled()
  })

  it("leave the plan's feedback on Esc with the text kept, and the next Esc hides", async () => {
    const plan = { ...bashRequest(1, 'x'), kind: 'plan' as const, plan: 'A terv' }
    const { api, user } = await renderOverlay({ sessions: LIST, decisions: [plan] })
    const field = document.querySelector<HTMLTextAreaElement>('.plan-panel textarea')!
    await user.type(field, 'rövidebben')
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(document.body)
    expect(field.value).toBe('rövidebben')
    expect(api.hide).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(api.hide).toHaveBeenCalledTimes(1)
  })
})

describe('a decision only the session can take', () => {
  it('says on the row and under the list that the decision did not get through, with the jump', async () => {
    const { api, user } = await renderOverlay({ sessions: [session(1, 'alpha', { status: 'waiting', untakenTool: 'mcp__mail__send', entrypoint: 'claude-vscode' })] })
    const marker = row('alpha').querySelector('.marker.tone-released')
    expect(marker?.textContent).toBe('◆')
    expect(marker?.getAttribute('title')).toContain('a Claude Code nem vette át, amit itt döntöttél')
    expect(row('alpha').querySelector('.summary')?.textContent).toBe('mcp__mail__send: a döntésed nem ment át, dönts a VS Code-ban')
    expect(document.querySelector('.decision')?.textContent).toContain('a Claude Code nem vette át, amit itt döntöttél (mcp__mail__send)')
    await user.click(screen.getByRole('button', { name: /Ugrás/ }))
    expect(api.focusSession).toHaveBeenCalledTimes(1)
  })

  it('selects on show, and moves to, what the app can decide before what only the session can', async () => {
    const older = { ...bashRequest(1, 'echo a'), promptOnly: true as const, createdAt: START - 600_000 }
    const untaken = session(3, 'gamma', { status: 'waiting', untakenTool: 'mcp__mail__send', waitingSince: START - 900_000 })
    const sessions = [session(1, 'alpha'), session(2, 'beta'), untaken]
    const { show, sendState } = await renderOverlay({ sessions, decisions: [older, bashRequest(2, 'echo b')] })
    await show()
    expect(selectedName()).toBe('beta')
    sendState({ sessions, decisions: [older] })
    await show()
    expect(selectedName()).toBe('gamma')
    sendState({ sessions: sessions.slice(0, 2), decisions: [older, { ...bashRequest(1, 'echo c'), id: 'request-c' }] })
    await show()
    expect(document.querySelector('.decision')?.textContent).toContain('echo c')
  })

  it('offers no allow for a tool only the prompt can allow, by key neither, but a deny and the jump', async () => {
    const request = { ...bashRequest(1, 'echo a'), toolName: 'mcp__mail__send', promptOnly: true as const }
    const { api, user, armKeys } = await renderOverlay({ sessions: [session(1, 'alpha', { entrypoint: 'claude-vscode' })], decisions: [request] })
    armKeys()
    expect(row('alpha').querySelector('.marker.tone-released')?.getAttribute('title')).toContain('Ezt a Claude Code csak')
    expect(document.querySelector('.decision-actions')?.textContent).toContain('Ezt a Claude Code csak a VS Code-ban engedi jóváhagyni.')
    expect(screen.queryByRole('button', { name: /Engedélyezés/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Ugrás/ })).toBeTruthy()
    await user.keyboard('as')
    expect(api.decide).not.toHaveBeenCalled()
    expect(document.querySelector('.rule-editor')).toBeNull()
    await user.keyboard('d{Enter}')
    expect(api.decide).toHaveBeenCalledExactlyOnceWith(request.id, { type: 'deny', message: '' })
  })
})

describe("an MCP server's link", () => {
  const LINK = linkRequest(2)
  const button = (label: string) => screen.getByRole('button', { name: new RegExp(`${label}$`) })

  it('opens on the first A, and is done on the first A after the overlay comes back', async () => {
    // Alpha has waited longer, so the show would select it without the opened link.
    const older = { ...bashRequest(1, 'echo a'), createdAt: START - 600_000 }
    const { api, user, show, armKeys, sendState } = await renderOverlay({ sessions: LIST, decisions: [LINK] })
    armKeys()
    expect(document.querySelector('.decision-link')?.textContent).toContain('approve.example.com')
    // A choice until it is opened, then a yes/no: only its "done" is left.
    expect(row('beta').querySelector('.marker.tone-choice')).not.toBeNull()
    await user.keyboard('a')
    expect(api.openLink).toHaveBeenCalledExactlyOnceWith(LINK.id)
    expect(api.decide).not.toHaveBeenCalled()
    await waitFor(() => { expect(row('beta').textContent).toContain('megnyitva') })
    expect(row('beta').querySelector('.marker.tone-waiting')).not.toBeNull()

    sendState({ sessions: LIST, decisions: [LINK, older] })
    await show()
    expect(selectedName()).toBe('beta')
    // Not armed yet: a key on its way must not say done.
    await user.keyboard('a')
    expect(api.decide).not.toHaveBeenCalled()
    armKeys()
    await user.keyboard('a')
    expect(api.decide).toHaveBeenCalledExactlyOnceWith(LINK.id, { type: 'allow' })
    expect(api.openLink).toHaveBeenCalledOnce()
  })

  it('does not take the second half of a double A for done', async () => {
    const { api, user, armKeys, settle } = await renderOverlay({ sessions: LIST, decisions: [LINK] })
    armKeys()
    await user.keyboard('a')
    await settle()
    await user.keyboard('a')
    expect(button('Kész')).toHaveProperty('disabled', true)
    expect(api.decide).not.toHaveBeenCalled()
  })

  it('prefers the opened link only on the first show, and not once it is gone', async () => {
    const older = { ...bashRequest(1, 'echo a'), createdAt: START - 600_000 }
    const { api, user, show, armKeys, sendState, settle } = await renderOverlay({ sessions: LIST, decisions: [LINK] })
    armKeys()
    await user.keyboard('a')
    await settle()
    sendState({ sessions: LIST, decisions: [LINK, older] })
    await show()
    expect(selectedName()).toBe('beta')
    await show()
    expect(selectedName()).toBe('alpha')

    // Its panel mounts again, so it arms again before the O.
    await user.keyboard('{ArrowDown}')
    armKeys()
    await user.keyboard('o')
    await settle()
    expect(api.openLink).toHaveBeenCalledTimes(2)
    sendState({ sessions: LIST, decisions: [older] })
    await show()
    expect(selectedName()).toBe('alpha')
  })

  it("shows a form open in the session's own prompt as a choice, with the jump", async () => {
    await renderOverlay({ sessions: [session(1, 'alpha', { status: 'waiting', waitingFor: 'input needed' })] })
    expect(row('alpha').querySelector('.marker.tone-choice')).not.toBeNull()
    expect(screen.getByRole('button', { name: /Ugrás/ })).toBeTruthy()
  })

  it('declines at once on D, opened or not', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST, decisions: [LINK] })
    armKeys()
    await user.keyboard('d')
    expect(api.decide).toHaveBeenCalledExactlyOnceWith(LINK.id, { type: 'deny', message: '' })
  })

  it('stays unopened and shows the reason when the browser did not open', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST, decisions: [LINK] })
    api.openLink.mockResolvedValueOnce({ ok: false, reason: 'nem nyílt meg' })
    armKeys()
    await user.keyboard('a')
    await screen.findByText('nem nyílt meg')
    expect(button('Megnyitás')).toBeTruthy()
    expect(row('beta').textContent).not.toContain('megnyitva')
  })
})

describe("an MCP server's form", () => {
  const FORM = formRequest(2)
  const setup = (): OverlaySetup => ({ sessions: LIST, decisions: [FORM] })
  const field = (label: string): HTMLElement => screen.getByLabelText(new RegExp(`^${label}`))
  /** Arms the panel: its own timer would redraw the buttons, here the next state does. */
  function arm({ armKeys, sendState }: RenderedOverlay): void {
    armKeys()
    sendState({ sessions: LIST, decisions: [FORM] })
  }
  const problems = (): string[] => [...document.querySelectorAll('.form-problem')].map((element) => element.textContent)

  it('is filled in by keys alone: Tab enters, Enter steps, and the last Enter sends', async () => {
    const overlay = await renderOverlay(setup())
    const { api, user } = overlay
    arm(overlay)
    expect(document.querySelector('.form-panel')?.textContent).toContain('Fill in the campaign.')
    expect(row('beta').querySelector('.marker.tone-choice')).not.toBeNull()
    await user.keyboard('{Tab}')
    expect(document.activeElement).toBe(field('Name'))
    // The panel's and the list's letters are text here.
    await user.keyboard('adj/{Enter}')
    expect(document.activeElement).toBe(field('Email'))
    await user.keyboard('{Enter}')
    expect(document.activeElement).toBe(field('Budget'))
    await user.selectOptions(field('Platform'), 'Meta')
    await user.click(field('Wed'))
    await user.click(field('Live'))
    expect(api.decide).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(api.decide).toHaveBeenCalledExactlyOnceWith(FORM.id, {
      type: 'fill',
      content: { name: 'adj/', budget: 1000, platform: 'meta', days: ['wed'], live: true },
    })
    expect(api.focusSession).not.toHaveBeenCalled()
  })

  it('shows every problem at the first try to send, goes to the first bad field, and follows the typing', async () => {
    const overlay = await renderOverlay(setup())
    const { api, user } = overlay
    arm(overlay)
    await user.keyboard('{Tab}ab')
    expect(problems()).toEqual([])
    await user.click(field('Budget'))
    await user.clear(field('Budget'))
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(problems()).toEqual(['Legalább 3 karakter kell.', 'Kötelező kitölteni.', 'Kötelező kitölteni.'])
    expect(document.activeElement).toBe(field('Name'))
    expect(field('Name').getAttribute('aria-invalid')).toBe('true')
    await user.keyboard('c')
    expect(problems()).toEqual(['Kötelező kitölteni.', 'Kötelező kitölteni.'])
    expect(api.decide).not.toHaveBeenCalled()
  })

  it('does not send before the panel is armed, nor on a held Enter', async () => {
    const overlay = await renderOverlay(setup())
    const { api, user } = overlay
    await user.type(field('Name'), 'Spring')
    await user.selectOptions(field('Platform'), 'Google')
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(api.decide).not.toHaveBeenCalled()
    arm(overlay)
    field('Live').focus()
    fireEvent.keyDown(field('Live'), { key: 'Enter', repeat: true })
    expect(api.decide).not.toHaveBeenCalled()
    fireEvent.keyDown(field('Live'), { key: 'Enter' })
    expect(api.decide).toHaveBeenCalledTimes(1)
  })

  it('leaves the fields on Esc and keeps the text there, on another row and over the next show', async () => {
    const older = { ...bashRequest(1, 'echo a'), createdAt: START - 600_000 }
    const { api, user, show, sendState } = await renderOverlay(setup())
    await user.keyboard('{Tab}Spring{Escape}')
    expect(document.activeElement).toBe(document.body)
    expect(api.hide).not.toHaveBeenCalled()
    await user.keyboard('{ArrowDown}')
    expect(document.querySelector('.form-panel')).toBeNull()
    await user.keyboard('{ArrowUp}')
    expect(field('Name')).toHaveProperty('value', 'Spring')

    // Alpha has waited longer, so the show would select it without the half-filled form.
    sendState({ sessions: LIST, decisions: [FORM, older] })
    await show()
    expect(selectedName()).toBe('beta')
    expect(field('Name')).toHaveProperty('value', 'Spring')
    await show()
    expect(selectedName()).toBe('alpha')
  })

  it('is declined by its button only: no letter throws the text away', async () => {
    const overlay = await renderOverlay(setup())
    const { api, user } = overlay
    arm(overlay)
    await user.keyboard('ad')
    expect(api.decide).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: /Elutasít/ }))
    expect(api.decide).toHaveBeenCalledExactlyOnceWith(FORM.id, { type: 'deny', message: '' })
  })

  it('is sent by Ctrl+Enter from the list too, which never jumps', async () => {
    const overlay = await renderOverlay(setup())
    const { api, user } = overlay
    arm(overlay)
    await user.type(field('Name'), 'Spring')
    await user.keyboard('{Escape}{Control>}{Enter}{/Control}')
    // The platform and the days are missing: the first of them gets the focus.
    expect(document.activeElement).toBe(field('Platform'))
    expect(api.decide).not.toHaveBeenCalled()
    await user.selectOptions(field('Platform'), 'Meta')
    await user.click(field('Wed'))
    await user.keyboard('{Escape}')
    fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true, repeat: true })
    expect(api.decide).not.toHaveBeenCalled()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(api.decide).toHaveBeenCalledTimes(1)
    expect(api.focusSession).not.toHaveBeenCalled()
  })

  it('takes Enter from the list back into a started form, and jumps from an untouched one', async () => {
    const overlay = await renderOverlay(setup())
    const { api, user } = overlay
    arm(overlay)
    await user.keyboard('{Enter}')
    expect(api.focusSession).toHaveBeenCalledTimes(1)
    await user.keyboard('{Tab}Spring{Escape}{Enter}')
    expect(document.activeElement).toBe(field('Name'))
    expect(field('Name')).toHaveProperty('value', 'Spring')
    expect(api.focusSession).toHaveBeenCalledTimes(1)
  })

  it("keeps the list's keys from acting on a check box and on a button of the form", async () => {
    const overlay = await renderOverlay(setup())
    const { api, user, settle } = overlay
    // The buttons take the focus only once armed.
    arm(overlay)
    await user.click(field('Live'))
    await user.keyboard(' ')
    screen.getByRole('button', { name: /Elutasít/ }).focus()
    await user.keyboard('{Delete}/')
    await settle()
    expect(field('Live')).toHaveProperty('checked', false)
    expect(peek()).toBeNull()
    expect(searchField()).toBeNull()
    expect(api.setExcluded).not.toHaveBeenCalled()
  })

  it('hands over to the session by the jump button', async () => {
    const { api, user } = await renderOverlay(setup())
    await user.click(screen.getByRole('button', { name: /Ugrás/ }))
    expect(api.focusSession.mock.calls).toEqual([[sessionId(2)]])
  })
})

describe('the selection after a decision', () => {
  /** The request of gamma that arrives while beta is selected and pulls the selection. */
  const pulling = { ...bashRequest(3, 'pnpm test'), id: 'req-pull' }
  const waiting = (n: number, name: string) => session(n, name, { status: 'waiting' })

  /** The overlay with beta selected, then gamma's request arriving: the selection is pulled to gamma. */
  async function pulled(more: PendingDecisionView[] = []): Promise<RenderedOverlay> {
    const overlay = await renderOverlay({ sessions: LIST })
    await overlay.user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('beta')
    vi.setSystemTime(Date.now() + ACTIVE_COOLDOWN_MS)
    overlay.sendState({ sessions: [LIST[0]!, LIST[1]!, waiting(3, 'gamma')], decisions: [pulling, ...more] })
    expect(selectedName()).toBe('gamma')
    overlay.armKeys()
    return overlay
  }

  /** Allows the selected request on A and lets the step after it land. */
  async function allow(overlay: RenderedOverlay): Promise<void> {
    await overlay.user.keyboard('a')
    await overlay.settle()
  }

  it('leaves the selection while the user is doing something, and moves it once they stop', async () => {
    const overlay = await renderOverlay({ sessions: LIST })
    await overlay.user.keyboard('{ArrowDown}')
    const state = { sessions: [LIST[0]!, LIST[1]!, waiting(3, 'gamma')], decisions: [pulling] }
    overlay.sendState(state)
    expect(selectedName()).toBe('beta')
    vi.setSystemTime(Date.now() + ACTIVE_COOLDOWN_MS - 1)
    fireEvent.pointerMove(document.body)
    vi.setSystemTime(Date.now() + ACTIVE_COOLDOWN_MS - 1)
    overlay.sendState({ ...state, decisions: [pulling] })
    expect(selectedName()).toBe('beta')
    vi.setSystemTime(Date.now() + 1)
    overlay.sendState({ ...state, decisions: [pulling] })
    expect(selectedName()).toBe('gamma')
  })

  it.each([
    ['at once when nothing was done since the decision', false, 'alpha'],
    ['only later when the mouse moved since the decision', true, 'beta'],
  ])('moves the selection to the next new request %s', async (_name, moved, name) => {
    const overlay = await pulled()
    await allow(overlay)
    expect(selectedName()).toBe('beta')
    if (moved) fireEvent.pointerMove(document.body)
    overlay.sendState({ sessions: [waiting(1, 'alpha'), LIST[1]!, LIST[2]!], decisions: [{ ...bashRequest(1, 'pnpm lint'), id: 'req-next' }] })
    expect(selectedName()).toBe(name)
  })

  it('keeps waiting when the user did something while the step after the decision was on its way', async () => {
    const overlay = await pulled()
    overlay.api.settings.mockImplementationOnce(() => {
      vi.setSystemTime(Date.now() + 1)
      fireEvent.pointerMove(document.body)
      return Promise.resolve({ hideAfterLastDecision: true })
    })
    await allow(overlay)
    overlay.sendState({ sessions: [waiting(1, 'alpha'), LIST[1]!, LIST[2]!], decisions: [{ ...bashRequest(1, 'pnpm lint'), id: 'req-next' }] })
    expect(selectedName()).toBe('beta')
  })

  it('leaves the selection while the peek is open, however long, and moves it after', async () => {
    const overlay = await renderOverlay({ sessions: LIST })
    await overlay.user.keyboard('{ArrowDown} ')
    vi.setSystemTime(Date.now() + 10 * ACTIVE_COOLDOWN_MS)
    overlay.sendState({ sessions: [LIST[0]!, LIST[1]!, waiting(3, 'gamma')], decisions: [pulling] })
    await overlay.user.keyboard('{Escape}')
    expect(selectedName()).toBe('beta')
    vi.setSystemTime(Date.now() + ACTIVE_COOLDOWN_MS)
    overlay.sendState({ sessions: [LIST[0]!, LIST[1]!, waiting(3, 'gamma')], decisions: [pulling] })
    expect(selectedName()).toBe('gamma')
  })

  it.each([
    [PULL_GRACE_MS - 1, 2, 'beta'],
    [PULL_GRACE_MS, 3, 'gamma'],
  ])('jumps on an Enter %i ms after the pull to the row meant', async (after, n, name) => {
    const overlay = await renderOverlay({ sessions: LIST })
    await overlay.user.keyboard('{ArrowDown}')
    vi.setSystemTime(Date.now() + ACTIVE_COOLDOWN_MS)
    overlay.sendState({ sessions: [LIST[0]!, LIST[1]!, waiting(3, 'gamma')], decisions: [pulling] })
    expect(selectedName()).toBe('gamma')
    vi.setSystemTime(Date.now() + after)
    await overlay.user.keyboard('{Enter}')
    expect(overlay.api.focusSession.mock.calls).toEqual([[sessionId(n)]])
    expect(selectedName()).toBe(name)
  })

  it.each([
    [PULL_GRACE_MS - 1, []],
    [PULL_GRACE_MS, [[sessionId(3), true]]],
  ])('lets N act %i ms after the pull only once the time of the row before is over', async (after, calls) => {
    const overlay = await renderOverlay({ sessions: LIST })
    await overlay.user.keyboard('{ArrowDown}')
    vi.setSystemTime(Date.now() + ACTIVE_COOLDOWN_MS)
    overlay.sendState({ sessions: [LIST[0]!, LIST[1]!, waiting(3, 'gamma')], decisions: [pulling] })
    vi.setSystemTime(Date.now() + after)
    await overlay.user.keyboard('n')
    expect(overlay.api.setMuted.mock.calls).toEqual(calls)
  })

  it('does not move the selection later for a request that came while hidden with the peek left open', async () => {
    const overlay = await renderOverlay({ sessions: LIST })
    await overlay.user.keyboard('{ArrowDown} ')
    const state = { sessions: [LIST[0]!, LIST[1]!, waiting(3, 'gamma')], decisions: [pulling] }
    overlay.sendState(state)
    // The show picks the request's row; the user steps off it.
    await overlay.show()
    await overlay.user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('alpha')
    vi.setSystemTime(Date.now() + ACTIVE_COOLDOWN_MS)
    overlay.sendState({ ...state, decisions: [pulling] })
    expect(selectedName()).toBe('alpha')
  })

  it('excludes the row before the pull too, right after it', async () => {
    const overlay = await renderOverlay({ sessions: LIST })
    await overlay.user.keyboard('{ArrowDown}')
    vi.setSystemTime(Date.now() + ACTIVE_COOLDOWN_MS)
    overlay.sendState({ sessions: [LIST[0]!, LIST[1]!, waiting(3, 'gamma')], decisions: [pulling] })
    await overlay.user.keyboard('{Delete}')
    expect(overlay.api.setExcluded.mock.calls).toEqual([[sessionId(2), true]])
  })

  it('goes back to the row a request pulled the selection from, once its request is decided', async () => {
    const overlay = await pulled()
    await allow(overlay)
    expect(overlay.api.decide.mock.calls).toEqual([[pulling.id, { type: 'allow' }]])
    expect(selectedName()).toBe('beta')
    expect(overlay.api.hide).not.toHaveBeenCalled()
  })

  it('does not go back when the user moved the selection himself meanwhile', async () => {
    const overlay = await pulled()
    await overlay.user.keyboard('{ArrowDown}{ArrowUp}')
    expect(selectedName()).toBe('gamma')
    // The panel mounted again with the selection: its letters arm again.
    overlay.armKeys()
    await allow(overlay)
    expect(overlay.api.hide).toHaveBeenCalledTimes(1)
  })

  it('moves to another waiting request instead', async () => {
    const overlay = await pulled()
    // It arrives after the pull, so the selection stays on gamma, which holds a request.
    overlay.sendState({ sessions: [waiting(1, 'alpha'), LIST[1]!, waiting(3, 'gamma')], decisions: [pulling, bashRequest(1, 'pnpm lint')] })
    expect(selectedName()).toBe('gamma')
    await allow(overlay)
    expect(selectedName()).toBe('alpha')
  })

  it('does not go back when the remembered row is gone', async () => {
    const overlay = await pulled()
    overlay.sendState({ sessions: [LIST[0]!, waiting(3, 'gamma')], decisions: [pulling] })
    await allow(overlay)
    expect(overlay.api.hide).toHaveBeenCalledTimes(1)
  })

  it('stays while the decided session has another request to decide, and goes back after that one', async () => {
    const sibling = { ...bashRequest(3, 'pnpm build'), id: 'req-sibling' }
    const overlay = await pulled([sibling])
    await allow(overlay)
    expect(selectedName()).toBe('gamma')
    overlay.sendState({ sessions: [LIST[0]!, LIST[1]!, waiting(3, 'gamma')], decisions: [sibling] })
    overlay.armKeys()
    await allow(overlay)
    expect(overlay.api.decide.mock.calls.map(([id]) => id)).toEqual([pulling.id, sibling.id])
    expect(selectedName()).toBe('beta')
  })

  it('does not go back after the overlay appeared again', async () => {
    const overlay = await pulled()
    await overlay.show()
    expect(selectedName()).toBe('gamma')
    overlay.armKeys()
    await allow(overlay)
    expect(overlay.api.hide).toHaveBeenCalledTimes(1)
  })

  describe('after the last decision', () => {
    const request = bashRequest(1, 'pnpm test')
    const finished = session(2, 'beta', { stoppedAt: Date.parse('2026-11-21T09:59:00.000Z') })

    it('hides with the setting on', async () => {
      const overlay = await renderOverlay({ sessions: [waiting(1, 'alpha'), finished], decisions: [request] })
      overlay.armKeys()
      await allow(overlay)
      expect(overlay.api.hide).toHaveBeenCalledTimes(1)
    })

    it('moves to the first green ✓ with the setting off', async () => {
      const overlay = await renderOverlay({
        sessions: [waiting(1, 'alpha'), session(3, 'gamma'), finished],
        decisions: [request],
      })
      overlay.api.settings.mockResolvedValue({ hideAfterLastDecision: false })
      expect(selectedName()).toBe('alpha')
      overlay.armKeys()
      await allow(overlay)
      expect(selectedName()).toBe('beta')
      expect(overlay.api.hide).not.toHaveBeenCalled()
    })

    it('stays on the decided row with the setting off and no green ✓', async () => {
      const overlay = await renderOverlay({ sessions: [waiting(1, 'alpha'), session(3, 'gamma')], decisions: [request] })
      overlay.api.settings.mockResolvedValue({ hideAfterLastDecision: false })
      overlay.armKeys()
      await allow(overlay)
      expect(selectedName()).toBe('alpha')
      expect(overlay.api.hide).not.toHaveBeenCalled()
    })
  })
})

describe('the language', () => {
  it('draws the list and the decision panel in English', async () => {
    useBuiltInLanguage('en')
    const { user } = await renderOverlay({ sessions: [session(1, 'alpha')], decisions: [bashRequest(1, 'pnpm test')] })
    expect(document.querySelector('.decision-kind')?.textContent).toBe('Asks for permission')
    expect(screen.getByRole('button', { name: /Allow/ })).not.toBeNull()
    expect(document.querySelector('.status-checks')?.textContent).toContain('list updated: ')
    await user.keyboard('/')
    expect(searchField()?.getAttribute('placeholder')).toBe('Search sessions…')
  })
})

describe("the main agent's model and effort", () => {
  const OPUS = { model: 'claude-opus-5-5', effort: 'medium' }

  it('follows the source in the status bar, and only the source without a model', async () => {
    const { user } = await renderOverlay({
      sessions: [session(1, 'alpha', { entrypoint: 'claude-vscode', activity: OPUS }), session(2, 'beta', { entrypoint: 'cli' })],
    })
    const statusSource = (): string => document.querySelector('.status-session .source')?.textContent ?? ''
    expect(statusSource()).toBe('VS Code· Opus 5.5 · medium')
    await user.keyboard('{ArrowDown}')
    expect(statusSource()).toBe('CLI')
  })

  it('follows the source on the panel and in the tag of a row whose source stands out', async () => {
    await renderOverlay({
      sessions: [session(1, 'alpha', { entrypoint: 'sdk-cli', status: 'waiting', activity: OPUS })],
      decisions: [bashRequest(1, 'pnpm test')],
    })
    expect(row('alpha').querySelector('.source-tag')?.textContent).toBe('claude -p · Opus 5.5 · medium')
    expect(document.querySelector('.decision-source .source')?.textContent).toBe('claude -p· Opus 5.5 · medium')
  })
})

describe('the state and the showing', () => {
  it('keeps the selection on its session when a live state from the daemon reorders the list', async () => {
    const { user, sendState } = await renderOverlay({ sessions: LIST })
    await user.keyboard('{ArrowDown}')
    expect(selectedName()).toBe('beta')

    const finished = session(3, 'gamma', { stoppedAt: Date.parse('2026-11-21T09:59:00.000Z') })
    sendState({ sessions: [LIST[0]!, LIST[1]!, finished], decisions: [] })
    expect(rowNames()).toEqual(['gamma', 'alpha', 'beta'])
    expect(selectedName()).toBe('beta')
  })

  it('closes the search, the peek and the excluded group when the overlay appears again', async () => {
    const { user, show, settle } = await renderOverlay({ sessions: LIST, excluded: [sessionId(3)] })
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(header()?.textContent).toContain('▾')
    await user.keyboard('/')
    expect(searchField()).not.toBeNull()

    await show()
    expect(searchField()).toBeNull()
    expect(header()?.textContent).toContain('▸')

    await user.keyboard(' ')
    await settle()
    expect(peek()).not.toBeNull()
    await show()
    expect(peek()).toBeNull()
    expect(rowNames()).toEqual(['alpha', 'beta'])
  })
})

describe('PageUp and PageDown on the decision panel', () => {
  /** Gives an element a height and a longer content: happy-dom lays nothing out. */
  function overflow(selector: string, clientHeight: number, scrollHeight: number): Element {
    const box = document.querySelector(selector)
    if (box === null) throw new Error(`no ${selector}`)
    Object.defineProperties(box, { clientHeight: { value: clientHeight }, scrollHeight: { value: scrollHeight } })
    return box
  }

  it('scroll the part with the most hidden, from the list, and leave the selection', async () => {
    const { user } = await renderOverlay({ sessions: [session(1, 'alpha'), session(2, 'beta')], decisions: [bashRequest(1, 'echo a')] })
    const panel = overflow('.decision', 300, 310)
    const command = overflow('.decision-scroll', 100, 1000)
    await user.keyboard('{PageDown}')
    expect(command.scrollTop).toBeGreaterThan(0)
    expect(panel.scrollTop).toBe(0)
    expect(selectedName()).toBe('alpha')
    await user.keyboard('{Control>}{PageUp}{/Control}')
    expect(command.scrollTop).toBeGreaterThan(0)
    await user.keyboard('{PageUp}')
    expect(command.scrollTop).toBe(0)
  })

  it('leave a text field its keys', async () => {
    const { user, armKeys } = await renderOverlay({ sessions: [session(1, 'alpha')], decisions: [bashRequest(1, 'echo a')] })
    const command = overflow('.decision-scroll', 100, 1000)
    armKeys()
    await user.keyboard('d')
    expect(document.activeElement?.tagName).toBe('INPUT')
    await user.keyboard('{PageDown}')
    expect(command.scrollTop).toBe(0)
  })
})

describe('the question form', () => {
  const branch: AskQuestion = {
    question: 'Melyik ágon dolgozzunk?',
    header: 'Ág',
    multiSelect: false,
    options: [{ label: 'main', description: 'A fő ág' }, { label: 'fejlesztés' }, { label: 'kísérlet' }],
  }
  const tests: AskQuestion = {
    question: 'Mely teszteket futtassuk?',
    header: 'Tesztek',
    multiSelect: true,
    options: [{ label: 'egység' }, { label: 'komponens' }, { label: 'végpontok' }],
  }
  const name: AskQuestion = { question: 'Mi legyen a neve?', multiSelect: false, options: [{ label: 'alfa' }, { label: 'béta' }] }
  const request = questionRequest(1, [branch, tests, name])
  const setup = (): OverlaySetup => ({ sessions: [session(1, 'alpha'), session(2, 'beta')], decisions: [request] })

  function optionBox(): HTMLElement {
    const box = document.querySelector<HTMLElement>('.question-options')
    if (box === null) throw new Error('no option box')
    return box
  }
  function otherField(): HTMLInputElement {
    const field = document.querySelector<HTMLInputElement>('input.other')
    if (field === null) throw new Error('no free text field')
    return field
  }
  const shownQuestion = (): string | null | undefined => document.querySelector('.question-text')?.textContent
  const cursorLabel = (): string | null | undefined => document.querySelector('.option.cursor .option-label')?.textContent
  /** The checked options' labels of the shown question, with their number ("2. fejlesztés"). */
  const checked = (): string[] =>
    [...document.querySelectorAll('.option[aria-checked="true"] .option-label')].map((label) => label.textContent)
  /** The tabs' texts: the mark (✓ answered, ○ not yet) and the label. */
  const tabTexts = (): string[] => screen.getAllByRole('tab').map((tab) => tab.textContent)
  const activeTab = (): string | null | undefined => document.querySelector('.question-tab.active')?.textContent

  it('labels the tabs by header, else by number, and enters the form on Tab, onto the first option', async () => {
    const { user } = await renderOverlay(setup())
    expect(tabTexts()).toEqual(['○ Ág', '○ Tesztek', '○ 3. kérdés'])
    expect(shownQuestion()).toBe(branch.question)
    // Only the open question shows.
    expect(screen.queryByText(tests.question)).toBeNull()

    await user.keyboard('{Tab}')
    expect(document.activeElement).toBe(optionBox())
    expect(cursorLabel()).toBe('1. main')
  })

  it('scrolls to the option under the cursor, and starts another question at its top', async () => {
    const { user } = await renderOverlay(setup())
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    onTestFinished(() => {
      scrolled.mockRestore()
    })
    const last = (): string | null | undefined => (scrolled.mock.contexts.at(-1) as Element | undefined)?.textContent
    await user.keyboard('{Tab}')
    expect(last()).toContain('main')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(last()).toContain('kísérlet')

    const list = document.querySelector('.question-list')
    if (list === null) throw new Error('no question list')
    list.scrollTop = 50
    await user.keyboard('{ArrowRight}')
    expect(shownQuestion()).toBe(tests.question)
    expect(list.scrollTop).toBe(0)
    expect(last()).toContain('egység')
  })

  it('steps the options with the arrows without moving the list, and a single-choice pick moves on', async () => {
    const { api, user } = await renderOverlay(setup())
    expect(selectedName()).toBe('alpha')
    await user.keyboard('{Tab}{ArrowDown}{ArrowDown}{ArrowUp}')
    expect(cursorLabel()).toBe('2. fejlesztés')
    expect(selectedName()).toBe('alpha')

    await user.keyboard('{Enter}')
    expect(tabTexts()[0]).toBe('✓ Ág')
    expect(shownQuestion()).toBe(tests.question)
    expect(activeTab()).toBe('○ Tesztek')
    expect(document.activeElement).toBe(optionBox())
    expect(api.focusSession).not.toHaveBeenCalled()
  })

  it('picks by digit, toggles a multiple-choice question with Space, and moves on from it on Enter', async () => {
    const { user } = await renderOverlay(setup())
    await user.keyboard('{Tab}3')
    expect(tabTexts()[0]).toBe('✓ Ág')
    expect(shownQuestion()).toBe(tests.question)

    await user.keyboard(' {ArrowDown}{ArrowDown} ')
    expect(checked()).toEqual(['1. egység', '3. végpontok'])
    await user.keyboard(' ')
    expect(checked()).toEqual(['1. egység'])
    expect(shownQuestion()).toBe(tests.question)

    await user.keyboard('3{Enter}')
    expect(tabTexts()[1]).toBe('✓ Tesztek')
    expect(shownQuestion()).toBe(name.question)
  })

  it('goes back with ← to an answered question, changes its answer, and → opens the next one', async () => {
    const { user } = await renderOverlay(setup())
    await user.keyboard('{Tab}1')
    expect(shownQuestion()).toBe(tests.question)

    await user.keyboard('{ArrowLeft}')
    expect(shownQuestion()).toBe(branch.question)
    expect(checked()).toEqual(['1. main'])
    // The cursor starts on the chosen option.
    expect(cursorLabel()).toBe('1. main')
    await user.keyboard('{ArrowDown}{ArrowDown} ')
    // The next unanswered one opens.
    expect(shownQuestion()).toBe(tests.question)
    await user.keyboard('{ArrowLeft}')
    expect(checked()).toEqual(['3. kísérlet'])

    await user.keyboard('{ArrowRight}{ArrowRight}')
    expect(shownQuestion()).toBe(name.question)
    await user.keyboard('{ArrowRight}')
    expect(shownQuestion()).toBe(name.question)
  })

  it('puts the cursor into the free text field with ↓, keeps the side arrows there, and moves on on Enter', async () => {
    const { user } = await renderOverlay(setup())
    await user.keyboard('{Tab}{ArrowRight}{ArrowRight}')
    expect(shownQuestion()).toBe(name.question)

    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(document.activeElement).toBe(otherField())
    await user.keyboard('gamm{ArrowLeft}a1 ')
    expect(otherField().value).toBe('gama1 m')
    expect(shownQuestion()).toBe(name.question)

    await user.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(optionBox())
    expect(cursorLabel()).toBe('2. béta')
    await user.keyboard('{ArrowDown}{Enter}')
    expect(tabTexts()[2]).toBe('✓ 3. kérdés')
    // The first unanswered question after the last one, around the end.
    expect(shownQuestion()).toBe(branch.question)
  })

  it('sends the exact answers on the Enter that answers the last open question, not before', async () => {
    const { api, user } = await renderOverlay(setup())
    await user.keyboard('{Tab}2')
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(api.decide).not.toHaveBeenCalled()

    // Enter on the multiple choice moves on while a question is still open: no send yet.
    await user.keyboard('31{Enter}')
    expect(api.decide).not.toHaveBeenCalled()
    await user.keyboard('{ArrowDown}{ArrowDown}gamma{Enter}')
    expect(api.decide.mock.calls).toEqual([
      [
        request.id,
        {
          type: 'answer',
          answers: {
            [branch.question]: 'fejlesztés',
            [tests.question]: 'egység, végpontok',
            [name.question]: 'gamma',
          },
        },
      ],
    ])
  })

  it('sends nothing on a digit or Space that completes the answers: then Enter or Ctrl+Enter sends', async () => {
    const { api, user } = await renderOverlay(setup())
    // Digits answer all three; the last digit completes the form but does not send.
    await user.keyboard('{Tab}2')
    await user.keyboard('1{Enter}1')
    expect(tabTexts()).toEqual(['✓ Ág', '✓ Tesztek', '✓ 3. kérdés'])
    expect(api.decide).not.toHaveBeenCalled()

    // Going back to change an answer with a digit does not send either.
    await user.keyboard('{ArrowLeft}{ArrowLeft}3')
    expect(api.decide).not.toHaveBeenCalled()

    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(api.decide.mock.calls).toEqual([
      [request.id, { type: 'answer', answers: { [branch.question]: 'kísérlet', [tests.question]: 'egység', [name.question]: 'alfa' } }],
    ])
  })

  it('answers one question only on a held Enter', async () => {
    const { user } = await renderOverlay(setup())
    await user.keyboard('{Tab}')
    fireEvent.keyDown(optionBox(), { key: 'Enter' })
    fireEvent.keyDown(optionBox(), { key: 'Enter', repeat: true })
    fireEvent.keyDown(optionBox(), { key: 'Enter', repeat: true })
    expect(tabTexts()).toEqual(['✓ Ág', '○ Tesztek', '○ 3. kérdés'])
    expect(shownQuestion()).toBe(tests.question)
    expect(checked()).toEqual([])
  })

  it('goes back to the list on Esc with the answers kept, and the list keys work again', async () => {
    const { api, user } = await renderOverlay(setup())
    await user.keyboard('{Tab}2')
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(document.body)
    expect(api.hide).not.toHaveBeenCalled()
    expect(tabTexts()[0]).toBe('✓ Ág')

    await user.keyboard('{Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)]])

    // Back in, the form is where it was left.
    await user.keyboard('{Tab}')
    expect(shownQuestion()).toBe(tests.question)
  })

  it('keeps the answers, the free text and the shown question on another row and through the peek', async () => {
    const { api, user, settle } = await renderOverlay(setup())
    await user.keyboard('{Tab}2')
    expect(shownQuestion()).toBe(tests.question)
    await user.keyboard('1{Enter}')
    await user.type(otherField(), 'gamma')
    await user.keyboard('{Escape}{ArrowDown}')
    expect(document.querySelector('.question-form')).toBeNull()
    await user.keyboard('{ArrowUp}')
    expect(shownQuestion()).toBe(name.question)
    expect(otherField().value).toBe('gamma')
    expect(tabTexts()).toEqual(['✓ Ág', '✓ Tesztek', '✓ 3. kérdés'])
    await user.keyboard(' ')
    await settle()
    expect(peek()).not.toBeNull()
    await user.keyboard(' ')
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(api.decide).toHaveBeenCalledExactlyOnceWith(request.id, {
      type: 'answer',
      answers: { [branch.question]: 'fejlesztés', [tests.question]: 'egység', [name.question]: 'gamma' },
    })
  })

  it('sends by Ctrl+Enter from the list after a click, and goes to the question while an answer is missing', async () => {
    const one = questionRequest(1, [name])
    const { api, user, show, armKeys } = await renderOverlay({ sessions: [session(1, 'alpha')], decisions: [one] })
    armKeys()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(document.activeElement).toBe(optionBox())
    await user.keyboard('{Escape}')
    await user.click(screen.getByText('béta'))
    expect(document.activeElement).toBe(document.body)
    // Right after a show the form may be another one than the user means.
    await show()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(api.decide).not.toHaveBeenCalled()
    armKeys()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(api.decide).toHaveBeenCalledExactlyOnceWith(one.id, { type: 'answer', answers: { 'Mi legyen a neve?': 'béta' } })
    expect(api.focusSession).not.toHaveBeenCalled()
  })

  it('takes the focus out of the form when the overlay appears again, so the first keys are the list keys', async () => {
    const { api, user, show } = await renderOverlay(setup())
    await user.keyboard('{Tab}')
    expect(document.activeElement).toBe(optionBox())

    await show()
    expect(document.activeElement).toBe(document.body)
    await user.keyboard('{Enter}')
    expect(api.focusSession.mock.calls).toEqual([[sessionId(1)]])
    expect(tabTexts()[0]).toBe('○ Ág')
  })

  it("keeps the list's keys from acting while the focus is in the form", async () => {
    const { api, user, settle } = await renderOverlay(setup())
    await user.keyboard('{Tab}')
    // Enter and Space pick in the form; on the list they would jump and peek.
    await user.keyboard('{Enter}{Delete}{Backspace}/ {Control>}k{/Control}')
    await settle()
    expect(api.focusSession).not.toHaveBeenCalled()
    expect(api.setExcluded).not.toHaveBeenCalled()
    expect(api.clearFinish).not.toHaveBeenCalled()
    expect(api.conversation).not.toHaveBeenCalled()
    expect(api.hide).not.toHaveBeenCalled()
    expect(searchField()).toBeNull()
    expect(rowNames()).toEqual(['alpha', 'beta'])
    expect(selectedName()).toBe('alpha')
  })

  it('still answers and sends by mouse, without taking the focus from the list', async () => {
    const { api, user } = await renderOverlay(setup())
    await user.click(screen.getByText('kísérlet'))
    expect(document.activeElement).toBe(document.body)
    expect(shownQuestion()).toBe(tests.question)
    await user.click(screen.getByText('komponens'))
    await user.click(screen.getByRole('tab', { name: /3\. kérdés/ }))
    await user.click(otherField())
    await user.keyboard('delta')

    await user.click(screen.getByRole('button', { name: /Válasz elküldése/ }))
    expect(api.decide.mock.calls).toEqual([
      [
        request.id,
        {
          type: 'answer',
          answers: { [branch.question]: 'kísérlet', [tests.question]: 'komponens', [name.question]: 'delta' },
        },
      ],
    ])
  })
})

describe('the auto-accept hold (Shift+A)', () => {
  const request = bashRequest(1, 'pnpm test')

  /**
   * Fakes the timers too, so the 3 s hold need not be waited out; `Date` stays at the time the
   * overlay had. Only after the render: the kit's own `settle` runs on real timers.
   */
  function fakeClock(): void {
    const now = Date.now()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(now)
  }

  function advance(ms: number): void {
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  }

  /** Lets the IPC reply of a completed hold land, without timers. */
  async function flush(): Promise<void> {
    for (let round = 0; round < 3; round += 1) await act(() => Promise.resolve())
  }

  const down = (repeat = false): void => {
    fireEvent.keyDown(document.body, { key: 'A', shiftKey: true, repeat })
  }
  const up = (key = 'A'): void => {
    fireEvent.keyUp(document.body, { key, shiftKey: key !== 'Shift' })
  }

  const summaryOf = (name: string): string => row(name).querySelector('.summary')?.textContent ?? ''
  const tagOf = (name: string): string | undefined => row(name).querySelector('.auto-tag')?.textContent ?? undefined

  it('turns the selected session on after 3 s, with the seconds counting down, and the row gets its tag', async () => {
    const { api } = await renderOverlay({ sessions: LIST })
    fakeClock()
    down()
    expect(summaryOf('alpha')).toBe('Automatikus engedélyezés bekapcsolása: még 3 mp, tartsd lenyomva')
    advance(1_200)
    expect(summaryOf('alpha')).toContain('még 2 mp')
    advance(1_799)
    expect(api.setAutoAccept).not.toHaveBeenCalled()
    advance(1)
    expect(api.setAutoAccept.mock.calls).toEqual([[sessionId(1), true]])

    await flush()
    expect(hasAutoTag('alpha')).toBe(true)
    expect(tagOf('alpha')).toBe('auto 0')
    expect(hasAutoTag('beta')).toBe(false)
    expect(tagOf('beta')).toBeUndefined()
    expect(summaryOf('alpha')).not.toContain('Automatikus')
  })

  it('turns a session in the mode off at once, without a hold or a countdown, and a held key does nothing more', async () => {
    const { api } = await renderOverlay({ sessions: LIST, autoAccept: [{ sessionId: sessionId(1), allowed: 2 }] })
    expect(hasAutoTag('alpha')).toBe(true)
    expect(tagOf('alpha')).toBe('auto 2')
    fakeClock()
    down()
    expect(api.setAutoAccept.mock.calls).toEqual([[sessionId(1), false]])
    expect(summaryOf('alpha')).not.toContain('Automatikus')
    await flush()
    expect(hasAutoTag('alpha')).toBe(false)
    // Still held: the repeats neither turn it off again nor start the hold that would turn it on.
    for (let step = 0; step < 8; step += 1) {
      advance(500)
      down(true)
    }
    expect(summaryOf('alpha')).not.toContain('Automatikus')
    expect(api.setAutoAccept.mock.calls).toEqual([[sessionId(1), false]])
  })

  it('needs the full hold again to turn it back on after an off', async () => {
    const { api } = await renderOverlay({ sessions: LIST, autoAccept: [{ sessionId: sessionId(1), allowed: 2 }] })
    fakeClock()
    down()
    up()
    await flush()
    down()
    advance(2_999)
    expect(api.setAutoAccept.mock.calls).toEqual([[sessionId(1), false]])
    advance(1)
    expect(api.setAutoAccept.mock.calls).toEqual([
      [sessionId(1), false],
      [sessionId(1), true],
    ])
  })

  it('never decides the selected request when it turns the mode off', async () => {
    const { api, armKeys } = await renderOverlay({
      sessions: [session(1, 'alpha')],
      decisions: [request],
      autoAccept: [{ sessionId: sessionId(1), allowed: 0 }],
    })
    armKeys()
    down()
    expect(api.setAutoAccept.mock.calls).toEqual([[sessionId(1), false]])
    expect(api.decide).not.toHaveBeenCalled()
  })

  it('does nothing when the A, the Shift or the window is let go early', async () => {
    const { api } = await renderOverlay({ sessions: LIST })
    fakeClock()
    const releases = [
      () => {
        up('A')
      },
      () => {
        up('Shift')
      },
      () => {
        fireEvent.blur(window)
      },
    ]
    for (const release of releases) {
      down()
      advance(2_000)
      release()
      expect(summaryOf('alpha')).not.toContain('Automatikus')
      advance(5_000)
    }
    expect(api.setAutoAccept).not.toHaveBeenCalled()
  })

  it('counts from the first keydown: the auto-repeat of the held key does not restart it', async () => {
    const { api } = await renderOverlay({ sessions: LIST })
    fakeClock()
    down()
    for (let step = 0; step < 5; step += 1) {
      advance(500)
      down(true)
    }
    expect(api.setAutoAccept).not.toHaveBeenCalled()
    advance(500)
    expect(api.setAutoAccept.mock.calls).toEqual([[sessionId(1), true]])
  })

  it('ends when the selection leaves the row', async () => {
    const { api } = await renderOverlay({ sessions: LIST })
    fakeClock()
    down()
    fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    advance(3_000)
    expect(api.setAutoAccept).not.toHaveBeenCalled()
  })

  it('does not start in a text field or with Ctrl or Alt', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('/')
    expect(searchField()).not.toBeNull()
    fakeClock()
    fireEvent.keyDown(searchField()!, { key: 'A', shiftKey: true })
    advance(3_000)
    fireEvent.keyDown(document.body, { key: 'A', shiftKey: true, ctrlKey: true })
    advance(3_000)
    fireEvent.keyDown(document.body, { key: 'A', shiftKey: true, altKey: true })
    advance(3_000)
    expect(api.setAutoAccept).not.toHaveBeenCalled()
  })

  it('never allows the selected request, held or not, while a plain a still does', async () => {
    const { api, armKeys } = await renderOverlay({ sessions: [session(1, 'alpha')], decisions: [request] })
    armKeys()
    fakeClock()
    down()
    for (let step = 0; step < 6; step += 1) {
      advance(500)
      down(true)
    }
    up()
    expect(api.setAutoAccept.mock.calls).toEqual([[sessionId(1), true]])
    expect(api.decide).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'a' })
    expect(api.decide.mock.calls).toEqual([[request.id, { type: 'allow' }]])
  })

  it('shows a count the main process pushes while the overlay is up', async () => {
    const { pushAutoAccept } = await renderOverlay({ sessions: LIST, autoAccept: [{ sessionId: sessionId(2), allowed: 0 }] })
    expect(tagOf('beta')).toBe('auto 0')
    pushAutoAccept([{ sessionId: sessionId(2), allowed: 3 }])
    await flush()
    expect(tagOf('beta')).toBe('auto 3')
    pushAutoAccept([])
    await flush()
    expect(tagOf('beta')).toBeUndefined()
  })

  it('starts the hold on a row with app rule allows only, as on any row not in the mode', async () => {
    const { api } = await renderOverlay({ sessions: LIST, autoAccept: [{ sessionId: sessionId(1), ruleAllowed: 2, lastRule: 'Bash(pnpm lint *)' }] })
    fakeClock()
    down()
    expect(summaryOf('alpha')).toBe('Automatikus engedélyezés bekapcsolása: még 3 mp, tartsd lenyomva')
    expect(api.setAutoAccept).not.toHaveBeenCalled()
    advance(3_000)
    expect(api.setAutoAccept.mock.calls).toEqual([[sessionId(1), true]])
    await flush()
    expect(hasAutoTag('alpha')).toBe(true)
    expect(tagOf('alpha')).toBe('auto 0')
  })
})

describe('the app rule tag', () => {
  // Invented app rules.
  const LINT = 'Bash(pnpm lint *)'
  const STATUS = 'Bash(git status *)'

  const ruleTagOf = (name: string): HTMLElement | null => row(name).querySelector('.rule-tag')

  it('shows the count since the last own prompt, with the last rule in its tooltip, on a row that stays uncoloured', async () => {
    await renderOverlay({ sessions: LIST, autoAccept: [{ sessionId: sessionId(1), ruleAllowed: 2, lastRule: STATUS }] })
    expect(ruleTagOf('alpha')?.textContent).toBe('szabály 2')
    expect(ruleTagOf('alpha')?.title).toBe(`Az app ezzel a szabállyal engedélyezett: ${STATUS}`)
    expect(hasAutoTag('alpha')).toBe(false)
    expect(row('alpha').querySelector('.auto-tag')).toBeNull()
    expect(ruleTagOf('beta')).toBeNull()
  })

  it('shows no tag at 0, after an own prompt', async () => {
    await renderOverlay({ sessions: LIST, autoAccept: [{ sessionId: sessionId(1), ruleAllowed: 0, lastRule: LINT }] })
    expect(ruleTagOf('alpha')).toBeNull()
  })

  it('shows both tags on a session in the mode with app rule allows', async () => {
    await renderOverlay({ sessions: LIST, autoAccept: [{ sessionId: sessionId(1), allowed: 3, ruleAllowed: 1, lastRule: LINT }] })
    expect(hasAutoTag('alpha')).toBe(true)
    expect(row('alpha').querySelector('.auto-tag')?.textContent).toBe('auto 3')
    expect(ruleTagOf('alpha')?.textContent).toBe('szabály 1')
    expect(ruleTagOf('alpha')?.title).toBe(`Az app ezzel a szabállyal engedélyezett: ${LINT}`)
  })

  it('follows the main process push', async () => {
    const { pushAutoAccept } = await renderOverlay({ sessions: LIST })
    expect(ruleTagOf('gamma')).toBeNull()
    pushAutoAccept([{ sessionId: sessionId(3), ruleAllowed: 1, lastRule: LINT }])
    await act(() => Promise.resolve())
    expect(ruleTagOf('gamma')?.textContent).toBe('szabály 1')
    pushAutoAccept([])
    await act(() => Promise.resolve())
    expect(ruleTagOf('gamma')).toBeNull()
  })
})

describe('the timed exclusion (Shift+Delete, Shift+Backspace)', () => {
  const HOUR = 3_600_000

  /** The time bar, while it shows. */
  const bar = (): HTMLElement | null => document.querySelector('li.until-bar')
  const field = (): HTMLInputElement | null => document.querySelector('input.until-field')
  const preview = (): string => document.querySelector('.until-preview')?.textContent ?? ''
  const presets = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('button.until-preset')]
  const tags = (name: string): string[] => [...row(name).querySelectorAll('.excluded-tag')].map((tag) => tag.textContent)
  const shiftDelete = '{Shift>}{Delete}{/Shift}'
  /** What `parseUntil` gives for the phrase now: the time the bar must send. */
  const timeOf = (text: string): number => {
    const parsed = parseUntil(text, Date.now(), undefined)
    if (parsed.kind !== 'time') throw new Error(`no time for ${text}`)
    return parsed.until
  }

  it('opens the bar under the selected row with the focus in its field, and excludes nothing by itself', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard(`{ArrowDown}${shiftDelete}`)
    expect(bar()).not.toBeNull()
    expect(bar()?.previousElementSibling).toBe(row('beta'))
    expect(document.activeElement).toBe(field())
    expect(presets().map((button) => button.textContent)).toEqual([UNTIL_TEXT.oneHour, UNTIL_TEXT.tomorrowMorning, UNTIL_TEXT.mondayMorning])
    // An empty field previews what Enter takes: the first preset.
    expect(preview()).toBe(UNTIL_TEXT.preview(Date.now() + HOUR, Date.now()))
    expect(api.setExcluded).not.toHaveBeenCalled()
    expect(api.setExcludedUntil).not.toHaveBeenCalled()
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('opens the same bar on Shift+Backspace, which clears and excludes nothing by itself', async () => {
    const finished = session(1, 'alpha', { stoppedAt: Date.parse('2026-11-21T09:59:00.000Z') })
    const { api, user } = await renderOverlay({ sessions: [finished, session(2, 'beta')] })
    await user.keyboard('{Shift>}{Backspace}{/Shift}')
    expect(bar()?.previousElementSibling).toBe(row('alpha'))
    expect(document.activeElement).toBe(field())
    expect(api.clearFinish).not.toHaveBeenCalled()
    expect(api.setExcluded).not.toHaveBeenCalled()
    expect(api.setExcludedUntil).not.toHaveBeenCalled()
  })

  it('takes the first preset on Enter in the empty field: the row moves into the group with its until tag', async () => {
    const { api, user, settle } = await renderOverlay({ sessions: LIST })
    await user.keyboard(`{ArrowDown}${shiftDelete}{Enter}`)
    expect(api.setExcludedUntil.mock.calls).toEqual([[sessionId(2), Date.now() + HOUR]])
    expect(api.setExcluded).not.toHaveBeenCalled()
    await settle()
    expect(bar()).toBeNull()
    expect(rowNames()).toEqual(['alpha', 'gamma'])
    expect(selectedName()).toBe('gamma')
    await user.click(header() ?? document.body)
    expect(tags('beta')).toEqual([EXCLUDED_TEXT.untilTag(Date.now() + HOUR, Date.now())])
  })

  it('excludes until the phrase typed, previewed in absolute form', async () => {
    const { api, user, settle } = await renderOverlay({ sessions: LIST })
    await user.keyboard(shiftDelete)
    await user.keyboard('csütörtök reggel')
    const until = timeOf('csütörtök reggel')
    expect(preview()).toBe(UNTIL_TEXT.preview(until, Date.now()))
    await user.keyboard('{Enter}')
    expect(api.setExcludedUntil.mock.calls).toEqual([[sessionId(1), until]])
    await settle()
    expect(rowNames()).toEqual(['beta', 'gamma'])
  })

  it('says Nem értem for a phrase it does not take, and then Enter does nothing', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard(shiftDelete)
    await user.keyboard('jövő héten valamikor{Enter}')
    expect(preview()).toBe(UNTIL_TEXT.unknown)
    expect(api.setExcludedUntil).not.toHaveBeenCalled()
    expect(bar()).not.toBeNull()
    // A time already gone does nothing either.
    await user.clear(field() ?? document.body)
    await user.keyboard('ma 0:00{Enter}')
    expect(preview()).toBe(UNTIL_TEXT.past)
    expect(api.setExcludedUntil).not.toHaveBeenCalled()
  })

  it('after midnight offers ma reggel first and warns about a holnap, which Enter still takes', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    // Sunday, 22 November 2026, 01:30 local time; the overlay's one-second clock (real timers) takes it.
    vi.setSystemTime(new Date(2026, 10, 22, 1, 30))
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 1100)))
    await user.keyboard(shiftDelete)
    expect(presets().map((button) => button.textContent)).toEqual([UNTIL_TEXT.thisMorning, UNTIL_TEXT.oneHour, UNTIL_TEXT.tomorrowMorning, UNTIL_TEXT.mondayMorning])
    const warning = (): string | null => document.querySelector('.until-warning')?.textContent ?? null
    // On the empty field the first preset, this morning: no warning.
    expect(preview()).toBe(UNTIL_TEXT.preview(timeOf('ma reggel'), Date.now()))
    expect(warning()).toBeNull()
    await user.keyboard('holnap')
    const until = timeOf('holnap')
    expect(warning()).toBe(UNTIL_TEXT.afterMidnight(until))
    expect(warning()).toBe('Már elmúlt éjfél: ez hétfő 08:00. Biztos?')
    await user.keyboard('{Enter}')
    expect(api.setExcludedUntil.mock.calls).toEqual([[sessionId(1), until]])
  })

  it('confirms a preset by Tab and Enter, by ← and →, and by a click', async () => {
    const { api, user, settle } = await renderOverlay({ sessions: LIST })
    await user.keyboard(`${shiftDelete}{Tab}{Tab}`)
    expect(document.activeElement).toBe(presets()[1])
    expect(preview()).toBe(UNTIL_TEXT.preview(timeOf('holnap reggel'), Date.now()))
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowLeft}{Enter}')
    expect(api.setExcludedUntil.mock.calls).toEqual([[sessionId(1), timeOf('hétfő reggel')]])
    await settle()
    expect(selectedName()).toBe('beta')

    await user.keyboard(shiftDelete)
    // Shift+Tab from the field goes around to the last preset.
    await user.keyboard('{Shift>}{Tab}{/Shift}')
    expect(document.activeElement).toBe(presets()[2])
    await user.click(presets()[0] ?? document.body)
    expect(api.setExcludedUntil.mock.calls.at(-1)).toEqual([sessionId(2), Date.now() + HOUR])
  })

  it('keeps every key in the bar: a waiting request decides nothing, and the list does not move', async () => {
    const request = bashRequest(1, 'pnpm test')
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST, decisions: [request] })
    armKeys()
    expect(selectedName()).toBe('alpha')
    await user.keyboard(shiftDelete)

    // Typed in the field: the letters, Space, Shift+A, Delete, Backspace and the arrows are the field's.
    await user.keyboard('ads A{ArrowDown}{ArrowUp}{ArrowLeft}{Backspace}{Delete}')
    expect(field()?.value.startsWith('ads')).toBe(true)
    // With a preset focused, and the letters' pause after typing over.
    await user.keyboard('{Tab}')
    armKeys()
    await user.keyboard('ads{ArrowDown}{ArrowUp}{Delete}{Backspace}{Shift>}A{/Shift}')
    expect(document.activeElement).toBe(presets()[0])

    expect(api.decide).not.toHaveBeenCalled()
    expect(api.setExcluded).not.toHaveBeenCalled()
    expect(api.setExcludedUntil).not.toHaveBeenCalled()
    expect(api.clearFinish).not.toHaveBeenCalled()
    expect(api.focusSession).not.toHaveBeenCalled()
    expect(document.querySelector('section.peek')).toBeNull()
    expect(selectedName()).toBe('alpha')
  })

  it('closes the bar alone on Esc: its release does not hide the overlay, and the next Esc does', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard(shiftDelete)
    await user.keyboard('{Escape>}')
    expect(bar()).toBeNull()
    await user.keyboard('{/Escape}')
    expect(api.hide).not.toHaveBeenCalled()
    expect(api.setExcludedUntil).not.toHaveBeenCalled()
    expect(selectedName()).toBe('alpha')

    // From a preset too.
    await user.keyboard(`${shiftDelete}{Tab}{Escape}`)
    expect(bar()).toBeNull()
    expect(api.hide).not.toHaveBeenCalled()

    await user.keyboard('{Escape}')
    expect(api.hide).toHaveBeenCalledTimes(1)
  })

  it('leaves plain Delete as it was: it excludes at once, without a time and without the bar', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('{Delete}')
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(1), true]])
    expect(api.setExcludedUntil).not.toHaveBeenCalled()
    expect(bar()).toBeNull()
  })

  it('stays a text edit in the search field', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard(`/alp{Home}${shiftDelete}`)
    expect(searchField()?.value).toBe('lp')
    expect(bar()).toBeNull()
    expect(api.setExcludedUntil).not.toHaveBeenCalled()
  })

  it('does nothing on the group header, and closes when the overlay appears again', async () => {
    const { user, show } = await renderOverlay({ sessions: LIST, excluded: [sessionId(3)] })
    await user.keyboard(`{ArrowDown}{ArrowDown}${shiftDelete}`)
    expect(header()?.classList.contains('selected')).toBe(true)
    expect(bar()).toBeNull()

    await user.keyboard(`{ArrowUp}${shiftDelete}`)
    expect(bar()).not.toBeNull()
    await show()
    expect(bar()).toBeNull()
  })

  it('gives a row of the group a new time: it keeps its place and its selection, and shows the new time', async () => {
    const later = START + 5 * 86_400_000
    const { api, user, settle } = await renderOverlay({ sessions: LIST, excludedUntil: [{ sessionId: sessionId(3), until: later }] })
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}{ArrowDown}')
    expect(selectedName()).toBe('gamma')
    expect(tags('gamma')).toEqual([EXCLUDED_TEXT.untilTag(later, Date.now())])

    await user.keyboard(`${shiftDelete}holnap 9{Enter}`)
    const until = timeOf('holnap 9')
    expect(api.setExcludedUntil.mock.calls).toEqual([[sessionId(3), until]])
    await settle()
    expect(selectedName()).toBe('gamma')
    expect(row('gamma').classList.contains('excluded')).toBe(true)
    expect(tags('gamma')).toEqual([EXCLUDED_TEXT.untilTag(until, Date.now())])
  })

  it('shows the until tag on a waiting excluded row and on a search match', async () => {
    const later = START + 2 * HOUR
    const { user } = await renderOverlay({
      sessions: LIST,
      decisions: [bashRequest(1, 'pnpm test')],
      excludedUntil: [{ sessionId: sessionId(1), until: later }, { sessionId: sessionId(3), until: later }],
    })
    const until = EXCLUDED_TEXT.untilTag(later, Date.now())
    expect(tags('alpha')).toEqual([EXCLUDED_TEXT.tag, until])
    await user.keyboard('/gam')
    expect(tags('gamma')).toEqual([EXCLUDED_TEXT.tag, until])
  })

  it('brings a row back at the push with the teendő tag in its own colour, right below the requests', async () => {
    const until = START + HOUR
    const { pushExcluded, settle } = await renderOverlay({
      sessions: LIST,
      decisions: [bashRequest(2, 'pnpm test')],
      excludedUntil: [{ sessionId: sessionId(3), until }],
    })
    expect(rowNames()).toEqual(['beta', 'alpha'])
    pushExcluded({ excluded: [], returned: [], due: [{ sessionId: sessionId(3), until }], todo: [], muted: [] })
    await settle()
    expect(header()).toBeNull()
    expect(rowNames()).toEqual(['beta', 'gamma', 'alpha'])
    expect(tags('gamma')).toEqual([EXCLUDED_TEXT.dueTag])
    const tag = row('gamma').querySelector('.excluded-tag')
    expect(tag?.getAttribute('title')).toBe(EXCLUDED_TEXT.dueTitle(until, Date.now()))
    expect(tag?.classList.contains('due-tag')).toBe(true)
  })

  it('takes the teendő tag off with Backspace, and the ✓ with it where there is one', async () => {
    const finished = session(2, 'beta', { stoppedAt: START - 120_000 })
    const due = [
      { sessionId: sessionId(1), until: START - 60_000 },
      { sessionId: sessionId(2), until: START - 60_000 },
    ]
    const { api, user, settle } = await renderOverlay({ sessions: [LIST[0]!, finished], due })
    // Both in the due group, by name at the same due time. Backspace on the ✓ row first.
    expect(rowNames()).toEqual(['alpha', 'beta'])
    await user.click(row('beta'))
    expect(selectedName()).toBe('beta')
    await user.keyboard('{Backspace}')
    expect(api.clearFinish.mock.calls).toEqual([[sessionId(2)]])
    expect(api.clearDue.mock.calls).toEqual([[sessionId(2)]])
    await settle()
    expect(tags('beta')).toEqual([])

    await user.click(row('alpha'))
    expect(selectedName()).toBe('alpha')
    await user.keyboard('{Backspace}')
    expect(api.clearDue.mock.calls.at(-1)).toEqual([sessionId(1)])
    expect(api.clearFinish).toHaveBeenCalledTimes(1)
    await settle()
    expect(tags('alpha')).toEqual([])
  })

  it('takes the teendő tag off with Delete as with Backspace, and excludes the clean row on the next press', async () => {
    const { api, user, settle } = await renderOverlay({ sessions: LIST, due: [{ sessionId: sessionId(1), until: START - 60_000 }] })
    expect(tags('alpha')).toEqual([EXCLUDED_TEXT.dueTag])
    await user.keyboard('{Delete}')
    expect(api.clearDue.mock.calls).toEqual([[sessionId(1)]])
    expect(api.setExcluded).not.toHaveBeenCalled()
    await settle()
    expect(tags('alpha')).toEqual([])

    await user.keyboard('{Delete}')
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(1), true]])
    expect(api.clearDue).toHaveBeenCalledTimes(1)
  })
})

describe('the to-do mark (T)', () => {
  const tags = (name: string): string[] => [...row(name).querySelectorAll('.excluded-tag')].map((tag) => tag.textContent)

  it('cycles the selected row through one-shot, sticky and none, each with its tag', async () => {
    const { api, user, armKeys, settle } = await renderOverlay({ sessions: LIST })
    armKeys()
    await user.keyboard('t')
    expect(api.setTodo.mock.calls).toEqual([[sessionId(1), 'once']])
    await settle()
    expect(tags('alpha')).toEqual([todoTag('once').text])
    expect(row('alpha').querySelector('.excluded-tag')?.getAttribute('title')).toBe(todoTag('once').title)

    await user.keyboard('T')
    expect(api.setTodo.mock.calls.at(-1)).toEqual([sessionId(1), 'sticky'])
    await settle()
    expect(tags('alpha')).toEqual([todoTag('sticky').text])

    await user.keyboard('t')
    expect(api.setTodo.mock.calls.at(-1)).toEqual([sessionId(1), 'none'])
    await settle()
    expect(tags('alpha')).toEqual([])
    // The order of the rows does not change.
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('takes a one-shot mark set before this opening off with one press, not making it sticky', async () => {
    const { api, user, armKeys, show, settle } = await renderOverlay({ sessions: LIST, todo: [{ sessionId: sessionId(1), sticky: false }] })
    await show()
    armKeys()
    await user.keyboard('t')
    expect(api.setTodo.mock.calls).toEqual([[sessionId(1), 'none']])
    await settle()
    expect(tags('alpha')).toEqual([])
  })

  it('has the guard of the panel letters: not right after the list appears, not held, not with a modifier', async () => {
    const { api, user, armKeys, show } = await renderOverlay({ sessions: LIST })
    await show()
    await user.keyboard('t')
    expect(api.setTodo).not.toHaveBeenCalled()

    armKeys()
    await user.keyboard('{Control>}t{/Control}{Alt>}t{/Alt}{Shift>}T{/Shift}')
    expect(api.setTodo).not.toHaveBeenCalled()
    await user.keyboard('{t>3/}')
    expect(api.setTodo.mock.calls).toEqual([[sessionId(1), 'once']])
  })

  it('does nothing right after a new request pulled the selection to another row', async () => {
    const { api, user, armKeys, sendState } = await renderOverlay({ sessions: LIST })
    armKeys()
    await user.keyboard('{ArrowDown}')
    vi.setSystemTime(Date.now() + ACTIVE_COOLDOWN_MS)
    sendState({ sessions: [LIST[0]!, LIST[1]!, session(3, 'gamma', { status: 'waiting' })], decisions: [bashRequest(3, 'pnpm test')] })
    expect(selectedName()).toBe('gamma')
    await user.keyboard('t')
    expect(api.setTodo).not.toHaveBeenCalled()
    armKeys()
    await user.keyboard('t')
    expect(api.setTodo.mock.calls).toEqual([[sessionId(3), 'once']])
  })

  it('types t in the search field, and does nothing in the peek, the key help and the time bar', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST })
    armKeys()
    await user.keyboard('/t')
    expect(searchField()?.value).toBe('t')
    await user.keyboard('{Escape} t')
    expect(document.querySelector('section.peek')).not.toBeNull()
    await user.keyboard(' ?t')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    await user.keyboard('?{Shift>}{Delete}{/Shift}t')
    expect(document.querySelector<HTMLInputElement>('input.until-field')?.value).toBe('t')
    expect(api.setTodo).not.toHaveBeenCalled()
  })

  it('keeps the mark through Delete and Backspace: the first press excludes the marked row, and its tag shows in the group', async () => {
    const { api, user, settle } = await renderOverlay({ sessions: LIST, todo: [{ sessionId: sessionId(1), sticky: false }] })
    expect(tags('alpha')).toEqual([todoTag('once').text])
    await user.keyboard('{Backspace}')
    expect(api.setExcluded.mock.calls).toEqual([[sessionId(1), true]])
    expect(api.setTodo).not.toHaveBeenCalled()
    await settle()
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}{ArrowDown}')
    expect(selectedName()).toBe('alpha')
    expect(tags('alpha')).toEqual([todoTag('once').text])
  })

  it('shows one to-do tag on a row with the due mark too, the one set by hand, in the plain look and the due place', async () => {
    await renderOverlay({ sessions: LIST, due: [{ sessionId: sessionId(3), until: START - 60_000 }], todo: [{ sessionId: sessionId(3), sticky: true }] })
    expect(tags('gamma')).toEqual([todoTag('sticky').text])
    expect(row('gamma').querySelector('.due-tag')).toBeNull()
    expect(rowNames()[0]).toBe('gamma')
  })

  it('drops the tag at the push of the main process, after a jump or a new prompt ended a one-shot mark', async () => {
    const { pushExcluded, settle } = await renderOverlay({ sessions: LIST, todo: [{ sessionId: sessionId(1), sticky: false }] })
    expect(tags('alpha')).toEqual([todoTag('once').text])
    pushExcluded({ excluded: [], returned: [], due: [], todo: [], muted: [] })
    await settle()
    expect(tags('alpha')).toEqual([])
  })
})

describe('opening the setup window (Ctrl+, and R)', () => {
  it('opens the settings on Ctrl+, from the list, once for a held key', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('{Control>},{/Control}')
    expect(api.openSettings).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document.body, { key: ',', code: 'Comma', ctrlKey: true, repeat: true })
    expect(api.openSettings).toHaveBeenCalledTimes(1)
    expect(api.openRules).not.toHaveBeenCalled()
  })

  it('opens the settings from the search field, but from no other text field, and not with Alt, Shift or without Ctrl', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('/')
    await user.keyboard('{Control>},{/Control}')
    expect(api.openSettings).toHaveBeenCalledTimes(1)
    expect(searchField()?.value).toBe('')
    await user.keyboard('{Escape}')

    await user.keyboard('{Shift>}{Delete}{/Shift}')
    expect(document.querySelector('input.until-field')).not.toBeNull()
    await user.keyboard('{Control>},{/Control}')
    expect(api.openSettings).toHaveBeenCalledTimes(1)
    await user.keyboard('{Escape}')

    fireEvent.keyDown(document.body, { key: ',', code: 'Comma', ctrlKey: true, altKey: true })
    fireEvent.keyDown(document.body, { key: '?', code: 'Comma', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(document.body, { key: ',', code: 'Comma' })
    expect(api.openSettings).toHaveBeenCalledTimes(1)
  })

  it('opens the rules of the selected row\'s session on R, with the session id only', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST })
    armKeys()
    await user.keyboard('r')
    expect(api.openRules.mock.calls).toEqual([[sessionId(1)]])
    await user.keyboard('{ArrowDown}R')
    expect(api.openRules.mock.calls).toEqual([[sessionId(1)], [sessionId(2)]])
    expect(api.openSettings).not.toHaveBeenCalled()
  })

  it('has the guard of the panel letters for R: not right after the list appears, not held, not with a modifier', async () => {
    const { api, user, armKeys, show } = await renderOverlay({ sessions: LIST })
    await show()
    await user.keyboard('r')
    expect(api.openRules).not.toHaveBeenCalled()

    armKeys()
    await user.keyboard('{Control>}r{/Control}{Alt>}r{/Alt}{Shift>}R{/Shift}')
    expect(api.openRules).not.toHaveBeenCalled()
    await user.keyboard('{r>3/}')
    expect(api.openRules.mock.calls).toEqual([[sessionId(1)]])
  })

  it('types r in the search field, and does nothing on R in the peek, the key help, the time bar or on the excluded group\'s header', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST, excluded: [sessionId(3)] })
    armKeys()
    await user.keyboard('/r')
    expect(searchField()?.value).toBe('r')
    await user.keyboard('{Escape} ')
    expect(document.querySelector('section.peek')).not.toBeNull()
    await user.keyboard('r')
    await user.keyboard(' ?r')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    await user.keyboard('?{Shift>}{Delete}{/Shift}r')
    expect(document.querySelector<HTMLInputElement>('input.until-field')?.value).toBe('r')
    await user.keyboard('{Escape}{ArrowDown}{ArrowDown}')
    expect(header()).not.toBeNull()
    await user.keyboard('r')
    expect(api.openRules).not.toHaveBeenCalled()
  })

  it('opens the rules from the link in the rule box of a request, for its session', async () => {
    const alpha = session(1, 'alpha', { entrypoint: 'claude-vscode' })
    const request: PendingDecisionView = { ...bashRequest(1, 'git commit -m x'), cwd: alpha.cwd }
    const { api, user } = await renderOverlay({ sessions: [alpha, session(2, 'beta')], decisions: [request] })
    await user.click(screen.getByRole('button', { name: 'Szabályok…' }))
    expect(api.openRules.mock.calls).toEqual([[sessionId(1)]])
    expect(api.decide).not.toHaveBeenCalled()
  })

  it('has no link for a request whose session the registry does not list', async () => {
    await renderOverlay({ sessions: [], decisions: [bashRequest(1, 'git commit -m x')] })
    expect(screen.queryByRole('button', { name: 'Szabályok…' })).toBeNull()
  })
})

describe('the key help (?)', () => {
  const request = bashRequest(1, 'pnpm test')
  /** The help, while it shows. */
  const help = (): HTMLElement | null => document.querySelector('[role="dialog"]')
  const statusHint = (): string => document.querySelector('.status-checks')?.textContent ?? ''

  it('has no hint in the status bar while the list shows: the setup window tells about ?', async () => {
    await renderOverlay({ sessions: LIST })
    expect(statusHint()).not.toContain('?')
    expect(statusHint()).not.toContain('billentyű')
    expect(statusHint()).not.toContain('Keresés')
  })

  it('opens on ? in place of the list, and closes on ? again', async () => {
    const { user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('?')
    expect(help()?.getAttribute('aria-label')).toBe('Billentyűk')
    expect(help()?.textContent).toContain('ugrás a sessionhöz')
    expect(help()?.querySelector('.tone-choice')?.nextElementSibling?.textContent).toBe('Kérdés, terv, űrlap vagy link vár rád')
    expect(rows()).toEqual([])
    expect(statusHint()).toContain('Bezárás: ? vagy Esc')

    await user.keyboard('?')
    expect(help()).toBeNull()
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])
    expect(statusHint()).not.toContain('Bezárás')
  })

  it('closes on Esc without hiding the overlay, on its press or on its release; the next Esc hides', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('?')
    await user.keyboard('{Escape>}')
    expect(help()).toBeNull()
    await user.keyboard('{/Escape}')
    expect(api.hide).not.toHaveBeenCalled()

    await user.keyboard('{Escape}')
    expect(api.hide).toHaveBeenCalledTimes(1)
  })

  it('does not let an Esc pressed before it hide the overlay on its release', async () => {
    const { api, user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('{Escape>}?{/Escape}')
    expect(help()).not.toBeNull()
    expect(api.hide).not.toHaveBeenCalled()
  })

  it('decides nothing and moves nothing while open: the panel returns when it closes', async () => {
    const { api, user, armKeys } = await renderOverlay({ sessions: LIST, decisions: [request] })
    armKeys()
    expect(selectedName()).toBe('alpha')
    await user.keyboard('?')
    await user.keyboard('ads {Enter}{Delete}{Backspace}{ArrowDown}/')
    expect(api.decide).not.toHaveBeenCalled()
    expect(api.focusSession).not.toHaveBeenCalled()
    expect(api.setExcluded).not.toHaveBeenCalled()
    expect(api.clearFinish).not.toHaveBeenCalled()
    expect(api.conversation).not.toHaveBeenCalled()
    expect(searchField()).toBeNull()
    expect(help()).not.toBeNull()

    await user.keyboard('?')
    expect(selectedName()).toBe('alpha')
    armKeys()
    await user.keyboard('a')
    expect(api.decide.mock.calls).toEqual([[request.id, { type: 'allow' }]])
  })

  it('types a ? in the search field instead of opening', async () => {
    const { user } = await renderOverlay({ sessions: LIST })
    await user.keyboard('/a?')
    expect(searchField()?.value).toBe('a?')
    expect(help()).toBeNull()
  })

  it('does not open in the peek', async () => {
    const { user, settle } = await renderOverlay({ sessions: LIST })
    await user.keyboard(' ')
    await settle()
    await user.keyboard('?')
    expect(help()).toBeNull()
    expect(document.querySelector('section.peek')).not.toBeNull()
  })

  it('starts closed when the overlay appears again, and closes when the window loses the focus', async () => {
    const { user, show } = await renderOverlay({ sessions: LIST })
    await user.keyboard('?')
    expect(help()).not.toBeNull()
    await show()
    expect(help()).toBeNull()
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])

    await user.keyboard('?')
    expect(help()).not.toBeNull()
    act(() => {
      window.dispatchEvent(new FocusEvent('blur'))
    })
    expect(help()).toBeNull()
  })
})

describe('the daemon connection in the status bar', () => {
  it('says reconnecting while the daemon is down, and asks for an app restart once it stopped for good', async () => {
    const overlay = await renderOverlay({ sessions: LIST })
    expect(screen.queryByText('kapcsolat megszakadt, újracsatlakozás…')).toBeNull()

    overlay.pushConnection(false)
    expect(screen.getByText('kapcsolat megszakadt, újracsatlakozás…')).toBeTruthy()

    overlay.pushConnection('stopped')
    expect(screen.queryByText('kapcsolat megszakadt, újracsatlakozás…')).toBeNull()
    expect(screen.getByText('a daemon leállt, indítsd újra az appot')).toBeTruthy()
    // The list stays, as the daemon left it.
    expect(rowNames()).toEqual(['alpha', 'beta', 'gamma'])
  })
})

describe('the plan usage in the status bar', () => {
  /** Invented: a VS Code session, and a usage reported now whose windows reset in 3 hours and 3 days. */
  const VSCODE = session(1, 'alpha', { entrypoint: 'claude-vscode' })
  const usage = (fiveHour: number) => ({
    fiveHour: { usedPercentage: fiveHour, resetsAt: START + 3 * 3_600_000 },
    sevenDay: { usedPercentage: 1, resetsAt: START + 3 * 86_400_000 },
    reportedAt: START,
    staleAfterMs: 10 * 60_000,
  })
  const note = (): HTMLElement | null => document.querySelector('.status-usage')
  const overlayRoot = (): HTMLElement => document.querySelector('.overlay')!

  it('shows nothing before a report, then the live values, and grey with its mark once the report is old', async () => {
    const overlay = await renderOverlay({ sessions: [VSCODE] })
    expect(note()).toBeNull()

    overlay.sendState({ sessions: [VSCODE], decisions: [], usage: usage(7) })
    expect(note()?.textContent).toMatch(/^5 óra: 7% \(\d+:\d\d\) · hét: 1%$/)
    expect(note()?.title).toMatch(/Az 5 órás keret \d+:\d\d-kor nullázódik\./)
    expect(note()?.classList.contains('stale')).toBe(false)

    overlay.sendState({ sessions: [VSCODE], decisions: [], usage: { ...usage(7), reportedAt: START - 11 * 60_000 } })
    expect(note()?.textContent).toMatch(/ \(régi adat\)$/)
    expect(note()?.classList.contains('stale')).toBe(true)
  })

  it('draws the red border while a window is at 100 %, and not below', async () => {
    const overlay = await renderOverlay({ sessions: [VSCODE] })
    overlay.sendState({ sessions: [VSCODE], decisions: [], usage: usage(99) })
    expect(overlayRoot().classList.contains('at-limit')).toBe(false)
    overlay.sendState({ sessions: [VSCODE], decisions: [], usage: usage(100) })
    expect(overlayRoot().classList.contains('at-limit')).toBe(true)
  })

  it('draws the red border while a session stopped at its usage limit', async () => {
    const limited = session(2, 'beta', { activity: { usageLimit: { kind: 'five_hour', resetsAt: START + 60_000 } } })
    await renderOverlay({ sessions: [limited] })
    expect(overlayRoot().classList.contains('at-limit')).toBe(true)
  })
})
