import path from 'node:path'
import { settingsText, SETTINGS_BACKUP_SUFFIX, userSettingsPath, type AppRuleProblem } from '@claudeswitcher/core'
import { describe, expect, it, vi } from 'vitest'
import type { AppRuleProject } from '../shared/app-rules.js'
import type { RuleEditRequest, RulesEditReply, RuleSourceReply, RulesLoadReply } from '../shared/setup-channels.js'
import type { AppRules, AppRulesState } from './app-rules.js'
import { createRulesService, type RulesFs, type RulesServiceOptions } from './rules-service.js'

// Invented data only: the folder, the rules and the token are made up; no real `~/.claude` is read.
const CLAUDE_DIR = 'c:\\fake-home\\.claude'
const USER_FILE = userSettingsPath(CLAUDE_DIR)
const FOLDER = 'p:\\proj\\alpha'
const DISPLAY = 'P:\\proj\\alpha'
const CLAUDE_FOLDER = 'P:\\proj\\alpha\\.claude'
const PROJECT_FILE = 'P:\\proj\\alpha\\.claude\\settings.json'
const LOCAL_FILE = 'P:\\proj\\alpha\\.claude\\settings.local.json'
const TOKEN = 'invented-token'

/** A settings file in the form Claude Code writes, holding the invented token beside its lists. */
const CANONICAL = settingsText(
  {
    env: { CLAUDESWITCHER_TOKEN: TOKEN },
    permissions: { allow: ['Bash(npm test)'], ask: ['Bash(git commit *)'] },
    model: 'opus',
  },
  'lf',
)
const CANONICAL_CRLF = CANONICAL.replaceAll('\n', '\r\n')
/** Broken JSON with the token unquoted, so the parse error quotes a part of it. */
const BROKEN = `{"env":{"CLAUDESWITCHER_TOKEN": ${TOKEN}}}`
/** The same settings, formatted by hand: valid JSON, but not in the app's form. */
const HAND = `{ "env": { "CLAUDESWITCHER_TOKEN": "${TOKEN}" }, "permissions": { "allow": ["Bash(npm test)"] } }\n`

function codedError(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code })
}

interface FakeFs extends RulesFs {
  files: Map<string, string>
  dirs: Set<string>
  /** Every call, as `<operation> <path>`. */
  calls: string[]
  /** Called before each read with the path and the read's number for that path (1 first). */
  beforeRead?: (file: string, count: number) => void
  readErrors: Map<string, string>
  /** A folder's real path when it differs from its own (a link); `realpath` of a folder not in `dirs` is ENOENT. */
  links: Map<string, string>
  /** An error code `realpath` answers for a folder. */
  realpathErrors: Map<string, string>
  /** An error code the next `rename` answers. */
  renameError?: string
}

/** An in-memory file system with the parent directories it knows (`dirs`): a write needs its directory. */
function fakeFs(files: Record<string, string> = {}): FakeFs {
  const reads = new Map<string, number>()
  const fs: FakeFs = {
    files: new Map(Object.entries(files)),
    dirs: new Set([CLAUDE_DIR, DISPLAY, CLAUDE_FOLDER]),
    calls: [],
    readErrors: new Map(),
    links: new Map(),
    realpathErrors: new Map(),
    readFile(file) {
      fs.calls.push(`read ${file}`)
      const count = (reads.get(file) ?? 0) + 1
      reads.set(file, count)
      fs.beforeRead?.(file, count)
      const error = fs.readErrors.get(file)
      if (error !== undefined) return Promise.reject(codedError(error))
      const content = fs.files.get(file)
      return content === undefined ? Promise.reject(codedError('ENOENT')) : Promise.resolve(content)
    },
    writeFile(file, data) {
      fs.calls.push(`write ${file}`)
      if (!fs.dirs.has(path.win32.dirname(file))) return Promise.reject(codedError('ENOENT'))
      fs.files.set(file, data)
      return Promise.resolve()
    },
    rename(from, to) {
      fs.calls.push(`rename ${to}`)
      if (fs.renameError !== undefined) return Promise.reject(codedError(fs.renameError))
      const content = fs.files.get(from)
      if (content === undefined) return Promise.reject(codedError('ENOENT'))
      fs.files.delete(from)
      fs.files.set(to, content)
      return Promise.resolve()
    },
    unlink(file) {
      fs.calls.push(`unlink ${file}`)
      fs.files.delete(file)
      return Promise.resolve()
    },
    copyFile(from, to) {
      fs.calls.push(`copy ${to}`)
      const content = fs.files.get(from)
      if (content === undefined) return Promise.reject(codedError('ENOENT'))
      if (fs.files.has(to)) return Promise.reject(codedError('EEXIST'))
      fs.files.set(to, content)
      return Promise.resolve()
    },
    mkdir(dir) {
      fs.calls.push(`mkdir ${dir}`)
      if (fs.dirs.has(dir)) return Promise.reject(codedError('EEXIST'))
      if (!fs.dirs.has(path.win32.dirname(dir))) return Promise.reject(codedError('ENOENT'))
      fs.dirs.add(dir)
      return Promise.resolve()
    },
    rmdir(dir) {
      fs.calls.push(`rmdir ${dir}`)
      const inside = [...fs.files.keys(), ...fs.dirs].some((entry) => path.win32.dirname(entry) === dir)
      if (inside) return Promise.reject(codedError('ENOTEMPTY'))
      if (!fs.dirs.delete(dir)) return Promise.reject(codedError('ENOENT'))
      return Promise.resolve()
    },
    realpath(dir) {
      fs.calls.push(`realpath ${dir}`)
      const error = fs.realpathErrors.get(dir)
      if (error !== undefined) return Promise.reject(codedError(error))
      if (!fs.dirs.has(dir)) return Promise.reject(codedError('ENOENT'))
      return Promise.resolve(fs.links.get(dir) ?? dir)
    },
  }
  return fs
}

