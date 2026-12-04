# ClaudeSwitcher: app rules per project, and a rules view in the settings

Branch: `feat/rules`, from `main` at `345d3f4` (v0.36.0). Brief: `.superpowers/sdd/2026-12-03-rules/brief.md`. A design and a task plan; no product code yet.

## Why

The owner's user settings, `~/.claude/settings.json`, put `Bash(git commit *)` (and `PowerShell(git commit *)`) under `permissions.ask` (read 2026-12-03, structure only: 67 allow, 106 ask, 66 deny rules, no `defaultMode`, no `additionalDirectories`). In one project, a memory log the agents write into, he wants commits to go through without a prompt. A rule in that project's settings cannot do it (fact 1), so the app does it: it keeps its own rules per project folder and answers the PermissionRequest hook with `allow` when one matches. A rules view in the settings window shows every rule that applies to a project, from all four sources, explains why an allow still asks, and edits them.

## 1. Measured and documented facts

Every fact here has its source. "Docs" means a page fetched on 2026-12-03; the quotes are verbatim.

### 1.1 Precedence: an ask rule beats every allow rule

- https://code.claude.com/docs/en/permissions, "Manage permissions": "Rules are evaluated in order: deny, then ask, then allow. The first match in that order determines the outcome, and rule specificity doesn't change the order." And: "The same precedence applies between ask and allow: a matching ask rule prompts even when a more specific allow rule also matches the same call."
- Same page, "Settings precedence": Claude Code "combine[s] the permission rules from every settings level", and "a user-level deny blocks a project-level allow, because deny rules from any scope are evaluated before allow rules." The same holds for ask, by the order above.
- https://code.claude.com/docs/en/settings, "Permission rules combine differently than you expected": "an `allow` rule there doesn't outrank an `ask` rule from a project or managed file". The owner's case is the user file's ask; the order is the same.

So a project `allow` for `Bash(git commit *)` cannot lift the user-level ask. This is the case the rules view must explain (§2.7).

### 1.2 Which hook sees an ask-rule request, and who may allow it

- **PreToolUse cannot.** permissions page, "Precedence among rules, hooks, and mods": "PreToolUse hook decisions don't bypass permission rules. Claude Code evaluates deny and ask rules regardless of what a PreToolUse hook returns: a matching deny rule blocks the call, and a matching ask rule still prompts even when the hook returned `"allow"` or `"ask"`." The hooks page, PreToolUse decision control, says the same: "Deny and ask rules are still evaluated regardless of what the hook returns".
- **PermissionRequest runs exactly then.** https://code.claude.com/docs/en/hooks, "PermissionRequest": "Runs when Claude Code is about to ask you for permission to use a tool." And: "PermissionRequest hooks run only when Claude Code is about to ask you for permission, or when it would otherwise auto-deny a call that can't prompt." A call an ask rule matched is about to prompt, so the hook runs for it. A call an allow rule (or the read-only set) already approves never reaches it.
- **Its `allow` is limited by deny only.** Hooks page, "PermissionRequest decision control", `behavior`: "`"allow"` grants the permission, `"deny"` denies it. The hook can't approve what a deny rule refuses, unless a mod overrides the rule". Nothing on the page limits an `allow` by an ask rule. One caveat for later: "`updatedInput` … The modified input is re-evaluated against deny and ask rules." The app rule sends no `updatedInput`, so this does not apply.
- **Does a deny-matched call reach PermissionRequest at all?** The pages read do not say it directly (a deny is no "about to ask"), but the decision table above says an `allow` cannot approve what a deny refuses. So either way an app rule can never override a deny; the guarantee is Claude Code's, not the app's. Live test item L2 checks which of the two happens. The mod exception ("unless a mod overrides the rule") concerns mods the user installs, not hooks.
- **The app already decides there.** The code path: `hook-server.ts` `createHookApp` → `daemon.ts` `onPermissionRequest` → `DecisionBroker.hold` (`decision-broker.ts`), which asks its `AutoDecider` before the first emit (`#autoDecided`) and otherwise holds until `decide`; `buildHookResponse` (core `decision-response.ts`) builds `{ behavior: 'allow' }` for the plain allow. `docs/design.md` §3.4 records the measured hook input and output, and §5 "The lifecycle of a decision" the flow.
- **Not measured: an app `allow` on an ask-rule request.** The brief says the panel's A already lets the owner's global-ask `git commit` through. The code has no special case for it (the hook carries no "which rule matched" field, and the app answers every PermissionRequest the same way), and the docs above support it, but neither `docs/design.md` nor `spikes/m2-permission/RESULTS.md` records a measurement with an ask rule. **Live test item L1** (§7).

### 1.3 Rule syntax and matching

From the permissions page, "Wildcard patterns", "Bash", "PowerShell", "MCP", "WebFetch":

