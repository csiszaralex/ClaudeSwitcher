import type { PermissionKind } from '@claudeswitcher/core'
import { projectKey } from '@claudeswitcher/core/browser'
import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import type { SetupApi } from '../preload/setup-api.js'
import { errorMessage } from '../shared/error-message.js'
import { t } from '../shared/i18n.js'
import type { RuleEditRequest, RuleFolder, RuleSource, RuleSourceReply } from '../shared/setup-channels.js'
import {
  checkRuleText,
  folderName,
  folderOptions,
  kindLabel,
  kindsFor,
  readOpenRulesFileReply,
  readPickFolderReply,
  readRuleFolders,
  readRulesEditReply,
  readRulesLoadReply,
  refusalText,
  rulesView,
  type RuleRow,
  type RuleTextCheck,
  type RulesView,
  type SourceView,
} from './rules-view.js'

/** A folder main asked the tab to show (`setup:show-view`); `seq` tells two requests for one folder apart. */
export interface RulesRequest {
  folder?: string
  seq: number
}

/** The project as `rules:load` answered it. */
interface Loaded {
  folder: string
  sources: RuleSourceReply[]
}

/** The add form. */
interface Draft {
  text: string
  kind: PermissionKind
  source: RuleSource
}

/** A row being changed in place. */
interface Editing {
  source: RuleSource
  kind: PermissionKind
  rule: string
  text: string
}

/** True when two folders name the same project (core `projectKey`). */
function sameProject(a: string, b: string): boolean {
  const key = projectKey(a)
  return key !== undefined && key === projectKey(b)
}

/** True when the loaded view still lists the row being changed in place (same source, kind and rule). */
function holdsRow(view: RulesView | undefined, editing: Editing): boolean {
  return (
    view?.groups.some(
      (group) =>
        group.kind === editing.kind &&
        group.sections.some((section) => section.rows.some((row) => row.source === editing.source && row.rule === editing.rule)),
    ) ?? false
  )
}

/** The source the add form starts with: the local file if it takes a rule (Claude Code's own "don't ask again" file), else the first that does. */
function defaultSource(sources: readonly SourceView[]): RuleSource | undefined {
  const open = sources.filter((source) => source.canAdd)
  return (open.find((source) => source.source === 'local') ?? open[0])?.source
}

/**
 * The confirmation checkboxes of an app rule (`RuleTextCheck.confirmations`): all must be ticked.
 * `confirmedFor` holds the texts ticked as one key, so a changed rule asks again.
 */
function Confirmations({
  check,
  confirmedFor,
  onChange,
}: {
  check: RuleTextCheck
  confirmedFor: string | undefined
  onChange: (key: string | undefined) => void
}): JSX.Element | null {
  if (check.confirmations.length === 0) return null
  const key = check.confirmations.join('\n')
  return (
    <>
      {check.confirmations.map((text) => (
        <label className="setup-row rules-confirm" key={text}>
          <input
            type="checkbox"
            checked={confirmedFor === key}
            onChange={(event) => {
              onChange(event.target.checked ? key : undefined)
            }}
          />
          <span className="setup-label">{text}</span>
        </label>
      ))}
    </>
  )
}

/** Whether a checked rule can be sent: no problem, and every confirmation ticked. */
function ready(check: RuleTextCheck, confirmedFor: string | undefined): check is RuleTextCheck & { rule: string } {
  return check.rule !== undefined && (check.confirmations.length === 0 || confirmedFor === check.confirmations.join('\n'))
}

/**
 * The settings window's "Szabályok" tab (design §2.6): a project picker, every rule that applies to
 * the project from the four sources (`rules-view.ts` `rulesView`), and the edits through main's
 * rules service. Every edit is read again by main right before the write; the tab reloads after each.
 */
