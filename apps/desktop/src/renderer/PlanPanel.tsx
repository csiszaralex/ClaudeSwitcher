import { useState, type JSX } from 'react'
import { t } from '../shared/i18n.js'
import { SUBMIT_CHORD_LABEL } from './decision-actions.js'
import { formKeyDown } from './form-keys.js'
import { useJumpButton } from './JumpButton.js'
import type { SessionHost } from '../shared/request-source.js'

interface Props {
  plan: string | undefined
  busy: boolean
  /** Where the session's own prompt is, for the approval button's text. */
  host: SessionHost
  onReject: (feedback: string) => void
  onJump: () => void
}

/**
 * The plan with its full text. It can be rejected here too, with feedback: the session plans again
 * from it (measured, case K3 in spikes/m2-permission/RESULTS.md). Approving works only at the
 * session's own prompt (in VS Code, or in the terminal of a terminal session): Claude Code ignores
 * an approval given from the hook (three independent measurements, cases K2/K2b/K2c there).
 */
export function PlanPanel({ plan, busy, host, onReject, onJump }: Props): JSX.Element {
  const [feedback, setFeedback] = useState('')
  const canReject = feedback.trim() !== '' && !busy
  // The approval jumps to the session's own prompt, on Enter's release as the other jumps.
  const jumpHandlers = useJumpButton(onJump)

  function reject(): void {
    if (canReject) onReject(feedback)
  }

  return (
    <div className="plan-panel">
      <pre className="plan">{plan ?? t('plan.missing')}</pre>
      <form
        // Esc goes back to the list with the text kept, as from the question form.
        onKeyDown={formKeyDown(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        }, reject)}
        onSubmit={(event) => {
          event.preventDefault()
          reject()
        }}
      >
        <textarea
          rows={2}
          value={feedback}
          placeholder={t('plan.feedback')}
          onChange={(event) => {
            setFeedback(event.target.value)
          }}
        />
        <div className="decision-row">
          <button type="submit" disabled={!canReject}>
            <kbd>{SUBMIT_CHORD_LABEL}</kbd> {t('plan.reject')}
          </button>
          <button type="button" {...jumpHandlers}>
            {t('plan.approveAt', { where: host.inside })}
          </button>
        </div>
      </form>
    </div>
  )
}
