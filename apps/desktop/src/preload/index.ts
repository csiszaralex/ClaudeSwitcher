import { contextBridge, ipcRenderer } from 'electron'
import { OVERLAY_CHANNELS, type AllowWithAppRulePayload } from '../shared/overlay-channels.js'
import type { ClaudeSwitcherApi } from './api.js'

/**
 * Listens to a push of the main process on `channel`, handing the callback only the payload (never
 * the `IpcRendererEvent`, through which `ipcRenderer` would be reachable). Returns the function that
 * stops listening.
 */
function onPush(channel: string, callback: (raw: unknown) => void): () => void {
  const listener = (_event: unknown, raw: unknown): void => {
    callback(raw)
  }
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

/**
 * The implementation of `ClaudeSwitcherApi`. The request channels belong to the handlers the main
 * process registers on `ipcMain` (main `ipc-handle.ts` `createHandleFrom`), `overlay:shown` to the
 * main process's `webContents.send` call (main `overlay-window.ts` `createOverlay`), and the
 * daemon state, the excluded and the auto-accept pushes to its `send` (main `index.ts`,
 * `state-relay.ts`).
 */
const api: ClaudeSwitcherApi = {
  state: () => ipcRenderer.invoke(OVERLAY_CHANNELS.state),
  onStateChanged: (callback) => onPush(OVERLAY_CHANNELS.stateChanged, callback),
  onStateTick: (callback) => onPush(OVERLAY_CHANNELS.stateTick, callback),
  onDaemonConnection: (callback) => onPush(OVERLAY_CHANNELS.daemonConnection, callback),
  finishesSeen: () => ipcRenderer.invoke(OVERLAY_CHANNELS.finishesSeen),
  clearFinish: (sessionId) => ipcRenderer.invoke(OVERLAY_CHANNELS.clearFinish, sessionId),
  seeFinish: (sessionId) => ipcRenderer.invoke(OVERLAY_CHANNELS.seeFinish, sessionId),
  excludedSessions: () => ipcRenderer.invoke(OVERLAY_CHANNELS.excludedSessions),
  setExcluded: (sessionId, excluded) => ipcRenderer.invoke(OVERLAY_CHANNELS.setExcluded, sessionId, excluded),
  setExcludedUntil: (sessionId, until) => ipcRenderer.invoke(OVERLAY_CHANNELS.setExcludedUntil, sessionId, until),
  clearDue: (sessionId) => ipcRenderer.invoke(OVERLAY_CHANNELS.clearDue, sessionId),
  setTodo: (sessionId, state) => ipcRenderer.invoke(OVERLAY_CHANNELS.setTodo, sessionId, state),
  setMuted: (sessionId, muted) => ipcRenderer.invoke(OVERLAY_CHANNELS.setMuted, sessionId, muted),
  onExcludedChanged: (callback) => onPush(OVERLAY_CHANNELS.excludedChanged, callback),
  autoAccept: () => ipcRenderer.invoke(OVERLAY_CHANNELS.autoAccept),
  setAutoAccept: (sessionId, on) => ipcRenderer.invoke(OVERLAY_CHANNELS.setAutoAccept, sessionId, on),
  onAutoAcceptChanged: (callback) => onPush(OVERLAY_CHANNELS.autoAcceptChanged, callback),
  focusSession: (sessionId) => ipcRenderer.invoke(OVERLAY_CHANNELS.focusSession, sessionId),
  openSettings: () => ipcRenderer.invoke(OVERLAY_CHANNELS.openSettings),
  openRules: (sessionId) => ipcRenderer.invoke(OVERLAY_CHANNELS.openRules, sessionId),
  conversation: (sessionId) => ipcRenderer.invoke(OVERLAY_CHANNELS.conversation, sessionId),
  taskOutput: (sessionId, taskId) => ipcRenderer.invoke(OVERLAY_CHANNELS.taskOutput, sessionId, taskId),
  stopTask: (sessionId, taskId) => ipcRenderer.invoke(OVERLAY_CHANNELS.stopTask, sessionId, taskId),
  hide: () => ipcRenderer.invoke(OVERLAY_CHANNELS.hide),
  decide: (id, decision) => ipcRenderer.invoke(OVERLAY_CHANNELS.decide, id, decision),
  openLink: (requestId) => ipcRenderer.invoke(OVERLAY_CHANNELS.openLink, requestId),
  allowWithAppRule: (requestId, rules) => {
    const payload: AllowWithAppRulePayload = { requestId, rules }
    return ipcRenderer.invoke(OVERLAY_CHANNELS.allowWithAppRule, payload)
  },
  settings: () => ipcRenderer.invoke(OVERLAY_CHANNELS.settings),
  integrationNotice: () => ipcRenderer.invoke(OVERLAY_CHANNELS.integrationNotice),
  appVersion: () => ipcRenderer.invoke(OVERLAY_CHANNELS.appVersion),
  language: () => ipcRenderer.invoke(OVERLAY_CHANNELS.language),
  onLanguageChanged: (callback) => onPush(OVERLAY_CHANNELS.languageChanged, callback),
  onShown: (callback) => {
    const listener = (_event: unknown, preferred: unknown): void => {
      callback(typeof preferred === 'string' ? preferred : undefined)
    }
    ipcRenderer.on(OVERLAY_CHANNELS.shown, listener)
    return () => {
      ipcRenderer.removeListener(OVERLAY_CHANNELS.shown, listener)
    }
  },
}

contextBridge.exposeInMainWorld('claudeswitcher', api)
