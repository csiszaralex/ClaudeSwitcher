import type { SettingsFs } from '@claudeswitcher/core'
import { describe, expect, it } from 'vitest'
import type { AppRuleProject } from '../shared/app-rules.js'
import { appRuleOutcomeLine, appRulesPath, createAppRules } from './app-rules.js'

// Invented data only.
const FILE = appRulesPath('p:\\invented\\userData')
const RULE = 'Bash(git commit *)'
const PUSH = 'Bash(git push *)'
/** An invented rule holding an invented secret, valid as an app rule. */
const SECRET_RULE = 'Bash(curl -u demo:hunter2 https://example.test *)'

/** An in-memory file system: enough for `transformSettingsFile` and `load`, no disk involved. */
function memoryFs(files: Map<string, string>): SettingsFs & { writes: number } {
  const missing = (file: string): Error => Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' })
  const fs = {
    writes: 0,
    readFile: (file: string) => {
      const content = files.get(file)
      return content === undefined ? Promise.reject(missing(file)) : Promise.resolve(content)
    },
    writeFile: (file: string, data: string) => {
      fs.writes += 1
      files.set(file, data)
      return Promise.resolve()
    },
    rename: (from: string, to: string) => {
      const content = files.get(from)
      if (content === undefined) return Promise.reject(missing(from))
      files.delete(from)
      files.set(to, content)
      return Promise.resolve()
    },
    unlink: (file: string) => {
      files.delete(file)
      return Promise.resolve()
    },
    copyFile: (from: string, to: string) => {
      const content = files.get(from)
      if (content === undefined) return Promise.reject(missing(from))
      files.set(to, content)
      return Promise.resolve()
    },
  }
  return fs
}

/** The store over an in-memory file with `content` (none: missing), its log lines and every `onChange`. */
async function setup(content?: string) {
  const files = new Map<string, string>()
  if (content !== undefined) files.set(FILE, content)
  const fs = memoryFs(files)
  const lines: string[] = []
  const changes: AppRuleProject[][] = []
  // The fake watcher: `touched` plays a change of the file the polling saw.
  const watching: { file?: string; onChange?: () => void; stopped: number } = { stopped: 0 }
  const watcher = (file: string, onChange: () => void): (() => void) => {
    watching.file = file
    watching.onChange = onChange
    return () => {
      watching.stopped += 1
    }
  }
  const store = createAppRules({ file: FILE, fs, watcher, log: (line) => lines.push(line), onChange: (projects) => changes.push(projects) })
  await store.load()
  return {
    store,
    files,
    fs,
    lines,
    changes,
    watching,
    file: () => files.get(FILE),
    json: (): unknown => JSON.parse(files.get(FILE) ?? 'null'),
    /** The file was edited by hand to `content`, and the watch saw it. */
    touched: async (content: string): Promise<void> => {
      files.set(FILE, content)
      watching.onChange?.()
      await settle()
    },
  }
}

/** Lets the store's promise chains run (the in-memory file system answers at once). */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve))
}

const fileOf = (projects: AppRuleProject[]): string => JSON.stringify({ version: 1, projects }, null, 2) + '\n'

describe('createAppRules: load', () => {
  it('reads a missing file as no rules and does not create it', async () => {
    const t = await setup()
    expect(t.store.list()).toEqual([])
    expect(t.store.state()).toBe('ok')
    expect(t.files.size).toBe(0)
    expect(t.lines).toEqual([])
  })

  it('reads the projects of the file', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }]))
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
    expect(t.changes).toEqual([])
  })

  it('reads an unparsable file as no rules, logs it, and never writes it', async () => {
    const broken = '{ "version": 1, "projects": [ '
    const t = await setup(broken)
    expect(t.store.list()).toEqual([])
    expect(t.store.state()).toBe('unreadable')
    expect(t.lines.some((line) => line.includes('does not parse'))).toBe(true)
    expect(await t.store.add('P:\\proj\\alpha', [RULE])).toEqual({ ok: false, code: 'file-unreadable' })
    expect(await t.store.remove('P:\\proj\\alpha', RULE)).toEqual({ ok: false, code: 'file-unreadable' })
    expect(t.file()).toBe(broken)
    expect(t.fs.writes).toBe(0)
    expect(t.changes).toEqual([])
  })

  it('reads a file holding only {} as no rules, and writes over it', async () => {
    const t = await setup('{}')
    expect(t.store.list()).toEqual([])
    expect(t.store.state()).toBe('ok')
    expect(await t.store.add('P:\\proj\\alpha', [RULE])).toEqual({ ok: true, changed: true })
    expect(t.json()).toEqual({ version: 1, projects: [{ folder: 'P:\\proj\\alpha', rules: [RULE] }] })
  })

  it('reads an unknown version as no rules and never writes it', async () => {
    const future = JSON.stringify({ version: 2, projects: [] })
    const t = await setup(future)
    expect(t.store.list()).toEqual([])
    expect(t.store.state()).toBe('unreadable')
    expect(await t.store.add('P:\\proj\\alpha', [RULE])).toEqual({ ok: false, code: 'file-unreadable' })
    expect(t.file()).toBe(future)
  })

  it('keeps the good items of a file with a dropped one as partial, and refuses every change', async () => {
    const content = fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE, 'Bash(*)'] }])
    const t = await setup(content)
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
    expect(t.store.state()).toBe('partial')
    expect(await t.store.add('P:\\proj\\alpha', [PUSH])).toEqual({ ok: false, code: 'file-unreadable' })
    expect(await t.store.remove('P:\\proj\\alpha', RULE)).toEqual({ ok: false, code: 'file-unreadable' })
    expect(t.file()).toBe(content)
    expect(t.fs.writes).toBe(0)
  })
})

