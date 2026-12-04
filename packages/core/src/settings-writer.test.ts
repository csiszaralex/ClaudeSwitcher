import * as realFs from 'node:fs/promises'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SETTINGS_BACKUP_SUFFIX,
  SettingsWriteRefused,
  isMissingPathError,
  isNotFoundError,
  transformSettingsFile,
  writeFileAtomic,
  type SettingsFs,
} from './settings-writer.js'
import { tempDir } from './testing.js'

/** The real file system, with some operations overridden by the test. */
function fsWith(overrides: Partial<SettingsFs>): SettingsFs {
  return {
    readFile: (file, encoding) => realFs.readFile(file, encoding),
    writeFile: (file, data, encoding) => realFs.writeFile(file, data, encoding),
    rename: (from, to) => realFs.rename(from, to),
    unlink: (file) => realFs.unlink(file),
    copyFile: (from, to, mode) => realFs.copyFile(from, to, mode),
    ...overrides,
  }
}

function codedError(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code })
}

describe('file error checks', () => {
  it('isNotFoundError takes only ENOENT, isMissingPathError also ENOTDIR', () => {
    expect(isNotFoundError(codedError('ENOENT'))).toBe(true)
    expect(isNotFoundError(codedError('ENOTDIR'))).toBe(false)
    expect(isMissingPathError(codedError('ENOENT'))).toBe(true)
    expect(isMissingPathError(codedError('ENOTDIR'))).toBe(true)
    for (const error of [codedError('EACCES'), new Error('no code'), { code: 'ENOENT' }, undefined]) {
      expect(isMissingPathError(error)).toBe(false)
    }
  })
})