/** A fake app rules store: the projects it holds, and the calls it got. */
function fakeAppRules(projects: AppRuleProject[] = [], state: AppRulesState = 'ok') {
  const done = (): Promise<StoreResult> => Promise.resolve({ ok: true, changed: true })
  return {
    list: () => projects.map((project) => ({ folder: project.folder, rules: [...project.rules] })),
    state: () => state,
    add: vi.fn<AppRules['add']>(done),
    replace: vi.fn<AppRules['replace']>(done),
    remove: vi.fn<AppRules['remove']>(done),
  }
}

type StoreResult = Awaited<ReturnType<AppRules['add']>>

function service(overrides: Partial<RulesServiceOptions> & { fs: FakeFs }) {
  const lines: string[] = []
  const options: RulesServiceOptions = {
    claudeDir: CLAUDE_DIR,
    sessionFolders: () => [FOLDER],
    appRules: fakeAppRules(),
    chooseFolder: () => Promise.resolve(undefined),
    openPath: () => Promise.resolve(''),
    log: (line) => lines.push(line),
    ...overrides,
  }
  return { rules: createRulesService(options), lines }
}

function sourceOf(reply: RulesLoadReply, source: RuleSourceReply['source']): RuleSourceReply | undefined {
  return reply.ok ? reply.sources.find((entry) => entry.source === source) : undefined
}

const allow = (op: RuleEditRequest['op'], rule: string, source: RuleEditRequest['source'], next?: string): RuleEditRequest => ({
  source,
  kind: 'allow',
  op,
  rule,
  ...(next === undefined ? {} : { next }),
})

