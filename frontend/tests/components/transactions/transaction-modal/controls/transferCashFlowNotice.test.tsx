/**
 * Guards what the transaction form says under a balance adjustment's category. A property or vehicle's
 * adjustment sets its value, so advice to pick a transfer category, one the account refuses, has no place there
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import TransferCashFlowNotice from '@/components/transactions/transaction-modal/controls/TransferCashFlowNotice'

describe('the line under a balance adjustment', () => {
  it('says the change sets the value, in a property or vehicle account', () => {
    const markup = renderToStaticMarkup(<TransferCashFlowNotice show setsValue />)

    expect(markup).toContain('Later values stay the same.')
    expect(markup).not.toContain('transfer category')
  })

  it('points to a transfer category in an account that holds money', () => {
    expect(renderToStaticMarkup(<TransferCashFlowNotice show setsValue={false} />)).toContain(
      'Pick a regular transfer category if money actually moved.',
    )
  })
})
