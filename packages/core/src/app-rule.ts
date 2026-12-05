/**
 * App rules: the app's own allow rules per project folder, and the strict matcher that decides
 * whether a permission request is covered by one. Pure, no IO, no `node:` import: also exported by
 * the `/browser` entry point (the host decides with it, the renderer previews with it).
 *
 * The design is docs/superpowers/specs/2026-12-03-rules-design.md, §2.2 (the matcher) and §3
 * (security). Everything here is conservative: when in doubt, a rule is refused or a request does
 * not match. A miss is safe: the request then shows in the list as without app rules.
 *
 * This is a strict subset of Claude Code's own matching (§4 of the design): no wrapper stripping, no
 * alias canonicalisation, no read-only command set.
 */

import { isRecord } from './guards.js'
import { formatRule, parseRules } from './rule-text.js'
import { BASH_TOOL, MCP_TOOL_PREFIX, POWERSHELL_TOOL, WEB_FETCH_TOOL } from './tool-names.js'

/**
 * Why a rule cannot be an app rule:
 * - `line-break`: the rule holds a line break;
 * - `malformed`: not one rule in `formatRule` form (`Tool` or `Tool(content)`, nothing around it);
 * - `tool-not-allowed`: a tool other than Bash, PowerShell, WebFetch or an MCP tool (Read, Edit, Write…);
 * - `bare-tool`: `Bash`, `PowerShell` or `WebFetch` without content (every call of the tool);
 * - `wildcard-only`: Bash or PowerShell content of only `*`, `:` and whitespace (every call too);
 * - `quote`: Bash or PowerShell content with a `'` or `"` anywhere (quote removal shifts the prefix's meaning);
 * - `no-program`: Bash or PowerShell content that does not start with an ASCII letter or digit
 *   (`/*`, `.*`, and so also `./gradlew *`);
 * - `inner-wildcard`: a `*` other than the one trailing wildcard (`git * main`);
 * - `webfetch-form`: WebFetch content other than `domain:<host>` or `domain:*.<host>`, `domain:*`, or a
 *   `*.` before a single label (`domain:*.com`);
 * - `mcp-form`: an MCP rule other than the full tool name `mcp__<server>__<tool>` (parentheses, the
 *   server forms `mcp__<server>` and `mcp__<server>__*`).
 */
export type AppRuleProblem =
  | 'line-break'
  | 'malformed'
  | 'tool-not-allowed'
  | 'bare-tool'
  | 'wildcard-only'
  | 'quote'
  | 'no-program'
  | 'inner-wildcard'
  | 'webfetch-form'
  | 'mcp-form'

/** Claude Code's parse limit for a command, as the design records it (§2.2): a longer one never matches. */
const MAX_COMMAND_LENGTH = 10_000

/**
 * A command rule's content: an exact command; `p *` or `p:*` (the call is `p`, or starts with `p `);
 * or `p*` (the call starts with `p`).
 */
type CommandPattern =
  | { kind: 'exact'; text: string }
  | { kind: 'word-prefix'; prefix: string }
  | { kind: 'prefix'; prefix: string }

type AppRule =
  | { kind: 'command'; tool: typeof BASH_TOOL | typeof POWERSHELL_TOOL; pattern: CommandPattern }
  | { kind: 'fetch'; host: string; subdomains: boolean }
  | { kind: 'mcp'; name: string }

type Parsed = { ok: true; rule: AppRule } | { ok: false; problem: AppRuleProblem }

/** Only asterisks, colons and whitespace: matches every call of the tool. */
const WILDCARD_ONLY = /^[\s*:]*$/

/**
 * True for rule content of only `*`, `:` and whitespace (`*`, `:*`, ` * `), which matches every call
 * of its tool: refused as an app rule (`wildcard-only`), and the desktop rule editor's warning
 * (`rule-editor.ts` `broadRules`) for any rule.
 */
export function isWildcardOnly(content: string): boolean {
  return WILDCARD_ONLY.test(content)
}

/** The characters of an MCP server or tool name, as the rule syntax (`rule-text.ts`) allows them in a tool name. */
const MCP_NAME_PART = /^[A-Za-z0-9_-]+$/

/** A DNS host name of ASCII labels: no trailing dot, no IP literal in brackets, no wildcard. */
const HOST_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/

function parseMcpRule(rule: string): Parsed {
  const rest = rule.slice(MCP_TOOL_PREFIX.length)
  const split = rest.indexOf('__')
  if (split <= 0) return { ok: false, problem: 'mcp-form' }
  const server = rest.slice(0, split)
  const tool = rest.slice(split + 2)
  if (!MCP_NAME_PART.test(server) || !MCP_NAME_PART.test(tool)) return { ok: false, problem: 'mcp-form' }
  return { ok: true, rule: { kind: 'mcp', name: rule } }
}