describe('load', () => {
  it('answers the lists of the four sources and never a part of a file beyond them', async () => {
    const fs = fakeFs({
      [USER_FILE]: CANONICAL,
      [PROJECT_FILE]: HAND,
      [LOCAL_FILE]: BROKEN,
    })
    const { rules } = service({
      fs,
      appRules: fakeAppRules([{ folder: DISPLAY, rules: ['Bash(git commit *)'] }]),
    })
    const reply = await rules.load(FOLDER)
    const text = JSON.stringify(reply)
    // V8's parse error quotes the text around the broken spot: the reply must not carry it.
    expect(() => {
      JSON.parse(BROKEN)
    }).toThrow(/invented/)
    expect(text).not.toContain('invented')
    expect(text).not.toContain('CLAUDESWITCHER_TOKEN')
    expect(text).not.toContain('opus')
    expect(reply).toEqual({
      ok: true,
      folder: DISPLAY,
      sources: [
        {
          source: 'user',
          state: 'ok',
          lists: { allow: ['Bash(npm test)'], ask: ['Bash(git commit *)'], deny: [], additionalDirectories: [], defaultMode: undefined },
        },
        {
          source: 'project',
          state: 'hand-formatted',
          lists: { allow: ['Bash(npm test)'], ask: [], deny: [], additionalDirectories: [], defaultMode: undefined },
        },
        { source: 'local', state: 'unreadable', message: 'not valid JSON' },
        {
          source: 'app',
          state: 'ok',
          lists: { allow: ['Bash(git commit *)'], ask: [], deny: [], additionalDirectories: [], defaultMode: undefined },
        },
      ],
    })
  })

  it('tells a missing file, an empty one, one it cannot read and one of the wrong shape apart', async () => {
    const fs = fakeFs({ [PROJECT_FILE]: '  \n', [LOCAL_FILE]: settingsText({ permissions: { allow: 'Bash(npm test)' } }, 'lf') })
    fs.readErrors.set(USER_FILE, 'EACCES')
    const { rules } = service({ fs })
    const reply = await rules.load(FOLDER)
    expect(sourceOf(reply, 'user')).toEqual({ source: 'user', state: 'unreadable', message: 'cannot be read (EACCES)' })
    expect(sourceOf(reply, 'project')).toEqual({ source: 'project', state: 'unreadable', message: 'the file is empty' })
    expect(sourceOf(reply, 'local')).toEqual({ source: 'local', state: 'unreadable', message: 'permissions.allow has the wrong type' })

    const comma = service({ fs: fakeFs({ [USER_FILE]: '{\n  "a": 1,,\n}\n' }) })
    expect(sourceOf(await comma.rules.load(FOLDER), 'user')).toEqual({
      source: 'user',
      state: 'unreadable',
      message: expect.stringMatching(/^not valid JSON \(line 2, column \d+\)$/) as unknown,
    })

    const empty = service({ fs: fakeFs() })
    const none = await empty.rules.load(FOLDER)
    expect(sourceOf(none, 'user')).toEqual({ source: 'user', state: 'missing' })
    expect(sourceOf(none, 'project')).toEqual({ source: 'project', state: 'missing' })
    expect(sourceOf(none, 'local')).toEqual({ source: 'local', state: 'missing' })
    expect(sourceOf(none, 'app')).toEqual({
      source: 'app',
      state: 'ok',
      lists: { allow: [], ask: [], deny: [], additionalDirectories: [], defaultMode: undefined },
    })
  })

  it('reads a CRLF file in the app form as ok', async () => {
    const { rules } = service({ fs: fakeFs({ [LOCAL_FILE]: CANONICAL_CRLF }) })
    expect(sourceOf(await rules.load(FOLDER), 'local')).toMatchObject({ state: 'ok' })
  })

  it('answers the app source unreadable while the store cannot use its file', async () => {
    const { rules } = service({ fs: fakeFs(), appRules: fakeAppRules([], 'unreadable') })
    expect(sourceOf(await rules.load(FOLDER), 'app')).toEqual({
      source: 'app',
      state: 'unreadable',
      message: 'app-rules.json cannot be used; fix it by hand',
    })
  })

  it('answers the app source partial with its rules while the file holds a dropped item', async () => {
    const { rules } = service({ fs: fakeFs(), appRules: fakeAppRules([{ folder: DISPLAY, rules: ['Bash(git commit *)'] }], 'partial') })
    expect(sourceOf(await rules.load(FOLDER), 'app')).toEqual({
      source: 'app',
      state: 'partial',
      lists: { allow: ['Bash(git commit *)'], ask: [], deny: [], additionalDirectories: [], defaultMode: undefined },
    })
  })
})

