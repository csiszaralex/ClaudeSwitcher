import { mkdir, rename, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fakeProbe, tempDir, writeSessionRecord } from '@claudeswitcher/core/testing'
import { describe, expect, it } from 'vitest'
import { scanSessions } from './scanner.js'
import { createTranscriptCache, uncachedTranscripts } from './transcript-cache.js'

// Invented transcript lines in the measured shape: one tool call each, the tool's name the only difference.
function toolLine(tool: string): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: '2026-09-04T10:00:00.000Z',
    message: { content: [{ type: 'tool_use', name: tool, input: {} }] },
  })
}

/** A fixed last write (whole seconds, so the file system keeps it exactly). */
const FIXED_TIME = 1_788_000_000

/** The registry's `startedAt` of the session `writeSessionRecord` writes. */
const PROCESS_START = 1

/**
 * Writes the transcript and sets its last write to `FIXED_TIME`, so a rewrite of the same size can
 * look unchanged to the cache. `Grep` and `Read` have the same length on purpose.
 */
async function writeTranscript(file: string, tool: string): Promise<void> {
  await writeFile(file, `${toolLine(tool)}\n`)
  await utimes(file, FIXED_TIME, FIXED_TIME)
}

async function fixture(): Promise<{ dir: string; file: string }> {
  const dir = await tempDir('cs-cache-')
  await writeSessionRecord(dir)
  await mkdir(path.join(dir, 'projects', 'encoded-alpha'), { recursive: true })
  const file = path.join(dir, 'projects', 'encoded-alpha', 'sid-100.jsonl')
  await writeTranscript(file, 'Grep')
  return { dir, file }
}

