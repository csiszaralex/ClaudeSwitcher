import type { AppRuleProblem, PermissionKind } from '@claudeswitcher/core'
import {
  appRuleProblem,
  formatRule,
  isCommandTool,
  isRecord,
  lastPathSegment,
  needsConfirmation,
  parseRules,
  ruleCovers,
  settingsRuleTool,
} from '@claudeswitcher/core/browser'
import { appRuleProblemText } from '../shared/app-rules.js'
import { t } from '../shared/i18n.js'
import type {
  OpenRulesFileReply,
  PickFolderReply,
  RuleFileSource,
  RuleFolder,
  RuleLists,
  RulesEditRefusal,
  RulesEditReply,
  RuleSource,
  RuleSourceReply,
  RulesLoadReply,
} from '../shared/setup-channels.js'
import { isVolumeRoot } from './rule-editor.js'

/**
 * The rules tab's pure part (`RulesTab.tsx` draws it): the readers of the rules channels' replies,
 * the list grouped as Claude Code evaluates it, each source's state, why an allow rule still asks or
 * is denied (design §2.7, through core `ruleCovers`), and the live check of a rule being added or
 * changed.
 */

/** Claude Code's evaluation order: deny, then ask, then allow; the first match decides (design §1.1). */
const KIND_ORDER: readonly PermissionKind[] = ['deny', 'ask', 'allow']

/** The sources in the list's order, as `rules:load` answers them. */
const SOURCE_ORDER: readonly RuleSource[] = ['user', 'project', 'local', 'app']

/** Every refusal code of `rules:edit` but `app-rule-refused`, which carries its problem. */
const EDIT_REFUSALS: Record<RulesEditRefusal, true> = {
  'invalid-request': true,
  'folder-refused': true,
  'invalid-rule': true,
  duplicate: true,
  'changed-meanwhile': true,
  'hand-formatted': true,
  unreadable: true,
  'file-missing': true,
  'wrong-types': true,
  'write-failed': true,
}

/** Every core `AppRuleProblem`, to read an `app-rule-refused` reply. */
const APP_RULE_PROBLEMS: Record<AppRuleProblem, true> = {
  'line-break': true,
  malformed: true,
  'tool-not-allowed': true,
  'bare-tool': true,
  'wildcard-only': true,
  quote: true,
  'no-program': true,
  'inner-wildcard': true,
  'webfetch-form': true,
  'mcp-form': true,
}

const isRuleSource = (value: unknown): value is RuleSource => SOURCE_ORDER.some((source) => source === value)
const isEditRefusal = (value: unknown): value is RulesEditRefusal =>
  typeof value === 'string' && Object.hasOwn(EDIT_REFUSALS, value)
const isAppRuleProblem = (value: unknown): value is AppRuleProblem =>
  typeof value === 'string' && Object.hasOwn(APP_RULE_PROBLEMS, value)

function readStrings(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const strings = raw.filter((item): item is string => typeof item === 'string')
  return strings.length === raw.length ? strings : undefined
}

/** The folders of `rules:folders`, or `undefined` when the reply is malformed. */
export function readRuleFolders(raw: unknown): RuleFolder[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const folders: RuleFolder[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item['folder'] !== 'string' || typeof item['name'] !== 'string') return undefined
    folders.push({ folder: item['folder'], name: item['name'] })
  }
  return folders
}

/** The reply of `rules:pick-folder`, or `undefined` when malformed. */
export function readPickFolderReply(raw: unknown): PickFolderReply | undefined {
  if (!isRecord(raw)) return undefined
  if (raw['ok'] === true) {
    const [folder] = readRuleFolders([raw['folder']]) ?? []
    return folder === undefined ? undefined : { ok: true, folder }
  }
  const { code } = raw
  return raw['ok'] === false && (code === 'cancelled' || code === 'folder-invalid') ? { ok: false, code } : undefined
}

