import ImportsPage from './ImportsPage'

/**
 * Renders the migrate page, where a whole history moves over from Firefly III or Actual Budget
 *
 * It is the import page's flows under the migrate wording, kept a page of its own so the two have
 * their own addresses and mount apart
 */
export default function MigratePage() {
  return <ImportsPage kind="migrate" />
}
