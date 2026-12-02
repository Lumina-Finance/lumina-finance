import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { BELOW_MOBILE_NAVIGATION_TOGGLE_ROOT_MARGIN } from '@/components/navigation/constants/data'
import { buildImportOriginState } from '@/utils/importOrigin'
import { SETTINGS_SECTIONS, type SettingsSection, type SettingsSectionId } from '@/pages/settings/settingsNavigation'
import { pickActiveSection } from '@/pages/settings/utils/activeSection'
import { ignoreFirstReport } from '@/pages/settings/utils/ignoreFirstReport'

const PROGRAMMATIC_SCROLL_SETTLE_MS = 600
const COMPACT_MENU_QUERY = '(max-width: 1199.98px)'

// A section opened from a link stays held at the top while the sections above it load, until the page
// has stayed the same size for this long, and for no longer than the limit
const HOLD_LINKED_SECTION_QUIET_MS = 3000
const HOLD_LINKED_SECTION_LIMIT_MS = 15000
const READER_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

// How near the end of the page counts as the end, since a scroll position can fall a fraction of a pixel short
const PAGE_END_TOLERANCE_PX = 1

// Space left above a section the page scrolls to: below the pinned section menu where it shows, or
// from the top of the window beside the side list
const SECTION_GAP_BELOW_MENU_PX = 16
const SECTION_GAP_WITHOUT_MENU_PX = 32

/**
 * Owns settings section scroll spy state, mobile menu state, and section navigation
 *
 * @param shownSections - The sections the page shows. A link to one that shows only once a read answers,
 * such as Bank connections, scrolls to it when it appears
 */
