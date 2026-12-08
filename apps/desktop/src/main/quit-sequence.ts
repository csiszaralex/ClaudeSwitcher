/**
 * The app's quit: Electron does not wait for the asynchronous daemon `stop()`, so held requests
 * could die without their empty 200s. The first `before-quit` is therefore prevented: the sequence
 * releases the hotkey and the tray (`cleanup`), writes the kept finishes (`persist`) while it waits
 * for the daemon (`stopWithin`, both within the same limit), ends the daemon if it did not stop in
 * time (`kill`, the daemon host's process), removes the instance record, and only then quits for
 * real. A second `before-quit` (from that own `quit()`, or an impatient second request) starts no
 * second stop.
 */
export interface QuitSequence {
  /** True from the first `before-quit` on. A function, so a check after an `await` is not narrowed away. */
  readonly isQuitting: () => boolean
  /** Set once `startApp` has a running daemon; until then the quit stops none. */
  readonly setDaemon: (daemon: QuitDaemon) => void
  /** Set once `startApp` holds a hotkey and a tray to release; until then it is a no-op. */
  readonly setCleanup: (cleanup: () => void) => void
  /**
   * Set once `startApp` keeps the finishes (`main/kept-finishes.ts`); until then the quit writes
   * nothing. Runs right after the cleanup, in parallel with the daemon stop, and the quit waits for
   * it, at most as long as for the stop.
   */
  readonly setPersist: (persist: () => Promise<void>) => void
  /** The `before-quit` handler body; a property, so it can be passed to `app.on` unbound. */
  readonly onBeforeQuit: (event: { preventDefault(): void }) => void
}

/** The part of the daemon the quit uses; `main/daemon-client.ts` `DaemonClient` fits it. */
interface QuitDaemon {
  stop(): Promise<void>
  /** Ends it at once: called when `stop` did not finish within the limit, or failed. */
  kill(): void
}

export function createQuitSequence(deps: {
  /** Quits for real (`app.quit()`); the `before-quit` it triggers is let through. */
  quit: () => void
  /**
   * Stops the daemon within a time limit; false when the limit passed or the stop failed. The
   * persist runs within the same limit through it.
   */
  stopWithin: (stop: () => Promise<void>) => Promise<boolean>
  /** Removes this instance's record: a no-op until the record was written. */
  removeRecord: () => Promise<void>
}): QuitSequence {
  let state: 'no' | 'stopping' | 'done' = 'no'
  let daemon: QuitDaemon | undefined
  let cleanup: () => void = () => undefined
  let persist: (() => Promise<void>) | undefined

  return {
    isQuitting: () => state !== 'no',
    setDaemon: (running) => {
      daemon = running
    },
    setCleanup: (release) => {
      cleanup = release
    },
    setPersist: (write) => {
      persist = write
    },
    onBeforeQuit: (event) => {
      if (state === 'done') return
      event.preventDefault()
      if (state === 'stopping') return
      state = 'stopping'
      // A failing cleanup must not block the quit: the daemon stop and the quit still run.
      try {
        cleanup()
      } catch (error) {
        console.error('[claudeswitcher] cleanup failed', error)
      }
      const write = persist
      // A failing persist is logged here, so the bound reports only the time; it never blocks the quit.
      const persisted =
        write === undefined
          ? Promise.resolve()
          : deps
              .stopWithin(async () => {
                try {
                  await write()
                } catch (error) {
                  console.error('[claudeswitcher] writing the kept finishes at quit failed', error)
                }
              })
              .then((inTime) => {
                if (!inTime) console.error('[claudeswitcher] the kept finishes were not written in time; quitting anyway')
              })
      const running = daemon
      const stopped = (running === undefined ? Promise.resolve(true) : deps.stopWithin(() => running.stop())).then((inTime) => {
        if (inTime) return
        console.error('[claudeswitcher] daemon did not stop in time; ending it and quitting anyway')
        // Never lets a failing kill block the quit.
        try {
          running?.kill()
        } catch (error) {
          console.error('[claudeswitcher] ending the daemon failed', error)
        }
      })
      void Promise.all([persisted, stopped]).then(async () => {
        // After the daemon released the port and the kept finishes were written (or their time ran
        // out): a build waiting for this pid may start once it is gone, and reads the file then.
        await deps.removeRecord()
        state = 'done'
        deps.quit()
      })
    },
  }
}
