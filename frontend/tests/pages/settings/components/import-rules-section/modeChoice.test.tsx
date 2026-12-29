/**
 * Covers the choice of when import rules apply and the switch beneath it for setting categories in either
 * direction, in the Import rules section of Settings
 *
 * These tests catch a choice missing or out of order, its label changed, a choice without a hint, the
 * group left without its visible heading, a choice marked chosen when it isn't the saved one, or a switch
 * without its name, showing the opposite of what is saved or left open to someone who may only read
 * their data. They read the markup by role and accessible name, so the tags that draw it can change. The
 * hints' wording is the product copy's to change, so it isn't pinned
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ImportRulesMode, User } from '@/api/auth/types'
import { userKeys } from '@/api/cache/queryKeys'
import type { ReadOnlyNotice } from '@/api/user/types'
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext'
import { ToastContext, type ToastValue } from '@/contexts/ToastContext'
import { ImportRulesModeChoice } from '@/pages/settings/components/import-rules-section/ModeChoice'
import { READ_ONLY_NOTICE } from '@tests/hooks/readOnlyFixtures'

const TOAST: ToastValue = { showToast: vi.fn(), dismissToast: vi.fn() }

function render(mode: ImportRulesMode, eitherDirection = true, notice: ReadOnlyNotice | null = null): string {
  const client = new QueryClient()
  client.setQueryData(userKeys.profile(), { read_only: notice })
  const user: User = {
    id: 'user-1',
    email: 'user-1@example.com',
    first_name: 'Ada',
    last_name: null,
    tz: 'America/Toronto',
    base_currency: 'CAD',
    date_format: 'month-day-year',
    import_rules_mode: mode,
    import_rules_either_direction: eitherDirection,
    bank_sync_time: '18:00:00',
    created_at: '2026-09-01T12:00:00Z',
    second_factor_reenrollment_required: false,
    deletion_due_at: null,
  }
  const auth = { user, accessToken: 'token', loading: false, setUser: vi.fn() } as unknown as AuthContextValue
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastContext.Provider value={TOAST}>
        <AuthContext.Provider value={auth}>
          <ImportRulesModeChoice />
        </AuthContext.Provider>
      </ToastContext.Provider>
    </QueryClientProvider>,
  )
}

type Node = { attrs: Record<string, string>; text: string }

// The text of some markup as read aloud, with the apostrophes static rendering escapes put back
const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('&#x27;', "'")
    .replace(/\s+/g, ' ')
    .trim()

// Every element with its attributes and text, whichever tags and attribute order draw it
function elements(markup: string): Node[] {
  const found: Node[] = []
  for (const open of markup.matchAll(/<([a-z0-9]+)((?:\s[^>]*)?)>/g)) {
    const attrs = Object.fromEntries([...open[2].matchAll(/([\w-]+)="([^"]*)"/g)].map((pair) => [pair[1], pair[2]]))
    const start = open.index + open[0].length
    // The content runs to the element's own closing tag, counting nested tags of the same name
    let depth = 1
    let end = markup.length
    for (const next of markup.slice(start).matchAll(new RegExp(`<(/?)${open[1]}(?:\\s[^>]*)?>`, 'g'))) {
      depth += next[1] ? -1 : 1
      if (depth === 0) {
        end = start + next.index
        break
      }
    }
    found.push({ attrs, text: textOf(markup.slice(start, end)) })
  }
  return found
}

const withRole = (markup: string, role: string) => elements(markup).filter((node) => node.attrs.role === role)

// The radios in order, each with whether it is chosen and its accessible name
const radios = (markup: string) =>
  withRole(markup, 'radio').map((radio) => ({ checked: radio.attrs['aria-checked'] === 'true', name: radio.text }))

describe('the choice of when import rules apply', () => {
  it('offers the three choices in order, each with a hint after its label', () => {
    const names = radios(render('automatic')).map((radio) => radio.name)

    expect(names).toHaveLength(3)
    const labels = ['Apply rules myself', 'Apply rules automatically', 'Apply rules and skip review']
    labels.forEach((label, place) => {
      expect(names[place].startsWith(label)).toBe(true)
      expect(names[place].slice(label.length).trim()).not.toBe('')
    })
  })

  it('is headed by a visible heading that names the group of choices', () => {
    const markup = render('automatic')
    const [group] = withRole(markup, 'radiogroup')
    const heading = elements(markup).find((node) => node.attrs.id === group?.attrs['aria-labelledby'])

    expect(group).toBeDefined()
    expect(heading?.text).toBe('When rules apply')
  })

  it.each([
    ['manual', [true, false, false]],
    ['automatic', [false, true, false]],
    ['skip_review', [false, false, true]],
  ] as const)('marks only the saved choice, %s', (mode, checked) => {
    expect(radios(render(mode)).map((radio) => radio.checked)).toEqual(checked)
  })
})

// The opening tag of every switch drawn
const switches = (markup: string) => [...markup.matchAll(/<input[^>]*role="switch"[^>]*>/g)].map((match) => match[0])

describe('the switch for setting categories in either direction', () => {
  it('is held back with its reason, and stays focusable, for someone who may only read their data', () => {
    const markup = render('automatic', true, READ_ONLY_NOTICE)
    const [input] = switches(markup)
    const reasonId = input.match(/aria-describedby="([^"]*)"/)?.[1]

    expect(input).toContain('aria-disabled="true"')
    expect(input).not.toMatch(/\sdisabled=""/)
    expect(elements(markup).find((node) => node.attrs.id === reasonId)?.text).toContain('Your data is read-only')
    expect(switches(render('automatic'))[0]).not.toContain('aria-disabled')
  })

  it.each([true, false])('shows the saved choice, %s, under a label that starts with its name', (saved) => {
    const markup = render('automatic', saved)
    const [input, ...others] = switches(markup)
    const id = input?.match(/\bid="([^"]*)"/)?.[1]
    const label = elements(markup).find((node) => node.attrs.for === id)

    expect(others).toEqual([])
    expect(/\schecked=""/.test(input)).toBe(saved)
    expect(label?.text).toMatch(/^Set categories in either direction\b/)
  })
})
