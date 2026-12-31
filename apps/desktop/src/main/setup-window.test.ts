import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SETUP_CHANNELS } from '../shared/setup-channels.js'
import { createSetupWindowController, setupHeight, tabWidth } from './setup-window.js'

/** The windows the controller created, each with what it was asked to do. */
const created = vi.hoisted(() => {
  interface FakeWindow {
    options: { width: number; height: number }
    contentSize: [number, number]
    sent: [string, unknown][]
  }
  return { windows: [] as FakeWindow[], workAreaHeight: 1040 }
})

vi.mock('electron', () => ({
  screen: { getPrimaryDisplay: () => ({ workArea: { height: created.workAreaHeight } }) },
  BrowserWindow: class {
    readonly record: (typeof created.windows)[number]
    readonly webContents: { send: (channel: string, payload?: unknown) => void; on: () => void }
    constructor(options: { width: number; height: number }) {
      const record = { options, contentSize: [options.width, options.height] as [number, number], sent: [] as [string, unknown][] }
      this.record = record
      created.windows.push(record)
      this.webContents = {
        send: (channel, payload) => {
          record.sent.push([channel, payload])
        },
        on: () => undefined,
      }
    }
    removeMenu(): void {}
    once(): void {}
    on(): void {}
    isDestroyed(): boolean {
      return false
    }
    isMinimized(): boolean {
      return false
    }
    restore(): void {}
    show(): void {}
    setAlwaysOnTop(): void {}
    focus(): void {}
    moveTop(): void {}
    getContentSize(): [number, number] {
      return this.record.contentSize
    }
    setContentSize(width: number, height: number): void {
      this.record.contentSize = [width, height]
    }
  },
}))

// The window's hardening and page load are `harden-window.ts`'s own; here they only must not run.
vi.mock('./harden-window.js', () => ({
  hardenWindow: () => undefined,
  loadPage: () => undefined,
  secureWebPreferences: () => ({}),
}))

function controller(): ReturnType<typeof createSetupWindowController> {
  return createSetupWindowController({
    page: { kind: 'file', path: 'C:\\app\\out\\renderer\\setup.html' },
    preload: 'C:\\app\\out\\preload\\setup.cjs',
    capture: { active: () => false, end: () => undefined },
  })
}

function only(): (typeof created.windows)[number] {
  const [window] = created.windows
  if (window === undefined || created.windows.length !== 1) throw new Error(`expected one window, got ${String(created.windows.length)}`)
  return window
}

beforeEach(() => {
  created.windows.length = 0
  created.workAreaHeight = 1040
})

describe('the setup window controller', () => {
  it('keeps the first-run page at its size and widens the rules tab', () => {
    expect(tabWidth('settings')).toBe(480)
    expect(tabWidth('rules')).toBe(760)
    const setup = controller()
    setup.open({ showAll: false, tab: 'settings' })
    expect(only().options).toMatchObject({ width: 480, height: 692 })
    expect(setup.showAll()).toBe(false)
    expect(setup.view()).toEqual({ tab: 'settings' })
  })

  it('stays inside a low display, with room for the title bar', () => {
    expect(setupHeight(732)).toBe(692)
    expect(setupHeight(731)).toBe(691)
    created.workAreaHeight = 672
    controller().open({ showAll: true, tab: 'settings' })
    expect(only().options).toMatchObject({ width: 480, height: 632 })
  })

  it('opens a new window on the rules tab and its folder, as the settings window', () => {
    const setup = controller()
    setup.open({ showAll: false, tab: 'rules', folder: 'P:\\proj\\alpha' })
    expect(only().options).toMatchObject({ width: 760, height: 692 })
    expect(setup.view()).toEqual({ tab: 'rules', folder: 'P:\\proj\\alpha' })
    expect(setup.showAll()).toBe(true)
    // The page asks the view itself: a push would find no listener while it loads.
    expect(only().sent).toEqual([])
  })

  it('pushes the rules tab and its folder to an open window and widens it, keeping its height', () => {
    const setup = controller()
    setup.open({ showAll: true, tab: 'settings' })
    only().contentSize = [480, 600]
    setup.open({ showAll: true, tab: 'rules', folder: 'P:\\proj\\beta' })
    expect(only().sent).toEqual([[SETUP_CHANNELS.showView, { tab: 'rules', folder: 'P:\\proj\\beta' }]])
    expect(only().contentSize).toEqual([760, 600])
    expect(setup.view()).toEqual({ tab: 'rules', folder: 'P:\\proj\\beta' })
  })

  it('turns an open first-run window into the settings window for the rules tab', () => {
    const setup = controller()
    setup.open({ showAll: false, tab: 'settings' })
    setup.open({ showAll: false, tab: 'rules' })
    expect(setup.showAll()).toBe(true)
    expect(only().sent).toEqual([[SETUP_CHANNELS.changed, undefined], [SETUP_CHANNELS.showView, { tab: 'rules' }]])
  })

  it('sizes the window for the tab the page switched to, and only on a change', () => {
    const setup = controller()
    setup.open({ showAll: true, tab: 'rules', folder: 'P:\\proj\\alpha' })
    only().contentSize = [900, 640]
    setup.showTab('rules')
    expect(only().contentSize).toEqual([900, 640])
    // The page took the view; the folder asked for no longer applies.
    expect(setup.view()).toEqual({ tab: 'rules' })
    setup.showTab('settings')
    expect(only().contentSize).toEqual([480, 640])
    expect(setup.view()).toEqual({ tab: 'settings' })
  })
})