describe('createTranscriptCache', () => {
  it('reuses the reading while the size and the last write stay the same', async () => {
    const { dir, file } = await fixture()
    const cache = createTranscriptCache()
    expect((await cache.read(dir, 'sid-100', PROCESS_START))?.activity.runningTool).toBe('Grep')
    // Different content, same size and last write: only a remembered reading still says Grep.
    await writeTranscript(file, 'Read')
    expect(await cache.read(dir, 'sid-100', PROCESS_START)).toMatchObject({ transcript: file, activity: { runningTool: 'Grep' } })
    expect((await uncachedTranscripts.read(dir, 'sid-100', PROCESS_START))?.activity.runningTool).toBe('Read')
  })

  it('reads a changed transcript again', async () => {
    const { dir, file } = await fixture()
    const cache = createTranscriptCache()
    await cache.read(dir, 'sid-100', PROCESS_START)
    await writeFile(file, `${toolLine('Grep')}\n${toolLine('Bash')}\n`)
    expect((await cache.read(dir, 'sid-100', PROCESS_START))?.activity.runningTool).toBe('Bash')
  })

  it('reads the model and the effort of a changed transcript again', async () => {
    const { dir, file } = await fixture()
    const answer = (model: string, effort: string): string =>
      JSON.stringify({ type: 'assistant', timestamp: '2026-09-04T10:00:00.000Z', effort, message: { model, content: [] } })
    const cache = createTranscriptCache()
    await writeFile(file, `${answer('claude-opus-5-5', 'medium')}\n`)
    expect((await cache.read(dir, 'sid-100', PROCESS_START))?.activity).toMatchObject({ model: 'claude-opus-5-5', effort: 'medium' })
    await writeFile(file, `${answer('claude-opus-5-5', 'medium')}\n${answer('claude-sonnet-5-5', 'high')}\n`)
    expect((await cache.read(dir, 'sid-100', PROCESS_START))?.activity).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high' })
  })

  it('finds a moved transcript again', async () => {
    const { dir, file } = await fixture()
    const cache = createTranscriptCache()
    await cache.read(dir, 'sid-100', PROCESS_START)
    const moved = path.join(dir, 'projects', 'encoded-beta', 'sid-100.jsonl')
    await mkdir(path.dirname(moved), { recursive: true })
    await rename(file, moved)
    expect(await cache.read(dir, 'sid-100', PROCESS_START)).toMatchObject({ transcript: moved, activity: { runningTool: 'Grep' } })
  })

  it('goes over to the newer transcript of a session that moved, at the next search, a minute after the last', async () => {
    const { dir, file } = await fixture()
    let clock = 0
    const cache = createTranscriptCache(() => clock)
    const read = async (): Promise<string | undefined> => (await cache.read(dir, 'sid-100', PROCESS_START))?.transcript
    expect(await read()).toBe(file)
    clock = 60_000
    expect(await read()).toBe(file)
    const moved = path.join(dir, 'projects', 'encoded-beta', 'sid-100.jsonl')
    await mkdir(path.dirname(moved), { recursive: true })
    await writeFile(moved, `${toolLine('Bash')}\n`)
    clock = 119_999
    expect(await read()).toBe(file)
    clock = 120_000
    expect(await cache.read(dir, 'sid-100', PROCESS_START)).toMatchObject({ transcript: moved, activity: { runningTool: 'Bash' } })
  })

  it('returns nothing once the transcript is gone', async () => {
    const { dir, file } = await fixture()
    const cache = createTranscriptCache()
    await cache.read(dir, 'sid-100', PROCESS_START)
    await rm(file)
    expect(await cache.read(dir, 'sid-100', PROCESS_START)).toBeUndefined()
  })

  it('forgets a session that retain does not name', async () => {
    const { dir, file } = await fixture()
    const cache = createTranscriptCache()
    await cache.read(dir, 'sid-100', PROCESS_START)
    cache.retain(new Set(['sid-other']))
    // Unchanged to the cache, so only a forgotten entry reads the new content.
    await writeTranscript(file, 'Read')
    expect((await cache.read(dir, 'sid-100', PROCESS_START))?.activity.runningTool).toBe('Read')
  })

  it('keeps a session that retain names', async () => {
    const { dir, file } = await fixture()
    const cache = createTranscriptCache()
    await cache.read(dir, 'sid-100', PROCESS_START)
    cache.retain(new Set(['sid-100']))
    await writeTranscript(file, 'Read')
    expect((await cache.read(dir, 'sid-100', PROCESS_START))?.activity.runningTool).toBe('Grep')
  })

  it('does not remember an empty reading', async () => {
    // `readTranscriptActivity` returns `{}` on a read error too; such a reading must be tried again.
    // A line that is not JSON reads as `{}`; it has the same length as the tool line after it.
    const { dir, file } = await fixture()
    await writeFile(file, `${' '.repeat(toolLine('Bash').length)}
`)
    await utimes(file, FIXED_TIME, FIXED_TIME)
    const cache = createTranscriptCache()
    expect((await cache.read(dir, 'sid-100', PROCESS_START))?.activity).toEqual({})
    await writeTranscript(file, 'Bash')
    expect((await cache.read(dir, 'sid-100', PROCESS_START))?.activity.runningTool).toBe('Bash')
  })
})

// Invented background task records in the measured shapes (spec 2026-12-09-background-tasks §2.1).
// The three task ids have the same length, so a start of one can replace a start of another in place.
const TASK = 'k3v9q2xw7'
const SWAPPED = 'p8m2d6rz4'
const LATER = 't5n1c7hb2'
const COMMAND = 'node server.js --port 4321'
/** The start of the session's process in the task tests: the registry's `startedAt`. */
const SINCE = Date.parse('2026-12-09T10:00:00.000Z')
const stamp = (seconds: number): string => new Date(SINCE + seconds * 1000).toISOString()
const outputOf = (taskId: string): string =>
  ['C:', 'Users', 'alex', 'AppData', 'Local', 'Temp', 'claude', 'p--proj-alpha', 'sid-100', 'tasks', `${taskId}.output`].join('\\')

/** A background Bash start: the `tool_use` and its result, which names the task. */
function started(taskId: string, seconds = 2): string[] {
  const toolUseId = `toolu_${taskId}`
  return [
    JSON.stringify({
      type: 'assistant',
      timestamp: stamp(seconds - 1),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: COMMAND, run_in_background: true } }] },
    }),
    JSON.stringify({
      type: 'user',
      timestamp: stamp(seconds),
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: toolUseId,
            content: `Command running in background with ID: ${taskId}. Output is being written to: ${outputOf(taskId)}.`,
          },
        ],
      },
      toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: taskId },
    }),
  ]
}

