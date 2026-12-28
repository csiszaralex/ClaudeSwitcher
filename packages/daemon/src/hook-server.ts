import { appendFile } from 'node:fs/promises'
import {
  STATUS_LINE_PATH,
  flatText,
  hookPath,
  isLifecycleKind,
  isRecord,
  lifecyclePath,
  nonEmptyString,
  parseElicitation,
  parsePermissionRequest,
  type HookDecisionBody,
  type HookRoute,
  type LifecycleKind,
  type PermissionRequestInfo,
} from '@claudeswitcher/core'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { ToolUseEvent } from './decision-broker.js'
import { matchesSecret } from './token-compare.js'

export interface NotificationEvent {
  sessionId: string
  cwd: string
  type: string
  text?: string | undefined
}

export interface LifecycleEvent {
  sessionId: string
  cwd: string
  kind: LifecycleKind
}

export interface HookEvents {
  onNotification(event: NotificationEvent): void | Promise<void>
  onLifecycle(event: LifecycleEvent): void | Promise<void>
  /**
   * A request to hold: a PermissionRequest, or an MCP server's link or form (`parseElicitation`).
   * The hook's answer: a decision, or `undefined` = no decision (an empty 200, the native prompt stays).
   * The `signal` is the hook client's connection: it aborts when the client disconnects before the answer.
   */
  onPermissionRequest(request: PermissionRequestInfo, signal: AbortSignal): Promise<HookDecisionBody | undefined>
  onPreToolUse(event: ToolUseEvent): void
  onPostToolUse(event: { sessionId: string; toolUseId: string }): void
  onSubagentStop(event: { sessionId: string; agentId: string }): void
  /**
   * The statusLine command's report (`STATUS_LINE_PATH`): Claude Code's statusLine input as the
   * command posted it, an empty record when the body was not a JSON object. Returns the line the
   * command prints. Without it the route answers an empty line.
   */
  onStatusLine?(input: Record<string, unknown>): string
  /**
   * Called once for every hook request that passed the token check, before its route (the
   * diagnostics' last hook time). Not for the statusLine report: it is not a hook.
   */
  onReceived?(): void
}

/**
 * The largest statusLine body the route reads. The measured input was 953 to 1609 bytes (design
 * doc, "The plan usage from the statusLine"); a bound, not a measurement. A larger one gets a 413.
 */
export const STATUS_LINE_MAX_BYTES = 64 * 1024

/**
 * The reply line on one line: the line breaks and the runs of whitespace collapsed (`flatText`)
 * and every other control character dropped, so nothing in it can move the terminal's cursor or
 * colour its footer.
 */
function oneLine(text: string): string {
  return (flatText(text) ?? '').replace(/\p{Cc}/gu, '')
}

/**
 * A hook handler's error must never escape the route. A synchronous throw is caught by the try/catch
 * around the call; an asynchronous rejection by this.
 *
 * This is not theoretical: the handlers may return `void | Promise<void>`, and with the default Node
 * settings an unhandled rejection **would kill the whole daemon**, that is the hook handling of every
 * session, not only this one call. It is deliberately not awaited: the answer goes at once, and the
 * handler runs at its own pace.
 */
function contain(result: void | Promise<void>, what: string): void {
  void Promise.resolve(result).catch((error: unknown) => {
    console.error(`[hook] ${what} handler failed`, error)
  })
}

function toolUseEvent(b: Record<string, unknown>): ToolUseEvent | undefined {
  const sessionId = nonEmptyString(b['session_id'])
  const toolName = nonEmptyString(b['tool_name'])
  const toolUseId = nonEmptyString(b['tool_use_id'])
  const toolInput = b['tool_input']
  if (sessionId === undefined || toolName === undefined || toolUseId === undefined || !isRecord(toolInput)) {
    return undefined
  }
  // Present for a subagent; the field name comes from the measured permissionRequest_subagent and subagentStop fixtures.
  const agentId = nonEmptyString(b['agent_id'])
  return { sessionId, ...(agentId === undefined ? {} : { agentId }), toolName, toolInput, toolUseId }
}

/**
 * The daemon's hook server. The display-only routes answer 200 with an empty body unconditionally:
 * an error of the server must never block a session. The PermissionRequest and Elicitation routes
 * hold the decision, but on any error they also send an empty 200. Measured: Claude Code takes that
 * as "no decision", not as a denial.
 */
