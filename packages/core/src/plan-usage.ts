import { flatText, isRecord, truncate } from './guards.js'
import type { PlanUsage, PlanUsageWindow } from './types.js'
import { USAGE_LIMIT_KIND } from './usage-limit.js'

/**
 * The fields of the JSON Claude Code writes to a statusLine command's stdin that the app reads, the
 * one home of these names. Measured on 2.1.332 (2026-12-01, a terminal session on Windows): the
 * stdin has `rate_limits` only after the session's first API reply, then
 * `{ "five_hour": { "used_percentage": 7, "resets_at": 1796168400 }, "seven_day": { … } }`, with
 * `resets_at` in Unix seconds; `model.display_name` was `"Opus 5.5"`. The two window keys are the
 * same raw strings as the transcript's limit kinds (`USAGE_LIMIT_KIND`). Design doc, "The plan usage
 * from the statusLine".
 */
const INPUT = {
  rateLimits: 'rate_limits',
  fiveHour: USAGE_LIMIT_KIND.fiveHour,
  sevenDay: USAGE_LIMIT_KIND.sevenDay,
  usedPercentage: 'used_percentage',
  resetsAt: 'resets_at',
  model: 'model',
  modelName: 'display_name',
} as const

/** The largest time a `Date` can hold (epoch ms); a later `resets_at` is not a time. */
const MAX_DATE_MS = 8.64e15

/** The longest model name the reply line takes from the input; a longer one is cut (`truncate`). */
const MODEL_NAME_MAX = 40

/**
 * One window of `rate_limits`, checked: `used_percentage` a finite number not below 0, `resets_at`
 * a positive finite number of seconds that a `Date` can hold. Anything else drops the window. A
 * percentage above 100 is kept as reported: the value at the limit was not measured.
 */
function windowOf(raw: unknown): PlanUsageWindow | undefined {
  if (!isRecord(raw)) return undefined
  const used = raw[INPUT.usedPercentage]
  const seconds = raw[INPUT.resetsAt]
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return undefined
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return undefined
  const resetsAt = seconds * 1000
  return resetsAt <= MAX_DATE_MS ? { usedPercentage: used, resetsAt } : undefined
}

/**
 * The plan usage of one statusLine input, received at `reportedAt`, or `undefined` when the input
 * has no `rate_limits` (before the session's first API reply) or neither window in it is usable
 * (`windowOf`). Never throws.
 */
export function planUsageOf(input: unknown, reportedAt: number): PlanUsage | undefined {
  if (!isRecord(input)) return undefined
  const limits = input[INPUT.rateLimits]
  if (!isRecord(limits)) return undefined
  const fiveHour = windowOf(limits[INPUT.fiveHour])
  const sevenDay = windowOf(limits[INPUT.sevenDay])
  if (fiveHour === undefined && sevenDay === undefined) return undefined
  return {
    ...(fiveHour === undefined ? {} : { fiveHour }),
    ...(sevenDay === undefined ? {} : { sevenDay }),
    reportedAt,
  }
}

/**
 * The model's name a statusLine input gives (`model.display_name`, for example `Opus 5.5`), on one
 * line and at most `MODEL_NAME_MAX` characters, or `undefined` when it has none.
 */
export function statusLineModelOf(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined
  const model = input[INPUT.model]
  const name = isRecord(model) ? flatText(model[INPUT.modelName]) : undefined
  return name === undefined ? undefined : truncate(name, MODEL_NAME_MAX)
}
