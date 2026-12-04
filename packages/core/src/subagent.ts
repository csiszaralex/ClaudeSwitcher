/**
 * The subagents' files beside the session transcript (measured, Claude Code 2.1.30x, 2026-10-21):
 *
 *   projects/<project>/<sessionId>/subagents/agent-<agentId>.jsonl      ← the subagent's transcript
 *   projects/<project>/<sessionId>/subagents/agent-<agentId>.meta.json  ← type, description, finished
 *
 * An undocumented format. This module is IO-free: the daemon reads, this module parses and picks.
 */

import { isTurnEnd } from './cross-session.js'
import { flatText, isRecord, parseRecordLine } from './guards.js'

/**
 * How long a subagent counts as active after its last transcript write when it is not finished
 * (`subagentFinished`; a resumed subagent too). A crashed subagent (or one run by an older version)
 * never writes `finished`, and without this it would "run" forever, and its open turn
 * (`subagentTurnOpen`) would keep the session working. 5 minutes: a subagent writes nothing during
 * a long Bash or build run and should not disappear meanwhile; one silent for longer is no longer of
 * interest.
 */
export const SUBAGENT_STALE_MS = 5 * 60_000

/**
 * At most this many of a session's most recently written unfinished subagents get their transcript
 * tail read. The poll runs about every 3 s over 15 to 20 sessions, so a session's read is at most
 * this many transcript tails (the meta files are bounded by `SUBAGENT_META_LIMIT`).
 */
export const SUBAGENT_SCAN_LIMIT = 3

/**
 * At most this many meta files of subagents written within the stale window are read per session.
 * `SUBAGENT_SCAN_LIMIT` applies AFTER the finished subagents are filtered out; otherwise a few
 * just-finished subagents would hide one still running, only because they wrote later. A meta file
 * is small; this limit only keeps a session with many subagents from reading dozens of files on
 * every poll.
 */
export const SUBAGENT_META_LIMIT = 10

/**
 * How much of a subagent transcript's end is read: plenty for the last tool_use and, as a rule, the
 * last `user` or `assistant` record (`subagentTurnOpen`).
 */
export const SUBAGENT_TAIL_BYTES = 64 * 1024

/**
 * How much later than its meta file a finished subagent's transcript may be written and still count
 * as finished (`subagentFinished`). At a normal finish Claude Code writes the meta and the transcript
 * within the same moment: over 639 finished subagents the transcript was at most 177 ms newer
 * (measured 2026-12-03, Claude Code 2.1.332; `docs/design.md` "A resumed subagent"). 5 s leaves a
 * wide margin for a slow disk; a resumed subagent loses nothing by it, since it is seen as running at
 * its first transcript write more than 5 s after the meta.
 */
export const SUBAGENT_RESUME_TOLERANCE_MS = 5_000

/**
 * Whether a subagent is finished. `finished: true` in its meta is not enough: the main agent can
 * continue a finished subagent (it hands back, then gets a new message), and its meta keeps saying
 * `finished: true` until it finishes again. Such a subagent writes its transcript after the meta, so
 * a transcript newer than the meta by more than `SUBAGENT_RESUME_TOLERANCE_MS` means it runs again.
 * Without the meta's write time (`undefined`: the file could not be read) only the meta counts.
 */
export function subagentFinished(
  meta: SubagentMeta,
  metaMtimeMs: number | undefined,
  transcriptMtimeMs: number,
): boolean {
  if (!meta.finished) return false
  return metaMtimeMs === undefined || transcriptMtimeMs - metaMtimeMs <= SUBAGENT_RESUME_TOLERANCE_MS
}

export interface SubagentMeta {
  agentType?: string | undefined
  description?: string | undefined
  /** The id of the `Agent` tool_use in the main transcript. */
  toolUseId?: string | undefined
  /** Only an explicit `finished: true` means finished; a running subagent has no such key. */
  finished: boolean
}

export interface SubagentFile {
  agentId: string
  mtimeMs: number
}

