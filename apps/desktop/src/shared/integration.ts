/**
 * The states of the Claude Code integration in `settings.json`, as one list:
 * `main/claude-integration.ts` `HookInstallState` is built from it, and the setup window checks the
 * state it receives against it.
 * Compiled by both the main and the renderer projects, so it imports no `node:` module.
 */
export const INTEGRATION_KINDS = ['current', 'stale', 'not-installed', 'unknown'] as const

export type IntegrationKind = (typeof INTEGRATION_KINDS)[number]

export function isIntegrationKind(value: unknown): value is IntegrationKind {
  return INTEGRATION_KINDS.some((kind) => kind === value)
}

/**
 * Where our statusLine stands in `settings.json`, as one list: `main/claude-integration.ts`
 * `statusLineKind` gives it, and the setup window's checkbox checks it against this list. `on`:
 * ours is installed; `off`: no status line, or only the retired one of an earlier version;
 * `foreign`: another status line, which the app never replaces; `unknown`: the file could not be
 * read or parsed.
 */
const STATUS_LINE_KINDS = ['on', 'off', 'foreign', 'unknown'] as const

export type StatusLineKind = (typeof STATUS_LINE_KINDS)[number]

export function isStatusLineKind(value: unknown): value is StatusLineKind {
  return STATUS_LINE_KINDS.some((kind) => kind === value)
}