/** The shape of a command rule's content, or `undefined` when a `*` is anywhere but the one trailing wildcard. */
function commandShape(content: string): CommandPattern | undefined {
  let pattern: CommandPattern
  if (content.endsWith(' *') || content.endsWith(':*')) pattern = { kind: 'word-prefix', prefix: content.slice(0, -2) }
  else if (content.endsWith('*')) pattern = { kind: 'prefix', prefix: content.slice(0, -1) }
  else pattern = { kind: 'exact', text: content }
  const literal = pattern.kind === 'exact' ? pattern.text : pattern.prefix
  return literal.includes('*') ? undefined : pattern
}

function commandPattern(content: string): CommandPattern | AppRuleProblem {
  if (WILDCARD_ONLY.test(content)) return 'wildcard-only'
  // The shell removes quotes before it runs a word, so a quote shifts what a literal prefix means:
  // `Bash(""*)` would match `""rm -rf x`, and `Bash(r""*)` would match `r""m`.
  if (/['"]/.test(content)) return 'quote'
  // A program name starts with a letter or digit; `/*` or `.*` would match every absolute path or `./x` program.
  if (!/^[A-Za-z0-9]/.test(content)) return 'no-program'
  return commandShape(content) ?? 'inner-wildcard'
}

function fetchRule(content: string): Parsed {
  const DOMAIN = 'domain:'
  if (!content.startsWith(DOMAIN)) return { ok: false, problem: 'webfetch-form' }
  const host = content.slice(DOMAIN.length).toLowerCase()
  const subdomains = host.startsWith('*.')
  const base = subdomains ? host.slice(2) : host
  if (!HOST_NAME.test(base)) return { ok: false, problem: 'webfetch-form' }
  // `*.com` would allow a whole top-level domain: as broad as `domain:*`, which is refused.
  if (subdomains && !base.includes('.')) return { ok: false, problem: 'webfetch-form' }
  return { ok: true, rule: { kind: 'fetch', host: base, subdomains } }
}

function parseAppRule(rule: string): Parsed {
  if (/[\r\n]/.test(rule)) return { ok: false, problem: 'line-break' }
  // Checked before `parseRules`: its tool name syntax has no `*`, and `mcp__x__*` should say why it is refused.
  if (rule.startsWith(MCP_TOOL_PREFIX)) return parseMcpRule(rule)
  const parsed = parseRules(rule)
  const only = parsed.ok && parsed.rules.length === 1 ? parsed.rules[0] : undefined
  if (only === undefined || formatRule(only) !== rule) return { ok: false, problem: 'malformed' }
  const { toolName, ruleContent } = only
  if (toolName === BASH_TOOL || toolName === POWERSHELL_TOOL) {
    if (ruleContent === undefined) return { ok: false, problem: 'bare-tool' }
    const pattern = commandPattern(ruleContent)
    return typeof pattern === 'string' ? { ok: false, problem: pattern } : { ok: true, rule: { kind: 'command', tool: toolName, pattern } }
  }
  if (toolName === WEB_FETCH_TOOL) {
    return ruleContent === undefined ? { ok: false, problem: 'bare-tool' } : fetchRule(ruleContent)
  }
  return { ok: false, problem: 'tool-not-allowed' }
}

/** Why `rule` cannot be an app rule, or `undefined` when it can. Checked on save, on load and again by `appRuleMatch`. */
export function appRuleProblem(rule: string): AppRuleProblem | undefined {
  const parsed = parseAppRule(rule)
  return parsed.ok ? undefined : parsed.problem
}

/**
 * True for an accepted rule the editor asks an explicit confirmation for:
 * - a command rule whose prefix is a single word (`Bash(git *)`, `Bash(npm:*)`, `Bash(git*)`): it
 *   allows every subcommand of a program;
 * - every `WebFetch(domain:*.<host>)`: without a public suffix list the app cannot tell `*.example.com`
 *   from `*.co.uk` or `*.github.io`, which are as broad as a top-level domain.
 * False for every other rule, an exact command and a refused rule included.
 */
export function needsConfirmation(rule: string): boolean {
  const parsed = parseAppRule(rule)
  if (!parsed.ok) return false
  if (parsed.rule.kind === 'fetch') return parsed.rule.subdomains
  if (parsed.rule.kind !== 'command') return false
  const { pattern } = parsed.rule
  return pattern.kind !== 'exact' && !/\s/.test(pattern.prefix.trim())
}

/** Spaces, tabs and line breaks at both ends; the shell's blanks, not JavaScript's wider `trim`. */
function trimBlanks(text: string): string {
  return text.replace(/^[ \t\n]+|[ \t\n]+$/g, '')
}

/**
 * True for a control character (below U+0020, or DEL), with tab and newline allowed when
 * `allowBlanks`. A `\r` is never part of a command the app decides on.
 */
function hasControl(text: string, allowBlanks: boolean): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 0x7f || (code < 0x20 && !(allowBlanks && (code === 0x09 || code === 0x0a)))) return true
  }
  return false
}

