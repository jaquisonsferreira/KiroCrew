import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import type { AccountSpend, AccountUsage } from '../../api/client/telemetry'
import { acpBackendName } from '../../api/acpBackend'
import { Card, CardTitle } from '../../components/ui'
import SimpleSelect from '../../components/SimpleSelect'
import ErrorNotice from '../../components/ErrorNotice'
import { useViewerIsNotOwner } from '../../hooks/sharedCrew/useSharedCrew'
import { fmtDate, fmtDateTime, fmtNumber } from '../../i18n/format'
import { i18nT } from '../../i18n/t'
import { useAppSelector } from '../../store'
import { formatCost } from '../../utils/formatCost'
import { parseLocalDay } from '../telemetryRange'

const providerOf = (id: string) => id.split('/')[0]
const providerName = (id: string) => id === 'unknown' ? i18nT('accountUsage.provider') : acpBackendName({ id })

function sum(rows: AccountSpend[]) {
  return rows.reduce((total, row) => ({
    credits: total.credits + row.credits,
    tokens: total.tokens + row.tokens,
    cost: total.cost + row.cost,
  }), { credits: 0, tokens: 0, cost: 0 })
}

export function accountView(data: AccountUsage, provider: string, account: string) {
  const matches = (id: string) => (!provider || providerOf(id) === provider) && (!account || id === account)
  const days = data.daily.filter(row => matches(row.account)).sort((a, b) => b.day.localeCompare(a.day))
  const switches = data.switches.filter(row => matches(row.from) || matches(row.to))
  return { total: sum(days), days, switches }
}

function Spend({ value }: { value: AccountSpend }) {
  return <span className="flex flex-wrap gap-x-3 tabular-nums">
    {value.credits > 0 && <span>{fmtNumber(value.credits, { maximumFractionDigits: 4 })} {i18nT('pages.overview.usageTab.credits')}</span>}
    {value.tokens > 0 && <span>{fmtNumber(value.tokens)} {i18nT('pages.overview.usageTab.tokens')}</span>}
    {value.cost > 0 && <span>{formatCost(value.cost)}</span>}
    {!value.credits && !value.tokens && !value.cost && <span>{i18nT('accountUsage.empty')}</span>}
  </span>
}

export function AccountUsageCard() {
  const { owner } = useViewerIsNotOwner()
  return owner ? <OwnerUsage /> : null
}

function OwnerUsage() {
  const slot = useAppSelector(state => state.chat.activeSlot) ?? ''
  const { data, error } = useQuery({
    queryKey: ['accountUsage', slot],
    queryFn: () => api.accountUsage(slot),
    staleTime: 30_000,
    refetchInterval: 120_000,
    retry: false,
  })
  return <Card>
    <CardTitle>{i18nT('accountUsage.title')}</CardTitle>
    {error && <ErrorNotice message={error.message} />}
    {data ? <AccountReport data={data} /> : !error && <div className="skeleton h-20 rounded" />}
  </Card>
}

export function AccountReport({ data }: { data: AccountUsage }) {
  const [selectedProvider, setProvider] = useState('')
  const [selectedAccount, setAccount] = useState('')
  const ids = [...new Set([
    ...data.daily.map(row => row.account),
    ...data.switches.flatMap(row => [row.from, row.to]),
    ...(data.active ? [data.active] : []),
  ])]
  const providers = [...new Set(ids.map(providerOf))]
  const provider = providers.includes(selectedProvider) ? selectedProvider : ''
  const options = ids.filter(id => !provider || providerOf(id) === provider)
  const account = options.includes(selectedAccount) ? selectedAccount : ''
  const { total, days, switches } = accountView(data, provider, account)
  const all = i18nT('pages.overview.tokenDailyChart.all')
  function title(id: string) {
    const label = data.labels[id] ?? (id.endsWith('/primary') ? i18nT('accountUsage.primary')
      : id.endsWith('/unknown') ? i18nT('accountUsage.unknown') : `${i18nT('accountUsage.fallback')} ${id.slice(-6)}`)
    return `${providerName(providerOf(id))} · ${label}`
  }
  return <div className="space-y-3 text-[13px]">
    <div className="grid grid-cols-2 gap-2 max-[600px]:grid-cols-1">
      <div className="min-w-0 space-y-1">
        <div className="text-muted">{i18nT('pages.overview.tokenDailyChart.provider')}</div>
        <SimpleSelect aria-label={i18nT('pages.overview.tokenDailyChart.provider')}
          options={['', ...providers]} optionLabels={[all, ...providers.map(providerName)]}
          value={provider} onChange={value => { setProvider(value); setAccount('') }} />
      </div>
      <div className="min-w-0 space-y-1">
        <div className="text-muted">{i18nT('accountUsage.account')}</div>
        <SimpleSelect aria-label={i18nT('accountUsage.account')}
          options={['', ...options]} optionLabels={[all, ...options.map(title)]}
          value={account} onChange={setAccount} />
      </div>
    </div>
    <div className="text-base font-semibold"><Spend value={total} /></div>
    {options.filter(id => !account || id === account).map(id =>
      <div key={id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        <span className="break-all">{title(id)} {id === data.active && <strong className="text-accent">{i18nT('accountUsage.active')}</strong>}</span>
        <Spend value={sum(days.filter(row => row.account === id))} />
      </div>)}
    {days.length > 0 && <details>
      <summary className="cursor-pointer">{i18nT('accountUsage.history')}</summary>
      <div className="max-h-64 overflow-auto">
        {days.map(row => <div className="flex flex-wrap justify-between gap-2 py-1" key={row.day + row.account}>
          <span>{fmtDate(parseLocalDay(row.day))} · {title(row.account)}</span>
          <Spend value={row} />
        </div>)}
      </div>
    </details>}
    {switches.length > 0 && <details>
      <summary className="cursor-pointer">{i18nT('accountUsage.switches')} ({fmtNumber(switches.length)})</summary>
      <div className="max-h-48 overflow-auto">
        {switches.map((row, index) => <div key={row.ts + '-' + index} className="py-1">
          <div>{title(row.from)} → {title(row.to)}</div>
          <div className="text-muted">{fmtDateTime(row.ts)} · {i18nT('accountUsage.limit')}</div>
        </div>)}
      </div>
    </details>}
  </div>
}
