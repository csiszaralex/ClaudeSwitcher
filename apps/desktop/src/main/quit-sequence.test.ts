import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQuitSequence } from './quit-sequence.js'

/** A `before-quit` event that records whether it was prevented. */
function quitEvent(): { preventDefault: () => void; prevented: () => boolean } {
  let prevented = false
  return {
    preventDefault: () => {
      prevented = true
    },
    prevented: () => prevented,
  }
}

/**
 * A stop and a persist the test resolves by hand (their bound, `stopWithin`), with the order of
 * every step recorded in `steps`.
 */
function harness() {
  const steps: string[] = []
  let finishStop: (inTime: boolean) => void = () => undefined
  let finishPersist: (inTime: boolean) => void = () => undefined
  const stopWithin = vi.fn((task: () => Promise<void>) => {
    const before = steps.length
    void task()
    // The daemon's stop records 'stop' synchronously; anything else is the persist.
    const isStop = steps.slice(before).includes('stop')
    return new Promise<boolean>((resolve) => {
      const finish = (inTime: boolean): void => {
        steps.push(isStop ? (inTime ? 'stopped' : 'timed out') : inTime ? 'persisted' : 'persist timed out')
        resolve(inTime)
      }
      if (isStop) finishStop = finish
      else finishPersist = finish
    })
  })
  const sequence = createQuitSequence({
    quit: () => {
      steps.push('quit')
    },
    stopWithin,
    // Asynchronous like the real removal, so a quit that does not wait for it lands first.
    removeRecord: async () => {
      await new Promise((resolve) => setImmediate(resolve))
      steps.push('remove record')
    },
  })
  const daemon = {
    stop: vi.fn(() => {
      steps.push('stop')
      return Promise.resolve()
    }),
    kill: vi.fn(() => {
      steps.push('kill')
    }),
  }
  return {
    steps,
    sequence,
    stopWithin,
    daemon,
    finishStop: (inTime: boolean) => {
      finishStop(inTime)
    },
    finishPersist: (inTime: boolean) => {
      finishPersist(inTime)
    },
  }
}

