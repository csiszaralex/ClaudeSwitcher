# ClaudeSwitcher: design

**Date:** 2026-09-04 · **Revision:** 2026-10-30
**Status:** the monitor, the approve and the tab focus milestones are done and in daily use (§11). The
fixes from the full repository review of 2026-10-25 are in as well.
**Platform:** Windows 11, VS Code + the Claude Code extension (v2.1.259)

> **The 2026-10-30 revision.** Aligning the spec with the code after the review: the rate limit
> feature retired (§3.5), the native No/Esc measured and the two hooks that end in an error (§3.4),
> the real split of the core (§4, §7), the poll instead of the file watcher (§7), the keys (§4), the
> dropped registry record (§8), the signals of a native deny (§9), the Electron hardening (§7) and
> the state of the milestones (§11).

> **The gist of the 2026-10-08 revision.** The permission spike (§10) showed that in the VS Code
> extension the native prompt **is visible while the hook is held too**, and the first decision
> wins, wherever it comes from. That removes the lease model, the presence policy, our own rule
> generator and our own settings file writer. Added: answering questions, rejecting a plan with
> feedback, and an editable preview of the rule. The limit display does not work in the extension
> (§3.5). Details: `spikes/m2-permission/RESULTS.md`.

## 1. Problem

The machine regularly runs 8 to 10 Claude Code sessions in parallel, all in the VS Code extension,
often several in the same window. There is no single view of which one waits for an approval, which
one works and which one is done. Getting there means hunting for the window by hand, and there is no
view of the session and weekly limits.

The official `claude agents` (Agent View) does not solve this: as documented, it shows **only the
sessions sent to the background (`--bg`)**, not the VS Code extension sessions. So it leaves out
exactly the relevant set.

## 2. Goals

1. See every running Claude Code session and its state in one place. **✅ monitor milestone**
2. Jump to the right VS Code **window and tab** with one key press. **window ✅ monitor
   milestone, tab ✅ tab focus milestone (2026-10-21, without an extension of our own)**
3. Approve inside the app, without switching windows, and not only once but also allow at project
   or machine level. **Approve milestone; the spike says it is feasible, except approving a plan**
   (§10). Extended at the user's request: answering a question and rejecting a plan with feedback
   too.
4. See the state of the session (5 hour) and weekly limits, and when they reset. **❌ not
   achievable in the VS Code extension** (§3.5); the user let it go, and the feature was removed on
   2026-10-27. **Partly back (issue #30):** terminal sessions report it, on request (§3.5).

### Non-goals

- It does not replace Remote Control, and does not use it as a transport.
- It does not start, stop or control sessions (it sends no prompt).
- Not cross-platform: Windows only.

## 3. Measured facts: the raw material

Everything below was checked on the machine, with Claude Code v2.1.259.

### 3.1 The live session registry (undocumented)

`~/.claude/sessions/<pid>.json`: one file per session, real content:

```json
{
  "pid": 21548,
  "sessionId": "5f8f1fc5-b7f1-4a9a-a80c-c83aff747732",
  "cwd": "p:\\proj\\alpha",
  "startedAt": 1788447404737,
  "procStart": "134329210033019891",
  "version": "2.1.259",
  "peerProtocol": 1,
  "peerFeatures": ["notify_idle", "artifact_yield"],
  "kind": "interactive",
  "entrypoint": "claude-vscode",
  "pidDomain": "win32:user",
  "messagingSocketPath": "\\\\.\\pipe\\LOCAL\\cc-msg-2c65229760e23d2e33060f185c17dad9",
  "name": "alpha-58",
  "nameSource": "derived",
  "nameSince": 1788447404738,
  "bridgeSessionId": "session_01Qx7RmZ4kT9bWcN2vHs8LpD"
}
```

Next to it, a `<pid>.<hash>` file: `{"peerToken":"…","procStartFt":"…","pidDomain":"…"}`.

`procStart` is the Windows process creation FILETIME. **The pid alone is not enough to check
liveness:** the `~/.claude/ide/` folder currently holds 20 lock files, and pid 8108 appears with
two different workspaces (pid reuse). Liveness = the pid exists **and** the process creation time
matches.

**From Claude Code 2.1.296** (measured, 2026-10-20) the file carries the state too: `status`
(`idle` | `busy` | `waiting`), `waitingFor` (for example `"permission prompt"`) and
`statusUpdatedAt` (ms). The app uses it for display only: after a restart, a session whose request
arrived before the app started shows as waiting this way (with no decision: only VS Code can make
that one); `busy` counts as working.

### 3.2 Mapping to VS Code windows (undocumented)

`~/.claude/ide/<port>.lock`:

```json
{
  "pid": 8108,
  "workspaceFolders": ["p:\\08_Apps\\ClaudeSwitcher"],
  "ideName": "Visual Studio Code",
  "transport": "ws",
  "runningInWindows": true,
  "authToken": "9602c76f-…"
}
```

The `pid` is the VS Code window's process (checked: 8108 → the window whose `MainWindowTitle` is
"ClaudeSwitcher – …"). Pairing a session with a window: `session.cwd` ⊂ `lock.workspaceFolders`.
The pairing looks only at the cwd (core `liveness.ts` `resolveLiveSessions`), so a terminal session
whose cwd is inside an open workspace gets that window's lock too, wherever it really runs.

#### The window title and the tab title (measured 2026-11-19, Claude Code 2.1.325)

Measured with `scripts/measure/title-watch.ps1` on VS Code for Windows, read only:

- All VS Code windows belonged to one process: every window had the same pid. The pid says "this is
  that VS Code", not which window.
- The window title contains the active editor's title (`${activeEditorShort}`). For a Claude Code
  tab that is the session's tab title. A tab switch in the foreground window (mouse, Ctrl+Tab,
  split editor groups) changes the window title at once; after a window switch (Alt+Tab, the
  taskbar) the foreground window's title already shows its active tab. A file tab shows the file
  name instead.
- The tab title is the transcript's latest `{"type":"custom-title","customTitle":…}` when the user
  renamed the session, else the latest `{"type":"ai-title","aiTitle":…}`. The custom title wins
  even when `ai-title` records come after it (a renamed session kept showing its custom title while
  its later `ai-title` records said something else). Both records are written again at the end of
  every turn, next to `last-prompt`.
- A long title is cut: the first 24 characters, then `…` (U+2026). "Claude Code session manager
  app" showed as "Claude Code session mana…"; a 10 character title showed whole.
- A new tab shows "Claude Code" before the first prompt, then the prompt text for about 2 s, then
  the AI title.
- The window title template is the user's `window.title` setting. The owner's is
  `${rootName}${separator}${activeEditorShort}`. The VS Code default on Windows (VS Code source,
  `src/vs/workbench/browser/parts/titlebar/windowTitle.ts`, `defaultWindowTitle`, separator
  `' - '`) is
  `${dirty}${activeEditorShort}${separator}${rootName}${separator}${folderLocation}${separator}${profileName}${separator}${appName}`.
  So the title cannot be parsed by position or by separator.

Read only, from the owner's transcripts (2026-11-19, 107 session transcripts under
`~/.claude/projects`): 101 had an `ai-title` record and 11 a `custom-title` record, every one a
non-empty string with only `type`, the title field and `sessionId`. The latest title record was at
most 33 904 bytes before the end of its file, well inside the 256 KB tail the scanner reads
(`transcript.ts` `tailLines`). In 10 of the 11 renamed sessions `ai-title` records came after the
last `custom-title` record.

Not measured: sessions outside VS Code (a CLI in a terminal), and where exactly the cut starts (a
title of exactly 24 or 25 characters).

The app reads the tab title in core `tab-title.ts` (the record names and the precedence) and
`transcript.ts` `readActivityFromLines` (`SessionActivity.tabTitle`).
Desktop `main/seen-elsewhere.ts` counts a finish as seen when the foreground window, a window of
the session's VS Code process, shows the session's tab title for `SEEN_DWELL_MS`: as a whole piece
of the title, or cut, by prefix, so it works with any template that contains `${activeEditorShort}`.
The dwell was 1.5 s at first, read every 0.5 s. Measured with `scripts/measure/title-watch.ps1` on
2026-11-19, the owner looked at a finished tab for 0.5, 0.85 and 1.6 s, so most glances never
counted. It is 1 s now, read every 0.25 s (`SEEN_DWELL_MS`, `SEEN_POLL_MS`). The cost of one read,
measured outside Electron with the same koffi bindings: 0.6 µs for the Win32 calls and 4.8 µs for
the match over 12 sessions.
A jump from the list brings up the window first and opens the exact tab after it; in between, the
window shows the tab that was active there before. Reported by the owner on 2026-11-20: with two
unseen finishes in one window, a jump to one counted the other as seen. So after a jump the watch
accepts no match until the window shows the jumped-to tab, for at most `SEEN_JUMP_HOLD_MS` (a bound;
the time between the window and the tab was not measured).

#### Mapping to terminal windows (measured 2026-11-16, Claude Code 2.1.325)

A terminal session (`entrypoint: "cli"`) has no lock file of its own. Measured read-only on five
`cli` sessions: two in VS Code's integrated terminal, two as tabs of one Windows Terminal window
(one started as `pwsh` from the Start menu, which Windows hands over to Windows Terminal, one
started inside Windows Terminal), and one in `cmd`, which opened in a second Windows Terminal
window. The registry record's `pid` is the session's `claude` process; its parent chain
(`Win32_Process`):

| Host | Chain from `claude.exe` up |
|---|---|
| VS Code integrated terminal | pwsh → Code.exe (pty host) → Code.exe (main) → explorer |
| Windows Terminal, started inside it | pwsh → WindowsTerminal.exe → svchost |
| Default-terminal hand-off (Start menu `pwsh`, `cmd`) | pwsh or cmd → explorer |

So the chain alone does not find the window: after the hand-off Windows Terminal is not in it, and
VS Code's main process owns all of its windows (its `MainWindowHandle` was another window). The
windows do: every session's shell (the `claude.exe` parent) owns a hidden top-level
`PseudoConsoleWindow`, and that window's owner (`GetWindow(GW_OWNER)`) is the top-level window that
shows the terminal: the right VS Code window (`Chrome_WidgetWin_1`) for the integrated terminal,
the right Windows Terminal window (`CASCADIA_HOSTING_WINDOW_CLASS`) otherwise.

