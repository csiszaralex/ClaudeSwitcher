import { useShownValue } from './useShownValue.js'

/** The line of the IPC reply (`OVERLAY_CHANNELS.integrationNotice`): a non-empty string, else `undefined`. */
function readIntegrationNotice(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw !== '' ? raw : undefined
}

function fetchIntegrationNotice(): Promise<unknown> {
  return window.claudeswitcher.integrationNotice()
}

/**
 * The line about an outdated or missing Claude Code integration, as the main process words it
 * (`overlayIntegrationNotice`), or `undefined`. Read when the page loads and on every `shown`, so it
 * goes once the integration is installed again in the settings window.
 */
export function useIntegrationNotice(): string | undefined {
  return useShownValue(fetchIntegrationNotice, readIntegrationNotice, undefined, 'the integration notice')[0]
}
