import { contextBridge, ipcRenderer } from 'electron'
import { SETUP_CHANNELS } from '../shared/setup-channels.js'
import type { SetupApi } from './setup-api.js'

/**
 * The setup window's preload. The request channels (`SETUP_CHANNELS`) belong to the main process's
 * `handleFrom` calls in `index.ts` (the rules tab's in `setup-ipc.ts` `registerRulesIpc`), `changed`, `captured`, `languageChanged` and `showView` to its
 * `webContents.send`. It exposes nothing else: no daemon channel, so the setup
 * page never sees the token, and the rules channels answer only permission lists, never a file's text.
 */
const api: SetupApi = {
  load: () => ipcRenderer.invoke(SETUP_CHANNELS.load),
  save: (request) => ipcRenderer.invoke(SETUP_CHANNELS.save, request),
  installIntegration: () => ipcRenderer.invoke(SETUP_CHANNELS.install),
  uninstallIntegration: () => ipcRenderer.invoke(SETUP_CHANNELS.uninstall),
  setStatusLine: (on) => ipcRenderer.invoke(SETUP_CHANNELS.statusLine, on),
  setCapture: (active) => ipcRenderer.invoke(SETUP_CHANNELS.capture, active),
  onCaptured: (callback) => {
    const listener = (_event: unknown, payload: unknown): void => {
      callback(payload)
    }
    ipcRenderer.on(SETUP_CHANNELS.captured, listener)
    return () => {
      ipcRenderer.removeListener(SETUP_CHANNELS.captured, listener)
    }
  },
  language: () => ipcRenderer.invoke(SETUP_CHANNELS.language),
  onLanguageChanged: (callback) => {
    const listener = (_event: unknown, raw: unknown): void => {
      callback(raw)
    }
    ipcRenderer.on(SETUP_CHANNELS.languageChanged, listener)
    return () => {
      ipcRenderer.removeListener(SETUP_CHANNELS.languageChanged, listener)
    }
  },
  openLanguagesFolder: () => ipcRenderer.invoke(SETUP_CHANNELS.openLanguages),
  rulesFolders: () => ipcRenderer.invoke(SETUP_CHANNELS.rulesFolders),
  pickRulesFolder: () => ipcRenderer.invoke(SETUP_CHANNELS.rulesPickFolder),
  loadRules: (folder) => ipcRenderer.invoke(SETUP_CHANNELS.rulesLoad, folder),
  editRule: (folder, edit) => ipcRenderer.invoke(SETUP_CHANNELS.rulesEdit, folder, edit),
  openRulesFile: (request) => ipcRenderer.invoke(SETUP_CHANNELS.rulesOpenFile, request),
  view: () => ipcRenderer.invoke(SETUP_CHANNELS.view),
  showTab: (tab) => ipcRenderer.invoke(SETUP_CHANNELS.tab, tab),
  onShowView: (callback) => {
    const listener = (_event: unknown, raw: unknown): void => {
      callback(raw)
    }
    ipcRenderer.on(SETUP_CHANNELS.showView, listener)
    return () => {
      ipcRenderer.removeListener(SETUP_CHANNELS.showView, listener)
    }
  },
  onChanged: (callback) => {
    const listener = (): void => {
      callback()
    }
    ipcRenderer.on(SETUP_CHANNELS.changed, listener)
    return () => {
      ipcRenderer.removeListener(SETUP_CHANNELS.changed, listener)
    }
  },
}

contextBridge.exposeInMainWorld('claudeswitcherSetup', api)
