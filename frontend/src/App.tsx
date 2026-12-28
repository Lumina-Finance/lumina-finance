import { useState, useEffect, useLayoutEffect, useCallback, useRef, startTransition, Suspense } from 'react'
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  Outlet,
  useLocation,
  useSearchParams,
  type Location,
} from 'react-router'
import { AnimatePresence, motion } from 'motion/react'
import { useBankSyncHeartbeat } from '@/api/bank-sync'
import { useCurrencies } from '@/api/currency'
import { useServerNotice } from '@/api/version'
import { providerSlugFromConfirmationToken } from '@/pages/auth/utils/authForm'
import { AuthProvider } from '@/contexts/AuthProvider'
import { DateFormatProvider } from '@/contexts/DateFormatProvider'
import { HolidayEffectsProvider } from '@/contexts/HolidayEffectsProvider'
import { NavCollapseProvider } from '@/contexts/NavCollapseProvider'
import { ToastProvider } from '@/contexts/ToastProvider'
import { useNavCollapse } from '@/hooks/useNavCollapse'
import { useMinimumVisibleFlag } from '@/hooks/useMinimumVisibleFlag'
import { useAuth } from '@/hooks/useAuth'
import { useCacheValidation } from '@/hooks/useCacheValidation'
import { useTheme } from '@/hooks/useTheme'
import { useLabelFocus } from '@/hooks/useLabelFocus'
import Navigation from '@/components/navigation/Navigation'
import ErrorBoundary from '@/components/errors/Boundary'
import Fallback from '@/components/errors/Fallback'
import { FeatureCover } from '@/components/feature-cover/Cover'
import { MaintenanceScreen } from '@/components/errors/MaintenanceScreen'
import { ReadOnlyNotice } from '@/components/feedback/ReadOnlyNotice'
import { ServerNotice } from '@/components/feedback/ServerNotice'
import { Snowfall } from '@/components/holiday-effects/Snowfall'
import LoadingScreen from '@/components/loading/Screen'
import ScheduledDeletionScreen from '@/components/profile-deletion/ScheduledDeletionScreen'
import ForcedReenrollScreen from '@/components/two-factor/ForcedReenrollScreen'
import { getHeldScreen } from '@/utils/heldScreen'
import { lazyPage } from '@/utils/pageCode'
import { LOADING_ANIMATION_MIN_MS } from '@/utils/timing'

// Pages are lazy-loaded so each route ships as its own chunk instead of the
// initial bundle, keeping first load small and pulling heavy page-only deps
// like recharts off the landing path
//
// A tab open across a deploy asks for chunk files the deploy removed, so each load goes through
// lazyPage, which reloads once onto the new build instead of failing
const DashboardPage = lazyPage(() => import('@/pages/dashboard/DashboardPage'))
const AccountsPage = lazyPage(() => import('@/pages/accounts/AccountsPage'))
const AccountDetailPage = lazyPage(() => import('@/pages/accounts/detail/AccountDetailPage'))
const TransactionsPage = lazyPage(() => import('@/pages/transactions/TransactionsPage'))
const BudgetsPage = lazyPage(() => import('@/pages/budgets/BudgetsPage'))
const InsightsPage = lazyPage(() => import('@/pages/insights/InsightsPage'))
const SettingsPage = lazyPage(() => import('@/pages/settings/SettingsPage'))
const ImportsPage = lazyPage(() => import('@/pages/imports/ImportsPage'))
const MigratePage = lazyPage(() => import('@/pages/imports/MigratePage'))
const BankAuthorizationPage = lazyPage(() => import('@/pages/settings/BankAuthorizationPage'))
const AuthPage = lazyPage(() => import('@/pages/auth/AuthPage'))
const ResetPasswordPage = lazyPage(() => import('@/pages/auth/ResetPasswordPage'))
const ConfirmEmailPage = lazyPage(() => import('@/pages/auth/ConfirmEmailPage'))
const ConfirmEmailChangePage = lazyPage(() => import('@/pages/auth/ConfirmEmailChangePage'))
const OidcCallbackPage = lazyPage(() => import('@/pages/auth/OidcCallbackPage'))
const NativePasskeyPage = lazyPage(() => import('@/pages/auth/NativePasskeyPage'))