describe('createAppRules: the log holds no rule text', () => {
  it('logs a file that does not parse by its position only', async () => {
    const t = await setup('{ "version": 1, "marker-7d1f": hunter2 }')
    expect(t.lines).toHaveLength(1)
    expect(t.lines[0]).toMatch(/^\[claudeswitcher\] app rules: none; the file does not parse \(not valid JSON.*\), and is not written until fixed$/)
    expect(t.lines[0]).not.toContain('marker-7d1f')
    expect(t.lines[0]).not.toContain('hunter2')
  })

  it('logs the change lines of a rule by its tool name only', async () => {
    const t = await setup()
    const other = 'Bash(curl -u demo:hunter3 https://example.test *)'
    expect(await t.store.add('P:\\proj\\alpha', [SECRET_RULE, RULE])).toEqual({ ok: true, changed: true })
    expect(await t.store.replace('P:\\proj\\alpha', SECRET_RULE, other)).toEqual({ ok: true, changed: true })
    expect(await t.store.remove('P:\\proj\\alpha', other)).toEqual({ ok: true, changed: true })
    expect(t.lines).toEqual([
      '[claudeswitcher] app rules: added Bash rule, Bash rule for P:\\proj\\alpha',
      '[claudeswitcher] app rules: replaced Bash rule with Bash rule for P:\\proj\\alpha',
      '[claudeswitcher] app rules: removed Bash rule for P:\\proj\\alpha',
    ])
    expect(t.lines.join('\n')).not.toMatch(/hunter|curl|example\.test/)
  })

  it('logs a rule the file holds and the reader drops by its tool name only', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: ['Bash(curl -u demo:hunter2 "https://example.test" *)'] }]))
    expect(t.lines).toEqual(['[app-rules] dropped the Bash rule of P:\\proj\\alpha: quote'])
  })
})

describe('createAppRules: state', () => {
  it('follows the last read: broken by hand, then fixed', async () => {
    const good = fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
    const t = await setup(good)
    expect(t.store.state()).toBe('ok')
    t.store.watch()
    await settle()
    await t.touched('{ broken')
    expect(t.store.state()).toBe('unreadable')
    await t.touched(good)
    expect(t.store.state()).toBe('ok')
  })

  it('reads a hand-added rule the reader drops as partial, and whole again once it is removed', async () => {
    const good = fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
    const t = await setup(good)
    t.store.watch()
    await settle()
    await t.touched(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE, 'Bash(git commit -m "x" *)'] }]))
    expect(t.store.state()).toBe('partial')
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
    await t.touched(good)
    expect(t.store.state()).toBe('ok')
  })
})

