import { pathToFileURL } from 'node:url'
import type { SessionView } from '@claudeswitcher/core'
import type { DaemonState } from '@claudeswitcher/daemon'
import { describe, expect, it, vi } from 'vitest'
import { OVERLAY_CHANNELS } from '../shared/overlay-channels.js'
import { createHandleFrom, type InvokeEvent, type InvokeListener } from './ipc-handle.js'
import { rendererLocation } from './ipc-sender.js'
import {
  MAX_OPEN_RULES_ID_LENGTH,
  openRulesHandler,
  openSettingsHandler,
  readSessionId,
  type OverlayOpenDeps,
} from './overlay-open.js'

// Invented data only.
const ALPHA_ID = '0b6e4f1a-2c3d-4e5f-8a9b-1c2d3e4f5a6b'
const BROKEN_ID = '7d2c9e10-3b4a-4f6c-9d8e-2a1b3c4d5e6f'
const GONE_ID = 'c4e8a1b2-6d3f-4a7b-8c9d-0e1f2a3b4c5d'

const session = (sessionId: string, name: string, cwd: string): SessionView => ({
  sessionId,
  name,
  cwd,
  status: 'idle',
  activity: {},
  entrypoint: 'claude-vscode',
})

/** The registry `cwd` is as the registry wrote it (forward slashes, a lower-case drive); the folder sent on is the display form. */
const STATE: DaemonState = {
  sessions: [session(ALPHA_ID, 'alpha', 'p:/proj/alpha/'), session(BROKEN_ID, 'broken', 'relative\\folder')],
  decisions: [],
}

function fakeDeps(quitting = false) {
  const open = vi.fn<OverlayOpenDeps['setup']['open']>()
  const deps: OverlayOpenDeps = { state: () => STATE, setup: { open }, isQuitting: () => quitting }
  return { deps, open }
}

describe('readSessionId', () => {
  it('reads a non-empty string of bounded length', () => {
    expect(readSessionId(ALPHA_ID)).toBe(ALPHA_ID)
    expect(readSessionId('x'.repeat(MAX_OPEN_RULES_ID_LENGTH))).toBe('x'.repeat(MAX_OPEN_RULES_ID_LENGTH))
  })

  it('refuses everything else', () => {
    for (const raw of [undefined, null, '', 7, true, [ALPHA_ID], { sessionId: ALPHA_ID }, 'x'.repeat(MAX_OPEN_RULES_ID_LENGTH + 1)]) {
      expect(readSessionId(raw), JSON.stringify(raw)).toBeUndefined()
    }
  })
})

describe('openSettingsHandler', () => {
  it('opens the settings tab with every setting, as the tray item does', () => {
    const { deps, open } = fakeDeps()
    openSettingsHandler(deps)()
    expect(open.mock.calls).toEqual([[{ showAll: true, tab: 'settings' }]])
  })

  it('opens nothing while the app is quitting', () => {
    const { deps, open } = fakeDeps(true)
    openSettingsHandler(deps)()
    expect(open).not.toHaveBeenCalled()
  })
})

describe('openRulesHandler', () => {
  it('opens the rules tab on the known session\'s folder, in its display form', () => {
    const { deps, open } = fakeDeps()
    openRulesHandler(deps)(ALPHA_ID)
    expect(open.mock.calls).toEqual([[{ showAll: true, tab: 'rules', folder: 'P:\\proj\\alpha' }]])
  })

  it('opens the rules tab without a folder for an unknown session', () => {
    const { deps, open } = fakeDeps()
    openRulesHandler(deps)(GONE_ID)
    expect(open.mock.calls).toEqual([[{ showAll: true, tab: 'rules' }]])
  })

  it('opens the rules tab without a folder for a session whose cwd names no project', () => {
    const { deps, open } = fakeDeps()
    openRulesHandler(deps)(BROKEN_ID)
    expect(open.mock.calls).toEqual([[{ showAll: true, tab: 'rules' }]])
  })

  it('does nothing for a malformed argument, a path sent as the id included', () => {
    const { deps, open } = fakeDeps()
    for (const raw of [undefined, null, '', 3, { sessionId: ALPHA_ID }, 'x'.repeat(MAX_OPEN_RULES_ID_LENGTH + 1), 'P:\\proj\\alpha']) {
      openRulesHandler(deps)(raw)
    }
    // The path is a well-formed string, so it only finds no session: the tab opens without a folder, never on that path.
    expect(open.mock.calls).toEqual([[{ showAll: true, tab: 'rules' }]])
  })

  it('opens nothing while the app is quitting', () => {
    const { deps, open } = fakeDeps(true)
    openRulesHandler(deps)(ALPHA_ID)
    expect(open).not.toHaveBeenCalled()
  })
})

describe('both handlers behind the sender check', () => {
  const OWN = rendererLocation(undefined, 'C:\\app\\out\\renderer', 'index.html')
  const own: InvokeEvent = { senderFrame: { url: pathToFileURL('C:\\app\\out\\renderer\\index.html').href } }
  const foreign: InvokeEvent = { senderFrame: { url: 'https://example.com/' } }

  /** Registers both as `main/index.ts` does, and returns the listener of each channel. */
  function registered(deps: OverlayOpenDeps): Map<string, InvokeListener> {
    const listeners = new Map<string, InvokeListener>()
    const handleFrom = createHandleFrom({
      handle: (channel, listener) => {
        listeners.set(channel, listener)
      },
    })
    handleFrom(OWN, OVERLAY_CHANNELS.openSettings, openSettingsHandler(deps))
    handleFrom(OWN, OVERLAY_CHANNELS.openRules, openRulesHandler(deps))
    return listeners
  }

  it('refuses a foreign sender on both channels without opening anything', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { deps, open } = fakeDeps()
    const listeners = registered(deps)
    expect(() => listeners.get(OVERLAY_CHANNELS.openSettings)?.(foreign)).toThrow('Unknown sender.')
    expect(() => listeners.get(OVERLAY_CHANNELS.openRules)?.(foreign, ALPHA_ID)).toThrow('Unknown sender.')
    expect(open).not.toHaveBeenCalled()
  })

  it('opens for our own page', () => {
    const { deps, open } = fakeDeps()
    const listeners = registered(deps)
    listeners.get(OVERLAY_CHANNELS.openSettings)?.(own)
    listeners.get(OVERLAY_CHANNELS.openRules)?.(own, ALPHA_ID)
    expect(open.mock.calls).toEqual([
      [{ showAll: true, tab: 'settings' }],
      [{ showAll: true, tab: 'rules', folder: 'P:\\proj\\alpha' }],
    ])
  })
})
