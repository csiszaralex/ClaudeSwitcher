import { isRecord } from '@claudeswitcher/core/browser'
import { useEffect } from 'react'
import { useShownValue } from './useShownValue.js'

/** What the app rules allowed for one session since the user's last own prompt to it. */
interface RuleAllows {
  /** How many requests; 0 after such a prompt, when the row shows no tag. */
  allowed: number
  /** The rule of the last one. */
  lastRule: string
}

/**
 * The rows' allows without the user: the sessions in the auto-accept mode with the mode's count
 * (`modes`), and the sessions an app rule allowed for with that count and the last rule (`rules`).
 * Only `modes` says a session is in the mode: the green row, the `auto` tag and what Shift+A does.
 */
export interface RowAllows {
  modes: ReadonlyMap<string, number>
  rules: ReadonlyMap<string, RuleAllows>
}

/** A whole, non-negative count. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * The rows' allows from the IPC reply and the push (`OVERLAY_CHANNELS.autoAccept`, `setAutoAccept`,
 * `autoAcceptChanged`): an array of `shared/auto-accept.ts` `AutoAcceptEntry`. Never throws. An
 * entry needs a non-empty session id; its session is in the mode only when it carries `allowed` as
 * a whole, non-negative count, and has an app rule count only when it carries `ruleAllowed` as one
 * with a non-empty `lastRule`. Each part that fails its check drops out on its own, so an entry
 * with app rule allows only never puts its session in the mode. Anything else gives no allows, so
 * the worst case is a row shown without its colour or its tags. The counts live in the main
 * process, which never reads this.
 */
export function readAutoAccept(raw: unknown): RowAllows {
  const modes = new Map<string, number>()
  const rules = new Map<string, RuleAllows>()
  if (!Array.isArray(raw)) return { modes, rules }
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry)) continue
    const sessionId = entry['sessionId']
    if (typeof sessionId !== 'string' || sessionId === '') continue
    const allowed = entry['allowed']
    if (isCount(allowed)) modes.set(sessionId, allowed)
    const ruleAllowed = entry['ruleAllowed']
    const lastRule = entry['lastRule']
    if (isCount(ruleAllowed) && typeof lastRule === 'string' && lastRule !== '') rules.set(sessionId, { allowed: ruleAllowed, lastRule })
  }
  return { modes, rules }
}

const NO_ALLOWS: RowAllows = { modes: new Map(), rules: new Map() }

function fetchAutoAccept(): Promise<unknown> {
  return window.claudeswitcher.autoAccept()
}

/**
 * The rows' allows without the user, as the main process keeps them (`main/allow-count.ts`). Read
 * when the page loads and on every `shown`, taken from the reply of a toggle (the returned function,
 * as `useExcludedSessions`), and from every push of the main process, so a count the mode raises
 * or an app rule raises while the overlay shows updates at once. A push is the freshest value: it goes through the same
 * reply order (`useShownValue`), so an older reply still in flight cannot overwrite it.
 */
export function useAutoAccept(): [RowAllows, (reply: Promise<unknown>) => void] {
  const [allows, track] = useShownValue(fetchAutoAccept, readAutoAccept, NO_ALLOWS, 'the auto-accept sessions')
  useEffect(
    () =>
      window.claudeswitcher.onAutoAcceptChanged((raw) => {
        track(Promise.resolve(raw))
      }),
    [track],
  )
  return [allows, track]
}