const PAGE_TRANSITION_MS = 350
const PAGE_TRANSITION_OFFSET_PX = 12
const ROUTE_LOADER_DELAY_MS = 300
const AUTH_FORM_PATHS = new Set(['/login', '/signup', '/forgot-password'])

type PageTransitionPhase = 'idle' | 'exiting' | 'loading' | 'entering'

/**
 * Reports the displayed route once its lazy chunk has resolved and mounted so the
 * route loader can fade out under AnimatePresence rather than being unmounted
 * instantly the way a Suspense fallback would be
 */
function RouteReadyNotifier({ path, onReady }: { path: string; onReady: () => void }) {
  useEffect(() => {
    onReady()
  }, [path, onReady])

  return null
}

function isProtectedPath(pathname: string) {
  return (
    pathname === '/' ||
    pathname.startsWith('/accounts') ||
    pathname === '/transactions' ||
    pathname === '/budgets' ||
    pathname === '/insights' ||
    pathname.startsWith('/settings')
  )
}

function isBudgetDetailRoute(pathname: string, search: string) {
  return pathname === '/budgets' && new URLSearchParams(search).has('budget')
}

function scrollDocumentToTop() {
  window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
}

// Module-level flag so the loading screen only shows once per app session
let hasShownLoadingScreen = false

