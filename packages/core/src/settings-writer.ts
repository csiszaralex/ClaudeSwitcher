import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isRecord } from './guards.js'
import { isCanonicalJson, lineEndOf, settingsText } from './permission-lists.js'

/**
 * The few file operations this module uses. Replaceable for tests: a busy file (EBUSY), a read of
 * a half-truncated file or another process writing meanwhile cannot be produced deterministically
 * on a real file system.
 */
export interface SettingsFs {
  readFile(file: string, encoding: 'utf8'): Promise<string>
  writeFile(file: string, data: string, encoding: 'utf8'): Promise<void>
  rename(from: string, to: string): Promise<void>
  unlink(file: string): Promise<void>
  copyFile(from: string, to: string, mode: number): Promise<void>
}

const nodeFs: SettingsFs = { readFile, writeFile, rename, unlink, copyFile }

export interface SettingsWriteOptions {
  /** The real `node:fs/promises` by default. */
  fs?: SettingsFs
  /**
   * A one-time backup of the existing file before the first write that changes it. On by default;
   * our own config file does not need one.
   */
  backup?: boolean
  /**
   * Write CRLF line ends when every line end of the file as read uses CRLF (`permission-lists.ts`
   * `lineEndOf`), decided again on each read. Off by default: then the file is always written with
   * LF. A new file gets LF either way.
   */
  keepLineEnds?: boolean
  /**
   * Refuse (`SettingsWriteRefused` with `hand-formatted`) when the existing file's text is not in
   * the one text form (`permission-lists.ts` `isCanonicalJson`), so a write would change more than
   * the transform's edit. Checked on the same read the transform gets, again on every retry, so a
   * file reformatted by hand after an earlier read is never rewritten. A missing file passes. Off
   * by default.
   */
  requireCanonical?: boolean
  /**
   * Refuse (`SettingsWriteRefused` with `missing`) instead of creating the file when it does not
   * exist, checked on the same read. Off by default: then a missing file is created as `{}` plus
   * the transform's keys (its directory must exist).
   */
  requireExisting?: boolean
}

/**
 * Why `transformSettingsFile` refused before writing anything, for callers that tell the user:
 * - `unreadable`: the existing file cannot be read, stays empty, does not parse or is not a JSON
 *   object;
 * - `hand-formatted`: `requireCanonical` and the file is not in the one text form;
 * - `missing`: `requireExisting` and the file does not exist.
 * Every other failure (the backup, the write, another writer that kept changing the file) is a
 * plain `Error`.
 */
type SettingsRefusalReason = 'unreadable' | 'hand-formatted' | 'missing'