describe('transformSettingsFile', () => {
  it('creates the file when it does not exist', async () => {
    const dir = await tempDir('cs-')
    const file = path.join(dir, 'settings.json')
    await transformSettingsFile(file, (existing) => ({ ...existing, model: 'opus' }))
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ model: 'opus' })
  })

  it('keeps the existing keys the transform passes through', async () => {
    const dir = await tempDir('cs-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, JSON.stringify({ model: 'opus', tui: 'fullscreen' }))
    await transformSettingsFile(file, (existing) => ({ ...existing, statusLine: { type: 'command' } }))
    const out: unknown = JSON.parse(await readFile(file, 'utf8'))
    expect(out).toEqual({
      model: 'opus',
      tui: 'fullscreen',
      statusLine: { type: 'command' },
    })
  })

  it('refuses to write when the existing file is unparseable', async () => {
    const dir = await tempDir('cs-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, '{ this is not json')
    await expect(
      transformSettingsFile(file, (existing) => ({ ...existing, model: 'opus' })),
    ).rejects.toThrow(/parse/i)
    expect(await readFile(file, 'utf8')).toBe('{ this is not json')
  })

  it('serialises concurrent updates instead of interleaving them', async () => {
    // Without the queue the three writes interleave and the file becomes unreadable JSON: the very
    // disaster this module prevents.
    const dir = await tempDir('cs-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, JSON.stringify({ model: 'opus' }))

    await Promise.all([
      transformSettingsFile(file, (existing) => ({ ...existing, statusLine: { type: 'command' } })),
      transformSettingsFile(file, (existing) => ({ ...existing, env: { CLAUDESWITCHER_PORT: '1' } })),
      transformSettingsFile(file, (existing) => ({ ...existing, hooks: { Stop: [] } })),
    ])

    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      model: 'opus',
      statusLine: { type: 'command' },
      env: { CLAUDESWITCHER_PORT: '1' },
      hooks: { Stop: [] },
    })
  })

  it('keeps writing after a failed update on the same file', async () => {
    const dir = await tempDir('cs-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, '{ broken')
    await expect(transformSettingsFile(file, (existing) => ({ ...existing, a: 1 }))).rejects.toThrow(/parse/i)

    await writeFile(file, '{}')
    await transformSettingsFile(file, (existing) => ({ ...existing, b: 2 }))
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ b: 2 })
  })

  it('leaves no temp files behind', async () => {
    const dir = await tempDir('cs-')
    const file = path.join(dir, 'settings.json')
    await transformSettingsFile(file, (existing) => ({ ...existing, model: 'opus' }))
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('passes the parsed file to the transform and writes its result', async () => {
    const dir = await tempDir('cs-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, JSON.stringify({ keep: 1, drop: 2 }))

    await transformSettingsFile(file, (existing) => {
      const rest = Object.fromEntries(Object.entries(existing).filter(([k]) => k !== 'drop'))
      return rest
    })

    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ keep: 1 })
  })

  it('can remove nested keys', async () => {
    // Removing the integration deletes keys, not only adds them.
    const dir = await tempDir('cs-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, JSON.stringify({ env: { A: '1', B: '2' } }))
    await transformSettingsFile(file, () => ({ env: { A: '1' } }))
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ env: { A: '1' } })
  })

  it('refuses to write an unparseable file and never calls the transform', async () => {
    const dir = await tempDir('cs-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, '{ broken')
    let called = false
    await expect(
      transformSettingsFile(file, (existing) => {
        called = true
        return existing
      }),
    ).rejects.toThrow(/parse/i)
    expect(called).toBe(false)
    expect(await readFile(file, 'utf8')).toBe('{ broken')
  })
})

describe('transformSettingsFile never loses the existing settings', () => {
  const ORIGINAL = JSON.stringify({ model: 'opus', permissions: { allow: ['Bash(ls)'] } }, null, 2)

  it('refuses to write when the read fails with anything but ENOENT', async () => {
    // A busy file (EBUSY) is not "missing": it used to become `{}`, and the install overwrote the
    // user's whole settings with only our keys.
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, ORIGINAL)
    let called = false
    const fs = fsWith({ readFile: () => Promise.reject(codedError('EBUSY')) })

    await expect(
      transformSettingsFile(file, (existing) => {
        called = true
        return existing
      }, { fs }),
    ).rejects.toThrow(/EBUSY/)

    expect(called).toBe(false)
    expect(await readFile(file, 'utf8')).toBe(ORIGINAL)
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('retries an empty read and writes once the content shows up', async () => {
    // Another writer has just truncated the file: the next read already sees the full content.
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, ORIGINAL)
    let reads = 0
    const fs = fsWith({
      readFile: (target, encoding) => {
        reads += 1
        return reads === 1 ? Promise.resolve('  \n') : realFs.readFile(target, encoding)
      },
    })

    await transformSettingsFile(file, (existing) => ({ ...existing, statusLine: { type: 'command' } }), { fs })

    expect(reads).toBeGreaterThan(1)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      model: 'opus',
      permissions: { allow: ['Bash(ls)'] },
      statusLine: { type: 'command' },
    })
  })

  it('refuses to write a file that stays empty instead of treating it as {}', async () => {
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, '')
    let called = false

    await expect(
      transformSettingsFile(file, (existing) => {
        called = true
        return existing
      }),
    ).rejects.toThrow(/empty/i)

    expect(called).toBe(false)
    expect(await readFile(file, 'utf8')).toBe('')
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('redoes the write when another writer changed the file meanwhile, keeping its keys', async () => {
    // Claude Code or an editor writes the file between our read and our rename. The content
    // comparison before the rename notices it, and the cycle runs again on their content.
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, ORIGINAL)
    let interfered = false
    const fs = fsWith({
      writeFile: async (target, data, encoding) => {
        if (!interfered && target !== file) {
          interfered = true
          await realFs.writeFile(file, JSON.stringify({ model: 'sonnet', theirs: true }), 'utf8')
        }
        await realFs.writeFile(target, data, encoding)
      },
    })

    await transformSettingsFile(file, (existing) => ({ ...existing, ours: 1 }), { fs, backup: false })

    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ model: 'sonnet', theirs: true, ours: 1 })
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('redoes the write when another writer left a file of the same size within one mtime tick', async () => {
    // A timestamp and a size cannot tell this change apart, so only the content can.
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, JSON.stringify({ effort: 'low' }))
    let interfered = false
    const fs = fsWith({
      writeFile: async (target, data, encoding) => {
        if (!interfered && target !== file) {
          interfered = true
          await realFs.writeFile(file, JSON.stringify({ effort: 'max' }), 'utf8')
        }
        await realFs.writeFile(target, data, encoding)
      },
    })

    await transformSettingsFile(file, (existing) => ({ ...existing, ours: 1 }), { fs, backup: false })

    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ effort: 'max', ours: 1 })
  })

  it('gives up after a bounded number of conflicting writes, leaving the other writer\'s file', async () => {
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, ORIGINAL)
    let round = 0
    const fs = fsWith({
      writeFile: async (target, data, encoding) => {
        if (target !== file) {
          round += 1
          await realFs.writeFile(file, JSON.stringify({ round }), 'utf8')
        }
        await realFs.writeFile(target, data, encoding)
      },
    })

    await expect(
      transformSettingsFile(file, (existing) => ({ ...existing, ours: 1 }), { fs, backup: false }),
    ).rejects.toThrow(/changed/i)

    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ round })
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('retries when the check before the rename cannot read the file for a moment', async () => {
    // Another process holds the file (EBUSY) just as the content is compared before the rename.
    // A later read succeeds, so the write still lands.
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, ORIGINAL)
    let reads = 0
    const fs = fsWith({
      readFile: (target, encoding) => {
        reads += 1
        return reads === 2 ? Promise.reject(codedError('EBUSY')) : realFs.readFile(target, encoding)
      },
    })

    await transformSettingsFile(file, (existing) => ({ ...existing, ours: 1 }), { fs, backup: false })

    expect(reads).toBeGreaterThan(2)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ ...JSON.parse(ORIGINAL), ours: 1 })
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('refuses in its own words when the file stays unreadable after the first read', async () => {
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, ORIGINAL)
    let reads = 0
    const fs = fsWith({
      readFile: (target, encoding) => {
        reads += 1
        return reads === 1 ? realFs.readFile(target, encoding) : Promise.reject(codedError('EBUSY'))
      },
    })

    await expect(
      transformSettingsFile(file, (existing) => ({ ...existing, ours: 1 }), { fs, backup: false }),
    ).rejects.toThrow(/Cannot read existing settings .*\(EBUSY\); refusing to write/)

    expect(await readFile(file, 'utf8')).toBe(ORIGINAL)
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('backs up the existing file once before the first change and never overwrites the backup', async () => {
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    const backup = `${file}${SETTINGS_BACKUP_SUFFIX}`
    await writeFile(file, ORIGINAL)

    await transformSettingsFile(file, (existing) => ({ ...existing, a: 1 }))
    expect(await readFile(backup, 'utf8')).toBe(ORIGINAL)

    await transformSettingsFile(file, (existing) => ({ ...existing, b: 2 }))
    expect(await readFile(backup, 'utf8')).toBe(ORIGINAL)
  })

  it('keeps a backup that already exists', async () => {
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    const backup = `${file}${SETTINGS_BACKUP_SUFFIX}`
    await writeFile(file, ORIGINAL)
    await writeFile(backup, 'the very first one')

    await transformSettingsFile(file, (existing) => ({ ...existing, a: 1 }))

    expect(await readFile(backup, 'utf8')).toBe('the very first one')
  })

  it('makes no backup for a file that did not exist', async () => {
    // A brand-new machine has no settings.json (ENOENT): that still starts as empty settings.
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await transformSettingsFile(file, (existing) => ({ ...existing, a: 1 }))
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('neither writes nor backs up when the transform changes nothing', async () => {
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    const formatted = `${JSON.stringify({ a: 1 }, null, 2)}\n`
    await writeFile(file, formatted)
    let writes = 0
    const fs = fsWith({
      writeFile: (target, data, encoding) => {
        writes += 1
        return realFs.writeFile(target, data, encoding)
      },
    })

    await transformSettingsFile(file, (existing) => existing, { fs })

    expect(writes).toBe(0)
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  describe('keepLineEnds', () => {
    const CRLF = '{\r\n  "a": 1\r\n}\r\n'

    it('keeps CRLF when every line end of the file is CRLF', async () => {
      const dir = await tempDir('cs-writer-')
      const file = path.join(dir, 'settings.json')
      await writeFile(file, CRLF)
      await transformSettingsFile(file, (existing) => ({ ...existing, b: [2] }), { keepLineEnds: true, backup: false })
      expect(await readFile(file, 'utf8')).toBe('{\r\n  "a": 1,\r\n  "b": [\r\n    2\r\n  ]\r\n}\r\n')
    })

    it('writes nothing when the CRLF file is unchanged', async () => {
      const dir = await tempDir('cs-writer-')
      const file = path.join(dir, 'settings.json')
      await writeFile(file, CRLF)
      let writes = 0
      const fs = fsWith({
        writeFile: (target, data, encoding) => {
          writes += 1
          return realFs.writeFile(target, data, encoding)
        },
      })
      await transformSettingsFile(file, (existing) => existing, { fs, keepLineEnds: true })
      expect(writes).toBe(0)
      expect(await readdir(dir)).toEqual(['settings.json'])
    })

    it('writes LF for mixed line ends, for a new file, and without the option', async () => {
      const dir = await tempDir('cs-writer-')
      const mixed = path.join(dir, 'mixed.json')
      await writeFile(mixed, '{\r\n  "a": 1\n}\r\n')
      await transformSettingsFile(mixed, (existing) => ({ ...existing, b: 2 }), { keepLineEnds: true, backup: false })
      expect(await readFile(mixed, 'utf8')).toBe('{\n  "a": 1,\n  "b": 2\n}\n')

      const fresh = path.join(dir, 'fresh.json')
      await transformSettingsFile(fresh, () => ({ a: 1 }), { keepLineEnds: true })
      expect(await readFile(fresh, 'utf8')).toBe('{\n  "a": 1\n}\n')

      const plain = path.join(dir, 'plain.json')
      await writeFile(plain, CRLF)
      await transformSettingsFile(plain, (existing) => ({ ...existing, b: 2 }), { backup: false })
      expect(await readFile(plain, 'utf8')).toBe('{\n  "a": 1,\n  "b": 2\n}\n')
    })
  })

  describe('requireCanonical and requireExisting', () => {
    const CANONICAL = '{\n  "a": 1\n}\n'

    /** The refusal's reason, or `undefined` when the call did not reject with a `SettingsWriteRefused`. */
    async function refusalOf(call: Promise<void>): Promise<string | undefined> {
      try {
        await call
      } catch (error) {
        return error instanceof SettingsWriteRefused ? error.reason : undefined
      }
      return undefined
    }

    it('writes a canonical file, LF or CRLF', async () => {
      const dir = await tempDir('cs-writer-')
      const file = path.join(dir, 'settings.json')
      await writeFile(file, CANONICAL)
      await transformSettingsFile(file, (existing) => ({ ...existing, b: 2 }), { requireCanonical: true, backup: false })
      expect(await readFile(file, 'utf8')).toBe('{\n  "a": 1,\n  "b": 2\n}\n')

      const crlf = path.join(dir, 'crlf.json')
      await writeFile(crlf, CANONICAL.replaceAll('\n', '\r\n'))
      await transformSettingsFile(crlf, (existing) => ({ ...existing, b: 2 }), {
        requireCanonical: true,
        keepLineEnds: true,
        backup: false,
      })
      expect(await readFile(crlf, 'utf8')).toBe('{\r\n  "a": 1,\r\n  "b": 2\r\n}\r\n')
    })

    it('refuses a hand-formatted file without calling the transform, writing or backing up', async () => {
      const dir = await tempDir('cs-writer-')
      const file = path.join(dir, 'settings.json')
      const hand = '{ "a": 1 }\n'
      await writeFile(file, hand)
      let called = false
      const reason = await refusalOf(
        transformSettingsFile(
          file,
          (existing) => {
            called = true
            return { ...existing, b: 2 }
          },
          { requireCanonical: true },
        ),
      )
      expect(reason).toBe('hand-formatted')
      expect(called).toBe(false)
      expect(await readFile(file, 'utf8')).toBe(hand)
      expect(await readdir(dir)).toEqual(['settings.json'])
    })

    it('checks the read the transform gets: a file reformatted by hand after an earlier read is refused on the retry', async () => {
      const dir = await tempDir('cs-writer-')
      const file = path.join(dir, 'settings.json')
      await writeFile(file, CANONICAL)
      const hand = '{"a":1}'
      let reads = 0
      // The second read is the check before the rename: someone reformats the file just then.
      const fs = fsWith({
        readFile: async (target, encoding) => {
          reads += 1
          if (reads === 2) await realFs.writeFile(file, hand)
          return realFs.readFile(target, encoding)
        },
      })
      const reason = await refusalOf(
        transformSettingsFile(file, (existing) => ({ ...existing, b: 2 }), { fs, requireCanonical: true, backup: false }),
      )
      expect(reason).toBe('hand-formatted')
      expect(await readFile(file, 'utf8')).toBe(hand)
      expect(await readdir(dir)).toEqual(['settings.json'])
    })

    it('lets a missing file through requireCanonical, but not through requireExisting', async () => {
      const dir = await tempDir('cs-writer-')
      const created = path.join(dir, 'created.json')
      await transformSettingsFile(created, () => ({ a: 1 }), { requireCanonical: true })
      expect(await readFile(created, 'utf8')).toBe(CANONICAL)

      const kept = path.join(dir, 'kept.json')
      const reason = await refusalOf(transformSettingsFile(kept, () => ({ a: 1 }), { requireExisting: true }))
      expect(reason).toBe('missing')
      expect(await readdir(dir)).toEqual(['created.json'])
    })

    it('refuses a file deleted after the first read under requireExisting, without creating it', async () => {
      const dir = await tempDir('cs-writer-')
      const file = path.join(dir, 'settings.json')
      await writeFile(file, CANONICAL)
      let reads = 0
      const fs = fsWith({
        readFile: async (target, encoding) => {
          reads += 1
          if (reads === 2) await realFs.unlink(file)
          return realFs.readFile(target, encoding)
        },
      })
      const reason = await refusalOf(
        transformSettingsFile(file, (existing) => ({ ...existing, b: 2 }), { fs, requireExisting: true, backup: false }),
      )
      expect(reason).toBe('missing')
      expect(await readdir(dir)).toEqual([])
    })

    it('marks the existing refusals unreadable, and writes as before without the options', async () => {
      const dir = await tempDir('cs-writer-')
      const broken = path.join(dir, 'broken.json')
      await writeFile(broken, '{ not json')
      expect(await refusalOf(transformSettingsFile(broken, (existing) => existing))).toBe('unreadable')
      const list = path.join(dir, 'list.json')
      await writeFile(list, '[1]')
      expect(await refusalOf(transformSettingsFile(list, (existing) => existing))).toBe('unreadable')

      const hand = path.join(dir, 'hand.json')
      await writeFile(hand, '{ "a": 1 }')
      await transformSettingsFile(hand, (existing) => ({ ...existing, b: 2 }), { backup: false })
      expect(await readFile(hand, 'utf8')).toBe('{\n  "a": 1,\n  "b": 2\n}\n')
    })
  })
})

describe('writeFileAtomic', () => {
  const OLD = '{"old":1}'

  it('retries a rename that Windows refuses for a moment, and asks beforeRename again each time', async () => {
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, OLD)
    let renames = 0
    let checks = 0
    const fs = fsWith({
      rename: (from, to) => {
        renames += 1
        return renames <= 2 ? Promise.reject(codedError(renames === 1 ? 'EPERM' : 'EBUSY')) : realFs.rename(from, to)
      },
    })
    const beforeRename = () => {
      checks += 1
      return Promise.resolve(true)
    }

    expect(await writeFileAtomic(file, '{"new":1}', { fs, beforeRename })).toBe(true)

    expect([renames, checks]).toEqual([3, 3])
    expect(await readFile(file, 'utf8')).toBe('{"new":1}')
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('does not write when beforeRename says no during the retries', async () => {
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, OLD)
    let checks = 0
    const fs = fsWith({ rename: () => Promise.reject(codedError('EACCES')) })
    const beforeRename = () => {
      checks += 1
      return Promise.resolve(checks === 1)
    }

    expect(await writeFileAtomic(file, '{"new":1}', { fs, beforeRename })).toBe(false)

    expect(checks).toBe(2)
    expect(await readFile(file, 'utf8')).toBe(OLD)
    expect(await readdir(dir)).toEqual(['settings.json'])
  })

  it('gives up after its retries, and at once on any other error, leaving no temp file', async () => {
    const dir = await tempDir('cs-writer-')
    const file = path.join(dir, 'settings.json')
    await writeFile(file, OLD)
    for (const [code, tries] of [
      ['EPERM', 6],
      ['EXDEV', 1],
    ] as const) {
      let renames = 0
      const fs = fsWith({
        rename: () => {
          renames += 1
          return Promise.reject(codedError(code))
        },
      })
      await expect(writeFileAtomic(file, '{"new":1}', { fs })).rejects.toThrow(code)
      expect(renames).toBe(tries)
    }
    expect(await readFile(file, 'utf8')).toBe(OLD)
    expect(await readdir(dir)).toEqual(['settings.json'])
  })
})
