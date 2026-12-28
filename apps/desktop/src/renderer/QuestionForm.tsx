import type { AskQuestion } from '@claudeswitcher/core'
import { t } from '../shared/i18n.js'
import { useEffect, useId, useRef, useState, type JSX, type KeyboardEvent, type RefObject } from 'react'
import { SUBMIT_CHORD_LABEL } from './decision-actions.js'
import {
  buildAnswers,
  initialFormState,
  isAnswered,
  isComplete,
  questionTabLabel,
  setOtherText,
  toggleOption,
  type FormState,
  type QuestionDraft,
} from './question-form.js'
import {
  initialCursor,
  nextUnanswered,
  otherCursor,
  questionKeyCommand,
  stepQuestion,
  type QuestionCommand,
  type QuestionPlace,
} from './question-keys.js'

/** The form, for App's keys: Tab from the list enters it, Ctrl+Enter there sends it, a new show of the overlay leaves it. */
export interface QuestionFocus {
  /** Moves the focus onto the active question's cursor (its option box, or its free text field). */
  enter: () => void
  /** Takes the focus out of the form, if it is inside: the list's keys act again. */
  leave: () => void
  /** Ctrl+Enter with the focus outside: sends as from inside; what cannot be sent yet gets the focus instead. */
  submit: () => void
}

interface Props {
  questions: readonly AskQuestion[]
  /** The answers given before the panel was last gone (another row, a peek); App keeps them. */
  draft: QuestionDraft | undefined
  onDraft: (draft: QuestionDraft) => void
  busy: boolean
  onSubmit: (answers: Record<string, string>) => void
  /** Filled while the form is shown, `null` otherwise. */
  focus: RefObject<QuestionFocus | null>
}

/** A click on a tab or an option does not take the focus: from the list, the list's keys keep working. */
function keepFocus(event: { preventDefault: () => void }): void {
  event.preventDefault()
}

/**
 * The session's questions, one at a time, with a tab per question above it when there are several.
 * It cannot be sent until every question has an answer. The keys are in question-keys.ts
 * (`questionKeyCommand`); every key pressed inside the form stays in it (`onKeyDown`).
 */