function readLists(raw: unknown): RuleLists | undefined {
  if (!isRecord(raw)) return undefined
  const allow = readStrings(raw['allow'])
  const ask = readStrings(raw['ask'])
  const deny = readStrings(raw['deny'])
  const additionalDirectories = readStrings(raw['additionalDirectories'])
  const { defaultMode } = raw
  if (allow === undefined || ask === undefined || deny === undefined || additionalDirectories === undefined) return undefined
  if (defaultMode !== undefined && typeof defaultMode !== 'string') return undefined
  return { allow, ask, deny, additionalDirectories, defaultMode }
}

function readSource(raw: unknown): RuleSourceReply | undefined {
  if (!isRecord(raw)) return undefined
  const { source, state } = raw
  if (!isRuleSource(source)) return undefined
  if (state === 'missing') return { source, state }
  if (state === 'unreadable') return typeof raw['message'] === 'string' ? { source, state, message: raw['message'] } : undefined
  // Only the app source is `partial`: a file the app writes whole is never read in part.
  if (state !== 'ok' && state !== 'hand-formatted' && !(state === 'partial' && source === 'app')) return undefined
  const lists = readLists(raw['lists'])
  return lists === undefined ? undefined : { source, state, lists }
}

/** The reply of `rules:load`, or `undefined` when malformed: the four sources each once, in their order. */
export function readRulesLoadReply(raw: unknown): RulesLoadReply | undefined {
  if (!isRecord(raw)) return undefined
  if (raw['ok'] === false) {
    const { code } = raw
    return code === 'invalid-request' || code === 'folder-refused' ? { ok: false, code } : undefined
  }
  if (raw['ok'] !== true || typeof raw['folder'] !== 'string' || !Array.isArray(raw['sources'])) return undefined
  const sources: RuleSourceReply[] = []
  for (const item of raw['sources']) {
    const source = readSource(item)
    if (source === undefined) return undefined
    sources.push(source)
  }
  if (sources.map((source) => source.source).join() !== SOURCE_ORDER.join()) return undefined
  return { ok: true, folder: raw['folder'], sources }
}

/** The reply of `rules:edit`, or `undefined` when malformed. */
export function readRulesEditReply(raw: unknown): RulesEditReply | undefined {
  if (!isRecord(raw)) return undefined
  if (raw['ok'] === true) return { ok: true }
  if (raw['ok'] !== false) return undefined
  const { code, problem } = raw
  if (code === 'app-rule-refused') return isAppRuleProblem(problem) ? { ok: false, code, problem } : undefined
  return isEditRefusal(code) ? { ok: false, code } : undefined
}

/** The reply of `rules:open-file`, or `undefined` when malformed. */
export function readOpenRulesFileReply(raw: unknown): OpenRulesFileReply | undefined {
  if (!isRecord(raw)) return undefined
  if (raw['ok'] === true) return { ok: true }
  const { code } = raw
  return raw['ok'] === false && (code === 'invalid-request' || code === 'folder-refused' || code === 'open-failed')
    ? { ok: false, code }
    : undefined
}

/** The text of a refused edit, load or open (`rules.refusal.*`; an app rule's problem by `appRuleProblemText`). */
export function refusalText(reply: Exclude<RulesEditReply | OpenRulesFileReply, { ok: true }>, rule: string): string {
  return reply.code === 'app-rule-refused' ? appRuleProblemText(rule, reply.problem) : t(`rules.refusal.${reply.code}`)
}

/** A folder of the picker: its base name, the full path in the tooltip. */
export interface FolderOption {
  folder: string
  label: string
}

/**
 * The picker's folders by base name (`RuleFolder.name`); two projects with the same base name get
 * their full path too, or the list could not tell them apart.
 */
export function folderOptions(folders: readonly RuleFolder[]): FolderOption[] {
  return folders.map(({ folder, name }) => {
    const twins = folders.filter((other) => other.name === name).length
    return { folder, label: twins > 1 ? t('rules.folderTwin', { name, folder }) : name }
  })
}

