import type { JSX, RefObject } from 'react'
import { t } from '../shared/i18n.js'
import { keyHelpGroups } from './key-help.js'

/**
 * The key help (`?`, key-help.ts) in place of the list: its title, then the groups in two columns,
 * each line the keys and what they do. App owns its keys; it scrolls only if it does not fit, with
 * the peek's scroll keys (`scrollRef`).
 */
export function KeyHelp({ scrollRef }: { scrollRef: RefObject<HTMLDivElement | null> }): JSX.Element {
  const title = t('help.title')
  return (
    <section className="key-help" role="dialog" aria-label={title}>
      <header className="key-help-head">{title}</header>
      <div className="key-help-body" ref={scrollRef}>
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
    </section>
  )
}
