import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { BackgroundTaskView, SessionView } from '@claudeswitcher/core'
import { tempDir } from '@claudeswitcher/core/testing'
import { describe, expect, it, vi } from 'vitest'
import {
  createTaskOutputReader,
  guardedOutputPath,
  outputLines,
  readTail,
  TASK_OUTPUT_LINE_MAX,
  TASK_OUTPUT_LINES,
  TASK_OUTPUT_TAIL_BYTES,
  type TailRead,
} from './task-output.js'

const SESSION = '0f8e7d6c-1a2b-4c3d-8e9f-a0b1c2d3e4f5'
const TASK = 'k3v9q2xw7'
const AGENT = 'a1b2c3d4e5f607182'
const FILE = String.raw`C:\Users\alex\AppData\Local\Temp\claude\p--proj-alpha\0f8e7d6c-1a2b-4c3d-8e9f-a0b1c2d3e4f5\tasks\k3v9q2xw7.output`

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

function task(overrides: Partial<BackgroundTaskView> = {}): BackgroundTaskView {
  return { taskId: TASK, kind: 'bash', command: 'node server.js --port 4321', startedAt: 1_000, outputFile: FILE, ...overrides }
}

function sessionWith(tasks: BackgroundTaskView[] | undefined): SessionView {
  return {
    sessionId: SESSION,
    name: 'alpha',
    cwd: String.raw`p:\proj\alpha`,
    status: 'idle',
    activity: {},
    ...(tasks === undefined ? {} : { backgroundTasks: tasks }),
  }
}

describe('outputLines', () => {
  it('keeps every line of a short file, without the trailing empty line', () => {
    expect(outputLines(encode('egy\nkettő\n'), false)).toEqual({ lines: ['egy', 'kettő'], cut: false })
    expect(outputLines(encode('egy\nkettő'), false)).toEqual({ lines: ['egy', 'kettő'], cut: false })
  })

  it('removes ANSI sequences, CSI and OSC', () => {
    const text = '\u001b[32mzöld\u001b[0m\n\u001b]0;cím\u0007szöveg\n\u001b]8;;http://x\u001b\\link\u001b]8;;\u001b\\\n'
    expect(outputLines(encode(text), false).lines).toEqual(['zöld', 'szöveg', 'link'])
  })

  it('reads CRLF line ends and keeps only the last redraw of a line', () => {
    expect(outputLines(encode('első\r\nmásodik\r\n'), false).lines).toEqual(['első', 'második'])
    expect(outputLines(encode('10%\r50%\r100%\nkész\n'), false).lines).toEqual(['100%', 'kész'])
  })

  it('drops a leading byte order mark', () => {
    expect(outputLines(new Uint8Array([0xef, 0xbb, 0xbf, ...encode('tick\n')]), false).lines).toEqual(['tick'])
  })

  it('drops the first line of a read that started mid-file, and says the file holds more', () => {
    expect(outputLines(encode('ick 1\ntick 2\ntick 3\n'), true)).toEqual({ lines: ['tick 2', 'tick 3'], cut: true })
  })

  it('keeps the text after the last carriage return of a read that started mid-file and holds no line end', () => {
    // A progress bar that only redraws with \r, its last 64 KB without a \n.
    const redraws = Array.from({ length: 2000 }, (_, index) => `${String(index % 100)}%`).join('\r')
    expect(outputLines(encode(`${redraws}\r99% kész`), true)).toEqual({ lines: ['99% kész'], cut: true })
    expect(outputLines(encode('egy sor darabja'), true)).toEqual({ lines: [], cut: true })
  })

  it(`keeps the last ${String(TASK_OUTPUT_LINES)} lines, and says the file holds more`, () => {
    const all = Array.from({ length: TASK_OUTPUT_LINES + 5 }, (_, index) => `tick ${String(index)}`)
    const { lines, cut } = outputLines(encode(`${all.join('\n')}\n`), false)
    expect(lines).toEqual(all.slice(5))
    expect(cut).toBe(true)
    expect(outputLines(encode(`${all.slice(5).join('\n')}\n`), false).cut).toBe(false)
  })

  it(`cuts a line at ${String(TASK_OUTPUT_LINE_MAX)} characters`, () => {
    const [line] = outputLines(encode(`${'x'.repeat(TASK_OUTPUT_LINE_MAX + 100)}\n`), false).lines
    expect(line?.length).toBe(TASK_OUTPUT_LINE_MAX)
    expect(line?.endsWith('…')).toBe(true)
  })

  it('gives no line for an empty file or one of only a line end', () => {
    expect(outputLines(encode(''), false).lines).toEqual([])
    expect(outputLines(encode('\n'), false).lines).toEqual([''])
  })
})

