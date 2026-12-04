import { t } from '../shared/i18n.js'

/**
 * The row's tag of what the app rules allowed for its session since the user's last own prompt to
 * it (`main/allow-count.ts`, `useAutoAccept.ts` `RuleAllows`). Not the auto-accept mode's tag
 * (`auto-accept-hold.ts` `autoTagText`): no mode is on, a rule fired, so the row keeps its colour
 * and the tag its neutral look (`.rule-tag` in `styles.css`). Pure; App draws it.
 */

/** The tag's text, with the count; App draws it only when the count is above 0. */
export function ruleTagText(allowed: number): string {
  return t('appRule.tag', { count: allowed })
}

/** The tag's tooltip, naming the rule of the last allow. */
export function ruleTagTitle(lastRule: string): string {
  return t('appRule.tagTitle', { rule: lastRule })
}
