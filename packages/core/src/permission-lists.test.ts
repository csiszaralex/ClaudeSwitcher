import { describe, expect, it } from 'vitest'
import {
  applyRuleEdit,
  isCanonicalJson,
  isPermissionKind,
  lineEndOf,
  readPermissionLists,
  settingsText,
  type RuleEdit,
} from './permission-lists.js'
import { transformSettingsFile, type SettingsFs } from './settings-writer.js'

/** An invented settings object in the shape of a user file: the token must never leave. */
function sample(): Record<string, unknown> {
  return {
    env: { SOME_TOKEN: 'invented-token-value' },
    permissions: {
      allow: ['Read', 'Bash(ls *)', 'Bash(pwd)'],
      ask: ['Bash(git commit *)'],
      deny: [],
      additionalDirectories: ['p:\\proj\\alpha'],
      defaultMode: 'default',
    },
    model: 'opus',
    hooks: { Stop: [] },
  }
}

/** An in-memory file system: enough for `transformSettingsFile`, no disk involved. */
function memoryFs(files: Map<string, string>): SettingsFs {
  const missing = (file: string): Error => Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' })
  return {
    readFile: (file) => {
      const content = files.get(file)
      return content === undefined ? Promise.reject(missing(file)) : Promise.resolve(content)
    },
    writeFile: (file, data) => {
      files.set(file, data)
      return Promise.resolve()
    },
    rename: (from, to) => {
      const content = files.get(from)
      if (content === undefined) return Promise.reject(missing(from))
      files.delete(from)
      files.set(to, content)
      return Promise.resolve()
    },
    unlink: (file) => {
      files.delete(file)
      return Promise.resolve()
    },
    copyFile: (from, to) => {
      const content = files.get(from)
      if (content === undefined) return Promise.reject(missing(from))
      files.set(to, content)
      return Promise.resolve()
    },
  }
}

/** Applies the edit inside the writer's transform, as the rules service will; a refusal throws. */
function editTransform(edit: RuleEdit) {
  return (existing: Record<string, unknown>): Record<string, unknown> => {
    const result = applyRuleEdit(existing, edit)
    if (!result.ok) throw new Error(result.refusal)
    return result.settings
  }
}

describe('readPermissionLists', () => {
  it('returns the lists and nothing else of the object', () => {
    const result = readPermissionLists(sample())
    expect(result).toEqual({
      ok: true,
      lists: {
        allow: ['Read', 'Bash(ls *)', 'Bash(pwd)'],
        ask: ['Bash(git commit *)'],
        deny: [],
        additionalDirectories: ['p:\\proj\\alpha'],
        defaultMode: 'default',
      },
    })
    expect(JSON.stringify(result)).not.toContain('invented-token-value')
    expect(JSON.stringify(result)).not.toContain('SOME_TOKEN')
  })

  it('reads a missing permissions object or list as empty', () => {
    const empty = { allow: [], ask: [], deny: [], additionalDirectories: [], defaultMode: undefined }
    expect(readPermissionLists({})).toEqual({ ok: true, lists: empty })
    expect(readPermissionLists({ permissions: { deny: ['WebFetch'] } })).toEqual({
      ok: true,
      lists: { ...empty, deny: ['WebFetch'] },
    })
  })

  it('returns copies, not the arrays of the input', () => {
    const settings = sample()
    const result = readPermissionLists(settings)
    if (!result.ok) throw new Error(result.problem)
    result.lists.allow.push('Write')
    expect(readPermissionLists(settings)).toMatchObject({ lists: { allow: ['Read', 'Bash(ls *)', 'Bash(pwd)'] } })
  })

  it('names the problem of a value of the wrong type', () => {
    expect(readPermissionLists([])).toEqual({ ok: false, problem: 'settings-not-object' })
    expect(readPermissionLists(null)).toEqual({ ok: false, problem: 'settings-not-object' })
    expect(readPermissionLists({ permissions: [] })).toEqual({ ok: false, problem: 'permissions-not-object' })
    expect(readPermissionLists({ permissions: null })).toEqual({ ok: false, problem: 'permissions-not-object' })
    expect(readPermissionLists({ permissions: { allow: 'x' } })).toEqual({
      ok: false,
      problem: 'field-wrong-type',
      field: 'allow',
    })
    expect(readPermissionLists({ permissions: { deny: [1] } })).toEqual({
      ok: false,
      problem: 'field-wrong-type',
      field: 'deny',
    })
    expect(readPermissionLists({ permissions: { additionalDirectories: [null] } })).toEqual({
      ok: false,
      problem: 'field-wrong-type',
      field: 'additionalDirectories',
    })
    expect(readPermissionLists({ permissions: { defaultMode: 3 } })).toEqual({
      ok: false,
      problem: 'field-wrong-type',
      field: 'defaultMode',
    })
  })
})

