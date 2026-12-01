import type { JSX } from 'react'
import { t } from '../shared/i18n.js'
import type { RequestSource } from '../shared/request-source.js'
import type { AgentLabel } from './agent-label.js'

/**
 * The source label (shared/request-source.ts `requestSource`), emphasised when it stands out, and
 * after it, when the transcript gave one, the model and the effort of the session's main agent
 * (agent-label.ts `agentLabel`), never emphasised. The decision panel and the status bar both show
 * it, so the two look the same.
 */
export function SourceLabel({ source, agent }: { source: RequestSource; agent?: AgentLabel | undefined }): JSX.Element {
  return (
    <span className="source">
      <span className={source.standsOut ? 'source-label stands-out' : 'source-label'} title={source.title}>
        {source.label}
      </span>
      {agent !== undefined && (
        <span className="source-agent" title={agent.title}>
          {t('source.agent', { agent: agent.text })}
        </span>
      )}
    </span>
  )
}
