import type { JSX, RefObject } from 'react'
import { t } from '../shared/i18n.js'
import { keyHelpGroups } from './key-help.js'
import { markerLegend } from './session-marker.js'

/**
 * The key help (`?`, key-help.ts) in place of the list: its title, the legend of the rows'
 * markers (`markerLegend`), then the groups in two columns, each line the keys and what they do. App owns its keys; it scrolls only if it does not fit, with
 * the peek's scroll keys (`scrollRef`).
 */
export function KeyHelp({ scrollRef }: { scrollRef: RefObject<HTMLDivElement | null> }): JSX.Element {
  const title = t('help.title')
  return (
    <section className="key-help" role="dialog" aria-label={title}>
      <header className="key-help-head">{title}</header>
      <div className="key-help-body" ref={scrollRef}>
        <section className="key-help-group">
          <h2 className="key-help-group-title">{t('help.markers')}</h2>
          <dl className="key-help-markers">
            {markerLegend().map((line) => (
              <div key={line.tone} className="key-help-marker">
                <dt className={`marker tone-${line.tone}`}>{line.glyph}</dt>
                <dd>{line.text}</dd>
              </div>
            ))}
          </dl>
        </section>
        <div className="key-help-columns">
          {keyHelpGroups().map((group) => (
            <section key={group.title} className="key-help-group">
              <h2 className="key-help-group-title">{group.title}</h2>
              <dl className="key-help-lines">
                {group.lines.map((line) => (
                  <div key={line.keys + line.text} className="key-help-line">
                    <dt>{line.keys}</dt>
                    <dd>{line.text}</dd>
                  </div>
                ))}
              </dl>
              {group.note !== undefined && <p className="key-help-note">{group.note}</p>}
            </section>
          ))}
        </div>
      </div>
    </section>
  )
}
