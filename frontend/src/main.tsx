import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
// Each import picks the narrowest build covering what the app renders. DM Sans varies by weight
// only, giving up the letterform adjustment the third-party stylesheet carried, and italic ships
// for it alone since no other family is ever set in italic. DM Mono ships the one weight in use
import '@fontsource-variable/dm-sans/wght.css'
import '@fontsource-variable/dm-sans/wght-italic.css'
import '@fontsource-variable/cormorant-garamond/wght.css'
import '@fontsource-variable/space-grotesk/wght.css'
import '@fontsource/dm-mono/400.css'
import '@/styles/tailwind.css'
import { beginPageLoad } from '@/api/version'
import App from '@/App.tsx'
import ErrorBoundary from '@/components/errors/Boundary'

beginPageLoad()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      gcTime: 60 * 60 * 1000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Above the providers, so a provider that throws while starting up is caught too. React logs
        every caught error to the console on its own, so nothing is wired up for reporting here */}
    <ErrorBoundary variant="screen">
      {/* The saved query cache is restored in AuthProvider, once the session renewal has returned the key */}
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
)
