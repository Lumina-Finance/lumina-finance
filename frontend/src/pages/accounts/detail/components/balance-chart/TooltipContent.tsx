import { ChartTooltipRow, ChartTooltipTitle } from '@/components/charts/TooltipContent'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import type { BalanceChartMode } from '@/pages/accounts/detail/constants/accountDetail'
import type { BalanceChartDataPoint } from '@/pages/accounts/detail/utils/balanceChartViewModel'
import { ACCOUNT_FIGURE_LABELS, type AccountFigure } from '@/utils/accountValue'

type BalanceChartTooltipContentProps = {
  point: BalanceChartDataPoint
  chartMode: BalanceChartMode

  /** What the account's figure is called, a balance or a value */
  figure: AccountFigure
  currency: string
}

/**
 * Renders the active balance chart point inside the shared chart tooltip
 */
export function BalanceChartTooltipContent({ point, chartMode, figure, currency }: BalanceChartTooltipContentProps) {
  const { formatCurrency, formatMovedCurrency } = useMoneyFormatters()
  const label = chartMode === 'balance' ? ACCOUNT_FIGURE_LABELS[figure] : 'Change'
  const value =
    chartMode === 'balance'
      ? formatCurrency(point.balance, currency)
      : formatMovedCurrency(point.periodBalance ?? 0, currency)

  return (
    <>
      <ChartTooltipTitle>{point.tooltipLabel}</ChartTooltipTitle>
      <ChartTooltipRow label={label} value={value} financialValue />
    </>
  )
}
