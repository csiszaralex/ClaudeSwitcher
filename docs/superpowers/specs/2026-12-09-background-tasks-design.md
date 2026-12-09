# ClaudeSwitcher: show a session's background tasks, look into them, and stop one

Branch: `feat/background-tasks`, from `main` at `fcfcdd2` (v0.39.0). A design and a task plan, written before the code, for a builder who knows TypeScript but not this repository. Every claim about the code names the symbol it rests on; every claim about Claude Code names the measurement in §2; what is not measured says so.

## Why

The owner, 2026-12-09 (paraphrased): a session that finished its turn but still runs something in the background (a background Bash such as a dev server, or an async subagent) looks the same in the list as one that is really done. He wants to tell them apart, look into what runs, and ideally stop a script.

Decided with the owner before this spec:

1. A ✓ row whose session has background tasks running shows a grey tag "háttér N". The tray is unchanged.
2. A details view opens with → from the peek (Space) or with → directly on the row. Per task: its command (or the subagent's description), its run time, and the last ~20 lines of its output.
3. The app does not try to tell "a dev server that runs for long, the work is done" from "the agent waits for the script". The details view lets the owner see which is which.
4. Stopping a task only if its process can be identified reliably, measured first, read only.

## 1. Goals and non-goals

**Goals.**

1. Know, per live session, which background tasks of its current Claude Code process still run: Bash and PowerShell commands started with `run_in_background`, and async subagents (§3).
2. The grey `háttér N` tag on the rows whose turn is over (✓ green or blue, ○, ◷; §5).
3. The details view (§6): every running task with its command or description, its run time, and the last 20 lines of its output, refreshed every second while open.
4. Stopping a running Bash task from the details view, with a confirmation and a log line, behind the guards of §7.3. A separate task of the plan (§11, task 4).

**Non-goals.**

- No classification of a task as "a server" or "work the agent waits for" (decision 3; the measurement in §2.3 shows why it cannot be read from the records).
- The tray, the toasts, the list's order and the ✓ colours stay as they are. A session with running tasks still gets its "végzett" toast and its green tray share (decision 1).
- Monitor tasks (the `Monitor` tool, 30 starts in the measured transcripts against 1 811 background starts) are not shown: they write no output file, and they end by their own `timeoutMs`. Background tasks started inside a subagent's own transcript (9 starts in 1 286 subagent files) are not shown either.
- No stop for PowerShell tasks and async subagents (§7.4).
- A task stopped from Claude Code's own UI leaves no record in the transcript (Claude Code says so itself, §2.4), so the app keeps showing it until the session's process ends. Not fixed here; the live test measures it (§10, step T6).

## 2. What was measured

Read only, 2026-12-09, on the owner's machine: 171 main transcripts and 1 286 subagent files under `~/.claude/projects` (records from 2026-07-21 to 2026-12-09, Claude Code 2.1.215 to 2.4.0), the registry files under `~/.claude/sessions`, the output files under `%TEMP%\claude`, and one process snapshot. The scripts are in `.superpowers/sdd/2026-12-09-background-tasks/` (not committed; they print counts, key names and redacted shapes, never content): `bgprobe.mjs` (record shapes), `bgtasks.mjs` (starts, ends, byte distances, output files), `bgend.mjs` (how each task ended, Claude Code's note texts), `bgprocs.mjs` and `bgmatch.mjs` (the process snapshot), `bgsince.mjs` (bytes since the process start). Each runs as `node <script> <path>` with the paths at its top.

This corrects the earlier measurement the brief quoted ("254 ended with a task-notification, 305 never ended"): that script counted only `user` records and only Bash, and it did not know that `TaskStop` ends a task without any notification.

### 2.1 The records

Invented values throughout; the shapes are the measured ones.

- **A Bash or PowerShell start.** An `assistant` record's `tool_use` block, `name` `Bash` or `PowerShell`, `input` with `command`, and optionally `description`, `timeout` and `run_in_background: true`. Its `tool_result` comes in a `user` record whose top-level `toolUseResult` has `backgroundTaskId` (a 9-character lower-case id such as `k3v9q2xw7`), and for some versions `backgroundOutputPath` (equal to the path in the text: 26 of 26 here, 34 of 34 in a recount of 2026-12-09 over 174 transcripts). The result's text: `Command running in background with ID: k3v9q2xw7. Output is being written to: <path> …`. Of the 828 such results, 663 belonged to a `tool_use` with `run_in_background: true` (585 Bash, 78 PowerShell); the other 165 (131 Bash, 34 PowerShell) were foreground calls Claude Code moved to the background later: 161 after their timeout (`toolUseResult.timedOutAfterMs`, the text `Command did not complete within its 120s timeout and was moved to the background …`), 2 by the user (`backgroundedByUser`), 2 to deliver a message (`backgroundedToDeliverMessage`). So the start is the result's `backgroundTaskId`, never the `tool_use` flag. (Recount, 2026-12-09, 174 transcripts: 836 starts, 669 with `run_in_background: true` and no move field, 167 without it and with `timedOutAfterMs` 163, `backgroundedByUser: true` 2, `backgroundedToDeliverMessage: true` 2. Such a task is flagged `moved`, §7.4.)
- **An async subagent start.** An `Agent` `tool_use` with `run_in_background: true`, and a `toolUseResult` with `isAsync: true`, `agentId` (17 hex digits), `description`, `outputFile`, `status` and others (1 043 such records, 996 distinct agents).
- **The end notice.** A text `<task-notification><task-id>…</task-id><tool-use-id>…</tool-use-id><output-file>…</output-file><status>…</status><summary>…</summary>…</task-notification>` (`<tool-use-id>` and `<output-file>` are missing in some versions; agents add `<note>`, `<result>`, `<usage>`). It appears in up to three records per task: a `queue-operation` record with `operation: "enqueue"` and the text in `content`; then either a `user` record (the session was idle, the notice starts a turn) or an `attachment` of type `queued_command` (the session was working, the notice joins the turn), both with `origin.kind: "task-notification"` on the holder core `cross-session.ts` `deliveryOf` names. Per ended task (1 592): enqueue and `user` record 727, enqueue and attachment 705, all three 38, the enqueue alone 59, the attachment alone 13, the `user` record alone 50.
- **Statuses seen** on the `user` and attachment records with that origin: `completed` (1 848), `failed` (97), `stopped` (45), `killed` (3). A notice without `<status>` (69) is a Monitor event or another kind of notice and ends nothing.
- **Other notices with the same origin.** `origin.kind: "task-notification"` is also the record of a Stop hook that wakes a session (`docs/design.md` §3.9) and of Monitor events. So a notice ends a task only when its `<task-id>` names a known task and it has a `<status>`.
- **A stop from inside Claude Code.** The `TaskStop` tool (222 calls; no `KillShell` was seen): `input: { task_id }`, and on success a `toolUseResult` `{ message: "Successfully stopped task: <id> (<command>)", task_id, task_type, command }` (`task_type` `local_bash` 215, `local_agent` 4). 3 calls failed (`is_error: true`, a string result). A Bash task stopped this way gets no notice at all: 200 of 200 Bash and 10 of 10 PowerShell tasks stopped by `TaskStop` had none afterwards.
- **No resume into a new file.** No transcript held two `sessionId` values: a resumed session goes on writing its own file.

