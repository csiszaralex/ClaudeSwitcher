import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  DAEMON_HOST,
  STATUS_LINE_PATH,
  TASK_COMMAND_MAX,
  hookPath,
  ideDir,
  projectsDir,
  sessionsDir,
  subagentMetaFile,
  subagentsDirOf,
  type AskQuestion,
  type BackgroundTaskView,
  type HookRoute,
  type PermissionRule,
  type HeldPlanUsage,
  type PlanUsageWindow,
  type PromptSender,
  type SessionActivity,
  type SessionView,
  type SubagentView,
  type UsageLimit,
} from '@claudeswitcher/core'
import { elicitationPayload, fakeProbe, formPayload, hookPayload, tempDir } from '@claudeswitcher/core/testing'
import { startDaemon, type Daemon, type DaemonState, type PendingDecisionView } from '@claudeswitcher/daemon'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sanitizeState } from '../renderer/state-message.js'

/**
 * The contract between the daemon's state and the renderer's `sanitizeState`. The daemon builds the
 * state with its real code (`startDaemon`: the registry scan, the transcripts, the hooks, the held
 * requests) and hands it to its `subscribe` listener, which the main process forwards to the overlay
 * (`main/state-relay.ts`); its `state()` answers the overlay's request (`OVERLAY_CHANNELS.state`).
 * The IPC carries both as a structured clone, so the renderer reads a clone of each with
 * `sanitizeState`, as `useDaemonState` does. Both must keep every session and request with every
 * field unchanged.
 *
 * The field lists below are typed against the daemon's types: a field added to one of the types
 * fails the type check until its list names it, and then this test until the daemon sends it here. A field
 * the sanitizer starts to require, or to check differently, drops the element and fails the test.
 *
 * It lives here, outside `renderer/`, because it runs the daemon's code: the renderer may import
 * only types from `@claudeswitcher/daemon` (`eslint.config.mjs`).
 */

/** Every field of the type, for the coverage checks: `satisfies` fails when the type gains or loses one. */
type FieldList<T> = Record<keyof T, true>

const SESSION_FIELDS = {
  sessionId: true,
  name: true,
  cwd: true,
  status: true,
  activity: true,
  pid: true,
  windowPid: true,
  workspaceFolder: true,
  bridgeSessionId: true,
  entrypoint: true,
  messagingSocketPath: true,
  waitingSince: true,
  waitingFor: true,
  untakenTool: true,
  notificationText: true,
  stoppedAt: true,
  subagents: true,
  backgroundTasks: true,
} satisfies FieldList<SessionView>

const ACTIVITY_FIELDS = {
  lastAssistantText: true,
  runningTool: true,
  toolDetail: true,
  lastEventAt: true,
  usageLimit: true,
  apiError: true,
  tabTitle: true,
  promptedBy: true,
  lastOwnPromptAt: true,
  buriedAnswerAt: true,
  lastTurnAt: true,
  lastTurnEnded: true,
  model: true,
  effort: true,
} satisfies FieldList<SessionActivity>

const USAGE_LIMIT_FIELDS = { kind: true, resetsAt: true } satisfies FieldList<UsageLimit>
const STATE_FIELDS = { sessions: true, decisions: true, usage: true } satisfies FieldList<DaemonState>
const PLAN_USAGE_FIELDS = { fiveHour: true, sevenDay: true, reportedAt: true, staleAfterMs: true } satisfies FieldList<HeldPlanUsage>
const USAGE_WINDOW_FIELDS = { usedPercentage: true, resetsAt: true } satisfies FieldList<PlanUsageWindow>
const SENDER_FIELDS = { pipe: true, name: true } satisfies FieldList<PromptSender>

const SUBAGENT_FIELDS = {
  agentId: true,
  agentType: true,
  description: true,
  runningTool: true,
  toolDetail: true,
  updatedAt: true,
} satisfies FieldList<SubagentView>

const BACKGROUND_TASK_FIELDS = {
  taskId: true,
  kind: true,
  command: true,
  commandCut: true,
  startedAt: true,
  moved: true,
  outputFile: true,
} satisfies FieldList<BackgroundTaskView>

