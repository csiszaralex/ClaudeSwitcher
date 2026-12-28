/**
 * Test support shared by every package: temp directories, the measured hook payloads, a fake
 * process probe and a fake Claude config directory. Only tests import it, through the dev-only
 * `@claudeswitcher/core/testing` export, which points at this source file: the build tsconfig
 * excludes it, so it is not in `dist/` and no runtime bundle reaches it.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { onTestFinished } from 'vitest'
import { parsePermissionRequest, type PermissionRequestInfo } from './decision.js'
import { parseElicitation } from './elicitation.js'
import { isRecord } from './guards.js'
import type { ProcessProbe } from './liveness.js'
import { sessionsDir } from './paths.js'

/**
 * A fresh directory in the system temp folder, removed when the running test finishes. Call it from
 * a test or from `beforeEach`, because `onTestFinished` ties the clean-up to the running test; not
 * from `beforeAll`.
 */
export async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** The hook bodies recorded live by the permission spike, keyed by name. */
const HOOK_PAYLOADS: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/hook-payloads.json', import.meta.url), 'utf8'),
)

/** One recorded hook body. Throws for a name the fixture file lacks, so a typo fails loudly. */
export function hookPayload(name: string): Record<string, unknown> {
  const value = isRecord(HOOK_PAYLOADS) && Object.hasOwn(HOOK_PAYLOADS, name) ? HOOK_PAYLOADS[name] : undefined
  if (value === undefined) throw new Error(`unknown fixture: ${name}`)
  if (!isRecord(value)) throw new Error(`fixture ${name} is not an object`)
  return value
}

/** A recorded PermissionRequest body, parsed. Throws if the fixture exists but does not parse. */
export function parsedPayload(name: string): PermissionRequestInfo {
  const info = parsePermissionRequest(hookPayload(name))
  if (info === undefined) throw new Error(`fixture ${name} did not parse`)
  return info
}

/**
 * An Elicitation hook body for an MCP server's link: the fields measured with the VS Code extension
 * (design doc, "An MCP server's request"), every value invented; `overrides` replaces single fields.
 */
export function elicitationPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: '3d5b8f20-6a17-4c9e-b2d4-8e0f1a2b3c4d',
    cwd: 'p:\\proj\\alpha',
    hook_event_name: 'Elicitation',
    mcp_server_name: 'ads',
    message: 'Approve the change with your code.',
    mode: 'url',
    url: 'https://approve.example.com/a/1?token=invented',
    elicitation_id: 'elicitation-1',
    ...overrides,
  }
}

/** `elicitationPayload`, parsed: a held `link` request. */
export function parsedLink(overrides: Record<string, unknown> = {}): PermissionRequestInfo {
  const info = parseElicitation(elicitationPayload(overrides))
  if (info === undefined) throw new Error('the elicitation did not parse')
  return info
}

/**
 * An Elicitation hook body for an MCP server's form, one field of every type, in the measured shape
 * with invented texts; `overrides` replaces single fields of the body.
 */
export function formPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return elicitationPayload({
    mode: 'form',
    message: 'Fill in the campaign.',
    url: undefined,
    elicitation_id: undefined,
    requested_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', title: 'Name', description: 'At least 3 letters', minLength: 3 },
        email: { type: 'string', title: 'Email', format: 'email' },
        budget: { type: 'integer', title: 'Budget', minimum: 100, maximum: 5000, default: 1000 },
        start: { type: 'string', title: 'Start', format: 'date' },
        platform: { type: 'string', title: 'Platform', oneOf: [{ const: 'g', title: 'Google' }, { const: 'm', title: 'Meta' }] },
        days: { type: 'array', title: 'Days', items: { type: 'string', enum: ['mon', 'wed', 'fri'] } },
        live: { type: 'boolean', title: 'Live', default: false },
      },
      required: ['name', 'budget', 'platform'],
    },
    ...overrides,
  })
}

/** `formPayload`, parsed: a held `form` request. */
export function parsedForm(overrides: Record<string, unknown> = {}): PermissionRequestInfo {
  const info = parseElicitation(formPayload(overrides))
  if (info === undefined) throw new Error('the form did not parse')
  return info
}

/**
 * A process probe that answers without a process snapshot. By default every pid is alive, runs the
 * `Code` image and has an unknown start time; `overrides` replaces single answers.
 */
export function fakeProbe(overrides: Partial<ProcessProbe> = {}): ProcessProbe {
  return {
    isAlive: () => true,
    imageName: () => 'Code',
    startedAtMs: () => undefined,
    refresh: () => Promise.resolve(),
    ...overrides,
  }
}

/** Writes the session record the scanner and daemon tests start from: pid 100, session `sid-100`. */
export async function writeSessionRecord(claudeDir: string): Promise<void> {
  await mkdir(sessionsDir(claudeDir), { recursive: true })
  await writeFile(
    path.join(sessionsDir(claudeDir), '100.json'),
    JSON.stringify({
      pid: 100, sessionId: 'sid-100', cwd: 'p:\\proj\\alpha',
      startedAt: 1, procStart: 'ps-100', name: 'alpha-01',
    }),
  )
}