/** A refusal of `transformSettingsFile` before any write; the message names the file, never its content. */
export class SettingsWriteRefused extends Error {
  constructor(
    readonly reason: SettingsRefusalReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

/** The backup sits beside the target file, with this suffix. */
export const SETTINGS_BACKUP_SUFFIX = '.claudeswitcher-backup'

/** How many times an existing but empty file is re-read before the write is refused. */
const EMPTY_READ_RETRIES = 3
const EMPTY_READ_DELAY_MS = 50
/** How many times the whole read, transform, write cycle is retried when someone else wrote meanwhile. */
const CONFLICT_ATTEMPTS = 3
/**
 * The pauses before each retry of a rename that Windows refused for a moment (`isTransientRenameError`),
 * about 0.6 s in all. Seen in the tests (2026-11-22): a rename onto a file another process had open
 * failed with EPERM once in about 25 runs.
 */
const RENAME_RETRY_DELAYS_MS = [20, 40, 80, 160, 320] as const

/** The Node file system error code (`ENOENT`, `EBUSY`…), if any. */
function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/**
 * True for the errors Windows gives a rename while another process (a virus scanner, the search
 * indexer, Claude Code reading the file) has the target or the temp file open: they pass in a moment.
 */
function isTransientRenameError(error: unknown): boolean {
  const code = errorCode(error)
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
}

/** True when the error means the file does not exist. Every other error is a real error. */
export function isNotFoundError(error: unknown): boolean {
  return errorCode(error) === 'ENOENT'
}

/**
 * True if the path is missing: the file itself (`ENOENT`), or a parent that is a file, not a
 * directory (`ENOTDIR`). For optional files, where both mean "not there".
 */
export function isMissingPathError(error: unknown): boolean {
  const code = errorCode(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * One queue per target file.
 *
 * Without it, two concurrent calls on the same file would leave interleaved, unreadable JSON
 * behind (exactly the disaster this module exists to prevent), and the second read would miss the
 * first write, so one change would be lost even if the file stayed intact.
 *
 * The map holds only as many entries as there are distinct files written through it (the user's
 * settings.json, the desktop app's config file, and the project settings files the rules view
 * edits), so it grows by one entry per file, not per write.
 */
const writeQueues = new Map<string, Promise<unknown>>()

/**
 * An atomic, queued, parse-safe read, transform and write. `transform` gets the object read from
 * the file and returns the one to write. It runs again on a conflict, so it must be pure and
 * repeatable.
 */
export function transformSettingsFile(
  filePath: string,
  transform: (existing: Record<string, unknown>) => Record<string, unknown>,
  options: SettingsWriteOptions = {},
): Promise<void> {
  const key = path.resolve(filePath)
  const previous = writeQueues.get(key) ?? Promise.resolve()
  // The next caller must wait for the file operation to *finish*, not to succeed. That is why the
  // chain goes on after an error.
  const next = previous.then(
    () => writeTransformed(filePath, transform, options),
    () => writeTransformed(filePath, transform, options),
  )
  writeQueues.set(key, next.catch(() => undefined))
  return next
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Atomic write: a uniquely named temporary file, then a rename. The target holds either the old or
 * the new content, never a partial one.
 *
 * `beforeRename` may decide at the last moment before the rename not to write after all: then the
 * temp file is removed, the target is untouched, and the result is `false`. A rename Windows refuses
 * for a moment (`isTransientRenameError`) is retried after the pauses of `RENAME_RETRY_DELAYS_MS`,
 * with `beforeRename` asked again before each try, so a write by someone else during a pause is
 * still noticed.
 */
export async function writeFileAtomic(
  filePath: string,
  data: string,
  options: { fs?: SettingsFs; beforeRename?: () => Promise<boolean> } = {},
): Promise<boolean> {
  const fs = options.fs ?? nodeFs
  // Unique per process AND per call: the pid alone is not enough.
  const temp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`)
  try {
    await fs.writeFile(temp, data, 'utf8')
    for (let attempt = 0; ; attempt++) {
      if (options.beforeRename !== undefined && !(await options.beforeRename())) {
        await fs.unlink(temp).catch(() => undefined)
        return false
      }
      try {
        await fs.rename(temp, filePath)
        return true
      } catch (error) {
        const pause = RENAME_RETRY_DELAYS_MS[attempt]
        if (pause === undefined || !isTransientRenameError(error)) throw error
        await delay(pause)
      }
    }
  } catch (error) {
    // Leave no debris in the target directory. The target file is untouched, which is what matters.
    await fs.unlink(temp).catch(() => undefined)
    throw error
  }
}

/** The raw content, or `undefined` when the file does not exist. */
async function readRaw(fs: SettingsFs, filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (isNotFoundError(error)) return undefined
    throw error
  }
}

interface Snapshot {
  /** The raw content, or `undefined` when the file did not exist. */
  raw: string | undefined
  existing: Record<string, unknown>
}

/**
 * Reads the file, and treats it as empty settings only when it really does not exist (ENOENT).
 *
 * Every other read error (EBUSY, EPERM, EACCES, EMFILE…) throws: they used to become `{}`, and the
 * install overwrote the user's whole settings with only our keys. An existing but empty file is
 * typically the moment between another writer's truncate and write, so it is re-read after short
 * pauses. If it stays empty, the write is refused rather than treated as `{}`.
 */
async function readSnapshot(fs: SettingsFs, filePath: string): Promise<Snapshot> {
  for (let retry = 0; ; retry++) {
    let raw: string
    try {
      raw = await fs.readFile(filePath, 'utf8')
    } catch (error) {
      if (isNotFoundError(error)) return { raw: undefined, existing: {} }
      throw new SettingsWriteRefused(
        'unreadable',
        `Cannot read existing settings at ${filePath} (${errorCode(error) ?? 'unknown error'}); refusing to write`,
        { cause: error },
      )
    }
    if (raw.trim() === '') {
      if (retry < EMPTY_READ_RETRIES) {
        await delay(EMPTY_READ_DELAY_MS)
        continue
      }
      throw new SettingsWriteRefused('unreadable', `Settings at ${filePath} exists but is empty; refusing to write`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (cause) {
      throw new SettingsWriteRefused('unreadable', `Cannot parse existing settings at ${filePath}; refusing to write`, { cause })
    }
    if (!isRecord(parsed)) {
      throw new SettingsWriteRefused('unreadable', `Settings at ${filePath} is not a JSON object; refusing to write`)
    }
    return { raw, existing: parsed }
  }
}

/**
 * A one-time backup. Thanks to `COPYFILE_EXCL` it never overwrites an existing backup, and the
 * existence check cannot race the copy. If the backup cannot be made, nothing is written.
 */
async function ensureBackup(fs: SettingsFs, filePath: string): Promise<void> {
  try {
    await fs.copyFile(filePath, `${filePath}${SETTINGS_BACKUP_SUFFIX}`, constants.COPYFILE_EXCL)
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return
    throw new Error(
      `Cannot back up settings at ${filePath} (${errorCode(error) ?? 'unknown error'}); refusing to write`,
      { cause: error },
    )
  }
}

/**
 * For an existing file that does not parse, is not an object, cannot be read or stays empty, it
 * throws (`SettingsWriteRefused`, `unreadable`), and it does NOT call the transform or write. Better
 * to change nothing than to lose the user's settings. `requireExisting` and `requireCanonical` refuse
 * the same way, on the same read, before the transform. An error the transform throws ends the call
 * as it is, with nothing written.
 *
 * Optimistic concurrency: if the file's content changed between the read and the rename, or the
 * check before the rename cannot read it, the temp file is dropped and the whole cycle is repeated
 * on the fresh content, a bounded number of times.
 * The content is compared, not the mtime and the size: a write that leaves a file of the same size
 * within one mtime tick does not show in those. A lock file would not help, because Claude Code
 * and the editors do not know it. The gap between the last comparison and the rename remains: only
 * a shared lock could close it.
 */
async function writeTransformed(
  filePath: string,
  transform: (existing: Record<string, unknown>) => Record<string, unknown>,
  options: SettingsWriteOptions,
): Promise<void> {
  const fs = options.fs ?? nodeFs
  for (let attempt = 1; attempt <= CONFLICT_ATTEMPTS; attempt++) {
    const snapshot = await readSnapshot(fs, filePath)
    if (snapshot.raw === undefined) {
      if (options.requireExisting === true) {
        throw new SettingsWriteRefused('missing', `Settings at ${filePath} do not exist; refusing to create them`)
      }
    } else if (options.requireCanonical === true && !isCanonicalJson(snapshot.raw)) {
      throw new SettingsWriteRefused(
        'hand-formatted',
        `Settings at ${filePath} are not in the form the app writes; refusing to rewrite them`,
      )
    }
    const lineEnd = options.keepLineEnds === true && snapshot.raw !== undefined ? lineEndOf(snapshot.raw) : 'lf'
    const data = settingsText(transform(snapshot.existing), lineEnd)
    // Unchanged content is not written, so it needs no backup either.
    if (data === snapshot.raw) return
    if (snapshot.raw !== undefined && options.backup !== false) await ensureBackup(fs, filePath)
    const written = await writeFileAtomic(filePath, data, {
      fs,
      // A read error here (another process holding the file for a moment) counts as a change: the
      // next attempt reads again, and `readSnapshot` refuses in its own words if the error lasts.
      beforeRename: () => readRaw(fs, filePath).then((raw) => raw === snapshot.raw, () => false),
    })
    if (written) return
  }
  throw new Error(
    `Settings at ${filePath} kept being changed by another writer; gave up after ${String(CONFLICT_ATTEMPTS)} attempts`,
  )
}
