import type { PermissionRequestInfo } from './decision.js'
import { flatText, isRecord, nonEmptyString } from './guards.js'

/**
 * Parsing of the Elicitation hook's input: an MCP server asks the user for something in the middle of
 * a tool call. Pure functions, no IO. Measured with the VS Code extension (design doc, "An MCP
 * server's request"): the hook comes before Claude Code's own card, which shows only once the hook has
 * answered without a decision.
 */

/**
 * The registry's `waitingFor` while Claude Code's own card for an MCP server's request (a form or a
 * link) is open; a permission prompt has `permission prompt` (both measured, design doc).
 */
export const INPUT_NEEDED = 'input needed'

/** The longest link the app takes: Electron's `shell.openExternal` refuses more than 2081 characters on Windows. */
const LINK_MAX_LENGTH = 2_000

/** The hosts whose plain `http` link the app opens: this machine. As `URL.hostname` writes them. */
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

/** A link the app may open: `url` as the browser gets it, `host` with the port, in its ASCII form. */
export interface RequestLink {
  url: string
  host: string
}

/**
 * The link of `raw` if the app may open it, else `undefined`: `https`, or `http` on this machine
 * (`LOCAL_HOSTS`), without a user name or a password (`https://bank.example@evil.example` would read
 * as another host), and not longer than `LINK_MAX_LENGTH`. Never throws.
 */
export function openableLink(raw: unknown): RequestLink | undefined {
  if (typeof raw !== 'string' || !URL.canParse(raw)) return undefined
  const url = new URL(raw)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) return undefined
  if (url.username !== '' || url.password !== '' || url.href.length > LINK_MAX_LENGTH) return undefined
  return { url: url.href, host: url.host }
}

/**
 * The parsed body of the Elicitation hook as a request of the kind `link`, or `undefined` when the
 * app leaves it to Claude Code's own card: a form (`mode: "form"`), a link it may not open
 * (`openableLink`), or an unusable body. Never throws.
 */
export function parseElicitation(body: unknown): PermissionRequestInfo | undefined {
  if (!isRecord(body) || body['mode'] !== 'url') return undefined
  const sessionId = nonEmptyString(body['session_id'])
  const server = flatText(body['mcp_server_name'])
  const link = openableLink(body['url'])
  if (sessionId === undefined || server === undefined || link === undefined) return undefined
  return {
    sessionId,
    cwd: nonEmptyString(body['cwd']) ?? '',
    toolName: server,
    toolInput: { url: link.url },
    agentId: nonEmptyString(body['agent_id']),
    agentType: nonEmptyString(body['agent_type']),
    permissionMode: nonEmptyString(body['permission_mode']),
    kind: 'link',
    summary: nonEmptyString(body['message'])?.trim() ?? link.host,
    suggestedRules: [],
    questions: [],
    link,
    readable: true,
  }
}
