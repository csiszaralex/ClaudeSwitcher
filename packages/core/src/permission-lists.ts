import { isRecord } from './guards.js'
import { settingsRuleTool } from './app-rule.js'

/**
 * The permission lists of a Claude Code settings file (`permissions.allow`, `.ask`, `.deny`), read
 * and edited without touching anything else in the file. Pure: the desktop's rules service reads
 * the file and writes it through `settings-writer.ts` `transformSettingsFile`. The design:
 * `docs/superpowers/specs/2026-12-03-rules-design.md` §1.4 and §2.6.
 */

/** The three rule lists under `permissions`. */
export type PermissionKind = 'allow' | 'ask' | 'deny'

const PERMISSION_KINDS: readonly PermissionKind[] = ['allow', 'ask', 'deny']

/** True for one of the three list names: for input that crosses a process boundary. */
export function isPermissionKind(value: unknown): value is PermissionKind {
  return PERMISSION_KINDS.some((kind) => kind === value)
}

/**
 * What the rules view may know of a settings file: the lists, nothing else. The user file holds the
 * hook token in `env` (spec §1.4), so no other key of the object ever gets into this shape.
 */
interface PermissionLists {
  allow: string[]
  ask: string[]
  deny: string[]
  additionalDirectories: string[]
  defaultMode: string | undefined
}

/** Why the `permissions` part of a settings object cannot be read or edited safely. */
type PermissionsShapeProblem =
  /** The settings value is not a JSON object. */
  | 'settings-not-object'
  /** `permissions` is present but not an object. */
  | 'permissions-not-object'
  /** A list (`allow`, `ask`, `deny`, `additionalDirectories`) is present but not an array of strings, or `defaultMode` is present but not a string; `field` names it. */
  | 'field-wrong-type'

export type PermissionListsResult =
  | { ok: true; lists: PermissionLists }
  | { ok: false; problem: PermissionsShapeProblem; field?: string }

/** The array of strings, copied; `[]` when missing; `undefined` when present but of another type. */
function stringList(value: unknown): string[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const list: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return undefined
    list.push(item)
  }
  return list
}

type PermissionsRead =
  | { ok: true; settings: Record<string, unknown>; permissions: Record<string, unknown> }
  | { ok: false; problem: PermissionsShapeProblem }

/** The settings object and its `permissions` object (`{}` when missing), or why they cannot be used. */
function permissionsOf(settings: unknown): PermissionsRead {
  if (!isRecord(settings)) return { ok: false, problem: 'settings-not-object' }
  const permissions = settings['permissions']
  if (permissions === undefined) return { ok: true, settings, permissions: {} }
  if (!isRecord(permissions)) return { ok: false, problem: 'permissions-not-object' }
  return { ok: true, settings, permissions }
}

/**
 * The permission lists of a parsed settings file: a missing list is `[]`, a missing `defaultMode`
 * `undefined`. A value of the wrong type is a problem, not an empty list: a view that showed it
 * empty would hide rules Claude Code may still apply.
 */
export function readPermissionLists(settings: unknown): PermissionListsResult {
  const read = permissionsOf(settings)
  if (!read.ok) return { ok: false, problem: read.problem }
  const { permissions } = read
  const lists: Partial<Record<PermissionKind | 'additionalDirectories', string[]>> = {}
  for (const field of [...PERMISSION_KINDS, 'additionalDirectories'] as const) {
    const list = stringList(permissions[field])
    if (list === undefined) return { ok: false, problem: 'field-wrong-type', field }
    lists[field] = list
  }
  const defaultMode = permissions['defaultMode']
  if (defaultMode !== undefined && typeof defaultMode !== 'string') {
    return { ok: false, problem: 'field-wrong-type', field: 'defaultMode' }
  }
  return {
    ok: true,
    lists: {
      allow: lists.allow ?? [],
      ask: lists.ask ?? [],
      deny: lists.deny ?? [],
      additionalDirectories: lists.additionalDirectories ?? [],
      defaultMode,
    },
  }
}

/**
 * One change to one list. `add` appends, `remove` drops the rule, `replace` puts `next` in the
 * rule's place. `next` is read only by `replace`. The rule a `remove` or `replace` names is compared
 * as an exact string, whatever its form.
 */
export interface RuleEdit {
  kind: PermissionKind
  op: 'add' | 'remove' | 'replace'
  rule: string
  next?: string
}

const RULE_EDIT_OPS: readonly RuleEdit['op'][] = ['add', 'remove', 'replace']