export function createHookApp(token: string, events: HookEvents, rawLogPath?: string): Hono {
  const app = new Hono()

  /**
   * Writes the RAW hook body when a log was requested. Off by default.
   *
   * The raw body, not the fields read from it: the real shape of the hooks is undocumented, so our
   * own parsing is the most suspect part. When a wrong field name is read, the parsed data is just as
   * incomplete, but the raw body shows it.
   *
   * The answer never waits for it, and a write error is not visible to the caller: a diagnostic must
   * not block a session.
   */
  function record(route: string, body: unknown): void {
    if (rawLogPath === undefined) return
    const line = `${JSON.stringify({ at: new Date().toISOString(), route, body })}\n`
    void appendFile(rawLogPath, line, 'utf8').catch((error: unknown) => {
      console.error('[hook] raw log write failed', error)
    })
  }

  const expectedAuthorization = `Bearer ${token}`
  let refusalLogged = false
  app.use('*', async (c, next) => {
    if (!matchesSecret(c.req.header('authorization'), expectedAuthorization)) {
      // Once per run: an integration with another token sends every one of its hooks here, and
      // without a line in the log the list would only look empty. Never the token that came.
      if (!refusalLogged) {
        refusalLogged = true
        console.warn(`[hook] refused a request without the app's token (${c.req.path}); the next ones are not logged`)
      }
      return c.text('unauthorized', 401)
    }
    try {
      if (c.req.path !== STATUS_LINE_PATH) events.onReceived?.()
    } catch (error) {
      console.error('[hook] receive handler failed', error)
    }
    await next()
    return undefined
  })

  async function body(c: { req: { json(): Promise<unknown> } }): Promise<Record<string, unknown>> {
    try {
      const parsed = await c.req.json()
      return isRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  /**
   * A display-only route: reads and records the body, hands it to `handle`, and answers an empty
   * 200 whatever happens. A throwing `handle` is logged under the route's name.
   */
  function displayRoute(route: HookRoute, handle: (b: Record<string, unknown>) => void): void {
    const path = hookPath(route)
    app.post(path, async (c) => {
      try {
        const b = await body(c)
        record(path, b)
        handle(b)
      } catch (error) {
        console.error(`[hook] ${route} handler failed`, error)
      }
      return c.body(null, 200)
    })
  }

  displayRoute('notification', (b) => {
    const sessionId = nonEmptyString(b['session_id'])
    const type = nonEmptyString(b['notification_type'])
    if (sessionId === undefined || type === undefined) return
    contain(
      events.onNotification({
        sessionId,
        cwd: nonEmptyString(b['cwd']) ?? '',
        type,
        // Claude Code sends it in `message`, measured from the raw CLAUDESWITCHER_HOOK_LOG log.
        // `notification_text` is only a fallback in case a future version renames it.
        text: nonEmptyString(b['message']) ?? nonEmptyString(b['notification_text']),
      }),
      'notification',
    )
  })

  // The contract's `lifecycle/*` routes share one route with a parameter (`isLifecycleKind`). The
  // `hook contract coverage` test checks that every contract path has a handler.
  app.post(lifecyclePath(':kind'), async (c) => {
    try {
      const kind = c.req.param('kind')
      const b = await body(c)
      record(lifecyclePath(kind), b)
      const sessionId = nonEmptyString(b['session_id'])
      if (sessionId !== undefined && isLifecycleKind(kind)) {
        contain(
          events.onLifecycle({
            sessionId,
            cwd: nonEmptyString(b['cwd']) ?? '',
            kind,
          }),
          'lifecycle',
        )
      }
    } catch (error) {
      console.error('[hook] lifecycle handler failed', error)
    }
    return c.body(null, 200)
  })

  /** A route that holds its request until a decision; what `parse` leaves out gets an empty 200 at once. */
  function heldRoute(route: HookRoute, parse: (b: Record<string, unknown>) => PermissionRequestInfo | undefined): void {
    const path = hookPath(route)
    app.post(path, async (c) => {
      try {
        const b = await body(c)
        record(path, b)
        const request = parse(b)
        if (request === undefined) return c.body(null, 200)
        // @hono/node-server aborts this signal when the connection closes before the answer is finished
        // (cancelled in VS Code, the session's process died), tested with a real server.
        const decision = await events.onPermissionRequest(request, c.req.raw.signal)
        if (decision === undefined) return c.body(null, 200)
        return c.body(JSON.stringify(decision), 200, { 'content-type': 'application/json' })
      } catch (error) {
        // Any error here is "no decision": the native prompt is there in VS Code and on the phone anyway,
        // and Claude Code does not take a failing hook as a denial either (spike results R3, R4).
        console.error(`[hook] ${route} failed`, error)
        return c.body(null, 200)
      }
    })
  }

  heldRoute('permission-request', parsePermissionRequest)
  heldRoute('elicitation', parseElicitation)

  displayRoute('pre-tool-use', (b) => {
    const event = toolUseEvent(b)
    if (event !== undefined) events.onPreToolUse(event)
  })

  displayRoute('post-tool-use', (b) => {
    const sessionId = nonEmptyString(b['session_id'])
    const toolUseId = nonEmptyString(b['tool_use_id'])
    if (sessionId !== undefined && toolUseId !== undefined) events.onPostToolUse({ sessionId, toolUseId })
  })

  displayRoute('subagent-stop', (b) => {
    const sessionId = nonEmptyString(b['session_id'])
    const agentId = nonEmptyString(b['agent_id'])
    if (sessionId !== undefined && agentId !== undefined) events.onSubagentStop({ sessionId, agentId })
  })

  // The statusLine command's report. Token-checked like the hooks (the middleware above), its body
  // bounded, its answer the line the command prints, as plain text. Any error answers an empty line:
  // the command then prints nothing, and the session goes on. The raw hook log does not record it:
  // it is not a hook body, and the command runs on every refresh of the footer.
  app.post(
    STATUS_LINE_PATH,
    bodyLimit({ maxSize: STATUS_LINE_MAX_BYTES, onError: (c) => c.text('', 413) }),
    async (c) => {
      try {
        return c.text(oneLine(events.onStatusLine?.(await body(c)) ?? ''), 200)
      } catch (error) {
        console.error('[hook] statusline handler failed', error)
        return c.text('', 200)
      }
    },
  )

  return app
}