/** A folder's base name as main names it (`rules-service.ts`, `RuleFolder.name`). */
export function folderName(folder: string): string {
  return lastPathSegment(folder) ?? folder
}

/** A source's label in the list (`rules.source.*`). */
function sourceLabel(source: RuleSource): string {
  return source === 'app' ? t('rules.source.app') : t(`rules.source.${source}`, { file: t(`rules.file.${source}`) })
}

/** A kind's label in the list and the add form (`rules.kind.*`). */
export function kindLabel(kind: PermissionKind): string {
  return t(`rules.kind.${kind}`)
}

/** One source as the tab shows it, above the list. */
export interface SourceView {
  source: RuleSource
  label: string
  state: RuleSourceReply['state']
  /** The state's sentence; absent while the source is `ok`. */
  note?: string
  /** Its rules can be changed and removed: only a source the app may write (`ok`); a `partial` app source is read only. */
  editable: boolean
  /** A rule can be added to it: `ok`, or a missing project file, which the add creates. */
  canAdd: boolean
  /** "Megnyitás": a hand-formatted file, which only an editor changes. */
  canOpen: boolean
  additionalDirectories: string[]
  defaultMode: string | undefined
}

/** What the "Legyen app szabály" offer does for a shadowed allow rule. */
type AppRuleOffer =
  /** Adds the rule as an app rule at once. */
  | { kind: 'add' }
  /** Opens the add form with the rule, where its confirmations are asked first. */
  | { kind: 'confirm' }
  /** The project already has this app rule. */
  | { kind: 'exists' }
  /** Core `appRuleProblem` refuses the rule as an app rule: the reason instead of the offer. */
  | { kind: 'refused'; reason: string }

/** One reason an allow rule does not, or not always, allow (design §2.7). */
export interface RuleNote {
  /** `ask` and `deny`: an ask or deny rule covers it all; `some`: in part; `unknown`: the app cannot tell. */
  tone: 'ask' | 'deny' | 'some' | 'unknown'
  text: string
  /** Only with `ask`, while the app rules can be written. */
  offer?: AppRuleOffer
}

export interface RuleRow {
  source: RuleSource
  kind: PermissionKind
  rule: string
  editable: boolean
  notes: RuleNote[]
}

interface SourceSection {
  source: RuleSource
  label: string
  rows: RuleRow[]
}

interface KindGroup {
  kind: PermissionKind
  label: string
  /** The sources that have rules of this kind, in the sources' order. */
  sections: SourceSection[]
}

export interface RulesView {
  folder: string
  sources: SourceView[]
  groups: KindGroup[]
}

/** Whether the source was read with its rules (`ok`, `hand-formatted`, `partial`), read only for the last two. */
function hasLists(reply: RuleSourceReply): reply is Extract<RuleSourceReply, { lists: RuleLists }> {
  return 'lists' in reply
}

function stateNote(reply: RuleSourceReply): string | undefined {
  switch (reply.state) {
    case 'ok':
      return undefined
    case 'hand-formatted':
      return t('rules.state.handFormatted')
    case 'partial':
      return t('rules.state.partialApp')
    case 'unreadable':
      return t('rules.state.unreadable', { message: reply.message })
    case 'missing':
      if (reply.source === 'user') return t('rules.state.missingUser')
      if (reply.source === 'local') return t('rules.state.missingLocal')
      return reply.source === 'project' ? t('rules.state.missingProject') : t('rules.state.missingApp')
  }
}

function sourceView(reply: RuleSourceReply): SourceView {
  const lists = hasLists(reply) ? reply.lists : undefined
  const note = stateNote(reply)
  return {
    source: reply.source,
    label: sourceLabel(reply.source),
    state: reply.state,
    ...(note === undefined ? {} : { note }),
    editable: reply.state === 'ok',
    // The user file is never created: missing, it means the integration is not installed either.
    canAdd: reply.state === 'ok' || (reply.state === 'missing' && (reply.source === 'project' || reply.source === 'local')),
    canOpen: reply.state === 'hand-formatted' && reply.source !== 'app',
    additionalDirectories: lists?.additionalDirectories ?? [],
    defaultMode: lists?.defaultMode,
  }
}

