import { readFile } from 'node:fs/promises'
import {
  DAEMON_HOST,
  HOOK_CONTRACT,
  LEGACY_HOOK_CONTRACT,
  OUR_HOOK_PATHS,
  STATUS_LINE_PATH,
  hookPath,
  isNotFoundError,
  isRecord,
  transformSettingsFile,
  userSettingsPath,
  type HookContractEntry,
} from '@claudeswitcher/core'
import { t } from '../shared/i18n.js'
import type { IntegrationKind, StatusLineKind } from '../shared/integration.js'
import { DAEMON_PORT } from './daemon-port.js'

export { DAEMON_PORT } from './daemon-port.js'

export interface IntegrationOptions {
  port: number
  token: string
}

export interface IntegrationResult {
  settings: Record<string, unknown>
  /** Human-readable descriptions of what was deliberately not overwritten. */
  conflicts: string[]
}

/**
 * The installed hooks and the retired ones come from the core contract (`HOOK_CONTRACT`,
 * `LEGACY_HOOK_CONTRACT`). The failure events (`PostToolUseFailure`, `StopFailure`) get the route
 * of their success counterpart, so they match `OUR_HOOK_PATHS`, and install and uninstall handle
 * them without extra code.
 */
const LEGACY_EVENTS: readonly string[] = LEGACY_HOOK_CONTRACT.map((hook) => hook.event)

const TOKEN_ENV = 'CLAUDESWITCHER_TOKEN'

/**
 * Written by an earlier version, retired since. Only the retired status line script read it; the
 * hook URLs contain the port directly, and so does today's statusLine command. Removed on both
 * install and uninstall.
 */
const LEGACY_PORT_ENV = 'CLAUDESWITCHER_PORT'

/** A new object without the given keys, instead of `delete`, which would mutate. */
function without(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)))
}

/**
 * True if ONE hook is ours.
 *
 * Primary sign: `allowedEnvVars` refers to our token. It does not depend on the port, so it also
 * recognises an old install after a port change.
 *
 * Fallback sign: it points to our own loopback endpoint, on the `DAEMON_PORT` port. The port is a
 * condition too: another local tool may use the same path on another port, and the install would
 * otherwise silently delete its hook. The fallback is needed because `allowedEnvVars` is not a
 * condition for the hook to run: it only permits the env variable substitution. If someone removes
 * it, the entry would become an unrecognisable orphan: every new install would add another
 * duplicate next to it, and uninstall would never remove it.
 */
function isOurHook(hook: unknown): boolean {
  if (!isRecord(hook)) return false
  const allowed = hook['allowedEnvVars']
  if (Array.isArray(allowed) && allowed.includes(TOKEN_ENV)) return true
  const url = hook['url']
  if (typeof url !== 'string') return false
  try {
    const parsed = new URL(url)
    // The protocol has to be checked too. `new URL` fills in the host and the path for any scheme,
    // so without this a `file://127.0.0.1/hooks/notification` would count as ours, which is too
    // loose an identification.
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:'
    return (
      isHttp &&
      parsed.hostname === DAEMON_HOST &&
      parsed.port === String(DAEMON_PORT) &&
      OUR_HOOK_PATHS.has(parsed.pathname)
    )
  } catch {
    return false
  }
}

/**
 * Removes our own hooks from an event's matcher groups.
 *
 * Works at HOOK level, not group level: if the user added their own command to the `hooks` array
 * of our group, dropping the whole group would take their hook too. A group disappears only if it
 * consisted solely of our hooks.
 */
function stripOurHooks(list: readonly unknown[]): unknown[] {
  return list.flatMap((entry) => {
    if (!isRecord(entry)) return [entry]
    const hooks = entry['hooks']
    if (!Array.isArray(hooks)) return [entry]
    const foreign = hooks.filter((hook) => !isOurHook(hook))
    if (foreign.length === 0) return []
    if (foreign.length === hooks.length) return [entry]
    return [{ ...entry, hooks: foreign }]
  })
}

/** Removes ours from the given events; an event key left empty disappears too. */
function stripEvents(hooks: Record<string, unknown>, events: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = { ...hooks }
  const emptied: string[] = []
  for (const event of events) {
    const current = result[event]
    if (!Array.isArray(current)) continue
    const foreign = stripOurHooks(current)
    if (foreign.length === 0) emptied.push(event)
    else result[event] = foreign
  }
  return without(result, emptied)
}