/** Characters that are refused outside quotes: expansion, globbing, grouping, escapes and redirection. */
const UNQUOTED_REFUSED = new Set(['$', '`', '\\', '(', ')', '{', '}', '*', '?', '[', '<', '>'])

/** The descriptor duplications allowed as a whole word after a call's first word; every other redirection is refused. */
const DUPLICATIONS = ['2>&1', '1>&2', '>&2'] as const

/** What may follow a word: a blank, a separator character, or the end. */
function isWordEnd(char: string | undefined): boolean {
  return char === undefined || char === ' ' || char === '\t' || char === '\n' || char === ';' || char === '&' || char === '|'
}

/**
 * The opening of the one recognised substitution: `"$(cat <<'X'`, `<<"X"`, `<<-'X'` (blanks allowed
 * between `cat`, `<<` and the delimiter), the delimiter quoted so the body is literal, then only
 * blanks up to the line break.
 */
const HEREDOC_OPEN = /"\$\(cat[ \t]+<<(-?)[ \t]*(?:'([A-Za-z0-9_]+)'|"([A-Za-z0-9_]+)")[ \t]*\n/y

/** The close after the delimiter line: optional blanks, `)`, and the outer string's `"`. */
const HEREDOC_CLOSE = /[ \t]*\)"/y

/**
 * The end (exclusive) of a `"$(cat <<'X' … X)"` word part starting at `start`, or `undefined` when the
 * text there is not exactly that form. A body line that starts with the delimiter, after any blanks,
 * but is not exactly the delimiter line (`X)`, `X foo`) is refused as a precaution: where the body
 * ends must not depend on how a bash version reads a delimiter followed by more text, since a shell
 * that ended it on `X)` would run the rest of that line as shell code.
 */
function heredocEnd(text: string, start: number): number | undefined {
  HEREDOC_OPEN.lastIndex = start
  const open = HEREDOC_OPEN.exec(text)
  const delimiter = open?.[2] ?? open?.[3]
  if (open === null || delimiter === undefined) return undefined
  const stripTabs = open[1] === '-'
  let position = start + open[0].length
  for (;;) {
    const lineEnd = text.indexOf('\n', position)
    if (lineEnd === -1) return undefined
    const raw = text.slice(position, lineEnd)
    const line = stripTabs ? raw.replace(/^\t+/, '') : raw
    position = lineEnd + 1
    if (line === delimiter) break
    if (raw.trimStart().startsWith(delimiter)) return undefined
  }
  HEREDOC_CLOSE.lastIndex = position
  const close = HEREDOC_CLOSE.exec(text)
  return close === null ? undefined : position + close[0].length
}

/**
 * The end (exclusive) of a plain `"…"` string starting at `start`, or `undefined`. Inside it no `$` and
 * no backtick; a backslash only as `\"`, `\\`, or before a character bash keeps it in front of
 * (`"P:\proj"` is literal in bash). `\$`, a backslash before a backtick and a line continuation are refused.
 */
function doubleQuotedEnd(text: string, start: number): number | undefined {
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index]
    if (char === '"') return index + 1
    if (char === '$' || char === '`') return undefined
    if (char === '\\') {
      const next = text[index + 1]
      if (next === '"' || next === '\\') index += 1
      else if (next === undefined || next === '$' || next === '`' || next === '\n') return undefined
    }
  }
  return undefined
}

/**
 * Splits a Bash command into its calls' raw text (trimmed) when the whole command fits the strict
 * grammar of the design (§2.2), `undefined` otherwise:
 * - separators outside quotes: `&&`, `||`, `;`, `|`, newline; an empty call gives `undefined`;
 * - words of plain characters, `'…'` strings, `"…"` strings (see `doubleQuotedEnd`), and the one
 *   recognised substitution `"$(cat <<'X'` … `X` `)"` (see `heredocEnd`), kept in the call's text;
 * - the descriptor duplications `2>&1`, `1>&2`, `>&2` as a word after the first;
 * - `undefined` for any other `$`, backtick, redirection or `<<`, a lone `&`, `|&`, `(`, `)`, `{`, `}`,
 *   an unquoted `*`, `?`, `[` or `\`, a `#` that starts a word, a first word with an unquoted `=`
 *   before any quote (an assignment prefix), a control character other than tab and newline, and a
 *   command longer than 10 000 characters.
 * Blanks at both ends of the command are ignored.
 */
