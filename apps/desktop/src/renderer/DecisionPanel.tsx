import type { UserDecision } from '@claudeswitcher/core'
import { formatRule } from '@claudeswitcher/core/browser'
import { formatNumber, t } from '../shared/i18n.js'
import type { PendingDecisionView, SessionFacts } from '@claudeswitcher/daemon'
import { useEffect, useMemo, useState, type JSX, type RefObject } from 'react'
import { ALLOW_DECISION } from '../shared/auto-accept.js'
import { errorMessage } from '../shared/error-message.js'
import {
  ACTION_BUTTONS,
  appRuleScopeText,
  buttonsFor,
  DENY_BUTTON,
  isRuleAction,
  offersAppRule,
  isTypingTarget,
  isUnreadableQuestion,
  readDecideResult,
  ruleDecision,
  ruleGroupTitle,
  ruleScopeLabel,
  ruleScopeText,
  shortcutFor,
  type ActionButton,
  type DecisionAction,
  type RuleAction,
} from './decision-actions.js'
import { DecisionContent } from './DecisionContent.js'
import type { FormDraft } from './form-draft.js'
import type { QuestionDraft } from './question-form.js'
import { formKeyDown } from './form-keys.js'
import { FormPanel } from './FormPanel.js'
import { JumpButton } from './JumpButton.js'
import { armUntil, isArmed, shortcutAllowed, type KeyHistory } from './key-guard.js'
import { PlanPanel } from './PlanPanel.js'
import { QuestionForm, type QuestionFocus } from './QuestionForm.js'
import { RuleEditor } from './RuleEditor.js'
import { SourceLabel } from './SourceLabel.js'
import type { AgentLabel } from './agent-label.js'
import { ruleEditorSeed, suggestionTooltip } from './rule-editor.js'
import { requestFacts, type RequestSource } from '../shared/request-source.js'
import { promptOnlyMessage, releasedMessage, unreadableMessage } from './session-marker.js'
import { showsSummary, summaryView } from './summary-view.js'

type Mode = 'buttons' | 'deny' | RuleAction

interface Props {
  decision: PendingDecisionView
  /** Where the request comes from (shared/request-source.ts `requestSource`); emphasised when it stands out. */
  source: RequestSource
  /**
   * The registry facts of the request's session (its `SessionView.cwd` and `entrypoint`), for "Itt
   * mindig" (`offersAppRule`, and its editor's checks); `undefined` for a row without a session.
   */
  session: SessionFacts | undefined
  /** The model and the effort of the session's main agent after the source (agent-label.ts `agentLabel`), whichever agent asks. */
  sourceAgent: AgentLabel | undefined
  /** The requesting subagent's label in the header (format.ts `subagentLabel`); absent for the main session. */
  agentLabel: string | undefined
  /** Whether the session has a Remote Control connection (session-marker.ts `hasRemoteControl`): it picks the released request's text. */
  remoteControl: boolean
  /** App's key history: the overlay's appearance and the last keystroke in a text field (key-guard.ts). */
  keyHistory: RefObject<KeyHistory>
  /** The question form's or an MCP server's form's focus, for App's Tab and show (`QuestionForm`, `FormPanel`); `null` while no form shows. */
  questionFocus: RefObject<QuestionFocus | null>
  /** When the user opened this `link` request's link from here (App's `openedLinks`); else `undefined`. */
  linkOpenedAt: number | undefined
  /** What the user has typed into this `form` request so far (App keeps it), and where a change goes. */
  formDraft: FormDraft | undefined
  onFormDraft: (draft: FormDraft) => void
  /** The answers given to this `question` request so far, likewise. */
  questionDraft: QuestionDraft | undefined
  onQuestionDraft: (draft: QuestionDraft) => void
  /** The main process opened the request's link in the browser: App marks the request. */
  onLinkOpened: () => void
  /** The daemon accepted the decision: from this App steps the selection or hides the overlay. */
  onDecided: () => void
  /** Jumps to the session's window (VS Code or its terminal): the native prompt is there all along. */
  onJump: () => void
}

/**
 * The decision panel of one pending request. The daemon checks and forwards the decision through
 * the main process; on success the next state removes the request, and the panel disappears.
 */
