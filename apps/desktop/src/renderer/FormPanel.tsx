import type { FormContent, FormField } from '@claudeswitcher/core'
import { useEffect, useId, useRef, useState, type JSX, type KeyboardEvent, type RefObject } from 'react'
import { t } from '../shared/i18n.js'
import type { SessionHost } from '../shared/request-source.js'
import { isSubmitChord, SUBMIT_CHORD_LABEL } from './decision-actions.js'
import { draftChoices, draftText, filledForm, initialDraft, toggleChoice, type FormDraft } from './form-draft.js'
import { JumpButton } from './JumpButton.js'
import type { QuestionFocus } from './QuestionForm.js'

interface Props {
  /** The server's message. */
  message: string
  fields: readonly FormField[]
  /** What the user typed before the panel was last gone (another row, a new show); App keeps it. */
  draft: FormDraft | undefined
  onDraft: (draft: FormDraft) => void
  busy: boolean
  /** The panel's arming (key-guard.ts): a double click meant for the request before must not send or decline. */
  armed: boolean
  host: SessionHost
  /** Filled while the form is shown, `null` otherwise, for App's keys (`QuestionFocus`). */
  focus: RefObject<QuestionFocus | null>
  onSubmit: (content: FormContent) => void
  onDecline: () => void
  onJump: () => void
}

/** The type of a text field's control. */
function inputType(field: Extract<FormField, { type: 'text' }>): string {
  switch (field.format) {
    case 'date':
      return 'date'
    case 'date-time':
      return 'datetime-local'
    // The browser's own checks are off (`noValidate`): these two need nothing but a text field.
    case 'email':
    case 'uri':
    case undefined:
      return 'text'
  }
}

/**
 * An MCP server's form (the kind `form`): every field of its schema, with the server's defaults. It
 * can be sent any time; what does not fit is then named under each bad field at once, and the marks
 * follow the typing from there. The keys: Tab moves between the fields, Enter goes to the next one
 * and sends on the last, Ctrl+Enter sends from anywhere, Esc goes back to the list with the text kept.
 */
export function FormPanel({ message, fields, draft: kept, onDraft, busy, armed, host, focus, onSubmit, onDecline, onJump }: Props): JSX.Element {
  const [draft, setDraft] = useState(() => kept ?? initialDraft(fields))
  // The problems show only from the first try to send: an empty form is not a wrong one yet.
  const [tried, setTried] = useState(false)
  const form = useRef<HTMLFormElement | null>(null)
  const idPrefix = useId()
  const { content, problems } = filledForm(fields, draft)

  /** The boxes of the fields, in order. */
  function boxes(): HTMLElement[] {
    return [...(form.current?.querySelectorAll<HTMLElement>('.form-field') ?? [])]
  }

  function focusField(index: number): void {
    boxes()[index]?.querySelector<HTMLElement>('input, select')?.focus()
  }

  useEffect(() => {
    focus.current = {
      enter: () => {
        if (fields.length > 0) focusField(0)
        else form.current?.querySelector('button')?.focus()
      },
      leave: () => {
        const element = document.activeElement
        if (element instanceof HTMLElement && form.current?.contains(element) === true) element.blur()
      },
      submit: send,
    }
    return () => {
      focus.current = null
    }
  })

  function change(next: FormDraft): void {
    setDraft(next)
    onDraft(next)
  }

  function send(): void {
    if (busy || !armed) return
    if (problems.size === 0) {
      onSubmit(content)
      return
    }
    setTried(true)
    focusField(fields.findIndex((field) => problems.has(field.key)))
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>): void {
    // As in the question form: the list's keys and the panel's letters see no key pressed in here.
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      return
    }
    if (isSubmitChord(event)) {
      event.preventDefault()
      if (!event.repeat) send()
      return
    }
    // On a button Enter presses it. A held Enter must not run through the fields and send.
    if (event.key !== 'Enter' || !(event.target instanceof HTMLElement) || event.target.tagName === 'BUTTON') return
    event.preventDefault()
    if (event.repeat) return
    const at = boxes().findIndex((box) => box.contains(event.target as HTMLElement))
    if (at === fields.length - 1) send()
    else focusField(at + 1)
  }

  function control(field: FormField, id: string, described: { 'aria-describedby'?: string; 'aria-invalid'?: true }): JSX.Element {
    const setValue = (value: string | boolean): void => {
      change(new Map(draft).set(field.key, value))
    }
    switch (field.type) {
      case 'text':
      case 'number':
        return (
          <input
            id={id}
            type={field.type === 'text' ? inputType(field) : 'text'}
            inputMode={field.type === 'number' ? 'decimal' : undefined}
            spellCheck={false}
            value={draftText(draft, field.key)}
            {...described}
            onChange={(event) => {
              setValue(event.target.value)
            }}
          />
        )
      case 'boolean':
        return (
          <input
            id={id}
            type="checkbox"
            checked={draft.get(field.key) === true}
            {...described}
            onChange={(event) => {
              setValue(event.target.checked)
            }}
          />
        )
      case 'choice':
        return (
          <select
            id={id}
            value={draftText(draft, field.key)}
            {...described}
            onChange={(event) => {
              setValue(event.target.value)
            }}
          >
            <option value="">{t('form.choose')}</option>
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        )
      case 'choices':
        return (
          <div className="form-choices" role="group" aria-labelledby={`${id}-label`} {...described}>
            {field.options.map((option) => (
              <label key={option.value}>
                <input
                  type="checkbox"
                  checked={draftChoices(draft, field.key).includes(option.value)}
                  onChange={() => {
                    change(toggleChoice(draft, field, option.value))
                  }}
                />{' '}
                {option.label}
              </label>
            ))}
          </div>
        )
    }
  }

  return (
    <form
      ref={form}
      className="form-panel"
      noValidate
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      {/* The fields scroll, the buttons stay at the bottom (see DecisionPanel). */}
      <div className="question-list">
        <p className="question-text">{message}</p>
        {fields.map((field, index) => {
          const id = `${idPrefix}-${String(index)}`
          const problem = tried ? problems.get(field.key) : undefined
          const notes = [field.description === undefined ? '' : `${id}-note`, problem === undefined ? '' : `${id}-problem`].filter(Boolean)
          const described = {
            ...(notes.length > 0 ? { 'aria-describedby': notes.join(' ') } : {}),
            ...(problem === undefined ? {} : { 'aria-invalid': true as const }),
          }
          return (
            <div key={field.key} className={`form-field ${field.type}${problem === undefined ? '' : ' wrong'}`}>
              <label id={`${id}-label`} htmlFor={field.type === 'choices' ? undefined : id}>
                {field.title}
                {!field.required && field.type !== 'boolean' && <span className="muted"> {t('form.optional')}</span>}
              </label>
              {control(field, id, described)}
              {field.description !== undefined && (
                <p id={`${id}-note`} className="form-note">
                  {field.description}
                </p>
              )}
              {problem !== undefined && (
                <p id={`${id}-problem`} className="form-problem">
                  {problem}
                </p>
              )}
            </div>
          )
        })}
      </div>
      <div className="decision-row">
        <button type="submit" disabled={busy || !armed}>
          <kbd>{SUBMIT_CHORD_LABEL}</kbd> {t('form.submit')}
        </button>
        <button type="button" disabled={busy || !armed} onClick={onDecline}>
          {t('action.link-decline')}
        </button>
        <JumpButton host={host} onJump={onJump} />
      </div>
    </form>
  )
}
