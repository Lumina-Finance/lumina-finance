import ImportsPage from './ImportsPage'

/**
 * Renders the migrate page, where a whole history moves over from Firefly III or Actual Budget
 *
 * The migrate page runs the import page's flows under the migrate wording. The two pages have their
 * own addresses and mount apart
 */
export default function MigratePage() {
  return <ImportsPage kind="migrate" />
}
