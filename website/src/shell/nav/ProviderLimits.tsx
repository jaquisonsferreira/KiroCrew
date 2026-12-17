import { OpenRouterMeter } from '../../pages/developer/OpenRouterCard'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { api } from '../../api/client'
import { acpBackendName } from '../../api/acpBackend'
import type { AccountBackend, AccountReading, AccountWindow } from '../../api/client/config'
import { HarnessLogo } from '../../components/HarnessLogo'
import type { KiroAccountUsage } from '../../components/KiroAccountModal'
import { OverlayPortal, useCloseWhenCrewHidden, useLocalCrewHidden } from '../../components/overlayRoot'
import { Btn } from '../../components/ui'
import { useViewerIsNotOwner } from '../../hooks/sharedCrew/useSharedCrew'
import { useHoverIntent } from '../../hooks/useHoverIntent'
import { fmtCurrency, fmtDateTime, fmtPercent } from '../../i18n/format'
import { i18nT } from '../../i18n/t'
import { useAppSelector } from '../../store'

function current(w: AccountWindow, now: number): boolean {
  return Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && (w.resetsAt === null || w.resetsAt * 1000 > now)
}

export function remaining(windows: AccountWindow[], now: number): number | null {
  const values = windows.filter(w => current(w, now)).map(w => Math.max(0, 100 - w.usedPercent))
  return values.length ? Math.min(...values) : null
}

function percent(value: number): string {
  return fmtPercent(value / 100, { maximumFractionDigits: 1 })
}

function left(value: number | null): string {
  return value === null ? i18nT('pages.overview.planLimits.summary_no_reading')
    : i18nT('providerLimits.remaining', { percent: percent(value) })
}

function period(minutes: number): string {
  if (minutes === 0) return i18nT('pages.developer.kiroAccountCredits.title')
  if (minutes % 1440 === 0) return i18nT('pages.overview.planLimits.window_days', { days: minutes / 1440 })
  if (minutes % 60 === 0) return i18nT('pages.overview.planLimits.window_hours', { hours: minutes / 60 })
  return i18nT('pages.overview.planLimits.window_minutes', { minutes })
}

function tone(value: number | null): string {
  if (value === null) return 'text-muted'
  return value <= 10 ? 'text-danger' : value <= 30 ? 'text-warn' : 'text-ok'
}

function Meter({ backend, value, collapsed }: { backend: string; value: number | null; collapsed: boolean }) {
  return <>
    <span className="relative grid h-7 w-7 shrink-0 place-items-center">
      <svg viewBox="0 0 32 32" className="absolute inset-0 h-full w-full -rotate-90" fill="none" aria-hidden="true">
        <circle cx="16" cy="16" r="14" stroke="var(--border-strong)" strokeWidth="2.5" pathLength="100" strokeDasharray={value === null ? '4 6' : undefined} />
        {value !== null && value > 0 && <circle cx="16" cy="16" r="14" className={tone(value)} stroke="currentColor"
          strokeWidth="2.5" pathLength="100" strokeLinecap="round" strokeDasharray={`${value} 100`} />}
      </svg>
      <HarnessLogo id={backend} size={15} />
    </span>
    {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{acpBackendName({ id: backend })}</span>}
    <span className={`font-medium tabular-nums ${collapsed ? 'text-[10px] leading-3' : 'text-[12px]'} ${value === null || value <= 30 ? tone(value) : 'text-text'}`}>
      {value === null ? '—' : percent(value)}
    </span>
  </>
}