describe('edit of a Claude Code file', () => {
  /** The canonical file with the allow list `Bash(npm test)` replaced by `items` (each a JSON string's text). */
  const withAllow = (items: string[], lineEnd: '\n' | '\r\n' = '\n'): string =>
    CANONICAL.replace('"allow": [\n      "Bash(npm test)"\n    ]', `"allow": [\n${items.map((item) => `      "${item}"`).join(',\n')}\n    ]`).replaceAll(
      '\n',
      lineEnd,
    )

  for (const [source, file] of [
    ['user', USER_FILE],
    ['project', PROJECT_FILE],
    ['local', LOCAL_FILE],
  ] as const) {
    it(`adds, replaces in place and removes a rule of the ${source} file, changing only that list`, async () => {
      const fs = fakeFs({ [file]: CANONICAL })
      const { rules, lines } = service({ fs })

      expect(await rules.edit(FOLDER, allow('add', 'Bash(git status)', source))).toEqual({ ok: true })
      expect(fs.files.get(file)).toBe(withAllow(['Bash(npm test)', 'Bash(git status)']))

      expect(await rules.edit(FOLDER, allow('replace', 'Bash(npm test)', source, 'Bash(npm run lint)'))).toEqual({ ok: true })
      expect(fs.files.get(file)).toBe(withAllow(['Bash(npm run lint)', 'Bash(git status)']))

      expect(await rules.edit(FOLDER, allow('remove', 'Bash(git status)', source))).toEqual({ ok: true })
      expect(fs.files.get(file)).toBe(withAllow(['Bash(npm run lint)']))

      expect(lines).toEqual([
        `[claudeswitcher] rules: added allow Bash rule in the ${source} settings of ${DISPLAY}`,
        `[claudeswitcher] rules: replaced allow Bash rule with Bash rule in the ${source} settings of ${DISPLAY}`,
        `[claudeswitcher] rules: removed allow Bash rule in the ${source} settings of ${DISPLAY}`,
      ])
    })
  }

  it('keeps CRLF', async () => {
    const fs = fakeFs({ [LOCAL_FILE]: CANONICAL_CRLF })
    const { rules } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(git status)', 'local'))).toEqual({ ok: true })
    expect(fs.files.get(LOCAL_FILE)).toBe(withAllow(['Bash(npm test)', 'Bash(git status)'], '\r\n'))
  })

  it('creates a missing list, and the permissions key, last', async () => {
    const fs = fakeFs({ [LOCAL_FILE]: settingsText({ model: 'opus' }, 'lf') })
    const { rules } = service({ fs })
    const deny: RuleEditRequest = { source: 'local', kind: 'deny', op: 'add', rule: 'WebFetch' }
    expect(await rules.edit(FOLDER, deny)).toEqual({ ok: true })
    expect(fs.files.get(LOCAL_FILE)).toBe(settingsText({ model: 'opus', permissions: { deny: ['WebFetch'] } }, 'lf'))
  })

  it('backs up the user file once, and never a project file', async () => {
    const fs = fakeFs({ [USER_FILE]: CANONICAL, [PROJECT_FILE]: CANONICAL, [LOCAL_FILE]: CANONICAL })
    const { rules } = service({ fs })
    for (const source of ['user', 'project', 'local'] as const) {
      expect(await rules.edit(FOLDER, allow('add', 'Bash(git status)', source))).toEqual({ ok: true })
    }
    expect(fs.files.get(`${USER_FILE}${SETTINGS_BACKUP_SUFFIX}`)).toBe(CANONICAL)
    expect([...fs.files.keys()].filter((file) => file.endsWith(SETTINGS_BACKUP_SUFFIX))).toEqual([
      `${USER_FILE}${SETTINGS_BACKUP_SUFFIX}`,
    ])
  })

  it('refuses a remove or replace of a rule the file no longer has: changed meanwhile', async () => {
    const fs = fakeFs({ [PROJECT_FILE]: CANONICAL })
    const { rules } = service({ fs })
    expect(await rules.edit(FOLDER, allow('remove', 'Bash(git status)', 'project'))).toEqual({ ok: false, code: 'changed-meanwhile' })
    expect(await rules.edit(FOLDER, allow('replace', 'Bash(git status)', 'project', 'Bash(git log)'))).toEqual({
      ok: false,
      code: 'changed-meanwhile',
    })
    expect(fs.files.get(PROJECT_FILE)).toBe(CANONICAL)
  })

  it('refuses a duplicate, a wrong type, and a file that does not parse', async () => {
    const fs = fakeFs({
      [PROJECT_FILE]: CANONICAL,
      [LOCAL_FILE]: settingsText({ permissions: { allow: [1] } }, 'lf'),
      [USER_FILE]: '{ broken',
    })
    const { rules } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(npm test)', 'project'))).toEqual({ ok: false, code: 'duplicate' })
    expect(await rules.edit(FOLDER, allow('replace', 'Bash(npm test)', 'project', 'Bash(npm test)'))).toEqual({
      ok: false,
      code: 'duplicate',
    })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(git status)', 'local'))).toEqual({ ok: false, code: 'wrong-types' })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(git status)', 'user'))).toEqual({ ok: false, code: 'unreadable' })
    expect(fs.files.get(PROJECT_FILE)).toBe(CANONICAL)
    expect(fs.files.get(USER_FILE)).toBe('{ broken')
  })

  it('never rewrites a hand-formatted file', async () => {
    const fs = fakeFs({ [PROJECT_FILE]: HAND })
    const { rules } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(git status)', 'project'))).toEqual({ ok: false, code: 'hand-formatted' })
    expect(fs.files.get(PROJECT_FILE)).toBe(HAND)
    expect(fs.calls.filter((call) => !/^(read|realpath|mkdir) /.test(call))).toEqual([])
  })

  it('refuses a file reformatted by hand between the load and the write, on the same read as the edit', async () => {
    const fs = fakeFs({ [LOCAL_FILE]: CANONICAL })
    const { rules } = service({ fs })
    expect(sourceOf(await rules.load(FOLDER), 'local')).toMatchObject({ state: 'ok' })
    // Read 1 was the load, read 2 the edit's, read 3 the check before the rename: the file is
    // reformatted just then, so the writer reads it again and refuses.
    fs.beforeRead = (file, count) => {
      if (file === LOCAL_FILE && count === 3) fs.files.set(LOCAL_FILE, HAND)
    }
    expect(await rules.edit(FOLDER, allow('add', 'Bash(git status)', 'local'))).toEqual({ ok: false, code: 'hand-formatted' })
    expect(fs.files.get(LOCAL_FILE)).toBe(HAND)
    expect([...fs.files.keys()]).toEqual([LOCAL_FILE])
  })

  it('never creates the user file', async () => {
    const fs = fakeFs()
    const { rules } = service({ fs })
    for (const op of ['add', 'remove', 'replace'] as const) {
      const edit = allow(op, 'Bash(npm test)', 'user', op === 'replace' ? 'Bash(git status)' : undefined)
      expect(await rules.edit(FOLDER, edit)).toEqual({ ok: false, code: 'file-missing' })
    }
    expect(fs.files.size).toBe(0)
    expect(fs.calls.filter((call) => !call.startsWith('read'))).toEqual([])
  })

  it('creates a missing project file and its .claude folder on add only', async () => {
    const fs = fakeFs()
    fs.dirs.delete(CLAUDE_FOLDER)
    const { rules } = service({ fs })
    expect(await rules.edit(FOLDER, allow('remove', 'Bash(npm test)', 'local'))).toEqual({ ok: false, code: 'file-missing' })
    expect(await rules.edit(FOLDER, allow('replace', 'Bash(npm test)', 'project', 'Bash(git status)'))).toEqual({
      ok: false,
      code: 'file-missing',
    })
    expect(fs.dirs.has(CLAUDE_FOLDER)).toBe(false)
    expect(fs.files.size).toBe(0)

    expect(await rules.edit(FOLDER, allow('add', 'Bash(npm test)', 'local'))).toEqual({ ok: true })
    expect(fs.dirs.has(CLAUDE_FOLDER)).toBe(true)
    expect(fs.files.get(LOCAL_FILE)).toBe(settingsText({ permissions: { allow: ['Bash(npm test)'] } }, 'lf'))
    // The project folder itself is never created: the `.claude` folder is made without `recursive`.
    expect(fs.calls.filter((call) => call.startsWith('mkdir'))).toEqual([`mkdir ${CLAUDE_FOLDER}`])
  })

  it('treats a project file that is the user file as the user file: never created, backed up', async () => {
    const home = 'c:\\fake-home'
    const fs = fakeFs()
    fs.dirs.add(home)
    const { rules } = service({ fs, sessionFolders: () => [home] })
    expect(await rules.edit(home, allow('add', 'Bash(npm test)', 'project'))).toEqual({ ok: false, code: 'file-missing' })
    expect(fs.files.size).toBe(0)
    expect(fs.calls.filter((call) => call.startsWith('mkdir'))).toEqual([])

    // Written under the user file's own path (one write queue), not the project spelling `C:\…`;
    // the fake is case-sensitive, so a write to the other spelling would show as a second file.
    fs.files.set(USER_FILE, CANONICAL)
    expect(await rules.edit(home, allow('add', 'Bash(git status)', 'project'))).toEqual({ ok: true })
    expect(fs.files.get(`${USER_FILE}${SETTINGS_BACKUP_SUFFIX}`)).toBe(CANONICAL)
    expect(fs.files.get(USER_FILE)).toContain('Bash(git status)')
    expect([...fs.files.keys()].sort()).toEqual([USER_FILE, `${USER_FILE}${SETTINGS_BACKUP_SUFFIX}`].sort())
  })

  it('treats a project .claude folder whose real path is the configuration directory as the user file', async () => {
    // A home folder named another way: its `.claude` is the configuration directory by `realpath`.
    const alias = 'd:\\alias-home'
    const aliasClaude = 'D:\\alias-home\\.claude'
    const fs = fakeFs()
    fs.dirs.add('D:\\alias-home')
    fs.dirs.add(aliasClaude)
    fs.links.set(aliasClaude, CLAUDE_DIR)
    const { rules } = service({ fs, sessionFolders: () => [alias] })
    expect(await rules.edit(alias, allow('add', 'Bash(npm test)', 'project'))).toEqual({ ok: false, code: 'file-missing' })
    expect(fs.files.size).toBe(0)
    expect(fs.calls.filter((call) => /^(mkdir|write|rename) /.test(call))).toEqual([])

    fs.files.set(USER_FILE, CANONICAL)
    expect(await rules.edit(alias, allow('add', 'Bash(git status)', 'project'))).toEqual({ ok: true })
    expect(fs.files.get(USER_FILE)).toContain('Bash(git status)')
    expect(fs.files.get(`${USER_FILE}${SETTINGS_BACKUP_SUFFIX}`)).toBe(CANONICAL)

    // The local file there is another file than the user file: an ordinary project file.
    const userText = fs.files.get(USER_FILE)
    expect(await rules.edit(alias, allow('add', 'Bash(npm test)', 'local'))).toEqual({ ok: true })
    expect(fs.files.get(`${aliasClaude}\\settings.local.json`)).toBe(settingsText({ permissions: { allow: ['Bash(npm test)'] } }, 'lf'))
    expect(fs.files.get(USER_FILE)).toBe(userText)
  })

  it('refuses when realpath cannot tell, and writes nothing', async () => {
    const fs = fakeFs({ [PROJECT_FILE]: CANONICAL })
    fs.realpathErrors.set(CLAUDE_FOLDER, 'EACCES')
    const { rules, lines } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(git status)', 'project'))).toEqual({ ok: false, code: 'write-failed' })
    expect(fs.files.get(PROJECT_FILE)).toBe(CANONICAL)
    expect(fs.calls.filter((call) => /^(mkdir|write|rename) /.test(call))).toEqual([])
    expect(lines).toEqual([
      `[claudeswitcher] rules: added allow Bash rule in the project settings of ${DISPLAY} failed: cannot tell whether ${PROJECT_FILE} is the user settings file`,
    ])
  })

  it('removes a .claude folder it made when the write then fails, and keeps one it did not make', async () => {
    const fs = fakeFs()
    fs.dirs.delete(CLAUDE_FOLDER)
    fs.renameError = 'EIO'
    const { rules } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(npm test)', 'local'))).toEqual({ ok: false, code: 'write-failed' })
    expect(fs.dirs.has(CLAUDE_FOLDER)).toBe(false)
    expect(fs.calls.filter((call) => call.startsWith('rmdir'))).toEqual([`rmdir ${CLAUDE_FOLDER}`])

    // The folder existed before: it stays.
    const kept = fakeFs()
    kept.renameError = 'EIO'
    const second = service({ fs: kept })
    expect(await second.rules.edit(FOLDER, allow('add', 'Bash(npm test)', 'local'))).toEqual({ ok: false, code: 'write-failed' })
    expect(kept.dirs.has(CLAUDE_FOLDER)).toBe(true)
    expect(kept.calls.filter((call) => call.startsWith('rmdir'))).toEqual([])
  })

  it('logs a rule by its tool name only, for an add, a remove, a replace and a refusal', async () => {
    const secret = 'Bash(curl -u demo:hunter2 https://example.test *)'
    const other = 'Bash(curl -u demo:hunter3 https://example.test *)'
    const fs = fakeFs({ [LOCAL_FILE]: CANONICAL })
    const { rules, lines } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', secret, 'local'))).toEqual({ ok: true })
    expect(await rules.edit(FOLDER, allow('replace', secret, 'local', other))).toEqual({ ok: true })
    expect(await rules.edit(FOLDER, allow('add', other, 'local'))).toEqual({ ok: false, code: 'duplicate' })
    expect(await rules.edit(FOLDER, allow('remove', other, 'local'))).toEqual({ ok: true })
    expect(lines).toEqual([
      `[claudeswitcher] rules: added allow Bash rule in the local settings of ${DISPLAY}`,
      `[claudeswitcher] rules: replaced allow Bash rule with Bash rule in the local settings of ${DISPLAY}`,
      `[claudeswitcher] rules: refused (duplicate): added allow Bash rule in the local settings of ${DISPLAY}`,
      `[claudeswitcher] rules: removed allow Bash rule in the local settings of ${DISPLAY}`,
    ])
    for (const text of ['hunter2', 'hunter3', 'curl', 'example.test']) expect(lines.join('\n')).not.toContain(text)
  })

  it('logs a failed write of such a rule by its tool name too', async () => {
    const fs = fakeFs({ [USER_FILE]: CANONICAL })
    fs.renameError = 'EIO'
    const { rules, lines } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(curl -u demo:hunter2 https://example.test *)', 'user'))).toEqual({
      ok: false,
      code: 'write-failed',
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\[claudeswitcher\] rules: added allow Bash rule in the user settings of .* failed: /)
    expect(lines[0]).not.toContain('hunter2')
  })

  it('logs no text of a rule that does not parse (it is refused before any write)', async () => {
    const { rules, lines } = service({ fs: fakeFs({ [LOCAL_FILE]: CANONICAL }) })
    expect(await rules.edit(FOLDER, allow('add', 'not a rule (hunter2', 'local'))).toMatchObject({ ok: false })
    expect(lines.join('\n')).not.toContain('hunter2')
  })

  it('logs a failed write without any of the file\'s text', async () => {
    const fs = fakeFs({ [USER_FILE]: CANONICAL })
    fs.renameError = 'EIO'
    const { rules, lines } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(git status)', 'user'))).toEqual({ ok: false, code: 'write-failed' })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\[claudeswitcher\] rules: added allow Bash rule in the user settings of .* failed: /)
    expect(lines.join('\n')).not.toContain('invented')
    expect(lines.join('\n')).not.toContain('opus')
    expect(fs.files.get(USER_FILE)).toBe(CANONICAL)
  })

  it('does not create the project folder itself', async () => {
    const fs = fakeFs()
    fs.dirs.delete(CLAUDE_FOLDER)
    fs.dirs.delete(DISPLAY)
    const { rules, lines } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(npm test)', 'project'))).toEqual({ ok: false, code: 'write-failed' })
    expect(fs.dirs.has(DISPLAY)).toBe(false)
    expect(fs.files.size).toBe(0)
    expect(lines).toHaveLength(1)
  })

  it('refuses a rule text that is not exactly one rule before touching any file', async () => {
    const fs = fakeFs({ [PROJECT_FILE]: CANONICAL })
    const { rules } = service({ fs })
    for (const edit of [
      allow('add', 'Bash(git commit *', 'project'),
      allow('add', ' Bash(npm test)', 'project'),
      allow('add', 'Bash(npm test)\nBash(git status)', 'project'),
      allow('replace', 'Bash(npm test)', 'project', 'Bash(('),
      allow('add', 'mcp__demo(x)', 'project'),
    ]) {
      expect(await rules.edit(FOLDER, edit)).toEqual({ ok: false, code: 'invalid-rule' })
    }
    expect(fs.calls).toEqual([])
  })

  it('adds and removes an MCP server rule, and removes a malformed rule written by hand', async () => {
    const malformed = 'Bash(npm test) '
    const fs = fakeFs({ [LOCAL_FILE]: settingsText({ permissions: { allow: [malformed] } }, 'lf') })
    const { rules, lines } = service({ fs })
    expect(await rules.edit(FOLDER, allow('add', 'mcp__demo__*', 'local'))).toEqual({ ok: true })
    expect(await rules.edit(FOLDER, allow('remove', malformed, 'local'))).toEqual({ ok: true })
    expect(fs.files.get(LOCAL_FILE)).toBe(settingsText({ permissions: { allow: ['mcp__demo__*'] } }, 'lf'))
    expect(await rules.edit(FOLDER, allow('remove', 'mcp__demo__*', 'local'))).toEqual({ ok: true })
    expect(fs.files.get(LOCAL_FILE)).toBe(settingsText({ permissions: { allow: [] } }, 'lf'))
    expect(lines).toEqual([
      `[claudeswitcher] rules: added allow mcp__demo__* rule in the local settings of ${DISPLAY}`,
      `[claudeswitcher] rules: removed allow unreadable rule in the local settings of ${DISPLAY}`,
      `[claudeswitcher] rules: removed allow mcp__demo__* rule in the local settings of ${DISPLAY}`,
    ])
  })
})