/**
 * The marker at the end of our retired status line command. An earlier version installed a status
 * line that ran a Node script of the repo (`packages/statusline/dist/main.js`, removed in
 * `ca9f528`); today it is only needed to recognise that old entry: the hook install and the
 * uninstall remove it.
 *
 * The path alone does not identify it: the `packages/statusline/dist/main.js` layout is not ours
 * but common, and the same kind of status line from another repo would be taken for ours and then
 * deleted. So a status line without the marker is never ours.
 */
const RETIRED_STATUS_LINE_MARKER = '--claudeswitcher'

/**
 * The bash comment at the end of today's statusLine command (`statusLineCommand`), by which it is
 * recognised. It does not contain the retired marker.
 */
const STATUS_LINE_TAG = '# claudeswitcher-statusline'

/**
 * How long the statusLine command waits for the daemon (curl's `--max-time`, in seconds). Claude
 * Code showed the line of a probe that ran 3.3 to 4.4 s (design doc, "The plan usage from the
 * statusLine"), so this stays well below that; the daemon answers from memory.
 */
const STATUS_LINE_TIMEOUT_S = 2

/**
 * How long the statusLine command waits for the connection (curl's `--connect-timeout`, in
 * seconds). With nothing listening on the port, the command took 2.2 s without this limit, as a
 * refused loopback connection takes that long on Windows; against a listening local server the
 * whole command took 0.13 to 0.22 s (design doc, "The plan usage from the statusLine").
 */
const STATUS_LINE_CONNECT_TIMEOUT_S = 0.5

function statusLineCommandOf(statusLine: unknown): string | undefined {
  if (!isRecord(statusLine)) return undefined
  const command = statusLine['command']
  return typeof command === 'string' ? command : undefined
}

/** True if the status line is our own retired entry: by its marker, not by its path. */
function isRetiredStatusLine(statusLine: unknown): boolean {
  return statusLineCommandOf(statusLine)?.includes(RETIRED_STATUS_LINE_MARKER) === true
}

/** True if the status line is today's of ours, any version of its command: by its tag. */
function isOurStatusLine(statusLine: unknown): boolean {
  return statusLineCommandOf(statusLine)?.includes(STATUS_LINE_TAG) === true
}

/**
 * The statusLine command, in Git Bash syntax: Claude Code runs it with `bash -c` on Windows
 * (measured, design doc, "The plan usage from the statusLine"). It posts Claude Code's input from
 * stdin to the daemon's `STATUS_LINE_PATH` with the hooks' token (`$CLAUDESWITCHER_TOKEN`, from the
 * `env` the hook install writes) and prints the daemon's reply as the line. When the daemon does
 * not take the connection within `STATUS_LINE_CONNECT_TIMEOUT_S` or answer within
 * `STATUS_LINE_TIMEOUT_S`, or answers an error (`-f`: a wrong token, a body too
 * large), it prints the model's name from the input instead (`model.display_name`, cut out with
 * sed, since Git Bash has no JSON tool), or nothing; it exits 0 either way. `curl` is on that
 * shell's PATH (measured: Git's own and Windows' `curl.exe`). The tag at the end is a bash comment.
 */
export function statusLineCommand(port: number): string {
  const url = `http://${DAEMON_HOST}:${String(port)}${STATUS_LINE_PATH}`
  const post =
    `printf '%s' "$input" | curl -sf --connect-timeout ${String(STATUS_LINE_CONNECT_TIMEOUT_S)} -m ${String(STATUS_LINE_TIMEOUT_S)} ` +
    `-H "Authorization: Bearer $${TOKEN_ENV}" -H 'Content-Type: application/json' --data-binary @- ${url}`
  const model =
    `printf '%s' "$input" | sed -n ` +
    `'s/.*"model"[[:space:]]*:[[:space:]]*{[^}]*"display_name"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p'`
  return `input=$(cat); ${post} || ${model}; exit 0 ${STATUS_LINE_TAG}`
}

/** Our statusLine entry of `settings.json`. */
function ourStatusLine(port: number): Record<string, unknown> {
  return { type: 'command', command: statusLineCommand(port) }
}

/** The hook's URL. Both the install and the staleness check take it from here. */
function hookUrl(port: number, { route }: HookContractEntry): string {
  return `http://${DAEMON_HOST}:${String(port)}${hookPath(route)}`
}

