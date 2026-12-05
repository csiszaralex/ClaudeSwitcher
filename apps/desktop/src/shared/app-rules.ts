import type { AppRuleProblem } from '@claudeswitcher/core'
import { appRuleMatch, appRuleProblem, insideProject, isRecord, projectFolder, projectKey, settingsRuleTool } from '@claudeswitcher/core/browser'
import type { SessionFacts } from '@claudeswitcher/daemon'
import type { AutoAcceptRequest } from './auto-accept.js'
import { t } from './i18n.js'
import { requestSource } from './request-source.js'
import { sandboxDisabled } from './sandbox.js'

/**
 * App rules: the app's own allow rules per project folder (design:
 * docs/superpowers/specs/2026-12-03-rules-design.md §2.1 and §2.3). The shape and its one reader,
 * and the decision the daemon host takes with them (`appRuleDecision`). Main owns the file
 * (`main/app-rules.ts` `createAppRules`) and sends the projects to the host
 * (`daemon-host/protocol.ts`), which reads them with the same reader. Compiled by both the main and
 * the renderer projects, so it imports no `node:` module.
 */

/** The file format's version; a file with any other `version` holds no app rules. */
export const APP_RULES_VERSION = 1

/**
 * One project's app rules: `folder` in its display form (core `projectFolder`), compared by its
 * `projectKey` everywhere; `rules` unique, in the user's order, each one `appRuleProblem` accepts.
 */
export interface AppRuleProject {
  folder: string
  rules: string[]
}

/** Writes one line to a log; the reader names the item it dropped and why, never more. */
type Log = (line: string) => void

/**
 * How a log line names a rule: by its tool name only, as core `settingsRuleTool` gives it (`Bash rule`;
 * an MCP rule by its whole text, `mcp__github__* rule`), or as an `unreadable rule` when `text` is
 * not one rule of a settings file. A rule's text never reaches a log: Claude Code saves exact
 * commands as rules, and such a command, like an app rule's prefix
 * (`Bash(curl -u name:password https://x *)`), can hold a secret. An MCP rule's text holds only
 * name characters and `*`.
 */
export function ruleLabel(text: string): string {
  const tool = settingsRuleTool(text)
  return tool === undefined ? 'unreadable rule' : `${tool} rule`
}

/** One entry of the projects list, or `undefined` (logged) when the whole entry is dropped. */
function readProject(raw: unknown, index: number, log: Log): AppRuleProject | undefined {
  if (!isRecord(raw)) {
    log(`[app-rules] dropped project entry ${String(index)}: not an object`)
    return undefined
  }
  const { folder, rules } = raw
  const display = typeof folder === 'string' ? projectFolder(folder) : undefined
  if (display === undefined) {
    log(`[app-rules] dropped project entry ${String(index)}: its folder is not an absolute path`)
    return undefined
  }
  if (!Array.isArray(rules)) {
    log(`[app-rules] dropped project entry ${String(index)} (${display}): its rules are not a list`)
    return undefined
  }
  const kept: string[] = []
  for (const rule of rules) {
    if (typeof rule !== 'string') {
      log(`[app-rules] dropped a rule of ${display}: not a string`)
      continue
    }
    const problem = appRuleProblem(rule)
    if (problem !== undefined) {
      log(`[app-rules] dropped the ${ruleLabel(rule)} of ${display}: ${problem}`)
      continue
    }
    if (kept.includes(rule)) {
      log(`[app-rules] dropped the ${ruleLabel(rule)} of ${display}: a duplicate`)
      continue
    }
    kept.push(rule)
  }
  return { folder: display, rules: kept }
}

/**
 * The projects of a `projects` list (the file's, or a `MainToHost` message's), or `undefined` when
 * `raw` is not a list. Strict per item: an entry that is not an object, whose folder is not
 * absolute (core `projectKey` gives `undefined`), whose rules are not a list, or that names the
 * same project as an earlier entry (equal `projectKey`) is dropped; so is a rule that is not a
 * string, that `appRuleProblem` refuses, or that the entry already holds. Each drop is one `log`
 * line; the rest is kept.
 */