describe('createAppRules: changes', () => {
  it('adds a project with its rules, in the display form, creating the file, and reports the change', async () => {
    const t = await setup()
    expect(await t.store.add('p:/proj/alpha/', [RULE, PUSH, RULE])).toEqual({ ok: true, changed: true })
    const projects = [{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }]
    expect(t.json()).toEqual({ version: 1, projects })
    expect(t.store.list()).toEqual(projects)
    expect(t.changes).toEqual([projects])
  })

  it('adds to an existing project by its key, skipping a rule already there, and writes nothing when all are', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }]))
    expect(await t.store.add('p:\\PROJ\\alpha', [RULE, PUSH])).toEqual({ ok: true, changed: true })
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }])
    const writes = t.fs.writes
    expect(await t.store.add('P:\\proj\\alpha', [PUSH])).toEqual({ ok: true, changed: false })
    expect(t.fs.writes).toBe(writes)
    expect(t.changes).toHaveLength(1)
  })

  it('refuses a rule `appRuleProblem` refuses, and writes none of the call', async () => {
    const t = await setup()
    expect(await t.store.add('P:\\proj\\alpha', [RULE, 'Bash(*)'])).toEqual({
      ok: false,
      code: 'rule-refused',
      rule: 'Bash(*)',
      problem: 'wildcard-only',
    })
    expect(t.files.size).toBe(0)
    expect(t.store.list()).toEqual([])
    expect(t.changes).toEqual([])
  })

  it('refuses a folder that is not absolute, and an empty list', async () => {
    const t = await setup()
    expect(await t.store.add('proj\\alpha', [RULE])).toEqual({ ok: false, code: 'folder-invalid' })
    expect(await t.store.add('P:\\proj\\alpha', [])).toEqual({ ok: false, code: 'no-rules' })
    expect(t.files.size).toBe(0)
  })

  it('replaces a rule in its place', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }]))
    expect(await t.store.replace('P:\\proj\\alpha', RULE, 'Bash(git commit -m *)')).toEqual({ ok: true, changed: true })
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: ['Bash(git commit -m *)', PUSH] }])
  })

  it('refuses a replace of a missing rule, onto another rule of the project, or to a refused rule', async () => {
    const content = fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }])
    const t = await setup(content)
    expect(await t.store.replace('P:\\proj\\alpha', 'Bash(git tag *)', PUSH)).toEqual({ ok: false, code: 'rule-missing' })
    expect(await t.store.replace('P:\\proj\\beta', RULE, PUSH)).toEqual({ ok: false, code: 'rule-missing' })
    expect(await t.store.replace('P:\\proj\\alpha', RULE, PUSH)).toEqual({ ok: false, code: 'rule-exists' })
    expect(await t.store.replace('P:\\proj\\alpha', RULE, 'Bash(git * main)')).toMatchObject({ ok: false, code: 'rule-refused' })
    expect(t.file()).toBe(content)
  })

  it('removes a rule, and the project with its last rule', async () => {
    const t = await setup(
      fileOf([
        { folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] },
        { folder: 'P:\\proj\\beta', rules: [RULE] },
      ]),
    )
    expect(await t.store.remove('P:\\proj\\alpha', RULE)).toEqual({ ok: true, changed: true })
    expect(await t.store.remove('P:\\proj\\alpha', PUSH)).toEqual({ ok: true, changed: true })
    expect(t.json()).toEqual({ version: 1, projects: [{ folder: 'P:\\proj\\beta', rules: [RULE] }] })
    expect(await t.store.remove('P:\\proj\\alpha', PUSH)).toEqual({ ok: false, code: 'rule-missing' })
    expect(t.changes).toHaveLength(2)
  })

  it('applies a change to the file as it is now, keeping a hand edit since the load and its other keys', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }]))
    t.files.set(FILE, JSON.stringify({ note: 'invented', version: 1, projects: [{ folder: 'P:\\proj\\beta', rules: [PUSH] }] }))
    expect(await t.store.add('P:\\proj\\alpha', [RULE])).toEqual({ ok: true, changed: true })
    const projects = [
      { folder: 'P:\\proj\\beta', rules: [PUSH] },
      { folder: 'P:\\proj\\alpha', rules: [RULE] },
    ]
    expect(t.json()).toEqual({ note: 'invented', version: 1, projects })
    expect(t.changes).toEqual([projects])
  })

  it('refuses a change when the file became unreadable since the load, and leaves it', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }]))
    t.files.set(FILE, '{ broken')
    expect(await t.store.add('P:\\proj\\alpha', [PUSH])).toEqual({ ok: false, code: 'write-failed' })
    expect(t.file()).toBe('{ broken')
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
  })
})