### 2.2 How the tasks ended

By task, distinct ids per transcript, each transcript folded whole through the real tracker (`createTaskTracker(0)`, every end record read, the `queue-operation` ones included; recount, 2026-12-09 13:34 Budapest, 174 transcripts):

| Kind | Started | Notice | `TaskStop` | Nothing |
|---|---|---|---|---|
| Bash | 711 | 508 | 200 | 3 |
| PowerShell | 112 | 101 | 10 | 1 |
| Async subagent | 1 015 | 1 013 | 1 | 1 |

Run time of the tasks a notice ended: Bash p50 262 s, p90 1 689 s; PowerShell p50 651 s, p90 9 008 s; subagents p50 455 s, p90 4 240 s.

This corrects the first count (`bgend.mjs`, 171 transcripts: Bash 703, 463, 200, 40; PowerShell 112, 97, 10, 5; subagents 996, 971, 2, 23), which did not read the `queue-operation` records, though §2.1 counts 59 tasks the enqueue alone ends.

### 2.3 What "nothing" means, and the session's process

A task with no end record is still running, or a task of an earlier process of the same session:

- At the snapshot, 11 registry sessions had a live `claude.exe`. The first count (without the `queue-operation` records, §2.2) found 48 tasks with no end record in their transcripts that started before the session's current process; a whole fold through the tracker leaves far fewer (recount, 2026-12-09 13:34 Budapest, over the 13 registry records then: 1 before the current process, 1 after it). The 48 were 29 Bash tasks and 19 subagents (the VS Code window had been reopened, which resumes a session in a new process); none of them had a process left (no process in the snapshot carried their command, and no wrapper `bash.exe` was orphaned, §7.1), and the output files of all but one were gone. The Bash tasks that started after the current process (4 at the snapshot) each had their running process (§7.1).
- Claude Code's own note on a resume says the same: `No completion record was found for it in the previous session. It may have been stopped (via the UI, Monitor timeout, or agent teardown — these leave no transcript marker), or it may have been running when the previous Claude Code process exited.` (39 notices carry this text or a variant of it, all with status `stopped`).
- The registry's `startedAt` came 0.4 s to 4.5 s after the process's creation time (11 of 11), and its `procStart` equalled the creation time exactly (11 of 11). A task of the current process therefore has a start record stamped after `startedAt`.

So **a task counts only when its start record is stamped at or after the registry's `startedAt`.** Whether Claude Code kills its tasks when the process ends is not measured directly; the absence of any survivor above is the evidence, and live test step T7 measures it.

Why the app cannot tell a server from awaited work (decision 3): a notice wakes an idle session, whatever the task was. 727 + 38 + 50 = 815 notices came as a `user` record, each starting a turn; the start records of a dev server and of a build the agent waits for have the same shape.

### 2.4 The tail is not enough

The activity reads the transcript's last 256 KB (core `transcript.ts` `TAIL_BYTES`). Between a task's start and its notice the transcript grew by: Bash p50 41 KB, p90 380 KB, p99 3.6 MB, 74 of 496 over 256 KB; PowerShell 13 of 101 over; subagents 89 of 995 over. A dev server runs for hours, so its start is far outside the tail. Since the current process started, the 11 live transcripts had grown by 0 to 9.3 MB (6.7 hours); a pre-filtered scan of the largest whole transcript (264 MB) took 354 ms (`bgsince.mjs`).

### 2.5 The output file

- Its path, for all 1 811 starts: `%TEMP%\claude\<project folder>\<session id>\tasks\<task id>.output`, where the project folder was the encoded project path in the measured set but a 16-hex-digit name in the owner's test of 2026-12-09, so nothing may rely on its form (for example `C:\Users\alex\AppData\Local\Temp\claude\p--proj-alpha\0f8e7d6c-1a2b-4c3d-8e9f-a0b1c2d3e4f5\tasks\k3v9q2xw7.output`). The file name is `<task id>.output` in all 1 811; the session folder is the transcript's session id in all but 8 PowerShell tasks. The notice's `<output-file>` equals the start's path (489 of 489 Bash, 97 of 98 PowerShell, 994 of 994 subagents).
- It is not deleted when the task ends: of the Bash tasks of live sessions that ended, 104 files still existed. Most files of old tasks were gone (for example 244 of 262 Bash tasks of sessions no longer listed).
- Of the 164 Bash and PowerShell output files still there: size p50 174 B, p90 883 B, p99 4.6 KB, max 1.8 MB. Their first 4 KB: no byte order mark, no NUL byte, valid UTF-8 in all 164; 32 contained ANSI escape sequences, 25 CRLF line ends, 3 were empty.
- A subagent's `.output` is no log: of the 131 under `%TEMP%\claude` now, 112 were empty, 14 held JSONL records of its side chain, 5 partial JSON. So the view shows no output lines for a subagent (§6.3).