- A rule is `Tool` or `Tool(specifier)`. In a hook's `updatedPermissions`, `Bash(npm test)` is `{ "toolName": "Bash", "ruleContent": "npm test" }`, and "`Bash` or `Bash(*)`: `{ "toolName": "Bash" }`, because both match the whole tool" (hooks page, "Permission update entries"). The app's own parser is core `rule-text.ts` `parseRules` (one rule per line; content may hold parentheses; an empty `()` is invalid) and `formatRule`.
- **Bash wildcards.** "The value supports `*` as a wildcard that matches any sequence of characters". "A `*` at the end, with a space before it, also matches the bare command. `Bash(ls *)` matches `ls` … That holds only when the trailing `*` is the rule's only wildcard". "The space before a trailing `*` is part of the rule. `Bash(ls *)` requires a space after `ls`, so `lsof` doesn't match. `Bash(ls*)` has no space, so it matches `lsof` too." "The `:*` suffix is an equivalent way to write a trailing wildcard, so `Bash(ls:*)` matches the same commands as `Bash(ls *)`." "The `:*` form is only recognized at the end of a pattern." "The permission dialog writes the space-separated form". A `*` before the subcommand is dangerous: "`Bash(git * main)` … matches every git subcommand and every option before it. That includes `-c`, which makes git run a program you name."
- **Compound commands.** "a rule like `Bash(safe-cmd *)` won't give it permission to run the command `safe-cmd && other-cmd`. The recognized command separators are `&&`, `||`, `;`, `|`, `|&`, `&`, and newlines. Every subcommand must be allowed for a compound command to run without a prompt". "Deny and ask rules apply when any subcommand matches them, including a command nested inside a subshell, a command substitution, or a control-flow body". So for the owner, `git add a && git commit -m x` prompts because of its `git commit` part, and the app sees the whole command in one PermissionRequest.
- **Wrappers.** Claude Code strips `timeout`, `time`, `nice`, `nohup`, `stdbuf`, `command`, `builtin`, `noglob` before matching; runners such as `npx`, `docker exec`, `devbox run` are not stripped.
- **What a rule does not match.** "A Bash rule matches the command text Claude writes, after Claude Code splits compound commands and strips wrappers. It doesn't match the same program invoked in a different form", e.g. `git -C . push origin main` is not stopped by `Bash(git push *)`.
- **Redirections.** "A rule such as `Bash(git commit *)` allows the command, not the target." Output redirect targets are checked against Edit rules and the working directories.
- **Env prefixes** (`FOO=1 git commit`) and **`cd x && …`**: the docs say only that `cd` into a working directory is read-only and that `cd` with a redirect prompts; they do not say how a rule matches a command with an assignment prefix. Not measured.
- **PowerShell.** "PowerShell permission rules use the same shape as Bash rules"; "Common aliases are canonicalized before matching"; "Matching is case-insensitive"; Claude Code "parses the PowerShell AST and checks each command in a compound command independently" (`|`, `;`, and on PowerShell 7+ `&&`, `||`).
- **MCP.** `mcp__<server>__<tool>` matches one tool; `mcp__<server>` and `mcp__<server>__*` match the whole server; "When Claude Code loads a settings file, it skips any `mcp__` rule that has parentheses."
- **WebFetch.** `WebFetch(domain:example.com)` matches `example.com` only; `WebFetch(domain:*.example.com)` any subdomain at any depth but not `example.com`; `WebFetch(domain:*)` every domain.

**What the app does today for suggestions:** it never builds a rule. It takes Claude Code's `permission_suggestions` (core `decision.ts` `parseSuggestedRules`: only `addRules` with `behavior: 'allow'`; an empty or non-string `ruleContent` dropped), shows them editable (`renderer/rule-editor.ts` `ruleEditorSeed`, which leaves out a multi-line suggestion), warns about a rule that matches every call (`broadRules`: the bare tool name or content of only `*`, `:` and spaces), and Claude Code writes the rule (`updatedPermissions`). The app has no matcher of its own today. The only shell splitter in the repo is `renderer/git-explain.ts` (`lexCalls`, `Lexer`): permissive by design (it drops redirections and their targets, comments, here-document bodies), built to explain, not to decide.

### 1.4 The settings files

- **Four sources** (settings page, "Settings files and who they affect"): user `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`; core `paths.ts` `userSettingsPath`), shared project `.claude/settings.json`, project local `.claude/settings.local.json`, managed. The app's view covers the first three and its own rules; managed settings are out of scope (§4).
- **Shape.** "Each entry under `permissions` is a rule": `permissions.allow`, `permissions.ask`, `permissions.deny` (string arrays), `permissions.additionalDirectories`, `permissions.defaultMode` (settings page, "Edit a settings file"; permissions page). Lists merge across files ("Lists merge instead of overriding").
- **Strict JSON.** "Settings files are strict JSON: a `//` comment or a trailing comma is a syntax error, and Claude Code reports the file as a Settings Error at the next start."
- **The format Claude Code writes.** Measured 2026-12-03 on the owner's `~/.claude/settings.json` (a file Claude Code and the app's install both write): its text is byte-identical to `JSON.stringify(JSON.parse(text), null, 2) + '\n'`, LF line ends. The app's writer (core `settings-writer.ts` `writeTransformed`) writes exactly that form. Not measured for a project file Claude Code wrote.
- **Where the project files are.** The shared file is read "from the session's primary working directory". The local file: "If you start Claude Code in a subdirectory of a git repository, it reads and writes that file at the repository root", **except** "outside a git repository, when the repository root is your home directory, on Windows, or when the repository root or its `.git` or `.claude` entry isn't owned by your user" (settings page, "Where Claude Code keeps the local file in a git repository"). On Windows, the owner's platform, both files are in `<primary working directory>/.claude/`. `docs/design.md` §3.6 says "the `.claude/settings.local.json` of the git repo root": true off Windows, not on it; the docs task corrects it.
- **Who writes what.** Claude Code writes `.claude/settings.local.json` on "Yes, and don't ask again" (settings page, "Find or create your settings files"), and adds `**/.claude/settings.local.json` to the global git excludes the first time it writes the file in a repository. It writes `~/.claude/settings.json` for user settings such as the theme. A hook's `updatedPermissions` with `localSettings`, `projectSettings` or `userSettings` writes the matching file (hooks page, "Permission update entries"; `localSettings` and `userSettings` measured in the permission spike, `docs/design.md` §3.6). The app writes `~/.claude/settings.json` today only through the setup window's integration (`main/claude-integration.ts` `installIntegration`, `installStatusLine`, through core `transformSettingsFile`).
- **Live reload.** "Claude Code watches your settings files and reloads them when they change, so it applies most edits to the running session without a restart, including edits to `permissions`" (settings page, "When edits take effect").
- **Trust.** "`permissions.allow` rules … in a project's `.claude/settings.json` grant capability, so Claude Code applies them only after you accept the workspace trust dialog"; the local file's allow rules apply without it while the file is untracked and `.claude` is no symlink (permissions page, "Project allow rules and workspace trust").
- **The user file holds a token.** The owner's `~/.claude/settings.json` has `env.CLAUDESWITCHER_TOKEN`, written by the app's own install (README "First start"). The brief's "it holds no tokens by design" is wrong. The rules view must therefore never send a settings file's content to a renderer, only its `permissions` lists (§2.6).

### 1.5 The request's project