function ourHookEntry(port: number, hook: HookContractEntry): Record<string, unknown> {
  return {
    hooks: [
      {
        type: 'http',
        url: hookUrl(port, hook),
        timeout: hook.timeoutSeconds,
        headers: { Authorization: `Bearer $${TOKEN_ENV}` },
        allowedEnvVars: [TOKEN_ENV],
      },
    ],
  }
}

/**
 * A new object without a status line of ours, the retired one or today's. It does not touch a
 * foreign one. Always returns a copy: the callers keep writing to the returned object.
 */
function withoutOurStatusLine(settings: Record<string, unknown>): Record<string, unknown> {
  const statusLine = settings['statusLine']
  return isRetiredStatusLine(statusLine) || isOurStatusLine(statusLine) ? without(settings, ['statusLine']) : { ...settings }
}

/**
 * The hook install's handling of the status line: the retired one removed, today's of ours written
 * again as the current command (so an earlier version's command is updated), a foreign one or none
 * left as it is. The hook install never adds a status line: the setup window's checkbox does
 * (`applyStatusLine`). Always returns a copy.
 */
function withCurrentStatusLine(settings: Record<string, unknown>, port: number): Record<string, unknown> {
  const statusLine = settings['statusLine']
  if (isRetiredStatusLine(statusLine)) return without(settings, ['statusLine'])
  if (isOurStatusLine(statusLine)) return { ...settings, statusLine: ourStatusLine(port) }
  return { ...settings }
}

/**
 * The pure transformation of the install.
 *
 * It deletes and overwrites nothing that is not ours: foreign hooks stay in their event's array,
 * and a foreign or malformed value is reported as a conflict. The retired entries of the earlier
 * version (the `SessionStart` hook, the status line, the port env variable) are removed, so a
 * reinstall migrates as well. Today's statusLine of ours stays, as the current command
 * (`withCurrentStatusLine`); the install does not add one.
 */
export function applyIntegration(
  existing: Record<string, unknown>,
  options: IntegrationOptions,
): IntegrationResult {
  const settings: Record<string, unknown> = withCurrentStatusLine(existing, options.port)
  const conflicts: string[] = []

  const rawHooks = existing['hooks']
  if (rawHooks !== undefined && !isRecord(rawHooks)) {
    conflicts.push(t('integration.conflict.hooks'))
  } else {
    const hooks: Record<string, unknown> = isRecord(rawHooks) ? { ...rawHooks } : {}
    for (const hook of HOOK_CONTRACT) {
      const current = hooks[hook.event]
      if (current !== undefined && !Array.isArray(current)) {
        conflicts.push(t('integration.conflict.event', { event: hook.event }))
        continue
      }
      const foreign = stripOurHooks(Array.isArray(current) ? current : [])
      hooks[hook.event] = [...foreign, ourHookEntry(options.port, hook)]
    }
    settings['hooks'] = stripEvents(hooks, LEGACY_EVENTS)
  }

  const rawEnv = existing['env']
  if (rawEnv !== undefined && !isRecord(rawEnv)) {
    conflicts.push(t('integration.conflict.env'))
  } else {
    settings['env'] = {
      ...without(isRecord(rawEnv) ? rawEnv : {}, [LEGACY_PORT_ENV]),
      [TOKEN_ENV]: options.token,
    }
  }

  return { settings, conflicts }
}

/**
 * The pure transformation of the uninstall: it removes only our own entries (the earlier version's
 * retired entries too, and today's statusLine, which without the token in `env` could only print
 * its fallback) and deletes a `hooks` / `env` key left empty, so an uninstall after an install gives
 * back exactly the original settings.
 */
export function removeIntegration(existing: Record<string, unknown>): Record<string, unknown> {
  let settings: Record<string, unknown> = withoutOurStatusLine(existing)

  const rawHooks = existing['hooks']
  if (isRecord(rawHooks)) {
    const hooks = stripEvents(rawHooks, [...HOOK_CONTRACT.map((hook) => hook.event), ...LEGACY_EVENTS])
    settings = Object.keys(hooks).length === 0 ? without(settings, ['hooks']) : { ...settings, hooks }
  }

  const rawEnv = existing['env']
  if (isRecord(rawEnv)) {
    const env = without(rawEnv, [LEGACY_PORT_ENV, TOKEN_ENV])
    settings = Object.keys(env).length === 0 ? without(settings, ['env']) : { ...settings, env }
  }

  return settings
}

