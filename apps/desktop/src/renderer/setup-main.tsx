import type { JSX } from 'react'
import { createRoot } from 'react-dom/client'
import { t } from '../shared/i18n.js'
import { ErrorBoundary } from './ErrorBoundary.js'
import { loadLanguage, useLanguageChanges } from './language.js'
import { SetupWindow } from './SetupWindow.js'
import './styles.css'

const container = document.getElementById('root')
if (container === null) throw new Error('The #root element is missing from setup.html')

const api = window.claudeswitcherSetup

function setupFailed(message: string): JSX.Element {
  return <div className="empty">{t('setup.crashed', { error: message })}</div>
}

/** The window in the active language: a new language draws it again (`useLanguageChanges`). */
function Root(): JSX.Element {
  const language = useLanguageChanges(api.onLanguageChanged)
  document.title = t('setup.windowTitle')
  return (
    <ErrorBoundary key={language} label="setup" fallback={setupFailed}>
      <SetupWindow api={api} />
    </ErrorBoundary>
  )
}

void loadLanguage(api.language).then(() => {
  createRoot(container).render(<Root />)
})
