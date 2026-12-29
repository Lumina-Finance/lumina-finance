import { useMemo, useState } from 'react'
import { useAccountSnapshots, type Account } from '@/api/accounts'
import { LoadingContent, LoadingOverlay } from '@/components/loading/Transition'
import { useAuth } from '@/hooks/useAuth'
import { useLoadingSnapshot } from '@/hooks/useLoadingSnapshot'
import type { BalanceChartMode, BalanceRange } from '@/pages/accounts/detail/constants/accountDetail'
import {
  getBalanceChartSnapshot,
  getBalanceRangeWindow,
  type BalanceChartSnapshot,
} from '@/pages/accounts/detail/utils/balanceChartViewModel'
import { getAccountFigure } from '@/utils/accountValue'
import { formatYmd } from '@/utils/date'
import { isLoadingFirstAnswer } from '@/utils/queryLoading'
import { BalanceChart } from './Chart'
import { BalanceChartHeader } from './Header'
import { BalanceValueSummary } from './ValueSummary'

/**
 * Renders the account balance chart card and owns snapshot fetching for selected chart controls
 */
export default function BalanceChartCard({ account }: { account: Account }) {
  const [range, setRange] = useState<BalanceRange>('30D')
  const [chartMode, setChartMode] = useState<BalanceChartMode>('balance')
  const { user } = useAuth()
  const figure = getAccountFigure(account)

  const { fromDate, toDate, granularity } = useMemo(() => getBalanceRangeWindow(range, user?.tz), [range, user?.tz])

  const snapshotsQuery = useAccountSnapshots(account.id, {
    fromDate: formatYmd(fromDate),
    toDate: formatYmd(toDate),
    granularity: 'day',
    includeAnchor: true,
  })
  const { data: snapshots } = snapshotsQuery

  const incomingSnapshot = useMemo<BalanceChartSnapshot>(
    () => ({
      ...getBalanceChartSnapshot({
        snapshots: snapshots ?? [],
        range,
        chartMode,
        currentBalance: account.current_balance,
        currency: account.currency,
        fromDate,
        toDate,
        granularity,
      }),
    }),
    [account.currency, account.current_balance, chartMode, fromDate, granularity, range, snapshots, toDate],
  )
  const { displaySnapshot, contentConcealed, loadingVisible, shouldReduceMotion } =
    useLoadingSnapshot<BalanceChartSnapshot>({
      snapshot: incomingSnapshot,
      loading: isLoadingFirstAnswer(snapshotsQuery),
      transitionKey: range,
    })

  return (
    <section className="app-card flex flex-col">
      <BalanceChartHeader
        range={range}
        chartMode={chartMode}
        figure={figure}
        onRangeChange={setRange}
        onChartModeChange={setChartMode}
      />

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <LoadingContent
          concealed={contentConcealed}
          shouldReduceMotion={shouldReduceMotion}
          className="flex min-h-0 flex-1 flex-col"
        >
          <BalanceValueSummary snapshot={displaySnapshot} />
          <BalanceChart accountId={account.id} figure={figure} snapshot={displaySnapshot} />
        </LoadingContent>

        <LoadingOverlay
          visible={loadingVisible}
          shouldReduceMotion={shouldReduceMotion}
          label={`Loading current ${figure}`}
          className="absolute inset-0 z-10 flex items-center justify-center bg-[var(--app-surface-soft)]"
        />
      </div>
    </section>
  )
}