- The PermissionRequest `cwd` is the "Current working directory when the hook is invoked" and "follows Claude: … the new directory after Claude runs `cd`" (hooks page, common input fields and the worktree note). `${CLAUDE_PROJECT_DIR}` "still points at the project root where the session started", but it is not in the hook's input.
- The registry record (`~/.claude/sessions/<pid>.json`, undocumented, `docs/design.md` §3.1) has a `cwd`, parsed by core `session-registry.ts` `parseSessionRecord` into `SessionRecord.cwd` and kept by the daemon's `SessionStore`. **Not measured:** whether it stays the start directory after Claude runs `cd` or after `/cd`. **Live test item L4.**
- The measured fixtures show the drive letter's case varying for one folder (`p:\08_Apps\cs-spike` and `P:\08_Apps\cs-spike`, `packages/core/fixtures/hook-payloads.json`).

### 1.6 The overlay's keys today

- The decision panel's letters for a `tool` request: A, D, S, P, G (`renderer/decision-actions.ts` `ACTION_BUTTONS`); for an `edit` request A, D, S. T is App's to-do key on a row (`renderer/todo-mark.ts` `TODO_KEY`), handled in App's window handler beside the panel's own window handler (`DecisionPanel.tsx`), so a panel letter must not be T either. The panel letters skip any key with Ctrl, Alt, Meta or Shift (`key-guard.ts` `shortcutAllowed`). Free for the panel: I among others. Free on a row: R.
- App's window handler (`App.tsx` `onKey`) handles Ctrl+K (`session-search.ts` `isSearchChord`); no branch handles Ctrl+, today, and the overlay has no menu with accelerators in this repo (`overlay-window.ts` is frameless; no `Menu.setApplicationMenu` in `main/`). On a Hungarian layout `,` is an unshifted key, so Ctrl+, gives `event.key === ','` with `ctrlKey`. Shift+, is `?` there, the key help's key, so no Shift variant. **Live test item L6:** that Ctrl+, reaches the page in the built overlay.
- The overlay hides on blur (`overlay-window.ts`), so opening the setup window hides it; the focus does not go back to the previous window (`focus-return.ts`: only on `dismiss`).

## 2. The design

### 2.1 App rules: where and what

**Own file, not `config.json`:** `%APPDATA%\@claudeswitcher\desktop\app-rules.json` (`userData`, `user-data.ts` `userDataDir`). Why: `loadConfig` answers a broken `config.json` with the defaults and keeps going, and a settings save rewrites that file (`transformConfig`); a permission store should not share either fate with a hotkey. A separate file can be read strictly (a broken file means no app rules, logged, never rewritten), is easy to inspect by hand, and a settings save never touches it. Written through core `transformSettingsFile` (queued, atomic, refuses a file that does not parse), `backup: false` like `config.json`.

```json
{
  "version": 1,
  "projects": [
    { "folder": "P:\\proj\\memlog", "rules": ["Bash(git commit *)", "PowerShell(git commit *)"] }
  ]
}
```

- `folder` is stored normalised (`projectKey`, §2.2). One entry per folder; rules are unique strings in `formatRule` form, in the user's order.
- The shape and its one reader live in `shared/app-rules.ts` (`AppRuleProject`, `readAppRules`: an unknown `version`, a non-array, an entry whose folder is not absolute, or a rule `appRuleProblem` refuses drops that item with a log line, never the file). Main owns the store (`main/app-rules.ts` `createAppRules`: `load`, `add(folder, rules)`, `replace(folder, old, next)`, `remove(folder, rule)`, `list`), and every change goes to the daemon host (§2.3).
- Memory: none of it is "until restart"; an app rule lasts until removed, like a settings rule. That is the point.

### 2.2 The matcher: `packages/core/src/app-rule.ts` (/browser)

Pure, no `node:` import, exported from both entries (the host decides with it; the renderer previews with it). Conservative: when in doubt, no match, and a no-match only means the request shows in the list as today.

**Which rules an app rule may be** (`appRuleProblem(rule): AppRuleProblem | undefined`, checked on save, on load, and again in the decider):

| Tool | Accepted content | Refused |
|---|---|---|
| `Bash`, `PowerShell` | `prefix *`, `prefix:*` (same meaning, per the docs), `prefix*`, or an exact command; the only `*` is the trailing one | the bare tool, content of only `*`/`:`/spaces (`rule-editor.ts` `broadRules` already names these), a `*` anywhere else, a line break |
| `WebFetch` | `domain:<host>`, `domain:*.<host>` | bare `WebFetch`, `domain:*`, anything without `domain:` |
| `mcp__<server>__<tool>` | the bare full tool name | parentheses (Claude Code skips such MCP rules), the server forms `mcp__<server>`, `mcp__<server>__*` |
| any other tool | nothing | Read, Edit, Write, Glob, Agent, Workflow…: an app rule is only for the `tool` kind's command, fetch and MCP tools |

A rule whose prefix is a single word (`Bash(git *)`, `Bash(npm *)`) is accepted but needs the editor's explicit confirmation, as the machine-level rule does (§2.4).

**Matching a request** (`appRuleMatch(rules, request): string | undefined`, the first matching rule text, else `undefined`):

- Bash: the command is split by a **new strict splitter** in the same module (`splitStrict(command): string[] | undefined`), not `git-explain.ts`'s lexer. That one is built to explain and drops what it does not understand; a decision needs the opposite. The strict splitter returns the calls' raw text (trimmed) when the whole command fits this grammar, and `undefined` for anything else:
  - separators outside quotes: `&&`, `||`, `;`, `|`, newline; empty calls (`a &&`, `;;`) give `undefined` (the docs treat a dangling `&&` as unparseable too);
  - words of plain characters; `'…'` strings; `"…"` strings that contain no `$`, `` ` `` or `\` other than `\"` and `\\`;
  - the one recognised substitution: `"$(cat <<'X'` newline … newline `X` newline `)"` (also with `<<"X"` or `<<-'X'`, the delimiter quoted, so its body is literal). It is how Claude Code's agents usually write a multi-line commit message; its body is kept as part of the word, and it runs only `cat`. Any other `$(`, `` ` ``, `$VAR`, `${`, `<(`, `>(` gives `undefined`.
  - the descriptor duplications `2>&1`, `1>&2`, `>&2`; every other `<`, `>`, `&>`, `>>`, `<<` outside the recognised substitution gives `undefined` (a redirect target is a write the rule does not cover, §1.3);
  - `undefined` also for: a lone `&` (background), `|&`, `(`, `)`, `{`, `}`, an unquoted `*`, `?`, `[` (a glob can expand to a flag, the docs' `find -delete` example), an unquoted `\`, `#` starting a word, a first word with `=` before any quote (an assignment prefix such as `GIT_DIR=x git commit`), and any command longer than 10 000 characters (Claude Code's own parse limit, permissions page "Read-only commands").
  - Every call must match an app rule of the project. One call is exempt (the owner's answer, §5.1): `cd <path>` whose single argument names the project folder itself (`projectKey` of the path, with a Git Bash `/d/…` form read as `D:\…`, equals the project's key). Any other `cd` (`cd sub`, `cd ..`, `cd "$X"`) is not exempt and needs a rule of its own, which the editor would flag as a single-word prefix. No read-only command is exempt. The app cannot know Claude Code's read-only set or the other files' allow rules reliably, so it does not try.