export function useSettingsSectionNavigation(shownSections: readonly SettingsSection[]) {
  const navigate = useNavigate()
  const location = useLocation()
  const linkedId = location.hash
    ? shownSections.find(({ id }) => id === decodeURIComponent(location.hash.slice(1)))?.id
    : undefined
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('profile')
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false)
  const [settingsMenuStuck, setSettingsMenuStuck] = useState(false)
  const mobileSettingsStickySentinelRef = useRef<HTMLDivElement>(null)
  const mobileSettingsMenuRef = useRef<HTMLDivElement>(null)
  const skipScrollSpyRef = useRef(false)

  // The section whose entry was chosen. It stays current while the page is scrolled as far as it goes and
  // cannot bring that section up to the line where the scroll spy counts one as reached. The reader
  // scrolling themselves ends the choice
  const chosenSectionRef = useRef<SettingsSectionId | null>(null)

  /**
   * Scrolls a section to just below whatever stays pinned above it, measured rather than fixed since the
   * section menu sits lower in the wider layouts
   */
  function scrollToSection(element: HTMLElement, behavior: ScrollBehavior = 'smooth') {
    const menu = mobileSettingsMenuRef.current
    // The menu sits inside its sticky shell, so its own offset is where its bottom lands once pinned
    const offset =
      window.matchMedia(COMPACT_MENU_QUERY).matches && menu
        ? menu.offsetTop + menu.offsetHeight + SECTION_GAP_BELOW_MENU_PX
        : SECTION_GAP_WITHOUT_MENU_PX
    window.scrollTo({ top: window.scrollY + element.getBoundingClientRect().top - offset, behavior })
  }

  /**
   * Scrolls to a section while suppressing scroll-spy updates during the smooth-scroll settle window
   */
  function navigateToSection(id: SettingsSectionId) {
    const element = document.getElementById(id)
    if (!element) return

    skipScrollSpyRef.current = true
    chosenSectionRef.current = id
    setActiveSection(id)
    scrollToSection(element)
    window.setTimeout(() => {
      skipScrollSpyRef.current = false
    }, PROGRAMMATIC_SCROLL_SETTLE_MS)
  }

  /**
   * Closes the compact menu before navigating so the sticky menu does not cover the target section
   */
  function navigateFromMobileMenu(id: SettingsSectionId) {
    setSettingsMenuOpen(false)
    navigateToSection(id)
  }

  /**
   * Routes to the migrate page from either settings navigation surface
   */
  function navigateToMigrate() {
    setSettingsMenuOpen(false)
    navigate('/settings/migrate', { state: buildImportOriginState(location) })
  }

  /**
   * Toggles the compact section menu from the trigger button
   */
  function toggleMobileSettingsMenu() {
    setSettingsMenuOpen((open) => !open)
  }

  useEffect(() => {
    if (!linkedId) return undefined

    let observer: ResizeObserver | null = null
    let releaseTimer: number | null = null

    // A section opened from a link is put back at the top each time the page grows, since the sections
    // above it load after the page opens and push it down, until the reader scrolls themselves or the
    // page has stayed the same size for a while. The observer's first report is ignored, since it comes
    // before anything has grown and its unanimated scroll would cut the smooth scroll that just began
    // short. The scroll spy resumes once the hold ends
    const holdStartedAt = performance.now()
    function release() {
      observer?.disconnect()
      observer = null
      if (releaseTimer !== null) window.clearTimeout(releaseTimer)
      releaseTimer = null
      for (const type of READER_SCROLL_EVENTS) window.removeEventListener(type, release)
      skipScrollSpyRef.current = false
    }

    // Each growth restarts the wait for the next one, up to a limit so a page that never stops
    // changing size cannot hold the reader's position for good
    function holdUntilQuiet() {
      if (releaseTimer !== null) window.clearTimeout(releaseTimer)
      const timeLeft = HOLD_LINKED_SECTION_LIMIT_MS - (performance.now() - holdStartedAt)
      releaseTimer = window.setTimeout(release, Math.max(0, Math.min(HOLD_LINKED_SECTION_QUIET_MS, timeLeft)))
    }

    const frameId = window.requestAnimationFrame(() => {
      const element = document.getElementById(linkedId)
      if (!element) return

      skipScrollSpyRef.current = true
      chosenSectionRef.current = linkedId
      setActiveSection(linkedId)
      scrollToSection(element)
      observer = new ResizeObserver(
        ignoreFirstReport(() => {
          scrollToSection(element, 'auto')
          holdUntilQuiet()
        }),
      )
      observer.observe(document.body)
      for (const type of READER_SCROLL_EVENTS) window.addEventListener(type, release, { passive: true })
      holdUntilQuiet()
    })

    return () => {
      window.cancelAnimationFrame(frameId)
      release()
    }
  }, [linkedId])

  useEffect(() => {
    let frameId: number | null = null

    /**
     * Updates the active nav item from the current scroll position and compact menu height
     */
    function syncActiveSection() {
      if (frameId !== null) return

      frameId = window.requestAnimationFrame(() => {
        frameId = null
        if (skipScrollSpyRef.current) return

        const isCompactMenu = window.matchMedia(COMPACT_MENU_QUERY).matches
        const compactMenuBottom = mobileSettingsMenuRef.current?.getBoundingClientRect().bottom ?? 0
        const activationLine = isCompactMenu ? compactMenuBottom + 24 : Math.min(window.innerHeight * 0.32, 240)
        const root = document.documentElement
        const isAtPageEnd =
          root.scrollHeight > root.clientHeight &&
          window.scrollY + root.clientHeight >= root.scrollHeight - PAGE_END_TOLERANCE_PX

        const sections = SETTINGS_SECTIONS.flatMap((section) => {
          const element = document.getElementById(section.id)
          return element ? [{ id: section.id, top: element.getBoundingClientRect().top }] : []
        })
        const nextActiveSection =
          pickActiveSection(sections, activationLine, isAtPageEnd, chosenSectionRef.current) ?? SETTINGS_SECTIONS[0].id

        setActiveSection((current) => (current === nextActiveSection ? current : nextActiveSection))
      })
    }

    // The reader scrolling themselves ends the choice, so a wheel scroll to the end shows the last section
    function forgetChosenSection() {
      chosenSectionRef.current = null
    }

    syncActiveSection()
    window.addEventListener('scroll', syncActiveSection, { passive: true })
    window.addEventListener('resize', syncActiveSection)
    window.addEventListener('orientationchange', syncActiveSection)
    for (const type of READER_SCROLL_EVENTS) window.addEventListener(type, forgetChosenSection, { passive: true })

    return () => {
      for (const type of READER_SCROLL_EVENTS) window.removeEventListener(type, forgetChosenSection)
      if (frameId !== null) window.cancelAnimationFrame(frameId)
      window.removeEventListener('scroll', syncActiveSection)
      window.removeEventListener('resize', syncActiveSection)
      window.removeEventListener('orientationchange', syncActiveSection)
    }
  }, [])

  useEffect(() => {
    if (!settingsMenuOpen) return undefined

    /**
     * Closes the compact menu when pointer focus moves outside the menu shell
     */
    function handlePointerDown(event: PointerEvent) {
      const target = event.target
      if (!(target instanceof Node)) return
      if (mobileSettingsMenuRef.current?.contains(target)) return
      setSettingsMenuOpen(false)
    }

    /**
     * Gives keyboard users an explicit escape path from the compact menu
     */
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setSettingsMenuOpen(false)
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [settingsMenuOpen])

  useEffect(() => {
    const sentinel = mobileSettingsStickySentinelRef.current
    if (!sentinel) return undefined

    // A busy page can hand over several changes at once, oldest first, so only the last one is current
    const observer = new IntersectionObserver(
      (entries) => setSettingsMenuStuck(!entries[entries.length - 1].isIntersecting),
      { threshold: 0, rootMargin: BELOW_MOBILE_NAVIGATION_TOGGLE_ROOT_MARGIN },
    )

    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [])

  return {
    activeSection,
    activeSettingsSection: SETTINGS_SECTIONS.find((section) => section.id === activeSection) ?? SETTINGS_SECTIONS[0],
    settingsMenuOpen,
    settingsMenuStuck,
    mobileSettingsStickySentinelRef,
    mobileSettingsMenuRef,
    navigateToSection,
    navigateFromMobileMenu,
    navigateToMigrate,
    toggleMobileSettingsMenu,
  }
}