const DECISION_FIELDS = {
  id: true,
  createdAt: true,
  released: true,
  promptOnly: true,
  sessionId: true,
  cwd: true,
  toolName: true,
  toolInput: true,
  agentId: true,
  agentType: true,
  permissionMode: true,
  kind: true,
  summary: true,
  description: true,
  suggestedRules: true,
  questions: true,
  plan: true,
  link: true,
  fields: true,
  readable: true,
} satisfies FieldList<PendingDecisionView>

const QUESTION_FIELDS = { question: true, header: true, multiSelect: true, options: true } satisfies FieldList<AskQuestion>
const OPTION_FIELDS = { label: true, description: true } satisfies FieldList<AskQuestion['options'][number]>
const RULE_FIELDS = { toolName: true, ruleContent: true } satisfies FieldList<PermissionRule>

/** The fields of a session the daemon always sends (`SessionView`'s required ones, and `pid`, which it always fills). */
const BARE_SESSION_FIELDS = ['activity', 'cwd', 'name', 'pid', 'sessionId', 'status']

/**
 * The object's own keys that carry a value. A key whose value is `undefined` carries nothing: the
 * structured clone of the IPC keeps such a key (`SessionStore` `views` writes several optional
 * fields whether set or not), and the renderer reads it as absent.
 */
function carried(object: object): string[] {
  return Object.entries(object).flatMap(([key, value]) => (value === undefined ? [] : [key]))
}

/** The sorted union of the objects' keys that carry a value (`carried`). */
function keysOf(objects: readonly object[]): string[] {
  return [...new Set(objects.flatMap(carried))].sort()
}

function sorted(fields: object): string[] {
  return Object.keys(fields).sort()
}

// Invented sessions in the measured shapes: the ids, folders, pipes and names are made up.
const FINISHED = '7a1d0c4e-2b3f-4a5d-9e6f-1a2b3c4d5e01'
const WAITING = '7a1d0c4e-2b3f-4a5d-9e6f-1a2b3c4d5e02'
const BARE = '7a1d0c4e-2b3f-4a5d-9e6f-1a2b3c4d5e03'
const PIPE_FINISHED = String.raw`\\.\pipe\LOCAL\cc-msg-0a1b2c3d4e5f60718293a4b5c6d7e8f9`
const PIPE_WAITING = String.raw`\\.\pipe\LOCAL\cc-msg-f9e8d7c6b5a4938271605f4e3d2c1b0a`
const WORKSPACE = 'p:\\proj\\alpha'
const SUBAGENT = 'a1b2c3d4e5f60718'
const TASK = 'k3v9q2xw7'
const TASK_OUTPUT = String.raw`C:\Users\alex\AppData\Local\Temp\claude\p--proj-alpha\7a1d0c4e-2b3f-4a5d-9e6f-1a2b3c4d5e01\tasks\k3v9q2xw7.output`
const PROJECT = 'p--proj-alpha'
/** The command of the request without any optional field. */
const BARE_COMMAND = 'pnpm build'

const line = (record: Record<string, unknown>): string => JSON.stringify(record)

/**
 * The claude directory: three registry records, a VS Code window, two transcripts, a subagent, and a
 * background task of the finished session.
 */