- PowerShell: no splitting. The command matches only when it contains none of `; | & < > ( ) { } $ ` @` and no line break; then it is one call. Case-sensitive, no alias canonicalisation (stricter than Claude Code, §1.3).
- Matching one call against one rule, with `c` the call's raw text and `p` the rule's text before its wildcard: exact rule: `c === content`; `p *` and `p:*`: `c === p` or `c` starts with `p + ' '`; `p*`: `c` starts with `p`. Literal, case-sensitive, whitespace as written (two spaces after `git` do not match `git commit *`; a miss only prompts).
- WebFetch: the request's `tool_input.url` must parse with `URL`, scheme `http:` or `https:`, no userinfo; its host, lower-cased, equals the rule's host, or for `*.host` ends with `.host` and is not `host`.
- MCP: `request.toolName === rule`.

**Projects** (`projectKey(path): string | undefined`): an absolute Windows path (drive letter or UNC) normalised by string rules only: `/` to `\`, `.` and `..` segments resolved, repeated and trailing separators removed, the drive letter upper-cased; compared case-insensitively (`projectKey` lower-cases the whole key for comparison, and the store keeps the display form). A relative path gives `undefined`. No `realpath`: symlinks, junctions and `subst` drives are not resolved, so the same folder reached by two paths is two projects. That fails closed (a rule saved for `P:\x` does not fire for a session that reports `D:\P\x`), §3.

`insideProject(key, path)`: `projectKey(path)` equals `key` or starts with `key + '\'`.

**Rule against rule** (`ruleCovers(outer, inner): 'all' | 'some' | 'unknown' | 'none'`), for the shadowing explanation (§2.7), with the same prefix semantics: an ask `Bash(git commit *)` covers `Bash(git commit -m *)` and `Bash(git commit)` (`all`); an ask `Bash(git commit *)` inside an allow `Bash(git *)` is `some`; a rule with a `*` that is not trailing on either side is `unknown`, and the view says so instead of guessing. Bash and PowerShell rules of the same tool only; WebFetch domains and MCP names by their own rules; different tools `none`.

### 2.3 The decision in the daemon