describe('isPermissionKind', () => {
  it('takes only the three list names', () => {
    expect(['allow', 'ask', 'deny'].every(isPermissionKind)).toBe(true)
    for (const value of ['additionalDirectories', 'Allow', '__proto__', '', undefined, 1]) {
      expect(isPermissionKind(value)).toBe(false)
    }
  })
})

describe('applyRuleEdit', () => {
  it('appends on add and changes only that list, keeping every key and its order', () => {
    const settings = sample()
    const result = applyRuleEdit(settings, { kind: 'allow', op: 'add', rule: 'Bash(git status)' })
    if (!result.ok) throw new Error(result.refusal)
    const expected = sample()
    ;(expected['permissions'] as Record<string, unknown>)['allow'] = ['Read', 'Bash(ls *)', 'Bash(pwd)', 'Bash(git status)']
    expect(result.settings).toEqual(expected)
    expect(Object.keys(result.settings)).toEqual(['env', 'permissions', 'model', 'hooks'])
    expect(Object.keys(result.settings['permissions'] as object)).toEqual([
      'allow',
      'ask',
      'deny',
      'additionalDirectories',
      'defaultMode',
    ])
  })

  it('never changes the input object', () => {
    const settings = sample()
    const before = structuredClone(settings)
    const edits: RuleEdit[] = [
      { kind: 'allow', op: 'add', rule: 'Write' },
      { kind: 'allow', op: 'remove', rule: 'Read' },
      { kind: 'allow', op: 'replace', rule: 'Read', next: 'Edit' },
      { kind: 'deny', op: 'add', rule: 'WebFetch' },
    ]
    for (const edit of edits) expect(applyRuleEdit(settings, edit).ok).toBe(true)
    expect(settings).toEqual(before)
  })

  it('creates a missing list, and a missing permissions object as the last key', () => {
    const noList = applyRuleEdit({ permissions: { allow: ['Read'] } }, { kind: 'ask', op: 'add', rule: 'Write' })
    expect(noList).toEqual({ ok: true, settings: { permissions: { allow: ['Read'], ask: ['Write'] } } })
    const noPermissions = applyRuleEdit({ model: 'opus', env: {} }, { kind: 'deny', op: 'add', rule: 'Write' })
    if (!noPermissions.ok) throw new Error(noPermissions.refusal)
    expect(noPermissions.settings).toEqual({ model: 'opus', env: {}, permissions: { deny: ['Write'] } })
    expect(Object.keys(noPermissions.settings)).toEqual(['model', 'env', 'permissions'])
  })

  it('removes a rule, and the last one leaves an empty list', () => {
    const result = applyRuleEdit(sample(), { kind: 'allow', op: 'remove', rule: 'Bash(ls *)' })
    expect(result).toMatchObject({ ok: true, settings: { permissions: { allow: ['Read', 'Bash(pwd)'] } } })
    const last = applyRuleEdit(sample(), { kind: 'ask', op: 'remove', rule: 'Bash(git commit *)' })
    expect(last).toMatchObject({ ok: true, settings: { permissions: { ask: [] } } })
  })

  it('replaces a rule in its place', () => {
    const result = applyRuleEdit(sample(), { kind: 'allow', op: 'replace', rule: 'Bash(ls *)', next: 'Bash(ls -la *)' })
    expect(result).toMatchObject({ ok: true, settings: { permissions: { allow: ['Read', 'Bash(ls -la *)', 'Bash(pwd)'] } } })
  })

  it('refuses a rule that is gone meanwhile with its own code', () => {
    expect(applyRuleEdit(sample(), { kind: 'allow', op: 'remove', rule: 'Write' })).toEqual({
      ok: false,
      refusal: 'changed-meanwhile',
    })
    expect(applyRuleEdit(sample(), { kind: 'allow', op: 'replace', rule: 'Write', next: 'Edit' })).toEqual({
      ok: false,
      refusal: 'changed-meanwhile',
    })
    // A missing list holds no rule either.
    expect(applyRuleEdit({}, { kind: 'deny', op: 'remove', rule: 'Write' })).toEqual({
      ok: false,
      refusal: 'changed-meanwhile',
    })
  })

  it('refuses a duplicate on add and on replace', () => {
    expect(applyRuleEdit(sample(), { kind: 'allow', op: 'add', rule: 'Read' })).toEqual({ ok: false, refusal: 'duplicate' })
    expect(applyRuleEdit(sample(), { kind: 'allow', op: 'replace', rule: 'Read', next: 'Bash(pwd)' })).toEqual({
      ok: false,
      refusal: 'duplicate',
    })
    expect(applyRuleEdit(sample(), { kind: 'allow', op: 'replace', rule: 'Read', next: 'Read' })).toEqual({
      ok: false,
      refusal: 'duplicate',
    })
  })

  it('refuses a replace without next', () => {
    expect(applyRuleEdit(sample(), { kind: 'allow', op: 'replace', rule: 'Read' })).toEqual({
      ok: false,
      refusal: 'replace-needs-next',
    })
  })

  it('refuses an add or a next that is not one rule of a settings file', () => {
    for (const rule of ['', ' Read', 'Read ', 'Read\nWrite', 'Bash()', 'Bash(ls', 'two words', 'Bash(ls)\n', 'mcp__demo(x)']) {
      expect(applyRuleEdit(sample(), { kind: 'allow', op: 'add', rule })).toEqual({ ok: false, refusal: 'invalid-rule' })
      expect(applyRuleEdit(sample(), { kind: 'allow', op: 'replace', rule: 'Read', next: rule })).toEqual({
        ok: false,
        refusal: 'invalid-rule',
      })
    }
  })

  it('adds, replaces to and removes every MCP form', () => {
    for (const rule of ['mcp__demo__*', 'mcp__demo', 'mcp__demo__run']) {
      expect(applyRuleEdit(sample(), { kind: 'deny', op: 'add', rule })).toMatchObject({
        ok: true,
        settings: { permissions: { deny: [rule] } },
      })
      expect(applyRuleEdit(sample(), { kind: 'ask', op: 'replace', rule: 'Bash(git commit *)', next: rule })).toMatchObject({
        ok: true,
        settings: { permissions: { ask: [rule] } },
      })
      const removed = applyRuleEdit({ permissions: { allow: ['Read', rule] } }, { kind: 'allow', op: 'remove', rule })
      expect(removed).toEqual({ ok: true, settings: { permissions: { allow: ['Read'] } } })
    }
  })

  it('removes a malformed rule written by hand, but never adds one', () => {
    for (const rule of ['Bash()', 'Bash(a) ', 'mcp__demo(x)']) {
      const settings = { permissions: { allow: ['Read', rule] } }
      expect(applyRuleEdit(settings, { kind: 'allow', op: 'remove', rule })).toEqual({
        ok: true,
        settings: { permissions: { allow: ['Read'] } },
      })
      expect(applyRuleEdit({}, { kind: 'allow', op: 'add', rule })).toEqual({ ok: false, refusal: 'invalid-rule' })
    }
  })

  it('replaces a malformed rule with a good one in its place', () => {
    const settings = { permissions: { allow: ['Bash(a) ', 'Read'] } }
    expect(applyRuleEdit(settings, { kind: 'allow', op: 'replace', rule: 'Bash(a) ', next: 'Bash(a)' })).toEqual({
      ok: true,
      settings: { permissions: { allow: ['Bash(a)', 'Read'] } },
    })
    expect(applyRuleEdit(settings, { kind: 'allow', op: 'replace', rule: 'Bash(a) ', next: 'Bash()' })).toEqual({
      ok: false,
      refusal: 'invalid-rule',
    })
  })

  it('refuses settings of the wrong shape', () => {
    const add: RuleEdit = { kind: 'allow', op: 'add', rule: 'Write' }
    expect(applyRuleEdit([], add)).toEqual({ ok: false, refusal: 'settings-not-object' })
    expect(applyRuleEdit({ permissions: [] }, add)).toEqual({ ok: false, refusal: 'permissions-not-object' })
    expect(applyRuleEdit({ permissions: { allow: 'x' } }, add)).toEqual({
      ok: false,
      refusal: 'field-wrong-type',
      field: 'allow',
    })
    expect(applyRuleEdit({ permissions: { allow: [1] } }, add)).toEqual({
      ok: false,
      refusal: 'field-wrong-type',
      field: 'allow',
    })
  })

  it('refuses a kind or an op outside the type', () => {
    const forged = { kind: 'additionalDirectories', op: 'add', rule: 'Write' } as unknown as RuleEdit
    expect(applyRuleEdit(sample(), forged)).toEqual({ ok: false, refusal: 'invalid-edit' })
    const badOp = { kind: 'allow', op: 'clear', rule: 'Write' } as unknown as RuleEdit
    expect(applyRuleEdit(sample(), badOp)).toEqual({ ok: false, refusal: 'invalid-edit' })
  })
})