export function splitStrict(command: string): string[] | undefined {
  if (command.length > MAX_COMMAND_LENGTH || hasControl(command, true)) return undefined
  const text = trimBlanks(command)
  const calls: string[] = []
  let callStart = 0
  let atWordStart = true
  let wordIndex = 0
  let quotedInWord = false

  const endCall = (end: number, next: number): boolean => {
    const call = trimBlanks(text.slice(callStart, end))
    if (call === '') return false
    calls.push(call)
    callStart = next
    atWordStart = true
    wordIndex = 0
    return true
  }

  let index = 0
  while (index < text.length) {
    const char = text[index]
    const next = text[index + 1]
    if (char === ' ' || char === '\t') {
      atWordStart = true
      index += 1
      continue
    }
    if (char === '\n' || char === ';') {
      if (!endCall(index, index + 1)) return undefined
      index += 1
      continue
    }
    if (char === '&') {
      if (next !== '&' || !endCall(index, index + 2)) return undefined
      index += 2
      continue
    }
    if (char === '|') {
      if (next === '&') return undefined
      const width = next === '|' ? 2 : 1
      if (!endCall(index, index + width)) return undefined
      index += width
      continue
    }
    if (atWordStart) {
      atWordStart = false
      wordIndex += 1
      quotedInWord = false
      if (char === '#') return undefined
      const duplication = DUPLICATIONS.find((d) => text.startsWith(d, index) && isWordEnd(text[index + d.length]))
      if (duplication !== undefined) {
        if (wordIndex === 1) return undefined
        index += duplication.length
        continue
      }
    }
    if (char === "'") {
      const close = text.indexOf("'", index + 1)
      if (close === -1) return undefined
      quotedInWord = true
      index = close + 1
      continue
    }
    if (char === '"') {
      const end = text.startsWith('"$(', index) ? heredocEnd(text, index) : doubleQuotedEnd(text, index)
      if (end === undefined) return undefined
      quotedInWord = true
      index = end
      continue
    }
    if (char === '=' && wordIndex === 1 && !quotedInWord) return undefined
    if (char === undefined || UNQUOTED_REFUSED.has(char)) return undefined
    index += 1
  }
  if (!endCall(text.length, text.length)) return undefined
  return calls
}

/** Characters no Windows path holds besides control characters (`hasControl`); `:` is checked separately. */
const INVALID_PATH_CHAR = /[<>"|?*]/

/** A path segment Windows would read differently from its text (trailing dot or space, a stream `:`). */
function oddSegment(segment: string): boolean {
  return segment.includes(':') || /[. ]$/.test(segment)
}

/**
 * The project folder in its display form: an absolute Windows path (drive letter or UNC) normalised
 * by string rules only: `/` to `\`, `.` and `..` resolved, repeated and trailing separators removed,
 * the drive letter upper-cased, the rest as written. `undefined` for a relative or drive-relative path
 * (`P:x`), a `..` above the root, a device path (`\\?\`, `\\.\`), a character no Windows path holds, a
 * segment with a trailing dot or space or a `:`. Nothing is
 * resolved on disk (no `realpath`): the same folder under two paths is two projects, which fails
 * closed. The app rules store keeps this form.
 */
export function projectFolder(path: string): string | undefined {
  if (INVALID_PATH_CHAR.test(path) || hasControl(path, false)) return undefined
  const text = path.replaceAll('/', '\\')
  let root: string
  let rest: string
  const drive = /^([A-Za-z]):\\/.exec(text)
  if (drive?.[1] !== undefined) {
    root = `${drive[1].toUpperCase()}:`
    rest = text.slice(3)
  } else if (text.startsWith('\\\\')) {
    const [server, share, ...more] = text.slice(2).split('\\')
    const plain = (part: string | undefined): part is string =>
      part !== undefined && part !== '' && part !== '.' && part !== '..' && !oddSegment(part)
    if (!plain(server) || !plain(share)) return undefined
    root = `\\\\${server}\\${share}`
    rest = more.join('\\')
  } else {
    return undefined
  }
  const segments: string[] = []
  for (const segment of rest.split('\\')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.pop() === undefined) return undefined
      continue
    }
    if (oddSegment(segment)) return undefined
    segments.push(segment)
  }
  // A drive root keeps its separator: `P:` alone would be the drive's current directory.
  return segments.length === 0 && drive !== null ? `${root}\\` : [root, ...segments].join('\\')
}