describe('createAppRules: the watch', () => {
  it('watches the store file, reads it once at the start, and stops on stop', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }]))
    t.files.set(FILE, fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }]))
    t.store.watch()
    t.store.watch()
    await settle()
    expect(t.watching.file).toBe(FILE)
    // The edit made between the load and the watch's start.
    expect(t.changes).toEqual([[{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }]])
    t.store.stop()
    expect(t.watching.stopped).toBe(1)
  })

  it('hands a rule removed by hand to onChange', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }]))
    t.store.watch()
    await settle()
    await t.touched(fileOf([{ folder: 'P:\\proj\\alpha', rules: [PUSH] }]))
    expect(t.changes).toEqual([[{ folder: 'P:\\proj\\alpha', rules: [PUSH] }]])
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [PUSH] }])
  })

  it('calls no onChange when the rules stayed the same', async () => {
    const content = fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
    const t = await setup(content)
    t.store.watch()
    await settle()
    await t.touched(JSON.stringify({ version: 1, projects: [{ folder: 'p:/proj/alpha', rules: [RULE] }] }))
    // Its own write seen by the watch is no change either.
    expect(await t.store.add('P:\\proj\\alpha', [PUSH])).toEqual({ ok: true, changed: true })
    await t.touched(t.file() ?? '')
    expect(t.changes).toEqual([[{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }]])
  })

  it('takes every rule away when the file is broken by hand, refuses writes, and writes again once it is fixed', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }]))
    t.store.watch()
    await settle()
    await t.touched('{ "version": 1, "projects": [ ')
    expect(t.changes).toEqual([[]])
    expect(t.store.list()).toEqual([])
    expect(await t.store.add('P:\\proj\\alpha', [PUSH])).toEqual({ ok: false, code: 'file-unreadable' })
    expect(t.file()).toBe('{ "version": 1, "projects": [ ')

    await t.touched(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }]))
    expect(t.changes).toEqual([[], [{ folder: 'P:\\proj\\alpha', rules: [RULE] }]])
    expect(await t.store.add('P:\\proj\\alpha', [PUSH])).toEqual({ ok: true, changed: true })
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }])
  })

  it('runs a read the watch started after a change already under way, so the rules end as the file', async () => {
    const t = await setup(fileOf([{ folder: 'P:\\proj\\alpha', rules: [RULE] }]))
    t.store.watch()
    await settle()
    const adding = t.store.add('P:\\proj\\alpha', [PUSH])
    t.watching.onChange?.()
    expect(await adding).toEqual({ ok: true, changed: true })
    await settle()
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }])
    expect(t.changes).toEqual([[{ folder: 'P:\\proj\\alpha', rules: [RULE, PUSH] }]])

    // And a change asked for while the watch's read is under way waits for it.
    t.watching.onChange?.()
    expect(await t.store.remove('P:\\proj\\alpha', PUSH)).toEqual({ ok: true, changed: true })
    await settle()
    expect(t.store.list()).toEqual([{ folder: 'P:\\proj\\alpha', rules: [RULE] }])
  })
})

describe('appRuleOutcomeLine', () => {
  it('names the session, the tool and the rule by its tool name, never the rule or the command', () => {
    const session = '6f1c2a3e-0000-4000-8000-0000000000a1'
    // The outcome carries no command at all; the line is built from these fields only.
    const command = 'git commit -m "invented-message-7d1f"'
    const allowed = appRuleOutcomeLine({ sessionId: session, toolName: 'Bash', result: { ok: true }, source: 'app-rule', rule: RULE })
    expect(allowed).toBe(`[claudeswitcher] app rule: allowed Bash of session ${session} by the Bash rule`)
    expect(allowed).not.toContain(command)
    expect(allowed).not.toContain(RULE)
    const secret = appRuleOutcomeLine({ sessionId: session, toolName: 'Bash', result: { ok: true }, source: 'app-rule', rule: SECRET_RULE })
    expect(secret).toBe(`[claudeswitcher] app rule: allowed Bash of session ${session} by the Bash rule`)
    const unreadable = appRuleOutcomeLine({ sessionId: session, toolName: 'Bash', result: { ok: true }, source: 'app-rule', rule: 'x (hunter2' })
    expect(unreadable).toBe(`[claudeswitcher] app rule: allowed Bash of session ${session} by the unreadable rule`)
    const refused = appRuleOutcomeLine({
      sessionId: session,
      toolName: 'Bash',
      result: { ok: false, code: 'request-closed', reason: 'This request is already closed.' },
      source: 'app-rule',
      rule: RULE,
    })
    expect(refused).toBe(
      `[claudeswitcher] app rule: the allow of Bash of session ${session} by the Bash rule was refused: This request is already closed.`,
    )
  })
})