/** Why an edit was not applied. */
type RuleEditRefusal =
  | PermissionsShapeProblem
  /** A `kind` or `op` outside the type: input from another process that skipped its check. */
  | 'invalid-edit'
  /** `add`'s `rule` or `replace`'s `next` is not one rule of a settings file (`app-rule.ts` `settingsRuleTool`). */
  | 'invalid-rule'
  /** `replace` without `next`. */
  | 'replace-needs-next'
  /** `add` of a rule the list already has, or `replace` to one it already has. */
  | 'duplicate'
  /**
   * `remove` or `replace` of a rule the list read now does not have: the file changed since the
   * caller saw it. The caller reloads (the view says "megváltozott közben").
   */
  | 'changed-meanwhile'

export type RuleEditResult =
  | { ok: true; settings: Record<string, unknown> }
  | { ok: false; refusal: RuleEditRefusal; field?: string }

/**
 * The new list, or the refusal. Only a text that goes into the list is read as a rule
 * (`app-rule.ts` `settingsRuleTool`); the rule a `remove` or `replace` names needs only to be in the
 * list, so a malformed rule written by hand can still be removed or corrected.
 */
function editedList(list: string[], edit: RuleEdit): string[] | RuleEditRefusal {
  switch (edit.op) {
    case 'add':
      if (settingsRuleTool(edit.rule) === undefined) return 'invalid-rule'
      return list.includes(edit.rule) ? 'duplicate' : [...list, edit.rule]
    case 'remove':
      return list.includes(edit.rule) ? list.filter((rule) => rule !== edit.rule) : 'changed-meanwhile'
    case 'replace': {
      const { next } = edit
      if (next === undefined) return 'replace-needs-next'
      if (settingsRuleTool(next) === undefined) return 'invalid-rule'
      const index = list.indexOf(edit.rule)
      if (index === -1) return 'changed-meanwhile'
      if (list.includes(next)) return 'duplicate'
      return list.with(index, next)
    }
  }
}

/**
 * The settings object with one list edited, as a new object: the input is never changed. Every
 * other key keeps its value and its place; a `permissions` key or a list that `add` creates goes
 * last. A `remove` of the last rule leaves `[]` rather than deleting the key, so a later
 * `add` puts the list back in the same place.
 * Meant to run inside `transformSettingsFile`'s transform, on the content read right before the
 * write, so `changed-meanwhile` compares against the file as it is now.
 */
export function applyRuleEdit(settings: unknown, edit: RuleEdit): RuleEditResult {
  if (!isPermissionKind(edit.kind) || !RULE_EDIT_OPS.includes(edit.op)) return { ok: false, refusal: 'invalid-edit' }
  const read = permissionsOf(settings)
  if (!read.ok) return { ok: false, refusal: read.problem }
  const list = stringList(read.permissions[edit.kind])
  if (list === undefined) return { ok: false, refusal: 'field-wrong-type', field: edit.kind }
  const next = editedList(list, edit)
  if (!Array.isArray(next)) return { ok: false, refusal: next }
  return { ok: true, settings: { ...read.settings, permissions: { ...read.permissions, [edit.kind]: next } } }
}

/** The line end a settings file is written with. */
export type LineEnd = 'lf' | 'crlf'

/** `crlf` when the text has line ends and every one of them is CRLF; `lf` otherwise (also for a mix). */
export function lineEndOf(raw: string): LineEnd {
  return raw.includes('\n') && raw.split('\r\n').every((part) => !part.includes('\n')) ? 'crlf' : 'lf'
}

/**
 * The one text form of a settings file: two-space JSON with a final line end. Measured: Claude
 * Code writes `~/.claude/settings.json` in exactly this form with LF (spec §1.4). `JSON.stringify`
 * escapes a line break inside a string, so every line end in the text is a structural one.
 */
export function settingsText(value: Record<string, unknown>, lineEnd: LineEnd): string {
  const text = JSON.stringify(value, null, 2) + '\n'
  return lineEnd === 'crlf' ? text.replaceAll('\n', '\r\n') : text
}

/**
 * True when a parse and `settingsText` give the same text back (LF, or CRLF on every line), so a
 * write changes nothing outside the edit. False for text that does not parse, other indentation,
 * inline arrays, mixed line ends, a missing final line end, a duplicate key (`JSON.parse` keeps
 * the last one, so the round trip drops the other), and JSON that is not an object (no settings file).
 */
export function isCanonicalJson(raw: string): boolean {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return false
  }
  return isRecord(parsed) && raw === settingsText(parsed, lineEndOf(raw))
}