describe('guardedOutputPath', () => {
  it('takes the measured layout: absolute, <taskId>.output in a folder named tasks', () => {
    expect(guardedOutputPath(FILE, TASK)).toBe(FILE)
    // The project folder's form is not fixed (a 16-hex-digit name in the owner's test).
    const hex = String.raw`C:\Users\alex\AppData\Local\Temp\claude\0123456789abcdef\0f8e7d6c-1a2b-4c3d-8e9f-a0b1c2d3e4f5\tasks\k3v9q2xw7.output`
    expect(guardedOutputPath(hex, TASK)).toBe(hex)
  })

  it('reads the path in its normal form', () => {
    expect(guardedOutputPath(FILE.replaceAll('\\', '/'), TASK)).toBe(FILE)
  })

  it('refuses a relative path, another file name, another folder name', () => {
    expect(guardedOutputPath(String.raw`tasks\k3v9q2xw7.output`, TASK)).toBeUndefined()
    expect(guardedOutputPath(FILE.replace('k3v9q2xw7.output', 'k3v9q2xw8.output'), TASK)).toBeUndefined()
    expect(guardedOutputPath(FILE.replace('k3v9q2xw7.output', 'k3v9q2xw7.txt'), TASK)).toBeUndefined()
    expect(guardedOutputPath(FILE.replace(String.raw`\tasks\k`, String.raw`\other\k`), TASK)).toBeUndefined()
    expect(guardedOutputPath(String.raw`C:\Windows\system.ini`, TASK)).toBeUndefined()
  })
})

describe('readTail', () => {
  async function outputFile(content: string | Uint8Array): Promise<string> {
    const dir = path.join(await tempDir('cs-task-output-'), 'tasks')
    await mkdir(dir)
    const file = path.join(dir, `${TASK}.output`)
    await writeFile(file, content)
    return file
  }

  it('reads a small file whole, with its version', async () => {
    const file = await outputFile('tick 1\n')
    const read = await readTail(file, undefined)
    expect(read.kind).toBe('read')
    if (read.kind !== 'read') return
    expect(new TextDecoder().decode(read.bytes)).toBe('tick 1\n')
    expect(read.partial).toBe(false)
    expect(read.version).toMatch(/^7:/)
  })

  it(`reads only the last ${String(TASK_OUTPUT_TAIL_BYTES)} bytes of a larger file`, async () => {
    const file = await outputFile(`${'a'.repeat(TASK_OUTPUT_TAIL_BYTES)}\nvége\n`)
    const read = await readTail(file, undefined)
    if (read.kind !== 'read') throw new Error(read.kind)
    expect(read.bytes.length).toBe(TASK_OUTPUT_TAIL_BYTES)
    expect(read.partial).toBe(true)
    expect(new TextDecoder().decode(read.bytes).endsWith('\nvége\n')).toBe(true)
  })

  it('reads nothing while the version stays the same', async () => {
    const file = await outputFile('tick 1\n')
    const first = await readTail(file, undefined)
    if (first.kind !== 'read') throw new Error(first.kind)
    expect(await readTail(file, first.version)).toEqual({ kind: 'same' })
  })

  it('says missing for a file that is not there', async () => {
    const dir = await tempDir('cs-task-output-')
    expect(await readTail(path.join(dir, 'tasks', `${TASK}.output`), undefined)).toEqual({ kind: 'missing' })
  })
})

/** A reader over a fake file: `content` is what the next read finds. */
function fakeReader(sessions: SessionView[]) {
  const file = { content: 'tick 1\n', version: '7:1000', missing: false, unreadable: false }
  const tail = vi.fn((_path: string, known: string | undefined): Promise<TailRead> => {
    if (file.missing) return Promise.resolve({ kind: 'missing' })
    if (file.unreadable) return Promise.resolve({ kind: 'unreadable' })
    if (known === file.version) return Promise.resolve({ kind: 'same' })
    return Promise.resolve({ kind: 'read', version: file.version, bytes: encode(file.content), partial: false })
  })
  const state = { sessions }
  const read = createTaskOutputReader({ state: () => state, readTail: tail })
  return { read, tail, file, state }
}