/**
 * The state of our installed hooks according to settings.json.
 *
 * - `not-installed`: no `HOOK_CONTRACT` event has a hook of ours.
 * - `current`: every event has a hook of ours on the right route and on `DAEMON_PORT`.
 * - `stale`: ours are there, but for the `missing` events the hook is absent or points to a wrong
 *   route or port. An install by an earlier version looks like this once a new event has been added
 *   to `HOOK_CONTRACT`. Also stale with `tokenMismatch`: the `env` token is not the daemon's, so
 *   every hook gets a 401, for example in a settings.json brought from another machine. With
 *   `envMalformed` the `env` value is there but not an object: the install cannot write the token
 *   into it (`applyIntegration` reports a conflict), so only a hand edit of settings.json helps.
 * - `unknown`: the file cannot be read or parsed. That is not "stale": we do not know.
 *
 * The kinds are listed once, in `INTEGRATION_KINDS` (the setup window checks against it).
 */
export type HookInstallState =
  | { kind: Exclude<IntegrationKind, 'stale'> }
  | { kind: 'stale'; missing: string[]; tokenMismatch: boolean; envMalformed: boolean }

/** Our hooks of one event, across the matcher groups. A malformed entry holds none of ours. */
function ourHooksOf(groups: unknown): Record<string, unknown>[] {
  if (!Array.isArray(groups)) return []
  return groups.flatMap((group) => {
    if (!isRecord(group)) return []
    const hooks = group['hooks']
    if (!Array.isArray(hooks)) return []
    return hooks.filter((hook): hook is Record<string, unknown> => isRecord(hook) && isOurHook(hook))
  })
}

/**
 * A pure function: from settings.json it tells which of our events are missing, and whether the
 * `env` token is the daemon's `token`. The expected URL comes from the same `HOOK_CONTRACT` and
 * `hookUrl` the install writes from.
 */
export function hookInstallState(
  settings: Record<string, unknown>,
  token: string,
  port: number = DAEMON_PORT,
): HookInstallState {
  const hooks = settings['hooks']
  if (!isRecord(hooks)) return { kind: 'not-installed' }
  let anyOurs = false
  const missing: string[] = []
  for (const entry of HOOK_CONTRACT) {
    const ours = ourHooksOf(hooks[entry.event])
    if (ours.length > 0) anyOurs = true
    const expected = hookUrl(port, entry)
    if (!ours.some((hook) => hook['url'] === expected)) missing.push(entry.event)
  }
  if (!anyOurs) return { kind: 'not-installed' }
  const env = settings['env']
  const tokenMismatch = !isRecord(env) || env[TOKEN_ENV] !== token
  if (missing.length === 0 && !tokenMismatch) return { kind: 'current' }
  return { kind: 'stale', missing, tokenMismatch, envMalformed: env !== undefined && !isRecord(env) }
}

/**
 * What to do about a stale install, with its reasons in brackets: the tray's notice
 * (`integrationNotice`) and the setup window's integration row (`SetupState.integrationAdvice`) both
 * show it. A malformed `env` comes first: a reinstall alone cannot write the token into it.
 * `undefined` when the install is not stale.
 */
export function staleAdvice(state: HookInstallState): string | undefined {
  if (state.kind !== 'stale') return undefined
  const reasons = [
    ...(state.missing.length > 0 ? [t('integration.stale.missing', { count: state.missing.length })] : []),
    ...(state.envMalformed ? [t('integration.stale.envMalformed')] : state.tokenMismatch ? [t('integration.stale.token')] : []),
  ]
  const action = state.envMalformed ? t('integration.stale.fixByHand') : t('integration.stale.reinstall')
  return t('integration.stale.advice', { action, reasons: reasons.join(', ') })
}

/** The one line shown in the tray, or `undefined` if there is nothing to say. */
export function integrationNotice(state: HookInstallState): string | undefined {
  const advice = staleAdvice(state)
  return advice === undefined ? undefined : t('integration.notice', { advice })
}

/**
 * The overlay's line above its status bar, with the key to the settings, or `undefined`: a stale
 * install as in the tray (`integrationNotice`), and a missing one, without which no request comes
 * and the list would look like nothing waits. An unreadable `settings.json` (`unknown`) says nothing.
 */
