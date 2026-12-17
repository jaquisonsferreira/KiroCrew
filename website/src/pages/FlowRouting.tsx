import { budgetKeys, profileKeys } from './flowLabels'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { EventFlow, FlowBudget, FlowMetrics, RoutePolicy } from '../api/client/config'
import SimpleSelect from '../components/SimpleSelect'
import { Btn, Toggle } from '../components/ui'
import { fmtCurrency, fmtNumber } from '../i18n/format'

const profiles = Object.keys(profileKeys) as RoutePolicy['profile'][]

export function validRouting({ budget, routing, botRoutes }: Pick<EventFlow, 'budget' | 'routing' | 'botRoutes'>) {
  if (budget && (Object.values(budget).some((v) => !Number.isInteger(v) || v <= 0 || v > 100000000)
    || budget.reserveCents > budget.dailyCents || budget.dailyCents > budget.monthlyCents)) return false
  return [routing, ...Object.values(botRoutes ?? {})].every((p) => p?.profile !== 'custom' || !!p.accounts?.length)
}

export function RouteFields({ value, bot, onChange }: {
  value?: RoutePolicy
  bot?: string
  onChange: (value: RoutePolicy | undefined) => void
}) {
  const { t } = useTranslation()
  const [open, toggle] = useState(false)
  const custom = value?.profile === 'custom'
  const fallback = t(bot ? 'flowOps.inherit' : 'flowOps.normal')
  const options = [fallback, ...profiles.map((p) => t(profileKeys[p]))]
  return (
    <details className="rounded-xl border border-border px-3 py-2 text-sm" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">
        {t('flowOps.routing')}{bot && ' · ' + bot}
        <span className="block mt-1 text-muted font-normal">{value ? t(profileKeys[value.profile]) : fallback}</span>
      </summary>
      <div className="grid gap-3 mt-3">
        <SimpleSelect aria-label={t('flowOps.routing')} options={['default', ...profiles]} optionLabels={options}
          value={value?.profile || 'default'} onChange={(selected) => {
            const profile = profiles.find((p) => p === selected)
            onChange(profile ? { profile, ...(profile === 'custom' ? { accounts: [] } : {}) } : undefined)
          }} />
        {value && (
          <>
            <p className="text-muted">{t('flowOps.routeNotice')}</p>
            <div className="flex justify-between items-center gap-2">
              {t('flowOps.balances')}
              <Toggle checked={!!value.balances} onChange={(balances) => onChange({ ...value, balances })} label={t('flowOps.balances')} />
            </div>
            {open && custom && <AccountOrder value={value} onChange={onChange} />}
            <Btn onClick={() => onChange(undefined)}>{fallback}</Btn>
          </>
        )}
      </div>
    </details>
  )
}

function AccountOrder({ value, onChange }: { value: RoutePolicy; onChange: (value: RoutePolicy) => void }) {
  const { t } = useTranslation()
  const { data, isError, isPending } = useQuery({
    queryKey: ['event-flows', 'routes'],
    queryFn: () => api.eventFlows({ op: 'routes' }),
    gcTime: 0,
  })
  const accounts = value?.accounts ?? []
  const routes = data?.routes ?? []
  return (
              <div className="grid gap-2">
                <strong>{t('flowOps.ordered')}</strong>
                {isError ? <p role="alert">{t('flows.error')}</p> : isPending ? '…' : !routes.length && <p>{t('flowOps.noRoute')}</p>}
                {accounts.map((id, index) => (
                  <div className="flex gap-2 justify-between items-center" key={id}>
                    <span className="break-all">{fmtNumber(index + 1)}. {routes.find((item) => item.id === id)?.name || t('flowOps.noRoute')}</span>
                    <Btn onClick={() => onChange({ ...value, accounts: accounts.filter((item) => item !== id) })}>{t('flowOps.removeAccount')}</Btn>
                  </div>
                ))}
                {routes.filter((item) => !accounts.includes(item.id)).map((item) => (
                  <Btn key={item.id} onClick={() => onChange({ ...value, accounts: [...accounts, item.id] })}>
                    <span className="grid text-left whitespace-normal break-all">
                      <strong>+ {item.name}</strong>
                      {item.model && <span>{item.model.split('/').slice(1).join('/')}</span>}
                      {item.inputUsd != null && item.outputUsd != null && (
                        <span>{t('flowOps.million')} · ↓ {usd(item.inputUsd * 1000000)} · ↑ {usd(item.outputUsd * 1000000)}</span>
                      )}
                    </span>
                  </Btn>
                ))}
              </div>
  )
}

export function BudgetFields({ value, onChange }: {
  value?: FlowBudget
  onChange: (value: FlowBudget | undefined) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="rounded-xl border border-border p-3 grid gap-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <strong>{t('flowOps.budget')}</strong>
        <Toggle checked={!!value} label={t('flowOps.budget')}
          onChange={(on) => onChange(on ? { dailyCents: 0, monthlyCents: 0, reserveCents: 0 } : undefined)} />
      </div>
      {value && (
        <>
          {(['dailyCents', 'monthlyCents', 'reserveCents'] as const).map((key) => (
            <label key={key}>
              {t(budgetKeys[key])}
              <input aria-label={t(budgetKeys[key])} type="number" min="0.01" max="1000000" step="0.01" inputMode="decimal"
                className="rounded-lg bg-bg border border-border px-3 py-2 w-full"
                value={value[key] ? value[key] / 100 : ''}
                onChange={(e) => onChange({ ...value, [key]: Math.round(Number(e.target.value) * 100) })} />
            </label>
          ))}
          {!validRouting({ budget: value }) && <p role="alert" className="text-warn-text">{t('flowOps.budgetError')}</p>}
          <p className="text-muted">{t('flowOps.budgetHint')}</p>
        </>
      )}
    </div>
  )
}

export function usd(amount: number) {
  return fmtCurrency(amount, 'USD', { maximumFractionDigits: 6 })
}

export function TurnMetrics({ value }: { value: FlowMetrics }) {
  const { t } = useTranslation()
  return (
    <div className="grid gap-1 text-sm">
      <span className="break-all">{[value.backend, value.account, value.model].filter(Boolean).join(' · ')}</span>
      {(value.input !== undefined || value.output !== undefined) && <span>{t('flowOps.tokens')} · ↓ {fmtNumber(value.input || 0)} · ↑ {fmtNumber(value.output || 0)}</span>}
      {value.credits !== undefined && <span>{fmtNumber(value.credits)} {t('flowOps.credits')}</span>}
      <span>{value.costSource && value.costUsd !== undefined ? t(value.costSource === 'provider' ? 'flowOps.provider' : 'flowOps.catalog') + ' · ' + usd(value.costUsd) : t('flowOps.unknown')}</span>
    </div>
  )
}
