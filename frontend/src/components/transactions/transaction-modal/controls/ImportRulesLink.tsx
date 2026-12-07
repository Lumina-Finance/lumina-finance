import { IMPORT_RULES_SETTINGS_PATH } from '@/components/transactions/transaction-modal/constants'

/**
 * A link to Import rules in Settings, in the app's inline link style. It opens a new tab, since the
 * form keeps what the person has entered only until it is added
 *
 * The inline link style pads each side by the focus ring's offset. The link starts its own line
 * under the fields, so a matching negative start margin lines its text up with the field's edge and
 * the notes above it. The ring is drawn inside that padding, so it still shows in full
 */
export default function ImportRulesLink() {
  return (
    <a
      href={IMPORT_RULES_SETTINGS_PATH}
      target="_blank"
      rel="noopener noreferrer"
      className="app-inline-link -ms-(--app-focus-offset) font-medium whitespace-nowrap underline underline-offset-2 transition-control"
      style={{ color: 'var(--app-accent)' }}
    >
      Open import rules<span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}