export function RulesTab({ api, request, active }: { api: SetupApi; request: RulesRequest; active: boolean }): JSX.Element {
  const [folders, setFolders] = useState<RuleFolder[] | undefined>()
  const [folder, setFolder] = useState<string | undefined>()
  const [loaded, setLoaded] = useState<Loaded | undefined>()
  const [message, setMessage] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Draft>({ text: '', kind: 'allow', source: 'local' })
  const [draftConfirmed, setDraftConfirmed] = useState<string | undefined>()
  const [editing, setEditing] = useState<Editing | undefined>()
  const [editConfirmed, setEditConfirmed] = useState<string | undefined>()
  // The number of the latest rules load: a slower reply of an earlier one (another folder, or the
  // same folder asked again) is dropped.
  const latestLoad = useRef(0)
  // Whether the latest rules load has no reply yet: the window's focus does not start a second one.
  const loadPending = useRef(false)
  // The same for the candidate folder list.
  const latestFolders = useRef(0)
  const foldersPending = useRef(false)
  // The `seq` of the last folder request taken.
  const handledRequest = useRef<number | undefined>(undefined)
  // The folder shown now, for an edit's reload: main can switch the folder (`request.folder`) while
  // an edit is under way, and the reload must not bring the edited project back.
  const shownFolder = useRef(folder)
  shownFolder.current = folder

  const load = useCallback(
    async (target: string): Promise<void> => {
      latestLoad.current += 1
      const mine = latestLoad.current
      loadPending.current = true
      let reply
      try {
        reply = readRulesLoadReply(await api.loadRules(target))
      } catch (loadError) {
        if (latestLoad.current === mine) {
          loadPending.current = false
          setMessage(t('rules.loadFailed', { error: errorMessage(loadError) }))
        }
        return
      }
      if (latestLoad.current !== mine) return
      loadPending.current = false
      if (reply === undefined) {
        setMessage(t('setup.malformedReply'))
        return
      }
      if (!reply.ok) {
        setLoaded(undefined)
        setMessage(refusalText(reply, ''))
        return
      }
      setLoaded({ folder: reply.folder, sources: reply.sources })
    },
    [api],
  )

  // The candidate folders: a reply of an earlier request is dropped. A failed or malformed reply
  // keeps the list shown (empty before the first one).
  const loadFolders = useCallback(async (): Promise<void> => {
    latestFolders.current += 1
    const mine = latestFolders.current
    foldersPending.current = true
    let read
    try {
      read = readRuleFolders(await api.rulesFolders())
    } catch (foldersError) {
      if (latestFolders.current === mine) {
        foldersPending.current = false
        setMessage(t('rules.loadFailed', { error: errorMessage(foldersError) }))
        setFolders((previous) => previous ?? [])
      }
      return
    }
    if (latestFolders.current !== mine) return
    foldersPending.current = false
    if (read === undefined) setMessage(t('setup.malformedReply'))
    setFolders((previous) => read ?? previous ?? [])
  }, [api])

  // The candidate folders at the start; then the folder main asked for, else the first candidate.
  useEffect(() => {
    void loadFolders()
  }, [loadFolders])

  // Reads the folders and the project's rules again, unless a rules load or an edit is under way;
  // the rules also not while a rule is being changed in place.
  const refresh = useCallback((): void => {
    if (!foldersPending.current) void loadFolders()
    if (folder !== undefined && !loadPending.current && !busy && editing === undefined) void load(folder)
  }, [busy, editing, folder, load, loadFolders])

  // A hand edit of a settings file, or a session in another folder, shows when the window gets the
  // focus while this tab shows, and when the tab is switched to.
  const wasActive = useRef(active)
  useEffect(() => {
    if (active && !wasActive.current) refresh()
    wasActive.current = active
  }, [active, refresh])

  useEffect(() => {
    if (!active) return
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
    }
  }, [active, refresh])

  useEffect(() => {
    if (folders === undefined) return
    const asked = request.folder
    // Each request is taken once (`seq`, also for the same folder again): a folder added to the
    // list later, by "Mappa választása…", must not bring the requested one back.
    if (asked !== undefined && handledRequest.current !== request.seq) {
      handledRequest.current = request.seq
      setFolder(folders.find((item) => sameProject(item.folder, asked))?.folder ?? asked)
      return
    }
    setFolder((previous) => previous ?? folders[0]?.folder)
  }, [folders, request.folder, request.seq])

  useEffect(() => {
    setLoaded(undefined)
    setEditing(undefined)
    setMessage(undefined)
    if (folder !== undefined) void load(folder)
  }, [folder, load])

  const view = loaded === undefined ? undefined : rulesView(loaded)
  // A row that is gone from the loaded view (a refused change whose reload no longer holds it) has no
  // editor to close, and an `editing` left set would keep `refresh` from reloading the rules for good.
  const editingGone = editing !== undefined && !holdsRow(view, editing)
  useEffect(() => {
    if (editingGone) setEditing(undefined)
  }, [editingGone])
  const addable = view?.sources.filter((source) => source.canAdd) ?? []
  const draftSource = addable.some((source) => source.source === draft.source) ? draft.source : view === undefined ? undefined : defaultSource(view.sources)
  const draftKind = draftSource === 'app' ? 'allow' : draft.kind
  const draftCheck = view === undefined || draftSource === undefined ? undefined : checkRuleText(draft.text, draftSource, view.folder)

  const edit = async (request: RuleEditRequest): Promise<boolean> => {
    if (view === undefined) return false
    setBusy(true)
    setMessage(undefined)
    let ok = false
    try {
      const reply = readRulesEditReply(await api.editRule(view.folder, request))
      if (reply === undefined) setMessage(t('setup.malformedReply'))
      else if (reply.ok) ok = true
      else setMessage(refusalText(reply, request.next ?? request.rule))
    } catch (editError) {
      setMessage(t('rules.editFailed', { error: errorMessage(editError) }))
    }
    // Every reply reloads: after a refusal such as "changed meanwhile" the tab shows the files as they are now.
    const shown = shownFolder.current
    if (shown !== undefined) await load(shown)
    setBusy(false)
    return ok
  }

  // Closes the in-place editor without a change sent: the focus reloads were suppressed while it
  // was open, so the rules are read again here. Not while an edit is under way: its reply reloads.
  const closeEditor = (): void => {
    setEditing(undefined)
    if (folder !== undefined && !busy) void load(folder)
  }

  const pick = async (): Promise<void> => {
    setMessage(undefined)
    try {
      const reply = readPickFolderReply(await api.pickRulesFolder())
      if (reply === undefined) {
        setMessage(t('setup.malformedReply'))
        return
      }
      if (!reply.ok) {
        if (reply.code === 'folder-invalid') setMessage(t('rules.folderInvalid'))
        return
      }
      const picked = reply.folder
      setFolders((previous) => (previous?.some((item) => sameProject(item.folder, picked.folder)) === true ? previous : [...(previous ?? []), picked]))
      setFolder(picked.folder)
    } catch (pickError) {
      setMessage(t('rules.loadFailed', { error: errorMessage(pickError) }))
    }
  }

  const open = async (source: SourceView): Promise<void> => {
    if (view === undefined || source.source === 'app') return
    setMessage(undefined)
    try {
      const reply = readOpenRulesFileReply(await api.openRulesFile({ folder: view.folder, source: source.source }))
      if (reply === undefined) setMessage(t('setup.malformedReply'))
      else if (!reply.ok) setMessage(refusalText(reply, ''))
    } catch (openError) {
      setMessage(t('rules.openFailed', { error: errorMessage(openError) }))
    }
  }

  const options = folderOptions(folders ?? [])
  if (folder !== undefined && !options.some((option) => option.folder === folder)) {
    options.push({ folder, label: folderName(folder) })
  }

  const picker = (
    <div className="setup-row">
      <label className="setup-label" htmlFor="rules-project">
        {t('rules.project')}
      </label>
      {options.length > 0 ? (
        <select
          id="rules-project"
          value={folder ?? ''}
          title={folder}
          // Not while an edit is under way: its reply reloads the project it started on, which would
          // leave the picker and the list on different projects.
          disabled={busy}
          onChange={(event) => {
            setFolder(event.target.value)
          }}
        >
          {options.map((option) => (
            <option key={option.folder} value={option.folder} title={option.folder}>
              {option.label}
            </option>
          ))}
        </select>
      ) : undefined}
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          void pick()
        }}
      >
        {t('rules.pickFolder')}
      </button>
      {folders !== undefined && options.length === 0 ? <p className="setup-note">{t('rules.noProject')}</p> : undefined}
    </div>
  )

  const sourceRow = (source: SourceView): JSX.Element => (
    <div className="rules-source" key={source.source}>
      <div className="setup-row">
        <span className="setup-label">{source.label}</span>
        {source.canOpen ? (
          <button
            type="button"
            onClick={() => {
              void open(source)
            }}
          >
            {t('rules.open')}
          </button>
        ) : undefined}
        {source.note === undefined ? undefined : (
          <p className={source.state === 'ok' || source.state === 'missing' ? 'setup-note' : 'setup-note warning'}>{source.note}</p>
        )}
        {source.additionalDirectories.length > 0 ? (
          <p className="setup-note">{t('rules.additionalDirectories', { directories: source.additionalDirectories.join(', ') })}</p>
        ) : undefined}
        {source.defaultMode === undefined ? undefined : <p className="setup-note">{t('rules.defaultMode', { mode: source.defaultMode })}</p>}
      </div>
    </div>
  )

  const rowView = (row: RuleRow, index: number): JSX.Element => {
    const key = `${row.source}:${row.kind}:${String(index)}`
    if (editing !== undefined && editing.source === row.source && editing.kind === row.kind && editing.rule === row.rule && view !== undefined) {
      const check = checkRuleText(editing.text, row.source, view.folder)
      const canSave = ready(check, editConfirmed) && !busy
      return (
        <li className="rules-rule" key={key}>
          <form
            className="setup-row"
            onSubmit={(event) => {
              event.preventDefault()
              if (!canSave) return
              if (check.rule === row.rule) {
                closeEditor()
                return
              }
              void edit({ source: row.source, kind: row.kind, op: 'replace', rule: row.rule, next: check.rule }).then((ok) => {
                if (ok) setEditing(undefined)
              })
            }}
          >
            <input
              className="rules-text"
              aria-label={t('rules.change')}
              autoFocus
              spellCheck={false}
              value={editing.text}
              onChange={(event) => {
                setEditing({ ...editing, text: event.target.value })
              }}
            />
            <button type="submit" disabled={!canSave}>
              {t('rules.save')}
            </button>
            <button
              type="button"
              onClick={closeEditor}
            >
              {t('rules.cancel')}
            </button>
            {check.problem === undefined ? undefined : <p className="setup-note warning">{check.problem}</p>}
          </form>
          <Confirmations check={check} confirmedFor={editConfirmed} onChange={setEditConfirmed} />
        </li>
      )
    }
    return (
      <li className="rules-rule" key={key}>
        <div className="setup-row">
          <code className="setup-label rules-text">{row.rule}</code>
          {row.editable ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditConfirmed(undefined)
                  setEditing({ source: row.source, kind: row.kind, rule: row.rule, text: row.rule })
                }}
              >
                {t('rules.change')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void edit({ source: row.source, kind: row.kind, op: 'remove', rule: row.rule })
                }}
              >
                {t('rules.remove')}
              </button>
            </>
          ) : undefined}
          {row.notes.map((note) => (
            <div className={`setup-note rules-shadow ${note.tone}`} key={note.text}>
              {note.text}
              {note.offer?.kind === 'add' || note.offer?.kind === 'confirm' ? (
                <button
                  type="button"
                  className="rules-offer"
                  disabled={busy}
                  onClick={() => {
                    if (note.offer?.kind === 'add') {
                      void edit({ source: 'app', kind: 'allow', op: 'add', rule: row.rule })
                      return
                    }
                    // A rule that needs a confirmation goes through the add form, which asks it.
                    setDraft({ text: row.rule, kind: 'allow', source: 'app' })
                    setDraftConfirmed(undefined)
                  }}
                >
                  {t('rules.offer')}
                </button>
              ) : undefined}
              {note.offer?.kind === 'exists' ? <span className="rules-offer-note"> {t('rules.offer.exists')}</span> : undefined}
              {note.offer?.kind === 'refused' ? <span className="rules-offer-note"> {note.offer.reason}</span> : undefined}
            </div>
          ))}
        </div>
      </li>
    )
  }

  const addForm =
    view === undefined ? undefined : (
      <section className="setup-section">
        <h2>{t('rules.add.heading')}</h2>
        {draftSource === undefined || draftCheck === undefined ? (
          <p className="setup-note">{t('rules.add.none')}</p>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (!ready(draftCheck, draftConfirmed) || busy) return
              void edit({ source: draftSource, kind: draftKind, op: 'add', rule: draftCheck.rule }).then((ok) => {
                if (ok) {
                  setDraft((previous) => ({ ...previous, text: '' }))
                  setDraftConfirmed(undefined)
                }
              })
            }}
          >
            <div className="setup-row">
              <input
                className="rules-text"
                aria-label={t('rules.add.heading')}
                placeholder={t('rules.add.placeholder')}
                spellCheck={false}
                value={draft.text}
                onChange={(event) => {
                  setDraft({ ...draft, text: event.target.value })
                }}
              />
              <select
                aria-label={t('rules.add.kind')}
                value={draftKind}
                disabled={draftSource === 'app'}
                onChange={(event) => {
                  const kind = kindsFor(draftSource).find((item) => item === event.target.value)
                  if (kind !== undefined) setDraft({ ...draft, kind })
                }}
              >
                {kindsFor(draftSource).map((kind) => (
                  <option key={kind} value={kind}>
                    {kindLabel(kind)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('rules.add.source')}
                value={draftSource}
                onChange={(event) => {
                  const source = addable.find((item) => item.source === event.target.value)
                  if (source !== undefined) setDraft({ ...draft, source: source.source })
                }}
              >
                {addable.map((source) => (
                  <option key={source.source} value={source.source}>
                    {source.label}
                  </option>
                ))}
              </select>
              <button type="submit" disabled={!ready(draftCheck, draftConfirmed) || busy}>
                {t('rules.add.submit')}
              </button>
              {draftCheck.problem === undefined ? undefined : <p className="setup-note warning">{draftCheck.problem}</p>}
            </div>
            <Confirmations check={draftCheck} confirmedFor={draftConfirmed} onChange={setDraftConfirmed} />
          </form>
        )}
      </section>
    )

  return (
    <div className="rules">
      <section className="setup-section">{picker}</section>
      {message === undefined ? undefined : <p className="setup-error">{message}</p>}
      {folder !== undefined && view === undefined && message === undefined ? <p className="muted">{t('setup.loading')}</p> : undefined}
      {view === undefined ? undefined : (
        <>
          <section className="setup-section">
            <h2>{t('rules.sources')}</h2>
            {view.sources.map(sourceRow)}
          </section>
          {view.groups.map((group) => (
            <section className="setup-section" key={group.kind}>
              <h2>{group.label}</h2>
              {group.sections.length === 0 ? <p className="setup-note">{t('rules.kindEmpty')}</p> : undefined}
              {group.sections.map((section) => (
                <div className="rules-group" key={section.source}>
                  <h3>{section.label}</h3>
                  <ul className="rules-list">{section.rows.map(rowView)}</ul>
                </div>
              ))}
            </section>
          ))}
          {addForm}
        </>
      )}
    </div>
  )
}
