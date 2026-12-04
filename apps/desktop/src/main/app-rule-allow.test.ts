import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import type { SessionView, UserDecision } from '@claudeswitcher/core'
import { tempDir } from '@claudeswitcher/core/testing'
import type { DaemonState, PendingDecisionView } from '@claudeswitcher/daemon'
import { describe, expect, it, vi } from 'vitest'
import { hostRefusal, type HostDecideResult } from '../shared/decision-refusal.js'
import type { DecideOutcome } from '../shared/overlay-channels.js'
import {
  allowWithAppRule,
  appRuleAllowHandler,
  MAX_APP_RULE_LENGTH,
  MAX_APP_RULES_PER_CALL,
  readAllowWithAppRule,
  type AppRuleAllowDeps,
} from './app-rule-allow.js'
import { appRulesPath, createAppRules } from './app-rules.js'
import { createHandleFrom, type InvokeEvent, type InvokeListener } from './ipc-handle.js'
import { rendererLocation } from './ipc-sender.js'

// Invented data only.
const SESSION_ID = '0b6e4f1a-2c3d-4e5f-8a9b-1c2d3e4f5a6b'
const REQUEST_ID = 'a3c1e7d2-5b4f-4c6a-9e8d-7f1a2b3c4d5e'
const RULE = 'Bash(git commit *)'
const FOLDER = 'p:\\proj\\alpha'

const ALPHA: SessionView = { sessionId: SESSION_ID, name: 'alpha', cwd: FOLDER, status: 'waiting', activity: {}, entrypoint: 'claude-vscode' }

function request(overrides: Partial<PendingDecisionView> = {}): PendingDecisionView {
  return {
    id: REQUEST_ID,
    createdAt: 0,
    released: false,
    sessionId: SESSION_ID,
    cwd: FOLDER,
    toolName: 'Bash',
    toolInput: { command: 'git commit -m x' },
    kind: 'tool',
    summary: 'git commit -m x',
    suggestedRules: [],
    questions: [],
    readable: true,
    ...overrides,
  }
}

/** Deps over a fixed state, with a fake store and decide that record what they were called with. */
function fakeDeps(state: DaemonState, decided: HostDecideResult = { ok: true }) {
  const add = vi.fn<AppRuleAllowDeps['add']>(() => Promise.resolve({ ok: true, changed: true }))
  const decide = vi.fn<(id: string, decision: UserDecision) => Promise<HostDecideResult>>(() => Promise.resolve(decided))
  const deps: AppRuleAllowDeps = { state: () => state, add, decide }
  return { deps, add, decide }
}

const held = (overrides: Partial<PendingDecisionView> = {}, sessions: SessionView[] = [ALPHA]): DaemonState => ({
  sessions,
  decisions: [request(overrides)],
})

describe('readAllowWithAppRule', () => {
  it('reads exactly a request id and a list of rules', () => {
    expect(readAllowWithAppRule({ requestId: REQUEST_ID, rules: [RULE] })).toEqual({ requestId: REQUEST_ID, rules: [RULE] })
  })

  it('refuses anything else, a folder sent along included', () => {
    const tooMany = Array.from({ length: MAX_APP_RULES_PER_CALL + 1 }, (_, index) => `Bash(git commit -m ${String(index)})`)
    // A hole of a sparse array is no string either.
    const sparse: unknown[] = [RULE]
    sparse[2] = RULE
    for (const raw of [
      undefined,
      null,
      'x',
      [REQUEST_ID, [RULE]],
      {},
      { requestId: REQUEST_ID },
      { rules: [RULE] },
      { requestId: '', rules: [RULE] },
      { requestId: 7, rules: [RULE] },
      { requestId: 'x'.repeat(201), rules: [RULE] },
      { requestId: REQUEST_ID, rules: [] },
      { requestId: REQUEST_ID, rules: RULE },
      { requestId: REQUEST_ID, rules: [RULE, 7] },
      { requestId: REQUEST_ID, rules: [''] },
      { requestId: REQUEST_ID, rules: ['x'.repeat(MAX_APP_RULE_LENGTH + 1)] },
      { requestId: REQUEST_ID, rules: tooMany },
      { requestId: REQUEST_ID, rules: sparse },
      { requestId: REQUEST_ID, rules: [RULE], folder: 'c:\\' },
    ]) {
      expect(readAllowWithAppRule(raw), JSON.stringify(raw)).toBeUndefined()
    }
  })
})