/** Redirect to /login if unauthenticated, or offer a reload if the server could not restore the session. Show loading screen on first visit. */
function ProtectedRoute({
  displayLocation,
  onContentReady,
  pageTransitionPhase,
  isInitialLoad,
}: {
  displayLocation: Location
  onContentReady: () => void
  pageTransitionPhase: PageTransitionPhase
  isInitialLoad: boolean
}) {
  const { user, loading, sessionRestoreError, setUser } = useAuth()
  const { navExpanded } = useNavCollapse()
  const pageTransitioning = pageTransitionPhase !== 'idle'
  const pageContentVisible = pageTransitionPhase === 'idle' || pageTransitionPhase === 'entering'
  // Derive layout from the displayed location, not the URL, so the focused-page
  // container and offsets switch in step with the content swap rather than jumping
  // ahead at navigation time and snapping the page between layouts
  const isFocusedPage =
    displayLocation.pathname === '/settings/imports' || displayLocation.pathname === '/settings/migrate'
  const desktopBottomPadding = displayLocation.pathname === '/transactions' ? 'min-[1050px]:pb-12' : 'min-[1050px]:pb-5'
  // The content clears the full sidebar when expanded and the icon rail when collapsed, matching the
  // sidebar's own left offset so it stays flush in either state
  const navOffsetClass = navExpanded ? 'min-[1050px]:ml-[260px]' : 'min-[1050px]:ml-[94px]'
  const pageTransitionOffset = isBudgetDetailRoute(displayLocation.pathname, displayLocation.search)
    ? 0
    : PAGE_TRANSITION_OFFSET_PX
  // Only show loading screen if there's a session being restored or user just authenticated
  const shouldShowLoading = loading || (!hasShownLoadingScreen && user)
  const [minTimePassed, setMinTimePassed] = useState(hasShownLoadingScreen)
  // No amount can be rendered before the currency list arrives, since each currency's decimal places
  // live in it and the browser's own figures disagree with it for 16 codes. Waiting here means every
  // screen below paints its amounts once and correctly, rather than at a guessed scale that then jumps
  //
  // The wait is bounded by the request rather than by a timer here, so it survives this component
  // remounting on every navigation and needs nothing reset. useCurrencies makes three attempts that
  // each abort at five seconds, so this is pending for at most fifteen and then either has the list
  // or has failed
  const {
    isPending: currenciesPending,
    isLoadingError: currencyListUnavailable,
    error: currencyError,
  } = useCurrencies()
  const ready = !loading && minTimePassed && !currenciesPending

  // An initial failure means the recovery screen because amounts need currency metadata. A failed
  // refetch retains the cached list and the open form so an inline retry does not discard edits
  //
  // Deliberately not held back until the session is known, though that does cost something. A visitor
  // whose stored session turns out to be stale sees this screen until the session request answers and
  // the redirect above wins, which is immediate on a fresh load but at least 750ms after a browser
  // reload, since the session restore is held back that long, and longer again behind a slow server.
  // A valid session that answers slowly can see it too, cutting the minimum loading screen short
  //
  // It buys more than it costs. The session request only gives up once the shared request limit
  // passes, so a network that swallows packets would hold that user on the loading screen with no
  // reload button for that long, rather than on this screen with one. Every one of these
  // cases means the server is unreachable, and the screen saying so is the better answer to all of
  // them

  // The loading phase runs after the switch while the new route's chunk mounts
  const routeLoading = pageTransitionPhase === 'loading'
  const [routeLoaderDelayElapsed, setRouteLoaderDelayElapsed] = useState(false)
  const routeLoaderVisible = useMinimumVisibleFlag(
    routeLoading && routeLoaderDelayElapsed && !isInitialLoad,
    LOADING_ANIMATION_MIN_MS,
  )

  // Hold the heavy page body back until the navigation shell has painted, then
  // mount it as a non-urgent transition. The route subtree remounts per path, so
  // this resets on every navigation. Without it the lazy page and its charts render
  // in one blocking commit that freezes taps on the menu and toolbar for the length
  // of that render, which is roughly a second on a phone
  const [contentMounted, setContentMounted] = useState(false)

  useEffect(() => {
    if (!ready) return
    const frame = requestAnimationFrame(() => {
      startTransition(() => setContentMounted(true))
    })
    return () => cancelAnimationFrame(frame)
  }, [ready])

  useCacheValidation(user?.id, Boolean(user && ready && !currencyListUnavailable && !user.deletion_due_at), setUser)

  // Hold the route loader back until the chunk has stayed pending past the delay so
  // cached or fast navigations never flash the spinner, and clear the flag on
  // teardown so the next navigation starts its own delay from scratch
  useEffect(() => {
    if (!ready || !routeLoading) return
    const timer = setTimeout(() => setRouteLoaderDelayElapsed(true), ROUTE_LOADER_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setRouteLoaderDelayElapsed(false)
    }
  }, [ready, routeLoading])

  // Enforce the first-session loading-screen minimum before revealing the app
  useEffect(() => {
    if (hasShownLoadingScreen || !shouldShowLoading) return
    const timer = setTimeout(() => {
      hasShownLoadingScreen = true
      setMinTimePassed(true)
    }, LOADING_ANIMATION_MIN_MS)
    return () => clearTimeout(timer)
  }, [shouldShowLoading])

  // The server could not answer the restore, which says nothing about the session, so the screen offers
  // a reload that restores it once the server is back rather than the login page
  if (!loading && !user && sessionRestoreError) {
    return <Fallback componentStack={null} error={sessionRestoreError} preserveStoredData variant="screen" />
  }

  // No session and not loading — go straight to login
  if (!loading && !user) return <Navigate to="/login" replace />

  // A profile waiting to be deleted can only cancel the deletion or sign out, since the server refuses every
  // other request until then. A recovery-code login holds the account to re-enrolment before any route renders
  const heldScreen = getHeldScreen(user)
  if (heldScreen === 'scheduled-deletion' && user?.deletion_due_at) {
    return <ScheduledDeletionScreen dueAt={user.deletion_due_at} />
  }
  if (heldScreen === 'reenrollment') return <ForcedReenrollScreen />

  // Nothing retries this on its own, not a refocus, a reconnect, or the remount every navigation
  // performs, so it stands until the user reloads, which is what the screen asks them to do. It says
  // so in its own words when the reason is that the server cannot be reached
  if (currencyListUnavailable) {
    return <Fallback componentStack={null} error={currencyError} preserveStoredData variant="screen" />
  }

  // The Routes subtree remounts on each path change, so this wrapper is recreated
  // per navigation and must start hidden through both loading and entering, otherwise
  // an already-mounted route shows at full opacity and snaps in instead of fading
  // The first mount also starts in the loading phase, so the fade waits for the lazy
  // chunk to mount rather than animating the empty Suspense wrapper before it resolves
  const pageContentEntering = pageTransitionPhase === 'entering' || pageTransitionPhase === 'loading'

  // On the very first visit the initial loading screen stays up until the first route's chunk has
  // mounted, not just until the session resolves, so it covers the persistent navigation the whole
  // time instead of exiting into a gap where the menu flashes before the route loader takes over
  const showInitialLoadingScreen = !ready || (isInitialLoad && routeLoading)

  return (
    <>
      <AnimatePresence>{showInitialLoadingScreen && <LoadingScreen />}</AnimatePresence>
      {ready && (
        <div className="flex min-h-screen" style={{ backgroundColor: 'var(--app-bg)', color: 'var(--app-text)' }}>
          {/* The main variant keeps the navigation visible while AnimatePresence
              lets the loader fade back out once the route chunk has mounted */}
          <AnimatePresence>{routeLoaderVisible && <LoadingScreen key="route-loader" variant="main" />}</AnimatePresence>
          {/* isolate makes this a stacking context for good, so a level set on an element that stays
              in the page orders only against the rest of the page and never against the navigation, a
              dialog or a toast. An overlay portalled out to the body is a sibling of those instead, so
              it still competes with them and takes its level from the scale. Without this the
              transform on the wrapper below is the only thing containing the in-page ones, and that
              exists just while a route transition animates, so one could reach the top of the page at
              rest and paint over chrome it belongs under. It scopes painting alone: a fixed child
              still measures against the viewport, which keeps an open dropdown where it was placed */}
          <main
            id="app-page-content"
            className={`min-w-0 flex-1 isolate ${isFocusedPage ? 'fixed inset-0 z-focused-page p-0' : `relative px-4 pb-8 pt-6 ${navOffsetClass} min-[1050px]:px-6 ${desktopBottomPadding} min-[1050px]:pt-10 transition-[margin] duration-[450ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none`}`}
            aria-busy={pageTransitioning}
          >
            {/* A focused page fills the window exactly, so a notice above it would push its bottom edge
                out of view. The notice shows once the user leaves it */}
            {!isFocusedPage && <ServerNotice />}
            {!isFocusedPage && <ReadOnlyNotice />}
            <motion.div
              initial={{
                opacity: pageContentEntering ? 0 : 1,
                y: pageContentEntering ? pageTransitionOffset : 0,
              }}
              animate={{
                opacity: pageContentVisible ? 1 : 0,
                y:
                  pageTransitionPhase === 'exiting'
                    ? -pageTransitionOffset
                    : pageTransitionPhase === 'loading'
                      ? pageTransitionOffset
                      : 0,
              }}
              transition={{
                duration: PAGE_TRANSITION_MS / 1000,
                ease: 'easeInOut',
              }}
              style={{ pointerEvents: pageContentVisible ? 'auto' : 'none' }}
            >
              <Suspense fallback={null}>
                {contentMounted && (
                  <>
                    {/* The notifier stays outside the boundary so a route that throws still
                        reports itself as displayed. Inside it, the transition would never leave
                        the loading phase and the recovery screen would sit invisible at zero
                        opacity under a route loader that never fades out */}
                    <RouteReadyNotifier path={displayLocation.pathname} onReady={onContentReady} />
                    {/* A focused page covers the viewport above the navigation, so a card there
                        would float over a menu the user cannot reach. It gets the standalone
                        screen instead, which is what that route already looks like */}
                    {/* Keyed on the date format, so a new setting rewrites every date on the page, including
                        those memoized on their data, without a reload */}
                    <ErrorBoundary key={user?.date_format} variant={isFocusedPage ? 'screen' : 'card'}>
                      <Outlet />
                    </ErrorBoundary>
                  </>
                )}
              </Suspense>
            </motion.div>
          </main>
        </div>
      )}
    </>
  )
}

/**
 * Redirect to / if already authenticated
 *
 * A provider sign-up link is the one page a signed-in browser may still open, since it belongs to the
 * person who opened it and finishes as a sign-in to the account it creates
 */
function PublicRoute({ allowProviderSignupLink = false }: { allowProviderSignupLink?: boolean }) {
  const { user, loading } = useAuth()
  const [searchParams] = useSearchParams()

  if (loading) return null
  const isProviderSignupLink =
    allowProviderSignupLink && providerSlugFromConfirmationToken(searchParams.get('token') ?? '') !== null
  if (user && !isProviderSignupLink) return <Navigate to="/" replace />

  return (
    <ErrorBoundary variant="screen">
      <Suspense fallback={null}>
        <Outlet />
      </Suspense>
    </ErrorBoundary>
  )
}

function AnimatedRoutes() {
  const location = useLocation()
  const { user } = useAuth()
  const serverNotice = useServerNotice()
  const [displayLocation, setDisplayLocation] = useState(location)

  // Start in the loading phase so the very first route fades in through the same
  // chunk-ready gate as later navigations, instead of fading the empty wrapper
  // before its lazy chunk resolves and letting the real content snap in
  const [pageTransitionPhase, setPageTransitionPhase] = useState<PageTransitionPhase>('loading')

  // Tracks whether the app has shown real content at least once, so the initial loading screen can
  // hold until the first route mounts while later navigations use the lighter route loader
  const [hasRevealedApp, setHasRevealedApp] = useState(false)

  // A page the user left and came back to inside its exit fade never switches away, so it would
  // stay hidden in the exit phase with its old state. The count remounts it instead, and the flag
  // marks an exit fade that is still waiting to switch
  const [returnCount, setReturnCount] = useState(0)
  const exitPending = useRef(false)

  // Reveal the freshly switched route only once its chunk has mounted, so the enter
  // fade animates real content rather than an empty wrapper. The functional updater
  // reads the current phase so a late notifier from an abandoned navigation is ignored
  const handleContentReady = useCallback(() => {
    setPageTransitionPhase((current) => (current === 'loading' ? 'entering' : current))
    setHasRevealedApp(true)
  }, [])

  useLayoutEffect(() => {
    scrollDocumentToTop()
  }, [displayLocation.pathname])

  // Keep rendering the previous protected route until its exit fade completes
  useEffect(() => {
    if (location.pathname === displayLocation.pathname) {
      // A state change counts too, so a page that clears the request it was opened with, as Settings does
      // for a link that opens a modal, isn't handed the old one again when the user comes back to it
      if (
        location.search !== displayLocation.search ||
        location.hash !== displayLocation.hash ||
        location.state !== displayLocation.state
      ) {
        const syncTimer = window.setTimeout(() => {
          setDisplayLocation(location)
        }, 0)

        return () => window.clearTimeout(syncTimer)
      }
      if (exitPending.current) {
        exitPending.current = false
        setReturnCount((count) => count + 1)
        setPageTransitionPhase('loading')
      }
      return
    }

    let exitTimer: number | undefined

    const transitionTimer = window.setTimeout(() => {
      const nextPathIsProtected = isProtectedPath(location.pathname)
      const displayedPathIsProtected = isProtectedPath(displayLocation.pathname)

      if (!nextPathIsProtected || !displayedPathIsProtected) {
        exitPending.current = false
        setDisplayLocation(location)
        setPageTransitionPhase(nextPathIsProtected ? 'loading' : 'idle')
        return
      }

      setPageTransitionPhase('exiting')
      exitPending.current = true

      exitTimer = window.setTimeout(() => {
        exitPending.current = false
        setDisplayLocation(location)
        setPageTransitionPhase('loading')
      }, PAGE_TRANSITION_MS)
    }, 0)

    return () => {
      window.clearTimeout(transitionTimer)
      if (exitTimer !== undefined) window.clearTimeout(exitTimer)
    }
  }, [displayLocation.hash, displayLocation.pathname, displayLocation.search, displayLocation.state, location])

  // Finish the enter phase after the content fade-in completes
  useEffect(() => {
    if (pageTransitionPhase !== 'entering') return

    const timer = window.setTimeout(() => {
      setPageTransitionPhase('idle')
    }, PAGE_TRANSITION_MS)

    return () => window.clearTimeout(timer)
  }, [pageTransitionPhase])

  // Bank sync status is kept current from here rather than from a page, since this outlives every
  // navigation, so a sync that finishes while the user is anywhere in the app shows as finished
  useBankSyncHeartbeat(
    Boolean(
      user &&
      !user.second_factor_reenrollment_required &&
      !user.deletion_due_at &&
      isProtectedPath(displayLocation.pathname),
    ),
  )

  return (
    <>
      {/* The navigation chrome renders outside the keyed Routes so it persists across
          page changes. A persistent nav lets the active-link highlight crossfade through
          its CSS transition instead of snapping when the route subtree remounts. It is held
          back until the app first reveals content so it never flashes through the fading-in
          loading screen, which sits above the nav's stacking level */}
      {user &&
        !user.second_factor_reenrollment_required &&
        !user.deletion_due_at &&
        isProtectedPath(displayLocation.pathname) &&
        hasRevealedApp && (
          <>
            {/* The page content below is a stacking context drawn later, so it paints over the snow, and
                out here the flakes carry on falling across page changes */}
            <Snowfall />
            <Navigation />
          </>
        )}
      {/* Login, sign-up and forgot-password share one key, so moving between them morphs the form in
          place and keeps what the user typed */}
      <Routes
        location={displayLocation}
        key={AUTH_FORM_PATHS.has(displayLocation.pathname) ? '/login' : `${displayLocation.pathname}:${returnCount}`}
      >
        {/* Public routes — login, signup, password reset */}
        <Route element={<PublicRoute />}>
          <Route path="/login" element={<AuthPage />} />
          <Route path="/signup" element={<AuthPage />} />
          <Route path="/forgot-password" element={<AuthPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
        </Route>
        <Route element={<PublicRoute allowProviderSignupLink />}>
          <Route path="/confirm-email" element={<ConfirmEmailPage />} />
        </Route>

        {/* The provider callback serves both audiences, an anonymous login completion and a
            signed-in link completion, so it lives outside the public-only wrapper */}
        <Route
          path="/auth/oidc/callback"
          element={
            <ErrorBoundary variant="screen">
              <Suspense fallback={null}>
                <OidcCallbackPage />
              </Suspense>
            </ErrorBoundary>
          }
        />

        {/* The email-change link is opened signed in as often as signed out, since the person asked from
            this browser, so it lives outside the public-only wrapper that sends a signed-in user home */}
        <Route
          path="/confirm-new-email"
          element={
            <ErrorBoundary variant="screen">
              <Suspense fallback={null}>
                <ConfirmEmailChangePage />
              </Suspense>
            </ErrorBoundary>
          }
        />

        {/* A native app's passkey prompt, run in its sign-in sheet whether or not anyone is signed in */}
        <Route
          path="/native/passkey"
          element={
            <ErrorBoundary variant="screen">
              <Suspense fallback={null}>
                <NativePasskeyPage />
              </Suspense>
            </ErrorBoundary>
          }
        />

        {/* Protected app routes */}
        <Route
          element={
            <ProtectedRoute
              displayLocation={displayLocation}
              onContentReady={handleContentReady}
              pageTransitionPhase={pageTransitionPhase}
              isInitialLoad={!hasRevealedApp}
            />
          }
        >
          <Route path="/" element={<DashboardPage />} />
          <Route path="/accounts" element={<AccountsPage />} />
          <Route path="/accounts/:accountId" element={<AccountDetailPage />} />
          <Route path="/transactions" element={<TransactionsPage />} />
          <Route path="/budgets" element={<BudgetsPage />} />
          <Route
            path="/insights"
            element={
              <FeatureCover feature="insights">
                <InsightsPage />
              </FeatureCover>
            }
          />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/settings/imports" element={<ImportsPage />} />
          <Route path="/settings/migrate" element={<MigratePage />} />
          <Route path="/settings/bank-authorization" element={<BankAuthorizationPage />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <MaintenanceScreen shown={serverNotice === 'maintenance'} />
    </>
  )
}

function AppShell() {
  useTheme()
  useLabelFocus()
  return (
    <NavCollapseProvider>
      <HolidayEffectsProvider>
        <AnimatedRoutes />
      </HolidayEffectsProvider>
    </NavCollapseProvider>
  )
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <DateFormatProvider>
          <ToastProvider>
            <AppShell />
          </ToastProvider>
        </DateFormatProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}

export default App
