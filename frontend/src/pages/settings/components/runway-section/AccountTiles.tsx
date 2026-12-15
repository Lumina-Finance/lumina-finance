import type { CSSProperties } from 'react'
import { Archive, Check } from 'lucide-react'
import type { AccountsOverview } from '@/api/accounts'
import MarqueeText from '@/components/display/MarqueeText'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { useMoneyFormatters } from '@/hooks/useMoneyFormatters'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import { getColorOnAccentTint, getSignedAmountColor } from '@/utils/negativeAmount'
import { humanizeAccountType } from '@/utils/formatAccountType'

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
    <div className="settings-choice app-marquee-trigger" style={{ opacity: 0.6 }}>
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
 * Renders an eligible runway account as a selectable row inside its bank's group, so it names the account's type
 * rather than the bank the group already names
 */
export function RunwayAccountTile({ account, selected, onToggle }: RunwayAccountTileProps) {
  const { formatCurrency } = useMoneyFormatters()
  const readOnlyReason = useReadOnlyReason()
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
      className="settings-choice group/tile app-marquee-trigger"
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
          {account.account_type ? humanizeAccountType(account.account_type) : ''}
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