export function readAppRuleProjects(raw: unknown, log: Log): AppRuleProject[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const projects: AppRuleProject[] = []
  const keys = new Set<string>()
  raw.forEach((item: unknown, index) => {
    const project = readProject(item, index, log)
    if (project === undefined) return
    // `projectFolder` gave a display form, so its key exists.
    const key = projectKey(project.folder) ?? ''
    if (keys.has(key)) {
      log(`[app-rules] dropped project entry ${String(index)} (${project.folder}): the same folder as an earlier entry`)
      return
    }
    keys.add(key)
    projects.push(project)
  })
  return projects
}

/**
 * The content of `app-rules.json` (already parsed) as projects, or `undefined` when the whole file
 * holds no usable app rules: not an object, a `version` other than `APP_RULES_VERSION`, or
 * `projects` not a list (each logged). A bad item inside drops only that item
 * (`readAppRuleProjects`).
 */
export function readAppRules(raw: unknown, log: Log): AppRuleProject[] | undefined {
  if (!isRecord(raw)) {
    log('[app-rules] no app rules: the file is not a JSON object')
    return undefined
  }
  if (raw['version'] !== APP_RULES_VERSION) {
    log(`[app-rules] no app rules: the version is not ${String(APP_RULES_VERSION)}`)
    return undefined
  }
  const projects = readAppRuleProjects(raw['projects'], log)
  if (projects === undefined) log('[app-rules] no app rules: projects is not a list')
  return projects
}

/** The part of a pending request the decision reads; the daemon's `PendingDecisionView` fits it. */
export interface AppRuleRequest extends AutoAcceptRequest {
  toolName: string
  /** The hook's `cwd`: where the agent is now, which follows its `cd` (spec §1.5). */
  cwd: string
  /** The hook's `permission_mode`, raw. */
  permissionMode?: string | undefined
}

/**
 * The app rule that allows this request by itself, or `undefined` (the request is held as without
 * app rules). Every guard of the design's §2.3, in its order:
 * - a `tool` request, readable, not released, not one that turns off the sandbox (`sandboxDisabled`);
 * - not in plan mode (`permission_mode` `plan`);
 * - a session the registry lists (`session`), started interactively (`requestSource(entrypoint)`
 *   does not stand out: VS Code or the CLI, never `claude -p` or an unknown source);
 * - the project whose `projectKey` equals that of the session's registry `cwd` (exactly: a session
 *   started in a subfolder is another project), with the request's `cwd` inside it
 *   (`insideProject`: an agent that ran `cd ..` out of it gets no app rule);
 * - and a rule of that project that matches (core `appRuleMatch`, which itself never matches a rule
 *   `appRuleProblem` refuses).
 * A subagent's request (`agentId`) is decided like the main agent's: same session, same project.
 */
export function appRuleDecision(
  request: AppRuleRequest,
  session: SessionFacts | undefined,
  projects: readonly AppRuleProject[],
): { rule: string } | undefined {
  if (request.kind !== 'tool' || !request.readable || request.released || sandboxDisabled(request.toolInput)) return undefined
  if (request.permissionMode === 'plan') return undefined
  if (session === undefined || requestSource(session.entrypoint).standsOut) return undefined
  const key = projectKey(session.cwd)
  if (key === undefined) return undefined
  const project = projects.find((candidate) => projectKey(candidate.folder) === key)
  if (project === undefined || !insideProject(key, request.cwd)) return undefined
  const rule = appRuleMatch(project.rules, request, key)
  return rule === undefined ? undefined : { rule }
}

/**
 * Why `rule` cannot be an app rule, in the active language (`appRule.problem.<code>`, one message
 * per core `AppRuleProblem`): the decision panel's editor shows it per line, and main's
 * `allowWithAppRule` reply when it refuses a rule (`main/app-rule-allow.ts`).
 */
export function appRuleProblemText(rule: string, problem: AppRuleProblem): string {
  return t(`appRule.problem.${problem}`, { rule })
}