export function DecisionPanel({
  decision,
  source,
  session,
  sourceAgent,
  agentLabel,
  remoteControl,
  keyHistory,
  questionFocus,
  linkOpenedAt,
  formDraft,
  onFormDraft,
  questionDraft,
  onQuestionDraft,
  onLinkOpened,
  onDecided,
  onJump,
}: Props): JSX.Element {
  const [mode, setMode] = useState<Mode>('buttons')
  const [denyText, setDenyText] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  // "Itt mindig" only where it can work (decision-actions.ts `offersAppRule`); its letter too.
  const appRule = offersAppRule(decision, source, session?.cwd)

  const linkOpened = linkOpenedAt !== undefined

  /** Sends a call to the main process; each answers a `DecideOutcome`. `done` runs when it was accepted. */
  async function send(call: () => Promise<unknown>, done: () => void = onDecided): Promise<void> {
    setBusy(true)
    setError(undefined)
    try {
      const result = readDecideResult(await call())
      if (result.ok) done()
      else setError(result.reason)
    } catch (caught: unknown) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  function submit(choice: UserDecision): Promise<void> {
    return send(() => window.claudeswitcher.decide(decision.id, choice))
  }

  function run(action: DecisionAction): void {
    switch (action) {
      case 'allow':
        void submit(ALLOW_DECISION)
        return
      case 'session-edits':
        void submit({ type: 'allow-session-edits' })
        return
      case 'link-open':
      case 'link-again':
        // By the id: main reads the link from its own copy of the request (`main/link-request.ts`).
        void send(() => window.claudeswitcher.openLink(decision.id), onLinkOpened)
        return
      case 'link-done':
        void submit(ALLOW_DECISION)
        return
      case 'link-decline':
        void submit({ type: 'deny', message: '' })
        return
      case 'rule-app':
        if (appRule) setMode(action)
        return
      case 'deny':
      case 'rule-session':
      case 'rule-project':
      case 'rule-machine':
        setMode(action)
        return
    }
  }

  // Arming: the panel mounts again for every request (App's `key={decision.id}`), so this restarts
  // on every new request. The overlay's appearance re-arms it through `keyHistory`, and opening a
  // link does too: A is "done" from then on, so a double A must not press it.
  const [mountArmedAt] = useState(() => armUntil(Date.now()))
  function armedAt(): number {
    return Math.max(mountArmedAt, keyHistory.current.shownArmedAt, linkOpenedAt === undefined ? 0 : armUntil(linkOpenedAt))
  }
  // The allowing buttons are disabled until armed: the second half of a double click lands on the
  // same spot and would press the next request's button. Deny, jump and cancel work unarmed too.
  const armed = isArmed(armedAt(), Date.now())
  const [, rerenderWhenArmed] = useState(0)
  useEffect(() => {
    const wait = armedAt() - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(() => {
      rerenderWhenArmed((count) => count + 1)
    }, wait)
    return () => {
      clearTimeout(timer)
    }
  })

  // The key letters. They have no effect with an open form, while a request is in flight, and on a
  // released request; the other conditions (repeat, modifiers, text field, arming, the pause after
  // typing) are in key-guard.ts.
  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (decision.released || busy || mode !== 'buttons') return
      const key = {
        repeat: event.repeat,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        typingTarget: isTypingTarget(event.target),
      }
      const clock = { armedAt: armedAt(), lastTypedAt: keyHistory.current.lastTypedAt, now: Date.now() }
      if (!shortcutAllowed(key, clock)) return
      const action = shortcutFor(decision.kind, event.key, decision.readable && decision.promptOnly !== true, appRule, linkOpened)
      if (action === undefined) return
      event.preventDefault()
      run(action)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  })

  function jumpRow(text: string): JSX.Element {
    return (
      <div className="decision-row">
        <span className="muted">{text}</span>
        <JumpButton host={source.host} onJump={onJump} />
      </div>
    )
  }

  /**
   * One button of the table (decision-actions.ts `ACTION_BUTTONS`). `title` and `kbdClass` are for
   * the rule buttons' suggestion mark, `label` for their short label in the rule box.
   */
  function actionButton(button: ActionButton, title?: string, kbdClass?: string, label = button.label): JSX.Element {
    return (
      <button
        key={button.action}
        type="button"
        disabled={busy || (button.needsArming && !armed)}
        title={title}
        onClick={() => {
          run(button.action)
        }}
      >
        <kbd className={kbdClass}>{button.key.toUpperCase()}</kbd>
        {` ${label}`}
      </button>
    )
  }

  function body(): JSX.Element {
    if (decision.released) return jumpRow(t('decision.released', { where: releasedMessage(remoteControl, source.host) }))

    if (mode === 'deny') {
      return (
        <form
          className="decision-row"
          onKeyDown={formKeyDown(() => {
            setMode('buttons')
          })}
          onSubmit={(event) => {
            event.preventDefault()
            void submit({ type: 'deny', message: denyText })
          }}
        >
          <input
            autoFocus
            className="grow"
            value={denyText}
            placeholder={t('decision.denyReason')}
            onChange={(event) => {
              setDenyText(event.target.value)
            }}
          />
          <button type="submit" disabled={busy}>
            {DENY_BUTTON.label}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('buttons')
            }}
          >
            {t('decision.cancel')}
          </button>
        </form>
      )
    }

    if (mode !== 'buttons') {
      const action = mode
      const seed = ruleEditorSeed(decision.suggestedRules)
      const cancel = (): void => {
        setMode('buttons')
      }
      if (action === 'rule-app') {
        // Opened only while `appRule` holds, which needs the session; the guard keeps the type honest.
        if (session === undefined) return jumpRow(t('appRule.refusal.session-unknown'))
        // The rules only: main takes the folder from the session itself (main `app-rule-allow.ts`).
        return (
          <RuleEditor
            initial={seed.text}
            multilineSuggestions={seed.multiline}
            scope={{ kind: 'app', request: decision, session }}
            busy={busy}
            host={source.host}
            onSubmit={(rules) => {
              void send(() => window.claudeswitcher.allowWithAppRule(decision.id, rules.map(formatRule)))
            }}
            onCancel={cancel}
          />
        )
      }
      return (
        <RuleEditor
          initial={seed.text}
          multilineSuggestions={seed.multiline}
          scope={{ kind: 'claude', action }}
          busy={busy}
          host={source.host}
          onSubmit={(rules) => {
            void submit(ruleDecision(action, rules))
          }}
          onCancel={cancel}
        />
      )
    }

    // An unreadable command, file or URL: the core would reject allowing anyway. The row must not be
    // a dead end: denying works, and the native prompt is there, in VS Code or in the terminal. The
    // same for a tool Claude Code lets only that prompt allow: an allow from here would be lost.
    if (!decision.readable || decision.promptOnly === true) {
      return (
        <div className="decision-row">
          <span className="muted">{decision.readable ? promptOnlyMessage(source.host) : unreadableMessage(source.host)}</span>
          {actionButton(DENY_BUTTON)}
          <JumpButton host={source.host} onJump={onJump} />
        </div>
      )
    }

    switch (decision.kind) {
      case 'tool': {
        // Claude Code's suggestion fills the editor of every rule button, so each gets a mark: the key
        // letter is inverted (orange background). The rule buttons sit in one box, its title above
        // them, and show only their scope, so the row stays on one line; each tooltip says the full
        // scope first, then the suggested rule.
        const suggestion = suggestionTooltip(decision.suggestedRules)
        const ruleKey = suggestion === undefined ? undefined : 'suggested'
        const buttons = buttonsFor('tool', appRule)
        return (
          <div className="decision-row with-rules">
            {buttons.filter((button) => !isRuleAction(button.action)).map((button) => actionButton(button))}
            <div className="rule-group" role="group" aria-label={ruleGroupTitle()}>
              <span className="rule-group-title">{ruleGroupTitle()}</span>
              <div className="rule-group-buttons">
                {buttons.map((button) => {
                  const action = button.action
                  if (!isRuleAction(action)) return null
                  const scope = action === 'rule-app' ? appRuleScopeText(session?.cwd ?? '') : ruleScopeText(action)
                  const title = [scope, suggestion].filter((line) => line !== undefined).join('\n')
                  return actionButton(button, title, ruleKey, ruleScopeLabel(action))
                })}
              </div>
            </div>
            {/* The same as R on the row: the rules tab on the session's project (main reads its folder). Only for a session the registry lists. */}
            {session !== undefined && (
              <button
                type="button"
                className="rule-link"
                title={t('decision.rulesLinkTitle')}
                onClick={() => {
                  void window.claudeswitcher.openRules(decision.sessionId)
                }}
              >
                {t('decision.rulesLink')}
              </button>
            )}
          </div>
        )
      }
      case 'edit':
        return <div className="decision-row">{ACTION_BUTTONS.edit.map((button) => actionButton(button))}</div>
      case 'link':
        // The jump hands the request over (main `handOverElicitations`), so Claude Code's own card is there.
        return (
          <div className="decision-row">
            {buttonsFor('link', false, linkOpened).map((button) => actionButton(button))}
            <JumpButton host={source.host} onJump={onJump} />
          </div>
        )
      case 'form':
        return (
          <FormPanel
            message={decision.summary}
            fields={decision.fields ?? []}
            draft={formDraft}
            onDraft={onFormDraft}
            busy={busy}
            armed={armed}
            host={source.host}
            focus={questionFocus}
            onSubmit={(content) => {
              void submit({ type: 'fill', content })
            }}
            onDecline={() => {
              run('link-decline')
            }}
            onJump={onJump}
          />
        )
      case 'question':
        // An unreadable question cannot be answered (the daemon would reject it too), but the row
        // must not be a dead end: the native prompt is there (VS Code or terminal), or the session
        // gets a deny with a message.
        if (isUnreadableQuestion(decision)) {
          return (
            <div className="decision-row">
              <span className="muted">{t('decision.questionUnreadable')}</span>
              {/* No key letter: a question has no shortcuts (`ACTION_BUTTONS.question`). */}
              <button type="button" disabled={busy} onClick={() => { setMode('deny') }}>
                {DENY_BUTTON.label}
              </button>
              <JumpButton host={source.host} onJump={onJump} />
            </div>
          )
        }
        return (
          <QuestionForm
            questions={decision.questions}
            draft={questionDraft}
            onDraft={onQuestionDraft}
            busy={busy}
            focus={questionFocus}
            onSubmit={(answers) => {
              void submit({ type: 'answer', answers })
            }}
          />
        )
      case 'plan':
        return (
          <PlanPanel
            plan={decision.plan}
            busy={busy}
            host={source.host}
            onReject={(feedback) => {
              void submit({ type: 'deny', message: feedback })
            }}
            onJump={onJump}
          />
        )
    }
  }

  // Memoised on the request, so the App's re-render every second (for its clocks) does not format
  // it again. The header shows its line count, `DecisionContent` its text; neither shows while the
  // question form or the plan panel below shows the content itself (`showsSummary`).
  const summary = useMemo(() => (showsSummary(decision) ? summaryView(decision.summary) : undefined), [decision])

  // For a question, a form and a plan the action area itself is long (questions, fields, plan text): there its
  // inside scrolls, and the submit buttons stay at the bottom.
  const facts = requestFacts(decision)

  const fill = decision.kind === 'question' || decision.kind === 'plan' || decision.kind === 'form'

  // The header on top, the action area at the bottom, the scrollable content between them: even
  // with a long command the user does not have to scroll to the buttons.
  return (
    <section className="decision">
      <header className="decision-head">
        <span className="decision-kind">{t(`decision.kind.${decision.kind}`)}</span>
        <span className="decision-tool">{decision.toolName}</span>
        {summary !== undefined && summary.lines > 1 && (
          <span className="decision-lines">{t('decision.lines', { count: summary.lines, shown: formatNumber(summary.lines) })}</span>
        )}
        {agentLabel !== undefined && (
          <span className="decision-agent" title={agentLabel}>
            {agentLabel}
          </span>
        )}
      </header>
      <DecisionContent decision={decision} summary={summary} host={source.host} />
      <p className="decision-source">
        <SourceLabel source={source} agent={sourceAgent} />
        {facts !== undefined && <span className="muted" title={facts}>{facts}</span>}
      </p>
      <div className={fill ? 'decision-actions fill' : 'decision-actions'}>
        {body()}
        {error !== undefined && <p className="decision-error">{error}</p>}
      </div>
    </section>
  )
}
