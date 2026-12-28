import { CLI_ENTRYPOINT, HEADLESS_ENTRYPOINT, VSCODE_ENTRYPOINT } from '@claudeswitcher/core/browser'
import { t } from './i18n.js'

/**
 * Where a session, and so each of its permission requests, comes from, as the row, the decision
 * panel and the status bar show it.
 */
export interface RequestSource {
  /** The label text. */
  label: string
  /**
   * True for a run the user did not start interactively: the row (when it has a request), the panel
   * and the status bar emphasise it, so such a request is not allowed by habit. It is also a guard:
   * the app rules refuse a request of such a source (`shared/app-rules.ts` `appRuleDecision`,
   * `main/app-rule-allow.ts` `allowWithAppRule`, `renderer/decision-actions.ts` `offersAppRule`), so
   * a change of which sources stand out (`INTERACTIVE_ENTRYPOINTS`) is a change of that guard.
   */
  standsOut: boolean
  /**
   * A tooltip explaining the label. It speaks of the session, not of a request: the status bar shows
   * the label for a session without a request too.
   */
  title: string
  /** Where the session's own prompt is, for the texts that send the user there (`sessionHost`). */
  host: SessionHost
}

/** The labels of the known entrypoints: product names, the same in every language. */
const KNOWN_LABELS: ReadonlyMap<string, string> = new Map([
  [VSCODE_ENTRYPOINT, 'VS Code'],
  [CLI_ENTRYPOINT, 'CLI'],
  [HEADLESS_ENTRYPOINT, 'claude -p'],
])

/** The sources a person starts interactively; every other source stands out. */
const INTERACTIVE_ENTRYPOINTS: ReadonlySet<string> = new Set([VSCODE_ENTRYPOINT, CLI_ENTRYPOINT])

/**
 * The source of a request from its session's registry `entrypoint`. `undefined` when the session has
 * no registry record (or the record lacks the field). A value without a measured meaning is shown raw.
 */
export function requestSource(entrypoint: string | undefined): RequestSource {
  if (entrypoint === undefined) {
    // A session without a registry record, or a record without `entrypoint`.
    return {
      label: t('source.unknown'),
      standsOut: true,
      title: t('source.unknownTitle'),
      host: sessionHost(entrypoint),
    }
  }
  const standsOut = !INTERACTIVE_ENTRYPOINTS.has(entrypoint)
  return {
    label: KNOWN_LABELS.get(entrypoint) ?? entrypoint,
    standsOut,
    title: standsOut ? t('source.standsOutTitle') : t('source.interactiveTitle'),
    host: sessionHost(entrypoint),
  }
}

/**
 * Where a session's own prompt is, in the texts that send the user there (the jump button, the
 * plan's approval, the notices of a request the app cannot decide). Both forms are for the middle of
 * a sentence (`host.<kind>.inside`, `host.<kind>.to`, read in the active language when used);
 * `capitalized` starts a sentence with them.
 */
export interface SessionHost {
  /** Where: "a VS Code-ban" ("in VS Code"), "a terminálban", "a sessionben". */
  readonly inside: string
  /** Where to: "a VS Code-ba" ("to VS Code"), "a terminálhoz", "a sessionhöz". */
  readonly to: string
}

function hostOf(kind: 'vscode' | 'terminal' | 'session'): SessionHost {
  return {
    get inside() {
      return t(`host.${kind}.inside`)
    },
    get to() {
      return t(`host.${kind}.to`)
    },
  }
}

const VSCODE_HOST = hostOf('vscode')
const TERMINAL_HOST = hostOf('terminal')
/** For a source whose host is not known: it names the session itself. */
const NEUTRAL_HOST = hostOf('session')

/**
 * The sources that run in a terminal: an interactive session and a headless `claude -p` run, both
 * the `claude` command.
 */
const TERMINAL_ENTRYPOINTS: ReadonlySet<string> = new Set([CLI_ENTRYPOINT, HEADLESS_ENTRYPOINT])

/**
 * The host of a session from its registry `entrypoint`, the one home of that rule: VS Code for the
 * extension, the terminal for `cli` and `sdk-cli`, and a neutral wording for anything else, a missing
 * value included.
 */
export function sessionHost(entrypoint: string | undefined): SessionHost {
  if (entrypoint === VSCODE_ENTRYPOINT) return VSCODE_HOST
  if (entrypoint !== undefined && TERMINAL_ENTRYPOINTS.has(entrypoint)) return TERMINAL_HOST
  return NEUTRAL_HOST
}

/**
 * The panel's line under the request: the full working folder and, when it is not the default, the
 * permission mode (raw). `undefined` when there is nothing to show.
 */
export function requestFacts(decision: { cwd: string; permissionMode?: string | undefined }): string | undefined {
  const parts: string[] = []
  if (decision.cwd !== '') parts.push(decision.cwd)
  if (decision.permissionMode !== undefined && decision.permissionMode !== 'default') {
    parts.push(t('source.mode', { mode: decision.permissionMode }))
  }
  return parts.length === 0 ? undefined : parts.join(' · ')
}
