/**
 * Guards that a dialogue field's label row draws its field once below the label and keeps one copy of its
 * problem, tied to the field by its id. Where the problem goes depends on measured widths, so the browser
 * test for long field errors covers that
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CreateModalFieldLabelRow from '@/components/create-modal/FieldLabelRow'

describe('create-modal field label row', () => {
  const draw = (error?: string) =>
    renderToStaticMarkup(
      <CreateModalFieldLabelRow label="Account" htmlFor="account" error={error} errorId="account-error">
        <input id="account" aria-describedby="account-error" />
      </CreateModalFieldLabelRow>,
    )

  it('draws the field once, after its label', () => {
    const markup = draw()

    expect(markup.match(/<input/g)).toHaveLength(1)
    expect(markup.indexOf('</label>')).toBeLessThan(markup.indexOf('<input'))
  })

  it('draws one copy of the problem, under the id the field points to', () => {
    const markup = draw('A long problem')

    expect(markup.match(/A long problem/g)).toHaveLength(1)
    expect(markup.match(/ id="account-error"/g)).toHaveLength(1)
  })

  it("draws a date's problem after its field, even a short one", () => {
    const markup = renderToStaticMarkup(
      <CreateModalFieldLabelRow label="Date" error="Required" errorUnderField>
        <input />
      </CreateModalFieldLabelRow>,
    )

    expect(markup.match(/Required/g)).toHaveLength(1)
    expect(markup.indexOf('<input')).toBeLessThan(markup.indexOf('Required'))
  })
})