describe('appRuleAllowHandler behind the sender check', () => {
  const OWN = rendererLocation(undefined, 'C:\\app\\out\\renderer', 'index.html')
  const own: InvokeEvent = { senderFrame: { url: pathToFileURL('C:\\app\\out\\renderer\\index.html').href } }
  const foreign: InvokeEvent = { senderFrame: { url: 'https://example.com/' } }

  /** The handler registered as `main/index.ts` registers it, and a way to invoke it as a sender. */
  function registered(deps: AppRuleAllowDeps): (event: InvokeEvent, ...args: unknown[]) => unknown {
    let listener: InvokeListener | undefined
    createHandleFrom({
      handle: (_channel, registeredListener) => {
        listener = registeredListener
      },
    })(OWN, 'decision:allow-with-app-rule', appRuleAllowHandler(deps), (reason) => ({ ok: false, reason }))
    return (event, ...args) => listener?.(event, ...args)
  }

  it('refuses a foreign sender without touching the store or the daemon', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { deps, add, decide } = fakeDeps(held())
    expect(registered(deps)(foreign, { requestId: REQUEST_ID, rules: [RULE] })).toEqual({ ok: false, reason: 'Unknown sender.' })
    expect(add).not.toHaveBeenCalled()
    expect(decide).not.toHaveBeenCalled()
  })

  it('saves and allows for our own page', async () => {
    const { deps, add, decide } = fakeDeps(held())
    await expect(registered(deps)(own, { requestId: REQUEST_ID, rules: [RULE] })).resolves.toEqual({ ok: true })
    expect(add.mock.calls).toEqual([[FOLDER, [RULE]]])
    expect(decide.mock.calls).toEqual([[REQUEST_ID, { type: 'allow' }]])
  })

  it('refuses a malformed payload, with its text, without touching anything', async () => {
    const { deps, add, decide } = fakeDeps(held())
    const reply = (await registered(deps)(own, { requestId: REQUEST_ID, rules: [RULE], folder: 'c:\\' })) as DecideOutcome
    expect(reply).toEqual({ ok: false, reason: 'Érvénytelen kérés az app szabály mentésére, semmit nem engedélyeztem.' })
    expect(add).not.toHaveBeenCalled()
    expect(decide).not.toHaveBeenCalled()
  })
})

