# ClaudeSwitcher: keep the finish marks across an app restart

Branch: `feat/peek-sees-finish`, from `main` at `b357ac9`, at `a30abd8`. A design and a task plan, written before the code. Every claim about the code names the symbol it rests on; what is not measured says so.

## Why

The owner, 2026-12-07: "legalább a frissítés miatti újraindításoknál megjegyezné az app az állapotokat, hogy mi zöld/kék pipa meg ilyenek." Today `README.md` (the tray section) says: "The app keeps the finishes, which of them you have seen and which ✓ you took off, in memory only: after it restarts, no session shows a ✓ until it finishes its next turn." Every update restarts the app, so every update wipes the list's green and blue ✓ and the tray's green.

## 1. Goals and non-goals

**Goals.**

1. Keep, per session, its finish (the daemon's `stoppedAt`), whether the user has seen it, and whether the user took its ✓ off (main's `finishesSeen`, `shared/session-finished.ts` `SeenFinish`).
2. Restore them on every restart of the app: an update, a quit and a start, a hand-over between builds, a crash. Also on a restart of the daemon host alone (`main/daemon-client.ts` `restart`), which loses the daemon's `stoppedAt` today the same way.
3. Restore a kept finish only while it still holds: the session is listed again, and its transcript shows no turn after the kept `stoppedAt` (§4). A session that worked meanwhile loses its kept marks. No global age limit.
4. A coalesced, atomic write: at most once every 5 s after a change, and once at quit.
5. A session that was running at quit and finished its turn while the app was off comes back as a new, unseen (green) finish (the owner, 2026-12-07, answering open question 1 of the first draft). Bounded so that an old session never turns green: only a session in the file's running set (§3.1), and only when the restore finds it listed, idle, and its transcript's last turn record ending a turn (§4.5).

**Non-goals.**

- The auto-accept mode stays in memory only (the owner, for safety), and so do the counts behind the row's `auto N` and `szabály N` tags (`main/allow-count.ts`): they count allows since the last own prompt and belong to the mode and to the app rules' feedback, not to a finish.
- The returned mark (`kizárt, de fut`, `main/excluded-sessions.ts` `returned`) stays in memory only. `docs/design.md` "Excluded sessions" decided that already ("After a restart the reason is stale, so no row carries it"), and nothing in the owner's request reopens it. No other mark of the list is in memory only: the excluded sessions, the due marks and the to-do marks are in `config.json` already (`main/config.ts` `saveExcludedSessions`).
- A finish whose ✓ a running background subagent hides at the moment of the quit is not kept (§3.2; the owner accepted the loss, 2026-12-07). Such a session is in the running set, though, so when the subagent and the main turn have ended by the restore, §4.5 shows it as an unseen finish.
- No new finish for a session that was idle at quit and ran a turn while the app was off: it was not running when the app last looked, so nothing bounds how old that turn may be. It shows no ✓, as today.
- No write at a Windows shutdown or log-off (§3.4).

## 2. Who owns what

### 2.1 Today

| Value | Lives in | Process | Set by |
|---|---|---|---|
| `stoppedAt` per session | daemon `session-store.ts` `SessionStore.#stoppedAt` | daemon host (`utilityProcess`) | `applyLifecycle` on `Stop` and `StopFailure` (both on the `lifecycle/stop` route, core `hook-contract.ts` `HOOK_CONTRACT`), with the daemon's `Date.now()` at the hook's arrival |
| seen and cleared, per session and `stoppedAt` | `finishesSeen` (`Map<string, SeenFinish>`) in `main/index.ts` `startApp` | main | `acknowledgeFinish` (the `focusSession` handler, `OVERLAY_CHANNELS.seeFinish`, the seen watch `watchSeen`) and `clearFinish` (`OVERLAY_CHANNELS.clearFinish`) |

`stoppedAt` reaches main through the state: the store's `views` puts it on `SessionView.stoppedAt` (masked while the session has an active subagent), the daemon broadcasts the state, the host posts it (`daemon-host/host.ts` `runDaemonHost`, `{ kind: 'update' }`), and main keeps it as its mirror (`main/daemon-client.ts` `startDaemonClient`, `mirror`). So main already holds both halves, synchronously.

How state crosses into the host today: only through `MainToHost` (`daemon-host/protocol.ts`). Whatever the host needs from main's store travels in `start` and, when it changes, in a message of its own: the auto-accept set (`autoAccept` in `start`, then `auto-accept`) and the app rules (`appRules` in `start`, then `app-rules`). `launch` in `main/daemon-client.ts` builds `start` from the client's current values, so a restarted host gets them too.

### 2.2 After the change

**Main owns the file; the daemon applies the restore.**

- **Main** (`main/kept-finishes.ts`, new) reads `finishes.json` at startup, before the daemon host starts (as `main/app-rules.ts` `load` is read before `startDaemonClient`), puts the kept seen and cleared marks straight into `finishesSeen`, and hands the kept finishes to the daemon in `start`. While the app runs it builds the file's content from its mirror and `finishesSeen`, and writes it (§3).
- **The daemon** (`SessionStore`) holds the kept finishes as candidates and, in `applySnapshot`, puts a candidate's `stoppedAt` back into `#stoppedAt` when its session is listed and the restore rule holds (§4). It tells main once no candidate waits any more (`finishes-settled`, §2.3).

Why the daemon applies the restore and main does not:

