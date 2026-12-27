// When a session's registry `status` changes around a permission prompt: whether a Yes in VS Code
// shows there before the allowed command ends. Read only: polls `~/.claude/sessions/*.json` every
// 100 ms and prints each change, and each `tool_use` and `tool_result` of the sessions' transcripts
// (the tool's name and its time, never the command, the output or any text).
//
// node scripts/measure/registry-status.mjs [seconds, default 300] [text in the session's folder]
// Build the packages first.
import { open, readFile, readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { findTranscriptPath, parseSessionRecord, sessionsDir } from '../../packages/core/dist/index.js'

const seconds = Number(process.argv[2] ?? '300')
const folder = (process.argv[3] ?? '').toLowerCase()
const claudeDir = path.join(os.homedir(), '.claude')
const dir = sessionsDir(claudeDir)

/** @typedef {{ timestamp?: string; message?: { content?: unknown } } | null} TranscriptLine */

const clock = (/** @type {number} */ ms) => new Date(ms).toISOString().slice(11, 23)
/** @type {Map<string, { last: string; file: string | undefined; offset: number; rest: string }>} */
const known = new Map()

/** Prints the tool calls and results appended to the transcript since the last call. */
async function readTools(/** @type {string} */ name, /** @type {{ file: string | undefined; offset: number; rest: string }} */ entry) {
  if (entry.file === undefined) return
  const { size } = await stat(entry.file)
  if (size <= entry.offset) return
  const handle = await open(entry.file, 'r')
  const buffer = Buffer.alloc(size - entry.offset)
  await handle.read(buffer, 0, buffer.length, entry.offset)
  await handle.close()
  entry.offset = size
  const lines = (entry.rest + buffer.toString('latin1')).split('\n')
  entry.rest = lines.pop() ?? ''
  for (const line of lines) {
    /** @type {TranscriptLine} */
    let record
    try {
      /** @type {unknown} */
      const parsed = JSON.parse(line)
      record = /** @type {TranscriptLine} */ (parsed)
    } catch {
      continue
    }
    const content = record?.message?.content
    if (!Array.isArray(content)) continue
    for (const block of /** @type {({ type?: string; name?: string } | null)[]} */ (content)) {
      if (block?.type !== 'tool_use' && block?.type !== 'tool_result') continue
      console.log(`${clock(Date.now())} ${name} transcript ${block.type} ${block.name ?? ''} written=${clock(Date.parse(record?.timestamp ?? ''))}`)
    }
  }
}

const end = Date.now() + seconds * 1000
console.log(`watching for ${String(seconds)} s (UTC times)`)
while (Date.now() < end) {
  for (const file of (await readdir(dir)).filter((name) => name.endsWith('.json'))) {
    try {
      const record = parseSessionRecord(JSON.parse(await readFile(path.join(dir, file), 'utf8')))
      if (record === null || !record.cwd.toLowerCase().includes(folder)) continue
      const name = record.sessionId.slice(0, 8)
      let entry = known.get(record.sessionId)
      if (entry === undefined) {
        const transcript = await findTranscriptPath(claudeDir, record.sessionId)
        entry = { last: '', file: transcript, offset: transcript === undefined ? 0 : (await stat(transcript)).size, rest: '' }
        known.set(record.sessionId, entry)
      }
      const state = `${String(record.status)} waitingFor=${String(record.waitingFor)} updatedAt=${record.statusUpdatedAt === undefined ? '-' : clock(record.statusUpdatedAt)}`
      if (state !== entry.last) console.log(`${clock(Date.now())} ${name} registry ${state}`)
      entry.last = state
      await readTools(name, entry)
    } catch {
      // A file caught mid-write or gone: the next round reads it again.
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
}
