import type { SessionActivity } from '@claudeswitcher/core'
import { t } from '../shared/i18n.js'
import { capitalized } from '../shared/text-case.js'

/**
 * A model id as Claude Code writes it in `message.model` (core `agent-settings.ts`): `claude-`, the
 * family, the major version, an optional minor version and an optional date (`claude-opus-5-5`,
 * `claude-opus-5`, `claude-haiku-4-5-20251001`).
 */
const MODEL_ID = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/

/**
 * The model's short name for the GUI: `claude-opus-5-5` → `Opus 5.5`, `claude-sonnet-5-5-20261001`
 * → `Sonnet 5.5`, `claude-opus-5` → `Opus 5`. An id that does not fit `MODEL_ID` is shown raw.
 */
export function shortModelName(id: string): string {
  const match = MODEL_ID.exec(id)
  const family = match?.[1]
  const major = match?.[2]
  if (family === undefined || major === undefined) return id
  const minor = match?.[3]
  return `${capitalized(family)} ${major}${minor === undefined ? '' : `.${minor}`}`
}

/** The text beside the source label and its tooltip (`agentLabel`). */
export interface AgentLabel {
  text: string
  title: string
}

/**
 * The model and the effort of the session's main agent as the source line shows them after the
 * source label (`Opus 5.5 · medium`), with the raw model id in the tooltip. The effort is Claude
 * Code's own word, not translated. Only the model when there is no effort; `undefined` without a
 * model, so nothing is added.
 */
export function agentLabel(activity: Pick<SessionActivity, 'model' | 'effort'> | undefined): AgentLabel | undefined {
  const model = activity?.model
  if (model === undefined || model === '') return undefined
  const name = shortModelName(model)
  const effort = activity?.effort
  const text = effort === undefined || effort === '' ? name : t('source.modelEffort', { model: name, effort })
  return { text, title: t('source.agentTitle', { model }) }
}