**Who knows the project.** The daemon's `SessionStore` gets a lookup `sessionFacts(sessionId): { cwd: string; entrypoint: string | undefined } | undefined` from the session's registry record (`SessionRecord.cwd`, `entrypoint`). `AutoDecider.decisionFor` gets it as a second argument: `decisionFor(request, session)`. `daemon.ts` passes `sessions.sessionFacts(request.sessionId)` when it calls `hold`; the broker hands it on. The broker stays ignorant of rules: it only gains the argument. A session not in the registry yet gives `undefined`, and no app rule applies (the scan runs every `POLL_INTERVAL_MS`, so a brand new session's first request may show in the list; fail closed).

**The decider in the host** becomes one composite (`daemon-host/host.ts` `createHostAutoDecider`), asked synchronously inside `hold` before the broker's first emit, as today:

1. The auto-accept mode first, unchanged (`autoAcceptTakes`). Its outcome and count stay exactly as now.
2. Else the app rules (`appRuleDecision(request, session, projects)` in `shared/app-rules.ts`), which give `ALLOW_DECISION` only when all of these hold:
   - `request.kind === 'tool'`, `readable`, not `released`, not `sandboxDisabled(toolInput)` (`shared/sandbox.ts`);
   - `request.permissionMode !== 'plan'`;
   - `session !== undefined`, and `requestSource(session.entrypoint).standsOut === false` (VS Code or CLI only: no `claude -p` run, no unknown source; `shared/request-source.ts`);
   - the project whose key equals `projectKey(session.cwd)` has a rule, and `insideProject(thatKey, request.cwd)` (a request after the agent ran `cd ..` out of the project gets no app rule);
   - `appRuleMatch(project.rules, request)` names a rule.
   Subagent requests (`agentId` set) are treated like the main agent's: same session, same project.
3. Else `undefined`: held as today.

Main sends the projects with `start` (beside `autoAccept`) and on every change as a new `MainToHost` message `{ kind: 'app-rules'; projects: AppRuleProject[] }`, checked in `daemon-host/protocol.ts` `readMainToHost` with `readAppRules`. The order guarantee is the auto-accept set's: a request that arrives while a new set travels is decided by the old one, a window of one message.

**Why the plain allow, never a rule for Claude Code.** The app rule answers `ALLOW_DECISION` (`shared/auto-accept.ts`), the panel's own A. It never sends `updatedPermissions` (a rule written to a file would be shadowed by the same ask, §1.1), never `deny`, never `updatedInput`.

**Reporting.** The host's `auto-decided` message gains `source: 'auto-accept' | 'app-rule'` and, for an app rule, `rule` (the rule text, which is the user's configuration, not the command). The broker's close reason stays `auto-accepted` (the `AutoDecider` path; `DAEMON_CLOSE_REASONS` unchanged). Main logs one line per app-rule allow: the session, the tool's name and the rule, never the command (the auto-accept mode's log rule, `main/auto-accept.ts`).

**Against the hold and release timing.** The decision is taken inside `hold`, before the release timer can fire and before any listener hears of the request, as the auto-accept mode's (`docs/design.md` "Auto-accept per session"). A request the rule allows never shows in the list, raises no toast, does not colour the tray. A request it does not take is held, released at `PERMISSION_RELEASE_AFTER_MS` and decided as today.

**Against the existing rule buttons.** Independent. S, P and G still send `allow-with-rules` and Claude Code writes the rule; the new button saves an app rule and sends the plain allow (§2.4). An app rule never changes a Claude Code file.

**A rule added later does not reach waiting requests.** Saving a rule acts on requests that arrive after it; the ones already in the list stay there for the user (unlike the auto-accept switch-on, which allows what waits: a rule is narrower and lasts, so the user should see what is pending). Open question Q5.

### 2.4 The panel's fourth button

- `renderer/decision-actions.ts`: a fourth `RuleAction`, `'rule-app'`, key `i`, `needsArming: true`, appended to `ACTION_BUTTONS.tool` inside the rule box (`ruleScopeLabel`: "Itt mindig" / "Always here"). Not in `RULE_DESTINATION` (it has no Claude Code destination), so `isRuleAction` needs its own table or the type splits into `ClaudeRuleAction` and `'rule-app'`. The key help's panel letters follow from `ACTION_BUTTONS` (`key-help.ts` `panelLetters`).
- The rule editor opens seeded the same way (`ruleEditorSeed` of the request's `suggestedRules`), editable. Its first line names the scope and the folder: "Itt mindig: ebben a projektben ({folder}) az app engedélyezi, Claude Code szabályfájlja nem változik." The folder is the session's registry `cwd`, which the renderer has (`SessionView.cwd`); main checks it again (below).
- Live checks in the editor, all from core `app-rule.ts` through `/browser`: `appRuleProblem` per line (an error, submit disabled); a single-word prefix needs a confirmation checkbox (like `rule.confirmMachine`); "this rule does not cover this request" as a warning when `appRuleMatch` misses the request at hand (the request is still allowed: the user pressed allow).
- Submit sends a new overlay IPC call, `OVERLAY_CHANNELS.allowWithAppRule` `{ requestId, rules: string[] }`. Main (`main/index.ts` with `main/app-rules.ts`): finds the pending request in the daemon mirror, its session and the session's `cwd`, refuses if the session is unknown or stands out, checks every rule with `appRuleProblem`, saves (`add`), sends the new set to the host, and only then decides the request with `ALLOW_DECISION` through `DaemonClient.decide`. The host port is ordered, so the host has the set before the decide. A failed save allows nothing and the panel shows the reason; a refused decide after a successful save keeps the rule (it was saved on purpose) and the panel shows the refusal as for any decide.
- An unreadable request has no such button (only D remains, `shortcutFor`). An `edit`, a question and a plan have none.

### 2.5 The row's feedback

The auto-accept mode's feedback is the green row and the `auto N` tag (`auto-accept-hold.ts` `autoTagText`), counted in main since the user's last own prompt (`main/auto-accept.ts` `observe`, `SessionActivity.lastOwnPromptAt`). The app rule reuses the counter, not the colour: the counting since the last own prompt moves out of `main/auto-accept.ts` into a shared per-session counter (`main/allow-count.ts` `createAllowCount`, keyed by session and source), and the row gets a second tag, `szabály N` / `rule N`, with the last rule in its tooltip ("Az app ezzel a szabállyal engedélyezett: Bash(git commit *)"). Not green: the row is not in a mode, a rule fired. The entries go to the overlay in the existing auto-accept push, extended (`AutoAcceptEntry` gains `ruleAllowed` and `lastRule`), so no new channel.

### 2.6 The rules view in the settings window

**Layout.** The setup window gets two tabs, "Beállítások" (today's page, unchanged) and "Szabályok". The window widens while the rules tab shows (about 760 px; `setup-window.ts` `SETUP_WIDTH` stays for the first-run page).

- **Project picker:** the folders of the sessions the daemon lists (`SessionView.cwd`, by `projectKey`, named by the base name with the full path in the tooltip), the folders that have app rules, and "Mappa választása…", main's `dialog.showOpenDialog`. The user settings file shows for every project.
- **One list** of the rules that apply to the chosen project, grouped by kind (deny, ask, allow, in Claude Code's order) and within it by source: "Gép (~/.claude/settings.json)", "Projekt (.claude/settings.json)", "Projekt, helyi (.claude/settings.local.json)", "App". App rules are all allows. A file that is missing shows as missing; a file that does not parse shows as "nem olvasható, nem módosítom" with the parse error's first line, and its rules are not listed.
- **Edit:** add (a rule text, a kind, a source), change (the text, in place), remove, for each of the three Claude Code files and for the app rules. Add and change validate with `parseRules`; app rules also with `appRuleProblem`. `additionalDirectories` and `defaultMode` are shown read-only, not edited (non-goal).

**Main side** (`main/rules-service.ts`, new; the IPC in `main/setup-ipc.ts`, channels in `shared/setup-channels.ts`):

- `rules:load(folder)` reads the three files and the app rules for the project and answers only `{ source, kind, rules: string[] }` lists, `additionalDirectories`, `defaultMode`, and a per-file state (`ok`, `missing`, `unreadable` with the message, `hand-formatted`). Never the file content: the user file holds the hook token (§1.4).
- `rules:edit(folder, edit)` with `edit = { source, kind, op: 'add' | 'remove' | 'replace', rule, next? }`. Read right before the write: the edit is an operation applied inside `transformSettingsFile`'s transform on the content read at that moment, not a list the window saw. A `remove` or `replace` whose rule is not in the fresh list refuses with "megváltozott közben" and the window reloads. A `replace` keeps the position.
- **Only the touched list changes.** The transform copies the object, replaces `permissions[kind]` (creating `permissions` and the list if missing), and nothing else. A `permissions` that is not an object, or a list that is not an array of strings, refuses the write. It never adds another key.
- **Formatting.** A JSON round trip loses formatting, so the service writes only a file that the round trip leaves unchanged apart from the edit: before the write it checks that `JSON.stringify(parsed, null, 2) + '\n'` equals the file's text, with CRLF line ends accepted and kept when the whole file uses them. Measured: Claude Code's own output has this form (§1.4), so every file Claude Code wrote stays byte-identical outside the edited list. A hand-formatted file (other indentation, a duplicate key, inline arrays) is shown as "kézzel formázott, szerkeszd a szerkesztőben" with an "Megnyitás" button (`shell.openPath`), and is never rewritten. Why not a format-preserving JSON editor: a dependency and a second parser for a case Claude Code itself does not produce; why not rewrite anyway: a committed `.claude/settings.json` would get an unrelated diff.
- **Refusals** of `transformSettingsFile` stand: a file that does not parse, is not an object, cannot be read, or stays empty is never written.
- **Creating a file.** `~/.claude/settings.json` is never created by the rules view (a missing user file means the integration is not installed either; the view says so). A missing project file is created, with its `.claude` folder, only on an explicit add, and the view says that the app does not add `settings.local.json` to git's excludes as Claude Code does (Q3).
- **Backups.** The user file keeps the existing one-time `settings.json.claudeswitcher-backup` (`SETTINGS_BACKUP_SUFFIX`). Project files get none: a backup file beside them would show up in `git status`, and the canonical-form rule above already guarantees that nothing outside the list changes.
- **Which folders the main side accepts.** The renderer sends a folder; main accepts it only if it is a listed session's `cwd`, an app-rule project, or a folder main's own dialog returned to this window (kept in memory). Anything else refuses. So a compromised renderer cannot make the app write `.claude/settings*.json` under an arbitrary path.
- **App rules** go through `main/app-rules.ts` with the same operations, and each change goes to the host (§2.3).
- `transformSettingsFile`'s per-file queue (`writeQueues`) grows by one entry per project file written; its comment ("the user's settings.json and the desktop app's config file") is updated.

### 2.7 "Why does it still ask?"

For each allow rule of the project and local files, the view runs `ruleCovers` against every ask and deny rule of all three files:

- `all` with an ask: the row says "Hiába engedélyezett: a(z) {source} ask szabálya ({rule}) előbb kérdez. Claude Code a deny, ask, allow sorrendben dönt, a pontosabb szabály nem nyer." and offers "Legyen app szabály": it adds the same rule as an app rule for the project (if `appRuleProblem` accepts it; else the reason).
- `all` with a deny: "Tiltja: {rule} ({source}). Ezt app szabály sem oldja fel." No offer.
- `some`: "Részben: a(z) {rule} szabályra illő parancsok kérdeznek." `unknown`: "Nem tudom eldönteni (a * nem a végén van)."
- For an app rule, the same check against deny rules ("Tiltja … az app szabály hiába illik"); against ask rules nothing, since that is what an app rule is for.

### 2.8 The overlay keys

- **Ctrl+,** opens the setup window on the settings tab (`OVERLAY_CHANNELS.openSettings`, main calls `setupWindow.open({ showAll: true })`, as the tray's item). In App's `onKey`, next to `isSearchChord`, outside every text field except the search field; held keys (`repeat`) do nothing. Home: `renderer/settings-keys.ts` (`isSettingsChord`).
- **R** on a selected row with a session opens the rules tab filtered to that session's project (`OVERLAY_CHANNELS.openRules` with the session id; main resolves the `cwd`, so the renderer sends no path). Behind the panel letters' guard (`shortcutAllowed`), like T. The decision panel's rule box gets a small "Szabályok…" link that does the same.
- The key help (`key-help.ts` `keyHelpGroups`) gets both lines in the list group, the texts `help.list.settings*` and `help.list.rules*`; the panel letter I comes from `ACTION_BUTTONS` by itself.
- `setup-window.ts` `open` gains `tab: 'settings' | 'rules'` and `folder?: string`, pushed to an open window over a new `SETUP_CHANNELS.showRules`.

### 2.9 Texts

Every new text is a message in `apps/desktop/src/languages/hu.yml` and `en.yml` (`CONTRIBUTING.md` "Code"), then `node scripts/make-message-keys.mjs`. Proposed keys and Hungarian wording (no dash inside a sentence, `builtInProblems` checks it):

- `action.rule-app`: "Itt mindig (app)"; `action.scope.rule-app`: "Itt mindig"; `action.scopeText.rule-app`: "{label}: ebben a projektben ({folder}) az app engedélyezi, Claude Code szabályfájlja nem változik."
- `appRule.problem.*` (one per refusal code), `appRule.confirmShort`: "Ez a szabály a program minden hívását engedi. Biztos?", `appRule.notThisRequest`: "Ez a szabály erre a kérésre nem illik, de a kérést most engedélyezem."
- `appRule.tag` (plural `{count}`): "szabály {count}"; `appRule.tagTitle`: "Az app ezzel a szabállyal engedélyezett: {rule}".
- `rules.*`: the tab, the sources, the kinds, the states, the shadowing sentences of §2.7, the folder accepted note.
- `help.list.settingsKeys` "Ctrl+,", `help.list.settings` "beállítások"; `help.list.rulesKeys` "R", `help.list.rules` "a sor projektjének szabályai".

## 3. Security

| Risk | Guard |
|---|---|
| An over-broad app rule (`Bash`, `Bash(*)`, `Bash(git * main)`) | `appRuleProblem` refuses the bare tool, wildcard-only content and any non-trailing `*`, on save, on load and in the decider; a single-word prefix needs a confirmation. `domain:*` and MCP server forms are refused. |
| A match on a compound command (`git commit -m x && curl … \| sh`) | Every call of the strict split must match; anything the grammar does not know is no match. No call is exempt except a `cd` to the project folder itself (§2.2); read-only commands are not. |
| Command substitution hiding a second command (`git commit -m "$(rm -rf x)"`) | Only `$(cat <<'X' … X)` with a quoted delimiter is recognised, and it runs `cat` only; every other substitution, backtick, variable and process substitution is no match. |
| Redirections (`git commit … > ~/.bashrc`) | Any file redirection is no match; only descriptor duplications pass. |
| Env prefixes and wrappers (`GIT_DIR=… git commit`, `timeout 5 git commit`) | An assignment prefix is no match; wrappers are not stripped, so `timeout …` does not start with `git commit`. |
| Option tricks (`git -c core.hooksPath=x commit`, `git -C ../other commit`) | Literal prefix matching: these do not start with `git commit`. `git commit --no-verify` or `git commit --amend` do match `Bash(git commit *)`: the rule is as wide as it reads, and the editor shows it. |
| The request's project spoofed through `cwd` | The project is the session's registry `cwd` (the start directory, L4), not the request's `cwd`; the request's `cwd` must also be inside it. A session started elsewhere that `cd`s into the project gets no rule; one that `cd`s out loses it. |
| Symlinks, junctions, `subst` | No path is resolved; the same folder under two paths is two projects. Fails closed. A junction inside the project pointing elsewhere still counts as inside (string rules); the commands the rule allows are the same commands. Noted, accepted. |
| A headless or foreign run in the folder (`claude -p` from a script) | Only VS Code and CLI sessions (`requestSource.standsOut === false`). |
| The sandbox turned off for a command | `sandboxDisabled` excludes it, as the auto-accept mode does. |
| Plan mode | No app rule while `permission_mode` is `plan`. |
| A deny rule | Claude Code's: the hook "can't approve what a deny rule refuses" (§1.2). The view also shows a deny over an app rule. |
| A compromised renderer writing files | Main accepts only known folders (§2.6), validates every rule, and sends no file content to any renderer. The decision IPC already checks the sender (`ipc-handle.ts` `createHandleFrom`). |
| The token in `~/.claude/settings.json` | Only `permissions` lists leave main; the log names rules, never file content or commands. |
| Two writers on one settings file (Claude Code's "don't ask again", the P and G buttons, the view) | `transformSettingsFile`: re-read and compare before the rename, bounded retries; the gap between the last comparison and the rename remains, as its comment says. |
| A broken `app-rules.json` | Read strictly: a bad item is dropped with a log line; an unparsable file means no app rules and is never rewritten. |

## 4. Non-goals

- Managed settings (shown nowhere, edited never), `--settings`, `/permissions`' session rules (in memory, unreadable from outside).
- App rules for edits, reads, Agent, Workflow, question and plan requests.
- Reproducing Claude Code's matcher: no alias canonicalisation, no read-only command set, no wrapper stripping, no PowerShell AST. The app's matcher is a strict subset.
- Editing `additionalDirectories`, `defaultMode`, hooks or any key other than the three rule lists.
- A JSON editor that preserves hand formatting.
- Inheriting an app rule into subfolders or across a repository.
- `ask` or `deny` app rules.

## 5. Open questions for the owner

**The owner's answers (2026-12-03)**, which override the recommendations below where they differ:

1. **The memory log agent's commands**, measured on the `D:\06_Bohem` transcripts (`~/.claude/projects/d--06-Bohem/*.jsonl`, the Bash `tool_use` commands containing `git `, quoted strings and heredoc bodies masked; read 2026-12-03). About 70 commands commit:
   - about 25 are a plain chain, `git commit -q -m "…" -- <files> && git log --oneline -1`, 3 of them after `cd /d/06_Bohem &&` (or `;`);
   - about 35 run a `python - <<EOF … EOF` (or `python -I`, `sed -i`, `grep`) step that edits a file in the same command before the commit.
   Decisions: the strict grammar stays. One narrow `cd` exception is added: a call `cd <path>` whose path names the project folder itself (`D:\06_Bohem`, `D:/06_Bohem`, `/d/06_Bohem` in Git Bash form, case-insensitive, no quotes needed) is covered without a rule; any other `cd` is not. The python and sed steps are never covered: an inline script can do anything, so those chains keep prompting. To get those commits through too, the agent there has to commit in a separate Bash call (a line in that project's `CLAUDE.md`; the owner's call, not this app's).
2. **Subagents and headless runs**: as recommended. **The project is exact**: an app rule of folder X does not apply to a session whose registry `cwd` is X\Y (`projectKey` equality, §2.3), the same way Claude Code reads a project's `.claude/` from the session's own working directory (§1.4).
3. **Creating a missing `settings.local.json`**: yes. The owner's global git ignore (`~/.config/git/ignore`) lists `**/.claude/settings.local.json`; the view still says that the app itself does not git-ignore it.
4. **Hand-formatted files read-only**: yes.
5. **Waiting requests**: stay in the list, as recommended.
6. **Keys I, R, Ctrl+,**: yes; changed later if they do not suit.
7. **The base path is confirmed live** by the owner: a global-ask request (his `git commit`) shows in the app's panel and A allows it, as any request.

1. **The memory log agent's commands.** Recommended: the strict grammar of §2.2 (plain `&&` chains where every part matches, the quoted heredoc commit message), no `cd` exception. If its commits look like `cd <dir> && git add … && git commit …`, then `cd` and `git add` need app rules of their own; tell me one real command line (invented content is fine) and I check it against the grammar before the matcher task.
2. **Subagents and headless runs.** Recommended: subagent requests yes (same session, same project), `claude -p` and unknown sources no.
3. **Creating a missing `.claude/settings.local.json` from the view.** Recommended: yes on an explicit add, with the note that the app does not git-ignore it (Claude Code does when it creates it).
4. **Hand-formatted files are read-only in the view.** Recommended: yes (§2.6); the alternative rewrites a committed file's formatting.
5. **A saved app rule and the requests already waiting.** Recommended: they stay in the list (§2.3).
6. **Keys:** I for the panel button, R on a row, Ctrl+, for the settings. Recommended as listed.

## 6. Task plan

One implementer at a time; each task ends at `git add` of its files with `pnpm verify` green. One scope per commit. Tests use invented data only (`p:\proj\alpha`, fresh UUIDs, `Bash(git commit *)`); no real paths or rules. **Security-critical** tasks get an opus implementer and an extra review.

1. **core: app rule matcher** (security-critical). `packages/core/src/app-rule.ts` (+ test), exported from `index.ts` and `browser.ts`. Interface: `appRuleProblem(rule: string)`, `splitStrict(command)`, `appRuleMatch(rules, request: { toolName; toolInput })`, `projectKey(path)`, `insideProject(key, path)`. Tests: a table per §2.2 bullet (matches, misses, `undefined` from the splitter), the heredoc message forms, every refusal, the 10 000 character limit, paths with `/`, `..`, case, UNC, relative. Commit: `feat(core): match a request against app rules`.
2. **core: rule against rule.** `ruleCovers(outer, inner)` in `app-rule.ts`. Tests: `all`, `some`, `unknown`, `none` across Bash, PowerShell, WebFetch, MCP. Commit: `feat(core): tell whether one permission rule covers another`.
3. **core: permission list edits** (security-critical: writes the user's files). `packages/core/src/permission-lists.ts` (+ test): `readPermissionLists(object)`, `applyRuleEdit(object, edit)` (refusals of §2.6), `isCanonicalJson(raw)` (LF and CRLF); `settings-writer.ts` keeps CRLF when the file uses it (an option `lineEnd`), comment of `writeQueues` updated. Tests with fake `SettingsFs`: only the list changes, other keys and order kept, CRLF kept, non-canonical refused, missing list created, wrong types refused, rule gone meanwhile refused. Commit: `feat(core): edit the permission lists of a settings file`.
4. **daemon: session facts for the auto decider.** `session-store.ts` `sessionFacts`, `decision-broker.ts` `AutoDecider.decisionFor(request, session)`, `daemon.ts` wiring, tests (a decider sees the registry `cwd` and `entrypoint`; `undefined` for an unlisted session). Commit: `feat(daemon): give the auto decider the session's registry facts`.
5. **desktop: app rules store and the decision** (security-critical). `shared/app-rules.ts` (`readAppRules`, `appRuleDecision`), `main/app-rules.ts` (`createAppRules`, file `app-rules.json`), `daemon-host/protocol.ts` (`start.appRules`, `app-rules`, `auto-decided.source` and `rule`), `daemon-host/host.ts` (composite decider), `main/daemon-client.ts` (send on change and on start), `main/index.ts` wiring, log line. Tests: every guard of §2.3 (kind, readable, released, sandbox, plan, standsOut, project, request `cwd` outside, no match), the auto-accept first, the protocol guards, a broken file. Commit: `feat(desktop): allow a request that matches an app rule of its project`.
6. **desktop: the row's feedback.** `main/allow-count.ts` (moved out of `main/auto-accept.ts`), `shared/auto-accept.ts` `AutoAcceptEntry` fields, `renderer/auto-accept-hold.ts` or a new `renderer/app-rule-tag.ts`, App's row, texts. Tests: the count resets on an own prompt for both sources; the tag and tooltip. Commit: `feat(desktop): show on the row what an app rule allowed`.
7. **desktop: the panel's fourth button** (security-critical: allows a request). `renderer/decision-actions.ts`, `rule-editor.ts`, `RuleEditor.tsx`, `DecisionPanel.tsx`, `shared/overlay-channels.ts`, `preload/index.ts`, `renderer/window-api.ts`, `main/index.ts` handler, texts, `renderer/test-helpers.tsx`. Tests: unit (letter I, scope text with the folder, the problems and confirmation), component (press I, edit, submit; the call carries the rules; a failed save allows nothing), main handler (unknown session, foreign source, bad rule refused; save before decide). Commit: `feat(desktop): save an app rule from the decision panel`.
8. **desktop: rules service in main** (security-critical: writes settings files). `main/rules-service.ts`, `main/setup-ipc.ts`, `shared/setup-channels.ts`, `preload/setup.ts`, folder allowlist, dialog. Tests: load answers lists only (a fixture with an invented `env` token never appears in the reply), every edit path, unknown folder refused, user file never created, hand-formatted refused. Commit: `feat(desktop): read and edit permission rules for the settings window`.
9. **desktop: the rules tab.** `renderer/rules-view.ts` (pure: grouping, shadowing texts through `ruleCovers`), `renderer/RulesTab.tsx`, `SetupWindow.tsx` tabs, `setup-window.ts` width and `showRules`, texts. Tests: view model (the owner's case as invented data: user ask `Bash(git commit *)`, project allow `Bash(git commit *)` → shadowed, app rule offered), component test of add, remove, reload on "changed meanwhile". Commit: `feat(desktop): add a rules tab to the settings window`.
10. **desktop: open the settings and the rules from the overlay.** `renderer/settings-keys.ts`, App `onKey` (Ctrl+, and R), the panel's "Szabályok…" link, `OVERLAY_CHANNELS.openSettings` and `openRules`, `key-help.ts`, texts. Tests: component (Ctrl+, calls `openSettings`; R calls `openRules` with the session id; neither acts in a text field or on repeat), key help lines. Commit: `feat(desktop): open the settings and a project's rules from the overlay`.
11. **docs.** README ("Deciding a request": the fourth button; a new "Rules" section; the keys), `CONTRIBUTING.md` (module index: `app-rule.ts`, `permission-lists.ts`, `shared/app-rules.ts`, `main/app-rules.ts`, `main/allow-count.ts`, `main/rules-service.ts`, `renderer/rules-view.ts`, `renderer/settings-keys.ts`; coupling points: Claude Code's rule syntax and precedence, the settings files' locations and format), `docs/design.md` (a section "App rules", §3.6 corrected for Windows). Each earlier task already updates the module index line of the module it adds; this task does the prose. Commit: `docs(repo): describe app rules and the rules view`.

Interfaces between tasks: 1 → 2, 5, 7, 9 (`app-rule.ts`); 3 → 8; 4 → 5; 5 → 6, 7, 8 (`shared/app-rules.ts`, `main/app-rules.ts`); 8 → 9; 9 → 10 (`SETUP_CHANNELS.showRules`).

## 7. Live test items for the owner (in `P:\08_Apps\cs-spike`)

- **L1.** A request that a user-level ask rule prompts for (`Bash(git commit *)`) is let through by the panel's A, and by an app rule. Expected from §1.2; never measured.
- **L2.** A deny rule for the same command: no PermissionRequest reaches the app, or an allow does not run it.
- **L3.** An app rule allows a `git commit` with a heredoc message without a row; the row then shows `szabály 1`.
- **L4.** The registry `cwd` after the agent runs `cd sub` in Bash and after `/cd`: stays the start folder?
- **L5.** An edit in the rules view to the project's `settings.local.json` reaches the running session without a restart (§1.4 "When edits take effect").
- **L6.** Ctrl+, in the overlay opens the settings; R opens the rules of the row's project.