/** The parsed content of `meta.json`. A missing or mistyped field means no information. Never throws. */
export function parseSubagentMeta(raw: unknown): SubagentMeta {
  if (!isRecord(raw)) return { finished: false }
  const meta: SubagentMeta = { finished: raw['finished'] === true }
  const agentType = flatText(raw['agentType'])
  const description = flatText(raw['description'])
  const toolUseId = flatText(raw['toolUseId'])
  if (agentType !== undefined) meta.agentType = agentType
  if (description !== undefined) meta.description = description
  if (toolUseId !== undefined) meta.toolUseId = toolUseId
  return meta
}

/**
 * The meta file name of a subagent, `agent-<agentId>.meta.json`. The directory it sits in is
 * `subagentsDirOf` in `paths.ts`, which needs `node:path` and so cannot live in this module.
 */
export function subagentMetaFile(agentId: string): string {
  return `agent-${agentId}.meta.json`
}

/** `agent-<agentId>.jsonl` → `<agentId>`; `undefined` for any other file name (the meta file too). */
export function subagentIdFromFile(fileName: string): string | undefined {
  const match = /^agent-(.+)\.jsonl$/.exec(fileName)
  return match?.[1]
}

/**
 * The subagent files worth reading: the `limit` most recent of those written within `staleMs`,
 * newest first. An `mtime` in the future (clock skew) counts as fresh.
 */
export function pickRecentSubagentFiles<T extends SubagentFile>(
  files: readonly T[],
  now: number,
  limit: number = SUBAGENT_SCAN_LIMIT,
  staleMs: number = SUBAGENT_STALE_MS,
): T[] {
  return files
    .filter((file) => now - file.mtimeMs <= staleMs)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit)
}

/**
 * The text Claude Code writes as a `user` record when the user stops a turn. A subagent stopped this
 * way writes no further record (measured 2026-12-03: 6 of the 1 201 subagent transcripts on the
 * owner's machine end with it, Claude Code 2.1.217 to 2.1.327; `docs/design.md` "A resumed subagent").
 */
const INTERRUPTED_PREFIX = '[Request interrupted by user'

function contentBlocks(rec: Record<string, unknown>): Record<string, unknown>[] {
  const message = rec['message']
  if (!isRecord(message) || !Array.isArray(message['content'])) return []
  return message['content'].filter(isRecord)
}

function isInterruption(rec: Record<string, unknown>): boolean {
  const message = rec['message']
  const content = isRecord(message) ? message['content'] : undefined
  if (typeof content === 'string') return content.startsWith(INTERRUPTED_PREFIX)
  return contentBlocks(rec).some((block) => typeof block['text'] === 'string' && block['text'].startsWith(INTERRUPTED_PREFIX))
}

/**
 * Whether a subagent's turn is open: the last `user` or `assistant` record of its transcript tail
 * does not end the turn. Other records (`api-request`, `attachment`, …) and unreadable lines are
 * skipped. A `user` record (a prompt, the main agent's message, a `tool_result`) leaves the
 * subagent waiting on the model, unless it is the `tool_result` of its hand-back (`toolEndsTurn`) or
 * an interruption (`INTERRUPTED_PREFIX`). An `assistant` record keeps the turn open unless it ends
 * it (`cross-session.ts` `isTurnEnd`: `stop_reason: "end_turn"` or a synthetic record). No such
 * record in the tail: closed. Pure; reads the lines from the end.
 */
export function subagentTurnOpen(lines: readonly string[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const rec = parseRecordLine(lines[i] ?? '')
    if (rec === undefined) continue
    if (rec['type'] === 'assistant') return !isTurnEnd(rec)
    if (rec['type'] === 'user') return rec['toolEndsTurn'] !== true && !isInterruption(rec)
  }
  return false
}

/**
 * Whether an active subagent makes its session working: a tool of it runs, or its turn is open
 * (`turnOpen`, from `subagentTurnOpen`: it waits on the model between two tools, or the model is
 * answering).
 */
export function subagentWorking(subagent: {
  runningTool?: string | undefined
  turnOpen?: boolean | undefined
}): boolean {
  return subagent.runningTool !== undefined || subagent.turnOpen === true
}