- The test needs the snapshot's transcript reading and the store's own clearing rules (a running tool, a working subagent, a registry `busy` or `waiting` after the Stop, `applySnapshot`). Inside `applySnapshot` all of them run on the same snapshot, before the one broadcast it emits: the first state that lists the session already carries its restored `stoppedAt`, so the row never shows without the ✓ first.
- A hook that arrives before the session is listed (a `PreToolUse`, a `Stop`, a new `PermissionRequest`) changes the store first. If main decided and then sent a `restore-finish` message, the store would have to tell whether the session moved between main's decision and the message's arrival; in the store the candidate is simply dropped at that hook (§4.3).

Why main owns the file and not the daemon host:

- The seen and cleared marks are main's, and change on IPC and in the seen watch, several times a minute at most; the host would need them all sent over. Main has the mirror and `finishesSeen` in one process.
- Every quit path runs in main (`main/quit-sequence.ts`, §3.4); the host learns of a quit only as `stop`, and a host that does not stop in time is killed (`kill`).
- The host imports nothing from `electron` (`CONTRIBUTING.md` "Environment notes"), so it does not know `userData`; one writer and one file stay in one place.

### 2.3 The messages

- `StartMessage` (`daemon-host/protocol.ts`) gets `finishes: KeptFinish[]`, `KeptFinish` being `{ sessionId: string; stoppedAt: number }`, and `running: string[]`, the session ids of the running set (§3.1, §4.5); both types exported from the daemon (`session-store.ts`, through `daemon.ts`). `readMainToHost` reads both lists item by item: a `finishes` item that is not an object with a non-empty string `sessionId` and a finite number `stoppedAt`, or a `running` item that is not a non-empty string, is dropped with a `[daemon-host]` warning naming the reason, never the start itself (a dropped start would leave the app without a daemon). Main built the lists from checked values, so a drop means a bug.
- `HostToMain` gets `{ kind: 'finishes-settled' }`: the daemon holds no candidate of either kind any more (§4.4). `readHostToMain` reads it; `main/daemon-client.ts` hands it on (`DaemonClientOptions.onFinishesSettled`).
- `DaemonClientOptions` gets `kept: () => { finishes: KeptFinish[]; running: string[] }`, which `launch` calls for every `start`, the first and every restart. For the first start it returns the loaded file; for a restart, what main would write at that moment (§3.2), so a restarted host gets back the finishes its predecessor showed, and the sessions that were running when it was lost.
- `DaemonOptions` (`daemon.ts`) gets `keptFinishes?: readonly KeptFinish[]`, `runningAtQuit?: readonly string[]` and `onFinishesSettled?: () => void`; `daemon-host/host.ts` `start` passes the message's lists and posts `finishes-settled` from the callback.

No other message is needed: the seen and cleared marks never leave main, and `stoppedAt` reaches main in the state as before.

## 3. The file

### 3.1 Where and what

`finishes.json` in `userData` (`%APPDATA%\@claudeswitcher\desktop`, `main/user-data.ts` `userDataDir`), beside `config.json` and `app-rules.json`; `keptFinishesPath(dir)` in `main/kept-finishes.ts` names it.