async function claudeDir(): Promise<string> {
  const dir = await tempDir('cs-contract-')
  await mkdir(sessionsDir(dir), { recursive: true })
  const record = async (pid: number, fields: Record<string, unknown>): Promise<void> => {
    await writeFile(path.join(sessionsDir(dir), `${String(pid)}.json`), JSON.stringify({ pid, startedAt: 1, ...fields }))
  }
  // Every optional registry field the view carries.
  const full = { entrypoint: 'claude-vscode', bridgeSessionId: 'session_01AbCdEfGhIjKlMnOpQrStUv' }
  await record(101, { sessionId: FINISHED, cwd: `${WORKSPACE}\\app`, name: 'alpha-finished', messagingSocketPath: PIPE_FINISHED, ...full })
  await record(102, { sessionId: WAITING, cwd: WORKSPACE, name: 'alpha-waiting', messagingSocketPath: PIPE_WAITING, status: 'waiting', waitingFor: 'input needed', statusUpdatedAt: 1, ...full })
  // Only the fields the registry parser requires, in a folder no window has open.
  await record(103, { sessionId: BARE, cwd: 'p:\\proj\\beta' })

  await mkdir(ideDir(dir), { recursive: true })
  await writeFile(path.join(ideDir(dir), '50269.lock'), JSON.stringify({ pid: 900, workspaceFolders: [WORKSPACE], transport: 'ws' }))

  const project = path.join(projectsDir(dir), PROJECT)
  await mkdir(project, { recursive: true })
  const limitInfo = { status: 'rejected', resetsAt: 1_795_000_000, rateLimitType: 'five_hour' }
  // The finished session: its tab title, a background command still running (a foreground call moved
  // to the background after its timeout, its command longer than a task keeps, so every field of
  // the task is sent), an answer with its model and effort, the
  // usage limit, then a message from the other session waiting in its queue.
  await writeFile(
    path.join(project, `${FINISHED}.jsonl`),
    [
      line({ type: 'custom-title', customTitle: 'Kiadás előkészítése', sessionId: FINISHED }),
      // An answer to the user's own prompt, buried by a message of the other session.
      line({ type: 'user', timestamp: '2026-11-21T08:57:00.000Z', message: { role: 'user', content: 'Készítsd elő a kiadást.' }, origin: { kind: 'human' } }),
      line({
        type: 'assistant',
        timestamp: '2026-11-21T08:58:00.000Z',
        message: { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Előkészítettem.' }] },
      }),
      line({
        type: 'user',
        timestamp: '2026-11-21T08:58:30.000Z',
        isMeta: true,
        message: { role: 'user', content: 'Nézd meg a naplót.' },
        origin: { kind: 'peer', from: `uds:${PIPE_WAITING}`, name: 'alpha-waiting', body: 'Nézd meg a naplót.' },
      }),
      line({
        type: 'assistant',
        timestamp: '2026-11-21T08:59:00.000Z',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_01BackgroundStart',
              name: 'Bash',
              input: { command: `node server.js ${'-v '.repeat(TASK_COMMAND_MAX / 2)}`, timeout: 120000 },
            },
          ],
        },
      }),
      line({
        type: 'user',
        timestamp: '2026-11-21T08:59:01.000Z',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_01BackgroundStart',
              content: `Command running in background with ID: ${TASK}. Output is being written to: ${TASK_OUTPUT}.`,
            },
          ],
        },
        toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: TASK, timedOutAfterMs: 120000 },
      }),
      line({
        type: 'assistant',
        timestamp: '2026-11-21T09:00:00.000Z',
        effort: 'medium',
        message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Megnéztem a naplót.' }] },
      }),
      line({
        type: 'assistant',
        timestamp: '2026-11-21T09:01:00.000Z',
        isApiErrorMessage: true,
        quotaLimits: limitInfo,
        apiErrorParams: { rate_limit_info: limitInfo },
        message: { model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'limit' }] },
      }),
      line({
        type: 'queue-operation',
        operation: 'enqueue',
        timestamp: '2026-11-21T09:02:00.000Z',
        content: `<cross-session-message from="uds:${PIPE_WAITING}" from-name="alpha-waiting" from-mode="prompting">\nNézd meg a hibát.`,
      }),
    ].join('\n') + '\n',
  )
  // The waiting session: the user's own prompt, a running tool, an API error, and a subagent with its
  // own tool. Real sessions do not mix them so: here every field of the activity must be sent once.
  const toolUse = (command: string, at: string): string =>
    line({ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } })
  const ownPrompt = line({
    type: 'user',
    timestamp: '2026-11-21T09:02:30.000Z',
    message: { role: 'user', content: 'Futtasd a teszteket.' },
    origin: { kind: 'human' },
  })
  const apiError = line({
    type: 'assistant',
    timestamp: '2026-11-21T09:03:30.000Z',
    isApiErrorMessage: true,
    error: 'server_error',
    message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 500' }] },
  })
  const transcript = path.join(project, `${WAITING}.jsonl`)
  await writeFile(transcript, [ownPrompt, toolUse('pnpm test', '2026-11-21T09:03:00.000Z'), apiError].join('\n') + '\n')
  const subagents = subagentsDirOf(transcript)
  await mkdir(subagents, { recursive: true })
  await writeFile(path.join(subagents, `agent-${SUBAGENT}.jsonl`), toolUse('pnpm lint', '2026-11-21T09:04:00.000Z') + '\n')
  await writeFile(
    path.join(subagents, subagentMetaFile(SUBAGENT)),
    JSON.stringify({ agentType: 'general-purpose', description: 'A lint hibák átnézése' }),
  )
  return dir
}