describe('edit of the app rules', () => {
  it('routes every operation to the store, only for allow', async () => {
    const fs = fakeFs()
    const appRules = fakeAppRules()
    const { rules } = service({ fs, appRules })
    expect(await rules.edit(FOLDER, allow('add', 'Bash(git commit *)', 'app'))).toEqual({ ok: true })
    expect(await rules.edit(FOLDER, allow('replace', 'Bash(git commit *)', 'app', 'Bash(git commit -m *)'))).toEqual({ ok: true })
    expect(await rules.edit(FOLDER, allow('remove', 'Bash(git commit -m *)', 'app'))).toEqual({ ok: true })
    expect(appRules.add.mock.calls).toEqual([[DISPLAY, ['Bash(git commit *)']]])
    expect(appRules.replace.mock.calls).toEqual([[DISPLAY, 'Bash(git commit *)', 'Bash(git commit -m *)']])
    expect(appRules.remove.mock.calls).toEqual([[DISPLAY, 'Bash(git commit -m *)']])

    for (const kind of ['ask', 'deny'] as const) {
      expect(await rules.edit(FOLDER, { source: 'app', kind, op: 'add', rule: 'Bash(git commit *)' })).toEqual({
        ok: false,
        code: 'invalid-request',
      })
    }
    expect(appRules.add).toHaveBeenCalledTimes(1)
    expect(fs.calls).toEqual([])
  })

  it('answers the store refusals in the tab codes', async () => {
    const problem: AppRuleProblem = 'bare-tool'
    const answers: [StoreResult, RulesEditReply][] = [
      [{ ok: false, code: 'rule-refused', rule: 'Bash', problem }, { ok: false, code: 'app-rule-refused', problem }],
      [{ ok: false, code: 'rule-missing' }, { ok: false, code: 'changed-meanwhile' }],
      [{ ok: false, code: 'rule-exists' }, { ok: false, code: 'duplicate' }],
      [{ ok: false, code: 'file-unreadable' }, { ok: false, code: 'unreadable' }],
      [{ ok: false, code: 'write-failed' }, { ok: false, code: 'write-failed' }],
      [{ ok: true, changed: false }, { ok: false, code: 'duplicate' }],
    ]
    for (const [answer, expected] of answers) {
      const appRules = fakeAppRules()
      appRules.add.mockResolvedValueOnce(answer)
      const { rules } = service({ fs: fakeFs(), appRules })
      expect(await rules.edit(FOLDER, allow('add', 'Bash(git commit *)', 'app'))).toEqual(expected)
    }
  })
})