Its own file, not a key of `config.json`: it is rewritten every few seconds while the user works, whole, by the app alone; `config.json` holds settings the user edits by hand (`weeklyReset`) and is rewritten through a read-modify-write (`main/config.ts` `transformConfig`), which would then run every 5 s and queue behind every settings save. `docs/design.md` "App rules", "Its own file" made the same choice for `app-rules.json`, for the opposite reason (a hand-edited file should not share a fate with the app's own writes).

```json
{
  "version": 1,
  "finishes": [
    { "sessionId": "5f0c2a1e-8b7d-4c3e-9a21-0d6e4f7b8c90", "stoppedAt": 1796625600000, "mark": "unseen" },
    { "sessionId": "9a3e7d52-1c4b-4f8e-b6a0-2e5d9c1f7a34", "stoppedAt": 1796625720000, "mark": "seen" },
    { "sessionId": "c1d8f0b6-7e2a-4935-8d4c-5b9a0e3f6d21", "stoppedAt": 1796625840000, "mark": "cleared" }
  ],
  "running": ["e7b2c4d9-3f1a-4a6b-8c5e-1d0f9a2b7c63"]
}
```

(Invented ids and times.) `mark` is what `finishesSeen` holds for that `stoppedAt`: `unseen` (no entry, or an entry of another `stoppedAt`), `seen` (`cleared: false`), `cleared` (`cleared: true`). Written as `JSON.stringify(value, null, 2)` plus a final `\n`, the entries and the running ids sorted by `sessionId`, so the same content gives the same text and the comparison in §3.4 is a string comparison.

`running` is the running set: the sessions that were running when main last wrote the file, as main saw the daemon's state then. A session counts as running when its `status` is not `idle` (`working` or `waiting`), or when it waits on the sessions it prompted (`shared/session-finished.ts` `waitsOn` not empty):

- `working` includes a running background subagent: `views` gives `working` while any subagent works (core `subagentWorking`). Such a session has work under way that ends in a main turn of its own (the subagent's notification is a new prompt), so it may well finish while the app is off.
- `waiting` (a pending request, a waiting `Notification`, the registry's `waiting`) is mid-turn: answered at the session's own prompt while the app is off, the turn goes on and ends. The same definition the excluded sessions use for "running" (`docs/design.md` "Excluded sessions": "Running means any status but `idle`").
- A session that waits on the sessions it prompted (the ◌) counts as working in the tray already (`main/tray-state.ts`); a reply from a recipient starts a new turn of it. Its own finish is kept as an entry too (it has a `stoppedAt`); §4.5 says which wins.

Version 1 includes `running`: no build has written the file yet, so there is no older shape to read.

The version constant (`KEPT_FINISHES_VERSION = 1`), the type (`KeptFinishEntry`, `KeptFinishMark`) and the reader live in `main/kept-finishes.ts`: only main reads the file.

### 3.2 The content

`keptFinishesOf(sessions, seen, carried)`, pure:

- every session of the mirror (`DaemonClient.state().sessions`) with a `stoppedAt`, with the mark `finishesSeen` gives for that `stoppedAt`;
- plus, until `finishes-settled` arrives, every entry handed to the current host in `start` whose session the mirror does not list (`carried`): a kept finish that waits for its session must survive a write, or a crash in that window would lose it. Its mark comes from `finishesSeen` the same way, where the startup put it.

`running` is built the same way: the mirror's sessions that are running (§3.1), plus, until `finishes-settled`, the running ids of the last `start` whose session the mirror does not list. So the function is `keptFinishesOf(sessions, seen, carried)` with `carried` holding both lists of the last start.

A session the mirror lists without a `stoppedAt` is left out, kept or not: the daemon dropped its candidate, or it works again. So the file holds at most one entry per session the daemon lists, plus the candidates of the last start.

A seen entry of an older `stoppedAt` is not written: `finishState` ignores it (`mark.stoppedAt !== view.stoppedAt` gives `unseen`). The in-memory `finishesSeen` keeps never pruning (`acknowledgeFinish`'s comment), which is unchanged.

Known loss: `views` masks `stoppedAt` while the session has an active subagent (`stoppedAt: subagents.length > 0 ? undefined : …`), so a finish hidden behind a running background subagent at the moment of the quit is not written, and its ✓ does not come back after the restart when the subagent ends. The owner accepted this loss (§1, non-goals); §4.5 brings it back green in the common case.

### 3.3 The reader

`loadKeptFinishes(dir, log)` reads the file once, at startup, never throws, and returns the entries:

- Missing file (`isNotFoundError`, core): no entries, no log line. The first start after the update finds none.
- Anything else that is not exactly the shape above is a bad file: no entries, and one log line that names the reason, never the content: `[claudeswitcher] finishes.json not used (<reason>); starting without kept finishes`, the reason one of `unreadable` (a read error other than missing), `not-json`, `not-an-object`, `version` (not `1`), `entries` (`finishes` not an array, or an item that is not an object with exactly `sessionId`, a non-empty string, `stoppedAt`, a finite number, and `mark`, one of the three, or a second item of one `sessionId`), `running` (not an array of non-empty strings, or one id twice). Strict on purpose: the app is the file's only writer, so a mismatch means a bug or a hand edit, and a wrong mark would show a wrong ✓. A bad file is replaced by the next write.

`readKeptFinishes(text)` is the pure part (text in, entries or the reason out), so the tests need no file.

At startup `main/index.ts` reads the file before `startDaemonClient`, seeds `finishesSeen` from the entries marked `seen` or `cleared` (`{ stoppedAt, cleared }`), and passes every entry's `{ sessionId, stoppedAt }` and the `running` ids to the first `start`.

### 3.4 Writing

`createKeptFinishes({ file, initialText, write, log, timers })` in `main/kept-finishes.ts`:

- **Change detection.** `observe(entries)` builds the text and compares it with the last text written or waiting to be written; the first value is the loaded file's text, normalised, so a start that changes nothing writes nothing. `main/index.ts` calls it in the tray's one-second tick (`syncTray`), after the seen watch's and the excluded sessions' updates, with `keptFinishesOf(state.sessions, finishesSeen, carried)`. One place sees every change (a `stoppedAt` or a session's running state from the state, a seen or cleared mark from IPC or the watch), instead of a call after each mutation, which a later handler could forget. The cost is one `JSON.stringify` of a few dozen entries a second, inside the `tray` job of the `[perf]` line. Because the running set is in the file, every turn's start and end changes it, so a busy machine writes it about once per 5 s; a few hundred bytes each time.
- **Coalesced.** The first change after a quiet time starts one timer of `KEPT_FINISHES_WRITE_DELAY_MS` (5 000 ms); later changes do not restart it; when it fires it writes the text of that moment. So a change reaches the disk within about 6 s (the tick's second plus the 5 s), and a session list that changes all the time is written at most once per 5 s. The timer is `unref`'d.
- **Atomic.** Through core `writeFileAtomic` (`settings-writer.ts`): a uniquely named temp file beside the target, then a rename, with the retries of a rename Windows refuses for a moment. It is the pattern `main/instance-file.ts` and `main/token.ts` use for files the app writes whole. Not `transformSettingsFile`, which `main/app-rules.ts` and `main/config.ts` use: it reads, transforms and compares before the rename, for files that someone else may write too; nobody else writes `finishes.json`.
- **One at a time.** `writeFileAtomic` does not queue (only `transformSettingsFile` does, `writeQueues`), and two renames in flight could land in either order. So the store chains its writes on one promise, each writing the newest text when its turn comes; a write that finds its text already written skips.
- **Failures.** A failed write is logged once per run of failures (`[claudeswitcher] could not write finishes.json; the marks live in memory until a write succeeds`, with the error), and once more when a write succeeds again; the next change tries again. The pattern of core `liveness.ts` `createSnapshotProbe` `fail`, so a broken disk does not log twelve lines a minute.
- **At quit.** `flush()` cancels the timer and writes the current text through the same chain, resolving when it is on disk or failed.

### 3.5 The quit paths

Measured in the code, every way the app ends:

| Path | How it quits | Covered by |
|---|---|---|
| Tray **Kilépés** | `onQuit` → `app.quit()` | `before-quit` |
| Update install | `main/updater.ts` `install` → electron-updater `quitAndInstall(true, true)`, which calls `app.quit()` (the comment in `install`) | `before-quit` |
| Hand-over to another build, the installer's and the uninstaller's `--quit` helper | the `second-instance` handler's `quit` action → `app.quit()` (`becomePrimary`) | `before-quit` |
| Startup failure | `startupFailed` → `app.quit()` | nothing to write: `finishesSeen` and the store do not exist yet |
| Windows shutdown, restart, log-off | Electron does not emit `before-quit` then ("On Windows, this event will not be emitted if the app is closed due to a shutdown/restart of the system or a user logout", `electron.d.ts` of Electron 45.1.0); the app handles only the overlay window's `session-end`, to let the window close (`main/overlay-window.ts`) | the last coalesced write (§3.4) |
| A crash of main | none | the last coalesced write |

`before-quit` runs one handler, `main/quit-sequence.ts` `createQuitSequence` `onBeforeQuit`. It gets one more setter, `setPersist(persist: () => Promise<void>)`, which `startApp` calls with the store's `flush` next to `setCleanup`. `onBeforeQuit` starts the persist right after the cleanup, in parallel with the daemon stop, bounded by the same `STOP_TIMEOUT_MS` (`main/shutdown.ts`), and awaits both before `removeRecord` and the real quit. So the quit takes no longer than today, and a hand-over (`HANDOVER_TIMEOUT_MS` = `STOP_TIMEOUT_MS` + 8 s, `main/instance.ts`) and the installer's `--quit` helper wait for a file that is on disk: the next build reads it only after it took the single-instance lock, which Electron releases during this quit. The flush reads the mirror, which the daemon's stop does not empty (`lost` keeps the sessions; only the decisions go).

No write at a Windows session end: the Claude Code sessions end with the Windows session, so after it the registry lists none of them alive (core `session-registry.ts` `resolveLiveSessions` filters on `ProcessProbe.isAlive`, which compares the pid's start time, `procStart`), and none of the kept finishes could be restored anyway. A synchronous last-moment write would need a second writer beside the chain, and could race a rename in flight, for nothing.

A crash loses at most the changes of the last 6 s before it.

## 4. The restore rule

### 4.1 The transcript test

A kept finish holds when the session's transcript has no record of a turn after the kept `stoppedAt`: `activity.lastTurnAt <= stoppedAt + KEPT_FINISH_TOLERANCE_MS`.

`SessionActivity.lastTurnAt` (core `types.ts`, new) is the `timestamp` of the latest `user` or `assistant` record of the transcript tail (core `transcript.ts` `readActivityFromLines`, the same loop that sets `lastEventAt` and `lastOwnPromptAt`, on the same 256 KB tail, `TAIL_BYTES`), and `SessionActivity.lastTurnEnded` (new, `true` or absent) says whether that same record ends a turn by core `cross-session.ts` `isTurnEnd` (an `assistant` record with `stop_reason: "end_turn"` or the synthetic model, the rule the prompt tracker and `subagent.ts` `subagentTurnOpen` already use); §4.5 reads it. A new turn always writes one: the user's prompt, a cross-session message's delivery and a task notification are `user` records, a tool result too, and every answer an `assistant` record (core `conversation.ts`, `cross-session.ts`). Absent when the tail holds none.

Why not the transcript's last write (`mtimeMs`, which the daemon's `transcript-cache.ts` keeps per session to skip unchanged files):

- The tab title records are written again at the end of every turn, next to `last-prompt` (`docs/design.md` "The window title and the tab title"), and a rename writes a `custom-title` record without any turn. Whether that end-of-turn write comes before or after the Stop hook is not measured, so the last write would need a tolerance nobody can justify, and a rename alone would drop the marks.
- The cache keeps it only to compare it; exposing it would add a field to the scan's result for this one reader.

Why not `activity.lastEventAt` (the latest record with any `timestamp`, already in the state): it also moves with records that are no work, such as the `system` `turn_duration` record (a record type `conversation.test.ts` lists), whose time relative to the Stop hook is not measured either.

**The tolerance.** `KEPT_FINISH_TOLERANCE_MS = 1_000`, in `session-store.ts`. From the code: the `stoppedAt` is the daemon's `Date.now()` when the `Stop` hook arrives (`applyLifecycle`), and Claude Code fires `Stop` when the turn has ended, so the turn's last `assistant` record is written before it, and its `timestamp` is earlier than `stoppedAt` (same machine, same clock). The tolerance only absorbs what that reasoning cannot see: a record of the ending turn stamped a moment after the hook left Claude Code (a `StopFailure`'s synthetic limit record, for example). **Not measured.** Agents may not read the owner's transcripts, and the hook's arrival time is in no file. The error is safe in one direction: a tolerance too small only drops a mark that would have held (today's behaviour), never shows a wrong one. A tolerance too large could keep the old finish of a session that started and ended a new turn within it while the app was off: then the session shows a ✓ for a finish it really has, with the older finish's seen mark. The live test (§8, step 78) is the measurement: if the ✓ of an untouched session does not come back after a restart, the tolerance or the assumption is wrong.

An absent `lastTurnAt` (no transcript found, an unreadable one, a tail without a whole `user` or `assistant` record) fails the test: no restore, as today.

### 4.2 Where and when the kept finishes are restored

`SessionStore` gets `keep(finishes: readonly KeptFinish[])`, called by `startDaemon` before the first scan, which stores them as candidates (`#kept`, session id to `stoppedAt`). In `applySnapshot`, after the new sessions are in place and **before** the three loops that clear `#stoppedAt` (a running tool, a working subagent, a registry `busy` or `waiting` after the Stop), for every candidate whose session the snapshot lists:

1. the candidate is settled: removed from `#kept`;
2. if `#stoppedAt` has the session already (a `Stop` since the daemon started), nothing more: the live finish wins;
3. if the snapshot's `activities.get(id)?.lastTurnAt` passes the test (§4.1), `#stoppedAt.set(id, stoppedAt)`.

Then the existing loops run on the restored value like on any other: a session that works now (a running tool, a working subagent, a registry `busy` or `waiting` stamped after the kept `stoppedAt`) loses it in the same pass. A restored `stoppedAt` is no different from a live one afterwards: the same cleanup drops it 10 s after its session is gone (`UNMATCHED_WAIT_GRACE_MS`), and `views` masks it beside an active subagent.

### 4.3 Hooks before the listing

Every place that ends a finish today (`#stoppedAt.delete`, or the new value of `applyLifecycle` `stop`) also drops the session's candidate, through one private helper, so a hook that arrives before the first scan lists the session wins over the file: `applyNotification` with a waiting type, `applyLifecycle` (`stop` and `end`), `applyToolStarted`, `applyPending` for a newly pending session.

### 4.4 How long a candidate waits for its session

The scan timing in the code:

- The daemon scans first when main asks: `startApp` awaits `running.refresh()` right after `startDaemonClient`, and a restarted host gets its `refresh()` in `restart`. Then every `POLL_INTERVAL_MS` (3 s, core `timings.ts`), and after every `Stop`, `StopFailure` and `SessionEnd` (`daemon.ts` `onLifecycle`).
- A scan lists a session only when the process probe holds a snapshot that shows its pid alive (`resolveLiveSessions` filters on `isAlive`; `createSnapshotProbe` answers `false` for every pid until its first snapshot, `EMPTY_SNAPSHOT`). The native probe's first snapshot is taken inside the first scan (`scanSessions` awaits `probe.refresh()`); the PowerShell fallback's can take up to `POWERSHELL_SNAPSHOT_TIMEOUT_MS` (30 s, core `liveness.ts`), and until then every scan lists no session.
- Once the probe has a snapshot, a scan lists every live session whose registry file it can read; a file caught while Claude Code rewrites it drops that session from that one scan (`scanner.ts` `readRecords`).

So an empty list is no picture (as `docs/design.md` "Excluded sessions" says for the excluded ids), and the first scan that lists any session is a complete one but for a registry file caught mid-write. The rule: **a candidate whose session is not listed is dropped at the first scan that runs `KEPT_FINISH_WAIT_MS` (2 × `POLL_INTERVAL_MS`, 6 s) or more after the first scan that listed at least one session.** The next poll after a file caught mid-write lists it, and the second poll is the spare. Never from an empty list: with no Claude Code session running at all, the candidates wait (and stay in the file, §3.2) until one runs. That is no age limit on a kept finish, only on how long it waits once the daemon sees.

With the native probe a candidate whose session is gone is dropped about 6 to 9 s after the start; with the PowerShell fallback up to about 30 s later.

The running candidates (§4.5) wait and are dropped by the same rule, and the same hooks (§4.3) drop them. When `#kept` and `#running` are both empty (at once, for a start without candidates), the store reports it once per daemon: `DaemonOptions.onFinishesSettled`, posted as `finishes-settled`, after which main carries nothing (§3.2).

### 4.5 A session that was running at quit

`SessionStore` gets the running set too (`keep(finishes, running)`), as candidates of their own (`#running`, a set of session ids). In `applySnapshot`, right after the kept finishes of §4.2 and before the same three clearing loops, for every running candidate whose session the snapshot lists:

1. the candidate is settled: removed from `#running`;
2. if `#stoppedAt` has the session now (a live `Stop` since the daemon started, or its kept finish restored just before), nothing more: a live finish wins, and a kept finish that still holds means the session did no new turn, so its kept mark (green, blue or taken off) stays;
3. if the session is idle as `views` computes it (no wait, no pending decision, no registry wait, no running tool, no working subagent, no registry `busy` after a Stop, no recent allow), and its activity has `lastTurnEnded === true` and a `lastTurnAt`, then `#stoppedAt.set(id, lastTurnAt)`: a new finish, stamped with the time of the record that ended the turn. No seen entry in main has that `stoppedAt`, so it is unseen (green).

So the status rule of `views` moves into a private method (`#statusOf(id)`), which `views` and this step both call: one rule of "idle".

Why each condition:

- *In the running set*: the owner's bound. An old session that was idle when the app last looked never turns green, however long ago its last turn ended.
- *Idle now*: a session still working or waiting has not finished; its `Stop` reaches the daemon live and makes a normal finish.
- *The last turn record ends a turn*: an idle session whose last record does not end a turn stopped another way (an interruption, `[Request interrupted by user`, is a `user` record, `subagent.ts` `INTERRUPTED_PREFIX`; a crash leaves an open turn), which today shows no ✓ either. `isTurnEnd` counts the synthetic limit record too, as a `StopFailure` makes a finish today.
- *Stamped with the record's time*: the daemon saw no `Stop`, and the record's `timestamp` is the closest time the transcript has to the turn's end. It is earlier than the app's start, which keeps the toast quiet (§5.5). The list orders the unseen finishes by activity (`renderer/rows.ts`), so a real time puts it in its place among them.

A session that waits on the sessions it prompted after the restore follows `waitsOn` as any finish: its new `stoppedAt` shows the ◌ while a recipient still works (`waitsOn` reads only the live state) and turns into the green ✓ when the last one goes idle.

The known overlap: a session in the running set because a background subagent worked, whose main turn had already ended before the quit, has that old turn end as its last turn record. If the subagent ended by the restore without a main turn after it, the session comes back with that old finish as unseen. That is the finish the subagent hid (§1, non-goals), shown green: never a finish that did not happen.

## 5. Interplay with the existing rules

1. **`acknowledgeFinish` and `clearFinish`, per `stoppedAt`.** Unchanged. A restored `stoppedAt` is the very number the seen entry was recorded with (the daemon's `Date.now()` written as a JSON number and read back), so `finishState` finds the kept mark. A seen entry seeded at startup whose finish the daemon does not restore is never matched again, as any stale entry today.
2. **The seen watch** (`main/seen-elsewhere.ts`, `watchSeen`): a restored unseen finish counts like a live one, so a session whose VS Code tab is in front after the restart is acknowledged after `SEEN_DWELL_MS`, as for a finish that came in while the app ran.
3. **`waitsOn`.** Computed from the live state, so unchanged: a restored finish of a session whose recipients still work shows the ◌ and becomes a ✓ when the last one goes idle, with its kept mark.
4. **The tray's done mark and `quietFinishes`.** `trayState` counts a restored unseen finish, as it did before the restart. `quietFinishes` compares the session's `stoppedAt` with a due mark's time; the restored `stoppedAt` is the same number, so a finish that was quiet stays quiet.
5. **The finish toast** (`main/notifier.ts` `createNotifier`). It toasts a `stoppedAt` it has not seen, after its first call. A restored `stoppedAt` that appears after the first tick (a session the PowerShell probe lists late) would toast. **Decision: a restored finish never toasts, the new one of §4.5 included.** `createNotifier` gets the time it was created (`startedAt`, main's `Date.now()`), and a `stoppedAt` before it is no news: every restored value is earlier (a kept one was set in an earlier run, a new one is the time of a record written while the app was off), and every live one is later (the daemon stamps a `Stop` with its `Date.now()` on arrival; the host and main read the same clock). Why quiet: a toast says "this just happened", and these finishes happened while the app was off, minutes or hours ago; the notifier already keeps quiet about "a stop that already happened" at its first call, and the tray's green and the list's green ✓ show them, as a returned exclusion shows only in the list (`docs/design.md` "Excluded sessions"). A burst of toasts after every update would teach the user to ignore them. A `Stop` that arrives between the host's start and the notifier's creation stays quiet as today (the first call only learns it). A host restart needs nothing: the notifier remembers the values it saw.
6. **Excluded sessions.** The restore ignores exclusions: an excluded session's finish is kept and restored like any, and the tray and the toast leave it out through `quietFinishes` as today. Nothing in `config.json` changes.
7. **The overlay** reads the seen map on load and on every `shown` (`renderer/useSeenFinishes.ts`), and the state as before; it needs no change.
8. **A host restart within one run** (the daemon host ended and `restart` started a new one): the new store gets the finishes and the running set main would write at that moment as candidates, so the list's ✓ marks come back with the reconnect instead of vanishing, and a session that ended its turn while the host was down comes back green.

## 6. Tests

All with invented data (`CONTRIBUTING.md` "Invented data in tests"): fresh UUIDs, invented times, `p:\proj\alpha`-style folders.

- **core `transcript.test.ts`:** `lastTurnAt` is the latest `user` or `assistant` record's `timestamp`; a later `system`, `attachment`, `ai-title`, `custom-title` or `last-prompt` record does not move it; a record without a parseable `timestamp` does not either; absent without such a record. `lastTurnEnded` is `true` when that record is an `assistant` record with `stop_reason: "end_turn"` or the synthetic model, absent after a `tool_use` answer, a `user` prompt, a `tool_result` or an interruption.
- **daemon `session-store.test.ts`:** a candidate is restored when its session is listed and `lastTurnAt` is at most `stoppedAt + KEPT_FINISH_TOLERANCE_MS`; dropped when it is later or absent; a live `Stop` before the listing wins; a `PreToolUse`, a waiting `Notification`, a new pending decision or a `SessionEnd` before the listing drops it; a running tool, a working subagent or a registry `busy` stamped after the kept time clears the restored value in the same snapshot; the first state that lists the session carries the restored `stoppedAt` (one emit); empty snapshots never drop a candidate; an unlisted candidate is dropped at the first scan `KEPT_FINISH_WAIT_MS` after the first non-empty one and not before; `onFinishesSettled` fires once, at once without candidates, and only when both kinds are settled. The running set (§4.5): a listed, idle session whose last turn record ends a turn gets `stoppedAt` equal to its `lastTurnAt`; none when it is working or waiting, when its last turn record does not end a turn, when `lastTurnAt` is absent, or when it is not in the running set; a live `Stop` before the listing wins; a kept finish that holds wins over it, one that fails gives way to it; a running candidate waits through empty scans and is dropped by the same wait as a kept finish.
- **daemon `daemon.test.ts`:** `startDaemon` with `keptFinishes` on an invented Claude directory (core `testing.ts` `writeSessionRecord`, a written transcript): the state after the first `refresh` carries the kept `stoppedAt`; with `runningAtQuit` and a transcript ending in an `end_turn` record, it carries that record's time.
- **desktop `contract/daemon-state.test.ts`:** `lastTurnAt` and `lastTurnEnded` in `ACTIVITY_FIELDS`; the state it posts then carries both through `sanitizeState`.
- **desktop `daemon-host/protocol.test.ts`:** `start` with `finishes` and `running` read item by item (a bad item dropped with a warning, the start kept); `finishes-settled` read.
- **desktop `daemon-host/host.test.ts`:** the host passes both lists to `startDaemon` and posts `finishes-settled` from the callback.
- **desktop `main/daemon-client.test.ts`:** `kept()` is called for the first start and again for a restart, and both lists travel in each `start`; `finishes-settled` reaches `onFinishesSettled`.
- **desktop `main/kept-finishes.test.ts`:** the reader: missing, each bad-file reason (`running` included), a good file; no log line carries an id or a time. `keptFinishesOf`: the marks from `finishesSeen` per `stoppedAt`; the running set holds a `working` and a `waiting` session and an idle one that waits on a session it prompted, never a plain idle one; the carried entries and running ids only while unlisted and until settled; the sort. The store with fake timers and a fake `write`: no write for an unchanged start; one write 5 s after the first change, none sooner, the newest text; at most one per 5 s under constant change; `flush` cancels the timer and writes now; writes never overlap and the last text wins; a failing write logs once per run and again on recovery.
- **desktop `main/quit-sequence.test.ts`:** the persist runs after the cleanup, in parallel with the daemon stop, is awaited before `removeRecord` and the quit, and a persist that hangs or fails does not hold the quit beyond its bound.
- **desktop `main/notifier.test.ts`:** a `stoppedAt` earlier than `startedAt` that appears after the first call does not toast, with the setting on and the overlay hidden; a later one does.

`pnpm verify` must exit 0 after each task (knip included: every new export used).

## 7. Docs to update

- **`README.md`**, the tray section, the sentence quoted in "Why" becomes: "The app keeps the finishes, which of them you have seen and which ✓ you took off, in `finishes.json` beside `config.json`, and brings them back when it restarts (an update, a quit and a start, a crash): a session that did not work meanwhile shows its ✓ as before, green, blue or taken off. A session that was working (or waiting) when the app quit and finished its turn meanwhile shows a green ✓, without a toast. A session that was idle when the app quit and worked meanwhile shows none until it finishes its next turn. A change reaches the file within a few seconds, and quitting writes it too." In "Done with a row: Delete or Backspace", "The ✓ taken off is kept in memory only, like the seen finishes." becomes "The ✓ taken off is kept across a restart, like the seen finishes."
- **`CONTRIBUTING.md`:** "Shared data": add `finishes.json` (the kept finishes, `main/kept-finishes.ts`) to the list of `userData` files, and that the hand-over between builds keeps them. Module index: a new entry for `main/kept-finishes.ts` (the file, its name, version and strict reader, `keptFinishesOf`, the coalesced atomic chained write, `KEPT_FINISHES_WRITE_DELAY_MS`, `flush` and the quit sequence's `setPersist`); a new daemon entry for `session-store.ts`, limited to the restore (`keep` with the kept finishes and the running set, `KEPT_FINISH_TOLERANCE_MS`, `KEPT_FINISH_WAIT_MS`, `KeptFinish`, the new finish of a session running at quit, `#statusOf`, the settled report), since it is now the one home of that rule; `shared/session-finished.ts`: "in memory only" becomes "kept across a restart by `main/kept-finishes.ts`"; `daemon-host/protocol.ts`: `finishes` and `running` in `start`, and `finishes-settled`; `main/daemon-client.ts`: both sent with every start (`kept`), `onFinishesSettled`; `main/notifier.ts`: no toast for a `stoppedAt` before its `startedAt`. The coupling table's transcript row: `SessionActivity.lastTurnAt` and `lastTurnEnded` (the `timestamp` of the `user` and `assistant` records, and core `cross-session.ts` `isTurnEnd` on the last of them), read by daemon `session-store.ts` for the restore.
- **`docs/design.md`:** a new paragraph "**Kept finishes**" in §7 `apps/desktop`, after the to-do mark's, with the decisions of §2.2, §3.5 and §4 in short (who owns what and why, the file and its write, the quit paths and why no session-end write, the transcript test and its unmeasured tolerance, the wait, the running set and the new finish of §4.5, and why restored finishes do not toast); in "The daemon host", the "typed protocol" bullet names `finishes` and `running` in `start` and `finishes-settled`, and "A lost host" says that a restarted host gets the finishes and the running set back. The comments in code that say "in memory only, as the daemon's `stoppedAt` itself" (`shared/session-finished.ts` `acknowledgeFinish`, `main/index.ts` above `finishesSeen`) change with the code.
- **`docs/live-test.md`:** §8.

## 8. Live test steps (`docs/live-test.md`, section Q)

Section Q's two steps (78, 79) are replaced by the five below; every step after them moves up by three (the old 80 becomes 83, and so on to the end), and the references to later steps move with them: "a 86. lépés commitja" (old step 87) becomes "a 89. lépés commitja", "A 88. lépés kérdéses commitjára" (old step 89) and "kérd újra a 88. lépés láncát" (old step 96) become "91.". The references to steps before 78 stay. The header's version lines are the release's, not this change's.

78. **Teendő:** a teszt-A-ban és a teszt-CLI-ben küldd el, és állj félre:
    ```text
    Mondj egy szót.
    ```
    Amikor mindkettő zöld ✓, nyisd meg a listát, jelöld ki a teszt-CLI-t, és nyomj kétszer Szóközt (betekintés be és ki). A teszt-A-n T kétszer („teendő 📌”), a teszt-B-n Delete (ha van rajta ✓, kétszer), hogy kizárva legyen. A trayben kapcsold be az **Értesítés, ha egy session végzett** pontot. Aztán rögtön tray, **Kilépés**, és indítsd el újra a ClaudeSwitchert a Start menüből. **Elvárt:** a naplóban új `[claudeswitcher] start: version …` sor, és nincs `finishes.json not used` sor. A listában a teszt-A zöld ✓ a „teendő 📌” címkével, a teszt-CLI kék ✓, a teszt-B a „Kizárt (1)” csoportban. A tray zöld, a tooltip „ClaudeSwitcher: 1 végzett”. Nem jön „végzett” toast. Az **Állapot**: „újraindítások eddig: 0”, a számlálók elölről.
79. **Teendő:** a teszt-A-n Delete egyszer (a ✓ lekerül, a „teendő 📌” marad). Aztán rögtön **Kilépés**, és indítsd újra az appot. **Elvárt:** a teszt-A ✓ nélkül, „teendő 📌” címkével; a teszt-CLI kék ✓; a tray nem zöld.
80. **Teendő:** **Kilépés**. Amíg az app nem fut, a teszt-CLI-ben küldd el: `Mondj még egy szót.`, és várd meg a választ. Aztán indítsd el az appot. **Elvárt:** a teszt-CLI sora ✓ nélkül, szürke ○. A régi kék ✓-je elveszett, mert azóta dolgozott; új zöld ✓ sem jön, mert a kilépéskor nem dolgozott. A teszt-A továbbra is ✓ nélkül, „teendő 📌”. Ha a teszt-CLI-n mégis ✓ van, írd meg.
81. **Teendő:** a teszt-A-ban küldd el:
    ```text
    Írj egy kb. 600 szavas novellát egy világítótoronyról. Eszközt ne használj.
    ```
    Amíg a teszt-A ír (a listában ◐), tray, **Kilépés**. Várd meg a VS Code-ban, hogy a teszt-A befejezze a választ. Aztán kattints a böngészőre, és onnan indítsd el az appot a Start menüből (a teszt-A tabja ne legyen elöl). **Elvárt:** a teszt-A zöld ✓ („Épp végzett”), a „teendő 📌” címkével; a tray zöld, a tooltip „ClaudeSwitcher: 1 végzett”. Nem jön „végzett” toast, pedig az értesítés be van kapcsolva. A teszt-CLI továbbra is ✓ nélkül. Ha a teszt-A ✓ nélkül jön vissza, vagy kék, írd meg.
82. **Teendő:** a teszt-A-n T (leveszi), a csoportban a teszt-B-n Delete (visszahozza), és a trayben kapcsold vissza ki az **Értesítés, ha egy session végzett** pontot. **Elvárt:** a teszt-A címke nélkül, a teszt-B a listában; egyik sincs kizárva, auto módban vagy jelölve. A szabályok része így indul.

What each step measures: 78 the restore of an unseen and a seen finish after the tray's quit (at once, so the quit's own write, not the coalesced one, carries the marks), the quiet toast of a restored finish (§5.5), and the unmeasured tolerance (§4.1): if the teszt-A or the teszt-CLI comes back without its ✓, the tolerance or its assumption is wrong. 79 the cleared mark. 80 the transcript test of a session that worked while the app was off, and the running set's bound (an idle session never turns green). 81 the new finish of a session running at quit (§4.5) and its quiet toast. The update's quit takes the same `before-quit` path as 78 (§3.5); the owner sees it at the first update after the release that carries this change.

## 9. Task plan

One implementer at a time; each task stages exactly its files and stops; `pnpm verify` after each.

1. **core: the transcript's last turn record.** `SessionActivity.lastTurnAt` and `lastTurnEnded` (§4.1). Files: `packages/core/src/types.ts`, `packages/core/src/transcript.ts`, `packages/core/src/transcript.test.ts`, `apps/desktop/src/contract/daemon-state.test.ts`. Commit: `feat(core): read the time of the transcript's last turn record`.
2. **daemon: restore kept finishes.** `SessionStore.keep`, both kinds of candidates in `applySnapshot` (§4.2, §4.5) and the hooks, `#statusOf`, the wait and the settled report, `KeptFinish`, `DaemonOptions.keptFinishes`, `runningAtQuit` and `onFinishesSettled` (§4). Files: `packages/daemon/src/session-store.ts`, `packages/daemon/src/session-store.test.ts`, `packages/daemon/src/daemon.ts`, `packages/daemon/src/daemon.test.ts`. Commit: `feat(daemon): restore kept finishes that still hold`.
3. **desktop: keep the finishes in `finishes.json`.** The protocol and the host (§2.3), the client's `kept` and `onFinishesSettled`, `main/kept-finishes.ts` with the running set (§3), the quit sequence's `setPersist`, the notifier's `startedAt`, the wiring in `main/index.ts`, the comment in `shared/session-finished.ts`. Files: `apps/desktop/src/daemon-host/protocol.ts`, `protocol.test.ts`, `host.ts`, `host.test.ts`; `apps/desktop/src/main/daemon-client.ts`, `daemon-client.test.ts`, `kept-finishes.ts`, `kept-finishes.test.ts`, `quit-sequence.ts`, `quit-sequence.test.ts`, `notifier.ts`, `notifier.test.ts`, `index.ts`; `apps/desktop/src/shared/session-finished.ts`. Commit: `feat(desktop): keep the finish marks across a restart`.
4. **docs.** §7 and §8. Files: `README.md`, `CONTRIBUTING.md`, `docs/design.md`, `docs/live-test.md`. Commit: `docs(repo): describe the kept finish marks`.

Task 3 is the largest. It stays one task because its parts have no use apart: the protocol's lists have nothing to carry without main's store, and the store restores nothing without the protocol.

The running set and its new finish (§4.5) are not a task of their own: they touch exactly the files of tasks 1 to 3 (`transcript.ts`, `session-store.ts`, `protocol.ts`, `kept-finishes.ts`, `notifier.ts`), so a separate task would make two commits per file and the per-step snapshots `CLAUDE.md` asks for then, for no review gain. Each of the three tasks carries its part, and its tests name it.

## 10. Open questions for the owner

None open. The first draft's two were answered on 2026-12-07: a session running at quit that finished meanwhile comes back green (§4.5), and the loss of a ✓ a running subagent hides at quit is accepted (§1, non-goals).
