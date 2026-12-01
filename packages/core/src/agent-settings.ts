import { isRecord } from './guards.js'

/**
 * The field names of the model and the thinking level ("effort") an `assistant` record of the
 * transcript carries, the one home of them. Measured 2026-12-01 (Claude Code 2.1.259 to 2.1.332,
 * design doc "The model and the effort"): `message.model` is the model that wrote the answer
 * (`claude-opus-5-5`), and the top-level `effort` its thinking level (`medium`), on every version.
 * `requestedModel` (none up to 2.1.294, sometimes with a `[1m]` suffix) and `perTurnEffort` (missing
 * or `null` on some records up to 2.1.291, else equal to `effort`) are not read. A subagent's
 * records carry `isSidechain: true`; they live in the subagent's own file, and the main files had none.
 */
const RECORD = {
  assistant: 'assistant',
  message: 'message',
  model: 'model',
  effort: 'effort',
  isSidechain: 'isSidechain',
} as const

/**
 * The `message.model` of the records Claude Code writes itself rather than a model: an API error or
 * the usage limit (`usage-limit.ts`). They carry no `effort`.
 */
export const SYNTHETIC_MODEL = '<synthetic>'

/** Whether the record belongs to a subagent's side chain rather than to the session's main agent. */
export function isSidechainRecord(rec: Record<string, unknown>): boolean {
  return rec[RECORD.isSidechain] === true
}

/**
 * The model and the effort of the main agent from one transcript record (see `RECORD`), raw, or
 * `undefined` when the record is not an `assistant` record of the main agent with a real model (a
 * synthetic record, a side chain's record, or one without `message.model`). `effort` is absent when
 * the record has none.
 */
export function agentSettingsOf(rec: Record<string, unknown>): { model: string; effort: string | undefined } | undefined {
  if (rec['type'] !== RECORD.assistant || isSidechainRecord(rec)) return undefined
  const message = rec[RECORD.message]
  const model = isRecord(message) ? message[RECORD.model] : undefined
  if (typeof model !== 'string' || model === '' || model === SYNTHETIC_MODEL) return undefined
  const effort = rec[RECORD.effort]
  return { model, effort: typeof effort === 'string' && effort !== '' ? effort : undefined }
}
