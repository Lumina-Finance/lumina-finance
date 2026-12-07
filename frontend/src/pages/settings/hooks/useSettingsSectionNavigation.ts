import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { buildImportOriginState } from '@/utils/importOrigin'
import { SETTINGS_SECTIONS, type SettingsSection, type SettingsSectionId } from '@/pages/settings/settingsNavigation'

const DEFAULT_SECTION: SettingsSectionId = 'profile'

// Below this width the sidebar gives way to a list of sections that opens one section at a time
const COMPACT_SETTINGS_QUERY = '(max-width: 1199.98px)'

// A section opened from a link stays held at the top while the sections above it load, until the page
// has stayed the same size for this long, and for no longer than the limit
const HOLD_LINKED_SECTION_QUIET_MS = 3000
const HOLD_LINKED_SECTION_LIMIT_MS = 15000
const READER_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

/**
 * The section a return from a sign-in provider finishes its action in, since the callback page sends
 * the reader back to Settings with no section named
 */
function pickReturnSection(state: unknown): SettingsSectionId | null {
  if (state === null || typeof state !== 'object') return null
  if ('resumeDeleteProfile' in state || 'resumeExportBeforeDeleting' in state) return 'delete-profile'
  const securityKeys = [
    'linkedProvider',
    'setPassword',
    'resumeLink',
    'resumeUnlink',
    'resumeEndOtherSessions',
    'resumeChangeEmail',
  ]
  return securityKeys.some((key) => key in state) ? 'security' : null
}

/**
 * How far down the page an element starts, leaving out the few pixels its group still has to rise as it fades in
 */
function measureDepthInPage(element: HTMLElement): number {
  let depth = 0
  for (let node: Element | null = element; node instanceof HTMLElement; node = node.offsetParent)
    depth += node.offsetTop
  return depth
}

/**
 * Owns which settings section shows. The address's hash names the section, such as
 * `/settings#security`, so links from elsewhere in the app open their section and Back returns to
 * the one shown before
 *
 * On a wide screen the page always shows a section, Profile when none is named. On a narrower one,
 * Settings with no section named shows the list of sections, and each section opens on its own with
 * a way back to that list, as a phone's own settings do
 *
 * A window narrowed while a group shows keeps the whole group until the reader goes elsewhere, and one
 * widened keeps the section it had open, so a dialogue or an unsaved edit outlives a turned tablet
 *
 * @param shownSections - The sections the page shows. A link to one that joins only once a read
 * answers, such as Bank connections, opens it when it joins
 */