/**
 * The comparison key of a project folder: `projectFolder` with the ASCII letters `A`-`Z` lower-cased,
 * every other character as written. `undefined` where `projectFolder` is. Two paths name the same
 * project when their keys are equal. Only ASCII is folded: NTFS keeps some non-ASCII case pairs
 * (Cherokee, Georgian) as two folders that JavaScript's `toLowerCase` would make one key, so a
 * non-ASCII spelling difference stays two projects, which fails closed. The one case that does not
 * fail closed: a directory Windows treats as case-sensitive (a per-folder setting) can hold `Alpha`
 * and `alpha` as two folders that share one key (design §3).
 */
export function projectKey(path: string): string | undefined {
  return projectFolder(path)?.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
}

/** True when `path` is the project `key` (a `projectKey` result) itself or lies under it. `p:\proj\alpha2` is not under `p:\proj\alpha`. */
export function insideProject(key: string, path: string): boolean {
  if (projectKey(key) !== key) return false
  const pathKey = projectKey(path)
  if (pathKey === undefined) return false
  const prefix = key.endsWith('\\') ? key : `${key}\\`
  return pathKey === key || pathKey.startsWith(prefix)
}

/** The single argument of a `cd` call, unquoted, or `undefined` when the call is not exactly `cd <one word>`. */
function cdArgument(call: string): string | undefined {
  const match = /^cd[ \t]+([\s\S]+)$/.exec(call)
  const word = match?.[1]
  if (word === undefined) return undefined
  const single = /^'([^']*)'$/.exec(word)
  if (single?.[1] !== undefined) return single[1]
  // `splitStrict` lets a `$` into a "…" string only for the here-document, which is no path.
  const double = /^"((?:[^"\\$]|\\[\s\S])*)"$/.exec(word)
  if (double?.[1] !== undefined) return double[1].replace(/\\(["\\])/g, '$1')
  return /^[^\s'"]+$/.test(word) ? word : undefined
}

/** A Git Bash drive path (`/d/x`, `/d`) as a Windows path (`D:\x`, `D:\`); any other text unchanged. */
function fromGitBashDrive(path: string): string {
  const drive = /^\/([A-Za-z])(?:\/([\s\S]*))?$/.exec(path)
  const letter = drive?.[1]
  return letter === undefined ? path : `${letter}:\\${drive?.[2] ?? ''}`
}

/** True for a call `cd <path>` whose path is the project folder itself (the design's one exempt call, §5 answer 1). */
function isProjectCd(call: string, key: string): boolean {
  const argument = cdArgument(call)
  return argument !== undefined && projectKey(fromGitBashDrive(argument)) === key
}

function callMatches(call: string, pattern: CommandPattern): boolean {
  switch (pattern.kind) {
    case 'exact':
      return call === pattern.text
    case 'word-prefix':
      return call === pattern.prefix || call.startsWith(`${pattern.prefix} `)
    case 'prefix':
      return call.startsWith(pattern.prefix)
  }
}

/** Characters that make a PowerShell command more than one plain call; with a line break, never matched. */
const POWERSHELL_REFUSED = /[;|&<>(){}$`@\n]/

/** The request's `tool_input` field `name` when it is a string. */
function inputString(toolInput: unknown, name: string): string | undefined {
  if (!isRecord(toolInput)) return undefined
  const value = toolInput[name]
  return typeof value === 'string' ? value : undefined
}

/** The host of a fetch URL, lower-cased, or `undefined` unless it is a plain `http:`/`https:` URL without userinfo. */
function fetchHost(url: string): string | undefined {
  // Checked on the raw text too, so a lenient URL parse (backslashes, blanks, `https:host`) cannot disagree with it.
  const raw = /^https?:\/\/([^\s\\/?#]+)(?:[/?#][^\s\\]*)?$/i.exec(url)
  const authority = raw?.[1]
  if (authority === undefined || authority.includes('@') || hasControl(url, false)) return undefined
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (parsed.username !== '' || parsed.password !== '') return undefined
  // The parser must read the same host as the text says: no percent-decoding, IDN or IP rewriting.
  const written = authority.replace(/:\d*$/, '').toLowerCase()
  return parsed.hostname === written ? written : undefined
}

function fetchMatches(host: string, rule: { host: string; subdomains: boolean }): boolean {
  return rule.subdomains ? host.endsWith(`.${rule.host}`) : host === rule.host
}

/** The calls of a command request that must each match a rule, or `undefined` when the command cannot be matched. */
function commandCalls(toolName: string, command: string): string[] | undefined {
  if (toolName === BASH_TOOL) return splitStrict(command)
  if (command.length > MAX_COMMAND_LENGTH || hasControl(command, true) || POWERSHELL_REFUSED.test(command)) return undefined
  const call = trimBlanks(command)
  return call === '' ? undefined : [call]
}

/**
 * The first app rule (its text) that covers the request, or `undefined`. `key` is the project's
 * `projectKey`, for the `cd` exemption. Rules `appRuleProblem` refuses never match.
 *
 * - Bash: every call of `splitStrict` must match a Bash rule, except a `cd <path>` call whose path is
 *   the project folder itself (quoted or not; a Git Bash `/d/x` path read as `D:\x`; ASCII letters in any case, as `projectKey` compares). The
 *   result is the rule that matched the first call needing one (each call takes the first matching
 *   rule in list order). A command whose only calls are exempt `cd`s gives `undefined`: no rule
 *   covered anything.
 * - PowerShell: no splitting. The command matches only without any of `; | & < > ( ) { } $ ` @` and
 *   line breaks; then it is one call.
 * - Calls match literally and case-sensitively: an exact rule the whole call; `p *` and `p:*` the
 *   call `p` or one starting with `p `; `p*` one starting with `p`.
 * - WebFetch: the `url` is a plain `http:`/`https:` URL without userinfo, and its host equals the
 *   rule's host (`domain:<host>`) or is a subdomain of it (`domain:*.<host>`, not the host itself).
 * - MCP: the tool name equals the rule.
 */
export function appRuleMatch(
  rules: readonly string[],
  request: { toolName: string; toolInput: unknown },
  key: string,
): string | undefined {
  const accepted = rules.flatMap((text) => {
    const parsed = parseAppRule(text)
    return parsed.ok ? [{ text, rule: parsed.rule }] : []
  })
  const { toolName, toolInput } = request

  if (toolName === BASH_TOOL || toolName === POWERSHELL_TOOL) {
    const command = inputString(toolInput, 'command')
    const calls = command === undefined ? undefined : commandCalls(toolName, command)
    if (calls === undefined) return undefined
    let first: string | undefined
    for (const call of calls) {
      if (toolName === BASH_TOOL && isProjectCd(call, key)) continue
      const hit = accepted.find(({ rule }) => rule.kind === 'command' && rule.tool === toolName && callMatches(call, rule.pattern))
      if (hit === undefined) return undefined
      first ??= hit.text
    }
    return first
  }

  if (toolName === WEB_FETCH_TOOL) {
    const url = inputString(toolInput, 'url')
    const host = url === undefined ? undefined : fetchHost(url)
    if (host === undefined) return undefined
    return accepted.find(({ rule }) => rule.kind === 'fetch' && fetchMatches(host, rule))?.text
  }

  return accepted.find(({ rule }) => rule.kind === 'mcp' && rule.name === toolName)?.text
}

/**
 * Of the requests `inner` matches, how many `outer` matches: `all`, `some` (not all, not none), `none`,
 * or `unknown` when the app cannot tell.
 */
export type RuleCoverage = 'all' | 'some' | 'unknown' | 'none'

/** Any permission rule of a settings file, as `ruleCovers` and `settingsRuleTool` read it (not only what an app rule may be). */
type AnyRule =
  | { kind: 'mcp'; server: string; tool: string | undefined }
  | { kind: 'mcp-parenthesised' }
  | { kind: 'tool'; tool: string; content: string | undefined }

/** `mcp__<server>`, `mcp__<server>__*` (`tool` undefined: the whole server) or `mcp__<server>__<tool>`. */
function parseMcpAnyRule(rule: string): AnyRule | undefined {
  // Claude Code skips an `mcp__` rule with parentheses when it loads the settings file (design §1.3): it matches nothing.
  if (rule.includes('(')) return { kind: 'mcp-parenthesised' }
  const rest = rule.slice(MCP_TOOL_PREFIX.length)
  const split = rest.indexOf('__')
  const server = split === -1 ? rest : rest.slice(0, split)
  const tool = split === -1 ? undefined : rest.slice(split + 2)
  if (!MCP_NAME_PART.test(server)) return undefined
  if (tool === undefined || tool === '*') return { kind: 'mcp', server, tool: undefined }
  return MCP_NAME_PART.test(tool) ? { kind: 'mcp', server, tool } : undefined
}

/** `Tool`, `Tool(*)` (both `content` undefined: every call of the tool) or `Tool(content)`; `undefined` when it is not one rule. */
function parseAnyRule(rule: string): AnyRule | undefined {
  if (/[\r\n]/.test(rule)) return undefined
  if (rule.startsWith(MCP_TOOL_PREFIX)) return parseMcpAnyRule(rule)
  const parsed = parseRules(rule)
  const only = parsed.ok && parsed.rules.length === 1 ? parsed.rules[0] : undefined
  if (only === undefined || formatRule(only) !== rule) return undefined
  const { toolName, ruleContent } = only
  return { kind: 'tool', tool: toolName, content: ruleContent === '*' ? undefined : ruleContent }
}

/**
 * The one reader of "one permission rule of a Claude Code settings file, as written": its tool name,
 * or `undefined` when `text` is not such a rule. It reads the forms `ruleCovers` reads (same parser):
 * - `Tool` or `Tool(content)`, exactly as `rule-text.ts` `formatRule` writes it: no blank around it,
 *   no line break, no empty `()`. The tool name is `Tool`.
 * - `mcp__<server>`, `mcp__<server>__*` and `mcp__<server>__<tool>`. An MCP rule has no content part,
 *   so its tool name is the whole text (`mcp__github__*`); it holds only name characters and `*`.
 * - Not an `mcp__` rule with parentheses: Claude Code skips it when it loads the settings file
 *   (design §1.3), so writing one would change nothing.
 * `permission-lists.ts` `applyRuleEdit` checks every text it writes into a list with it.
 */
export function settingsRuleTool(text: string): string | undefined {
  const rule = parseAnyRule(text)
  if (rule === undefined || rule.kind === 'mcp-parenthesised') return undefined
  return rule.kind === 'mcp' ? text : rule.tool
}

function mcpCoverage(outer: { server: string; tool: string | undefined }, inner: { server: string; tool: string | undefined }): RuleCoverage {
  if (outer.server !== inner.server) return 'none'
  if (outer.tool === undefined) return 'all'
  if (inner.tool === undefined) return 'some'
  return outer.tool === inner.tool ? 'all' : 'none'
}

/**
 * A command rule's content for `ruleCovers`: `'any'` for the bare tool, `undefined` when it cannot be
 * compared (`*`, `:` and blanks only, other than the bare form; a `*` that is not the trailing one).
 * PowerShell content is lower-cased, since Claude Code matches PowerShell rules case-insensitively
 * (design §1.3), unlike the app's own matcher (`callMatches`), which is case-sensitive on purpose.
 */
function coverageCommandShape(tool: string, content: string | undefined): CommandPattern | 'any' | undefined {
  if (content === undefined) return 'any'
  if (WILDCARD_ONLY.test(content)) return undefined
  return commandShape(tool === POWERSHELL_TOOL ? content.toLowerCase() : content)
}

/** True when `text` is `prefix` or starts with `prefix` and a space (what `p *` matches). */
function startsWord(text: string, prefix: string): boolean {
  return text === prefix || text.startsWith(`${prefix} `)
}

/**
 * Sets of calls: exact `{c}`; word-prefix `{p} + {p x}`; prefix `{p x}` (`x` any text, also empty). For an
 * outer pattern against an inner one: the inner set lies inside the outer (`all`), they overlap
 * (`some`), or are disjoint (`none`).
 */
function commandCoverage(outer: CommandPattern, inner: CommandPattern | 'any'): RuleCoverage {
  if (inner === 'any') return 'some'
  switch (outer.kind) {
    case 'exact':
      if (inner.kind === 'exact') return inner.text === outer.text ? 'all' : 'none'
      if (inner.kind === 'word-prefix') return startsWord(outer.text, inner.prefix) ? 'some' : 'none'
      return outer.text.startsWith(inner.prefix) ? 'some' : 'none'
    case 'word-prefix':
      if (inner.kind === 'exact') return startsWord(inner.text, outer.prefix) ? 'all' : 'none'
      if (inner.kind === 'word-prefix') {
        if (startsWord(inner.prefix, outer.prefix)) return 'all'
        return outer.prefix.startsWith(`${inner.prefix} `) ? 'some' : 'none'
      }
      if (inner.prefix.startsWith(`${outer.prefix} `)) return 'all'
      return outer.prefix.startsWith(inner.prefix) ? 'some' : 'none'
    case 'prefix':
      if (inner.kind === 'exact') return inner.text.startsWith(outer.prefix) ? 'all' : 'none'
      if (inner.prefix.startsWith(outer.prefix)) return 'all'
      if (inner.kind === 'word-prefix') return outer.prefix.startsWith(`${inner.prefix} `) ? 'some' : 'none'
      return outer.prefix.startsWith(inner.prefix) ? 'some' : 'none'
  }
}

/** A WebFetch rule's content: `any` (the bare tool or `domain:*`), `*.host` or one host (lower-cased); `undefined` for any other form. */
type FetchShape = { kind: 'any' } | { kind: 'subdomains'; host: string } | { kind: 'host'; host: string }

function coverageFetchShape(content: string | undefined): FetchShape | undefined {
  if (content === undefined) return { kind: 'any' }
  const DOMAIN = 'domain:'
  if (!content.startsWith(DOMAIN)) return undefined
  const host = content.slice(DOMAIN.length).toLowerCase()
  if (host === '*') return { kind: 'any' }
  const subdomains = host.startsWith('*.')
  const base = subdomains ? host.slice(2) : host
  if (base === '' || base.includes('*')) return undefined
  return { kind: subdomains ? 'subdomains' : 'host', host: base }
}

/** True when `host` is `base` or a subdomain of it. */
function underHost(host: string, base: string): boolean {
  return host === base || host.endsWith(`.${base}`)
}

function fetchCoverage(outer: FetchShape, inner: FetchShape): RuleCoverage {
  if (outer.kind === 'any') return 'all'
  if (inner.kind === 'any') return 'some'
  if (outer.kind === 'subdomains') {
    // `*.h` matches `h`'s subdomains at any depth, not `h` itself.
    if (inner.kind === 'host') return inner.host.endsWith(`.${outer.host}`) ? 'all' : 'none'
    if (underHost(inner.host, outer.host)) return 'all'
    return outer.host.endsWith(`.${inner.host}`) ? 'some' : 'none'
  }
  if (inner.kind === 'host') return inner.host === outer.host ? 'all' : 'none'
  return outer.host.endsWith(`.${inner.host}`) ? 'some' : 'none'
}

/**
 * Whether the permission rule `outer` matches all, some or none of the requests the rule `inner`
 * matches, as Claude Code reads rules (design §1.3, §2.2 "Rule against rule"). Both are any rule text
 * of a settings file, not only what an app rule may be; `unknown` when either is not one rule in
 * `formatRule` form, or when the app cannot compare them.
 *
 * - Different tools: `none`. The bare tool and `Tool(*)` as `outer` cover every `inner` of that tool;
 *   as `inner` they are matched by a narrower `outer` in part (`some`).
 * - Bash and PowerShell: literal prefix comparison as `appRuleMatch` does (exact, `p *` = `p:*`, `p*`).
 *   A `*` that is not the trailing one, or content of only `*`, `:` and blanks besides `*`, gives
 *   `unknown`. PowerShell contents are compared case-insensitively, because Claude Code matches
 *   PowerShell rules that way; the app's own matcher stays case-sensitive. No alias canonicalisation
 *   and no wrapper stripping.
 * - MCP: `mcp__s` and `mcp__s__*` cover the whole server `s`; `mcp__s__t` one tool. A rule with
 *   parentheses is skipped by Claude Code: `none` on either side.
 * - WebFetch: `domain:*` (or the bare tool) covers every rule; `domain:*.h` the subdomains of `h` and
 *   rules inside them, not `h` itself; hosts compared case-insensitively. Content without the
 *   `domain:` form gives `unknown`.
 * - Any other tool (Read, Edit…): `all` for identical text, else `unknown`; path globs are not compared.
 */
export function ruleCovers(outer: string, inner: string): RuleCoverage {
  const first = parseAnyRule(outer)
  const second = parseAnyRule(inner)
  if (first === undefined || second === undefined) return 'unknown'
  if (first.kind === 'mcp-parenthesised' || second.kind === 'mcp-parenthesised') return 'none'
  if (first.kind === 'mcp' || second.kind === 'mcp') {
    return first.kind === 'mcp' && second.kind === 'mcp' ? mcpCoverage(first, second) : 'none'
  }
  if (first.tool !== second.tool) return 'none'
  if (first.content === undefined) return 'all'
  const { tool } = first
  if (tool === BASH_TOOL || tool === POWERSHELL_TOOL) {
    const shapeOuter = coverageCommandShape(tool, first.content)
    const shapeInner = coverageCommandShape(tool, second.content)
    if (shapeOuter === undefined || shapeOuter === 'any' || shapeInner === undefined) return 'unknown'
    return commandCoverage(shapeOuter, shapeInner)
  }
  if (tool === WEB_FETCH_TOOL) {
    const shapeOuter = coverageFetchShape(first.content)
    const shapeInner = coverageFetchShape(second.content)
    return shapeOuter === undefined || shapeInner === undefined ? 'unknown' : fetchCoverage(shapeOuter, shapeInner)
  }
  return first.content === second.content ? 'all' : 'unknown'
}