let running: Daemon | undefined
const held: Promise<unknown>[] = []

afterEach(async () => {
  // Stopping answers every held request, so their posts settle.
  await running?.stop()
  running = undefined
  await Promise.allSettled(held.splice(0))
  vi.restoreAllMocks()
})

/** The daemon's wait for a sign that Claude Code took a decision (`ack-watch.ts` `ACK_TIMEOUT_MS`). */
const ACK_TIMEOUT_MS = 10_000

describe('the daemon state message and the renderer sanitizer', () => {
  it('keeps every field of every session and request the daemon sends', async () => {
    running = await startDaemon({ claudeDir: await claudeDir(), probe: fakeProbe(), pollMs: 0 })
    const daemon = running
    const post = (route: HookRoute, body: Record<string, unknown>): Promise<Response> =>
      fetch(`http://${DAEMON_HOST}:${String(daemon.port)}${hookPath(route)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.token}` },
        body: JSON.stringify(body),
      })
    /** A measured hook body for one of the invented sessions. */
    const measured = (name: string, sessionId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      ...hookPayload(name),
      session_id: sessionId,
      cwd: WORKSPACE,
      ...extra,
    })

    // Subscribed first: the daemon sends only changes, never the current state on subscribing.
    const pushed: DaemonState[] = []
    const unsubscribe = daemon.subscribe((update) => {
      if (update.kind === 'state') pushed.push(update.state)
    })

    await daemon.refresh()
    expect((await post('lifecycle/stop', measured('stop', FINISHED))).status).toBe(200)
    // An allow the session's prompt did not take: the wait stays in the registry, and the tool is
    // `promptOnly` from then on. Its 10 s pass at once here.
    const realSetTimeout = globalThis.setTimeout
    const quick = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms) =>
      realSetTimeout(callback, ms === ACK_TIMEOUT_MS ? 0 : ms))
    const send = { session_id: WAITING, tool_name: 'mcp__mail__send', tool_input: {} }
    held.push(post('permission-request', send))
    await vi.waitFor(() => {
      expect(daemon.state().decisions).toHaveLength(1)
    })
    expect(daemon.decide(daemon.state().decisions[0]!.id, { type: 'allow' })).toEqual({ ok: true })
    await vi.waitFor(() => {
      expect(daemon.state().sessions.find((session) => session.sessionId === WAITING)?.untakenTool).toBe('mcp__mail__send')
    })
    quick.mockRestore()
    // Another type than the late `permission_prompt`, which the decision just made would swallow.
    expect((await post('notification', measured('notification_permissionPrompt', WAITING, { notification_type: 'agent_needs_input' }))).status).toBe(200)
    // Held until the daemon stops. Every optional field of a request between them: a command with
    // its description, permission mode and suggested rules, a subagent's, a plan, a question,
    // a link and a form.
    held.push(
      post('permission-request', measured('permissionRequest_bash', WAITING)),
      post('permission-request', measured('permissionRequest_subagent', WAITING, { agent_id: SUBAGENT })),
      post('permission-request', measured('permissionRequest_plan', WAITING)),
      post('permission-request', measured('permissionRequest_askSingle', WAITING)),
      post('permission-request', send),
      post('elicitation', elicitationPayload({ session_id: WAITING })),
      post('elicitation', formPayload({ session_id: WAITING })),
      // None of the optional fields: no description, mode, agent, plan, link, fields or suggestions (and no cwd,
      // which the daemon sends as '').
      post('permission-request', { session_id: WAITING, tool_name: 'Bash', tool_input: { command: BARE_COMMAND } }),
    )
    await vi.waitFor(() => {
      expect(daemon.state().decisions).toHaveLength(8)
    })
    // A statusLine report with both windows (invented values in the measured shape).
    const statusLine = await fetch(`http://${DAEMON_HOST}:${String(daemon.port)}${STATUS_LINE_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.token}` },
      body: JSON.stringify({
        session_id: BARE,
        model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
        rate_limits: {
          five_hour: { used_percentage: 7, resets_at: 1_893_456_000 },
          seven_day: { used_percentage: 1, resets_at: 1_894_060_800 },
        },
      }),
    })
    expect(statusLine.status).toBe(200)
    await daemon.refresh()

    // The last pushed state is the daemon's current state.
    await vi.waitFor(() => {
      expect(pushed.at(-1)).toEqual(daemon.state())
    })
    unsubscribe()

    // What the IPC hands the renderer: a structured clone of the push.
    const wire = structuredClone(pushed.at(-1)!)
    const { sessions, decisions } = wire
    expect(sessions.map((session) => session.sessionId)).toEqual([FINISHED, WAITING, BARE])

    // What the renderer keeps, from the push and from the request: everything, unchanged.
    expect(sanitizeState(wire)).toEqual(wire)
    expect(sanitizeState(structuredClone(daemon.state()))).toEqual(daemon.state())

    // And the message carries every field, so the line above checked each of them.
    expect(carried(wire).sort()).toEqual(sorted(STATE_FIELDS))
    expect(carried(wire.usage!).sort()).toEqual(sorted(PLAN_USAGE_FIELDS))
    expect(keysOf([wire.usage!.fiveHour!, wire.usage!.sevenDay!])).toEqual(sorted(USAGE_WINDOW_FIELDS))
    const activities = sessions.map((session) => session.activity)
    expect(keysOf(sessions)).toEqual(sorted(SESSION_FIELDS))
    expect(keysOf(activities)).toEqual(sorted(ACTIVITY_FIELDS))
    expect(keysOf(activities.flatMap((activity) => activity.usageLimit ?? []))).toEqual(sorted(USAGE_LIMIT_FIELDS))
    expect(keysOf(activities.flatMap((activity) => activity.promptedBy ?? []))).toEqual(sorted(SENDER_FIELDS))
    expect(keysOf(sessions.flatMap((session) => session.subagents ?? []))).toEqual(sorted(SUBAGENT_FIELDS))
    expect(keysOf(sessions.flatMap((session) => session.backgroundTasks ?? []))).toEqual(sorted(BACKGROUND_TASK_FIELDS))
    expect(keysOf(decisions)).toEqual(sorted(DECISION_FIELDS))
    const questions = decisions.flatMap((decision) => decision.questions)
    expect(keysOf(questions)).toEqual(sorted(QUESTION_FIELDS))
    expect(keysOf(questions.flatMap((question) => question.options))).toEqual(sorted(OPTION_FIELDS))
    expect(keysOf(decisions.flatMap((decision) => decision.suggestedRules))).toEqual(sorted(RULE_FIELDS))

    // The session with none of the optional fields, and its request.
    const bare = sessions.find((session) => session.sessionId === BARE)!
    expect(carried(bare).sort()).toEqual(BARE_SESSION_FIELDS)
    expect(bare.activity).toEqual({})
    const bareRequest = decisions.find((decision) => decision.summary === BARE_COMMAND)!
    expect(carried(bareRequest).sort()).toEqual(
      sorted(DECISION_FIELDS).filter((field) => !['agentId', 'agentType', 'description', 'permissionMode', 'plan', 'link', 'fields', 'promptOnly'].includes(field)),
    )
  })
})
