# ClaudeSwitcher

[![verify](https://github.com/csiszaralex/ClaudeSwitcher/actions/workflows/verify.yml/badge.svg)](https://github.com/csiszaralex/ClaudeSwitcher/actions/workflows/verify.yml)

A Windows tray app that shows every running Claude Code session in one list and lets you answer their permission prompts without hunting for the right window.

## Why

If you run many Claude Code sessions at once, most of the time goes into window hunting: which one is waiting for approval, which one is still working, which one finished ten minutes ago. A session that waits for a "yes" just sits there until you happen to look at its window. If you are doing something else meanwhile, watching a film for example, you either keep switching windows or you miss it.

ClaudeSwitcher keeps an eye on the sessions for you. The tray icon changes when a session waits for you, a hotkey brings up a compact list of all sessions, and a pending permission request can be decided right in that list. One key jumps to the session's VS Code window, and to its Claude Code tab.

<!-- TODO(screenshot): overlay with a pending permission decision -->
*Screenshot of the overlay: coming soon.*

## What it does

- **One list of all sessions**, each with its state: waiting for you, working, just finished, idle.
- **Permission decisions from the list.** Allow or deny a tool call (with an optional reason for the session), allow it with a project-level or machine-level rule, let file edits through for the rest of the session, answer a question Claude asks, or reject a plan with feedback.
- **The native prompt stays.** The prompt in VS Code (and on your phone, with Remote Control) stays open the whole time. Whichever answer comes first wins; the app is a second place to decide, not a replacement.
- **Jump to the session.** Brings the session's VS Code window to the front, and then its exact Claude Code tab.

It never starts, stops or prompts a session, and it writes no permission rules itself: when you allow with a rule, Claude Code writes the rule.

## Requirements

- **Windows.** Window focusing uses Win32 calls; no other platform is supported.
- **Claude Code in the VS Code extension.** That is what the app is built for and tested with. Sessions started another way (for example `claude` in a terminal) are not filtered out, and their hooks do reach the app, but the app is mostly tested with the extension. For a terminal session the jump brings up the terminal's window, not the exact tab (see [The list](#the-list)).
- **The GUI is in Hungarian.** The labels below are quoted as the app shows them, with an English gloss.

## Install

Download `ClaudeSwitcher-Setup-<version>.exe` from the [latest release](https://github.com/csiszaralex/ClaudeSwitcher/releases/latest) and run it. The installed app brings its own runtime; nothing else is needed.

The installer is not signed, so Windows SmartScreen warns about the downloaded file ("Windows protected your PC"): click "More info", then "Run anyway". To build the installer from source instead, see [`CONTRIBUTING.md`](CONTRIBUTING.md#building-the-installer).

The installer installs for the current user only, without administrator rights, under `%LOCALAPPDATA%\Programs\ClaudeSwitcher`. It asks whether you want a Start menu shortcut (on by default) and a desktop shortcut (off by default), and remembers the answer for the next install. If ClaudeSwitcher is running, the installer asks it to quit through its normal exit path; it never kills it.

### Updating

The installed app looks for a new release at start-up and every 6 hours, and downloads it in the background. When it is ready, a **"Frissítés elérhető"** (update available) popup asks what to do, once the list is closed:

- **"Frissítés most"** (update now): installs the update silently and starts the new version; the settings and the Claude Code integration stay. Requests still waiting are left to the prompts in VS Code.
- **"Most ne"** (not now, also Enter and closing the popup): nothing happens. The update stays on offer in the tray menu, where **"Frissítés keresése most"** (below) now reads **"Frissítés a/az <version> verzióra"** (update to version <version>; the article, "a" or "az", fits the number): a click installs it the same way, without the popup. After a restart, the start-up check offers it again, in the item and in the popup (while the checks are on). A skipped version that **"Frissítés keresése most"** offered is the exception: the automatic checks leave it, so only another manual check offers it again.
- **"Verzió kihagyása"** (skip this version): the tray item reads **"Frissítés keresése most"** again, and the automatic checks never offer or download this version again, not even after a restart. The next newer release is offered as usual. Only **"Frissítés keresése most"** still offers it.

Nothing is installed without one of those two clicks. Turn the checks off with **"Frissítések keresése"** (check for updates) in the tray or the settings window.

**"Frissítés keresése most"** (check for an update now) in the tray menu checks on request, even with the checks off. While it runs, the item reads **"Frissítés keresése…"** and cannot be clicked. While a downloaded update is on offer, the item is **"Frissítés a/az <version> verzióra"** instead, which installs it. The check ends in one of these, once the list is closed:

- a newer release, even a skipped one: it is downloaded, and the popup above asks what to do. Skipping it again keeps it skipped;
- nothing newer: a box says **"A legfrissebb verzió fut (<version>)."** (the latest version is running);
- the check or the download fails: a box says **"Nem sikerült ellenőrizni a frissítést. Részletek a naplóban."** (could not check for an update, details in the log).

If an automatic check is running at the click, the item waits for its result instead of starting a second check. The first start after an update that adds a new setting shows the **"Első beállítás"** window once, for that setting.

## First start

On the first start the **"Első beállítás"** (first setup) window opens. It shows the settings you have not confirmed yet; **"Mentés"** (save) confirms everything the window shows.

The window's **"Claude Code-integráció"** (Claude Code integration) section is what connects the app to Claude Code. Click **"Telepítés"** (install). This changes your Claude Code user settings, `~/.claude/settings.json` (or `settings.json` under `CLAUDE_CONFIG_DIR`, if you set that variable):

- it adds one HTTP hook for each Claude Code event the app listens to. Each hook posts to the app on `http://127.0.0.1:47821/hooks/...` with an `Authorization: Bearer $CLAUDESWITCHER_TOKEN` header;
- it sets `env.CLAUDESWITCHER_TOKEN`, the app's own token.

It leaves your other hooks and settings alone. Before the first write that changes an existing file it saves a copy next to it, `settings.json.claudeswitcher-backup` (an existing copy is never overwritten). If the file cannot be read or parsed, it writes nothing.

Claude Code sessions started after the install report to the app; sessions already running may need a restart. If the app is not running, Claude Code behaves exactly as without the hooks.

To undo it, open the same window and click **"Eltávolítás"** (remove). It removes only the app's own entries.

## Using it

### The tray

The tray icon is a grey dot while nothing waits and nothing works. It turns orange when a session waits for a yes or a no, and burgundy when a request waits for a choice: a question to answer or a plan to review (burgundy wins when both wait). It turns lemon yellow, the colour of the list's ◆, when the only requests left are ones the app has let go of (see [Deciding a request](#deciding-a-request)): they wait for you at the session's own prompt. Orange and burgundy win over lemon, because those requests you can still decide in the list. Each session counts the way its row in the list shows it. When a session has finished its turn and you have not opened it since (the green ✓ in the list), the icon turns green (not for a session you moved out of the list, see [Excluding a session](#excluding-a-session)), or, while something waits (lemon included), gets a green ring around the waiting colour. Opening that session from the list (Enter, or a double click) clears its mark and turns its ✓ blue, even when the app finds no window to bring to the front (a session in a terminal the app does not recognise, for example); its next turn clears the mark too, and so does **Backspace** on its row (see [Taking a ✓ off a row](#taking-a--off-a-row)). A session in VS Code counts as opened too when you bring up its tab another way (a click on the tab, Ctrl+Tab, Alt+Tab to its window) and keep it in front for about a second, while the list is closed: the app reads VS Code's window title for this, so it works only while the title shows the active tab (`${activeEditorShort}`, which VS Code's default `window.title` does), and it leaves alone two sessions of one window whose tabs show the same title. After a jump from the list it waits until the window shows the jumped-to tab (at most five seconds), so the tab that was in front in that window before does not count as seen on the way. A session in a terminal still needs the list. The green lasts exactly as long as a green ✓ is in the list, or a ◷ row (a turn the usage limit ended, see [The list](#the-list)) you have not opened since it stopped: such a turn counts as finished too, and its ◷ stands in for the ✓. The app keeps the finishes, which of them you have seen and which ✓ you took off, in memory only: after it restarts, no session shows a ✓ until it finishes its next turn. When nothing waits and no finish is unseen but a session works (the ◐ in the list, a running subagent included), or a finished session still waits on the sessions it prompted (the ◌), the icon is blue. When a request the app can still decide has waited longer than 540 seconds, the icon flashes, about once a second, between its normal image and a red dot with a white exclamation mark: the app lets go of the request at 590 seconds (see [Deciding a request](#deciding-a-request)). The flashing stops when no such request is left. The tooltip says how many sessions wait, adds **"választásra vár"** (waits for a choice) for a burgundy icon and **"az app elengedte"** (the app let go of it) for a lemon one, then **"N végzett"** (N finished) for the finished sessions not opened yet and **"N dolgozik"** (N working) for the working ones, the ◌ rows included. Clicking the icon opens the list. The right-click menu:

- **"Megnyitás"** (open): opens the list.
- **"Gyorsbillentyű: Shift+Alt+Space"** (hotkey): the hotkey in effect, or what is wrong with it if it could not be registered.
- **"Beállítások…"** (settings): the settings window, with the integration section.
- **"Napló megnyitása"** (open the log): opens the log file in your default text editor. The app writes its diagnostic lines, and any uncaught error, to `%APPDATA%\@claudeswitcher\desktop\logs\claudeswitcher.log`. At 1 MiB the file moves to `claudeswitcher.old.log` (replacing the previous one) and a new one starts. The first line of a run names the version. Send the file in when reporting a problem.
- **"Frissítés keresése most"** (check for an update now): the installed app only; looks for a new release now, and reads **"Frissítés keresése…"** while it does. Once a new release is downloaded and not skipped, or once this check downloaded a skipped one and you did not skip it again, the item reads **"Frissítés a/az <version> verzióra"** (update to version <version>) instead, and a click installs it. See [Updating](#updating).
- The quick toggles: **"Induljon el bejelentkezéskor"** (start at login), **"Elrejtés az utolsó döntés után"** (hide the list after the last decision), **"Ugrás a pontos Claude-tabra"** (jump to the exact Claude tab), **"Értesítés engedélykérésnél"** (notify on a permission request), **"Értesítés, ha egy session végzett"** (notify when a session finished), **"Frissítések keresése"** (check for updates, see [Updating](#updating)). All are on by default except the notification for a finished session; see [Notifications](#notifications).
- **"Kilépés"** (quit).

If the installed integration is out of date, a line **"Integráció elavult, telepítsd újra"** (integration out of date, install again) appears in the menu, with the reason in brackets: **"hiányzó hook"** (a newer version expects a hook the old install lacks) or **"rossz token"** (the token in `settings.json` is not the app's, for example in a `settings.json` brought from another machine; every hook would then be rejected). Clicking the line opens the settings window, where the integration row shows the same advice and reasons, and **"Telepítés"** fixes it. One case needs a hand edit first: when the `env` value in `settings.json` is not an object, the install cannot put the token into it, so the line says **"javítsd kézzel a settings.json fájlt, majd telepítsd újra"** (fix settings.json by hand, then install again), with the reason **"az „env” érték nem objektum"** (the "env" value is not an object).

### Notifications

With the list closed, a Windows toast tells you when a session needs you, so a request does not wait unseen:

- **"Értesítés engedélykérésnél"** (on by default): a toast **"<session> engedélyt kér"** (asks for permission) for every new permission request. The text is the request as the row shows it, with the source label first when the source stands out (for example `claude -p · Bash: pnpm test`). A second request of the same session notifies again.
- **"Értesítés, ha egy session végzett"** (off by default): a toast **"<session> végzett"** (finished) when a session ends its turn, with the start of its last answer. A session that waits on the sessions it prompted (◌ in the list) gets it only when the last of them is idle, once. It is off because every turn ends this way, which is noisy with many sessions.

Both can be switched in the tray and in the settings window, and take effect at once. Clicking a toast opens the list with that session selected. Nothing is shown while the list is open, a session you moved out of the list sends no **"végzett"** toast (see [Excluding a session](#excluding-a-session)), and a request that was already waiting when the app started does not notify (the tray icon shows it). Windows "Do not disturb" (Focus) and full-screen rules can hold a toast back; it then waits in the notification centre. Toasts are meant for the installed app: a repo build may show none, and the log says when toasts are unsupported.

### The list

The default hotkey is **Shift+Alt+Space**; change it in the settings window (**"Gyorsbillentyű"**). The list appears on the display where the mouse is and hides when it loses focus. Each row starts with a marker:

| Marker | Meaning |
|---|---|
| ● (orange) | "Válaszra vár": waiting for you, with a yes or a no |
| ● (burgundy) | "Választásra vár": waiting for a choice, a question or a plan |
| ◐ | "Dolgozik": working |
| ◌ (teal) | "Végzett, de vár a sessionökre, amelyeket megkért": its turn ended, but sessions it prompted still work on its message |
| ✓ (green) | "Épp végzett": just finished, and you have not opened it since |
| ✓ (blue) | "Végzett, már megnyitottad": finished, and you have opened it since |
| ◷ (violet) | "Használati limit miatt állt meg": the turn ended because the account hit its usage limit |
| ○ | "Tétlen": idle |
| ◆ | the app let go of the request; decide it at the session's own prompt |

After the marker comes the session's name, the one its tab shows in the VS Code extension: the title you gave it when you renamed the session, else the title Claude Code generated for it. The app reads it from the end of the session's transcript. While the transcript shows no title yet, the row shows the session's name from Claude Code's session registry, else its folder's name. When the row shows the tab title and the registry name (or the folder name) differs, the name's tooltip adds it on a second line (**"Más néven: …"**, also known as). The same name is used everywhere the app names a session: the order of the rows, the **"Vár:"** and **"←"** texts below, and the toasts.

The rows are grouped by their marker, in this order: orange ●, burgundy ●, ◆, green ✓, ◐, ◌, blue ✓, ◷, ○. In the two ● groups the longest waiting row comes first (a request the app holds is let go after 590 seconds): a row with such a request counts from the oldest one's arrival, any other from when its wait began. When the list opens it selects the longest waiting row of the two groups; if no row waits, not even a ◆ row, the top green ✓; without one it keeps the selected row, or selects the top one. The ◐ rows go by name, so they do not swap places while they work. Among the green ✓ rows the one that finished earliest comes first, so the finish waiting longest for you is on top. In the other groups the most recently active row comes first (its last transcript event, its finish or its wait, whichever is latest); rows with the same time go by name.

While the list is open, a new request the app can decide moves the selection to its row, unless the selected row has a request of its own or you typed in a text field within the last 1.5 seconds. After you decide a request in the app, the selection moves on: it stays on the same session while that session has another request you can decide, else it moves to the longest waiting row. When nothing waits any more, it goes back to the row it was on before a new request moved it away, if that request is the one you just decided and that row is still in the list. You keep that way back only until you move the selection yourself (the arrows, a click, the search), the list hides, or it was used once. Otherwise, with **"Elrejtés az utolsó döntés után"** on, the list hides; with it off, the selection moves to the top green ✓, and without one it stays where it is.

The status bar at the bottom shows, on the left, where the selected session comes from (the source label described under [Deciding a request](#deciding-a-request)) and its folder, shortened in the middle when it is long (the full path is in its tooltip). While a decision panel is open, the left part stays empty: the panel names the source and the request's folder itself, and so does the notice that stands in for a panel that cannot be shown. On the right, the hint **"Keresés: / vagy Ctrl+K"** (search, see [Searching the list](#searching-the-list)), then, while a session's usage limit has not reset yet, the account's limit and until when it lasts (for example **"5 órás limit 22:20-ig"** or **"heti limit hétfő 8:00-ig"**; with several, the one that resets last, because until then no session can work), then the app's version (a build from the repo shows `0.0.0`) and **"ellenőrizve"** (checked), how long ago the app last scanned the sessions, for example `0.7.0 · ellenőrizve: 2 mp`.

A ◌ row is a session that prompted other sessions with Claude Code's cross-session messages (`SendMessage`) and ended its turn right after, while they still work on the message. Its text names them instead of its last answer, for example **"Vár: BohemApp, CRM master"** (waits on), and it does not count as finished: no ✓, no green in the tray, no "végzett" toast. A recipient counts while it works or waits for you; once the last one is idle (or gone), the row shows its ✓ again, for the same finish. When a recipient replies, the reply is a new prompt to the session, so it simply works again (◐). The rows of the recipients start their text with the sessions they work for, for example **"← Orchestrator"**, several separated by commas. The app reads the link from the transcripts: a message counts from its arrival until the end of the recipient's turn that handles it.

A ◷ row says which limit stopped it and when it resets, in your local time: "Elérte az 5 órás limitet, 22:20-kor folytathatod.", "Elérte a heti limitet, hétfő 8:00-kor folytathatod.", or for a limit the app does not know, "Elérte a használati limitet, …-kor folytathatod.". Once the reset time has passed it says "A limit lejárt, folytathatod." The app reads the limit from the session's transcript, and the marker stays until the session's next prompt or answer shows up there.

Keys: the arrows move the selection, **Enter** jumps to the selected session (so does a double click), **Tab** moves into the answers when the selected session asks a question the app can answer (see [Deciding a request](#deciding-a-request)), moves between the panel's buttons on another request, and jumps like Enter on a row without one, **Space** shows its conversation without jumping (see [Peeking into a session](#peeking-into-a-session)), **Backspace** takes the ✓ off a finished row (see [Taking a ✓ off a row](#taking-a--off-a-row)), **Delete** moves a session out of the list or brings it back (see [Excluding a session](#excluding-a-session)), **Shift+Delete** moves it out until a time (see [Excluding a session until a time](#excluding-a-session-until-a-time)), **/** or **Ctrl+K** searches the list (see [Searching the list](#searching-the-list)), **Esc** hides the list and gives the focus back to the window you were in before it opened. It does so when you release the key, so that window never gets the Esc (a browser showing a video full screen would leave full screen). The jump works the same way: Enter (on a row, in the search, in the peek, or on a focused jump button) and Tab jump when you release the key, so the session's window never gets the key, and a held Enter jumps once. The same happens when the list hides after your last decision, or when you press the hotkey again while the list has the focus. Clicking elsewhere hides the list and leaves the focus where you clicked, and a jump leaves it on the session's window. When you opened the list from the tray icon, the taskbar was in front, so the focus goes nowhere in particular; neither does it go to the desktop, to a window that has closed or been minimised since.

The jump brings the session's window to the front. For a VS Code extension session that is its VS Code window, and with **"Ugrás a pontos Claude-tabra"** on, its Claude Code tab too. VS Code takes the focus when it switches the tab, which would close a list opened again in the meantime, so the app asks it to switch only when the tab is not in front already and the list is not open again. An open list can still close if you open it before VS Code has switched the tab (measured: about half a second after the request). VS Code runs all its windows in one process, so the app finds the right one by its title: the one window whose title shows the session's tab comes up at once. That needs a `window.title` that shows the active editor, as VS Code's default does; when no single window matches, the app asks the `code` command to bring up the folder's window, which takes about a second. For a terminal session it is the window that shows its terminal: a Windows Terminal window or the VS Code window whose integrated terminal runs it. A classic console window (`conhost.exe pwsh`) came forward too in a live test. Only the window comes forward, not the exact tab: Windows Terminal stays on the tab it shows, and VS Code does not open its terminal panel on the session's terminal. When the app finds no terminal window but the session runs under VS Code (a `claude -p` started from an extension session, for example), it jumps to that VS Code window instead. In Git Bash the jump can find nothing: `claude` installed by npm (its sh shim) and a bash started inside bash break the chain of parent processes, which hides the terminal from the app (see "Mapping to terminal windows" in [`docs/design.md`](docs/design.md)). In a live test (2026-11-17, 0.7.0) the native `claude.exe` in a Git Bash tab of Windows Terminal did not come forward either; which step failed was not recorded. Git Bash in VS Code's integrated terminal was not tested. The native `claude.exe` started from PowerShell or cmd works.

### Searching the list

**/** or **Ctrl+K** opens a search field at the top of the list (**"Session keresése…"**) and puts the cursor in it; Ctrl+K again while the field is open only brings the cursor back, and a / typed in the field is part of the query. Type part of a session's name: the list shows only the sessions that contain it in their shown name, in their name from the session registry, or in their project folder's name, in their usual order, and selects the first of them. The excluded sessions are found too (see "Excluding a session"), after all the others, dimmed and with the **"kizárt"** tag, so the first match is a session you have not excluded whenever one matches. Case and accents do not matter: "crm" finds "CRM master", "ajanlat" finds "Ajánlatok…". There is no fuzzy matching. The arrows move between the matches while you type, and **Enter** jumps to the selected one, exactly as Enter on its row does (it also counts its finish as seen). When nothing matches, the list says **"Nincs találat"** (no match), and Enter does nothing. **Esc** closes the search and brings back the full list, with the selection kept; the next Esc hides the list. The search starts closed every time the list opens.

The search opens with / or Ctrl+K instead of plain typing because the decision panel uses letter keys for its buttons (D denies at once), so a letter would search on one row and decide on another. While the field has the cursor, the letters go into the field, not to the panel.

### Peeking into a session

**Space** on the selected row shows that session's recent conversation in place of the list, read only, without jumping to its window. On top it names the session, its state as its row shows it (for example **"Dolgozik"**) and its folder. Below, oldest first and scrolled to the newest:

- your prompts and the session's answers, as full text with their line breaks, code blocks (between ```` ``` ```` lines) in a monospace box. Nothing is read as HTML or Markdown otherwise. A prompt's images show as a note (**"(1 kép)"**), a slash command as one line (`/model opus`);
- each tool call on one line, without its output: the tool and the same short detail the list shows, for example `Bash: pnpm verify`;
- a message from another session (`SendMessage`), after **"← "** and the sender's name, the way its row names it when it runs, else the name the message gave.

System reminders, tool results, thinking and the other records of the transcript are left out. The peek shows the last 20 turns (a turn starts at a prompt, a slash command or a message from another session), read back from the end of the transcript, at most 16 MB of it; a single text longer than 20 000 characters is cut, with **"… A szöveg itt le van vágva, túl hosszú."** after it. While it is open it follows the session: every second it reads the transcript again if it changed, and it stays at the bottom only when you were at the bottom. A session without a transcript yet shows **"Nincs megjeleníthető beszélgetés."**, one that cannot be read **"Nem sikerült beolvasni a beszélgetést."**

Keys in the peek (the status bar shows **"Vissza: Szóköz vagy Esc · Ugrás: Enter"**): **Space** or **Esc** goes back to the list, with the peeked session selected; **Enter** jumps to the session, exactly as Enter on its row does; the arrows, **PageUp**/**PageDown** and **Home**/**End** scroll the history. The decision panel is not shown meanwhile, so its letter keys do nothing. While the session waits on a decision, a bar at the bottom says what it asks, in the words of its row, after **"Döntésre vár:"** (with **"2 vár"** when more wait), and how to decide it: **"Döntés: Szóköz"** (Space goes back to the list, where its panel shows), or **"Döntés: VS Code-ban"** when only VS Code can decide it any more. The bar only describes the request: nothing can be approved from the peek. Space opens the peek even when a button has the focus, and does not press it; in a text field (the search, a deny reason) Space is just a space. A row that is only a request, without a known session, opens nothing. The peek starts closed every time the list opens, and it closes when its session goes away.

### Taking a ✓ off a row

**Backspace** on a row with a ✓, green or blue, takes the ✓ off: the row shows a plain idle session (○) and moves to the idle rows. A green ✓ taken off counts as seen too, so the tray's green goes with it. The ✓ comes back with the session's next finish. Backspace does nothing on a row without a ✓ (a ◷ row included), in the peek, or with a modifier key (Ctrl, Alt, Shift); in a text field (the search, a deny reason) it deletes a character as usual. When the session has started a new turn by the time the key arrives, nothing changes. Like the seen finishes, this is kept in memory only. On a row with the **"teendő"** tag, Backspace takes the tag off too, ✓ or not (see [Excluding a session until a time](#excluding-a-session-until-a-time)).

### Excluding a session

**Delete** on a row moves its session out of the list, into a group at the bottom, **"Kizárt (N)"** (excluded), which shows only while it has rows, at the bottom of the list's area. The group starts closed every time the list opens. Its header can be selected with the arrows like a row: **Enter** (or a click) opens or closes it, and so do the side arrows, as in a folder tree: **→** on the closed header opens the group, **←** on one of its rows goes back to the header, and **←** on the open header closes it. While it is open, its rows, dimmed, can be selected too: **Enter** jumps to the session, **Space** peeks into it, and **Delete** brings it back into the list. After Delete the selection moves to the next row. After the last row it moves to the group's header if the group was there already, else (the first exclusion) to the row above. So pressing Delete again acts on what is selected then, not on the row that just moved. A row that waits for you stays where it is (see below), so there a second Delete brings it back. A row that is only a request, without a known session, cannot be excluded. Delete does nothing in the peek or with Ctrl or Alt (Shift+Delete opens the time bar, see [Excluding a session until a time](#excluding-a-session-until-a-time)); in a text field it deletes a character as usual.

An excluded session that waits for you is never hidden: while a request of it waits, or it waits at its own prompt, its row stays in the list as usual, with a small **"kizárt"** tag, and goes back into the group once nothing waits. Its requests notify and colour the tray as any session's. What excluding hides is its finish: no green in the tray, no **"végzett"** toast. The search still finds an excluded session: while the search is open the group's header does not show, and its rows that match follow the other matches, dimmed, with the **"kizárt"** tag. On such a row **Enter** jumps, **Space** peeks and **Delete** brings it back, as in the group; the row then stays selected among the matches.

How a session comes back depends on when you excluded it. Excluded while it was idle, it comes back into the list by itself as soon as it starts running (it works, or it waits for you): its row carries a **"kizárt, de fut"** tag (excluded, but running) until you first jump to it from the list (Enter or a double click), or until the app restarts. Excluded while it was working or waiting, it stays out however often it runs again; its row carries a **"futáskor se jön vissza"** tag (does not come back when running) wherever it shows, in the group, in the search, and while it waits for you, there next to **"kizárt"**. Only **Delete** brings such a session back, or the time you excluded it until, if you gave one (see [Excluding a session until a time](#excluding-a-session-until-a-time)).

The excluded sessions are kept in `config.json` next to the settings (`excludedSessions`, each with whether it was excluded while running, and the time it is excluded until, if any), so they survive a restart; the settings window does not show them, and saving it keeps them. A session that has been gone for ten minutes without a break, while the app sees other sessions, is dropped from the stored list; one excluded until a time is not dropped before that time.

#### Excluding a session until a time

**Shift+Delete** on a row opens a small bar under it instead of excluding the session at once: the buttons **"1 óra"** (one hour), **"holnap reggel"** (tomorrow morning) and **"hétfő reggel"** (Monday morning), a text field for a time of your own, and a preview of the time it means, always as a day and a clock time, for example **"csütörtök 08:00-ig"** (until Thursday 08:00). Two more buttons show when they apply: **"heti limit resetig"** (until the weekly limit resets) when the weekly reset is set in `config.json` (below), and **"limit resetig"** (until the limit resets) when the session's last turn hit a usage limit (its ◷ row) whose reset time is still ahead. The cursor starts in the text field. **Enter** excludes the session until the time the preview shows: the focused button's, the text's, or on an empty field the first button's. **Tab** and **Shift+Tab** move between the field and the buttons, **←**/**→** between the buttons, and a click on a button excludes at once. **Esc** closes the bar without a change, and does not hide the list. While the bar is open, every key stays in it: neither the list nor the decision panel gets any, so a letter typed there never decides a waiting request. The bar closes when the list opens again or loses the focus. In a text field (the search, a deny reason) Shift+Delete edits the text as usual.

The text field takes these Hungarian phrases; accents and case do not matter (`csutortok reggel` is `csütörtök reggel`):

| Phrase | Means |
|---|---|
| `30 perc`, `2 óra`, `fél óra`, `másfél óra`, `3 nap`, each with an optional `múlva` (`2 óra múlva`) | that long from now; `3 nap` is three days later at the same clock time |
| `reggel`, `délelőtt`, `dél`, `délután`, `este` | 08:00, 11:00, 12:00, 17:00, 20:00, today while it is ahead, else tomorrow |
| `9`, `9:30`, `09:30`, `14h` | that time, today while it is ahead, else tomorrow |
| `ma`, `holnap`, `holnapután`, `hétfő` … `vasárnap` | that day's morning, 08:00 |
| a day with a part of the day or a time: `csütörtök reggel`, `holnap 9`, `ma este` | that day at that time |
| `limit` | the next weekly reset, when it is set (below) |

A weekday means its next such day; on that day itself, once the time has passed, a week later (`csütörtök reggel` on a Thursday at 09:00 is the next Thursday). A phrase with `ma` whose time has passed shows **"Ez az időpont már elmúlt"** (this time has passed). Anything else, a word left over included, shows **"Nem értem"** (I do not understand). In both cases Enter does nothing, so a misread phrase never hides a session.

A session excluded until a time carries a tag that says until when, wherever its row shows (in the group, in the search, and while it waits for you): **"ma 18:30-ig"**, **"holnap 08:00-ig"**, the weekday within six days (**"hétfő 08:00-ig"**), else the date (**"2026. 12. 03. 08:00-ig"**). **Shift+Delete** on an excluded row, with or without a time, sets a new time and keeps how it was excluded; **Delete** brings it back at once and drops the time. Until the time it follows the rules above: excluded while it was idle, it comes back as soon as it runs, with the **"kizárt, de fut"** tag, and the time is dropped; excluded while it was working or waiting, it stays out until the time.

At the time the session leaves the group and is an ordinary row again, in its usual place, with a **"teendő"** tag (something to do with it). Nothing louder happens: no toast, and a finish from before the time does not turn the tray green. This happens whether or not the session is running then, and when the app was not running at the time, at its next start. The tag goes with the first jump to the session from the list (Enter or a double click), with **Backspace** on its row, or when you exclude the session again (with Delete, or with a time from Shift+Delete). It is kept in `config.json` too (`dueSessions`), so it survives a restart; a session that has been gone for ten minutes without a break, while the app sees other sessions, loses it.

The app does not know when your account's weekly limit resets, so you tell it by hand: add a top-level `weeklyReset` key to `config.json` (`%APPDATA%\@claudeswitcher\desktop\config.json`), beside the settings and `excludedSessions`, then restart the app (it reads the key at start-up):

```json
"weeklyReset": { "weekday": 4, "time": "07:00" }
```

`weekday` is 1 for Monday … 7 for Sunday (0 is Sunday too), `time` is your local time as `HH:MM`. A value the app cannot read counts as not set: then the **"heti limit resetig"** button does not show, and `limit` is not understood. The app never writes this key, and saving the settings window keeps it.

### Deciding a request

Selecting a waiting session opens its request. What you can do depends on the request:

- **A tool call** (a command, a web fetch, an MCP tool): **"Engedélyezés"** (allow, key A), **"Tiltás"** (deny, key D, with an optional reason sent to the session), and three rule buttons in a grey box titled **"Szabály"** (rule), narrowest scope first: **"Session"** (session rule, key S), **"Projekt"** (project rule, key P) and **"Gép"** (machine-wide rule, key G). Each rule button's tooltip starts with its full scope. The rule buttons show Claude Code's suggested rule, which you can edit before allowing. A session rule lasts until the session ends: Claude Code keeps it in memory and writes it to no file (its tooltip says so). A project rule Claude Code writes to the project's `.claude/settings.local.json`, a machine-wide rule to `~/.claude/settings.json`. The session rule follows Claude Code's hooks reference; that a second identical command is then not asked again in the same session awaits the owner's live check. A Bash command that runs git gets one short line per git call above the command, saying what it does, for example `git status · Megmutatja a munkakönyvtár állapotát. Csak olvas, nem változtat semmit.` (shows the state of the working tree, read-only). A call that drops work or rewrites history (`git reset --hard`, `git push --force`, `git commit --amend`, …) is red and starts with **"Veszélyes:"** (dangerous). The same line twice in a row (`git add a && git add b`) shows once. A git call the app cannot classify with confidence gets no line.
- **A file edit:** **"Engedélyezés"** (A), **"Tiltás"** (D), and **"Erre a sessionre automatikusan"** (S): accept this session's further edits automatically.
- **A question:** one question shows at a time: its text, its options with their descriptions, and last a free text field, **"Egyéb"** (other). With several questions, a tab per question above it names each by its short title (else **"1. kérdés"**, **"2. kérdés"**); an answered one shows a green ✓, an unanswered one ○, and the shown one is raised. A chosen option is green. Any question can be opened at any time, by its tab or by **←**/**→**, and its answer changed. **"Válasz elküldése"** (send answer, or **Ctrl+Enter**) works once every question has an answer. Once the app has released the request, the panel shows the first question above the jump button.

  From the keyboard: **Tab** on the list moves into the shown question, onto its options. **↑**/**↓** step through the options (the list's selection stays), and down onto the free text field; **↑** there goes back. **←**/**→** open the previous or next question (not in the free text field, where they move the caret). **Space** or **Enter** picks the option, and so do **1** to **9** directly. On a single-choice question that moves on to the next unanswered question; on a multiple-choice one **Space** and the digits tick or untick, and **Enter** moves on. **Enter** in the free text field moves on too. When no question is left open, that **Enter** sends the answers instead of moving on, so the Enter on the last answer is enough. **Ctrl+Enter** sends at any time once every question is answered. A digit, **Space** or a click never sends: with those you can change an answer after all are given, then send with **Enter** or **Ctrl+Enter**. **Esc** goes back to the list, and the answers stay as long as the request shows. Every new opening of the list starts on the list too, not in the answers. While you answer, the list's keys (Enter, Space, Delete, Backspace, /, Ctrl+K) do nothing. A held key picks only once: its repeats move on nowhere. A click picks an option too, without taking the keyboard from the list.
- **A plan:** **"Elutasítás visszajelzéssel"** (reject with feedback). A plan cannot be approved from the app; **"Jóváhagyás a VS Code-ban →"** (approve in VS Code) jumps there. The plan's text shows once, in full; once the app has released the request, only its first line shows.

Where the app cannot decide (a released request, a plan's approval, an unreadable request, a request it does not hold), the texts and the **"Ugrás a VS Code-ba"** (jump to VS Code) button name where the session's own prompt is, by its source: VS Code for an extension session, the terminal for a CLI session and a `claude -p` run (**"Ugrás a terminálhoz"**, **"Jóváhagyás a terminálban →"**, **"A terminálban még dönthetsz."**), and the session itself when the source is unknown or another value (**"Ugrás a sessionhöz"**, **"A sessionben még dönthetsz."**).

Every request shows where it comes from: a source label on the panel (under the request, next to the working folder, and the permission mode when it is not `default`) and, for a source that stands out, on the row too. The label comes from the session's `entrypoint` in Claude Code's session registry: **"VS Code"** (the extension), **"CLI"** (an interactive terminal session), **"claude -p"** (a headless run), any other value as it is, and **"ismeretlen"** (unknown) when the session is not in the registry. Everything except VS Code and CLI stands out: the label is red on the panel, and the row gets a red tag, so a request from a run you did not start yourself is not allowed by habit. Nothing is blocked; you decide as before.

The letter keys do not fire for a short moment after a panel appears, on key repeat, with Ctrl, Alt or Shift held (Shift+A is the auto-accept hold, see [Letting a session allow its requests by itself](#letting-a-session-allow-its-requests-by-itself)), or within a moment after you typed in a text field.

The app holds a request for at most 590 seconds, just under the 600-second timeout its hook is installed with, and then lets go of it. From 540 seconds on, the tray icon flashes to warn you. The session's own prompt (in VS Code or in the terminal) stays and can still be answered there.

### Letting a session allow its requests by itself

Hold **Shift+A** on a selected row for 3 seconds to put its session into the auto-accept mode. While you hold, the row counts the seconds down (**"Automatikus engedélyezés bekapcsolása: még 3 mp, tartsd lenyomva"**); letting go of either key early changes nothing, and so does the list losing the focus or the selection moving. One press of **Shift+A** on a row in the mode turns it off at once, without a hold; keeping the keys held after that does nothing more. Shift+A does nothing in a text field, in the peek, or with Ctrl or Alt held. Shift+A never allows the selected request; a plain **A** allows it as before.

In the mode the app allows the session's requests by itself, the moment they arrive, also while the list is closed. It allows exactly what the **"Engedélyezés"** button would allow, with the same plain allow: a command, a tool call or a file edit. It never allows a question, a plan, an unreadable request, a request the app has already let go of (◆), or a command that turns off the sandbox (`dangerouslyDisableSandbox: true`): those wait in the list as usual, notify, and colour the tray. It never denies anything, and it never adds a rule. Turning the mode on also allows the requests of these kinds that the session already has waiting.

A request the mode allows never shows in the list, raises no toast and does not colour the tray. A row in the mode is green and carries an **"auto N"** tag: N is how many requests the mode has allowed since your last own prompt to the session (or since it was turned on, if that was later). It starts again at 0 whenever you send the session a new prompt, also while the list is closed. A message another session sent it, a tool result and a slash command do not count as your prompt. The app reads your prompts from the session's transcript, so the reset shows within a few seconds (the app scans the transcripts every 3 seconds). The log (**"Napló megnyitása"** in the tray) gets a line for each, with the session and the tool's name, never the command or the file. The mode is kept in memory only: it ends when the app quits, and for a session that has been gone (not listed, with nothing waiting) for 30 seconds while the app sees other sessions.

## Uninstall

1. Open the settings window from the tray (**"Beállítások…"**) and click **"Eltávolítás"** in the **"Claude Code-integráció"** section. The window shows **"Nincs telepítve"** (not installed) once the hooks are gone from `settings.json`.
2. Uninstall ClaudeSwitcher in Windows Settings, under Apps.

The uninstaller also removes the integration on its own, and turns off start at login. If it cannot remove the integration, it says so and goes on; then remove the ClaudeSwitcher entries from `settings.json` by hand. It removes the program files, the shortcuts and the remembered shortcut choices.

It keeps the app's data folder, `%APPDATA%\@claudeswitcher\desktop` (the settings, the token and Electron's cache), and the `settings.json.claudeswitcher-backup` copy. Delete them by hand if you want them gone.

## Development

How to run it from the repository, how it is built, and the rules for changes: [`CONTRIBUTING.md`](CONTRIBUTING.md). The design and the measured Claude Code behaviour it relies on: [`docs/design.md`](docs/design.md).

## License

[MIT](LICENSE).
