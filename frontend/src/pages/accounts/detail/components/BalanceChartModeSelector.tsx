import { motion, useReducedMotion } from 'motion/react'
import { TIME_SELECTOR_SPRING, type BalanceChartMode } from '@/pages/accounts/detail/constants/accountDetail'
import { ACCOUNT_FIGURE_LABELS, type AccountFigure } from '@/utils/accountValue'
import { joinClassNames } from '@/utils/classNames'

/**
 * Two-option control that switches the balance chart between the running balance and the change
 * over the selected period, sliding a highlight onto the chosen option unless the reader has
 * asked for reduced motion
 *
 * @param figure - What the account's figure is called, a balance or a value
 */
export function BalanceChartModeSelector({
  value,
  figure,
  onChange,
  className,
}: {
  value: BalanceChartMode
  figure: AccountFigure
  onChange: (value: BalanceChartMode) => void
  className?: string
}) {
  const shouldReduceMotion = useReducedMotion()
  const options: Array<{ value: BalanceChartMode; label: string }> = [
    { value: 'balance', label: ACCOUNT_FIGURE_LABELS[figure] },
    { value: 'change', label: 'Change' },
  ]
  const activeIndex = Math.max(
    options.findIndex((option) => option.value === value),
    0,
  )

  return (
    <div
      className={joinClassNames(
        'app-segmented-control app-segmented-control-compact app-balance-chart-mode-selector',
        className,
      )}
      role="tablist"
      aria-label={`${ACCOUNT_FIGURE_LABELS[figure]} chart view`}
    >
      <motion.span
        className="pointer-events-none absolute rounded-md"
        aria-hidden
        style={{
          top: '0.125rem',
          bottom: '0.125rem',
          left: '0.125rem',
          width: `calc((100% - 0.25rem) / ${options.length})`,
          background: 'var(--app-accent-soft)',
          border: '1px solid var(--app-accent-border)',
        }}
        animate={{ x: `${activeIndex * 100}%` }}
        transition={shouldReduceMotion ? { duration: 0 } : TIME_SELECTOR_SPRING}
      />
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={joinClassNames(
              'app-segmented-option app-segmented-option-compact relative z-10 px-3',
              active && 'app-segmented-option-active',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