/** The texts to confirm before `rule` becomes an app rule of `folder`: a broad rule, a whole drive or share. */
function appRuleConfirmations(rule: string, folder: string): string[] {
  const texts: string[] = []
  if (needsConfirmation(rule)) texts.push(t('appRule.confirmShort', { rules: rule }))
  if (isVolumeRoot(folder)) texts.push(t('appRule.confirmDriveRoot', { folder }))
  return texts
}

function appRuleOffer(rule: string, folder: string, app: RuleSourceReply | undefined): AppRuleOffer | undefined {
  // Only an `ok` app rules file takes the add: a `partial` or `unreadable` one refuses it, and its state says why.
  if (app?.state !== 'ok') return undefined
  if (app.lists.allow.includes(rule)) return { kind: 'exists' }
  const problem = appRuleProblem(rule)
  if (problem !== undefined) return { kind: 'refused', reason: appRuleProblemText(rule, problem) }
  return appRuleConfirmations(rule, folder).length > 0 ? { kind: 'confirm' } : { kind: 'add' }
}

/**
 * Whether an `unknown` coverage is worth a note: only between two Bash or two PowerShell rules, where
 * it means a `*` that is not the trailing one (or content of wildcards only). For other tools
 * `ruleCovers` gives `unknown` for any two different texts (it compares no path globs), which would
 * put a note under every Read or Edit rule.
 */
function unknownMatters(outer: string, inner: string): boolean {
  const tool = settingsRuleTool(inner)
  return tool !== undefined && isCommandTool(tool) && settingsRuleTool(outer) === tool
}

interface Covering {
  kind: 'ask' | 'deny'
  source: RuleFileSource
  rule: string
  coverage: 'all' | 'some' | 'unknown'
}

/**
 * Why an allow rule of `source` does not always allow (design §2.7): every ask and deny rule of the
 * three files compared by `ruleCovers`. A Claude Code allow rule is checked against both, an app rule
 * only against deny rules (an app rule exists to answer what an ask rule prompts for). A deny that
 * covers the rule is all there is to say; else an ask that covers it (with the app rule offer for a
 * Claude Code rule), the partial overlaps and the cases the app cannot decide.
 */
function notesFor(
  rule: string,
  source: RuleSource,
  files: readonly RuleSourceReply[],
  folder: string,
  app: RuleSourceReply | undefined,
): RuleNote[] {
  const kinds: readonly ('ask' | 'deny')[] = source === 'app' ? ['deny'] : ['deny', 'ask']
  const covering: Covering[] = []
  for (const file of files) {
    if (file.source === 'app' || !hasLists(file)) continue
    for (const kind of kinds) {
      for (const other of file.lists[kind]) {
        const coverage = ruleCovers(other, rule)
        if (coverage === 'none') continue
        if (coverage === 'unknown' && !unknownMatters(other, rule)) continue
        covering.push({ kind, source: file.source, rule: other, coverage })
      }
    }
  }
  const fileName = (cover: Covering): string => t(`rules.file.${cover.source}`)
  const deny = covering.find((cover) => cover.kind === 'deny' && cover.coverage === 'all')
  if (deny !== undefined) {
    const values = { rule: deny.rule, source: fileName(deny) }
    return [{ tone: 'deny', text: source === 'app' ? t('rules.shadow.denyApp', values) : t('rules.shadow.deny', values) }]
  }
  const notes: RuleNote[] = []
  const ask = covering.find((cover) => cover.kind === 'ask' && cover.coverage === 'all')
  if (ask !== undefined) {
    const offer = appRuleOffer(rule, folder, app)
    notes.push({
      tone: 'ask',
      text: t('rules.shadow.ask', { rule: ask.rule, source: fileName(ask) }),
      ...(offer === undefined ? {} : { offer }),
    })
  }
  for (const cover of covering) {
    const values = { rule: cover.rule, source: fileName(cover) }
    if (cover.coverage === 'some' && cover.kind === 'deny') notes.push({ tone: 'some', text: t('rules.shadow.someDeny', values) })
    // Once an ask covers the whole rule, a partial ask adds nothing.
    if (cover.coverage === 'some' && cover.kind === 'ask' && ask === undefined) {
      notes.push({ tone: 'some', text: t('rules.shadow.someAsk', values) })
    }
    if (cover.coverage === 'unknown') notes.push({ tone: 'unknown', text: t('rules.shadow.unknown', values) })
  }
  return notes
}