## 3. The data: finding the running tasks

### 3.1 The tracker (core, new module `packages/core/src/background-tasks.ts`)

One home for the records of §2.1, as `cross-session.ts` is for the messages:

- `BackgroundTask`: `taskId`, `kind` (`'bash' | 'powershell' | 'agent'`), `command` (the `tool_use` `input.command` for Bash and PowerShell, the `toolUseResult.description` for an agent; cut at `TASK_COMMAND_MAX`), `commandCut?: true` when it was cut, `startedAt` (epoch ms, the `tool_result` record's `timestamp`), `outputFile?` (the Bash and PowerShell path from the result text, else `backgroundOutputPath`; absent for an agent).
- `TASK_COMMAND_MAX = 4_000`: the longest background command measured was 3 519 characters (828 commands, p99 1 679). A longer one is cut and flagged, and the stop refuses it (§7.3, the match must be exact).
- `createTaskTracker(since: number)`: `see(rec)` folds one record, `running()` gives the tasks not ended, in start order. It remembers the latest `TASK_TOOL_USES_KEPT` (256) `Bash` and `PowerShell` `tool_use` blocks by id, with or without `run_in_background` (a foreground call can be moved to the background, §2.1), for the command; starts a task at a `tool_result` whose record carries `toolUseResult.backgroundTaskId` (kind from the remembered `tool_use` `name`; a result whose `tool_use` it does not know starts no task) or `toolUseResult.isAsync === true` with an `agentId`, and only when the record's `timestamp` is at or after `since`. It ends a task at the first of: a `queue-operation` `enqueue` whose `content` holds a `<task-notification>` with that `<task-id>` and a `<status>`; a `user` record or `queued_command` attachment with `origin.kind: "task-notification"` (holder by `cross-session.ts` `deliveryOf`) and the same two tags; a `TaskStop` `tool_result` whose `toolUseResult.task_id` names it and whose `message` starts with `Successfully stopped task`. Everything else is skipped, never thrown on (`guards.ts` `parseRecordLine`).
- `mayConcernTasks(line)`: the cheap line pre-filter, true when the raw line contains `"name":"Bash"`, `"name":"PowerShell"`, `"backgroundTaskId":"`, `"isAsync":true`, `<task-notification>` or `"task_type":"`. Checked against the raw files: `"isAsync":true` occurs 1 043 times (equal to the parsed count), `"backgroundTaskId":"` on 828 lines (equal to the parsed starts); the two tool names pass every `tool_use` they name and more, which only costs parsing (the `tool_use` lines are the bulk of what it keeps, about 44 000 in all 171 transcripts, a fraction of that within one process's window).
- A subagent that a `SendMessage` continues after its notice is not started again here; it shows as a working subagent through the existing listing (`scanner.ts` `readSubagents`).

### 3.2 Reading it (core `transcript.ts`)

The tail cannot hold the starts (§2.4), and a tracker over the whole file would read up to 264 MB. The bound is the session's process: only tasks stamped at or after the registry's `startedAt` count (§2.3).

- `readBackgroundTasks(filePath, since, lookbackBytes = TASK_LOOKBACK_BYTES)`: reads back from the last complete line in `LOOKBACK_CHUNK_BYTES` pieces (the existing reader `linesBefore`, extended so `done` can also see a piece's first complete line), keeping only the lines `mayConcernTasks` passes, and stops at the first piece whose first line with a `timestamp` is older than `since`, or at `lookbackBytes`. Folds the kept lines in file order through `createTaskTracker(since)`. Returns the tracker, the running tasks and `offset`, the byte just after the last complete line read. Never throws; on an I/O error it returns no tasks and logs the error, as `readTranscriptActivity` does.
- `readAppendedTaskLines(filePath, from)`: the complete lines from byte `from` to the file's last newline, pre-filtered, with the new `offset`. The daemon feeds them to the same tracker (§4.1).
- `TASK_LOOKBACK_BYTES = 64 * 1024 * 1024`. Measured: 9.3 MB since a 6.7-hour process start at most, and about 1.3 ms per MB for a pre-filtered scan, so 64 MB costs well under 100 ms once per session per daemon start. A process older than that window loses its oldest tasks from the count; the list then shows fewer, never a wrong one.

### 3.3 Where the tasks live, and why not in `SessionActivity`

`SessionActivity` is what the transcript's tail says, and `transcript-cache.ts` relies on `readActivityFromLines` depending on its lines only. The tasks depend on the registry's `startedAt` and need a cursor across scans, so they travel beside the activity, as the subagents do:

- core `types.ts`: `BackgroundTaskView` (`taskId`, `kind`, `command`, `commandCut?`, `startedAt`, `outputFile?`), and `SessionView.backgroundTasks?: BackgroundTaskView[]`, present only when at least one runs, ordered by `startedAt`, then `taskId`. Display only, like `subagents`.
- daemon `scanner.ts` `scanSessions` returns a new map `tasks` (session id to its running tasks; only sessions with one), next to `subagents`.
- daemon `session-store.ts`: `applySnapshot` takes the map and keeps it; `views` puts `backgroundTasks` on the view. The tasks change neither `status` nor `stoppedAt` (`#statusOf` is untouched): a session with a running dev server is idle, and its ✓ stays (decision 1).
- The renderer reads `SessionView.backgroundTasks` from the state it already gets (`renderer/state-message.ts` `sanitizeState`: a session with a malformed list is dropped, as with a bad `subagents`). The count is the list's length.

## 4. The daemon: reading per scan

### 4.1 The cursor in the transcript cache

daemon `transcript-cache.ts`: `TranscriptReader.read(claudeDir, sessionId, since)` gets the registry record's `startedAt` (`scanner.ts` has the record) and returns `tasks: BackgroundTask[]` beside `activity`. `createTranscriptCache` keeps, per session, a task cursor `{ transcript, since, offset, tracker }` in its own map, not in `Entry` (an empty activity is not remembered there, but a cursor must be):

- the same path, the same `since`, the file at least `offset` long: read the appended lines (`readAppendedTaskLines`) into the tracker, if the size or last write changed; otherwise nothing is read;
- a new path, another `since` (the session's process restarted), or a file shorter than `offset` (replaced): read anew with `readBackgroundTasks`;
- `retain` drops the cursors of sessions no longer listed, as it drops the entries.

`uncachedTranscripts` reads anew every time (tests and the scan-cost script). This is exact for an append-only file: the tracker sees every line once, in order, whether the lines came in one read or in many.

### 4.2 Cost

A scan reads nothing more for an unchanged transcript (one `stat`, as today). A changed one costs its appended bytes, pre-filtered. The first scan after the daemon starts costs one backward read per session (§3.2). `scripts/measure/scan-cost.mjs` should gain the task read, so `docs/design.md` "Idle CPU" stays true.

## 5. The tag

### 5.1 When it shows

On a row whose session has at least one running task (`backgroundTasks` non-empty) and whose marker tone (`renderer/session-marker.ts` `statusMarker`) is `done`, `seen`, `idle` or `limit`: the rows whose own turn is over. Not on `waiting`, `choice`, `released`, `working` or `waits-on`.

Why these four and not just ✓: the owner's confusion is "the turn is over but something still runs". A ✓ taken off with Delete becomes ○ (`shared/session-finished.ts` `clearFinish`), and the dev server still runs; a ◷ row stopped at the usage limit can leave one running too. Why not the others: their marker already says the session is not done, and a ● row's tags compete with its request (`pendingBadge`). An async subagent that writes keeps its session `working` and hides the ✓ already (`session-store.ts` `views`, `stoppedAt` masked while `subagents` is non-empty), so an agent counts in the tag only once its transcript has been quiet for `SUBAGENT_STALE_MS` (5 min) without a notice, which is exactly the case that looks done.

### 5.2 Look and text

A neutral grey tag after the name, with the other tags (`App.tsx` `renderRow`), sharing the `rule-tag` look: the selector `.excluded-tag, .rule-tag` in `renderer/styles.css` gains `.task-tag`, so the colours have one home. Text `háttér N` (`tasks.tag`), tooltip `N háttérfeladat fut még. Részletek: →` (`tasks.tagTitle`). The tray (`main/tray-state.ts`), the notifier (`main/notifier.ts`), the kept finishes (`main/kept-finishes.ts`, whose "running" is `status` and `waitsOn`) and the order (`renderer/rows.ts`) do not read the tasks.

## 6. The details view

### 6.1 Keys

- **→** on a row with running tasks (any marker tone, also ◐), outside every text field and the key help: opens the view in place of the list, the first task selected. On a row without tasks it does nothing. Today → acts only on the excluded group's closed header (`renderer/list-cleanup.ts` `groupArrow`), so the two never meet: the header has no session.
- **→** in the peek opens the view of the peeked session (only with running tasks). The peek's arrows scroll its history today (`renderer/peek.ts` `peekScrollTop` handles ↑ ↓ PageUp PageDown Home End), so → is free there.
- In the view: **↑ ↓** move between tasks; **PageUp PageDown Home End** scroll the selected task's output (`peekScrollTop`); **←** or **Esc** go back to where it was opened (the list with the row selected, or the peek), and that Esc does not hide the list (as the key help's, `onHelpKey`); **Enter** jumps to the session on its release, as in the peek (`jumpOnRelease`); **Delete** asks to stop the selected task (§7, only when task 4 is built).
- A held key's auto-repeat opens nothing. The view closes on every `shown`, and the decision panel is not drawn while it shows, so its letters rest. App owns the state (`tasksView: { sessionId, from: 'list' | 'peek', taskId }`) and routes the keys in `onKey` as it does for the peek (`onPeekKey`).

### 6.2 What it shows

- Header: `<name> háttérfeladatai` (`tasks.title`, the name by `shared/session-name.ts` `sessionName`), the session's marker and folder as in the peek's header.
- One line per task, oldest first: the kind (`Bash`, `PowerShell`, `Subagent`), the command or description on one line (`shared/row-text.ts` `clip`), and `fut: <idő>` (`tasks.runningFor`, `renderer/format.ts` `formatDuration` of now minus `startedAt`, on App's one-second clock).
- Below, for the selected task: its whole command (monospace, wrapped; with `… a parancs itt le van vágva.` when `commandCut`), then the last 20 lines of its output, monospace, scrolled to the bottom.
- A task that ends while the view is open stays in the view, marked `véget ért`, with the last output it showed, until the view closes; a task that starts meanwhile joins the list. When none runs and none was shown: `Már nem fut háttérfeladat.`
- The status bar: `Vissza: ← vagy Esc · Feladat: ↑ ↓ · Ugrás: Enter`, and `· Leállítás: Delete` when the selected task can be stopped (§7.4).
- The peek gains a bar at its bottom while the session has running tasks: `Háttérben fut: N · Részletek: →` (`tasks.peekBar`), beside the request bar (`peek.ts` `peekRequest`).
- Opening the view does not count the finish as seen (the peek does, because it shows the turn's answer; the view does not).

### 6.3 The output: who reads it, and how

The renderer never reads files. The main process reads it, as the peek's conversation (`main/conversation-reader.ts`):

- New channel `OVERLAY_CHANNELS.taskOutput` (`session:task-output`), arguments the session id and the task id, read strictly (non-empty strings of bounded length, as `main/overlay-open.ts` `readSessionId`). Registered behind `ipc-handle.ts` `createHandleFrom`.
- New module `main/task-output.ts` `createTaskOutputReader`: takes the session and its task from the daemon's mirror (`DaemonClient.state`), never a path from the renderer. Refuses `unknown-session`, `unknown-task`, `no-output` (an agent, or a task without `outputFile`). Guards the path: absolute, file name exactly `<taskId>.output`, parent folder named `tasks` (all 1 811 measured paths, §2.5).
- Reads the last `TASK_OUTPUT_TAIL_BYTES` (64 KB; the largest file measured was 1.8 MB, p99 4.6 KB) with one `open`, `stat`, `read`; drops the first line when the read started mid-file; decodes UTF-8 (a leading byte order mark dropped, though none was seen); removes ANSI escape sequences (CSI and OSC; 32 of 164 files had them); splits on `\n`, drops a trailing `\r`, and keeps the text after the last `\r` inside a line (a progress bar redrawn in place); drops a trailing empty line; keeps the last `TASK_OUTPUT_LINES` (20) lines, each cut at `TASK_OUTPUT_LINE_MAX` (500) characters.
- Remembers the last reply per session and task while the file's size and last write stay the same (`version`), so the renderer's poll every `PEEK_REFRESH_MS` reads only a changed file.
- The reply, a type in `shared/overlay-channels.ts`: `{ ok: true; version; lines; cut: boolean }` (`cut`: the file holds more than the lines shown), or `{ ok: false; reason: 'unknown-session' | 'unknown-task' | 'no-output' | 'missing' | 'empty' | 'unreadable' }`. The renderer checks it field by field (a reader beside `readConversationReply`). The texts: `missing` `A kimenet fájlja nincs meg.`, `empty` `A kimenet még üres.`, `unreadable` `Nem sikerült beolvasni a kimenetet.`, `cut` `Az utolsó 20 sor.`
- For a subagent the view shows, instead of lines, `A subagentnek nincs olvasható kimenete.` and, when the session lists it (`SessionView.subagents`, by `agentId`), its type and running tool as the row's tooltip does (`renderer/format.ts` `subagentTooltip`).

## 7. Stopping a task

### 7.1 The measurement

Read only: one process snapshot, `Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,CreationDate`, at 2026-12-09 00:25 UTC (01:25 Budapest), compared with the registry and the transcripts by `bgprocs.mjs` and `bgmatch.mjs`. No process was signalled.

- **The tree.** Every Bash call, foreground or background, runs as a `bash.exe` child of the session's `claude.exe` (the registry `pid`): `"C:\Program Files\Git\bin\bash.exe" -c "source <shell snapshot> 2>/dev/null || true && … && { eval '<command>' < /dev/null; } && { … pwd -P >| <temp>/claude-<4 hex>-cwd; }"`. Below it a second `bash.exe` (`usr\bin`) with the same `-c` text, sometimes a third (a subshell), then the program itself (`node.exe`, then `cmd.exe` and `node.exe` for a pnpm script). Under the 11 live sessions: 14 `bash.exe`, 13 with this wrapper, 1 whose command line read as empty; none of the wrapper `bash.exe` in the whole snapshot was orphaned.
- **The quoting.** The command line is a Windows command line, so the `-c` text has to be decoded by the Windows rules (backslashes before a quote, `CommandLineToArgvW`), and inside `eval '…'` a single quote of the command is written `'"'"'`. Decoded so, the eval text equalled the `tool_use` `input.command` exactly.
- **The match.** The live sessions had 4 Bash tasks started after their process (§2.3). For each, exactly one direct child `bash.exe` of the session's `claude.exe` carried its exact command (4 of 4; one command contained single quotes), and that child was created 10 ms to 33 ms before the task's start record. No other process anywhere carried the command. No identity of the task (its id, its output path) is in any command line: the output goes through inherited handles.
- **What a stop from outside does to the session.** Measured once by the owner, 2026-12-09, in the test project: the session started `node -e "setInterval(…)"` in the background, and `Stop-Process` from PowerShell ended its `node.exe`. Claude Code then wrote a notice with `<status>failed</status>` and the summary `… failed with exit code 127` (a `queue-operation` enqueue and a `user` record with `origin.kind: "task-notification"`), and appended `[exited with code 127]` to the output file. The idle session woke for one turn: it read the output, could not explain the exit, and did not start the command again. So an outside stop costs one turn and a new ✓. One sample. A `TaskStop` from inside gives no notice (§2.1), and Claude Code's own memory reaper gives `killed` with a note telling the agent not to restart it.

### 7.2 Verdict

**The process can be identified reliably enough to stop it, with the guards below:** each guard can only refuse, so a changed wrapper, a second identical command or an unreadable command line makes the app say "not found" instead of stopping a wrong process. The sample is small (4 running tasks, all in VS Code sessions; terminal sessions and PowerShell tasks were not running at the snapshot). What the session does after the stop was measured once (§7.1, last point): it wakes for one turn and did not restart the task. Live test step T5 repeats it through the app.

### 7.3 The design (task 4)

- **Who stops.** The main process, on `OVERLAY_CHANNELS.stopTask` (`session:stop-task`, the session id and the task id, read strictly), in a new module `main/task-stop.ts` `stopBackgroundTask`. It logs and replies `{ ok: true; processes: number }` or `{ ok: false; reason }`.
- **Finding the root**, each step refusing on its own (refusal codes in brackets):
  1. The session in the daemon's mirror with a `pid` (`unknown-session`); the task in its `backgroundTasks` (`unknown-task`); kind `bash` (`not-stoppable`); not `commandCut` (`command-cut`).
  2. One `Get-CimInstance Win32_Process -Filter "ParentProcessId=<pid>"` through an async `execFile` of `powershell.exe` with a timeout (`TASK_STOP_QUERY_TIMEOUT_MS`, 15 s), never a synchronous child process (ESLint). Its JSON is read field by field (`query-failed`).
  3. The candidates: `Name` `bash.exe`, the decoded eval text (`wrapperCommandOf`, a pure function: Windows argument rules, the `-c` argument, `{ eval '…' < /dev/null; }`, `'"'"'` back to `'`) exactly equal to the task's `command`, and `CreationDate` within `TASK_ROOT_WINDOW_MS` (2 s) of the task's `startedAt` (measured 10 ms to 33 ms before it).
  4. Exactly one candidate (`not-found` for none, `ambiguous` for more).
- **The confirmation** is the renderer's (§7.5); main stops only what the confirmed request names.
- **Stopping the tree.** One native Toolhelp32 snapshot (`main/process-probe.ts`, extended with a children walk beside `takeProcessTree`): the root and its descendants by parent pid, keeping a child only when it was created after its parent (a reused pid fails this). Each is stopped with `OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION)`, `GetProcessTimes` (the creation time must still be the one recorded, else it is skipped) and `TerminateProcess`. Built after the branch review: the whole tree top-down, in the walk's breadth-first order (every process before any of its children, so no process already stopped can start a new one); and a child created after the snapshot is left out too (a listed child that exited and whose pid a new process took before its creation time was read). A process that is already gone counts as stopped. A root whose creation time no longer matches stops nothing (`changed`).
- **The log line**, in `main/log-file.ts`'s log: `[tasks] stopped task <taskId> of session <sessionId>: root pid <pid> created <ISO time>, <n> processes, command <first word>`. Only the command's first word (for example `node`), never the whole command, which may hold a secret (open question 2). Built after the branch review: leading `NAME=value` assignments are skipped with their quoted values whole, and a first word that is not plainly a program name or path (a URL, a quote, an `@`) is logged as `(hidden)`.
- **No other caller.** Nothing stops a task without the owner's confirmation; the daemon host never stops anything.

### 7.4 What cannot be stopped

PowerShell tasks (their wrapper was not measured), async subagents (they run inside `claude.exe`, no process of their own), a Bash task whose command was cut, and (added after the branch review) a Bash task Claude Code moved to the background itself (`moved`: its wrapper was created when the call started, long before the result record that gives `startedAt`, at least 120 s for the timed out ones, so the 2 s window never matches it; 167 of 836 starts). For them the status bar shows no `Leállítás`, and Delete does nothing. A moved task's `fut:` time counts from the move.

### 7.5 The renderer side

Delete on a stoppable task shows a bar in the view: `Leállítod ezt a feladatot? A Claude Code értesítést kaphat róla, és a session folytathatja. Enter: leállítás, Esc: mégse` (`tasks.stopConfirm`). Enter (not a repeat) sends `stopTask`; Esc closes the bar without leaving the view. The reply's text: `Leállítva.` or one per refusal code (`tasks.stop.<code>`: `not-found` `Nem találom a folyamatát, ezért nem állítom le.`, `ambiguous` `Több folyamat is illik rá, ezért nem állítom le.`, `command-cut` `A parancs túl hosszú a pontos azonosításhoz, ezért nem állítom le.`, `not-stoppable` `Ezt a feladatot az app nem tudja leállítani.`, `changed` `A folyamat közben megváltozott, nem állítottam le.`, `query-failed` `Nem sikerült lekérdezni a folyamatokat.`, `unknown-session` and `unknown-task` `A feladat már nem fut.`).

## 8. Claude Code coupling points (for `CONTRIBUTING.md`)

| Internal | Where it is read |
|---|---|
| The background task records: a `Bash` or `PowerShell` `tool_use` and its `input.command` (with or without `run_in_background`: Claude Code moves a timed-out call to the background); the `tool_result` record's `toolUseResult.backgroundTaskId`, and for an async subagent `isAsync`, `agentId`, `description`; the `<task-notification>` text with `<task-id>` and `<status>` in a `queue-operation` `enqueue` and on a `user` record or `queued_command` attachment with `origin.kind: "task-notification"`; the `TaskStop` result's `toolUseResult.task_id` and its `Successfully stopped task` message; the registry `startedAt` as the start of the session's process | core `background-tasks.ts` (`createTaskTracker`, `mayConcernTasks`), `transcript.ts` (`readBackgroundTasks`, `readAppendedTaskLines`), daemon `transcript-cache.ts`, `scanner.ts`; desktop `renderer/background-tasks.ts`. The measurement: `docs/design.md` "Background tasks" |
| The output file `%TEMP%\claude\<project folder, form not fixed>\<session id>\tasks\<task id>.output`, plain UTF-8 with ANSI sequences, kept after the task ends | core `background-tasks.ts` (the path from the result text), desktop `main/task-output.ts` (the path guard, the tail) |
| The Bash tool's process on Windows: a Git Bash `bash.exe -c` child of the session's `claude` process, `{ eval '<command>' < /dev/null; }` with `'"'"'` for a single quote, created within milliseconds of the task's start record (only with task 4) | desktop `main/task-stop.ts` (`wrapperCommandOf`, `stopBackgroundTask`) |

## 9. Tests

Invented data only ("Invented data in tests" in `CONTRIBUTING.md`): task ids such as `k3v9q2xw7`, agent ids such as `a1b2c3d4e5f607182`, fresh UUIDs, `p:\proj\alpha`, commands such as `node server.js --port 4321`, the measured shapes.

- core `background-tasks.test.ts`: each start (Bash and PowerShell with `run_in_background`, a foreground call moved after its timeout, an agent), each end (enqueue, `user` record, `queued_command` attachment, a successful `TaskStop`), what does not end a task (a failed `TaskStop`, a notice without `<status>`, a notice of an unknown id, a Stop hook's wake notice), a start before `since`, a cut command, a malformed record; and that the tracker over all lines equals the tracker over the lines `mayConcernTasks` passes.
- core `transcript.test.ts`: `readBackgroundTasks` stops at the first piece older than `since` and at the limit, does not consume a partial last line; `readAppendedTaskLines` from an offset; the fold of one read equals the fold of the same file read in several appended parts.
- daemon `transcript-cache.test.ts`: the cursor is kept for an unchanged file, reads only the appended lines, starts anew on another `since`, a shorter file and another path, and is dropped by `retain`. `scanner.test.ts`: the `tasks` map. `session-store.test.ts`: `backgroundTasks` only when non-empty, in order, and no change to `status` or `stoppedAt`.
- desktop `contract/daemon-state.test.ts`: the field lists gain `backgroundTasks` and the `BackgroundTaskView` fields (the type check forces it).
- desktop `renderer/state-message.test.ts`: a malformed task list drops its session.
- desktop `renderer/background-tasks.test.ts` (pure): the tag rule by tone, the texts, the keys, the reply reader.
- desktop `main/task-output.test.ts`: the tail (ANSI, CRLF, `\r` redraw, a partial first line, 20 lines, the line cut), the path guard, the missing, empty and unreadable file, the cached reply, every refusal.
- desktop component test `renderer/BackgroundTasks.test.tsx` (happy-dom, `renderOverlay`): the tag on ✓, ○ and ◷ rows and not on ◐; → on a row opens the view; ↑ ↓; ← and Esc go back with the row selected and the list still open; → from the peek and ← back to the peek; Enter jumps on its release; a `shown` closes it; a task that ends while open is marked.
- desktop `renderer/key-help.test.ts`: the new lines.
- With task 4, desktop `main/task-stop.test.ts`: `wrapperCommandOf` on invented wrappers (quotes, backslashes, `'"'"'`, a multi-line command); the candidate rules (none, one, two, the time window, another name, another parent); the kill order and the creation-time recheck with a fake kernel; every refusal; the log line.

## 10. Docs to update, and the live test

- `README.md`: "The list" (the tag, in the marker paragraph's neighbourhood), the keys paragraph (→), a new section "Background tasks" after "Peeking into a session" (what the view shows, its keys, the output and its limits, what the app cannot know: a task stopped from Claude Code's UI, the 64 MB window), and the stop with its limits if task 4 is built.
- `CONTRIBUTING.md`: the module index (core `background-tasks.ts`, the `transcript.ts` readers, daemon `transcript-cache.ts`'s cursor, desktop `main/task-output.ts`, `main/task-stop.ts`, `renderer/background-tasks.ts`, the channels in `shared/overlay-channels.ts`), the three coupling points of §8.
- `docs/design.md`: a new §3.3 subsection "Background tasks (measured 2026-12-09, Claude Code 2.1.215 to 2.4.0)" with §2 of this spec, the components in §7, and in §13 a note that stopping a background task is not stopping a session (if task 4 is built).
- `docs/live-test.md`: a new section after S, before "Takarítás", with the steps below (numbered after the last step then; "Takarítás" renumbered), one cleanup step added to "Takarítás", and the measuring steps (T5, T6, T7) added to the list in "Visszajelzés".

The steps (Hungarian, as in the file; the numbers T1 to T8 become the running numbers):

```text
## T. Háttérfeladatok

A teszt session ebben a részben a teszt-A. A háttérparancs kétmásodpercenként kiír egy sort.

T1. Teendő: a teszt-A-ban küldd el, és állj félre:
    Indítsd el a háttérben (run_in_background), és ne várj rá, pontosan ezt a parancsot: node -e "setInterval(() => console.log('tick ' + Date.now()), 2000)". Utána zárd le a körödet egy rövid mondattal.
    Elvárt: a kör végén a teszt-A zöld ✓, a neve után szürke „háttér 1” címke; a tooltipje „1 háttérfeladat fut még. Részletek: →”. A tray zöld, mint eddig, és a tooltipje nem említi a háttérfeladatot.
T2. Teendő: jelöld ki a teszt-A-t, és nyomd meg a → billentyűt. Nézd 10 másodpercig, aztán ←.
    Elvárt: a lista helyén „teszt-A háttérfeladatai”; egy sor: „Bash”, a parancs, „fut: …” növekvő idővel. Alatta a teljes parancs, és a kimenet utolsó sorai („tick …”), másodpercenként frissülve, legalul a legújabb. Az állapotsorban „Vissza: ← vagy Esc · Feladat: ↑ ↓ · Ugrás: Enter” (ha a leállítás is elkészült, a végén „· Leállítás: Delete”). A ← után a lista, a teszt-A kijelölve, és a ✓ zöld maradt.
T3. Teendő: a teszt-A-n Szóköz (betekintés), aztán →, aztán ←, aztán Esc.
    Elvárt: a betekintés alján egy sáv: „Háttérben fut: 1 · Részletek: →”. A → a háttérfeladatokat mutatja, a ← visszavisz a betekintésbe, az Esc a listába. A lista nyitva marad.
T4. Teendő: a teszt-A-ban küldd el, és állj félre:
    Indítsd el a háttérben, és ne várj rá, pontosan ezt: node -e "setTimeout(() => console.log('kész'), 60000)". Utána zárd le a körödet egy rövid mondattal.
    Amikor a teszt-A végzett, nyisd meg a listát, →, és lépj a ↓ és ↑ billentyűvel a két feladat között. Várd ki a percet a nézetben.
    Elvárt: „háttér 2”; a nézetben két sor, a régebbi felül. A perc végén a második sor „véget ért” jelet kap, a kimenete „kész”. A teszt-A ekkor magától új kört kezd (◐), mert a Claude Code értesíti; a köre végén újra zöld ✓, „háttér 1”.
T5. Teendő (mérés, csak ha a leállítás elkészült): a nézetben válaszd a „tick” feladatot, Delete, olvasd el a sávot, Enter. Utána várj egy percet, és nézd a teszt-A-t. A parancsok PowerShell-ablakában:
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -like '*tick*' | Select-Object ProcessId
    Elvárt: a sáv „Leállítod ezt a feladatot? …”, az Enter után „Leállítva.”, a címke eltűnik. A parancs nem ír ki semmit. A naplóban egy „[tasks] stopped task …” sor. Írd meg: kapott-e a teszt-A értesítést (új kör, ◐), mit írt, és újraindította-e a parancsot magától.
T6. Teendő (mérés): indítsd újra a „tick” parancsot a T1 promptjával. A teszt-CLI-ben is indítsd el ugyanígy, és ott állítsd le a Claude Code saját felületén (ha van rá parancs, például /tasks; ha nincs, hagyd ki). Aztán a teszt-A-ban küldd el: „Állítsd le a háttérfeladatot a TaskStop eszközzel.”
    Elvárt: a teszt-A címkéje a TaskStop után eltűnik. Írd meg, hogy a teszt-CLI címkéje eltűnt-e a Claude Code felületén leállítás után (a terv szerint nem tűnik el, amíg a session fut).
T7. Teendő (mérés): a teszt-B-ben indítsd el a „tick” parancsot a T1 promptjával, aztán zárd be a teszt-B tabját. Futtasd a T5 PowerShell parancsát. Nyisd meg újra a teszt-B-t (a Claude Code korábbi sessionjei közül).
    Elvárt: a parancs nem ír ki semmit (a Claude Code a session végén leállította a feladatot). Az újranyitott teszt-B során nincs „háttér” címke. Ha a parancs kiír egy folyamatot, írd meg, és állítsd le: Stop-Process -Id <a szám>.
T8. Teendő: a teszt-A-n nyomj Delete-et (a ✓ lekerül), ha még fut háttérfeladata; ha nem, indíts egyet a T1 promptjával, és utána Delete.
    Elvárt: a sor szürke ○, a „háttér 1” címke marad. A → továbbra is megnyitja a nézetet. A végén kérd a teszt-A-t, hogy állítsa le a TaskStop eszközzel.
```

The cleanup step in "Takarítás": `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -like '*tick*'` lists nothing; a leftover is stopped with `Stop-Process -Id <a szám>`.

## 11. Task plan

One implementing agent at a time, each task staged for the owner's review before its commit. Each commit has one scope.

1. **core: the tracker and its readers.** `packages/core/src/background-tasks.ts` (new), `background-tasks.test.ts` (new), `transcript.ts` (`readBackgroundTasks`, `readAppendedTaskLines`, the `linesBefore` extension), `transcript.test.ts`, `types.ts` (`BackgroundTaskView`, `SessionView.backgroundTasks`), `index.ts`. Commit `feat(core): read a session's running background tasks`.
2. **daemon: the cursor and the view.** `packages/daemon/src/transcript-cache.ts`, `transcript-cache.test.ts`, `scanner.ts`, `scanner.test.ts`, `session-store.ts`, `session-store.test.ts`, `daemon.ts`, and the field lists of `apps/desktop/src/contract/daemon-state.test.ts` (it fails the type check until they name the new field), `scripts/measure/scan-cost.mjs`. Commit `feat(daemon): send each session's running background tasks`.
3. **desktop: the tag, the view and the output.** `src/shared/overlay-channels.ts`, `src/main/task-output.ts` (new) and its test, `src/main/index.ts` (the channel), `src/preload/index.ts`, `src/preload/api.ts`, `src/renderer/background-tasks.ts` (new) and its test, `src/renderer/TasksPanel.tsx` (new), `src/renderer/BackgroundTasks.test.tsx` (new), `src/renderer/App.tsx`, `src/renderer/PeekPanel.tsx`, `src/renderer/state-message.ts` and its test, `src/renderer/key-help.ts` and its test, `src/renderer/styles.css`, `src/renderer/test-helpers.tsx`, `src/languages/hu.yml`, `src/languages/en.yml`, `src/shared/message-keys.ts` (regenerated). Commit `feat(desktop): show a session's background tasks`.
4. **desktop: the stop.** `src/main/task-stop.ts` (new) and its test, `src/main/process-probe.ts` (the children walk, `TerminateProcess`), `src/main/index.ts`, `src/shared/overlay-channels.ts`, `src/preload/index.ts`, `src/preload/api.ts`, `src/renderer/TasksPanel.tsx`, `src/renderer/App.tsx`, `src/renderer/background-tasks.ts` and the tests it touches, the language files and `message-keys.ts`. Commit `feat(desktop): stop a background task from the details view`.
5. **docs.** `README.md`, `CONTRIBUTING.md`, `docs/design.md`, `docs/live-test.md` (§10). Commit `docs(repo): describe the background tasks`.

## 12. Questions answered by the owner

The tag on ○ and ◷ rows as well as ✓ (§5.1), and → opening the view on any row with running tasks, ◐ included (§6.1), were confirmed by the owner on 2026-12-09.

1. **Build the stop (task 4)?** Answered 2026-12-09: yes. The owner's measurement (§7.1, last point) showed the session wakes for one turn after an outside stop and did not restart the task.
2. **What the stop's log line says about the command.** The brief asks for the command; every other log line of the app leaves commands and inputs out (`main/app-rules.ts` `appRuleOutcomeLine`, `main/auto-accept.ts`). Answered 2026-12-09: only its first word (for example `node`), beside the pid and the task id (§7.3).
