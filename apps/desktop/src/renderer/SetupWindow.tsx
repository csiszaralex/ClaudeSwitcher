import { useCallback, useEffect, useState, type JSX } from 'react'
import type { SetupApi } from '../preload/setup-api.js'
import { errorMessage } from '../shared/error-message.js'
import { hotkeyLabel } from '../shared/hotkey-status.js'
import { t } from '../shared/i18n.js'
import {
  PLAN_USAGE_MINUTES,
  SETTINGS,
  SYSTEM_LANGUAGE,
  isInstalledOnly,
  settingLabel,
  type SettingDefinition,
  type SettingKey,
  type SettingValues,
} from '../shared/settings.js'
import {
  integrationActions,
  integrationLabel,
  readCaptured,
  mergeExternal,
  readFolderReply,
  readInstallReply,
  readSaveReply,
  readSetupState,
  readSetupView,
  statusLineView,
  visibleSettings,
} from './setup-view.js'
import type { SetupState } from '../shared/setup-state.js'
import type { SetupTab, SetupView } from '../shared/setup-channels.js'
import { RulesTab, type RulesRequest } from './RulesTab.js'

/** What the user changed in the window, kept apart from the app's values (see `mergeExternal`). */
interface Form {
  values: SettingValues
  dirty: ReadonlySet<SettingKey>
}

function definitionOf(key: SettingKey): SettingDefinition | undefined {
  return SETTINGS.find((setting) => setting.key === key)
}

/**
 * The first-run setup window (`setup.title.first`) and, from the tray, the settings window
 * (`setup.title.all`). Its save button confirms every setting the window shows; closing it with X
 * confirms nothing. The settings window has two tabs: the settings and the rules (`RulesTab`); the
 * first-run page has none. Main tells the tab to open on (`setup:view`, `setup:show-view`) and gets
 * every switch, for the window's width (`main/setup-window.ts` `tabWidth`).
 */