/**
 * The tab's view of a loaded project: each source's state, and the rules grouped by kind in Claude
 * Code's order (deny, ask, allow) and within a kind by source (user, project, local, app). An
 * unreadable or missing source lists no rules. Every allow rule, the user file's too, gets the
 * reasons it does not always allow: Claude Code merges the rules of every file before it applies
 * the order (design §1.1), so a user allow under an ask is as silent as a project one.
 */
export function rulesView(reply: { folder: string; sources: readonly RuleSourceReply[] }): RulesView {
  const app = reply.sources.find((source) => source.source === 'app')
  const groups = KIND_ORDER.map((kind): KindGroup => {
    const sections: SourceSection[] = []
    for (const source of SOURCE_ORDER) {
      const found = reply.sources.find((item) => item.source === source)
      if (found === undefined || !hasLists(found)) continue
      const rules = found.lists[kind]
      if (rules.length === 0) continue
      sections.push({
        source,
        label: sourceLabel(source),
        rows: rules.map((rule) => ({
          source,
          kind,
          rule,
          editable: found.state === 'ok',
          notes: kind === 'allow' ? notesFor(rule, source, reply.sources, reply.folder, app) : [],
        })),
      })
    }
    return { kind, label: kindLabel(kind), sections }
  })
  return { folder: reply.folder, sources: reply.sources.map(sourceView), groups }
}

/** The kinds a source takes in the add form: an app rule only allows (design §4). */
export function kindsFor(source: RuleSource): PermissionKind[] {
  return source === 'app' ? ['allow'] : [...KIND_ORDER]
}

/** The live check of a rule typed into the add form or a row's change field. */
export interface RuleTextCheck {
  /** The rule in `formatRule` form, ready to send; absent while the text is no rule or refused. */
  rule?: string
  /** Why it cannot be sent; absent for an empty text, which simply cannot be sent yet. */
  problem?: string
  /** For an app rule: the texts to tick before it can be sent (`appRuleConfirmations`). */
  confirmations: string[]
}

/**
 * Checks one rule text, trimmed, as the service will, and which confirmations an app rule needs. A
 * Claude Code file takes any rule core `settingsRuleTool` reads, the MCP server forms included; an
 * app rule is read by core `parseRules` and `formatRule`, then checked by `appRuleProblem`.
 */
export function checkRuleText(text: string, source: RuleSource, folder: string): RuleTextCheck {
  const trimmed = text.trim()
  if (trimmed === '') return { confirmations: [] }
  if (source !== 'app') {
    return settingsRuleTool(trimmed) === undefined
      ? { problem: appRuleProblemText(trimmed, 'malformed'), confirmations: [] }
      : { rule: trimmed, confirmations: [] }
  }
  const parsed = parseRules(trimmed)
  const only = parsed.ok && parsed.rules.length === 1 ? parsed.rules[0] : undefined
  if (only === undefined) return { problem: appRuleProblemText(trimmed, 'malformed'), confirmations: [] }
  const rule = formatRule(only)
  const problem = appRuleProblem(rule)
  if (problem !== undefined) return { problem: appRuleProblemText(rule, problem), confirmations: [] }
  return { rule, confirmations: appRuleConfirmations(rule, folder) }
}