/** Lets the sequence's promise chain, the record removal's macrotask included, run to its end. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve))
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createQuitSequence', () => {
  it('prevents the first before-quit and quits after the daemon stopped', async () => {
    const { steps, sequence, daemon, finishStop } = harness()
    sequence.setDaemon(daemon)
    const event = quitEvent()

    expect(sequence.isQuitting()).toBe(false)
    sequence.onBeforeQuit(event)

    expect(event.prevented()).toBe(true)
    expect(sequence.isQuitting()).toBe(true)
    await settle()
    expect(steps).toEqual(['stop'])
    finishStop(true)
    await settle()
    expect(steps).toEqual(['stop', 'stopped', 'remove record', 'quit'])
  })

  it('swallows a second before-quit while stopping', async () => {
    const { steps, sequence, stopWithin, daemon, finishStop } = harness()
    sequence.setDaemon(daemon)
    sequence.onBeforeQuit(quitEvent())
    const second = quitEvent()

    sequence.onBeforeQuit(second)

    expect(second.prevented()).toBe(true)
    expect(stopWithin).toHaveBeenCalledTimes(1)
    expect(daemon.stop).toHaveBeenCalledTimes(1)
    finishStop(true)
    await settle()
    expect(steps.filter((step) => step === 'quit')).toHaveLength(1)
  })

  it('lets before-quit through once done', async () => {
    const { sequence, stopWithin, daemon, finishStop } = harness()
    sequence.setDaemon(daemon)
    sequence.onBeforeQuit(quitEvent())
    finishStop(true)
    await settle()
    const own = quitEvent()

    sequence.onBeforeQuit(own)

    expect(own.prevented()).toBe(false)
    expect(sequence.isQuitting()).toBe(true)
    expect(stopWithin).toHaveBeenCalledTimes(1)
  })

  it('removes the record only after the stop resolved, or after the kill of a stop that timed out', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const inTime of [true, false]) {
      const { steps, sequence, daemon, finishStop } = harness()
      sequence.setDaemon(daemon)
      sequence.onBeforeQuit(quitEvent())
      await settle()
      expect(steps).not.toContain('remove record')

      finishStop(inTime)
      await settle()

      expect(steps).toEqual(inTime ? ['stop', 'stopped', 'remove record', 'quit'] : ['stop', 'timed out', 'kill', 'remove record', 'quit'])
    }
    expect(logged).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledWith('[claudeswitcher] daemon did not stop in time; ending it and quitting anyway')
  })

  it('still quits when the kill throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { steps, sequence, daemon, finishStop } = harness()
    daemon.kill.mockImplementation(() => {
      throw new Error('already gone')
    })
    sequence.setDaemon(daemon)
    sequence.onBeforeQuit(quitEvent())
    finishStop(false)
    await settle()

    expect(steps).toEqual(['stop', 'timed out', 'remove record', 'quit'])
    expect(logged).toHaveBeenCalledWith('[claudeswitcher] ending the daemon failed', expect.any(Error))
  })

  it('still stops and quits when cleanup throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { steps, sequence, daemon, finishStop } = harness()
    sequence.setDaemon(daemon)
    sequence.setCleanup(() => {
      steps.push('cleanup')
      throw new Error('tray already gone')
    })
    const event = quitEvent()

    sequence.onBeforeQuit(event)
    finishStop(true)
    await settle()

    expect(event.prevented()).toBe(true)
    expect(steps).toEqual(['cleanup', 'stop', 'stopped', 'remove record', 'quit'])
    expect(logged).toHaveBeenCalledWith('[claudeswitcher] cleanup failed', expect.any(Error))
  })

  it('quits without a daemon when none was set', async () => {
    const { steps, sequence, stopWithin } = harness()
    const event = quitEvent()

    sequence.onBeforeQuit(event)
    await settle()

    expect(event.prevented()).toBe(true)
    expect(stopWithin).not.toHaveBeenCalled()
    expect(steps).toEqual(['remove record', 'quit'])
  })

  it('runs the persist after the cleanup, in parallel with the daemon stop, and quits only after both', async () => {
    const { steps, sequence, stopWithin, daemon, finishStop, finishPersist } = harness()
    sequence.setDaemon(daemon)
    sequence.setCleanup(() => steps.push('cleanup'))
    const persist = vi.fn(() => {
      steps.push('persist')
      return Promise.resolve()
    })
    sequence.setPersist(persist)

    sequence.onBeforeQuit(quitEvent())
    await settle()
    // Both run at once, each within the bound.
    expect(steps).toEqual(['cleanup', 'persist', 'stop'])
    expect(stopWithin).toHaveBeenCalledTimes(2)
    finishStop(true)
    await settle()
    expect(steps).not.toContain('quit')
    finishPersist(true)
    await settle()
    expect(steps).toEqual(['cleanup', 'persist', 'stop', 'stopped', 'persisted', 'remove record', 'quit'])
    expect(persist).toHaveBeenCalledTimes(1)
  })

  it('waits for the persist also when the daemon stop finishes last', async () => {
    const { steps, sequence, daemon, finishStop, finishPersist } = harness()
    sequence.setDaemon(daemon)
    sequence.setPersist(() => Promise.resolve())
    sequence.onBeforeQuit(quitEvent())
    finishPersist(true)
    await settle()
    expect(steps).not.toContain('remove record')
    finishStop(true)
    await settle()
    expect(steps).toEqual(['stop', 'persisted', 'stopped', 'remove record', 'quit'])
  })

  it('does not hold the quit for a persist that hangs past the bound', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { steps, sequence, daemon, finishStop, finishPersist } = harness()
    sequence.setDaemon(daemon)
    sequence.setPersist(() => new Promise<void>(() => undefined))
    sequence.onBeforeQuit(quitEvent())
    finishStop(true)
    finishPersist(false)
    await settle()
    expect(steps).toEqual(['stop', 'stopped', 'persist timed out', 'remove record', 'quit'])
    expect(logged).toHaveBeenCalledWith('[claudeswitcher] the kept finishes were not written in time; quitting anyway')
  })

  it('logs a persist that fails or throws, and still quits', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const persist of [() => Promise.reject(new Error('EPERM')), (): Promise<void> => { throw new Error('EPERM') }]) {
      const { steps, sequence, daemon, finishStop, finishPersist } = harness()
      sequence.setDaemon(daemon)
      sequence.setPersist(persist)
      sequence.onBeforeQuit(quitEvent())
      await settle()
      finishStop(true)
      finishPersist(true)
      await settle()
      expect(steps.slice(-2)).toEqual(['remove record', 'quit'])
    }
    expect(logged).toHaveBeenCalledTimes(2)
    expect(logged).toHaveBeenCalledWith('[claudeswitcher] writing the kept finishes at quit failed', expect.any(Error))
  })

  it('runs the persist without a daemon too', async () => {
    const { steps, sequence, finishPersist } = harness()
    sequence.setPersist(() => {
      steps.push('persist')
      return Promise.resolve()
    })
    sequence.onBeforeQuit(quitEvent())
    await settle()
    expect(steps).toEqual(['persist'])
    finishPersist(true)
    await settle()
    expect(steps).toEqual(['persist', 'persisted', 'remove record', 'quit'])
  })
})