describe('allowWithAppRule', () => {
  const payload = { requestId: REQUEST_ID, rules: [RULE] }

  it('refuses a request the daemon no longer holds', async () => {
    const { deps, add, decide } = fakeDeps({ sessions: [ALPHA], decisions: [] })
    expect(await allowWithAppRule(deps, payload)).toEqual({ ok: false, code: 'request-gone' })
    expect(add).not.toHaveBeenCalled()
    expect(decide).not.toHaveBeenCalled()
  })

  it('refuses an edit, an unreadable and a released request', async () => {
    const cases: [Partial<PendingDecisionView>, string][] = [
      [{ kind: 'edit', toolName: 'Write', toolInput: { file_path: `${FOLDER}\\a.txt`, content: 'a' } }, 'request-not-tool'],
      [{ kind: 'question' }, 'request-not-tool'],
      [{ kind: 'plan', toolName: 'ExitPlanMode', toolInput: { plan: '# Plan' }, plan: '# Plan' }, 'request-not-tool'],
      [{ readable: false }, 'request-unreadable'],
      [{ released: true }, 'request-released'],
    ]
    for (const [overrides, code] of cases) {
      const { deps, add, decide } = fakeDeps(held(overrides))
      expect(await allowWithAppRule(deps, payload)).toEqual({ ok: false, code })
      expect(add).not.toHaveBeenCalled()
      expect(decide).not.toHaveBeenCalled()
    }
  })

  it('refuses a request whose session the registry does not list', async () => {
    const { deps, add } = fakeDeps(held({}, []))
    expect(await allowWithAppRule(deps, payload)).toEqual({ ok: false, code: 'session-unknown' })
    expect(add).not.toHaveBeenCalled()
  })

  it('refuses a session whose source stands out: a headless run, an unknown or missing entrypoint', async () => {
    for (const entrypoint of ['sdk-cli', 'sdk-future', undefined]) {
      const { deps, add } = fakeDeps(held({}, [{ ...ALPHA, entrypoint }]))
      expect(await allowWithAppRule(deps, payload)).toEqual({ ok: false, code: 'session-stands-out' })
      expect(add).not.toHaveBeenCalled()
    }
  })

  it('refuses a session whose folder names no project', async () => {
    const { deps, add } = fakeDeps(held({}, [{ ...ALPHA, cwd: 'proj\\alpha' }]))
    expect(await allowWithAppRule(deps, payload)).toEqual({ ok: false, code: 'session-folder-invalid' })
    expect(add).not.toHaveBeenCalled()
  })

  it('refuses a rule core refuses before the store sees it', async () => {
    const { deps, add, decide } = fakeDeps(held())
    expect(await allowWithAppRule(deps, { requestId: REQUEST_ID, rules: [RULE, 'Bash(*)'] })).toEqual({
      ok: false,
      code: 'rule-refused',
      rule: 'Bash(*)',
      problem: 'wildcard-only',
    })
    expect(add).not.toHaveBeenCalled()
    expect(decide).not.toHaveBeenCalled()
  })

  it('allows nothing when the store refuses the save', async () => {
    const { deps, add, decide } = fakeDeps(held())
    add.mockResolvedValueOnce({ ok: false, code: 'file-unreadable' })
    expect(await allowWithAppRule(deps, payload)).toEqual({ ok: false, code: 'save-refused', save: 'file-unreadable' })
    expect(decide).not.toHaveBeenCalled()
  })

  it('takes the folder from the session, not from the request', async () => {
    const { deps, add } = fakeDeps(held({ cwd: `${FOLDER}\\sub` }))
    await allowWithAppRule(deps, payload)
    expect(add.mock.calls).toEqual([[FOLDER, [RULE]]])
  })

  describe('with the real store', () => {
    /** The real store on a file in a fresh folder; every post to the daemon host, in order. */
    async function store() {
      const file = appRulesPath(await tempDir('cs-app-rule-allow-'))
      const posts: string[] = []
      const appRules = createAppRules({
        file,
        log: () => undefined,
        onChange: (projects) => posts.push(`app-rules ${JSON.stringify(projects)}`),
      })
      await appRules.load()
      return { file, posts, appRules }
    }

    it('posts the new set to the host before the decide', async () => {
      const { posts, appRules } = await store()
      const deps: AppRuleAllowDeps = {
        state: () => held(),
        add: (folder, rules) => appRules.add(folder, rules),
        decide: (id) => {
          // `DaemonClient.decide` posts at the call, as `setAppRules` does.
          posts.push(`decide ${id}`)
          return Promise.resolve({ ok: true })
        },
      }
      expect(await allowWithAppRule(deps, payload)).toEqual({ ok: true })
      expect(posts).toEqual([`app-rules ${JSON.stringify([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])}`, `decide ${REQUEST_ID}`])
    })

    it('allows when the rule was already saved, without posting the unchanged set again', async () => {
      const { posts, appRules } = await store()
      expect(await appRules.add(FOLDER, [RULE])).toEqual({ ok: true, changed: true })
      posts.length = 0
      const deps: AppRuleAllowDeps = {
        state: () => held(),
        add: (folder, rules) => appRules.add(folder, rules),
        decide: (id) => {
          posts.push(`decide ${id}`)
          return Promise.resolve({ ok: true })
        },
      }
      expect(await appRules.add(FOLDER, [RULE])).toEqual({ ok: true, changed: false })
      expect(await allowWithAppRule(deps, payload)).toEqual({ ok: true })
      // The host got the set with the first save; only the decide goes now.
      expect(posts).toEqual([`decide ${REQUEST_ID}`])
      expect(appRules.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
    })

    it('keeps the saved rule when the decide is refused, and returns the refusal', async () => {
      const { file, appRules } = await store()
      const refusal = { ok: false as const, code: 'request-closed' as const, reason: 'This request is already closed.' }
      const deps: AppRuleAllowDeps = {
        state: () => held(),
        add: (folder, rules) => appRules.add(folder, rules),
        decide: () => Promise.resolve(refusal),
      }
      expect(await allowWithAppRule(deps, payload)).toEqual({ ok: false, code: 'decide-refused', refusal })
      expect(appRules.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, projects: [{ folder: 'P:\\proj\\alpha', rules: [RULE] }] })
    })
  })

  it("gives the panel the decide's refusal in the active language", async () => {
    const { deps } = fakeDeps(held(), hostRefusal('host-not-running'))
    await expect(appRuleAllowHandler(deps)(payload)).resolves.toEqual({ ok: false, reason: 'A daemon most nem fut.' })
  })

  it('gives the panel the refused rule and the store refusal in words', async () => {
    const refused = fakeDeps(held())
    await expect(appRuleAllowHandler(refused.deps)({ requestId: REQUEST_ID, rules: ['Bash(git * main)'] })).resolves.toEqual({
      ok: false,
      reason: '„Bash(git * main)”: csillag csak a végén lehet.',
    })
    const unsaved = fakeDeps(held())
    unsaved.add.mockResolvedValueOnce({ ok: false, code: 'write-failed' })
    await expect(appRuleAllowHandler(unsaved.deps)(payload)).resolves.toEqual({
      ok: false,
      reason: 'A szabályt nem sikerült menteni (az ok a naplóban). Semmit nem engedélyeztem.',
    })
  })
})