describe('isCanonicalJson', () => {
  const canonical = settingsText(sample(), 'lf')

  it('takes the round-trip form with LF or with CRLF on every line', () => {
    expect(isCanonicalJson(canonical)).toBe(true)
    expect(isCanonicalJson(canonical.replaceAll('\n', '\r\n'))).toBe(true)
    expect(isCanonicalJson('{}\n')).toBe(true)
  })

  it('refuses every other form', () => {
    const cases = {
      fourSpaces: JSON.stringify(sample(), null, 4) + '\n',
      inlineArrays: '{\n  "permissions": {\n    "allow": ["Read"]\n  }\n}\n',
      trailingComma: '{\n  "model": "opus",\n}\n',
      duplicateKey: '{\n  "model": "opus",\n  "model": "sonnet"\n}\n',
      mixedLineEnds: canonical.replace('\n', '\r\n'),
      noFinalNewline: canonical.slice(0, -1),
      notJson: 'not json',
      notAnObject: '[]\n',
      byteOrderMark: '\uFEFF' + canonical,
    }
    for (const [name, raw] of Object.entries(cases)) expect([name, isCanonicalJson(raw)]).toEqual([name, false])
  })
})

describe('lineEndOf', () => {
  it('is crlf only when every line end is CRLF', () => {
    expect(lineEndOf('{}\r\n')).toBe('crlf')
    expect(lineEndOf('{\r\n}\r\n')).toBe('crlf')
    expect(lineEndOf('{\r\n}\n')).toBe('lf')
    expect(lineEndOf('{}\n')).toBe('lf')
    expect(lineEndOf('{}')).toBe('lf')
  })
})