The rule (`focus-window.ts` `ancestorChain`, `findTerminalWindow`): from the session's process up
its ancestors, the first one that owns a `PseudoConsoleWindow` gives that window's owner. If that
pseudo console has no owner, the result is no window: a farther ancestor's console shows another
terminal. A classic console host without Windows Terminal would own a visible `ConsoleWindowClass`
window itself; that window counts then (not seen in the read-only measurement, where the
`ConsoleWindowClass` windows were hidden ones of background console programs, and a hidden one
does not count; in the owner's live test on 2026-11-17 a session in `conhost.exe pwsh` came
forward, which path found it was not recorded). The jump
uses this first for every session whose `entrypoint` is known and is not `claude-vscode`
(`focusWith`), instead of the lock's pid: by the cwd pairing above that pid may be a VS Code window
the session does not run in. Only when the console search finds nothing and the lock's pid is in
the session's ancestor chain does such a session go the VS Code way (the lock's pid, then the `code`
CLI): it then runs under that VS Code, for example a `claude -p` started by an extension session's
tool. Measured 2026-11-17 (`Win32_Process`): eight extension sessions ran as `claude.exe` →
Code.exe (extension host) → Code.exe (the lock's pid), and a `cli` session in the integrated
terminal as `claude.exe` → pwsh → Code.exe → Code.exe (the lock's pid). So a process an extension
session starts has the lock's pid in its chain as long as the chain is unbroken (not measured with
a real `claude -p`), and a CLI in the integrated terminal whose console search misses falls back
too. One VS Code main process owns every window (all its locks carry the same pid), so the fallback
brings up the window the cwd pairing chose, which need not be the window whose terminal runs the
session. A session in Windows Terminal does not have the lock's pid in its chain (the table above).

Not reachable this way: the exact tab. Windows Terminal comes forward on its current tab, and VS
Code comes forward without opening its terminal panel on the session's terminal.

Git Bash can break the chain (measured 2026-11-17 with Git for Windows' bash and sh, read-only
`Win32_Process`). An MSYS program that an MSYS process starts through `exec` gets a new Windows
process whose recorded parent has already exited: `sh` started from bash, and a bash started
inside bash, each had a parent that was no longer listed. An MSYS process that `exec`s a native
program stays alive as its parent. So `claude` installed by npm, whose sh shim bash runs and which
ends in `exec node`, has the chain node → sh shim and nothing above it, and a session in a bash
started inside another bash stops at that inner bash. In both cases the chain ends before the shell
the terminal started (in the measurements above the owner of the pseudo console), and the jump finds
no window, never a wrong one. Which process owns the pseudo console of a Git Bash tab was not
measured. The native `claude.exe` measured above, started from pwsh or cmd, has its shell as its
direct parent.

Observed in the owner's live test on 2026-11-17 (ClaudeSwitcher 0.7.0): a session started with the
native `claude.exe` in a Git Bash tab of Windows Terminal did not come forward. Its parent chain and
the windows of its processes were not recorded, so which step failed (the chain, the console search
or bringing the window forward) is not known. Git Bash in VS Code's integrated terminal was not
tested.

### 3.3 Transcript

`~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl`, appended live. Record types in the real
file: `queue-operation`, `user`, `attachment`, `file-history-snapshot`, `ai-title`, `atis-latch`,
`assistant`, and more. Little of it is needed; **an unknown type is skipped, it must never throw.**

A session resumed from another folder goes on in a new file under that folder's name, and the old
file stays as it was (measured 2026-12-28, one session with two files). So `findTranscriptPath`
takes the most recently written one, and the daemon's cache searches again every minute.

A VS Code session that never got a prompt has a registry record but no transcript (measured
2026-12-28: 3 of 20 live sessions; two of them started a few seconds before the session of the same
folder the user works in). The extension cannot open it by its id: the tab URI opened a new tab with
an error. So the scan leaves it out until its first prompt (`scanner.ts` `neverPrompted`).

#### The usage limit record (measured 2026-11-18, Claude Code 2.1.326)

When the account hits its 5-hour limit, Claude Code ends the turn and writes one synthetic
`assistant` record into the transcript (ids and paths left out):

```json
{"type":"assistant","isSidechain":false,"timestamp":"2026-11-18T19:10:51.528Z",
 "message":{"model":"<synthetic>","role":"assistant","type":"message","stop_reason":"stop_sequence",
   "content":[{"type":"text","text":"You've hit your 5-hour limit · resets 10:20pm (Europe/Budapest)"}]},
 "apiError":"usage_limit_reached",
 "apiErrorParams":{"rate_limit_info":{"status":"rejected","resetsAt":1795036800,"rateLimitType":"five_hour","overageStatus":"rejected","isUsingOverage":false}},
 "quotaLimits":{"status":"rejected","resetsAt":1795036800,"rateLimitType":"five_hour","overageStatus":"rejected","isUsingOverage":false},
 "error":"rate_limit","isApiErrorMessage":true,"apiErrorStatus":429,"apiErrorType":"rate_limit_error",
 "entrypoint":"claude-vscode","version":"2.1.326"}
```

- `resetsAt` is in Unix seconds (1795036800 is 2026-11-18 21:20 UTC, 22:20 in Budapest).
- The `StopFailure` hook fires too; the app routes it like `Stop` (core `hook-contract.ts`). Its
  payload was not logged.
- **The weekly limit**, read afterwards from older transcripts of the same machine (2026-09-16,
  Claude Code 2.1.268, not provoked on purpose): `rateLimitType: "seven_day"`, the text "You've hit
  your weekly limit · resets …". These records carry `quotaLimits` but no `apiError` and no
  `apiErrorParams`; a 5-hour record of the same version has the same shape. The weekly record of a
  current version was not seen.
- Records with the same `error: "rate_limit"` from 2.1.224 have no `quotaLimits` at all. The app
  does not recognise them.
- In every transcript seen, the next message record after the limit is a `user` record, when the
  user writes again (`queue-operation` and `attachment` records can come between).
- Other synthetic error records (`error: "server_error"`, `"authentication_failed"`) have
  `isApiErrorMessage: true` too, without `quotaLimits`.

The app reads it in core `usage-limit.ts` `usageLimitOf` (the field names) and `transcript.ts`
`readActivityFromLines` (`SessionActivity.usageLimit`, cleared by a later `user` record or a
non-error `assistant` record). The limit record's text does not become the row's text; the text of
the other error records still does.

**The other error records** (added 2026-12-27; measured read-only in the owner's transcripts,
2.1.274 to 2.1.358). They end the turn too, and `StopFailure` gave such a session the green ✓ when
the owner's internet went down. Seen: `error: "server_error"` with `apiError: "connection_failed"`
and no status ("Can't reach the API server …", "Connection lost mid-response …", "Connection refused
…"), `server_error` with `apiErrorStatus: 529` ("Overloaded"), and `authentication_failed`, with or
without a 403. The app does not tell them apart: an error record that is no usage limit sets
`SessionActivity.apiError`, cleared as `usageLimit` is. The desktop's `turnFailed`
(`shared/session-finished.ts`) then shows the finish as ⚠ instead of ✓, and the tray lemon instead of
green, because the turn has to be sent again; seeing and clearing it work as for any finish.

#### The model and the effort (measured 2026-12-01, Claude Code 2.1.259 to 2.1.332)

Every `assistant` record of a transcript names the model that wrote it in `message.model`
(`claude-opus-5-5`, `claude-opus-5`, `claude-fable-5-2`; in subagent files also
`claude-sonnet-5-5` and `claude-haiku-4-5-20251001`) and its thinking level in a top-level `effort`
(`medium`, `high` and `xhigh` seen). Read only, keys and these values only, on the owner's 40 most
recently written main transcripts (67 781 `assistant` records) and 95 subagent files (3 431):

- Every non-synthetic record had a string `effort`. The 56 synthetic records
  (`message.model: "<synthetic>"`) had none.
- `perTurnEffort` is missing or `null` on some records up to 2.1.291, and equalled `effort` wherever
  both were set. `requestedModel` is on every record from 2.1.296 on and on none up to 2.1.294, and
  may carry a `[1m]` suffix (`claude-opus-5-5[1m]`) where `message.model` does not; apart from that
  suffix it equalled `message.model`. So the app reads `message.model` and `effort`: present on every
  version seen, and `message.model` is the model that answered.
- No record of a main transcript had `isSidechain: true`; every record of a subagent file had it.
  The subagents' models differ from the main agent's (Sonnet and Haiku among them), so the main
  agent's model is read from the main transcript only, and a side chain record is skipped there too.

The app reads them in core `agent-settings.ts` `agentSettingsOf` (the field names, the synthetic
model) and `transcript.ts` `readActivityFromLines` (`SessionActivity.model` and `effort`, both from
the latest such record of the tail). The overlay shows them after the source label, the model by a
short name from its id (desktop `renderer/agent-label.ts` `shortModelName`).

#### Cross-session messages (measured 2026-11-19, Claude Code 2.1.325)

One session can prompt another with Claude Code's `SendMessage` tool. The owner talks to one
orchestrator session, which hands work over to others this way, and its own turn ends right after
the send. Measured on the owner's transcripts of the last 7 days with
`node scripts/measure/cross-session.mjs 7`:

- 14 sessions sent or got messages; 486 of 500 `SendMessage` calls were linked to their arrival.
- One hub talked to 6 sessions, but the others talked to each other too: a mesh, not a tree.
- 472 of the 486 messages got a message back from the recipient (p50 5.4 min, p90 47.8 min).
- In 382 of the 486, the sender's turn had ended while the recipient still worked on the message
  (p50 1.7 min, p90 11.7 min): the sender's row showed a finished ✓ meanwhile. The hub had up to 6
  recipients working at once.
- The `hop-chain` attribute is no task id (114 chains, median 2 messages, some lasting days; counted
  separately, the script does not count chains).

A rerun a few hours later, with the 7-day window moved on, gave 490 of 504 linked, 386 finished
senders and 475 replies, and the same times within 0.1 min.

The records, read from 611 arrivals in 25 transcripts (2026-10-18 to 2026-11-19, Claude Code
2.1.301 to 2.1.328, most of them 2.1.325); invented values:

- **The sender's pipe.** The registry (§3.1) has `messagingSocketPath`, for example the JSON string
  `"\\\\.\\pipe\\LOCAL\\cc-msg-0a1b2c3d4e5f60718293a4b5c6d7e8f9"`.
- **The arrival.** In the recipient's transcript a message arrives as
  `{"type":"queue-operation","operation":"enqueue","content":"<cross-session-message from=\"uds:\\\\.\\pipe\\LOCAL\\cc-msg-…\" hop-chain=\"…\" from-name=\"Orchestrator\" from-mode=\"prompting\">\n…"}`,
  `hop-chain` optional. `from` is `uds:` and the sender's `messagingSocketPath`, character for
  character: of the 734 `from` values in `enqueue` and `remove` records, 576 matched a pipe in that
  day's registry, the others no current entry.
- **The delivery.** Every arrival was taken up in one of two ways:
  - mostly when the recipient was idle (488): a `queue-operation` `dequeue`, then a `user` record
    with `isMeta: true` and `origin: {"kind":"peer","from":"uds:…","msg_id":…,"name":"Orchestrator","fromMode":"prompting","body":…}`.
    It starts a turn.
  - mostly when the recipient was busy (123): an `attachment` of type `queued_command` with the
    same `origin`, and a `queue-operation` `remove` with `reason: "absorbed_mid_turn"`. The message
    joins the running turn. A message that arrives during a turn that then ends without absorbing
    it is dequeued right after that turn's end and starts the next one.
- **The end of the turn that handles it.** The app knows a turn's end from the `Stop` hook
  (`SessionView.stoppedAt`); in the transcript it is an `assistant` record with
  `message.stop_reason: "end_turn"`, or a synthetic one (`message.model: "<synthetic>"`, an API error
  or the usage limit, §"The usage limit record"). Every delivery was followed by one. A turn the user
  interrupts ends without either (2 of 611 deliveries).
- **Not a cross-session message.** A `peer` origin whose `from` has no `uds:` prefix (a 17-hex id,
  with `senderTaskId` and `handback`) is a subagent handing its result back inside the same
  session.
- **The transcript tail is not enough.** Between a delivery and the end of its turn the transcript
  grew by 53 KB at the median, 748 KB at p90, 4.7 MB at p99 and 9.0 MB at most; 138 of the 611
  outgrew the 256 KB tail the activity is read from.

The app reads it in core `cross-session.ts` (the record format, `createPromptTracker`) and
`transcript.ts` (`readActivityFromLines`, `SessionActivity.promptedBy`): a sender is pending from
its arrival until the end of the turn that handles it, one entry per sender, its pipe without
`uds:`. When the tail holds no turn end, `readTranscriptActivity` reads back to the last one, at
most `PROMPT_LOOKBACK_BYTES` (16 MB), and keeps only the lines that may be one of these records.
Replayed against a fold of each whole transcript at 654 sampled points (429 of them with a pending
sender), it agreed at every point; the tail alone missed the sender at 185 of the 429. The lookback
of the full 16 MB took 19 ms.

The desktop app links the sessions with it (`shared/prompt-links.ts`): a session whose turn has
ended **waits on** the other live sessions whose `promptedBy` names its `messagingSocketPath` and
that work or wait (`shared/session-finished.ts` `waitsOn`). While it waits on any it is not
finished: the list shows ◌ and "Vár: …" instead of the ✓, the tray counts it as working, and the
"végzett" toast comes only when the last recipient is idle, once per `stoppedAt`. The check is one
step deep. A recipient that finished and waits on others is idle, and its own turn that handled the
message has ended, so its `promptedBy` no longer names the sender anyway. The rule therefore cannot
loop in a mesh. A turn the user interrupts (see above) leaves its senders pending until the next turn
end, but the recipient is idle then, so nobody waits on it; only its next turn's row note names
them.

#### The buried answer (measured 2026-12-27, Claude Code 2.1.358)

A session answers the user, then a message of another session starts its next turn. The `stoppedAt`
goes, the row turns ◐, and nothing tells that an unread answer lies above. Asked by the owner,
2026-12-27: such a session should show that it had finished, and what it wrote.

Measured on the owner's transcripts of 10 days (29 files, read only), 423 times a turn of a
cross-session message followed an answer to the user. In 272 of them the sender was a session this one
had itself messaged (`SendMessage`, `input.to`) while it worked on the user's prompt: an orchestrator
getting its reply, whose answer only said "handed over". Marking those would make every orchestrator
green all day. So core `buried-answer.ts` takes such a reply as the user's work going on, and only
another sender's message buries the answer. That left about 170 answers in 10 days, all but 3
followed by the user's next prompt since. The price: a session that reported to its orchestrator on its
own and gets a reply from it is not marked, since the transcript of the two cases looks the same.

The median own turn was 164 KB and p90 1.4 MB, so the 256 KB tail does not reach back to the prompt.
The answer is therefore read by the reader of the background tasks, which goes back to the process's
start once and then reads only the appended lines (`process-records.ts`). With it a scan of 15
sessions cost 14 ms and 39 ms of CPU, and the first one 1.8 s in all (`scripts/measure/scan-cost.mjs`).

Whether the user has read it is the desktop's (`shared/session-finished.ts` `unreadAnswerAt`): the
seen finishes' map holds one time per session, and an answer is unread while that is older. So the
rule needs no file of its own, and an unread answer survives a restart by being read again. A
resumed session starts with none: only an answer of the current process counts.

#### The conversation (measured 2026-11-19, Claude Code 2.1.325)

The peek (Space on a row) shows a session's recent conversation, read only. Measured on the owner's
transcripts of the last 7 days (44 files, 271 978 lines, Claude Code 2.1.215 to 2.1.328, the most
common 2.1.325), counts only:

- **The user's prompt** is a `user` record with `origin: {"kind":"human"}` and no `isMeta` (2 705),
  its `message.content` a string or an array of `text` and `image` blocks. 144 text blocks are only
  the IDE's or the browser's context (`<ide_opened_file>`, `<ide_selection>`,
  `<browser_instruction>`), each beside other blocks of the same prompt. No prompt held a
  `<system-reminder>`.
- **A prompt typed while the session works** joins the running turn as an `attachment` of type
  `queued_command` with the same `origin` and the text in `prompt` (170). Only 3 of them had a
  `user` record with the same text, so it is no copy.
- **A slash command** is a `user` record without an `origin`, a string
  `<command-name>/name</command-name><command-message>…</command-message><command-args>…</command-args>`
  (59). Its caveat (`isMeta`, `<local-command-caveat>`, 59) and its output
  (`<local-command-stdout>`, 57) come as records of their own.
- **The answer** is an `assistant` record's `text` blocks; its `tool_use` blocks are the tool
  calls, its `thinking` blocks the reasoning (21 516 of them).
- **An incoming message** (§"Cross-session messages") carries its text in `origin.body`. The
  record's own content holds the body too, but inside Claude Code's preamble and the
  `<cross-session-message>` tag (483 `user` records and 122 `queued_command` attachments checked).
- **The rest is noise for the peek:** tool results (`user` records with `toolUseResult`, 32 345),
  the other `isMeta` records, the compacted summary (`isCompactSummary`, 108), the background tasks'
  notices (`origin.kind: "task-notification"`, 863 `user` records), the other attachment types, and
  the record types `system`, `api-request`, `api-request-blob`, the title records and more.
- **Size.** Of the 16 transcripts with at least 20 turns (a turn starts at a prompt, a slash
  command or an incoming message), the last 20 took 6.6 MB at the median, 10.7 MB at p90 and
  24.9 MB at most; the largest transcript was 244 MB. Tool results and the API request records are
  most of it. Every `user` and `assistant` line had `"type":"user"` or `"type":"assistant"` as raw
  text (32 911 and 57 594 lines in the 10 largest files), so a line pre-filter on these substrings
  loses none.

The app reads it in core `conversation.ts` (the records, `conversationFromLines`: the last
`CONVERSATION_TURNS`, 20, turns, each text cut at `CONVERSATION_ENTRY_MAX`, 20 000 characters) and
`transcript.ts` `readTranscriptConversation` (read back from the end until those turns start, at
most 16 MB, keeping only the lines `mayBeConversation` passes). Over all 44 transcripts the read
took 9 ms at the median and 65 ms at most (two runs, `node` on the built core, the owner's
machine); 2 of them reached the 16 MB limit before 20 turns. The desktop app reads it in the main
process, for a session the daemon lists, and keeps the last reply while the transcript's size and
last write stay the same (`main/conversation-reader.ts`), so the peek's poll every second reads
the file only when it changed.

#### A resumed subagent (measured 2026-12-03, Claude Code 2.1.332)

The subagent files are `<sessionId>/subagents/agent-<id>.jsonl` (its transcript) and
`agent-<id>.meta.json` (type, description, and `finished: true` once it finished; core
`subagent.ts`). The daemon lists a session's subagents by the transcript's last write within
`SUBAGENT_STALE_MS` (5 min), reads their meta, and drops the finished ones
(`scanner.ts` `readSubagents`). Before the fix below, a listed subagent made the session working
only while its transcript tail had a `tool_use` without its `tool_result` (`session-store.ts`
`views`).

The owner saw a VS Code session's row grey (idle) while its background subagent worked. Its
transcript, read for record types and times only: the subagent ran from 21:11Z and at 21:21:02Z
called `SubagentHandback` (the `tool_result` carries `toolEndsTurn`). 32 minutes later, at
21:53:25Z, a `user` record with `origin.kind: "coordinator"` arrived (the main agent continued
it), and it worked until 22:02:36Z, handed back again, was continued again at 22:07:54Z and handed
back at 22:08:56Z. Its meta now says `finished: true`, written 10 ms after the transcript's last
write. The registry said `idle` for the session: the main agent's turn had ended.

Over all 639 subagents on the owner's machine whose meta says `finished: true`, the transcript's
last write minus the meta's was between -491 ms and +177 ms (median +65 ms): at a finish the two
are written together. For the 561 without `finished` the transcript was always newer (at least
1.1 s). Measured read only, with a throwaway script that is not in the repo: the write times of
every `agent-*.jsonl` under `~/.claude/projects` and of its meta, and the meta's `finished`.

The cause in the code: at 21:54Z the transcript was fresh, so the listing picked the subagent,
but its meta still said `finished: true` from 21:21Z, so the reader dropped it as finished. Not
measured: whether Claude Code rewrites the meta at the resume (the evidence is gone); if it kept
`finished: true` in a rewrite, the fix below sees the resume at the transcript's next write.

The fix (core `subagent.ts` `subagentFinished`, read in `scanner.ts` `readSubagents`): a meta that
says `finished: true` counts only when the transcript was not written more than
`SUBAGENT_RESUME_TOLERANCE_MS` (5 s, far above the 177 ms measured) after the meta. A newer
transcript means the subagent was resumed, and it counts as running, under the same stale window
as any unfinished subagent. The selection already goes by the transcript's write, not the meta's,
so a meta older than the stale window does not hide it.

That alone was not enough: a listed subagent made the row working only while a tool ran, and at
21:54Z the subagent was waiting on the model (an `api-request` record at 21:53:26Z, the next
`assistant` record at 21:55:18Z). Replaying its records after the two resumes (21:53:25Z to
22:02:36Z and 22:07:54Z to 22:08:56Z, 612.6 s in all), a tool was open for 47.5 s of it (8 %): the
rest was model calls. The main agent's thinking shows as working through the registry's `busy`; a
background subagent's does not, since the registry tracks only the main agent.

So a listed subagent now also makes the session working while its turn is open (core `subagent.ts`
`subagentTurnOpen`, computed from the same transcript tail in `scanner.ts` `readSubagents` as
`SubagentReading.turnOpen`, which the daemon keeps out of the UI's `SubagentView`; `subagentWorking`
in `session-store.ts`, for the status in `views` and for clearing the main turn's ✓ in
`applySnapshot`): the last `user` or `assistant` record of the tail does not end the
turn. A `user` record (a prompt, the main agent's message, a `tool_result`) means it waits on the
model; an `assistant` record means the model is answering, unless it ends the turn
(`stop_reason: "end_turn"` or a synthetic record, `cross-session.ts` `isTurnEnd`). Three records
end it: such an `assistant` record, the hand-back's `tool_result` (`toolEndsTurn: true`), and the
interruption (`[Request interrupted by user`, which has no field of its own). By the same replay
the row shows working for all 612.6 s after the resumes, and idle between a hand-back and the next
resume (318.2 s): the hand-back's `tool_result` ends the turn, whatever the meta said then.

The last `user` or `assistant` record of every subagent transcript on the machine (1 201), by its
meta: of the 640 finished ones (one more than above, a later run), 511 end with the hand-back's `tool_result` (`toolEndsTurn`), 128 with an
`end_turn` text, 1 with a text without a `stop_reason`. Of the unfinished ones (older versions, a
crash, a stop), 452 end with `end_turn`, 3 with a synthetic record, 6 with the interruption, 78 with
a text without a `stop_reason` (all from Claude Code 2.1.296 or older), 12 with a `tool_result`
(10 of them an error, up to 2.1.322) and 10 with an assistant `tool_use` or thinking block. Measured
read only, with a throwaway script that is not in the repo: record types, keys and stop reasons,
never their text.

The cost: a subagent that stops without ending its turn (a crash or a kill after a `tool_result`, an
older version's final text without a `stop_reason`) shows as working until the stale window ends,
5 minutes after its last write, and not before; with a running tool it already did. The same 5
minutes that keep a long Bash run visible. The tail is `SUBAGENT_TAIL_BYTES` (64 KB), and its cut
first line is dropped (`transcript.ts` `tailLines`). A tail with no whole `user` or `assistant`
record counts as closed: after a `tool_result` longer than 64 KB (161 of the 56 058 `user` records
of the subagent transcripts, the longest 976 KB) the row is grey while the model answers, until
its next record. Between two of its tools the row's text is the subagent's name without a tool
(renderer `format.ts` `summarize`): a `tool_result` clears the tool (`transcript.ts`
`readActivityFromLines`), so no stale tool shows.

#### Background tasks (measured 2026-12-09, Claude Code 2.1.215 to 2.4.0)

A session can end its turn and still run a background Bash or PowerShell command or an async
subagent. The app shows them as a tag on the row, a details view with the latest output, and a stop
for Bash tasks. The design is `docs/superpowers/specs/2026-12-09-background-tasks-design.md`; this
is the measured part and what was built. Read only, on the owner's machine: 171 main transcripts and
1 286 subagent files under `~/.claude/projects` (records from 2026-07-21 to 2026-12-09), the registry
files, the output files under `%TEMP%\claude`, and one process snapshot. The scripts are not in the
repo; they print counts, key names and redacted shapes, never content.

**The records.**

- *A start.* A `Bash` or `PowerShell` `tool_use` (`input.command`, optionally `run_in_background`),
  whose `tool_result` comes in a `user` record with a top-level `toolUseResult.backgroundTaskId` (a
  9-character id) and for some versions `backgroundOutputPath`. Of 828 such results 663 belonged to a
  `tool_use` with `run_in_background: true`; the other 165 were foreground calls Claude Code moved to
  the background (161 after their timeout, 2 by the user, 2 to deliver a message). So the start is
  the result's `backgroundTaskId`, never the `tool_use` flag. Counted again in the fix round
  (2026-12-09 13:26 Budapest, 174 transcripts): 836 starts, 669 with `run_in_background: true` and no
  move field, the other 167 without it and with `timedOutAfterMs` (163), `backgroundedByUser: true`
  (2) or `backgroundedToDeliverMessage: true` (2). Such a task is flagged `moved`: its result record,
  and so its `startedAt`, is written at the move (at least 120 s after its `tool_use` for the timed
  out ones), so its `fut:` time counts from the move and its process cannot be matched (see
  "Stopping a Bash task"). An async subagent: a `toolUseResult`
  with `isAsync: true`, `agentId`, `description` (1 043 records, 996 agents). The record field names and
  markers are core `background-tasks.ts`.
- *An end.* `<task-notification><task-id>…</task-id>…<status>…</status>…</task-notification>`, in
  up to three records per task: a `queue-operation` `enqueue`, then a `user` record (an idle
  session: the notice starts a turn) or a `queued_command` attachment (a working one), both with
  `origin.kind: "task-notification"`. An `enqueue` ends a task only when its text starts with the
  tag (after any leading whitespace): all 2 440 `enqueue` records holding the tag did (fix round,
  174 transcripts), and a prompt the user queued could quote a notice. The same origin also marks a
  Stop hook's wake (§3.9) and Monitor events, so a notice ends a task only with a known `<task-id>` and a `<status>`. Statuses
  seen: `completed` 1 848, `failed` 97, `stopped` 45, `killed` 3. `TaskStop` (222 calls) ends a task
  with `toolUseResult.task_id` and a `Successfully stopped task` message and **no notice at all**
  (200 of 200 Bash and 10 of 10 PowerShell tasks stopped so had none afterwards).
- *How the tasks ended* (per distinct id, each transcript folded whole through the real
  `createTaskTracker(0)`, every end record read; fix round, 2026-12-09 13:34 Budapest, 174
  transcripts): Bash 711 started, 508 by notice, 200 by `TaskStop`, 3 with no end record; PowerShell
  112, 101, 10, 1; async subagent 1 015, 1 013, 1, 1. Run time of the ones a notice ended: Bash p50
  262 s, p90 1 689 s; PowerShell p50 651 s, p90 9 008 s; subagents p50 455 s, p90 4 240 s. (The
  first count, 40, 5 and 23 with no end record, came from a script that did not read the
  `queue-operation` records, which alone end some tasks.)
- *Why the app cannot tell a server from awaited work.* A notice wakes an idle session whatever the
  task was (815 notices came as a `user` record, each starting a turn), and the start records of a dev
  server and of a build the agent waits for have the same shape. So the tag does not try; the
  details view is for the owner to decide.

**The session's process bounds the count.** A task of an earlier process of the same session (a
reopened VS Code window resumes the session in a new process) may have no end record. The first
count, at the snapshot of 11 registry sessions with a live `claude.exe`, named 48 such tasks; it did
not read the `queue-operation` records, and a whole fold through the tracker leaves far fewer (fix
round, 2026-12-09 13:34 Budapest: over the 13 registry records then, 1 task with no end record that
started before its session's current process, 1 after it). None of the 48 had a process left, and
the output files of all but one were gone. Claude Code's own note on a resume says such a task "may have been stopped (via the UI, Monitor timeout, or agent teardown),
or it may have been running when the previous Claude Code process exited". The registry's
`startedAt` came 0.4 s to 4.5 s after the process's creation time (11 of 11), so **a task counts only
when its start record is stamped at or after `startedAt`**. Whether Claude Code kills its tasks when
the process ends is not measured directly; the absence of any survivor is the evidence, and the live
test measures it.

**The tail is not enough.** The activity reads the last 256 KB (`TAIL_BYTES`). Between a start and its
notice the transcript grew by Bash p50 41 KB, p90 380 KB, p99 3.6 MB (74 of 496 over 256 KB), and a
dev server runs for hours. Since the current process started, the 11 live transcripts had grown by
0 to 9.3 MB (6.7 hours); a pre-filtered scan of the largest whole transcript (264 MB) took 354 ms.
So core `transcript.ts` `readProcessRecords(filePath, since)` reads back from the last complete
line in `LOOKBACK_CHUNK_BYTES` (1 MB) pieces through the existing `linesBefore`, keeping only the
lines `mayConcernProcess` passes (the tasks' and, since 2026-12-27, the buried answer's), and stops at the first piece whose first line with a timestamp is
older than `since`, or at its private `TASK_LOOKBACK_BYTES` (64 MB). A process older than that window
loses its oldest tasks from the count: fewer, never a wrong one. The stop rule assumes the
timestamps never go back, and they do (final review, 2026-12-09, 174 transcripts): 6 872 records in
59 files are more than 60 s older than an earlier record of the same file (5 575 by more than 24 h,
5 619 repeat an earlier `uuid`: re-appended copies, runs of 1.3 KB at the median, 16 MB at most). Such
a run older than `since`, inside the current process's part and across a piece boundary, would hide
every task started before it until the daemon restarts (fewer, never a wrong one). In the data it did
no harm: for all 13 registry records the reader equalled a whole-file fold, and of 1 075 runs one
(1.4 KB) was written while a task that later ended normally was alive and held a record more than
1 h older than that task's start. It folds the kept lines through `createTaskTracker(since)` (core `background-tasks.ts`), which remembers the latest
`TASK_TOOL_USES_KEPT` (256) `Bash` and `PowerShell` `tool_use` blocks for the command (a result
whose `tool_use` it does not know starts no task), and never starts again an id that started or
ended once (a subagent that a `SendMessage` continues after its notice shows as a working subagent
through the existing listing). Both readers return `undefined` when they could not read, not "no
tasks", so the daemon's cursor never goes on from a made-up offset. A command is cut at
`TASK_COMMAND_MAX` (4 000; the longest of 828 measured was 3 519, p99 1 679) and flagged.

**Where the tasks live.** Not in `SessionActivity`, which depends on the transcript's lines only
(`transcript-cache.ts` relies on that): the tasks depend on the registry's `startedAt` and need a
cursor across scans, so they travel beside the activity, as the subagents do: `scanner.ts`
`scanSessions` returns a `tasks` map, `session-store.ts` puts `SessionView.backgroundTasks` on the
view (ordered by `startedAt`, then `taskId`, present only when one runs). They change neither
`status` nor `stoppedAt`: a session with a running dev server is idle, and its ✓ stays. The
daemon's cursor is in "The transcript cache" under "Idle CPU".

**The tag** (renderer `background-tasks.ts` `taskTag`) shows on the rows whose own turn is over
(marker tone `done`, `seen`, `idle`, `limit`). Not on `waiting`, `choice`, `released`, `working` or
`waits-on`: their marker already says the session is not done, and a ● row's tags compete with its
request. An async subagent that writes keeps its session working and hides the ✓ already
(`session-store.ts` `views`), so it counts in the tag only once its transcript has been quiet for
`SUBAGENT_STALE_MS` (5 min) without a notice, which is exactly the case that looks done. The tray,
the notifier, the kept finishes and the order do not read the tasks. Monitor tasks (30 starts against
1 811 background starts; they write no output file) and background tasks started inside a subagent's
own transcript (9 in 1 286 files) are not shown.

**The output file.** `%TEMP%\claude\<project folder>\<session id>\tasks\<task id>.output` in all 1 811
measured starts. The project folder was the encoded project path in the measured set but a
16-hex-digit name in the owner's test of 2026-12-09, so nothing relies on its form; the file name is
`<task id>.output` in all 1 811 and the session folder is the transcript's session id in all but 8
PowerShell tasks. The file is not deleted when the task ends (104 of the ended Bash tasks of live
sessions still had theirs), but most files of old tasks were gone. Of the 164 Bash and PowerShell
files still there: size p50 174 B, p90 883 B, p99 4.6 KB, max 1.8 MB; no byte order mark, no NUL byte,
valid UTF-8 in all; 32 held ANSI escape sequences, 25 CRLF. A subagent's `.output` is no log (112 of
131 empty, 14 held JSONL of its side chain), so the view shows no lines for it. The path in the
result text ends at `.output` followed by `.`, whitespace or the end (a path with a space is read
whole); `backgroundOutputPath` equalled the text's path in 34 of 34 (fix round, 2026-12-09, 174
transcripts). The tracker takes `backgroundOutputPath` when present, else the last path in the text:
a moved call's text can hold the command's own output before Claude Code's sentence.

The renderer never reads a file. `main/task-output.ts` `createTaskOutputReader` takes the session and
its task from the daemon's mirror, guards the path (absolute, name exactly `<task id>.output`, parent
folder `tasks`; a path it refuses gives `no-output`, with no log line, because the view asks every
second), reads the last `TASK_OUTPUT_TAIL_BYTES` (64 KB), and shows the last `TASK_OUTPUT_LINES` (20)
lines of at most `TASK_OUTPUT_LINE_MAX` (500) characters, without ANSI sequences. It remembers the
last reply while the file's size and last write stay the same, so the poll reads only a changed file.
One addition to the design: an ended task leaves the daemon's list at once, but its last lines may
be written in the same second, so while the session is listed the reader keeps the path of a task it
read once, checks it at every poll and reads it again whenever it changed, and the renderer keeps the
last lines it showed (`keptOutput`). That path came from the mirror and passed the guard, so the
renderer still cannot name a file. A task that left the list before the view showed its output has
no kept path: the reply is `ended-unread` ("A feladat véget ért, mielőtt a kimenetét megnyitottad
volna."), not a missing file.

**Stopping a Bash task.** The measurement, read only, one process snapshot of 2026-12-09 00:25 UTC
(01:25 Budapest):

- Every Bash call, foreground or background, runs as a `bash.exe` child of the session's
  `claude.exe` (the registry `pid`): `bash.exe -c "source <snapshot> … && { eval '<command>' < /dev/null; } && { … pwd -P >| <temp>/claude-<4 hex>-cwd; }"`, and below it a second `bash.exe` with
  the same `-c` text and then the program. 14 `bash.exe` under the 11 live sessions, 13 with this
  wrapper, 1 whose command line read as empty; none was orphaned.
- The command line is a Windows command line, so the `-c` text is decoded by the `CommandLineToArgvW`
  rules, and inside `eval '…'` a single quote is written `'"'"'`. Decoded so, the text equalled the
  `tool_use` `input.command` exactly. Each of the 4 Bash tasks started after their process had exactly
  one direct child `bash.exe` of the session's `claude.exe` with its exact command, created 10 ms to
  33 ms before the task's start record, and no other process carried the command. All 4 were
  started with `run_in_background`; a call Claude Code moves to the background later was created
  when it started, long before its start record (at least 120 s for the timed out ones), so no
  creation window can match it. The app flags such a task `moved` and does not offer to stop it
  (`not-stoppable`): a limit, like the heredoc below. No identity of the task (id, output path) is
  in any command line.
- A Bash command with a heredoc is wrapped differently: measured on one call, the eval part ended
  `'; }` without `< /dev/null`. The app refuses that shape (`wrapperCommandOf`), so such a task gives
  `not-found`: safe, but a limit. The measurement is of one call.
- `Win32_Process.CreationDate` holds whole microseconds: against `GetProcessTimes` on 12 processes it
  was 0 to 9 FILETIME units (100 ns) lower, so the check uses `CIM_CREATION_SLACK` (10) and exact
  equality would refuse every stop.
- What an outside stop does to the session, measured once by the owner (2026-12-09, the test
  project): `Stop-Process` ended the `node.exe` of a background `setInterval`. Claude Code wrote a
  notice with `<status>failed</status>` (`failed with exit code 127`) and appended `[exited with code
  127]` to the output file. The idle session woke for one turn, read the output, could not explain the
  exit, and did not start the command again. One sample; step 127 of `docs/live-test.md` (the stop
  of the "tick" task) measures it through the app. A `TaskStop` from inside gives no notice, and Claude Code's own memory reaper gives `killed` with a note
  telling the agent not to restart it.

The verdict: the process can be identified reliably enough, with guards that can only refuse (a
changed wrapper, a second identical command or an unreadable command line makes the app say "not
found" instead of stopping a wrong process). The sample is small: 4 running tasks, all in VS Code
sessions; terminal sessions and PowerShell tasks were not running at the snapshot. Hence only Bash
tasks are stoppable. Built in `main/task-stop.ts` `stopBackgroundTask`, after the owner's
confirmation in the view and never otherwise:

1. The session with a `pid` in the mirror, the task in its `backgroundTasks`, kind `bash`, not
   `moved`, command not cut and not blank.
2. One `Get-CimInstance Win32_Process -Filter "ParentProcessId=<pid>"` through an asynchronous
   `execFile` of `powershell.exe -EncodedCommand` (a timeout, never a synchronous child process),
   projected to `ProcessId`, `ParentProcessId`, `Name`, `CommandLine` and the creation time as a
   FILETIME string (a JSON number would lose digits); the JSON is read field by field, and anything
   malformed refuses (`query-failed`).
3. The candidates: `Name` exactly `bash.exe`, the decoded eval text equal to the task's command, and a
   creation within `TASK_ROOT_WINDOW_MS` (2 s) of its `startedAt`. Exactly one (`not-found`,
   `ambiguous`).
4. `process-probe.ts` `stopProcessTree`: one native Toolhelp32 snapshot and the clock right after
   it, the root and its descendants by parent pid, a child kept only when created after its parent
   (a reused pid fails this) and not after the snapshot (a listed child that exited and whose pid a
   new process took before its creation time was read fails this), the whole tree stopped
   top-down in the walk's breadth-first order (every process before any of its children, so no
   process already stopped can start a new one), each through one handle
   (`OpenProcess` with `PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION`, `GetProcessTimes`
   against the recorded creation time, then `TerminateProcess` with exit code 1). A root whose creation no longer matches
   stops nothing (`changed`); a tree that holds this app's own pid stops nothing (`not-stoppable`:
   a repository build started from a task would kill the app mid-stop); a root that could not be
   stopped is `stop-failed`. Limits it does not report: when the root cannot be stopped, the
   descendants are stopped anyway, though the reply is `stop-failed`; a descendant whose parent
   exited before the snapshot is not reachable by parent pid and survives, and a child that a
   member starts after the snapshot but before its own stop is no member and survives, while the
   reply says stopped.

The refusal codes are `TASK_STOP_REFUSALS` in `shared/overlay-channels.ts`; `stop-failed` is the
renderer's answer to a malformed reply too, so a malformed reply never reads as "stopped". The log
line is `[tasks] stopped task <id> of session <id>: root pid <pid> created <ISO time>, <n> processes,
command <first word>`: the command's first word only, since a command may hold a secret (the
owner's decision): leading `NAME=value` assignments are skipped with their quoted values whole, and a
first word that is not plainly a program name or path (`[A-Za-z0-9._\\/:-]` only, no `://`) is
logged as `(hidden)`. Not measured: the koffi `TerminateProcess` binding and `terminateIfCreated`
against a real process (no agent starts or stops one); step 127 of `docs/live-test.md` is the first
run.

### 3.4 Hooks: measured in the VS Code extension

The original text worked from the documentation. What follows is the **measured** behaviour
(`entrypoint: claude-vscode`, from a raw payload log, during the monitor milestone's acceptance
test and the permission spike).

- **`PermissionRequest`**: runs both as an HTTP hook and as a command hook, in every measured case:
  Bash, PowerShell, Write, Edit, WebFetch, an MCP tool, **AskUserQuestion**, **ExitPlanMode**.
  Input: `session_id`, `transcript_path`, `cwd`, `prompt_id`, `permission_mode`, `effort`,
  `tool_name`, `tool_input`, `permission_suggestions`, for MCP `mcp_server` (`name`, `source`),
  **for a subagent `agent_id` and `agent_type`**. There is no `tool_use_id` in it.
  Output (the original spec was wrong here), the `decision` object:
  ```json
  {"hookSpecificOutput": {"hookEventName": "PermissionRequest",
     "decision": {"behavior": "allow",
                  "updatedInput": {…},
                  "updatedPermissions": [{"type": "addRules", "rules": […],
                                          "behavior": "allow", "destination": "…"}]}}}
  ```
  Deny: `{"behavior": "deny", "message": "…"}`; the model receives the `message`.
  An empty 200 = no decision.
- **The native prompt does not wait for the hook.** It appears in the VS Code panel at once, while
  the hook is held too; the phone (Remote Control) gets it as well. **The first decision wins**: a
  click in VS Code, the phone, or the hook's `allow`/`deny`. In the last case the panel's prompt
  disappears and the tool runs in the same second. After the hook is released (an empty 200) the
  prompt stays and can be answered without a time limit (measured 2.5 minutes later).
- **On a native allow Claude Code does not close the held HTTP request**, so the daemon cannot
  learn from the connection that it is decided. The signal is `PostToolUse` (with the same
  `tool_use_id`), or `PostToolUseFailure` if the started tool ended with an error. If the turn
  ends in the meantime, the session's `Stop` / `SessionEnd`, for a subagent the `SubagentStop`,
  closes the row (§7 `DecisionBroker`).
- **The registry shows a native allow at once** (measured 2026-12-27, Claude Code 2.1.358, VS Code,
  `scripts/measure/registry-status.mjs`). `status` turned `waiting` when the prompt opened and `busy`
  at the Yes, 42 s before the allowed command and its turn ended; the same after an allow from the
  app. Two Bash calls sent in parallel asked one after the other, the second when the first had
  run. So a command that runs for a minute no longer keeps its answered row: after a scan
  `DecisionBroker.answeredElsewhere` closes the request once the registry has shown `busy` since after
  it, for `BUSY_SETTLE_MS`. Only the main agent's request, and only when it is the session's only one:
  how the registry behaves with several open prompts, or a subagent's, is not measured, and those
  still wait for their `PostToolUse`. The row goes within about 4 s (one poll and the settle time).
- **A native No or Esc in VS Code** (measured, 2026-10-25): **no hook arrives at all**, no `Stop`,
  no `PostToolUse`, no `Notification`. Instead Claude Code **aborts the held `PermissionRequest`
  connection**. The broker closes the row on the abort, and if the session has no other pending
  request, the daemon clears the waiting state caused by `Notification` in the same change
  (`DecisionBroker` `DecisionChange.abortedSessionId`, `SessionStore` `applyPending`). For a native
  answer within about 6 s no `Notification` arrives either.
- **`PostToolUseFailure` and `StopFailure`** (per the hook documentation, 2026-10-25; the fixtures
  were made from the documentation, they were not recorded live). The first one goes to a tool that
  started but ended with an error, instead of `PostToolUse`; the second one to a turn that ends with
  an API error (rate limit, overloaded), instead of `Stop`. Both go to the route of their
  successful pair (`hook-contract.ts` `HOOK_CONTRACT`).
- **`Notification`**: a `permission_prompt` comes only if the prompt has been pending for **about
  6 s**; requests answered quickly do not signal. The text is in the **`message`** field ("Claude
  needs your permission to use Bash"), not in `notification_text`. There is no `agent_id` in it: a
  subagent's request arrives with the parent's `session_id`.
- **`Stop`**: reliable, and brings `last_assistant_message` too. **`SessionEnd`**: arrives.
- **`SessionStart`**: **never arrives as an HTTP hook, only as a command hook.**
- **`PreToolUse` / `PostToolUse` / `SubagentStart` / `SubagentStop`**: arrive over HTTP.
- **Headless runs** (measured 2026-11-15, Claude Code 2.1.325): `claude -p` with a command that needs
  permission wrote a registry record with `entrypoint: "sdk-cli"` and `kind: "interactive"`, so
  `kind` does not tell a headless run apart; the record also had a derived `name`. While its
  `PermissionRequest` was pending, `status` was `busy`, not `waiting`. The request reached the
  app and showed as a normal waiting row, indistinguishable from a VS Code session's (the VS Code
  session in the same folder: `entrypoint: "claude-vscode"`, `kind: "interactive"`). The SDK
  runs (`sdk-ts`, `sdk-py`) were not measured. The app labels a request from the `entrypoint`
  (`shared/request-source.ts`) and does not read `kind`.
- **Subagent transcripts** are in a separate file: `<session>/subagents/agent-<id>.jsonl`
  (`isSidechain: true`, `agentId`, with the **parent's** `sessionId`); they are not in the main
  transcript.

HTTP hook configuration (unchanged):

```json
{"type": "http", "url": "http://127.0.0.1:<port>/hooks/permission-request",
 "timeout": 600, "headers": {"Authorization": "Bearer $CLAUDESWITCHER_TOKEN"},
 "allowedEnvVars": ["CLAUDESWITCHER_TOKEN"]}
```

The default timeout is 600 s. Since the native prompt stays after the timeout too, the timeout
limits only how long the app can decide, not how long the user can.

#### An MCP server's request (measured 2026-12-28, Claude Code 2.1.357 and 2.1.358, VS Code)

An MCP server can ask the user for something in the middle of a tool call (an elicitation). Claude
Code runs an `Elicitation` hook for it before its own card, also as an HTTP hook, in VS Code and
headless.

- **The input**, besides the common fields: `mcp_server_name`, `message`, `mode`, and for
  `mode: "url"` the `url` and the `elicitation_id`; for `mode: "form"` a `requested_schema`.
- **While the hook is held, VS Code shows no card**, only its blinking dot, and the registry stays
  `busy`. This is unlike the `PermissionRequest`, whose prompt is there all the time. On an empty 200
  the card appears and the registry turns `waiting` (`waitingFor: "input needed"`) within about 30 ms.
- **The answer** `{"hookSpecificOutput": {"hookEventName": "Elicitation", "action": "accept"}}`
  gives the server `{"action": "accept"}`, the same as the card's "I'm done, continue".
- Stop or Esc while the hook is held closes its connection at once, and the server gets `cancel`.
- The hook could fill in a form too (`content`), but Claude Code does not check that content against
  the schema: a too short text and a missing required field went through.

So the app holds both, with a way to hand them over (§5, "An MCP server's link" and "An MCP server's
form"), and checks a form's content itself.

### 3.5 Limits: `/usage` and the statusLine of terminal sessions

> **History.** The first limit display (the monitor milestone) installed a statusLine into the
> global `~/.claude/settings.json` that ran a Node script of the repo by an absolute path. The VS
> Code extension does not run the statusLine (measured, below), so on the main platform it never
> got data, and it was removed on 2026-10-27 (`ca9f528`). Issue #30 brought it back for terminal
> sessions, which do run it, as an opt-in: a checkbox of the setup window, a curl command instead
> of a script, and a stale state for when no terminal session reports. Install and uninstall still
> recognise and remove the old statusLine marked with `--claudeswitcher` and
> `env.CLAUDESWITCHER_PORT` (`claude-integration.ts`).

Two sources give the plan's usage: the statusLine command's stdin JSON, and since 2026-12-27 the
app's own question, `claude -p "/usage"` (below). The statusLine's JSON, as documented:

```json
"rate_limits": {
  "five_hour":   {"used_percentage": 23.5, "resets_at": 1738425600},
  "seven_day":   {"used_percentage": 41.2, "resets_at": 1738857600},
  "spend_limit": {"used_percentage": 62.8, "resets_at": 1740787200}}
```

Only for Claude.ai Pro/Max subscribers, and only after the session's first API response. It is
account-level data, so a single running session is enough as a source. Each window disappears as
soon as its `resets_at` has passed.

**The cost:** with a custom statusLine Claude Code hides the footer's key hints (`esc to interrupt`,
`? for shortcuts`), so the statusLine has to show something useful too, not just post silently.

**Measured (monitor milestone acceptance test): the VS Code extension does not run the statusLine
command.** A `claude-vscode` session received the installed `env` variables, yet not a single
report arrived; the script, called directly, reached the daemon without an error. There is no
other local source (`~/.claude` and the transcripts of six projects were searched). So without a
terminal session the usage has to be asked for.

#### The plan usage from `claude -p "/usage"` (measured 2026-12-27, Claude Code 2.1.358)

`/usage` runs headless. With `--output-format json --no-session-persistence --setting-sources ""`,
with and without `--strict-mcp-config`, every run answered:

- **The cost.** `total_cost_usd` 0 and `num_turns` 0, in 3.5 to 5 s; one run used 4.7 s of processor
  time. With the standard input left open it first waits 3 s for it.
- **The answer** is text in the JSON's `result` (with `is_error`, `local_command: "usage"`), one line
  per window, then a part about what used the plan. With invented numbers:
  `Current session: 12% used · resets Dec 27, 3:10am (Europe/Budapest)`,
  `Current week (all models): 34% used · resets Dec 31, 7am (Europe/Budapest)`, and a third line for
  one model's own weekly window. The reset has no year, and no minutes when they are 0.
- **More parts without `DISABLE_TELEMETRY`.** A session's own shell had `DISABLE_TELEMETRY=1`. Without
  it the lines carry the time gone too: `12% used · 1h 38m of 5h · resets …`, and
  `34% used · day 3 of 7 · resets …` for the week. The app runs without it, so up to v0.42.1 it read
  no answer. The reader skips such parts. Measure the text without the variable (`env -u
  DISABLE_TELEMETRY`), and from Git Bash with `MSYS_NO_PATHCONV=1`: otherwise `/usage` turns into a
  path and goes to the model as a paid question.
- **The traces.** While it runs it has a registry file `~/.claude/sessions/<pid>.json` under the pid of
  the started process, like a session's (`kind` `interactive`); it is gone after the end, and no
  project folder is left behind.

Not measured: the text at or above 100 %, before the first use of a window, and what an offline run
answers.

**How the app uses it.** Core `usage-command.ts` has the arguments and reads the text
(`planUsageOfCommand`); a line that reads otherwise gives nothing. The daemon asks
(`usage-poll.ts`) after a scan that found a live session, when neither the held usage nor the last
try is younger than the period, one run at a time and at most
30 s long. It ends a running one when it stops. The scan leaves out the registry file of the run
(`isOwnPid`), so it never shows as a session. Two settings steer it: `readPlanUsage` (on by default)
and `planUsageMinutes` (5 by default, 2 to 60, `PLAN_USAGE_MINUTES`); main sends the daemon host the
period they give (`usagePollMsOf`, 0 for off) with its start and on every change. The latest report wins, whichever source gave it. A
failed run keeps the last value, which greys with time, and the log gets a line only when the outcome
changes; for an unreadable answer it says why (`usageProblemOfCommand`), never what the answer was.

#### The plan usage from the statusLine (measured 2026-12-01, Claude Code 2.1.332)

A probe script as the statusLine of a test project's `settings.local.json`, in a terminal session
on Windows 11, logged one JSON line per call (the raw log and the script:
`.superpowers/sdd/2026-12-01-usage-limits/`, not in the repo):

- **The shell.** Claude Code runs the command through Git Bash: the parent process was
  `"C:\Program Files\Git\bin\..\usr\bin\bash.exe" -c "<command>"` (`SHELL` was Git's `bash.exe`,
  `MSYSTEM=MINGW64`).
- **curl.** `curl.exe` is on that shell's PATH: Git's `mingw64\bin\curl.exe` and Windows'
  `System32\curl.exe`.
- **The stdin keys:** `session_id`, `transcript_path`, `cwd`, `scratchpad_dir`, `prompt_id`,
  `effort`, `session_name`, `model`, `workspace`, `version`, `output_style`, `cost`,
  `context_window`, `exceeds_200k_tokens`, `prompt_cache`, `fast_mode`, `thinking`, `rate_limits`.
  `session_name` came only in the later calls. `model.display_name` was `"Opus 5.5"`. The input
  was 953 to 1609 bytes.
- **`rate_limits`** was missing in the first calls (before the first API reply), then
  `{ "five_hour": { "used_percentage": 7, "resets_at": 1796168400 }, "seven_day": { "used_percentage": 1, "resets_at": 1796277600 } }`:
  `resets_at` in Unix seconds, the weekly one at the owner's weekly reset (Thursday 07:00).
- **How often, how long.** The command started 6 times in about 50 s of use (the probe writes a
  first record at once and a second one when it ends). 4 calls ended, after 3.3 to 4.4 s (the probe
  asks PowerShell for its parent, which is slow), and Claude Code showed the line of such a call
  (the owner's observation). 2 calls left no second record; whether Claude Code ends a call when a
  newer one starts was not measured.

**The command, tested** (2026-12-01, Git Bash's `bash.exe -c` as Claude Code starts it, its `curl`
8.21.0 from `mingw64in`, an invented input on stdin, against a local fake server on another port,
not the daemon): with the right token it printed the server's line in 0.13 to 0.22 s; with a wrong
token (401) it printed `Opus 5.5` in 0.18 to 0.22 s; against a server that answers after 3 s it
printed `Opus 5.5` after 2.2 s (`-m 2`); with nothing listening it printed `Opus 5.5` after 2.2 s
until the command got `--connect-timeout 0.5` (a refused loopback connection takes about 2 s on
Windows), after it 0.7 s. It exited 0 every time.

Not measured: `spend_limit` (it never appeared), a window at or above 100 % (what
`used_percentage` says at the limit, and whether the window then stays in the input), whether the
`env` of `settings.json` reaches the statusLine command (the hooks get it; the live test of #30
shows it), how often the command runs while a session sits idle, and a machine where Claude Code
does not find Git Bash.

**How the app uses it.**

- **The install** (`apps/desktop/src/main/claude-integration.ts`): only on request, through the setup
  window's checkbox, and only beside the installed integration, whose `env.CLAUDESWITCHER_TOKEN` the
  command uses. It writes `statusLine` as `{ "type": "command", "command": … }` and never replaces a
  foreign one (the checkbox then says why). Ours is recognised by the bash comment at its end
  (`# claudeswitcher-statusline`); a hook reinstall rewrites ours as the current command but never
  adds one, and the integration's uninstall removes it.
- **The command** (`statusLineCommand`), Git Bash syntax: it reads stdin, posts it with
  `curl -sf --connect-timeout 0.5 -m 2` to `http://127.0.0.1:47821/statusline` with
  `Authorization: Bearer $CLAUDESWITCHER_TOKEN`, and prints the reply. When curl fails (no
  connection within 0.5 s, no answer within 2 s, or an HTTP error such as a wrong token), it prints
  `model.display_name`, cut out of stdin with `sed`, and it exits 0 either way.
- **The endpoint** (`STATUS_LINE_PATH` in core `hook-contract.ts`; daemon `hook-server.ts`): checked
  with the hooks' token, not counted as a hook for the diagnostics' last hook time, the body
  limited to 64 KB (`STATUS_LINE_MAX_BYTES`, a 413 above it). Core `plan-usage.ts` `planUsageOf`
  reads `rate_limits` with guards: both windows optional, `used_percentage` a finite number not
  below 0 (above 100 kept as reported), `resets_at` a positive number of seconds a `Date` can
  hold; `spend_limit` is ignored. The daemon keeps the latest usable report with its arrival time as
  `DaemonState.usage` (a report without `rate_limits` keeps the last one) and answers a plain-text
  line, on one line without control characters. The desktop's daemon host builds it in the GUI
  language (`shared/plan-usage.ts` `statusLineText`), for example `Opus 5.5 · 5ó 7% (0:40) · hét 1%`;
  the host gets the language from main with its `start` and on every change.
- **The status bar** (`renderer/plan-usage.ts` `planUsageNote`): `5 óra: 7% (0:40) · hét: 1%`,
  the reset time said in words in its tooltip; a window whose reset passed is left out, and nothing
  shows before the first report.
- **Stale** (`planUsageStale`): when no report came for the usage's `staleAfterMs`, which the
  daemon sets: two periods of its own question, at least 10 minutes (`USAGE_STALE_MIN_MS`). The value stays, grey, with `(régi adat)`.
- **The red border** (`atUsageLimit`): while a live window is at 100 % or more, or a session stopped
  at its usage limit (the transcript's record, "The usage limit record" in §3.3) whose `resetsAt` is
  ahead. Both rules run on the overlay's one-second clock, so the border goes at the reset time
  without new data.

### 3.6 Writing permission rules (documented)

The TUI's "Yes, and don't ask again" writes into the project's `.claude/settings.local.json`. **On
Windows that is the one in the session's primary working directory**, the folder the shared
`.claude/settings.json` is read from too. Only off Windows, for a session started in a subfolder of
a git repository, is it the one at the repository root, and even there not outside a git
repository, when the root is the home folder, or when the root or its `.git` or `.claude` entry is
not owned by the user (https://code.claude.com/docs/en/settings, "Where Claude Code keeps the local
file in a git repository", read 2026-12-03; the rules design §1.4). (Corrected 2026-12-05: this
said "the git repo root" for every platform.) Machine level: `~/.claude/settings.json` → `permissions.allow`. Syntax:
`Bash(pnpm test *)`, `Read(./.env)`, `WebFetch(domain:example.com)`. Evaluation: deny → ask →
allow, the first match decides. **A file edit approval (`Edit`/`Write`) cannot be saved to a
file**: in the TUI too it lasts only until the end of the session.

**Measured (permission spike): we do not have to invent the rule, and we do not have to write
it.**
- The `permission_suggestions` field of `PermissionRequest` brings Claude Code's own suggestion:
  Bash → `Bash(echo x *)`, WebFetch → `WebFetch(domain:…)`, MCP → the tool's name, all with the
  `localSettings` destination; Write/Edit → `setMode: acceptEdits` for the session.
- If the hook returns `allow` with `updatedPermissions`, **Claude Code writes the rule itself**:
  `localSettings` → `.claude/settings.local.json`, `userSettings` → `~/.claude/settings.json`
  (both measured).
- **It also accepts any rule we give, not only its own suggestion.** This is what makes the
  editable preview possible.
- Open: a suggested rule written for a Bash command with a redirect (`>`) did not prevent the next
  prompt in the same session. This is Claude Code's matching logic, and it applies to the native
  "don't ask again" button the same way.

### 3.7 Remote Control

On the machine it is switched on automatically for every session. 8 of the 9 live sessions carry
a `bridgeSessionId` (`session_01…` format).

~~**Critical consequence:** if the daemon takes the `PermissionRequest`, the native prompt is not
created, so the phone does not get it either.~~ **Measured (permission spike): not so.** While the
hook is held, the prompt appears on the phone too, and approved from there the tool runs. The §6
presence policy was therefore removed.

### 3.8 The VS Code extension's commands

The official extension (`anthropic.claude-code-2.1.259-win32-x64`) has, among others:
`claude-vscode.editor.openLast`, `claude-vscode.editor.open`, `claude-vscode.focus`,
`claude-vscode.markSessionUnread`, `claude-vscode.renameSessionTab`. **They cannot be called from
outside.** ~~That is why our own companion extension is needed, which calls them from its own
window.~~ Not needed: the tab focus comes from the extension's own URI handler (§7, "Tab focus"),
and the companion extension was not built (§11, tab focus milestone).

### 3.9 Sending a message to a running session (measured 2026-11-17, Claude Code 2.1.326)

The question was whether the app can answer a finished session in the user's name, for example
"OK" to a "Mehet?". That would be a one-click reply, a text box in the list, or chatting from a
phone.

- **The most promising way.** A `Stop` command hook with `asyncRewake: true` runs in the
  background. The hooks reference says such a hook "exits with code 2 wakes Claude immediately even
  when the session is idle" (https://code.claude.com/docs/en/hooks). Claude Code also enforces its
  `timeout`.
- **What was measured.** The test session ran in the VS Code extension (entrypoint
  `claude-vscode`). The hook waited for a file in the test project and, once it appeared, exited 2
  with the file's text on stderr.
  - The idle session started a turn at once, without the tab being touched.
  - The transcript records that turn as a `user` entry with
    `origin.kind: "task-notification"` and `promptSource: "system"`.
  - The text reached the model as `Stop hook blocking error from command "Stop": <text>`. Claude
    Code wrapped it in `[SYSTEM NOTIFICATION - NOT USER INPUT] ... Do NOT interpret this as user
    acknowledgement, confirmation, or response to any pending question.`
  - The model answered that a Stop hook sent the "mehet", not the user, so it did not take it as
    the answer to its question.
- **The consequence.** An outside program can wake a session, but it cannot speak as the user.
  This is a deliberate guard of Claude Code, and the app does not work around it.
- **Not tried, for the same reason.** Writing keystrokes into the session's console would pass as
  the user's typing. It works only for terminal sessions, races with what the user types, and would
  sidestep that same guard.
- **The other ways do not deliver a message into the open session.**
  - The extension's URI (§7, "Tab focus") can carry a prompt, but only to pre-fill it. For a
    session whose tab is already open, extension 2.1.326 says "Session is already open. Your prompt
    was not applied — enter it manually."
  - `claude --resume` starts another process on the session.
  - Remote Control is a cloud service (§3.7).

So the user's answers reach a session only through the hooks Claude Code asks: `PermissionRequest`
(§3.4), which carries the decision of a permission request or a question, and `Elicitation`, which
carries the answer to an MCP server's request.

## 4. Architecture

```
claudeswitcher/                    pnpm workspace + Nx
├─ packages/core/          session discovery, transcript parsing, decision model, hook contract
│                          with two entry points: `index` (Node) and `/browser` (Node-free)
├─ packages/daemon/        hook HTTP endpoint, poll, DecisionBroker, state subscription
├─ apps/desktop/           Electron: tray, global hotkey, overlay
```

**The core is not IO-free.** `liveness.ts` (the PowerShell fallback probe), `transcript.ts`,
`settings-writer.ts` and `paths.ts` use `node:` modules. So it has two entry points: the main
`index` exports everything, `/browser` only the modules without a `node:` import (`browser.ts`:
the decision model, the guards, the hook contract, the rule text, subagent, tool
details, tool names; until issue #14 also the protocol). The renderer may import only `/browser` as a value; an ESLint rule enforces
this (`eslint.config.mjs`, `@typescript-eslint/no-restricted-imports`).

(The originally planned `apps/vscode-ext` companion extension was not built, and it is not needed:
the tab focus comes from Claude Code's own URI, see §7 and §11.)

**Stack:** 100% TypeScript. Electron (not Tauri: the memory argument does not hold with 64 GB, and
Tauri would mix Rust into an otherwise pure TS repo). The `SetForegroundWindow` /
`ShowWindowAsync` call goes through `koffi` (prebuilt FFI, no node-gyp). Nx, because it is the
default of the owner's other repositories: three packages do not need it, but the entry cost is one
config file.

Versions (2026-10-30, after the dependency upgrade that followed the review): Electron 45 (Node
24), electron-vite 6, Vite 8, vitest 5, `@vitejs/plugin-react` 6, React 19, TypeScript 6, ESLint 10,
Nx 24, koffi 3, pnpm 12. The exact versions are pinned by the `package.json` files and
`pnpm-lock.yaml`. The main process is an ES module, the preload is CommonJS (a sandboxed preload
cannot be an ES module), and the workspace packages are built into the main process bundle:
`apps/desktop/electron.vite.config.ts`.

**The daemon runs in the Electron main process**, not as a separate process: the WS hub has one
owner, and the lifecycle is simpler. The module boundary is there, though, in case it has to be
moved out later. (Since changed: there is no WS hub any more, the main process forwards the state
to the overlay over IPC, issue #14, "The state over IPC" in §7. And the daemon has moved out: it
runs in an Electron utility process, issue #15, "The daemon host" in §7.)

**Form factor:** a tray icon + a global hotkey overlay. Normally invisible; the tray icon's colour
shows what waits and its tooltip the number of waiting sessions (README, "The tray"), and the
hotkey brings up a compact list.

**Keys** (`App.tsx` `onKey`, `decision-actions.ts` `SHORTCUTS`; since changed: the shortcut table
is now `ACTION_BUTTONS`, read by `shortcutFor`):
- the arrows move the selection, Esc hides the overlay;
- Enter jumps to the selected session's window (and tab), except on a focused button, `<summary>`
  or link, where it belongs to the element. Tab jumps too, but only without an open decision
  panel: on the panel it moves between the buttons (since changed: on a question it enters the
  question form, see below);
- approving works with the panel's letters: for a `tool` request A = allow, D = deny, P = project
  level, G = machine level; for an `edit` request A, D and S = the session's further edits. A
  question and a plan have no letter. For an unreadable request only D remains;
- in a text field the typing belongs to the field. The letters do not fire on a key repeat, on a
  freshly shown panel, or for a short time after typing (`key-guard.ts`);
- added later: / or Ctrl+K opens the list's search (`session-search.ts`, README "Searching the list").
  In its field the arrows, Enter and Esc act on the matches, and the first Esc closes the search.
- added later: ? opens a key help in place of the list (`key-help.ts`, README "Key help"), and
  the status bar's hint names ? instead of the search's keys. While it shows, the list and the
  panel are not drawn, as in the peek, so no letter can decide a request behind it. Later the hint
  left the status bar for the setup window (`setup.keyHelp`, under the hotkey), to make room for the
  bar's other texts: a new user needs it once.
- added later (issue #5): a question is answered one question at a time from the keyboard
  (`QuestionForm`, the keys in `question-keys.ts` `questionKeyCommand`). Tab from the list enters
  the form; Esc, or a new show of the overlay, leaves it with the answers kept. Inside, the form
  stops the propagation of every key at its own `onKeyDown`, so no list key (Enter, Delete,
  Backspace, Space, T, /, Ctrl+K, Esc) acts mid-answer. It is stopped there rather than filtered by
  the target in App's window handler: then the form alone decides what its keys do, and App needs
  to know nothing of its elements. A held key's auto-repeat picks nothing and moves on
  nowhere, so one long press cannot answer several questions. Ctrl+Enter sends, from the list too
  (`QuestionFocus.submit`; it used to jump there, 2026-12-28); so does the Enter
  that answers the last open question (asked by the owner, 2026-11-22): an Enter that would move on
  but finds no unanswered question left sends instead. A digit, Space or a click never sends, so an
  answer can be changed after everything is answered without sending it.
- added later (2026-11-28): every key that takes the focus away from the overlay acts on its
  release, not on its press (`renderer/useReleaseKey.ts`): Esc's hide (since 0.25.1), and the jump
  to a session, Enter and Tab on a row, Enter in the search field and in the peek, and Enter on a
  focused jump button (`JumpButton.tsx` `useJumpButton`, also the plan's approval button). On the
  press the window in front would get the release, and a held Enter's auto-repeat reached VS Code,
  where it could send a half-typed prompt (the owner). The keydown arms the key with the target it
  chose (the selected row at the press), an auto-repeat does nothing, the focus leaving the overlay
  disarms it, and a release whose press the overlay did not see does nothing. The other Enters
  (the deny reason, the question form, the time bar, the excluded group's header)
  stay on the press: they do not leave the overlay.
- added later (2026-11-28): the selection after a decision made in the app (`selection.ts`
  `nextAfterDecision`). A new request still pulls the selection to its row (`selectOnArrival`);
  App now remembers the latest pull with the item it came from (`Pull`). After the pulling
  request's decision, when the session has no other request to decide and nothing else waits, the
  selection goes back to that item if it is still listed, also with "Elrejtés az utolsó döntés
  után" on: the user had the overlay open for something else, and the request only interrupted
  him (a judgment of the 2026-11-28 batch, the owner's brief left it open). The memory ends with
  the user's own move (the arrows, a click, the search), a blur (the overlay hides on it), a show,
  and its one use; only a sibling request still to decide keeps it. When nothing is left and
  nothing was pulled, the setting off now selects the first unseen finish in list order (the same
  pick as `selectOnShow`, `firstUnseenFinish`) instead of leaving the selection on the decided row.
- added later (2026-12-27): the pull waits while the user is doing something (`key-guard.ts`
  `userActive`, `ACTIVE_COOLDOWN_MS`; or a view other than the plain list is open), and comes once
  they stop (`trackArrivals`). The owner watches the open overlay and wants the pull while he is
  idle, so an A is enough, but it kept taking the row from under an Enter meant for a green ✓. For
  the press already on its way there is a grace: within `PULL_GRACE_MS` after a pull Enter, Space
  and Delete act on the row before it (App's `rowBeforePull`).
- added later (2026-12-28): a decision ends the user's action (`afterDecision`), so a request that
  comes right after an A pulls at once. The A itself had counted as doing something, and the next
  request waited out `ACTIVE_COOLDOWN_MS` on a green ✓.

## 5. Data flow

Three inputs feed one state machine:

1. **Discovery**: polling `sessions/*.json` + `ide/*.lock` (§7, `POLL_INTERVAL_MS`), liveness by
   pid + `procStart`, pairing by `cwd` ⊂ `workspaceFolders`.
2. **Status**: tailing the transcript `.jsonl` → what it is doing right now.
3. **Events**: the hooks: `PermissionRequest` and `Elicitation` (hold a decision), `PostToolUse` /
   `PostToolUseFailure` / `PreToolUse` / `SubagentStop` (detecting a native decision),
   `Notification` (signals), `Stop` / `StopFailure` / `SessionEnd` (lifecycle). The full list:
   `hook-contract.ts` `HOOK_CONTRACT`.
4. **Limits**: the statusLine `rate_limits` of terminal sessions, on request (§3.5).

### The lifecycle of a decision (approve milestone, after the spike)

The principle: **the app is a second place to decide; it does not take away the first one.** The
native prompt is there the whole time, in VS Code and on the phone (§3.4).

```
PermissionRequest ─→ PendingDecision, the HTTP response suspended
                     ├─→ overlay: a row appears, the tray badge grows
                     └─→ meanwhile the native prompt is already visible in VS Code and on the phone

   THE FIRST DECISION WINS, from three sources:
   ├─ the app (overlay,  → HTTP response: allow / deny (+ updatedInput / updatedPermissions)
   │   or its auto-accept mode at once: a plain allow, see §7 "Auto-accept per session")
   ├─ VS Code / phone    → the daemon learns it from the registry's `busy` or from
   │                       PostToolUse/PostToolUseFailure (allow), from
   │                       the aborted connection (native No/Esc, §3.4), or from
   │                       Stop/SessionEnd/SubagentStop (the end of the turn);
   │                       the pending request gets an empty 200, which Claude Code drops
   └─ release            → an empty 200 at 590 s (the hook timeout is 600); the row switches
                           to the "decide at the session's own prompt" state, the prompt stays
```

**The overlay offers different things by the kind of request:**

| `tool_name` | The overlay shows | Buttons | Answer to the hook |
|---|---|---|---|
| Bash, PowerShell, WebFetch, MCP, … | the tool, the input, who asks (session or subagent); for a Bash command that runs git, one line per git call saying what it does, the dangerous ones marked | Allow · Deny (with a reason) · Session level · Project level · Machine level | `allow` / `deny`+`message` / `allow`+`updatedPermissions` (`addRules` to `session`, `localSettings` or `userSettings`) |
| Write, Edit | the file, a diff summary | Allow · Deny · For this session automatically | `allow` / `deny` / `allow`+`setMode acceptEdits session` |
| AskUserQuestion | the questions and the options | option choice (several for multi-select), free text → Answer | `allow`+`updatedInput.answers` (key: the question's text, value: the option label; several labels joined with `", "`; free text verbatim) |
| ExitPlanMode | the plan's text | Reject with feedback · **"Jóváhagyás a VS Code-ban"** (approve in VS Code: jumps there; for a terminal session "a terminálban") | `deny`+`message`; it cannot be approved from the hook (§10) |

**Project and machine level rule.** Claude Code's suggestion (`permission_suggestions`) **appears
editable**; the user can rewrite it (narrow it), and Claude Code itself writes the approved
version (`localSettings` / `userSettings`). The app writes no settings file. The machine level
option asks for a separate confirmation, because it affects every session. (Since changed: these
buttons still leave the writing to Claude Code, but the settings window's rules tab edits the
permission lists of the settings files itself, and the fourth button, "Itt mindig", saves an app
rule; see "App rules" in §7.)

**Session rule (added 2026-11-28, unmeasured until the owner's live test).** The third rule
button, "Sessionszabály" (key S; the edit kind's session option had the same letter until
2026-12-28, now E, because S opens an editor here and decided at once there;
since 2026-11-30 the three rule buttons sit in one box (titled "Engedélyezés szabállyal" since 2026-12-31) and show only their scope,
"Session", "Projekt", "Gép", so the tool row fits on one line),
sends the same `addRules` entry with `destination: 'session'`. The hooks reference
(https://code.claude.com/docs/en/hooks, "Permission update entries", "Destinations", read
2026-11-28) lists `session` as "in-memory only, discarded when the session ends", next to
`localSettings`, `projectSettings` and `userSettings`. The owner asked for it because the VS Code
extension offers a session scope by default. The app lacked it only because the permission spike
measured the two file destinations (`spikes/m2-permission/RESULTS.md`, row 10 and K5) and nobody
tried this one for a rule; it was never rejected. The editor, the arming and the checks are the rule
buttons' own; there is no extra confirmation, since the rule ends with the session. Not measured
yet: that Claude Code stops asking for the same command in that session, that a new session asks
again, and that no settings file changes. `projectSettings` (the committed `.claude/settings.json`)
stays unoffered: `parseUserDecision` rejects it.

**A late click.** If the decision has already been made (from any source), the overlay's row
disappears; a click that arrives meanwhile is a no-op. After a release the row stays, but only
with the "Ugrás a VS Code-ba" (jump to VS Code) button ("Ugrás a terminálhoz" for a terminal session,
"Ugrás a sessionhöz" for an unknown source: `shared/request-source.ts` `sessionHost`).

### An MCP server's link (2026-12-28)

A server can ask the user to open a link, for example to approve a change with a one-time code. The
`Elicitation` hook (§3.4) is held as a request of the kind `link` (core `elicitation.ts`
`parseElicitation`), and the panel shows the server, its message and the link's whole host.

- **A opens it** in the browser and the overlay hides; the row gets the tag `megnyitva`. On the first
  show after that the row is selected, and **A is now "done"** (`accept`). It is armed again after the
  opening, so a double A cannot say done. O opens the link again, D declines.
- **The colour** (the owner's request): burgundy, a choice (◉ since 2026-12-31, ● before), until the link is opened, since it is more
  than a yes or a no; then orange, since only "done" is left (`shared/request-kind.ts`
  `asksForChoice`). A form or a link open in Claude Code's own card is burgundy too: the registry's
  `waitingFor: "input needed"` tells (`INPUT_NEEDED`). That value was measured only for these; if
  another prompt uses it, its row is burgundy as well.
- **The hand-over.** Claude Code shows no card while the hook is held, so the app has to let go before
  the user can answer there: a jump to the session does it (main `link-request.ts`
  `handOverElicitations`),
  and so does the 590 s limit. The hook gets the empty 200 and the row's request goes away (no ◆): the
  registry then shows the session waiting. The broker does not count it as the app's answer.
- **Safety.** Only `https` opens, and `http` on this machine (`localhost`, `127.0.0.1`, `[::1]`); no
  link with a user name or a password in it (core `openableLink`). Any other link is not held. The main
  process reads the link from its own copy of the request and checks it again, so the renderer sends
  only an id. It opens only on the user's key or click, and neither the auto-accept mode nor an app
  rule ever takes it.
- `answeredElsewhere` leaves a link alone: the session is `busy` all the while, so that says nothing.
  For the same reason its answer is not watched for an acknowledgement (`ack-watch.ts`).

### A decision Claude Code does not take (2026-12-28)

An MCP server can mark a tool with `_meta["anthropic/requiresUserInteraction"]: true`. Per Claude Code's
documentation its prompt cannot be skipped by a hook that allows; the owner's own mail server marks its
sending tools so. The app's allow went out, the row left the list and the session showed idle, while
its prompt waited in VS Code, once for almost 17 hours. The log showed it only as `unacked`.

- **Showing it.** When `ack-watch.ts` finds a decision not acknowledged and the registry still shows the
  very `waiting` that the decision should have ended, the session waits again (`session-store.ts`
  `applyUntaken`, `SessionView.untakenTool`): the row, the notice with the jump, and a toast say that
  the decision did not get through. The mark is the released request's lemon ◆, in the tray too (asked by
  the owner, 2026-12-28), because what is left to do is at the session. It ends with that wait: another `statusUpdatedAt`, or a hook that
  ends a wait. With another request of the session still held nothing changes, because the registry does not say
  whose prompt it means.
- **The next request of the tool.** An MCP tool whose allow was lost so is held as `promptOnly`: the panel
  offers the deny and the jump, the mark is the ◆ (`shared/request-kind.ts` `decidableHere`), and the broker refuses any other decision (`prompt-only`) and does not
  ask the `AutoDecider`. Not a built-in tool: no such mark is known there, and a wrong guess would take
  the allow of every command away. In memory only, so a wrong guess ends with the app.
- **Not recognised beforehand.** Whether the hook's payload tells such a tool apart is not measured, so
  the first allow after every start is still lost, and shown 10 s later.

### An MCP server's form (2026-12-28)

The other mode of the same hook, held as the kind `form`: the panel (`renderer/FormPanel.tsx`) shows
every field of the `requested_schema`. The hand-over, the colour (always burgundy) and the bans on the
auto-accept mode and the app rules are the link's.

- **Which forms.** The flat schema of the MCP specification 2025-11-25: texts (with a format, a length
  and a pattern), numbers, yes/no, one choice and several choices (core `elicitation-form.ts`
  `parseFormFields`). A schema with anything else, even one unknown keyword, is not held: it could be a
  rule the app would not check, and Claude Code does not check the hook's content (§3.4).
- **The check** runs twice. The overlay names every bad field at once, from the first try to send
  (VS Code's card shows only the first one), and the daemon checks the content again before it answers
  (`contentProblem`). Only the `pattern` is left to the overlay (`matchesPattern`): the expression is
  the server's, and a slow one must not block the daemon.
- **What is sent.** An empty optional field is left out, an untouched yes/no is `false`, as VS Code's
  card does it (measured). A point in time is typed in local time and sent in UTC.
- **No letter keys**, not even for the decline: a mistyped letter must not throw the typed text away.
- **The draft** lives in the overlay's memory by request id (App `formDrafts`). A hand-over cannot take
  it along, so Claude Code's card starts empty.

## 6. ~~Presence policy~~: removed

In the original design holding would have taken the native prompt away from the phone, so the
daemon would have given up the decision on a locked machine, when idle, or with the window in the
foreground. The spike showed that **holding takes nothing away**: VS Code and the phone get the
prompt just the same, and it can be decided from there too. There is nothing to protect.

## 7. Components

### `packages/core`, the testable core

Not IO-free; the Node-free part is available through the `/browser` entry point (§4).

- **`SessionRegistry`**: parsing `sessions/*.json` and `ide/*.lock`, liveness, pairing. Its input
  is the already read file content + a `ProcessProbe` interface, so it can be tested without real
  files.
- **`TranscriptReader`**: the last N lines → `SessionActivity` (the last assistant message, the
  running tool, a timestamp, the usage limit that ended the turn, §3.3). Skipping an unknown record
  type is mandatory.
- ~~**`RuleBuilder`**~~: **removed**: Claude Code provides the rule (`permission_suggestions`).
- **`DecisionModel`** (new in the approve milestone): pure functions for the two ends of a
  decision:
  - *classification*: `PermissionRequest` → `{ kind: 'tool' | 'edit' | 'question' | 'plan', … }`
    (the table in §5; an MCP server's `Elicitation` is the kind `link` or `form`), with the data to
    show (tool, input, questions, plan, the subagent that asks);
  - *answer*: the user's decision → the hook's response JSON (`allow`/`deny`, `updatedInput`,
    `updatedPermissions`). The format of the question answers and of the rule destinations lives
    here in one place, with table tests;
  - *rule preview*: `permission_suggestions` ⇄ editable text (`Bash(echo x *)`), with an error on
    an invalid edit, not a silent pass.
- **`SettingsWriter`**: stays for installing the hooks, as in the monitor milestone (atomic,
  queued, parse-safe). **The approve milestone does not use it to write rules**: Claude Code does
  that. (Since changed: the rules tab writes the permission lists through it, and the app rules
  store its own file, see "App rules" in §7.) Only `ENOENT` counts as a missing file; every other read error and a persistently empty
  read throws; before the rename it checks by `mtimeMs` and size that nobody else wrote the file in
  the meantime (since changed: it compares the content, not the mtime and the size,
  `settings-writer.ts` `writeTransformed`); before the first write it makes a
  `settings.json.claudeswitcher-backup` copy once. The desktop `config.ts` writes through it too.
- **Shared modules, one fact in one place:** `hook-contract.ts` (the installed hooks, their routes
  and timeouts, and the release time: `PERMISSION_RELEASE_AFTER_MS`, computed from the 600 s
  timeout), `timings.ts` (`POLL_INTERVAL_MS`, `PROBE_TTL_MS`), `guards.ts` (input guards),
  `tool-names.ts` (tool name sets), `protocol.ts` (`DAEMON_PROTOCOL`). (Since changed: `protocol.ts`
  is gone with the hub, issue #14; the daemon's host, `DAEMON_HOST`, lives in `hook-contract.ts`.)

### `packages/daemon`

- **`HookServer`**: binds to loopback only, a bearer token in the header, compared in constant
  time (`token-compare.ts`). The route paths come from the core's `HOOK_CONTRACT`; the
  `PermissionRequest` and the `Elicitation` get a held response.
- **`DecisionBroker`** (approve milestone): the owner of the `PendingDecision`s: creating them, an
  idempotent resolve, the release at 590 s. **The system's only real concurrent state machine**,
  so it is a separate module with a separate test suite. There is no lease timer; it recognises a
  native decision by the `tool_use_id`: `PreToolUse` (which comes right before the
  `PermissionRequest`, with the same session/tool/input) provides the `tool_use_id`, and
  `PostToolUse` (or `PostToolUseFailure`) closes it with the same one. The pairing key includes
  the `agent_id` too (`callKey`). Native No/Esc: Claude Code aborts the held connection, and the
  broker closes on that (§3.4). The end of the turn: the session's `Stop` or `SessionEnd`, for a
  subagent's request the `SubagentStop` (with the same `agent_id`).
  **Not** the next `PreToolUse`: Claude Code can start tool calls in parallel within one session,
  and the `PreToolUse` of another call would close a still pending, legitimate request. What stays
  open this way is closed by the release at 590 s.
- **Working right after an allow** (`session-store.ts` `#allowedAt`, 2026-12-03). The owner saw a
  row turn grey (idle) for a few seconds after allowing it in the app, then blue. The cause in the
  code: the decision clears the pending request and the wait at once (`applyPending`), but the
  session's status then falls back to the last snapshot, which knows nothing newer than the prompt:
  its registry `waiting` is stale since the decision (`#clearedAt`) and is not `busy`, and the
  transcript need not show a running tool. So the row was idle until the next scan read the
  registry's new status (up to `POLL_INTERVAL_MS`, 3 s, plus the scan). Not measured: whether the
  transcript holds the call's `tool_use` while its prompt is open (with it, the row would have been
  blue, so the grey rows fit a scanned transcript without it). The fix: an allow from the app (the panel's allow, a rule, the
  edits mode, a question's answers, the auto-accept mode; everything whose answer is
  `behavior: 'allow'`, `DecisionChange.allowed`) marks the session working at once. The mark gives
  way to the first snapshot whose registry status is newer than the allow (then the registry tells
  the real state), and ends at a `Stop` or `SessionEnd`, at a deny or a native No of a later request,
  and at the first scan after `ALLOW_WORKING_MS` (three polls, 9 s: room for a slow or failed scan;
  for a record without a status, before Claude Code 2.1.296, it is the only end besides the hooks).
  A wait shows over it. A deny does not mark: after one Claude Code usually goes on with the reason,
  but the code does not know that. A native allow is not marked either: the registry's
  `busy`, from which the daemon learns of it, already shows the session working (§3.4).
- ~~**`PresencePolicy`**~~: **removed** (§6).
- ~~**`Watchers`**: file watchers with a debounce.~~ There is no file watcher: the daemon re-reads
  the registry, the locks and the transcripts every `POLL_INTERVAL_MS` (3 s), and also right
  after every `Stop`/`StopFailure`/`SessionEnd` hook (`daemon.ts` `refresh`, only one runs at a
  time). After every successful scan a `tick` goes to the `subscribe` listeners (the overlay gets it
  while it shows, see "The state over IPC" below). An unchanged transcript is not
  searched for or read again (the transcript cache, see "Idle CPU" below).
- ~~**`Hub`**: WS towards the overlay (there is no extension). It checks the token before the
  handshake (`verifyClient`), and every message carries the `protocol` version
  (`DAEMON_PROTOCOL`).~~ **Removed** (issue #14): the daemon hands its state to `subscribe`
  listeners, and the main process forwards it over IPC (§7, "The state over IPC").

### `apps/desktop`

Electron main: tray + badge, global hotkey, a frameless always-on-top overlay, `koffi` for the
window focus. Renderer: the list, a status per session, and for the waiting ones the tool and its
input. Since the approve milestone a waiting row can be expanded: the buttons of the §5 table, an
option picker for the questions, the full text and a feedback field for the plan, an editable
preview for the rule. The keyboard control stays (arrows, Enter, Esc), and the overlay does not
close automatically after a decision if something else is waiting too. The plan usage of terminal
sessions shows in the status bar, and a red border marks a reached limit (§3.5).

**Hardening** (from the repository review): the overlay and the settings window cannot navigate
(`will-navigate` blocked), cannot open a new window (`setWindowOpenHandler` → `deny`), and reject
every permission request (`harden-window.ts` `hardenWindow`). Every IPC handler checks that the call
came from its own page (`ipc-sender.ts` `isRendererSender`): in production the overlay's handlers
reject the settings page too, and the other way round. The renderer CSP is built in one place
(`csp/renderer-csp.ts`): `object-src`, `base-uri` and `form-action` are `'none'`, and
`'unsafe-inline'` is allowed only on the dev server. (Since changed: it allowed a WebSocket to the
exact daemon port, `ws://127.0.0.1:47821`; since issue #14 there is no `connect-src` beyond the
`default-src 'self'` fallback, see "The state over IPC".)

**The state over IPC** (issue #14, 2026-11-28). The overlay used to read the daemon's state from
its WebSocket: the renderer asked the main process for the port and the token (`daemon:connection`)
and connected with the token in the URL (`?token=`), which Chromium prints to the renderer console
when a handshake fails (as the issue reports). Now the main process, which runs the daemon, forwards the state over IPC
(`main/state-relay.ts` `createStateRelay`, through the daemon's `subscribe`). So the renderer never
gets the token or the port, and the CSP lost `ws:`. The decisions:

- *Every changed state at once, the overlay shown or hidden* (`daemon:state-changed`). The daemon
  sends only real changes (the identical-snapshot filter of `broadcast`), so a hidden overlay does
  no more work than a change costs, the same as with the socket. A state sent only on `shown` would
  arrive after the `shown` handler had already selected a row from the old list (`selectOnShow`).
- *The heartbeat only while the overlay shows* (`daemon:state-tick`). The `tick` still comes from
  the daemon after every successful scan, so the status bar's "lista frissítve" keeps its meaning (the daemon scanned,
  not merely that the main process is alive), and the relay forwards it only while the overlay is
  visible: a hidden page would re-render every `POLL_INTERVAL_MS` for a time it does not show. The
  relay keeps the latest one and sends it right before every `shown` (`overlay-window.ts`
  `beforeShown`), so the time is right from the first frame. The tick carries the scan's time
  (`at`), which the renderer shows, not the time it arrived; a pushed state counts as a sign of
  life too, as a state message did, and the later of the two wins.
- *"Connected"* now means the daemon's state has arrived from the main process: false until the
  first request answers (or a push comes), and the request is retried with the old back-off
  (`retryDelayMs`) while it fails or answers in a wrong shape. With the daemon in the same process
  there is no connection to lose after that. (Since changed: the daemon runs in its host process,
  issue #15, and "connected" also goes false while the host is lost, see "The daemon host" below.)
- *One interface for the source* (`StateSource`: `state` and `subscribe`). The `daemon:state`
  handler and the relay read the daemon only through it, so moving the daemon into a process of
  its own changes only what implements it.
- *The hub is gone.* Nothing else read the daemon's WebSocket (the hooks talk HTTP, and there is no
  extension), so the hub, its `?token=` URL and the `ws` dependency left the daemon, and core's
  `protocol.ts` with them (`daemonWsUrl`, the WebSocket path and token parameter, and the protocol
  version `DAEMON_PROTOCOL`, which only the socket's messages carried: main and renderer ship in
  one build). A token holder now has no network read channel: the token opens only the hook
  routes, which feed the daemon, and none of them answers with the state (the permission request
  gets only its own decision).

**The daemon host** (issue #15, 2026-11-30). The daemon used to run in the Electron main process,
which also does the window FFI (koffi: the foreground window and the focus of the jump), the tray,
the toasts and the overlay's IPC. Any long synchronous piece of that work held up the hook HTTP
server, and with it the hooks of every Claude Code session. Now the daemon (the hook server, the
scan, the process probe and the decision broker) runs in an Electron `utilityProcess`, the daemon
host, with an event loop of its own. The decisions:

- *The split.* The host (`daemon-host/index.ts`, `host.ts` `runDaemonHost`) runs `startDaemon` with
  the token, the port and the Claude directory main sends it, and creates the process probe itself
  (native first, PowerShell as the fallback, as before). The window FFI stays in main, so koffi is
  loaded in both processes: kernel32 for the probe in the host, user32 and kernel32 for the jump in
  main. The Electron API it rests on (`electron.d.ts` of Electron 45.1.0): `utilityProcess.fork(
  modulePath, args?, options?)`, only after the app's `ready`; the child's `exit` event with the
  exit code, `kill()`, `pid`, `postMessage`, and a `message` event that carries the message itself;
  in the child, `process.parentPort` ("A `Electron.ParentPort` property if this is a
  `UtilityProcess` (or `null` otherwise)"), whose `message` event carries a `MessageEvent` with the
  message in `data`, and whose messages "will be queued up until a handler is registered".
- *A typed protocol, checked on both sides* (`daemon-host/protocol.ts`). Main sends `start`
  (`claudeDir`, `port`, `token`, the auto-accept set, and the kept finishes and running ids, `finishes` and `running`, see "Kept finishes"), `refresh` and `decide` (each with an id
  for its reply), `auto-accept` (the whole set) and `stop`. The host sends `started` (the port and
  the probe) or `start-failed` (the reason), `update` (the daemon's `DaemonUpdate`, as it came),
  `refreshed`, `decided`, `auto-decided` (an auto-accept outcome), `timed` (`onTimed`), `log`,
  `diagnostic` (`onDiagnostic`), `last-hook` (the last hook's time, after a scan that saw a new one),
  `finishes-settled` (the daemon holds no kept candidate any more) and `stopped`. Both sides receive `unknown` and read it through a guard; the daemon's state is
  checked in outline (the arrays and each item's ids), because the host is our own code from the
  same build and the renderer checks every field anyway. The token goes only in `start`; neither
  side logs a message it received, and main logs only the kind of a malformed one.
- *A mirror in main* (`main/daemon-client.ts` `startDaemonClient`). The client keeps the last state
  the host sent, so every handler still reads `state()` synchronously, and its `subscribe` feeds
  `createStateRelay` unchanged (`StateSource`). `decide` became a promise; a reply that does not
  come within `DECIDE_TIMEOUT_MS` (5 s, a bound) is a refusal, so the panel never hangs, and the
  state that follows shows what became of the request. The ordering of the port keeps the old
  ordering: the host posts the state a decision changed before the decision's reply.
- *Auto-accept decides in the host.* `decisionFor` must answer synchronously inside `hold`, so main
  sends the host the set of sessions in the mode on every change, before it allows the waiting
  requests of a session just switched on, and with every (re)start (`createAutoAccept`
  `onSessions`). The host decides with `autoAcceptTakes` (`createHostAutoDecider`) and reports each
  outcome; main counts and logs it as before (`decided`). A request that arrives while a new set is
  on its way is decided by the old set: one switched on that moment waits for the user, one
  switched off that moment is still allowed (logged, not counted). The window lasts as long as the
  one message takes to arrive.
- *A lost host.* When the host ends without a stop, main marks the daemon down, drops the pending
  requests from the mirror (their hook connections died with the host), refuses the decisions that
  waited for a reply, and pushes `daemon:connection` `false`; the overlay shows its disconnected
  state ("kapcsolat megszakadt, újracsatlakozás…" in the status bar) and keeps the session list.
  After `HOST_RESTART_DELAY_MS` (1 s) it starts a new host with the same token and port, at most
  `HOST_RESTART_LIMIT` (3) times within `HOST_RESTART_WINDOW_MS` (60 s); after that it stays down
  until the app restarts, with one line in the log and no toast (a quiet choice, since the native
  prompts work without the app). Since v0.30.0 the overlay kept its reconnecting text then, though
  no attempt followed; now the client's `connection` turns `stopped`, main pushes
  `daemon:connection` `'stopped'` (and again before every `shown` while it lasts, so a reloaded
  page learns it too), and the status bar says that the daemon stopped and the app needs a restart
  ("a daemon leállt, indítsd újra az appot"). The payload stays a boolean for the other two states,
  so a reader that knows only the booleans stays at the `false` that came before
  (`shared/daemon-connection.ts`). A restarted host counts as up after its first scan, and then
  `daemon:connection` `true` reconnects an open overlay without a reopen.
  The new host gets the finishes and the running set main would write at that moment, so the list's
  ✓ marks come back with the reconnect ("Kept finishes").
  While the daemon is down the `daemon:state` request rejects, so a page loaded then waits for the
  daemon instead of showing the stale list as live. The renderer's `connected` follows only the
  connection push once a state came (`useDaemonState`).
- *What Claude Code shows for a request the lost host held.* Its hook connection drops. Measured in
  the spike (§10, "Measured after the spec was approved", 1; Claude Code of 2026-10-08): a hook
  server that stops while holding leaves the native prompt, and "Yes" runs the tool, so the failed
  hook counts as "no decision". The same holds for a hook sent while no host listens (connection
  refused, §8). Not measured again with the host itself.
- *Start and quit.* A failed first start (the port taken, for example) still ends in the startup
  error dialog: `startDaemonClient` rejects with the host's reason. The quit sequence stops the
  host (`stop`, which releases every held request), waits up to `STOP_TIMEOUT_MS`, and ends the host
  (`kill`) if it did not stop in time; a host lost while quitting is not restarted.
- *Logs and `[perf]`.* The host sends its `console` lines over the port (`forwardConsole`) and main
  writes them to its log with the `[host]` prefix. The daemon's `scan` and `broadcast` timings come
  over too, so the `[perf]` line still counts them; its `cpu`, `core` and `loop` are the main
  process's only, so the daemon's CPU is no longer in them.
- *The build.* The host is a second input of the main build (`electron.vite.config.ts`
  `MAIN_INPUT`, `out/main/daemon-host.js`), bundled like main, with the shared code in a chunk under
  `out/main/chunks/`. It imports nothing from `electron`. electron-builder packages `out/**`.
- *Unmeasured until the owner's live run:* that Electron's utility process loads the ES module
  bundle, also from inside `app.asar`, and loads koffi there (the built bundle was run under plain
  Node 26 with a fake `parentPort`: it started the daemon with the native probe and answered the
  protocol); whether the host dies with the main process when main crashes; the restart in the
  running app; and how long a hook waits for the new host (about the delay plus a start).

**An outdated install.** At start-up and after every install or uninstall the main process
compares the hooks in `settings.json` with `HOOK_CONTRACT` (`claude-integration.ts`
`hookInstallState`). If a hook is missing, the tray menu warns: "Integráció elavult, telepítsd
újra" (the integration is outdated, install it again). This only reads the file. (Since changed:
it also warns when `env.CLAUDESWITCHER_TOKEN` is not the daemon's token, since every hook would
then get a 401; the notice names the reason, and since issue #10 the setup window's integration
row shows the same text, `staleAdvice`. An `env` that is not an object gets its own advice, a
hand edit before the reinstall, because the install cannot write the token into it. Since
2026-12-28 the overlay shows the notice too, above its status bar, and also says when the
integration is not installed, `overlayIntegrationNotice`: without it the list looks as if nothing
waited.)

**Excluded sessions** (issue #62). Delete moves a session into a collapsed group at the bottom of
the list; the ids are stored in `config.json`. The decisions:

- *A wait is never hidden.* A session with a pending request, or with a wait the app holds no
  request for (`status` `waiting`), stays in the list with a `kizárt` tag while it waits, and the
  tray and the request toast count it as any session's (`renderer/list-cleanup.ts`
  `inExcludedGroup`). Excluding hides only what is noise: the finish in the tray and the finish
  toast. Otherwise an excluded session could block on a permission prompt nobody sees. (Since
  changed: the search used to skip the group; now it finds the group's rows too, after the other
  matches, dimmed and tagged, so the first match, which the search selects and Enter opens, is a
  session the user did not exclude whenever one matches, `renderer/list-cleanup.ts` `listView`.)
- *An id is dropped only from a complete enough picture.* The daemon's state lists only live
  sessions and does not say whether its picture is complete: it is empty before the first successful
  scan and while the process probe has no snapshot yet (every session counts as dead then), and a scan
  drops a session whose registry file it cannot read at that moment. So an id is dropped only
  after its session has been missing for `EXCLUDED_GONE_AFTER_MS` (10 min) without a break, and an
  empty list counts as no picture and restarts every count (`main/excluded-sessions.ts`
  `createExcludedSessions`). A wrong drop only brings a session back into the list; a stale id
  could hide a later session that reuses the id.
- *Excluded while idle comes back when it runs; excluded while running stays out* (the owner's
  request, 2026-11-23). `exclude` reads the session's status from the daemon's state at the key
  press and stores it with the id (`whileRunning`, `shared/excluded-sessions.ts` `ExcludedEntry`;
  an older file's plain id reads as excluded while idle). Running means any status but `idle`:
  `waiting` counts too (a pending request, a waiting Notification, daemon `notification-types.ts`
  `WAITING_TYPES`, or the registry's `waiting`): the session stands at a prompt of a turn it has
  not finished, so a session excluded there was excluded mid-turn. Excluding a session
  mid-turn says "not this one, even while it works", so its next runs do not undo the choice. The
  return happens in the tray tick (`observe`), before the tray and the notifier read the set, so a
  session that came back counts as any session's in that tick.
- *The returned mark is memory only.* It only says why a row reappeared, until the user first
  jumps to it from the overlay (the `focusSession` handler; a jump that finds no window ends no
  mark, the overlay stays open and says so, since 2026-12-28), excludes it
  again, or its session is gone by the same rule as the excluded ids. After a restart the reason is
  stale, so no row carries it; storing it would add a second file key for a hint.
- *Excluded until a time* (issue #73, the owner's request, 2026-11-23). Shift+Delete (since
  2026-12-03 Shift+Backspace too) opens a bar under the row (`renderer/UntilBar.tsx`) with presets
  and a field for a Hungarian time phrase,
  parsed without AI (`renderer/until-time.ts` `parseUntil`); the preview always shows the resolved
  time as a day and a clock time, and a phrase it does not take (`Nem értem`) or a time gone already
  confirms nothing, so a misread time never hides a session. The renderer resolves the time (epoch
  ms, local time through the `Date` setters, so DST is the platform's); the main process refuses
  one that is not a finite number in the future (`main/excluded-sessions.ts` `excludeUntil`). The
  entry keeps it as `until` (`shared/excluded-sessions.ts` `ExcludedEntry`; an entry without it,
  as v0.26.0 wrote them, is an exclusion without a time). Every key pressed in the bar stays in it,
  because `isTypingTarget` covers its field but not a focused preset, and the decision panel's
  letters would decide a waiting request.
- *After midnight `holnap` gets a warning, and `ma reggel` a button* (the owner, 2026-12-03:
  "hajnali 4 előtt ha holnapot írok akkor jelenjen meg egy warning, hogy már elmúlt éjfél, biztos
  holnap?"). From 00:00 until `NIGHT_ENDS_HOUR` (04:00, `renderer/until-time.ts`) a time whose
  phrase named its day from today with `holnap` or `holnapután` (`UntilTime.relativeDays`, the
  `holnap reggel` preset included) gets a warning line with its weekday and time
  (`midnightWarning`): the user still awake at 01:30 means the coming morning by "tomorrow", and
  the calendar has already moved on. Only those words: a weekday, a duration (`1 óra`, `2 nap`), a
  part of the day or a time alone, and the resets name their time outright, and a rule like "any
  time 24 h away" would warn about `2 nap` too. The warning names the weekday, never `holnap`,
  which is the ambiguous word. It never blocks: Enter still takes the time. In the same hours `ma
  reggel` is the first preset, the same `reggel` clock time `holnap reggel` uses, so Enter on an
  empty field takes it.
- *At the time the exclusion turns into a mark, live or not.* The tray tick's `observe` checks the
  time before anything else, also on an empty list: one tick's daemon picture is no proof that a
  session is gone (an empty list is no picture, and a scan can drop a live session for a moment,
  see above), so the time alone decides. For the same reason a timed exclusion is not dropped by
  the gone rule before its time: its window may stay closed until then (VS Code closed over the
  weekend). Once the mark is there, the gone rule applies to it as to the returned mark, and a
  session that shows up later under the same id is a plain row. The return is quiet (the owner:
  the list and a tag, nothing louder): no toast, and a finish from before the time stays out of
  the tray (`quietFinishes`).
- *The due mark is stored* (`dueSessions` in `config.json`), unlike the returned mark: the time may
  pass while the app is off, and a mark kept in memory only would then be gone at the very start that
  should show it. It ends with the first jump, with the first Delete or Backspace on the row, or
  when the session is excluded again.
- *A row with the due mark goes right below the requests* (the owner, 2026-12-03: "Ami visszajön
  teendővel az a lista tetején legyen a jóváhagyandók alatt, akár más színnel"). The list's groups
  are the marker tones plus one, `due` (`renderer/rows.ts` `GROUP_RANK`, `rowGroup`): after the
  yes/no, the choice and the released requests (a released request still waits at the session's own
  prompt), before the unseen finishes and everything else. The marker stays the session's own: the
  group is the mark's, not a tone, so the tray and every other reader of the marker are unchanged.
  A request outranks the mark: a due row that waits on one stays in its request group. Within the
  group the earliest passed time first (`Row.dueAt`): the one left waiting longest, as among the
  unseen finishes, and an order no activity of the sessions moves. A to-do mark set by hand over a
  due mark hides only the due tag (`list-cleanup.ts` `dueTimes` keeps the time, `dueMarkOf` drops
  the tag), so pressing T never moves a row, as the to-do mark promises. The due tag is yellow
  (`--warning` on its tint, the `due-tag` class): attention, not alarm, and apart from the plain
  to-do tag; not the requests' orange nor the danger red.
- *Delete and Backspace are one key* (the owner, 2026-12-03: "a delete és a backspace legyen
  ugyanaz, azaz ha van rajta pipa leveszi, utána kizárja, shifttel halasztja"). Before, Backspace
  took the ✓ and the due mark off and Delete excluded. Now either key first takes off what marks
  the row (the ✓, `renderer/list-cleanup.ts` `showsFinishMark`, and the due mark, `dueMarkOf`), and
  only a press on a clean row excludes it (`doneKeyAction`): one press never does both, so a
  finished row leaves the list in two presses and the second never undoes the first. A press
  repeated before the reply sees the same row and asks the same again, which changes nothing. An
  excluded row comes back at once, a ✓ or not: in the group the ✓ is no reason to keep it out, and
  a press that only cleared a dimmed ✓ would look like nothing happened. A ◷ row shows no ✓
  (`showsFinishMark` leaves it out, as Backspace did), so its first press excludes it. Shift with
  either key opens the time bar (`isTimedExcludeKey`).
- *The weekly reset is a hand-written key* (`weeklyReset` in `config.json`, read leniently by
  `readWeeklyReset`), not a setting of the setup window (the owner: "mehet helyi configba"). The
  app never writes it; the saves of the settings and of the excluded sessions rewrite only their
  own keys, so it stays.

**The mute mark** (the owner, 2026-12-27: his orchestrator session only passes messages between other
agents; he wants to see its state at the bottom of the list, without its ✓ coming up or turning the
tray green). N on a row (`renderer/mute-mark.ts`). Not a kind of exclusion: an excluded row is out of
sight in a closed group and, excluded while at rest, comes back when it runs, while a muted one stays
in sight and never moves for its own work. A request still brings it up, so it never blocks unseen.
Like a sticky to-do mark it ends only by its key, also after the session was gone for days.

**The to-do mark set by hand** (the owner, 2026-12-03: "A teendőt én egy új gombra tenném ami
váltogatja (akár 3 állapot között: semmi, teendő ami köv. enterre vagy új promptre lekerül, teendő
ami nem kerül le)"). T on a row cycles its session through none, a one-shot mark and a sticky mark
(`renderer/todo-mark.ts`). The decisions:

- *Its own key, T.* The due mark is the app's; this one is the user's, so no other key ends it:
  Delete and Backspace leave it (`doneKeyAction` has no step for it), and an exclusion keeps it. T is
  free: no decision panel letter uses it (`decision-actions.ts` `ACTION_BUTTONS`, checked by
  `todo-mark.test.ts`), nor does the question form. As a single letter that acts at once it gets
  the panel letters' guard (`key-guard.ts` `shortcutAllowed`): not held, not with a modifier, not
  soon after typing in a field, and not right after the overlay appeared or a new request pulled
  the selection to another row (App's `pulledArmedAt`), when a T meant for the row before would
  mark the wrong one. The renderer sends the next state, not a "cycle", so a press repeated before
  the reply sets the same again (`main/excluded-sessions.ts` `setTodo`).
- *An old one-shot mark goes with one press* (the owner, 2026-12-03: an old mark should not take
  two presses of T to clear; he named an age in minutes or a reopened overlay as the test). A
  one-shot mark set before the overlay's current opening goes to none, not to sticky
  (`nextTodoState`, its `markedAt` against App's `shownArmedAt`); within one opening the full cycle
  stays. Only the opening counts, not an age in minutes: the overlay hides when it loses the focus,
  so a mark from an earlier opening is the old one the user meant.
- *The one-shot mark ends with a jump or a new own prompt.* The jump is the due mark's (the
  `focusSession` handler, `acknowledgeReturn`). The prompt is the transcript's
  `SessionActivity.lastOwnPromptAt`, the rule auto-accept counts by (see "Auto-accept per session"
  for why not a `UserPromptSubmit` hook: none is installed, and it fires on turns the user did not
  start). Unlike auto-accept it is compared with the time of the key press (`markedAt`), not with
  the prompt the transcript showed then: the scan reads the transcript every `POLL_INTERVAL_MS`,
  so a prompt sent a moment before the press could show up only after it and end the fresh mark.
  Both times are this machine's: Claude Code writes the transcript's `timestamp` here. The tray
  tick checks it (`observe`), so the mark ends while the overlay is closed too.
- *Kept with the excluded sessions.* The marks live in the same service and the same write as the
  excluded list and the due marks (`todoSessions` in `config.json`, `readTodoEntries`), stored in
  one write with them, and a one-shot mark is dropped by the same gone rule (`EXCLUDED_GONE_AFTER_MS`), each id counted once whatever marks it carries. A one-shot mark of
  an excluded session goes with its excluded id, so one excluded until a time keeps its mark until
  then. A sticky mark is never dropped by the gone rule (the owner, 2026-12-03; `keepsTodo`): a VS
  Code window shut for longer than the gone time would otherwise lose what the user pinned. The
  cost: a sticky mark of a session that never comes back stays in `config.json` (invisible, a few
  bytes) until it is cleared by hand.
- *One tag.* A row with a due mark and a mark set by hand shows only the latter
  (`list-cleanup.ts` `exclusionTags`, `dueMarkOf`): two to-do tags would say the same twice. The
  hidden due mark still ends with the first jump or a new exclusion, and the done key does not
  spend a press on it. The one-shot tag reads like the due tag (`teendő`); the sticky one adds a
  pin (`teendő 📌`); the tooltips tell all three apart. The row's place and the tray do not change.

**Kept finishes** (the owner, 2026-12-07: "legalább a frissítés miatti újraindításoknál megjegyezné az app az állapotokat, hogy mi zöld/kék pipa meg ilyenek"). Every update restarts the app, and it used to lose the list's green and blue ✓ and the tray's green with it: the daemon's `stoppedAt` and main's `finishesSeen` were in memory only. Now they survive a restart. The decisions, in the code's own terms (`apps/desktop/src/main/kept-finishes.ts`, daemon `session-store.ts` `SessionStore.keep`):

- *Main owns the file, the daemon applies the restore.* Main holds both halves already, the mirror of the daemon's state (`stoppedAt`) and `finishesSeen` (seen and cleared, per session and `stoppedAt`), and every quit path runs in main; the host imports nothing from `electron` and does not know `userData`. The restore, on the other hand, needs the snapshot's transcript reading and the store's own clearing rules, and must run before the one state that first lists the session, so the row never shows without its ✓ first. So main reads `finishes.json` at startup, puts the seen and cleared marks into `finishesSeen` and hands the finishes and the running set to the host in `start` (`finishes`, `running`); the store keeps them as candidates and settles them inside `applySnapshot`, before the three rules that clear a `stoppedAt` (a running tool, a working subagent, a registry `busy` or `waiting` after the Stop), so a session that works now loses a restored value in the same pass. A hook that arrives before the first listing (`#endFinish`) drops the session's candidates, so the live event wins over the file.
- *Its own file, strict.* `finishes.json` beside `config.json`, not a key of it: the app alone writes it whole, every few seconds while the user works, and `config.json` holds settings the user edits by hand and is rewritten by a read-modify-write that would then queue behind every settings save. The reader accepts exactly the written shape (version 1, finishes with a mark `unseen`, `seen` or `cleared`, the running ids, and no other key) and otherwise starts without kept finishes with one log line that names the reason, never the content; a wrong mark would show a wrong ✓, and the next write replaces a bad file. A missing file, the first start after the update, is no line.
- *Written coalesced and atomic, once more at the quit.* The tray's one-second tick compares the content with the text last written or waiting (`keptFinishesOf`, `observe`); the first change starts one timer of `KEPT_FINISHES_WRITE_DELAY_MS` (5 s) that later changes do not move, so a change reaches the disk within about six seconds and a list that changes all the time is written at most once per 5 s. Core `writeFileAtomic` (a temp file and a rename), one write at a time, a failure logged once per run. At every way out through `before-quit` (the tray's quit, the update's `quitAndInstall`, the hand-over to another build) `quit-sequence.ts` `setPersist` flushes the newest text beside the daemon stop, within the same `STOP_TIMEOUT_MS`, and quits only after both, so the next build reads a file that is on disk. A Windows shutdown or log-off emits no `before-quit` (Electron's documentation), so no write is tried there: the last coalesced write stands, and the Claude Code sessions end with the Windows session anyway, so none of the finishes could be restored. A crash of main loses at most the changes of the last few seconds.
- *The transcript test, not the file's write time.* A kept finish comes back only while the session's transcript shows no turn after it: `SessionActivity.lastTurnAt <= stoppedAt + KEPT_FINISH_TOLERANCE_MS`, `lastTurnAt` being the `timestamp` of the latest `user` or `assistant` record of the transcript's tail (`transcript.ts` `readActivityFromLines`, the same loop and the same 256 KB tail as `lastEventAt`). Every new turn writes one of them: the prompt, a delivered message or a task notification (`user` records), a tool result, every answer. The transcript's last write time does not do: the tab title records are written again at the end of every turn and a rename writes one without any turn, so it would need a tolerance nobody can justify and a rename alone would drop the marks. `lastEventAt` does not do either, because it also moves with records that are no work. A session that worked while the app was off therefore shows no ✓, as before, and there is no age limit. *Not measured:* the tolerance of 1 s. It rests on the reasoning that `Stop` fires after the turn's last `assistant` record is written, so the record's time is earlier than the daemon's `stoppedAt` (same machine, same clock); agents may not read the owner's transcripts. A tolerance too small only drops a mark that would have held (the old behaviour); one too large could keep the old finish of a session that started and ended a turn within it while the app was off. The live test (`docs/live-test.md`, section Q) measures it: a ✓ that does not come back after a restart would mean the tolerance or the reasoning is wrong.
- *A candidate waits for its session, never for an empty list.* A scan lists a session only once the process probe has a snapshot (the PowerShell fallback's first one can take up to 30 s), so an empty list is no picture (as for the excluded ids, "Excluded sessions"). A candidate whose session is not listed is dropped at the first scan that runs `KEPT_FINISH_WAIT_MS` (two poll intervals, 6 s) or more after the first scan that listed any session; the second poll is the spare for a registry file caught while Claude Code rewrites it. With no Claude Code session running at all the candidates wait, and stay in the file (`keptFinishesOf` carries what the host's start got and the mirror does not list, until `finishes-settled`). Once the store holds none of either kind it reports it once (`onFinishesSettled`, `finishes-settled`), and main carries nothing more. A restored `stoppedAt` is no different from a live one afterwards: the daemon's cleanup compares the time since the `stoppedAt` itself with `UNMATCHED_WAIT_GRACE_MS` (10 s), so an older stamp goes at the first scan that does not list its session, which a registry file caught mid-write can cause (live finishes older than 10 s share it; not changed here).
- *A session that was running at the quit gets a new finish.* The file also holds the running set: the sessions that were not `idle` (`working`, which includes a working subagent, or `waiting`), or that waited on a session they prompted. When such a session is listed again, idle, and its last turn record ends a turn (`lastTurnEnded`, core `cross-session.ts` `isTurnEnd`, so a usage limit's synthetic record counts), and it has no finish by then, it gets one stamped with that record's `timestamp`: unseen, so green. The bounds are the owner's: an old session that was idle at the quit never turns green, and a session whose last record is not a turn end (an interruption, a crash) shows no ✓, as today. The stamp is the record's time because the daemon saw no `Stop`, and that is the closest time the transcript has; it is earlier than the app's start. A finish the session already has (a live `Stop`, or its kept one that still holds) wins. `views` and this step share one rule of idle (`#statusOf`). Known overlap: a session in the running set only because a background subagent worked, whose main turn had ended before the quit, comes back with that old turn end as an unseen finish if no main turn followed: the finish the subagent hid, shown green, never one that did not happen.
- *A finish the restore brings back never toasts.* `createNotifier(startedAt)` toasts a `stoppedAt` only if it is not before the notifier's creation (main's `Date.now()` after the daemon's first refresh): a kept one was set in an earlier run, a new one is the time of a record written while the app was off, and a live `Stop` is stamped with the daemon's `Date.now()` on arrival, later. A toast says "this just happened", and a burst of them after every update would teach the user to ignore them; the list's ✓ and the tray's green show these finishes. The same holds when only the daemon host restarts (`daemon-client.ts` `restart`): the new host gets the finishes and the running ids main would write at that moment (`DaemonClientOptions.kept`), so the ✓ marks come back with the reconnect. A session that was running when the old host was lost and finishes while the new one starts gets a new finish stamped after the notifier's `startedAt` (the record is from the app's run), so it does toast, as a live finish would.
- *Known losses.* `views` masks `stoppedAt` while a session has an active subagent, so a finish hidden behind a running background subagent at the moment of a write is not in the file; the running set brings it back green in the common case. The auto-accept mode stays in memory only. A seen entry whose finish the daemon does not restore is never matched again, as any stale entry before.

**Auto-accept per session** (issue #2). Holding Shift+A on a row for 3 s puts its session into a
mode in which the app allows the session's requests by itself. The decisions:

- *Accept only, and only what the allow button allows.* The mode gives one decision, the plain
  `allow` the panel's allow button sends (`shared/auto-accept.ts` `ALLOW_DECISION`), never a rule
  and never `allow-session-edits`, and it never denies. It takes a `tool` or an `edit` request
  only (`autoAcceptTakes`): never a question or a plan, which need the user's answer; never an
  unreadable request, which the core would refuse anyway; never a released one, which only the
  session's own prompt can decide; and never a command that turns off the sandbox
  (`shared/sandbox.ts` `sandboxDisabled`), which the panel marks red because it is the one field
  that widens what a command may do. What it does not take waits, notifies and colours the tray as
  without the mode.
- *In the main process, before the state.* The daemon asks the mode (`DaemonOptions.autoDecider`,
  the broker's `AutoDecider`) inside `DecisionBroker.hold`, before the broker's first emit. So it
  works while the overlay is closed, and a request it allows is closed before any listener hears of
  it: the broadcast, the toasts and the tray, which all read the daemon's state (the tray tick reads
  `running.state()` once a second and runs the notifier on it), have nothing to show. The broker
  emits once, as resolved by the app, so the session store treats the late `permission_prompt`
  Notification as after any app decision (`LATE_PROMPT_WINDOW_MS`). Deciding in the tray tick
  instead would have let the overlay see the request for up to a second and needed an ordering
  between the decision and the notifier. (Since changed: the decider runs in the daemon host with
  the set main sends it, and main keeps the counts, issue #15, "The daemon host".)
- *Switch-on allows what waits.* Turning the mode on allows the session's waiting requests that the
  mode takes (the owner's choice), through the daemon's `decide`, which checks each again.
- *Memory only.* The set of sessions in the mode lives in the main process (`main/auto-accept.ts`)
  and is empty after a restart: a mode that allows by itself should not outlive the moment the user
  chose it. A session leaves it once it has been gone (not listed, no pending request) for
  `ALLOW_COUNT_GONE_AFTER_MS` (`main/allow-count.ts`; 30 s, ten polls), so the set stays bounded;
  an empty session list counts as no picture, as for the excluded sessions.
- *Shift+A never allows.* The panel's letters lower-case the key (`shortcutFor`), so before this
  change Shift+A allowed the selected request. The letters now skip any key with Shift
  (`key-guard.ts` `shortcutAllowed`), and the hold ignores the key's auto-repeat, so the countdown
  runs from the first keydown.
- *Off at once* (2026-11-28, the owner). Switching on still takes the 3 s hold, because it lets
  requests through unseen; switching off only makes the session ask again, so one Shift+A press on
  a row in the mode does it, without a countdown (`App.tsx` `onKey`). The key's auto-repeat after
  that does nothing, so a held key does not start the hold that would turn it on again.
- *The count since the last own prompt* (2026-11-28, the owner). The `auto N` tag counts the
  requests allowed since the user's last own prompt to the session, not since the switch-on: it
  answers "how much ran unseen since I last told it something". The source is the transcript the
  daemon reads anyway: core `transcript.ts` `readActivityFromLines` keeps the latest own prompt's
  `timestamp` as `SessionActivity.lastOwnPromptAt`, and the rule of an own prompt is the peek's
  (`conversation.ts` `isOwnPrompt`: `origin.kind: "human"` on a `user` record or a
  `queued_command` attachment, not `isMeta`; not a cross-session message, a task notice, a tool
  result or a slash command). Slash commands are left out because most are local ones that tell
  the model nothing: measured 2026-11-28 on 7 days (54 transcripts, Claude Code up to 2.1.332), 42
  of 49 were followed by their `<local-command-stdout>`. The same measurement: all 2 570 human
  `user` records and 137 human `queued_command` attachments had a parseable `timestamp`. The main
  process compares the session's `lastOwnPromptAt` with the prompt the count started at (the one
  shown at switch-on) in every tray tick (`main/auto-accept.ts` `observe`), so the count resets
  while the overlay is closed too, and pushes the change (`autoAcceptChanged`). Transcript time is
  compared with transcript time only, never with the clock. A prompt that a later long turn pushes
  out of the 256 KB tail leaves `lastOwnPromptAt` absent; that resets nothing, because the reset
  happened when the prompt was still at the end.

  A `UserPromptSubmit` hook was the alternative: it fires at once, before the model sees the
  prompt, where the transcript is read every `POLL_INTERVAL_MS` (3 s). It loses on the facts the
  hook documentation gives (https://code.claude.com/docs/en/hooks, read 2026-11-28): the hook
  "also fires on turns Claude Code starts on its own", naming "a message another session sends to
  your main conversation", a background subagent reporting back and a scheduled task, and its
  input has only `prompt` (and `session_title`) beyond the common fields, no origin. So it cannot
  tell the user's prompt from a cross-session message without parsing the prompt text for the
  `<cross-session-message` tag, an undocumented guess. Not documented, and only a live measurement
  could tell: whether it fires for a prompt typed while the session works (the `queued_command`
  case, 137 in the week above), and what `prompt` holds for a peer message. It would also be a new
  hook in `HOOK_CONTRACT` that every user must reinstall, and it blocks the prompt until it
  answers. The transcript gives the origin explicitly, and the few seconds of delay only matter
  for a request allowed between the prompt and the scan that shows it: the reset comes after it,
  so the tag leaves it out.

**App rules** (2026-12-05, branch `feat/rules`). The app's own allow rules per project folder, and
a rules tab in the settings window that shows and edits every permission rule that applies to a
project. The full design, the documentation quotes and the task plan:
`docs/superpowers/specs/2026-12-03-rules-design.md`; what the user sees: `README.md` "Rules". The
decisions:

- *Why the app answers, and not a rule.* Claude Code evaluates the rules of every settings file in
  the order deny, ask, allow, and the first match decides; a more specific rule does not win
  (https://code.claude.com/docs/en/permissions, read 2026-12-03). So the owner's user-level ask
  `Bash(git commit *)` beats a project allow for the same command. A `PreToolUse` allow does not
  bypass an ask rule either; the `PermissionRequest` hook runs exactly when Claude Code is about to
  prompt, and the hooks reference limits its `allow` only by deny rules ("The hook can't approve
  what a deny rule refuses"). The app already decides there, so an app rule answers with the
  panel's plain allow (`shared/auto-accept.ts` `ALLOW_DECISION`): never `updatedPermissions` (a
  rule Claude Code writes would be shadowed by the same ask), never `updatedInput` (which Claude
  Code evaluates against the ask rules again), never `deny`. That the panel's A lets a global-ask
  request through, the owner confirmed live (spec §5, answer 7); an app rule's allow of one, and
  what a deny rule does to the hook, are live tests L1 and L2 (`docs/live-test.md`).
- *Its own file.* `app-rules.json` in `userData` (`main/app-rules.ts`), not `config.json`:
  `loadConfig` answers a broken `config.json` with the defaults, and a settings save rewrites it; a
  permission store should share neither fate with a hotkey. `{ "version": 1, "projects": [{
  "folder", "rules" }] }`, the folder in its display form (core `projectFolder`) and compared by
  `projectKey` (ASCII letters folded only: NTFS keeps some non-ASCII case pairs as two folders).
  Read strictly and failing closed (`shared/app-rules.ts` `readAppRules`): a file that does not
  parse, another version, or `projects` not a list means no app rules, and the store never writes
  that file; a bad entry or rule is dropped with a log line and the rest is used, but a write is
  refused too, since rewriting the file would silently delete the user's hand-written line. Every
  change runs inside core `transformSettingsFile` on the file as read at that moment
  (`backup: false`). The store polls the file's stat every 2 s (`fs.watchFile`), so a hand edit, a
  removed rule included, reaches the daemon host while the app runs; a file broken by hand means no
  rules from then on. Reads and writes run one after the other, so a read never brings back the
  rules from before a write. Main sends the projects to the host with `start` and in an
  `app-rules` message on every change (`daemon-host/protocol.ts`), read there with the same
  reader. An app rule lasts until it is removed.
- *Decided where the auto-accept mode decides.* The host's decider (`daemon-host/host.ts`
  `createHostAutoDecider`) asks the mode first and the app rules second, inside
  `DecisionBroker.hold` before the broker's first emit, so a request a rule allows never reaches the
  list, a toast or the tray (see "Auto-accept per session"). The broker passes the session's
  registry facts (daemon `session-store.ts` `sessionFacts`: `cwd`, `entrypoint`; the third
  argument of `hold`), and stays ignorant of rules. `appRuleDecision` allows only a readable,
  held `tool` request that does not turn off the sandbox, not in plan mode, of a session the
  registry lists whose source does not stand out (VS Code or the CLI), whose registry `cwd` is
  exactly a project with rules (no inheritance into subfolders: Claude Code too reads a project's
  `.claude` from the session's own folder), with the request's `cwd` inside that project, and
  every call of the command matched. **The project is the registry `cwd`, not the request's**: the
  hook's `cwd` follows the agent's `cd`, so a session started elsewhere that `cd`s into the project
  gets no rule, and one that `cd`s out loses it. Whether the registry `cwd` itself stays the start
  folder after a `cd` or `/cd` is not measured (live test L4, `docs/live-test.md`). A session not
  in the registry yet gets no rule. The host reports each allow with its source and rule (`auto-decided`); main logs
  the session, the tool and the rule by its tool name, never the rule's text or the command
  (`appRuleOutcomeLine`, `shared/app-rules.ts` `ruleLabel`).
- *A strict matcher, a subset of Claude Code's* (core `app-rule.ts`, pure, also in `/browser` for
  the editor's preview). When in doubt it refuses the rule or misses the request, and a miss only
  shows the request in the list. Which rules may be app rules (`appRuleProblem`, checked on save,
  on load and again when matching): Bash and PowerShell with a literal prefix and at most one
  trailing `*` (`p *` = `p:*`, `p*`, or an exact command), never the bare tool, wildcard-only
  content, a quote, content that starts with no ASCII letter or digit, or an inner `*`;
  `WebFetch(domain:<host>)`, and `domain:*.<host>` for a host of at least two labels (`*.com` is
  as broad as `domain:*`); the full MCP tool name.
  A single-word prefix and every `domain:*.` rule need a confirmation (`needsConfirmation`: without
  a public suffix list `*.co.uk` cannot be told from `*.example.com`), and so does a project that
  is a whole drive or share (`renderer/rule-editor.ts` `isVolumeRoot`). A Bash command is split by
  `splitStrict`, which returns the calls only when the whole command fits its grammar (plain
  words, `'…'`, `"…"` without `$` or a backtick, the separators `&&`, `||`, `;`, `|` and newline,
  the descriptor duplications, and the one substitution `"$(cat <<'X'` … `X` `)"` with a quoted
  delimiter) and `undefined` for anything else, so a substitution, a redirection, a glob, a
  background `&` or an assignment prefix never matches. Every call must match a rule; the one
  exempt call is `cd` to the project folder itself (the owner's answer, spec §5). PowerShell is
  matched only as one plain call. The grammar in full: the doc comments of `splitStrict` and
  `appRuleMatch`.
- *Saving from the panel.* "Itt mindig" (I, the fourth button of the rule box,
  `renderer/decision-actions.ts` `offersAppRule`) sends only the request's id and the rules
  (`decision:allow-with-app-rule`); main takes the folder from the session's registry `cwd`,
  checks the request, the session and every rule again, saves, and only then decides with the
  plain allow (`main/app-rule-allow.ts`). The save resolves only after the store has posted the new
  set to the host, the decide is posted after that, and the port is ordered, so the host has the
  rule first (the comment on `allowWithAppRule`). A failed
  save allows nothing; a refused decide keeps the rule, which was saved on purpose. A rule saved
  while other requests wait does not allow them: a rule is narrower and lasts, so the user should
  see what is pending (unlike the auto-accept switch-on).
- *The row's count.* The count since the last own prompt moved out of `main/auto-accept.ts` into
  `main/allow-count.ts`, one count per session and source; the row gets a neutral `szabály N`
  tag, not the mode's green (a rule fired, the session is in no mode). On the wire an entry is in
  the mode only while it carries `allowed` (`shared/auto-accept.ts` `AutoAcceptEntry`), so an
  entry with app rule allows only never reads as in the mode.
- *The rules tab and its service* (`renderer/RulesTab.tsx`, `main/rules-service.ts`). It lists, for
  one project, the user file, both project files (on Windows both under `<folder>\.claude\`, §3.6)
  and the app rules, by kind in Claude Code's order. Its guarantees:
  - *Only the lists leave main.* The user file holds the hook token in `env`, so the reply carries
    only core `readPermissionLists`' lists and a state per file; a parse error is shown by line and
    column only, because Node's `JSON.parse` message quotes the file's text.
  - *Only known folders.* Main reads and writes only for a listed session's registry `cwd`, an app
    rule's project, or a folder its own dialog returned in this run. That limits where the app
    writes, not what: any valid rule can be added to a Claude Code file from the tab, which is its
    purpose.
  - *Only the touched list changes, and only in Claude Code's own form.* An edit is applied inside
    `transformSettingsFile`'s transform to the file as read then (a `remove` or `replace` of a rule
    no longer there refuses with `changed-meanwhile`). `requireCanonical` refuses, on that same
    read, a file that is not exactly `JSON.stringify(value, null, 2)` plus a final line end, LF or
    CRLF throughout (core `permission-lists.ts` `isCanonicalJson`; measured: Claude Code writes the
    user file so, not measured for a project file), so the rest of the file stays byte-identical
    and a hand-formatted file is only shown, with a button that opens it. A format-preserving JSON
    editor was rejected: a dependency and a second parser for a form Claude Code does not produce.
  - *Never a new user file.* `requireExisting` refuses to create `~/.claude/settings.json` (missing,
    it means the integration is missing too), on the same read. A missing project file is created
    by an add, with its `.claude` folder, which the service makes and removes again if nothing was
    written. The user file keeps the one-time backup; the project files get none (it would show in
    `git status`). A project file that is the user file (a session in the home folder) is treated
    as the user file.
  - *Why it still asks.* `renderer/rules-view.ts` checks every allow rule of the three files
    against every ask and deny rule with core `ruleCovers` and says which rule gets in the way,
    offering an app rule for a covering ask.
- *Opening it from the overlay.* Ctrl+, (by the character, `event.key`, so the printed comma on
  any layout; the US position only as a fallback for an IME key) and R on a row
  (`renderer/settings-keys.ts`, with the panel letters' guard) ask main over
  `overlay:open-settings` and `overlay:open-rules`; the renderer sends a session id, never a path
  (`main/overlay-open.ts`). The overlay is not dismissed: it hides on the blur, since a dismiss
  would give the focus back to the previous window instead of the setup window. The setup window
  learns the tab to show over `setup:view` (a new window asks for it) or the `setup:show-view` push,
  and reports its tab over `setup:tab` so main can set the width (Electron cannot resize from the
  page).
- *Security.* The guards, risk by risk (an over-broad rule, a compound command, a hidden
  substitution, a redirection, env prefixes and wrappers, option tricks, a spoofed `cwd`, symlinks
  and `subst`, headless runs, the sandbox, plan mode, a deny rule, a compromised renderer, the
  token, two writers, a broken file): spec §3. Accepted there: a junction inside the project counts
  as inside, and `git commit --amend` matches `Bash(git commit *)`, since the rule is as wide as it
  reads.

**The GUI's languages** (issue #8, 2026-11-30). Every text the user sees is a message of a
language file, and every language is one: the built-in `hu.yml` and `en.yml`
(`apps/desktop/src/languages/`) and the user's own `<code>.yml` in `userData\languages` go
through the same loader (`main/language-file.ts` `parseLanguageFile`). The decisions:

- *YAML, flat keys, every value text.* `name:` and `messages:`; a key such as `setup.save` maps to
  a text, or to plural forms picked by `{count}` with `Intl.PluralRules` (`other` required,
  Hungarian uses only it). YAML's failsafe schema reads every value as text, so `yes` or `12` stay
  words. Placeholders are `{name}`. Nothing more: no nesting, no formatting syntax.
- *The built-ins are checked at build time.* The Vite plugin in `electron.vite.config.ts` fails
  the build (and so `pnpm verify`) on a file that does not parse, a key set or a key's
  placeholders or plural shape that differ from `en.yml`, a malformed plural, an en or em dash in
  `hu.yml`, and a `message-keys.ts` that is not what `en.yml` gives. That file types `t`, so a key
  that does not exist fails the type check.
- *A custom file never breaks the app.* It is read at run time: an invalid one is skipped with a
  log line, a missing message (or one with a placeholder the app does not fill in) is English, an
  unknown key is ignored and logged once. `example.yml`, every message in English with a header
  on how to use it, is written again at every start.
- *The language follows the system by default.* `system` takes the first of
  `app.getPreferredSystemLanguages()` (Electron: "The user's preferred system languages from most
  preferred to least preferred", `GlobalizationPreferences` on Windows) whose tag, or primary
  subtag, is an available code; else English, the reference language, which has every message. Not `app.getLocale()`, which Electron's
  `electron.d.ts` calls the application locale and points to `getPreferredSystemLanguages` for the
  user's language. The setting is never asked on the first run (`NEVER_ASKED`), so an update that
  added it opens no window.
- *One active language per process.* `t` (`shared/i18n.ts`) reads it. The main process sets it
  (`main/languages.ts`), the renderer cannot read files, so each page gets it over IPC before its
  first render and as a push on every change, and keys its content with it, so a switch draws every
  text again without a restart. The tray menu is rebuilt, its tooltip follows on the next tick, and
  later toasts and dialogs use the new language by themselves.
- *The core and the daemon stay free of GUI text.* Their refusals of a decision carry a code and
  an English reason for the log (core `decision-response.ts`, daemon `decision-broker.ts`); the
  daemon host adds its own (`hostRefusal`), and the main process turns the code into the active
  language's text (`shared/decision-refusal.ts` `refusalText`) before the panel shows it.

### Tab focus (tab focus milestone): without an extension of our own

The Claude Code extension's URI handler (2.1.304, read from its code):
`vscode://anthropic.claude-code/open?session=<sessionId>` → `claude-vscode.primaryEditor.open`
→ if the session has a tab, `reveal()`; if the sidebar holds it, it shows it there; otherwise it
opens a **new** tab. Measured (2026-10-21): the URI goes to the **topmost, most recently active**
VS Code window. If that is the session's window, it switches to the right tab (even when VS Code
is not in the foreground); if it is another one, a new tab opens there.

So the app (`focus-window.ts`, `tabFocusUri`) first brings up the window (the monitor milestone's
path), and sends the URI (`shell.openExternal`, after a wait of about 200 ms) only if the window
came up verified through the `pid` path, or through the `code <workspaceFolder>` path (not after the
`tab` path below, whose window shows the tab already); the `code`
call with the `cwd` (possibly a new window) and a failed focus are excluded. Since 2026-10-25 the
CLI runs without `-r`, and for a session known not to be `claude-vscode` it does not run at all
(the reasons: `focus-window.ts` `codeCliCommand` and `focusWith`). Only for an
`entrypoint: claude-vscode` session, only for a UUID, and only with the "Ugrás a pontos
Claude-tabra" tray checkbox on. If any condition is missing, the behaviour is the monitor
milestone's: the window only.

When VS Code handles the URI, its window takes the focus. Reported by the owner on 2026-11-20: after
a jump to a tab that was in front already, they opened the overlay again, and it closed by itself a
moment later. So after the wait the app reads the foreground window once more, and sends the URI
only if it changes something: not when the window shows the session's tab already (the match of
the seen watch, `seen-elsewhere.ts` `showsSessionTab`, so only where the user's `window.title` shows
the active editor), and not when the overlay is open again. An overlay opened while a sent URI is
still on its way still closes. The app logs, after every jump to a tab, how many ms passed until the
window showed it (`[focus] the tab of session …`, for at most `SEEN_JUMP_HOLD_MS`), which also
bounds the hold of the seen watch.

Measured from that log (0.16.2 and 0.17.0, 2026-11-20 and 2026-11-21, 56 jumps): in 51 the tab was in
front already, 1133 to 1288 ms after Enter, and the URI was not sent; in 5 the URI switched the tab,
which was in front 1701 to 1830 ms after Enter, so VS Code took about 0.35 to 0.5 s after the URI was
sent. The slow part was the window: the owner's 11 lock files all name one VS Code pid, so
`findMainWindow` never found a single window, and every jump ran `code <workspaceFolder>` (`code
--version` alone took 467 to 543 ms, three runs). So the jump now first looks for the one window of
that process whose title shows the session's tab (`focus-window.ts` `byShownTab`, the seen watch's
`showsSessionTab`), brings it up, and sends no URI (`FocusOutcome` `tab`). It decides only when
exactly one window matches; with a `window.title` that does not show the active editor nothing
matches, and the jump goes on to the `code` CLI as before. The app logs each jump's path and time
(`[focus] session …: window by <outcome> in N ms`). A held Enter started six jumps to one session
within 0.4 s in the same log, so a jump requested while one runs is dropped.

There is **no** decision surface in the VS Code window (decision of 2026-10-20): the native prompt
is visible there anyway, and a second surface would only be a duplicate and a source of errors.

### Idle CPU (measured 2026-11-21)

The installed app's processes over 60 s, idle, the overlay closed (PowerShell `Get-Process`, the
change of the CPU time): main 4.48 s, renderer 0.13 s, GPU 0.02 s, utility 0.02 s. So the main
process, which runs the daemon in process, used about 7.5% of one core all the time. Explained:

- **The scan** (`scanner.ts` `scanSessions`, every `POLL_INTERVAL_MS`, 3 s), measured with
  `scripts/measure/scan-cost.mjs` over 16 running sessions: about 95 ms CPU per round. Per session
  the search (`findTranscriptPath`) took 0.8 to 3.7 ms, the read (`readTranscriptActivity`) 0.9 to
  3.6 ms on transcripts of up to 235 MB, and the subagent listing 0.2 to 7.5 ms on folders of up to
  324 files, each of them `stat`ed. About 1.9 s per minute.
- **The process snapshot** (`process-probe.measure.test.ts`): 16.5 to 19.0 ms for 759 processes, one
  per scan (`PROBE_TTL_MS`, 2 s, is shorter than the poll), about 0.36 s per minute.
- Besides the poll, only the start (`index.ts` `startApp`) and the lifecycle hooks (`daemon.ts`
  `onLifecycle`) start a scan, and the tray tick sets its image and tooltip only when they change
  (`tray.ts` `setState`).

About 2.3 s per minute were left unexplained, and the rest of the main process cannot be measured
outside the running app: that is what the `[perf]` line (below) is for.

**The transcript cache** (`transcript-cache.ts` `createTranscriptCache`, one per daemon). Per
session it remembers the transcript's path, its size and last write (`mtimeMs`) and the activity
read from it. The next scan costs one `stat` of that path: the same size and last write give back
the remembered activity, a change reads the file again, and a failed `stat` (moved or deleted)
searches again. This is exact because `readActivityFromLines` depends only on the lines it gets: no
clock, no other session. Decisions:

- The `stat` comes before the read, so a write in between leaves an older version in the entry and
  the next scan reads again.
- An empty activity is not remembered: `readTranscriptActivity` returns `{}` on a read error too,
  and a remembered failure would last until the next write.
- A session the scan no longer lists is forgotten after the scan (`retain`), so the cache holds only
  live sessions.
- The subagent listing is not cached. A subagent appends to its own file, which changes neither the
  main transcript nor the folder's last write (measured 2026-11-21 on `C:` and `P:`: an append left
  the folder's `mtimeMs` unchanged, a new file changed it). Without a signal, every file is `stat`ed
  on every scan, as before, so a running subagent shows within one scan.
- **The task cursor** (background tasks, 2026-12-09). The tasks of a session's current process are
  read from the same transcript, but they need more than the entry holds, so each session has a
  cursor in a map of its own: the transcript's path, `since` (the registry's `startedAt`), the byte
  `offset` after the last complete line read, the `TaskTracker` that folded the lines before it, and
  the file version of its own read (an empty activity is not remembered in the entry, but a cursor
  must be). With the same path and the same `since`, an unchanged file reads nothing; a changed one
  reads only the lines appended after the offset (`readAppendedLines`, pre-filtered by
  `mayConcernProcess`) into the tracker. Another path, another `since` (the session's process
  restarted), a file shorter than the offset (replaced) or a failed read start anew with
  `readProcessRecords`, a read back to `since` (the first scan after the daemon starts costs one
  per session). `retain` drops the cursors with the entries. This is exact for an append-only file:
  the tracker sees every line once, in order, whether they came in one read or in many. An unchanged
  scan still costs one `stat`: the version from the activity check is reused for the cursor.
- A known difference: if a second file of the same session appeared in another project folder
  while the remembered one still exists, the cache keeps the remembered one, where the search would
  take the first folder in `readdir` order.

After (2026-11-21, the same 16 sessions, `node scripts/measure/scan-cost.mjs 30 plain` and
`node scripts/measure/scan-cost.mjs 30 cached`, three runs of each, the mean of rounds 2 to 30):
without the cache 95 to 96 ms CPU and 59 to 63 ms wall per round, with it 39 to 43 ms CPU and 13 ms
wall, so about 1.9 s down to 0.8 s CPU per minute. Nearly all that is left is the subagent listing:
the same cached rounds without it took 1 ms. The CPU is above the wall time because
`process.cpuUsage` counts every thread, the `stat` calls of the thread pool and the garbage
collector's included.

**Not re-measured since the task cursor.** The numbers above are from 2026-11-21, before the
background tasks. They were not measured again: what the code does is that an unchanged transcript
still costs one `stat`, a changed one costs its appended lines pre-filtered by `mayConcernTasks`
(the measurement of 2026-12-09 gave about 1.3 ms per MB, and 354 ms for the largest whole transcript,
264 MB, once per session per daemon start), and the first scan reads one backward window per session.
`scripts/measure/scan-cost.mjs` has a task column (the number of running tasks and the median read in
ms), so the cost can be measured again on the real `~/.claude` by its owner.

**The `[perf]` line** (`main/perf-log.ts`, a first piece of issue #11's counters). Every
`PERF_LOG_INTERVAL_MS` (10 min) the main process logs one line of `key=value` fields
(`formatPerfLine`) about the period since the last one:

- `period`: its length. `cpu`, `user`, `system`: the process's CPU time (`process.cpuUsage`, every
  thread of the main process, not the renderer's or the GPU's). `core`: `cpu` as a share of one
  core. `loop`: the share of the time the main thread's event loop was busy
  (`performance.eventLoopUtilization`); `cpu` well above `loop` means work off the main thread
  (the thread pool's file system calls, the garbage collector).
- Per periodic job `<name>=<runs>/<ms>ms`, the runs and their summed time (`performance.now()`):
  `scan`, the daemon's `refresh` that scanned, its wall time (asynchronous, so it includes waiting
  and other work in between); `broadcast`, the daemon's state broadcast (building the state,
  `JSON.stringify`, the comparison with the last state and the calls of its `subscribe` listeners;
  until issue #14 the send over the hub), counted also when the state is the same as the last one
  and not sent, with the average length of the serialised state in UTF-16 code units (`/<chars>ch`); `tray`, the tray tick (`index.ts` `syncTray`) without its notifier part;
  `notifier`, that part (`notifier.observe` and the toasts it shows); `seen`, the seen watch's poll
  (`watchSeen`). The daemon reports its two through `startDaemon`'s `onTimed` option. (Since
  issue #15 the daemon runs in its host process, which sends these two over: `cpu`, `core` and
  `loop` are the main process's only, so they no longer include the scan's CPU, "The daemon host".)

The timing adds two `performance.now()` calls and a few additions per run.

### Diagnostics (issue #11)

When Claude Code renames a field, the app silently shows a wrong picture. The rest of issue #11
makes that visible: counters, a `[diag]` line beside `[perf]`, and a status submenu in the tray.

**The counters, each counted where it happens.** The daemon reports an event at its source
(`DaemonOptions.onDiagnostic`, `packages/daemon/src/diagnostics.ts` `DiagnosticEvent`), its host
sends it over (`diagnostic`), and main counts every event in one place, `main/diagnostics.ts`
`createDiagnostics`:

| Counter | Where it happens | Logged on its own |
|---|---|---|
| `dropped`: registry files the scan could not use | daemon `scanner.ts` `readRecords` (not JSON, or `parseSessionRecord` gave `null`; a file deleted between the listing and the read is not one), once per file while it stays unusable (`createRegistryWatch`) | no |
| `unknownTypes`: `Notification` hooks of a type the app does not know | daemon `daemon.ts` `onNotification`, against `notification-types.ts` (every type Claude Code 2.1.332 sends, read from its bundled `claude.exe` on 2026-12-01) | each type once per run, by name |
| `newVersions`: a Claude Code version seen first | daemon `createRegistryWatch`, from the live sessions' registry `version` after every scan; main counts a version once per run, across host restarts | each version once per run |
| `unacked`: a decision of the app (the user's or auto-accept's) that Claude Code did not acknowledge within `ACK_TIMEOUT_MS` (10 s) | daemon `ack-watch.ts` `createAckWatch` | each one, with the session and the tool's name |
| `closed`: why a held request ended | daemon `decision-broker.ts` `onClose` (`decided`, `auto-accepted`, `answered-elsewhere`, `tool-ran`, `turn-ended`, `subagent-stopped`, `session-ended`, `client-closed`, `released`, `session-gone`, `shutdown`); main `daemon-client.ts` for `host-lost` (a request the mirror held when its host was lost) | no |

- *Acknowledged.* The issue asked for "no `PostToolUse` or `Stop` within 10 s". A tool the app
  allowed may run longer than that, and no hook comes until it ends, so that alone would count
  every long command. The watch takes any hook of the session that comes only after the prompt was
  answered (`PreToolUse`, `PermissionRequest`, `PostToolUse` and `PostToolUseFailure`, `Stop` and
  `StopFailure`, `SubagentStop`, `SessionEnd`), and, when the time is up, a registry `status` that
  changed after the decision (`statusUpdatedAt`, §3.1). Not the `Notification`: its
  `permission_prompt` comes about 6 s late even for a request the app decided
  (`LATE_PROMPT_WINDOW_MS`). That the registry's status changes at an allow is
  measured since (2026-12-27, §3.4). Not measured: how often a real decision ends up counted.
- *A released request counts twice:* once as `released` (its hook got the empty 200), and again
  when its row closes, by that reason. The status submenu shows the releases apart.
- *No secret, no command.* An event carries kinds, reasons, Claude Code's own type and version
  names (cut to 64 characters, `diagnosticText`), and at most a session id and a tool's name.

**The `[diag]` line** (`formatDiagLine`): every `PERF_LOG_INTERVAL_MS`, right after `[perf]`, the
counts of the period since the last one, for example `[diag] dropped=0 unknownTypes=1
newVersions=1 unacked=0 closed=decided:3,tool-ran:2,released:1` (invented numbers). `closed`
lists only the reasons with a count, in the order above, `0` when none. A period whose counts are
all zero writes no line. The quit writes one more line, so the last period's counts are not lost.

**The status submenu** (`main/status-lines.ts` `statusLines`, tray "Állapot"), read-only lines
computed on the tray's one-second tick, the menu rebuilt only when a line changed (`tray.ts`
`setStatus`):

- the daemon host: running with its pid, down with a restart to follow, or stopped for good after
  its restarts, which then needs an app restart (`DaemonClient.connection`), and the restarts so
  far (`restarts`);
- the process probe the host got: native, or the PowerShell fallback;
- the integration (`readHookInstallState`, read only): installed with the token matching, the token
  not matching, outdated (a hook missing), not installed, or `settings.json` unreadable; read again
  every `INTEGRATION_RECHECK_MS` (60 s) from the tray tick, so a change made outside the app shows;
- the age of the last hook that passed the token check (the daemon's `lastHookAt`, sent after a
  scan) and of the last scan (the heartbeat), in whole minutes or hours, so the line, and with it
  the menu, changes about once a minute;
- the Claude Code versions seen since the start;
- the counters since the start, the closed requests without the releases, and the releases.

## 8. Error handling

The guiding principle: **an error of the app must never block a session.**

- The daemon is not running / the port is taken / a crash → connection refused → the native flow,
  unchanged. **Measured** (§10): it works exactly as without the hook.
- An Electron restart or crash with suspended decisions → the connections die → **measured:** the
  native prompt stays and can be answered, and Claude Code does not take it as a deny. So an error
  of the app never denies a command. The loss of the daemon host alone drops the connections the
  same way (not measured with the host itself); main restarts it a limited number of times (§7,
  "The daemon host").
- **The app may not decide blindly on a question or a plan**: for `AskUserQuestion` it gives
  `allow` only with the options the user chose, and for `ExitPlanMode` it never gives `allow`. A
  wrong classification thus means at most a needless row, not a question let through without an
  answer.
- **An unknown `sessions/*.json` schema after a version change** → if a required field (`pid`,
  `sessionId`, `cwd`, `startedAt`) is missing or has the wrong type, `parseSessionRecord` returns
  `null`, and the scanner **drops the record**, without logging: the session does not appear in the
  list. There is no unknown status (`SessionStatus` is only `waiting`, `working`, `idle`). Approving
  still works, because it rests on the hook's `session_id`, not on the registry: the held request
  shows as a row of its own (`rows.ts`, orphan rows). A deliberate layering: the failure of the
  fragile discovery does not take the stable part with it.
- A settings file that does not parse → we do not write, we show an error; the Allow still goes
  through.
- Single instance: the second instance only brings up the overlay. (Since changed: this holds for
  the same build; a different build offers to close the running one and take over,
  `instance.ts` `instanceAction`, `index.ts` `handOverOrQuit`.)

## 9. Testing

- **`core`**: unit tests, fixture based, with anonymised snapshots of the real `sessions/`, `ide/`
  and transcript files (including the 20 orphaned lock files and the pid collision). The
  `DecisionModel` with a table test, with **the real payloads recorded in the spike** as fixtures
  (Bash, Write, Edit, WebFetch, MCP, AskUserQuestion, ExitPlanMode, subagent).
- **`DecisionBroker`**: concurrency: an app and a native decision at the same time; a native
  decision from `PostToolUse` and from `PostToolUseFailure`; the end of the turn from
  `Stop`/`SessionEnd`/`SubagentStop`; the hook client aborting (native No/Esc, §3.4); the release
  at 590 s; a click after the release; parallel calls with the same input in the same session, the
  main agent and a subagent paired separately. The next `PreToolUse` does **not** close a row (§7).
- **`HookServer`**: a contract test against the **measured** hook JSON schemas (not the documented
  ones: in the monitor milestone relying on the documentation led to a wrong field name).
- **Acceptance test**: modelled on the spike's scenario, run live.

## 10. Spike: measured (2026-10-08)

In a throwaway test project, with project-level hooks, without touching the running sessions or
the global configuration (the one exception is K5: a harmless test rule in the global file,
removed afterwards, the file bit-identical to the backup). The tool and the full results:
`spikes/m2-permission/` (`RESULTS.md`).

| Original question | Result |
|---|---|
| 1. What does `PermissionRequest` run for? | Bash, PowerShell, Write, Edit, WebFetch, MCP, AskUserQuestion, ExitPlanMode: all of them. Folder trust did not come up |
| 2. After a release, a native prompt: does it wait? | The prompt is visible **from the start**; after a release it stays answerable |
| 3. Does it take the prompt away from Remote Control? | **No** |
| 4. Timeout > 600? | Not measured: without the lease model it is not needed |
| 5. claude.ai session URL | Not measured: a question for the tab focus milestone / a QR code |

**For the new needs** (the user's decision: questions and plans should be answerable from the app
too; a machine level rule with an editable preview): answering a question ✅, rejecting a plan with
feedback ✅, **approving a plan ❌** (a plain `allow`, `allow`+`setMode`, and a `PreToolUse`
`allow`: in all three cases the approval window stayed; this matches a reported Claude Code bug),
a rewritten rule at project and machine level ✅.

**Measured after the spec was approved (round three):**

1. **Safety ✅:** if the hook server is not running, or stops while holding, the native prompt
   stays, and on "Yes" the tool runs. Claude Code takes the failed hook as "no decision".
2. **The question answer format:** free text ✅ (shown under "Other" in the UI). Multi-select: as
   an array the session understands it correctly, but the UI shows it as "Other"; the approve
   milestone sends the documented text joined with `", "`, and the acceptance test checks it.
3. **An answer from the phone ✅:** `PostToolUse` arrives with the answer and the `tool_use_id`,
   so the daemon can close the row.

## 11. Milestones

**Monitor milestone (read-only). ✅ Done (2026-10-08), in daily use.** Discovery, status, the
`Notification` hook with the prompt's text, jumping to the window (`code -r` for a VS Code process
with several windows; since changed: the CLI runs without `-r` since 2026-10-25, see §7 and
`focus-window.ts` `codeCliCommand`), a configurable hotkey, tray + overlay, lossless install and
uninstall. Limits: they do not work in the extension (§3.5). Session discovery proved stable in
daily use (14 sessions, with correct window choice even with one shared VS Code pid).

**Approve milestone. ✅ Done (2026-10-20).** Built: allow, deny with a reason, project and machine
level rule, answering a question, rejecting a plan; the acceptance test (cases A to M) ran.
Follow-up fixes: status dots, the Remote Control dot, a button row fixed at the bottom, selecting
the oldest waiting session (with optional automatic hiding), the fixes from the whole branch's
review, and after a restart the registry-based waiting state (§3.1). For a file write (Write, Edit,
MultiEdit, NotebookEdit) the panel shows a preview: the new content, or `-`/`+` lines (the "diff
summary" of §5), with a size limit.

The original plan: the `PermissionRequest` + `PreToolUse` + `PostToolUse` hooks, `DecisionModel`,
`DecisionBroker`, the overlay's decision surface (the table in §5): allow, deny with a reason,
project and machine level rule with an editable preview, answering a question, rejecting a plan
with feedback. The first step was measuring the open points of §10. The never-firing
`SessionStart` HTTP hook is dropped from the monitor milestone's install (the uninstall still
recognises and removes the old entry).

**Tab focus milestone. ✅ Done (2026-10-21), without an extension of our own.** Reading the code
before measuring found Claude Code's own URI handler (§7, "Tab focus"); measured live, after the
right window is brought up it switches to the exact tab. The planned companion extension was
therefore dropped; the decision surface inside VS Code had already been removed (2026-10-20).

~~**Next:** reading the subagent transcripts (`subagents/agent-*.jsonl`).~~ Done (2026-10-21,
`0eee9b1`): the row shows the running subagent's current step too.

**The full repository review (2026-10-25) and its fixes.** ✅ The first six rounds of fixes are
done, the seventh (the Electron upgrade) is next. (Since changed: the Electron upgrade is done,
Electron 45, see §4 and `apps/desktop/package.json`.)

## 12. Risks

| Risk | Impact | Handling |
| --- | --- | --- |
| The `sessions/` and `ide/` formats are undocumented and can break on a version change | the list breaks | §8 layering: approving does not depend on it; schema validation, graceful degradation |
| The hooks go into the global `~/.claude/settings.json` → they affect every session | a wider blast radius than the app | the native prompt lives while the hook is held (§3.4); a stopped or crashing daemon, as measured, neither blocks nor denies (§8) |
| ~~The interception takes the prompt away from Remote Control~~ | — | measured: it does not (§3.7) |
| A statusLine hides the footer's key hints | the terminal loses `esc to interrupt`, `? for shortcuts` | only on request (the setup window's checkbox), and the line it prints is useful by itself: the model and the limits (§3.5) |
| A too broad rule is added at project or machine level | a lasting, unintended permission | the rule appears editable, and the machine level asks for a separate confirmation |
| An app rule allows more than the user meant | commands run unseen in that project | a strict subset of Claude Code's matching, broad forms refused or confirmed, VS Code and CLI sessions of the exact project folder only, no deny lifted ("App rules" in §7; the rules design §3) |
| The app "allows" a question without an answer | the session goes on with a wrong assumption | the `DecisionModel` gives `allow` for a question only with a chosen option |
| Undocumented behaviour changes with a Claude Code update | a feature breaks silently | the raw hook log (`CLAUDESWITCHER_HOOK_LOG`) shows it quickly; the contract tests rest on the measured payloads |

## 13. What we deliberately do not build

- Remote Control as a transport (cloud, an undocumented client protocol).
- Using the `messagingSocketPath` named pipe (an undocumented peer protocol; it would be good for
  sending prompts, which is not a goal).
- An auto-approve / turbo mode. If it is ever needed, its place is the `DecisionBroker`.
- Starting or stopping sessions, sending prompts. Claude Code does not take a prompt from outside
  as the user's (§3.9). Stopping a background Bash task from the details view is not stopping a
  session: it ends one process tree of a running session after the owner's confirmation, the session
  goes on and may take one more turn (§3.3, "Background tasks"). PowerShell tasks and subagents are
  not stopped, and nothing stops a task without that confirmation.
- Cross-platform support.