export function QuestionForm({ questions, draft, onDraft, busy, onSubmit, focus }: Props): JSX.Element {
  const [state, setState] = useState(() => draft?.state ?? initialFormState(questions))
  const [active, setActive] = useState(draft?.active ?? 0)
  const [cursor, setCursor] = useState(() => {
    const shown = questions[active]
    return shown === undefined ? 0 : initialCursor(shown, state)
  })
  // Bumped when the focus has to follow the cursor (`requestFocus`); the effect below moves it.
  const [focusRequest, setFocusRequest] = useState(0)
  const form = useRef<HTMLFormElement | null>(null)
  const optionBox = useRef<HTMLDivElement | null>(null)
  const list = useRef<HTMLDivElement | null>(null)
  const otherField = useRef<HTMLInputElement | null>(null)
  const idPrefix = useId()
  const complete = isComplete(questions, state)
  const question = questions[active]

  // Kept at every change, so whatever takes the panel away loses no answer.
  useEffect(() => {
    onDraft({ state, active })
  }, [state, active])

  function focusCursor(): void {
    if (question !== undefined && cursor === otherCursor(question)) {
      otherField.current?.focus()
      return
    }
    // The focus is on the whole box, so the browser would not scroll to the option the cursor is on.
    optionBox.current?.focus({ preventScroll: true })
    optionBox.current?.children[cursor]?.scrollIntoView({ block: 'nearest' })
  }

  /** The focus follows the cursor after the next render, but only if it is in the form already. */
  function requestFocus(): void {
    if (form.current?.contains(document.activeElement) === true) setFocusRequest((count) => count + 1)
  }

  // Another question starts at its top. Before the effect below, which scrolls on to its cursor.
  useEffect(() => {
    if (list.current !== null) list.current.scrollTop = 0
  }, [active])

  useEffect(() => {
    if (focusRequest > 0) focusCursor()
  }, [focusRequest])

  useEffect(() => {
    focus.current = {
      enter: focusCursor,
      leave: () => {
        const element = document.activeElement
        if (element instanceof HTMLElement && form.current?.contains(element) === true) element.blur()
      },
      submit: () => {
        if (complete) send()
        else focusCursor()
      },
    }
    return () => {
      focus.current = null
    }
  })

  /** Opens the question at `index` with its cursor at its start; the same question stays as it is. */
  function open(index: number, nextState: FormState): void {
    const target = questions[index]
    if (index === active || target === undefined) return
    setActive(index)
    setCursor(initialCursor(target, nextState))
    requestFocus()
  }

  /** Sends the answers of `answers` (the state as it is after the key), if every question is answered. */
  function send(answers: FormState = state): void {
    if (isComplete(questions, answers) && !busy) onSubmit(buildAnswers(questions, answers))
  }

  function run(command: QuestionCommand): void {
    if (question === undefined) return
    switch (command.type) {
      case 'cursor':
        setCursor(command.to)
        requestFocus()
        return
      case 'question':
        open(stepQuestion(active, command.step, questions.length), state)
        return
      case 'select': {
        const option = question.options[command.option]
        if (option === undefined) return
        const nextState = toggleOption(state, question, option.label)
        setState(nextState)
        setCursor(command.option)
        requestFocus()
        if (command.finish === true && isComplete(questions, nextState)) send(nextState)
        else if (command.moveOn) open(nextUnanswered(questions, nextState, active), nextState)
        return
      }
      case 'move-on':
        if (command.finish === true && isComplete(questions, state)) send()
        else open(nextUnanswered(questions, state, active), state)
        return
      case 'submit':
        send()
        return
      case 'leave': {
        const element = document.activeElement
        if (element instanceof HTMLElement) element.blur()
        return
      }
      case 'ignore':
        return
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>): void {
    // Every key pressed inside the form is the form's: neither App's window handler (the list's
    // Enter, Delete, Backspace, Space, T, / and Ctrl+K, and Esc hiding the overlay) nor the decision
    // panel's key letters see it: React handles it at its root, before the event reaches the window.
    event.stopPropagation()
    if (question === undefined) return
    const place: QuestionPlace =
      event.target === optionBox.current ? 'options' : event.target === otherField.current ? 'other' : 'elsewhere'
    const command = questionKeyCommand(event, place, question, cursor)
    if (command === undefined) return
    event.preventDefault()
    run(command)
  }

  return (
    <form
      ref={form}
      className="question-form"
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      {questions.length > 1 && (
        <div className="question-tabs" role="tablist">
          {questions.map((item, index) => {
            const answered = isAnswered(item, state)
            return (
              <button
                key={item.question}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={index === active}
                className={`question-tab${index === active ? ' active' : ''}${answered ? ' answered' : ''}`}
                title={item.question}
                onMouseDown={keepFocus}
                onClick={() => {
                  open(index, state)
                }}
              >
                <span className="question-tab-mark">{answered ? '✓' : '○'}</span> {questionTabLabel(item, index)}
              </button>
            )
          })}
        </div>
      )}
      {/* The question scrolls, the submit button stays at the bottom (see DecisionPanel). */}
      {question !== undefined && (
        <div ref={list} className="question-list">
          {questions.length === 1 && question.header !== undefined && question.header.trim() !== '' && (
            <p className="question-header">{question.header}</p>
          )}
          <p className="question-text">{question.question}</p>
          {/* The focus sits on this box while the cursor is on an option; the cursor is drawn, not focused. */}
          <div
            ref={optionBox}
            className="question-options"
            role={question.multiSelect ? 'group' : 'radiogroup'}
            aria-label={question.question}
            aria-activedescendant={cursor < otherCursor(question) ? `${idPrefix}-${String(cursor)}` : undefined}
            tabIndex={0}
          >
            {question.options.map((option, index) => {
              const selected = state[question.question]?.selected.includes(option.label) ?? false
              return (
                <div
                  key={option.label}
                  id={`${idPrefix}-${String(index)}`}
                  role={question.multiSelect ? 'checkbox' : 'radio'}
                  aria-checked={selected}
                  className={`option${selected ? ' selected' : ''}${index === cursor ? ' cursor' : ''}`}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    run({ type: 'select', option: index, moveOn: !question.multiSelect })
                  }}
                >
                  <span className="option-mark">{question.multiSelect ? (selected ? '☑' : '☐') : selected ? '◉' : '○'}</span>
                  <span className="option-label">
                    {index < 9 && <span className="option-number">{`${String(index + 1)}.`}</span>} {option.label}
                  </span>
                  {option.description !== undefined && <span className="option-description">{option.description}</span>}
                </div>
              )
            })}
          </div>
          <input
            ref={otherField}
            className="other"
            placeholder={t('question.other')}
            value={state[question.question]?.other ?? ''}
            onFocus={() => {
              setCursor(otherCursor(question))
            }}
            onChange={(event) => {
              const text = event.target.value
              setState((current) => setOtherText(current, question, text))
            }}
          />
        </div>
      )}
      <div className="decision-row">
        <button type="submit" disabled={!complete || busy}>
          <kbd>{SUBMIT_CHORD_LABEL}</kbd> {t('question.submit')}
        </button>
      </div>
    </form>
  )
}
