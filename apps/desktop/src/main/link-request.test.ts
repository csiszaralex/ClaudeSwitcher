import type { DaemonState, PendingDecisionView } from '@claudeswitcher/daemon'
import { parsedForm, parsedLink, parsedPayload } from '@claudeswitcher/core/testing'
import { describe, expect, it, vi } from 'vitest'
import { handOverElicitations, openLinkHandler, type OpenLinkDeps } from './link-request.js'

const held = (id: string, info: PendingDecisionView | ReturnType<typeof parsedLink>): PendingDecisionView => ({
  ...info,
  id,
  createdAt: 1,
  released: false,
})

function setup(decisions: PendingDecisionView[], open: OpenLinkDeps['open'] = () => Promise.resolve()) {
  const state: DaemonState = { sessions: [], decisions }
  const deps = { state: () => state, open: vi.fn(open), opened: vi.fn(), hide: vi.fn() }
  return { deps, handler: openLinkHandler(deps) }
}

describe('openLinkHandler', () => {
  it("opens the held request's own link, then hides the overlay", async () => {
    const { deps, handler } = setup([held('a', parsedLink())])
    expect(await handler('a')).toEqual({ ok: true })
    expect(deps.open).toHaveBeenCalledExactlyOnceWith('https://approve.example.com/a/1?token=invented')
    expect(deps.opened).toHaveBeenCalledExactlyOnceWith('a')
    expect(deps.hide).toHaveBeenCalledOnce()
  })

  it('opens nothing for an unknown id, another kind, or a link it may not open', async () => {
    const link = parsedLink()
    const { deps, handler } = setup([
      held('bash', parsedPayload('permissionRequest_bash')),
      held('file', { ...link, link: { url: 'file:///c:/a.exe', host: '' } }),
    ])
    for (const id of ['gone', 'bash', 'file', undefined, 'https://approve.example.com/']) {
      expect(await handler(id), String(id)).toMatchObject({ ok: false })
    }
    expect(deps.open).not.toHaveBeenCalled()
    expect(deps.hide).not.toHaveBeenCalled()
  })

  it('keeps the overlay and logs no address when the browser does not open', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { deps, handler } = setup([held('a', parsedLink())], (url) => Promise.reject(new Error(`failed: ${url}`)))
    expect(await handler('a')).toMatchObject({ ok: false })
    expect(deps.opened).not.toHaveBeenCalled()
    expect(deps.hide).not.toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toContain('invented')
    log.mockRestore()
  })
})

describe('handOverElicitations', () => {
  it("hands over the session's links and forms only", () => {
    const link = parsedLink()
    const bash = { ...parsedPayload('permissionRequest_bash'), sessionId: link.sessionId }
    const state: DaemonState = {
      sessions: [],
      decisions: [held('a', link), held('bash', bash), held('form', parsedForm()), held('other', { ...link, sessionId: 'another' })],
    }
    const decide = vi.fn(() => Promise.resolve({ ok: true } as const))
    handOverElicitations(state, link.sessionId, decide)
    expect(decide.mock.calls).toEqual([['a', { type: 'hand-over' }], ['form', { type: 'hand-over' }]])
  })
})
