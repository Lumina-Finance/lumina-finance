import type { CSSProperties } from 'react'
import { Archive, Check } from 'lucide-react'
import type { AccountsOverview } from '@/api/accounts'
import MarqueeText from '@/components/display/MarqueeText'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { getColorOnAccentTint, getSignedAmountColor } from '@/utils/negativeAmount'

interface ArchivedRunwayAccountTileProps {
  account: AccountsOverview
}

interface RunwayAccountTileProps {
  account: AccountsOverview
  selected: boolean
  onToggle: () => void
}

/**
 * Shows an archived account that was previously included in runway settings
 */
export function ArchivedRunwayAccountTile({ account }: ArchivedRunwayAccountTileProps) {
  const { formatCurrency } = useMoneyFormatters()
  const institutionName = account.institution?.name ?? 'Cash'

  return (
    <div
      className="app-marquee-trigger flex w-full min-w-0 items-center gap-3 overflow-hidden rounded-xl px-3 py-2.5 text-left"
      style={{
        background: 'var(--app-input-bg)',
        border: '1px solid var(--app-input-border)',
        opacity: 0.6,
      }}
    >
      <span
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md"
        style={{
          background: 'transparent',
          border: '1px solid var(--app-border-strong)',
          color: 'var(--app-text-muted)',
        }}
      >
        <Archive size={12} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 overflow-hidden">
        <MarqueeText active className="font-medium">
          {account.name}
        </MarqueeText>
        <span className="block text-xs truncate" style={{ color: 'var(--app-text-muted)' }}>
          {institutionName} · Archived
        </span>
      </span>
      <span className="shrink-0 text-right tabular-nums">
        <span className="block font-financial text-sm font-medium" style={{ color: 'var(--app-text-muted)' }}>
          {formatCurrency(account.current_balance, account.currency)}
        </span>
      </span>
    </div>
  )
}

/**
 * Renders an eligible runway account as a selectable settings row
 */
export function RunwayAccountTile({ account, selected, onToggle }: RunwayAccountTileProps) {
  const { formatCurrency } = useMoneyFormatters()
  const readOnlyReason = useReadOnlyReason()
  const institutionName = account.institution?.name ?? 'Cash'
  // A chosen tile rests in the soft accent tint and any tile takes it under the pointer, where the plain
  // positive green falls under 4.5:1, as on the Accounts page's rows
  const balanceColor = getSignedAmountColor(account.current_balance)
  const tintedBalanceColor = getColorOnAccentTint(balanceColor)
  const balanceStyle = {
    '--balance-text': selected ? tintedBalanceColor : balanceColor,
    '--balance-tinted-text': tintedBalanceColor,
  } as CSSProperties

  return (
    <DisabledReasonButton
      role="checkbox"
      aria-checked={selected}
      disabledReason={readOnlyReason}
      onClick={onToggle}
      className={`group/tile app-marquee-trigger flex w-full min-w-0 items-center gap-3 overflow-hidden rounded-xl border px-3 py-2.5 text-left transition-colors hover:border-[var(--app-hover-border)] ${
        selected
          ? 'border-[var(--app-accent-border)] bg-[var(--app-accent-soft)] hover:bg-[var(--app-accent-chosen-tile-hover-fill)]'
          : 'border-[var(--app-input-border)] bg-[var(--app-input-bg)] hover:bg-[var(--app-accent-soft)]'
      }`}
    >
      <span
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md"
        style={{
          background: selected ? 'var(--app-accent)' : 'transparent',
          border: `1px solid ${selected ? 'var(--app-accent)' : 'var(--app-border-strong)'}`,
          color: '#1C1510',
        }}
      >
        {selected && <Check size={13} strokeWidth={3} aria-hidden />}
      </span>
      <span className="min-w-0 flex-1 overflow-hidden">
        <MarqueeText active className="font-medium">
          {account.name}
        </MarqueeText>
        <span className="block text-xs truncate" style={{ color: 'var(--app-text-muted)' }}>
          {institutionName}
        </span>
      </span>
      <span className="shrink-0 text-right tabular-nums">
        <span
          className="block font-financial text-sm font-medium text-[var(--balance-text)] transition-control group-hover/tile:text-[var(--balance-tinted-text)]"
          style={balanceStyle}
        >
          {formatCurrency(account.current_balance, account.currency)}
        </span>
        {account.credit_limit !== null && (
          <span className="block font-financial text-xs" style={{ color: 'var(--app-text-muted)' }}>
            {formatCurrency(account.credit_limit + account.current_balance, account.currency)} avail.
          </span>
        )}
      </span>
    </DisabledReasonButton>
  )
}