describe('the folder allowlist', () => {
  it('refuses a folder main does not know before any file call', async () => {
    const fs = fakeFs({ [PROJECT_FILE]: CANONICAL })
    const openPath = vi.fn(() => Promise.resolve(''))
    const appRules = fakeAppRules()
    const { rules } = service({ fs, openPath, appRules })
    for (const folder of ['p:\\proj\\other', 'p:\\proj', 'p:\\proj\\alpha\\sub', 'proj\\alpha', 'p:\\proj\\alpha2', '']) {
      expect(await rules.load(folder)).toEqual({ ok: false, code: 'folder-refused' })
      expect(await rules.edit(folder, allow('add', 'Bash(git status)', 'project'))).toEqual({ ok: false, code: 'folder-refused' })
      expect(await rules.edit(folder, allow('add', 'Bash(git status)', 'app'))).toEqual({ ok: false, code: 'folder-refused' })
      expect(await rules.openFile(folder, 'project')).toEqual({ ok: false, code: 'folder-refused' })
    }
    expect(fs.calls).toEqual([])
    expect(openPath).not.toHaveBeenCalled()
    expect(appRules.add).not.toHaveBeenCalled()
  })

  it('accepts a session folder in any drive letter or ASCII case, as its own display form', async () => {
    const { rules } = service({ fs: fakeFs(), sessionFolders: () => ['p:\\Proj\\Alpha'] })
    for (const folder of ['P:\\proj\\alpha', 'p:/proj/alpha', 'P:\\PROJ\\ALPHA\\']) {
      expect(await rules.load(folder)).toMatchObject({ ok: true, folder: 'P:\\Proj\\Alpha' })
    }
  })

  it('accepts an app rule project and a folder main\'s dialog returned', async () => {
    const chooseFolder = vi.fn(() => Promise.resolve<string | undefined>('q:\\work\\beta'))
    const { rules } = service({
      fs: fakeFs(),
      sessionFolders: () => [],
      appRules: fakeAppRules([{ folder: 'R:\\work\\gamma', rules: ['Bash(npm test)'] }]),
      chooseFolder,
    })
    expect(await rules.load('r:\\work\\gamma')).toMatchObject({ ok: true, folder: 'R:\\work\\gamma' })
    expect(await rules.load('Q:\\work\\beta')).toEqual({ ok: false, code: 'folder-refused' })
    expect(await rules.pickFolder()).toEqual({ ok: true, folder: { folder: 'Q:\\work\\beta', name: 'beta' } })
    expect(await rules.load('Q:\\work\\beta')).toMatchObject({ ok: true, folder: 'Q:\\work\\beta' })
  })

  it('accepts nothing from a cancelled dialog or a path that names no project', async () => {
    const answers: (string | undefined)[] = [undefined, 'work\\beta']
    const { rules } = service({ fs: fakeFs(), sessionFolders: () => [], chooseFolder: () => Promise.resolve(answers.shift()) })
    expect(await rules.pickFolder()).toEqual({ ok: false, code: 'cancelled' })
    expect(await rules.pickFolder()).toEqual({ ok: false, code: 'folder-invalid' })
    expect(await rules.load('work\\beta')).toEqual({ ok: false, code: 'folder-refused' })
  })

  it('offers the sessions\' and the app rules\' projects once each, by project key', () => {
    const { rules } = service({
      fs: fakeFs(),
      sessionFolders: () => ['p:\\proj\\alpha', 'P:\\PROJ\\ALPHA', 'not a path', 'p:\\'],
      appRules: fakeAppRules([
        { folder: 'P:\\proj\\alpha', rules: ['Bash(npm test)'] },
        { folder: 'R:\\work\\gamma', rules: ['Bash(npm test)'] },
      ]),
    })
    expect(rules.folders()).toEqual([
      { folder: 'P:\\proj\\alpha', name: 'alpha' },
      { folder: 'P:\\', name: 'P:' },
      { folder: 'R:\\work\\gamma', name: 'gamma' },
    ])
  })
})