describe('an edit through transformSettingsFile', () => {
  const file = 'p:\\proj\\alpha\\.claude\\settings.local.json'

  it('changes only the edited list and keeps everything else byte for byte', async () => {
    const files = new Map([[file, settingsText(sample(), 'lf')]])
    await transformSettingsFile(file, editTransform({ kind: 'ask', op: 'add', rule: 'Bash(git push *)' }), {
      fs: memoryFs(files),
      backup: false,
      keepLineEnds: true,
    })
    const expected = sample()
    ;(expected['permissions'] as Record<string, unknown>)['ask'] = ['Bash(git commit *)', 'Bash(git push *)']
    expect(files.get(file)).toBe(settingsText(expected, 'lf'))
  })

  it('keeps CRLF line ends when the file used them', async () => {
    const files = new Map([[file, settingsText(sample(), 'crlf')]])
    await transformSettingsFile(file, editTransform({ kind: 'allow', op: 'remove', rule: 'Read' }), {
      fs: memoryFs(files),
      backup: false,
      keepLineEnds: true,
    })
    const written = files.get(file) ?? ''
    expect(lineEndOf(written)).toBe('crlf')
    expect(isCanonicalJson(written)).toBe(true)
    expect(readPermissionLists(JSON.parse(written))).toMatchObject({ lists: { allow: ['Bash(ls *)', 'Bash(pwd)'] } })
  })

  it('writes nothing when the rule is gone meanwhile', async () => {
    const before = settingsText(sample(), 'lf')
    const files = new Map([[file, before]])
    await expect(
      transformSettingsFile(file, editTransform({ kind: 'deny', op: 'remove', rule: 'Write' }), {
        fs: memoryFs(files),
        backup: false,
        keepLineEnds: true,
      }),
    ).rejects.toThrow('changed-meanwhile')
    expect([...files]).toEqual([[file, before]])
  })
})