describe('createTaskOutputReader', () => {
  it("reads the task's file from the daemon's mirror, with its version", async () => {
    const { read, tail } = fakeReader([sessionWith([task()])])
    expect(await read(SESSION, TASK)).toEqual({ ok: true, version: '7:1000', lines: ['tick 1'], cut: false })
    expect(tail.mock.calls[0]?.[0]).toBe(FILE)
  })

  it('keeps the last reply while the file stays the same, and reads again once it changes', async () => {
    const { read, tail, file } = fakeReader([sessionWith([task()])])
    const first = await read(SESSION, TASK)
    expect(await read(SESSION, TASK)).toBe(first)
    expect(tail.mock.calls[1]?.[1]).toBe('7:1000')
    file.content = 'tick 1\ntick 2\n'
    file.version = '14:2000'
    expect(await read(SESSION, TASK)).toEqual({ ok: true, version: '14:2000', lines: ['tick 1', 'tick 2'], cut: false })
  })

  it('refuses malformed ids without touching a file', async () => {
    const { read, tail } = fakeReader([sessionWith([task()])])
    expect(await read(42, TASK)).toEqual({ ok: false, reason: 'unknown-session' })
    expect(await read('', TASK)).toEqual({ ok: false, reason: 'unknown-session' })
    expect(await read(SESSION, undefined)).toEqual({ ok: false, reason: 'unknown-task' })
    expect(await read(SESSION, 'x'.repeat(1000))).toEqual({ ok: false, reason: 'unknown-task' })
    expect(tail).not.toHaveBeenCalled()
  })

  it('refuses a session the mirror does not list, and a task it does not list and never read as ended unread', async () => {
    const { read, tail } = fakeReader([sessionWith([task()])])
    expect(await read('7a7a7a7a-0000-4000-8000-000000000000', TASK)).toEqual({ ok: false, reason: 'unknown-session' })
    expect(await read(SESSION, 'z9z9z9z9z')).toEqual({ ok: false, reason: 'ended-unread' })
    expect(tail).not.toHaveBeenCalled()
  })

  it('says ended unread for a task that ended before its output was read', async () => {
    const { read, tail, state } = fakeReader([sessionWith([task()])])
    // The task ended while another one was selected: main never read its file.
    state.sessions = [sessionWith(undefined)]
    expect(await read(SESSION, TASK)).toEqual({ ok: false, reason: 'ended-unread' })
    expect(tail).not.toHaveBeenCalled()
  })

  it('refuses a subagent, a task without a file, and a file outside the measured layout', async () => {
    const agent = task({ taskId: AGENT, kind: 'agent', command: 'Átnézi a kódot', outputFile: undefined })
    const noFile = task({ taskId: 'n0f1l3x2q', outputFile: undefined })
    const elsewhere = task({ taskId: 'e1s3w4r5e', outputFile: String.raw`C:\Windows\system.ini` })
    const { read, tail } = fakeReader([sessionWith([task(), agent, noFile, elsewhere])])
    expect(await read(SESSION, AGENT)).toEqual({ ok: false, reason: 'no-output' })
    expect(await read(SESSION, 'n0f1l3x2q')).toEqual({ ok: false, reason: 'no-output' })
    expect(await read(SESSION, 'e1s3w4r5e')).toEqual({ ok: false, reason: 'no-output' })
    expect(tail).not.toHaveBeenCalled()
  })

  it('says missing, empty and unreadable', async () => {
    const { read, file } = fakeReader([sessionWith([task()])])
    file.missing = true
    expect(await read(SESSION, TASK)).toEqual({ ok: false, reason: 'missing' })
    file.missing = false
    file.content = ''
    file.version = '0:1000'
    expect(await read(SESSION, TASK)).toEqual({ ok: false, reason: 'empty' })
    file.unreadable = true
    expect(await read(SESSION, TASK)).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('reads an ended task of a listed session from the file it read before, at every poll', async () => {
    const { read, file, state } = fakeReader([sessionWith([task()])])
    await read(SESSION, TASK)
    // The task ended: the mirror no longer lists it, its last output came meanwhile.
    state.sessions = [sessionWith(undefined)]
    file.content = 'tick 1\nkész\n'
    file.version = '12:3000'
    expect(await read(SESSION, TASK)).toEqual({ ok: true, version: '12:3000', lines: ['tick 1', 'kész'], cut: false })
    file.content = 'tick 1\nkész\n[exited with code 0]\n'
    file.version = '33:4000'
    expect(await read(SESSION, TASK)).toEqual({ ok: true, version: '33:4000', lines: ['tick 1', 'kész', '[exited with code 0]'], cut: false })
  })

  it('forgets what it read for a session no longer listed', async () => {
    const { read, state } = fakeReader([sessionWith([task()])])
    await read(SESSION, TASK)
    state.sessions = []
    expect(await read(SESSION, TASK)).toEqual({ ok: false, reason: 'unknown-session' })
    state.sessions = [sessionWith(undefined)]
    expect(await read(SESSION, TASK)).toEqual({ ok: false, reason: 'ended-unread' })
  })
})