export function SetupWindow({ api }: { api: SetupApi }): JSX.Element {
  const [state, setState] = useState<SetupState | undefined>()
  const [form, setForm] = useState<Form | undefined>()
  // The unconfirmed settings at the first load. A setting confirmed meanwhile (from the tray) stays
  // visible, so no row disappears under the user's cursor.
  const [firstAsk, setFirstAsk] = useState<SettingKey[] | undefined>()
  const [expanded, setExpanded] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [busy, setBusy] = useState<'saving' | 'integration' | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [installMessage, setInstallMessage] = useState<string | undefined>()
  const [folderError, setFolderError] = useState<string | undefined>()
  // Unknown until main answered `view`: a tab reported before would overwrite the view main asked for.
  const [tab, setTab] = useState<SetupTab | undefined>()
  const [rulesRequest, setRulesRequest] = useState<RulesRequest>({ seq: 0 })
  // The rules tab stays mounted once shown, so a switch back keeps its project and its form.
  const [rulesShown, setRulesShown] = useState(false)

  const showView = useCallback((view: SetupView): void => {
    setTab(view.tab)
    if (view.tab !== 'rules') return
    setRulesShown(true)
    setRulesRequest((previous) => ({ seq: previous.seq + 1, ...(view.folder === undefined ? {} : { folder: view.folder }) }))
  }, [])

  useEffect(() => {
    let current = true
    api
      .view()
      .then((raw) => {
        if (current) showView(readSetupView(raw) ?? { tab: 'settings' })
      })
      .catch(() => {
        if (current) setTab('settings')
      })
    const unsubscribe = api.onShowView((raw) => {
      const view = readSetupView(raw)
      if (view !== undefined) showView(view)
    })
    return () => {
      current = false
      unsubscribe()
    }
  }, [api, showView])

  useEffect(() => {
    if (tab === undefined) return
    // The width only; a failure leaves the window as wide as it is.
    api.showTab(tab).catch(() => undefined)
  }, [api, tab])

  const reload = useCallback(async (): Promise<void> => {
    let next: SetupState | undefined
    try {
      next = readSetupState(await api.load())
    } catch (loadError) {
      setError(t('setup.loadFailed', { error: errorMessage(loadError) }))
      return
    }
    if (next === undefined) {
      setError(t('setup.loadMalformed'))
      return
    }
    const loaded = next
    setState(loaded)
    setFirstAsk((previous) => previous ?? loaded.ask)
    setForm((previous) =>
      previous === undefined
        ? { values: loaded.values, dirty: new Set() }
        : { values: mergeExternal(previous.values, previous.dirty, loaded.values), dirty: previous.dirty },
    )
  }, [api])

  useEffect(() => {
    void reload()
    return api.onChanged(() => {
      void reload()
    })
  }, [api, reload])

  // The main process reads the keys while capturing (the Alt+Space family through temporary global
  // shortcuts, see `CAPTURE_SHORTCUTS`) and sends the result here.
  useEffect(
    () =>
      api.onCaptured((payload) => {
        setCapturing(false)
        const accelerator = readCaptured(payload)
        if (accelerator === undefined) return
        setForm((previous) =>
          previous === undefined
            ? previous
            : { values: { ...previous.values, hotkey: accelerator }, dirty: new Set([...previous.dirty, 'hotkey']) },
        )
        setError(undefined)
      }),
    [api],
  )

  if (state === undefined || form === undefined || firstAsk === undefined || tab === undefined) {
    return <main className="setup">{error === undefined ? <p className="muted">{t('setup.loading')}</p> : <p className="setup-error">{error}</p>}</main>
  }

  const showAll = state.showAll || expanded
  const visible = visibleSettings({ ...state, ask: firstAsk }, showAll)
  const hiddenCount = SETTINGS.length - visible.length

  const change = <K extends SettingKey>(key: K, value: SettingValues[K]): void => {
    setForm((previous) => {
      if (previous === undefined) return previous
      return { values: { ...previous.values, [key]: value }, dirty: new Set([...previous.dirty, key]) }
    })
    setError(undefined)
  }

  const setCapture = (active: boolean): void => {
    setCapturing(active)
    api.setCapture(active).catch((captureError: unknown) => {
      setCapturing(false)
      setError(t('setup.captureFailed', { error: errorMessage(captureError) }))
    })
  }

  const save = async (): Promise<void> => {
    setBusy('saving')
    setError(undefined)
    try {
      const reply = readSaveReply(await api.save({ values: form.values, shown: visible }))
      if (reply.ok) {
        window.close()
        return
      }
      setError(reply.reason)
    } catch (saveError) {
      setError(t('setup.saveFailed', { error: errorMessage(saveError) }))
    } finally {
      setBusy(undefined)
    }
  }

  const runIntegration = async (action: 'install' | 'uninstall'): Promise<void> => {
    setBusy('integration')
    setInstallMessage(undefined)
    try {
      const raw = action === 'install' ? await api.installIntegration() : await api.uninstallIntegration()
      setInstallMessage(readInstallReply(raw).message)
    } catch (actionError) {
      const values = { error: errorMessage(actionError) }
      setInstallMessage(action === 'install' ? t('integration.installFailed', values) : t('integration.uninstallFailed', values))
    } finally {
      setBusy(undefined)
    }
    await reload()
  }

  // The statusLine checkbox acts at once, like the integration's buttons: it writes settings.json,
  // it is not a setting the save confirms.
  const toggleStatusLine = async (on: boolean): Promise<void> => {
    setBusy('integration')
    setInstallMessage(undefined)
    try {
      setInstallMessage(readInstallReply(await api.setStatusLine(on)).message)
    } catch (actionError) {
      setInstallMessage(t('statusLine.failed', { error: errorMessage(actionError) }))
    } finally {
      setBusy(undefined)
    }
    await reload()
  }
  const statusLine = statusLineView(state.statusLine, state.integration)

  const openFolder = async (): Promise<void> => {
    setFolderError(undefined)
    try {
      const failure = readFolderReply(await api.openLanguagesFolder())
      if (failure !== undefined) setFolderError(failure)
    } catch (openError) {
      setFolderError(t('setup.language.folderFailed', { error: errorMessage(openError) }))
    }
  }

  const row = (key: SettingKey): JSX.Element | undefined => {
    const setting = definitionOf(key)
    if (setting === undefined) return undefined
    if (setting.kind === 'language') {
      return (
        <div className="setup-row" key={key}>
          <label className="setup-label" htmlFor="setup-language">
            {settingLabel(key)}
          </label>
          <select
            id="setup-language"
            value={form.values.language}
            onChange={(event) => {
              change('language', event.target.value)
            }}
          >
            <option value={SYSTEM_LANGUAGE}>{t('setup.language.system')}</option>
            {state.languages.map((language) => (
              <option key={language.code} value={language.code}>
                {language.name}
              </option>
            ))}
            {form.values.language === SYSTEM_LANGUAGE || state.languages.some((language) => language.code === form.values.language) ? undefined : (
              <option value={form.values.language}>{t('setup.language.missing', { code: form.values.language })}</option>
            )}
          </select>
          <button
            type="button"
            onClick={() => {
              void openFolder()
            }}
          >
            {t('setup.language.openFolder')}
          </button>
          {folderError === undefined ? undefined : <span className="setup-note warning">{folderError}</span>}
        </div>
      )
    }
    if (setting.kind === 'hotkey') {
      const holds = state.hotkey.status === 'registered'
      return (
        <div className="setup-row" key={key}>
          <span className="setup-label">{settingLabel(key)}</span>
          <button
            type="button"
            className={capturing ? 'hotkey-capture capturing' : 'hotkey-capture'}
            onClick={() => {
              if (!capturing) setCapture(true)
            }}
            onBlur={() => {
              if (capturing) setCapture(false)
            }}
          >
            {capturing ? t('setup.capturePrompt') : form.values.hotkey}
          </button>
          {holds ? undefined : <span className="setup-note warning">{hotkeyLabel(state.hotkey)}</span>}
          {/* The hotkey opens the list; the list's own keys are one ? away. The overlay's status bar has no hint for it. */}
          <span className="setup-note">{t('setup.keyHelp')}</span>
        </div>
      )
    }
    if (setting.kind === 'minutes') {
      return (
        <div className="setup-row" key={key}>
          <label className="setup-label" htmlFor="setup-usage-minutes">
            {settingLabel(key)}
          </label>
          <select
            id="setup-usage-minutes"
            value={form.values.planUsageMinutes}
            disabled={!form.values.readPlanUsage}
            onChange={(event) => {
              change('planUsageMinutes', Number(event.target.value))
            }}
          >
            {PLAN_USAGE_MINUTES.map((minutes) => (
              <option key={minutes} value={minutes}>
                {t('setup.everyMinutes', { minutes })}
              </option>
            ))}
          </select>
        </div>
      )
    }
    if (key === 'planUsageMinutes' || key === 'hotkey' || key === 'language') return undefined
    const unavailable = isInstalledOnly(key) && !state.installed
    return (
      <label className="setup-row" key={key}>
        <input
          type="checkbox"
          checked={form.values[key]}
          disabled={unavailable}
          onChange={(event) => {
            change(key, event.target.checked)
          }}
        />
        <span className="setup-label">{settingLabel(key)}</span>
        {unavailable ? <span className="setup-note">{t('setting.installedOnly')}</span> : undefined}
      </label>
    )
  }

  // The first-run page has no tabs: it shows the settings to confirm, nothing else.
  const shownTab: SetupTab = state.showAll ? tab : 'settings'
  const tabButton = (which: SetupTab): JSX.Element => (
    <button
      type="button"
      role="tab"
      aria-selected={shownTab === which}
      className={shownTab === which ? 'setup-tab active' : 'setup-tab'}
      disabled={capturing}
      onClick={() => {
        setTab(which)
        if (which === 'rules') setRulesShown(true)
      }}
    >
      {which === 'rules' ? t('setup.tab.rules') : t('setup.tab.settings')}
    </button>
  )

  // Today's settings page, unchanged: the first-run page, and the settings tab.
  const settingsPage = (
    <>
      <h1>{state.showAll ? t('setup.title.all') : t('setup.title.first')}</h1>
      {state.showAll ? undefined : <p className="setup-intro muted">{t('setup.intro')}</p>}
      <section className="setup-section">{visible.map(row)}</section>
      {hiddenCount > 0 ? (
        <button
          type="button"
          className="setup-link"
          onClick={() => {
            setExpanded(true)
          }}
        >
          {t('setup.showAll')}
        </button>
      ) : undefined}
      <section className="setup-section">
        <h2>{t('setup.integration.heading')}</h2>
        <div className="setup-row">
          <span className="setup-label">{integrationLabel(state.integration, state.integrationAdvice)}</span>
          {integrationActions(state.integration).map((action) => (
            <button
              type="button"
              key={action}
              disabled={busy !== undefined || capturing}
              onClick={() => {
                void runIntegration(action)
              }}
            >
              {action === 'install' ? t('setup.integration.install') : t('setup.integration.uninstall')}
            </button>
          ))}
        </div>
        <label className="setup-row">
          <input
            type="checkbox"
            checked={statusLine.checked}
            disabled={statusLine.disabled || busy !== undefined || capturing}
            onChange={(event) => {
              void toggleStatusLine(event.target.checked)
            }}
          />
          <span className="setup-label">{t('statusLine.label')}</span>
          {statusLine.note === undefined ? undefined : <span className="setup-note warning">{statusLine.note}</span>}
        </label>
        <p className="setup-note">{t('statusLine.hint')}</p>
        {installMessage === undefined ? undefined : <p className="setup-note">{installMessage}</p>}
      </section>
      {error === undefined ? undefined : <p className="setup-error">{error}</p>}
      <footer className="setup-footer">
        <button
          type="button"
          className="primary"
          disabled={busy !== undefined || capturing}
          onClick={() => {
            void save()
          }}
        >
          {t('setup.save')}
        </button>
      </footer>
    </>
  )

  return (
    <main className={shownTab === 'rules' ? 'setup setup-wide' : 'setup'}>
      {state.showAll ? (
        <nav className="setup-tabs" role="tablist">
          {tabButton('settings')}
          {tabButton('rules')}
        </nav>
      ) : undefined}
      {rulesShown && state.showAll ? (
        <div hidden={shownTab !== 'rules'}>
          <RulesTab api={api} request={rulesRequest} active={shownTab === 'rules'} />
        </div>
      ) : undefined}
      {shownTab === 'settings' ? settingsPage : undefined}
    </main>
  )
}