function Profile({ account, now }: { account: AccountReading; now: number }) {
  const windows = account.windows.filter(w => current(w, now))
  return (
    <div className="space-y-2 border-t border-border py-3 last:pb-0">
      <div className="flex items-center gap-2 text-[13px] font-medium">
        {account.selected && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
        <span aria-current={account.selected || undefined} className="break-words [overflow-wrap:anywhere]">
          {account.primary ? [account.label, i18nT('providerLimits.primary')].filter(Boolean).join(' · ') : account.label ?? i18nT('providerQueue.local')}
        </span>
      </div>
      {!windows.length && <div className="text-[12px] text-muted">{left(null)}</div>}
      {windows.map((w, i) => {
        const value = Math.max(0, 100 - w.usedPercent)
        return <div key={i} className="space-y-1 text-[12px]">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span>{period(w.minutes)}</span>
            <span className="font-medium tabular-nums">{left(value)}</span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-border" aria-hidden="true">
            <div className={`h-full rounded-full bg-current ${tone(value)}`} style={{ width: `${value}%` }} />
          </div>
          <div className="text-muted">{w.resetsAt === null ? i18nT('pages.overview.planLimits.reset_unknown')
            : i18nT('pages.overview.planLimits.resets_at', { time: fmtDateTime(w.resetsAt * 1000) })}</div>
        </div>
      })}
    </div>
  )
}

function triggerStyle(collapsed: boolean): string {
  return `w-full min-w-0 rounded-lg border-0 ${collapsed ? 'flex-col justify-center gap-0.5 px-0 py-1' : 'gap-2.5 px-2 py-1.5'}`
}

function AccountMeter({ backend, collapsed, now }: { backend: AccountBackend; collapsed: boolean; now: number }) {
  const slot = useAppSelector(state => state.chat.activeSlot) ?? ''
  const hidden = useLocalCrewHidden()
  const refresh = useRef(false)
  const query = useQuery({
    queryKey: ['accountLimits', backend, slot],
    queryFn: () => {
      const force = refresh.current
      refresh.current = false
      return api.accountLimits(backend, slot, force)
    },
    enabled: !hidden,
    retry: false,
    staleTime: 30_000,
    gcTime: 300_000,
    refetchInterval: 300_000,
    refetchIntervalInBackground: false,
  })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const menu = useHoverIntent({ triggerRef, surfaceRef })
  const id = useId()
  useCloseWhenCrewHidden(menu.open, menu.close)
  useEffect(() => {
    if (menu.openedBy === 'keyboard') surfaceRef.current?.focus()
  }, [menu.openedBy])
  const rows = query.data?.accounts ?? []
  if (!rows.length || !rows.some(row => row.windows.length || !row.primary)) return null
  const selected = rows.find(row => row.selected)
  const value = query.isError ? null : remaining(selected?.windows ?? [], now)
  const name = acpBackendName({ id: backend })
  const rect = menu.open ? triggerRef.current?.getBoundingClientRect() : null
  const width = Math.min(312, window.innerWidth - 24)
  return <>
    <Btn type="button" ref={triggerRef} className={triggerStyle(collapsed)} aria-label={`${name} · ${left(value)}`}
      aria-expanded={menu.open} aria-haspopup="dialog" aria-controls={menu.open ? id : undefined}
      {...menu.triggerProps} onClick={menu.open ? menu.close : menu.openNow}>
      <Meter backend={backend} value={value} collapsed={collapsed} />
    </Btn>
    {rect && <OverlayPortal>
      <div role="dialog" id={id} aria-label={i18nT('pages.overview.planLimits.details_label', { provider: name })}
        ref={surfaceRef} tabIndex={-1} {...menu.surfaceProps}
        className="fixed z-[100] overflow-y-auto overscroll-contain rounded-xl border border-border bg-card p-4 text-text shadow-xl"
        style={{ width, left: Math.min(rect.right + 12, window.innerWidth - width - 12),
          bottom: Math.max(12, window.innerHeight - rect.bottom), maxHeight: Math.max(140, rect.bottom - 12) }}>
        <div className="mb-2 flex items-center gap-2 text-[14px] font-semibold">
          <HarnessLogo id={backend} size={18} />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <Btn type="button" className="p-1.5" busy={query.isFetching} aria-label={i18nT('providerLimits.refresh')}
            onClick={() => { refresh.current = true; void query.refetch() }}>
            <RefreshCw size={14} aria-hidden="true" className={query.isFetching ? 'animate-spin' : ''} />
          </Btn>
        </div>
        {query.isError ? <p role="alert">{i18nT('pages.sessionsTab.could_not_refresh')}</p>
          : rows.map((account, index) => <Profile key={index} account={account} now={now} />)}
      </div>
    </OverlayPortal>}
  </>
}

export function ProviderLimits({ collapsed, kiro, onKiro }: {
  collapsed: boolean
  kiro: KiroAccountUsage
  onKiro: () => void
}) {
  const { owner } = useViewerIsNotOwner()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  if (!owner) return null
  let balance: number | null = null
  if (kiro && typeof kiro === 'object' && 'limit' in kiro && !kiro.stale) {
    const total = kiro.bonusCredits.reduce((sum, grant) => sum + grant.total, kiro.limit)
    const used = kiro.bonusCredits.reduce((sum, grant) => sum + grant.used, kiro.used)
    if (total > 0) balance = Math.max(0, Math.min(100, 100 * (1 - used / total)))
  }
  return <div className="flex min-w-0 flex-col gap-0.5 empty:hidden" data-testid="provider-limits">
    <AccountMeter backend="kiro" collapsed={collapsed} now={now} />
    <AccountMeter backend="kas" collapsed={collapsed} now={now} />
    <AccountMeter backend="codex" collapsed={collapsed} now={now} />
    <AccountMeter backend="claude" collapsed={collapsed} now={now} />
    <ProviderBalance collapsed={collapsed} />
    {balance !== null && <Btn type="button" className={triggerStyle(collapsed)} onClick={onKiro}
      aria-label={`${acpBackendName({ id: 'kas' })} · ${left(balance)}`}>
      <Meter backend="kas" value={balance} collapsed={collapsed} />
    </Btn>}
  </div>
}

function ProviderBalance({ collapsed }: { collapsed: boolean }) {
  const slot = useAppSelector(state => state.chat.activeSlot) ?? ''
  const hidden = useLocalCrewHidden()
  const { data } = useQuery({
    queryKey: ['opencode', 'balance', slot],
    queryFn: () => api.openCodeBalance(slot),
    enabled: !hidden,
    retry: false,
    staleTime: 60_000,
    refetchInterval: 300_000,
  })
  if (!data) return null
  if (!data.name) return <OpenRouterMeter collapsed={collapsed} />
  const amount = data.remaining ?? data.usage
  const value = amount == null ? '—' : fmtCurrency(amount, data.currency ?? 'USD', { minimumFractionDigits: 2, maximumFractionDigits: amount > 0 && amount < 0.01 ? 6 : 2 })
  const text = data.remaining == null && data.usage != null ? i18nT('openRouter.spent', { value }) : value
  const title = [data.name, data.provider, amount == null ? i18nT('openRouter.unavailable') : text].join(' · ')
  return <div title={title} className={`flex min-w-0 items-center gap-1 py-1 tabular-nums ${collapsed ? 'flex-col text-[10px]' : 'text-[13px]'}`}>
    <span className="min-w-0 truncate">{collapsed ? data.name.slice(0, 2) : data.name}</span>
    <span>{text}</span>
  </div>
}