export function useSettingsSectionNavigation(shownSections: readonly SettingsSection[]) {
  const navigate = useNavigate()
  const location = useLocation()
  const isCompact = useMediaQuery(COMPACT_SETTINGS_QUERY)
  const hashId = location.hash ? decodeURIComponent(location.hash.slice(1)) : null
  const namedSection =
    shownSections.find(({ id }) => id === hashId) ??
    shownSections.find(({ id }) => id === pickReturnSection(location.state))
  // A link to a section that has yet to join opens its group meanwhile, so the page doesn't change group under it
  const awaitedGroup = SETTINGS_SECTIONS.find(({ id }) => id === hashId)?.group
  const activeSettingsSection =
    namedSection ??
    shownSections.find(({ group }) => group === awaitedGroup) ??
    shownSections.find(({ id }) => id === DEFAULT_SECTION) ??
    shownSections[0]

  // The place in the history last shown on a wide screen. A window narrowed since then still shows it
  const [widePlace, setWidePlace] = useState<string | null>(null)
  if (!isCompact && widePlace !== location.key) setWidePlace(location.key)
  const showsWholeGroup = !isCompact || widePlace === location.key
  const showsSectionList = !showsWholeGroup && namedSection === undefined

  // Changes when the page moves to other content, so the page can draw that content anew. Widening from one
  // section to its group is no move, and keeps what is on screen in place
  const view = showsSectionList ? 'list' : showsWholeGroup ? activeSettingsSection.group : activeSettingsSection.id
  const [shown, setShown] = useState({ view, isCompact, contentKey: view as string })
  if (shown.view !== view || shown.isCompact !== isCompact) {
    const isWidened = shown.isCompact && !isCompact && shown.view !== 'list'
    setShown({ view, isCompact, contentKey: isWidened || shown.view === view ? shown.contentKey : view })
  }

  /**
   * Shows a section and brings the page back to its top, so the section opens at its heading
   */
  function navigateToSection(id: SettingsSectionId) {
    if (id !== hashId) navigate({ hash: id })
    window.scrollTo({ top: 0 })
  }

  /**
   * Goes back to the list of sections on a narrow screen, through the history when the list is the
   * page the reader came from, so Back and this link never stack copies of each other
   */
  function navigateToSectionList() {
    const cameFromList = (location.state as { fromSettingsList?: boolean } | null)?.fromSettingsList === true
    if (cameFromList) navigate(-1)
    else navigate({ hash: '' }, { replace: true })
    window.scrollTo({ top: 0 })
  }

  /**
   * Opens a section from the narrow screen's list, marking the entry so the way back returns to it
   */
  function openSectionFromList(id: SettingsSectionId) {
    navigate({ hash: id }, { state: { fromSettingsList: true } })
    window.scrollTo({ top: 0 })
  }

  /**
   * Routes to the migrate page from the Migrate button beside the settings navigation
   */
  function navigateToMigrate() {
    navigate('/settings/migrate', { state: buildImportOriginState(location) })
  }

  // A wide screen shows a whole group, so a link to a section below the group's first one scrolls to it
  const linkedGroupStart = shownSections.find(({ group }) => group === namedSection?.group)?.id
  // A link to a group's first section opens the page at its top, with the page heading in view, instead
  // of where the browser's own jump to the section would leave it
  const scrollTarget = !isCompact && namedSection ? namedSection.id : null
  const scrollsToTop = scrollTarget !== null && scrollTarget === linkedGroupStart
  useEffect(() => {
    if (scrollTarget === null) return undefined

    let observer: ResizeObserver | null = null
    let releaseTimer: number | null = null

    // The sections above a linked one load after the page opens and push it down, so it is put back at the
    // top each time the page grows, until the reader scrolls themselves or the page has stayed the same
    // size for a while
    const holdStartedAt = performance.now()
    function release() {
      observer?.disconnect()
      observer = null
      if (releaseTimer !== null) window.clearTimeout(releaseTimer)
      releaseTimer = null
      for (const type of READER_SCROLL_EVENTS) window.removeEventListener(type, release)
    }

    // Each growth restarts the wait for the next one, up to a limit so a page that never stops
    // changing size cannot hold the reader's position for good
    function holdUntilQuiet() {
      if (releaseTimer !== null) window.clearTimeout(releaseTimer)
      const timeLeft = HOLD_LINKED_SECTION_LIMIT_MS - (performance.now() - holdStartedAt)
      releaseTimer = window.setTimeout(release, Math.max(0, Math.min(HOLD_LINKED_SECTION_QUIET_MS, timeLeft)))
    }

    const frameId = window.requestAnimationFrame(() => {
      if (scrollsToTop) {
        window.scrollTo({ top: 0 })
        return
      }
      const element = document.getElementById(scrollTarget)
      if (!element) return
      // The observer reports once as it starts, and that report makes the first scroll
      observer = new ResizeObserver(() => {
        window.scrollTo({ top: measureDepthInPage(element) })
        holdUntilQuiet()
      })
      observer.observe(document.body)
      for (const type of READER_SCROLL_EVENTS) window.addEventListener(type, release, { passive: true })
    })
    return () => {
      window.cancelAnimationFrame(frameId)
      release()
    }
  }, [scrollTarget, scrollsToTop])

  return {
    activeSection: activeSettingsSection.id,
    activeSettingsSection,
    showsSectionList,
    showsWholeGroup,
    contentKey: shown.contentKey,
    isCompact,
    navigateToSection,
    navigateToSectionList,
    openSectionFromList,
    navigateToMigrate,
  }
}