describe('folders and the dialog', () => {
  it('keeps offering a folder the dialog returned, after the others and once by project key', async () => {
    const answers = ['q:\\work\\beta', 'P:\\PROJ\\ALPHA']
    const { rules } = service({
      fs: fakeFs(),
      sessionFolders: () => ['p:\\proj\\alpha'],
      chooseFolder: () => Promise.resolve(answers.shift()),
    })
    expect(rules.folders()).toEqual([{ folder: 'P:\\proj\\alpha', name: 'alpha' }])
    await rules.pickFolder()
    await rules.pickFolder()
    expect(rules.folders()).toEqual([
      { folder: 'P:\\proj\\alpha', name: 'alpha' },
      { folder: 'Q:\\work\\beta', name: 'beta' },
    ])
  })
})

describe('openFile', () => {
  it('opens the file of the source, resolved in main', async () => {
    const openPath = vi.fn((file: string) => Promise.resolve(file === LOCAL_FILE ? '' : 'simulated failure'))
    const { rules, lines } = service({ fs: fakeFs(), openPath })
    expect(await rules.openFile(FOLDER, 'local')).toEqual({ ok: true })
    expect(await rules.openFile(FOLDER, 'user')).toEqual({ ok: false, code: 'open-failed' })
    expect(openPath.mock.calls).toEqual([[LOCAL_FILE], [USER_FILE]])
    expect(lines).toEqual([`[claudeswitcher] rules: could not open the user settings of ${DISPLAY}: simulated failure`])
  })
})