/** The task's end notice, as the queue writes it. */
function ended(taskId: string, seconds = 30): string[] {
  const text = `<task-notification>\n<task-id>${taskId}</task-id>\n<status>completed</status>\n<summary>Background command completed</summary>\n</task-notification>`
  return [JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: stamp(seconds), content: text })]
}

/** Writes the lines and sets the last write to `FIXED_TIME`, so a rewrite of the same size looks unchanged. */
async function writeLines(file: string, lines: readonly string[]): Promise<void> {
  await writeFile(file, lines.map((line) => `${line}\n`).join(''))
  await utimes(file, FIXED_TIME, FIXED_TIME)
}

const ids = async (reading: Promise<{ tasks: readonly { taskId: string }[] } | undefined>): Promise<string[] | undefined> =>
  (await reading)?.tasks.map((task) => task.taskId)

describe('createTranscriptCache: the background task cursor', () => {
  it('reads the running tasks with the start of the session process, and every field of a task', async () => {
    const { dir, file } = await fixture()
    await writeLines(file, started(TASK))
    const reading = await createTranscriptCache().read(dir, 'sid-100', SINCE)
    expect(reading?.tasks).toEqual([{ taskId: TASK, kind: 'bash', command: COMMAND, startedAt: SINCE + 2_000, outputFile: outputOf(TASK) }])
    expect(await uncachedTranscripts.read(dir, 'sid-100', SINCE)).toEqual(reading)
    // A task stamped before the process start belongs to an earlier process.
    expect(await ids(uncachedTranscripts.read(dir, 'sid-100', SINCE + 5_000))).toEqual([])
  })

  it('adds the buried answer to the activity, from the first read and from appended lines alike', async () => {
    const { dir, file } = await fixture()
    const record = (minute: number, fields: Record<string, unknown>): string =>
      JSON.stringify({ timestamp: new Date(SINCE + minute * 60_000).toISOString(), ...fields })
    const lines = [
      record(1, { type: 'user', message: { role: 'user', content: 'Futtasd a teszteket.' }, origin: { kind: 'human' } }),
      record(2, { type: 'assistant', message: { model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Kész.' }] } }),
    ]
    const cache = createTranscriptCache()
    await writeLines(file, lines)
    expect((await cache.read(dir, 'sid-100', SINCE))?.activity.buriedAnswerAt).toBeUndefined()
    const origin = { kind: 'peer', from: String.raw`uds:\\.\pipe\LOCAL\cc-msg-0a1b2c3d4e5f60718293a4b5c6d7e8f9`, name: 'Irányító', body: 'Nézd meg.' }
    await writeLines(file, [...lines, record(3, { type: 'user', isMeta: true, message: { role: 'user', content: 'x' }, origin })])
    const reading = await cache.read(dir, 'sid-100', SINCE)
    expect(reading?.activity.buriedAnswerAt).toBe(SINCE + 120_000)
    // Remembered with the unchanged transcript, and the same as one read of the whole file.
    expect(await cache.read(dir, 'sid-100', SINCE)).toEqual(reading)
    expect(await uncachedTranscripts.read(dir, 'sid-100', SINCE)).toEqual(reading)
  })

  it('keeps the tasks of an unchanged transcript without reading it again', async () => {
    const { dir, file } = await fixture()
    await writeLines(file, started(TASK))
    const cache = createTranscriptCache()
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
    // Another task, same size and last write: only a remembered reading still names the first.
    await writeLines(file, started(SWAPPED))
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
    expect(await ids(uncachedTranscripts.read(dir, 'sid-100', SINCE))).toEqual([SWAPPED])
  })

  it('reads only the lines appended since its last read', async () => {
    const { dir, file } = await fixture()
    await writeLines(file, started(TASK))
    const cache = createTranscriptCache()
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
    // The lines read before change in place; a read of the whole file would see SWAPPED start.
    await writeLines(file, [...started(SWAPPED), ...ended(TASK), ...started(LATER, 40)])
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([LATER])
    expect(await ids(uncachedTranscripts.read(dir, 'sid-100', SINCE))).toEqual([SWAPPED, LATER])
  })

  it('moves its offset past the lines each read took, so a later read starts after them', async () => {
    const { dir, file } = await fixture()
    const swapped = started(SWAPPED)
    // Lines that are not JSON, each as long as the start line that later replaces it in place.
    const blanks = swapped.map((line) => ' '.repeat(line.length))
    await writeLines(file, started(TASK))
    const cache = createTranscriptCache()
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
    await writeLines(file, [...started(TASK), ...blanks])
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
    // The second read took the blank lines; only a read starting before them sees SWAPPED start.
    await writeLines(file, [...started(TASK), ...swapped, ...started(LATER, 40)])
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK, LATER])
  })

  it('goes on from a partial last line once it is complete', async () => {
    const { dir, file } = await fixture()
    const [use, result] = started(TASK)
    await writeFile(file, `${use!}\n${result!.slice(0, 40)}`)
    const cache = createTranscriptCache()
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([])
    await writeFile(file, `${use!}\n${result!}\n`)
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
  })

  it('reads anew when the session process started at another time', async () => {
    const { dir, file } = await fixture()
    await writeLines(file, started(TASK))
    const cache = createTranscriptCache()
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
    expect(await ids(cache.read(dir, 'sid-100', SINCE + 5_000))).toEqual([])
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
  })

  it('reads anew a transcript shorter than its last read', async () => {
    const { dir, file } = await fixture()
    await writeLines(file, [...started(TASK), ...started(LATER, 40)])
    const cache = createTranscriptCache()
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK, LATER])
    await writeLines(file, started(SWAPPED))
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([SWAPPED])
  })

  it('reads anew a transcript found at another path', async () => {
    const { dir, file } = await fixture()
    await writeLines(file, started(TASK))
    const cache = createTranscriptCache()
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
    // Same size and last write at the new path: only the path tells the files apart.
    await rm(file)
    const moved = path.join(dir, 'projects', 'encoded-beta', 'sid-100.jsonl')
    await mkdir(path.dirname(moved), { recursive: true })
    await writeLines(moved, started(SWAPPED))
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([SWAPPED])
  })

  it('forgets the cursor of a session that retain does not name, and keeps the one it names', async () => {
    const { dir, file } = await fixture()
    await writeLines(file, started(TASK))
    const cache = createTranscriptCache()
    await cache.read(dir, 'sid-100', SINCE)
    cache.retain(new Set(['sid-100']))
    await writeLines(file, started(SWAPPED))
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([TASK])
    cache.retain(new Set(['sid-other']))
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([SWAPPED])
  })

  it('keeps the cursor of a transcript whose activity reads empty', async () => {
    // The activity of such a transcript is not remembered (see 'does not remember an empty
    // reading'), so every read searches for the file again; the task cursor still goes on.
    // Lines that are not JSON read as `{}`; each has the length of the start line that replaces it.
    const { dir, file } = await fixture()
    const start = started(SWAPPED)
    await writeLines(file, start.map((line) => ' '.repeat(line.length)))
    const cache = createTranscriptCache()
    const first = await cache.read(dir, 'sid-100', SINCE)
    expect(first?.activity).toEqual({})
    expect(first?.tasks).toEqual([])
    // In place, the blank lines become a start that only a read of the whole file would see.
    await writeLines(file, [...start, ...started(LATER, 40)])
    expect(await ids(cache.read(dir, 'sid-100', SINCE))).toEqual([LATER])
    expect(await ids(uncachedTranscripts.read(dir, 'sid-100', SINCE))).toEqual([SWAPPED, LATER])
  })
})

describe('scanSessions with the transcript cache', () => {
  it('gives the same output as without it, on the first scan and on a repeated one', async () => {
    const { dir, file } = await fixture()
    await writeLines(file, [...started(TASK), ...started(LATER, 40), ...ended(LATER)])
    const probe = fakeProbe()
    const now = Date.now()
    const cache = createTranscriptCache()
    const plain = await scanSessions(dir, probe, now)
    expect(await scanSessions(dir, probe, now, new Set(), cache)).toEqual(plain)
    expect(await scanSessions(dir, probe, now, new Set(), cache)).toEqual(plain)
  })
})