export function overlayIntegrationNotice(state: HookInstallState): string | undefined {
  const notice = state.kind === 'not-installed' ? t('integration.notInstalledNotice') : integrationNotice(state)
  return notice === undefined ? undefined : t('integration.overlayNotice', { notice })
}

/**
 * Where the status line of `settings.json` stands, for the setup window's checkbox
 * (`StatusLineKind`): today's of ours is `on`; none, or only the retired one, is `off` (turning it
 * on replaces the retired one); any other is `foreign`, which the checkbox never replaces.
 */
export function statusLineKind(settings: Record<string, unknown>): Exclude<StatusLineKind, 'unknown'> {
  const statusLine = settings['statusLine']
  if (isOurStatusLine(statusLine)) return 'on'
  if (statusLine === undefined || isRetiredStatusLine(statusLine)) return 'off'
  return 'foreign'
}

/**
 * The pure transformation of turning our statusLine on: written as the current command, unless a
 * foreign status line is there, which stays untouched and is reported as the conflict.
 */
export function applyStatusLine(
  existing: Record<string, unknown>,
  port: number,
): { settings: Record<string, unknown>; conflict?: string } {
  if (statusLineKind(existing) === 'foreign') return { settings: { ...existing }, conflict: t('statusLine.foreign') }
  return { settings: { ...existing, statusLine: ourStatusLine(port) } }
}

/** The pure transformation of turning our statusLine off: only ours goes (the retired one too). */
export function removeStatusLine(existing: Record<string, unknown>): Record<string, unknown> {
  return withoutOurStatusLine(existing)
}

/** settings.json as read: missing, unreadable or unparsable (`unknown`), or its object. */
type SettingsRead = { kind: 'missing' } | { kind: 'unknown' } | { kind: 'read'; settings: Record<string, unknown> }

/** Only reads: it looks for settings.json where the install writes it (`userSettingsPath`), and never writes it. */
async function readSettings(claudeDir: string): Promise<SettingsRead> {
  let raw: string
  try {
    raw = await readFile(userSettingsPath(claudeDir), 'utf8')
  } catch (error) {
    return isNotFoundError(error) ? { kind: 'missing' } : { kind: 'unknown' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { kind: 'unknown' }
  }
  return isRecord(parsed) ? { kind: 'read', settings: parsed } : { kind: 'unknown' }
}

/** Only reads (`readSettings`). A missing file: not installed. Every other read or parse error is `unknown`. */
export async function readHookInstallState(claudeDir: string, token: string): Promise<HookInstallState> {
  const read = await readSettings(claudeDir)
  if (read.kind === 'missing') return { kind: 'not-installed' }
  return read.kind === 'unknown' ? { kind: 'unknown' } : hookInstallState(read.settings, token)
}

/** Only reads (`readSettings`). A missing file: `off`. Every other read or parse error is `unknown`. */
export async function readStatusLineKind(claudeDir: string): Promise<StatusLineKind> {
  const read = await readSettings(claudeDir)
  if (read.kind === 'missing') return 'off'
  return read.kind === 'unknown' ? 'unknown' : statusLineKind(read.settings)
}

/** Installs into the user's settings.json. Returns the descriptions of the conflicts. */
export async function installIntegration(
  claudeDir: string,
  options: IntegrationOptions,
): Promise<string[]> {
  let conflicts: string[] = []
  await transformSettingsFile(userSettingsPath(claudeDir), (existing) => {
    const result = applyIntegration(existing, options)
    conflicts = result.conflicts
    return result.settings
  })
  return conflicts
}

/** Removes our own entries from the user's settings.json. */
export function uninstallIntegration(claudeDir: string): Promise<void> {
  return transformSettingsFile(userSettingsPath(claudeDir), removeIntegration)
}

/**
 * Turns our statusLine on in the user's settings.json (`applyStatusLine`). Returns the conflict's
 * text when a foreign status line kept it off, else `undefined`.
 */
export async function installStatusLine(claudeDir: string, port: number): Promise<string | undefined> {
  let conflict: string | undefined
  await transformSettingsFile(userSettingsPath(claudeDir), (existing) => {
    const result = applyStatusLine(existing, port)
    conflict = result.conflict
    return result.settings
  })
  return conflict
}

/** Turns our statusLine off in the user's settings.json (`removeStatusLine`). */
export function uninstallStatusLine(claudeDir: string): Promise<void> {
  return transformSettingsFile(userSettingsPath(claudeDir), removeStatusLine)
}
