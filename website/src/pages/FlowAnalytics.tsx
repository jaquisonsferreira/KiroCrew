import { budgetKeys, flowLabelKey } from './flowLabels'
import { useQuery } from '@tanstack/react-query'
import { ChartColumn, ChevronLeft, ChevronRight } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { EventFlow, EventFlowResponse, FlowAnalysis, FlowOutcomes, FlowTotals } from '../api/client/config'
import ErrorNotice from '../components/ErrorNotice'
import SimpleSelect from '../components/SimpleSelect'
import { Btn, Card, EmptyState, PanelSectionHeader, StatCard } from '../components/ui'
import { useContainerWidth } from '../hooks/useContainerWidth'
import { useScrollEdges } from '../hooks/useScrollEdges'
import { revealChip } from './chat/sidePanelReveal'
import { fmtDateTime, fmtElapsed, fmtNumber, fmtUnit } from '../i18n/format'
import { usd } from './FlowRouting'

const periods = [1, 7, 30] as const
const periodKeys = { 1: 'flowOps.period1', 7: 'flowOps.period7', 30: 'flowOps.period30' } as const
const groupKeys = { bots: 'flowOps.by_bots', flows: 'flowOps.by_flows', accounts: 'flowOps.by_accounts' } as const
const groupings = ['bots', 'flows', 'accounts'] as const

function latency(value: number | null) {
  if (value === null) return '—'
  return value >= 1000 ? fmtElapsed(value) : fmtUnit(value, 'millisecond', { maximumFractionDigits: 1 })
}

function CallSummary({ metrics }: { metrics: FlowTotals }) {
  const { t } = useTranslation()
  const fields = [
    ['flowOps.sim_turns', fmtNumber(metrics.attempts)],
    ['flowOps.reportedCost', metrics.reported ? usd(metrics.reportedUsd) : '—'],
    ['flowOps.estimatedCost', metrics.estimated ? usd(metrics.estimatedUsd) : '—'],
    ['flowOps.unpricedCalls', fmtNumber(metrics.unknown)],
  ] as const
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {fields.map(([label, value]) => (
        <StatCard key={label} label={t(label)} value={value} className="flex flex-col justify-between [overflow-wrap:anywhere]" />
      ))}
    </div>
  )
}

function Details({ metrics }: { metrics: FlowTotals }) {
  const { t } = useTranslation()
  const fields = [
    [t('flowOps.provider'), metrics.reported ? usd(metrics.reportedUsd) : '—'],
    [t('flowOps.catalog'), metrics.estimated ? usd(metrics.estimatedUsd) : '—'],
    [t('flowOps.unpricedCalls'), fmtNumber(metrics.unknown)],
    [t('flowOps.credits'), fmtNumber(metrics.credits, { maximumFractionDigits: 4 })],
    [t('flowOps.tokens'), fmtNumber(metrics.tokens)],
    [t('flowOps.cached'), fmtNumber(metrics.cached)],
    [t('flowOps.median'), latency(metrics.medianFirstMs)],
    [t('flowOps.p95'), latency(metrics.p95FirstMs)],
    [t('flowOps.measured'), fmtNumber(metrics.visible)],
    [t('flowOps.turnTime'), fmtElapsed(metrics.durationMs)],
    [t('flowOps.limit'), fmtNumber(metrics.quota)],
    [t('flowOps.partial'), fmtNumber(metrics.degraded)],
  ]
  return (
    <dl className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 py-3">
      {fields.map(([label, value]) => (
        <div key={label} className="flex flex-wrap items-baseline justify-between gap-1">
          <dt className="text-muted">{label}</dt>
          <dd className="tabular-nums font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function RunCounts({ runs }: { runs: FlowOutcomes }) {
  const { t } = useTranslation()
  return (
    <dl className="flex flex-wrap gap-x-4 gap-y-1">
      {(['completed', 'active', 'failed', 'rejected'] as const).map((field) => (
        <div key={field} className="flex items-center gap-1.5">
          <dt className="text-muted">{t(field === 'active' ? 'flowOps.inProgress' : flowLabelKey(field))}</dt>
          <dd className={field === 'failed' && runs.failed ? 'text-warn-text font-semibold' : 'font-medium'}>{fmtNumber(runs[field])}</dd>
        </div>
      ))}
    </dl>
  )
}

type TrendMetric = 'attempts' | 'tokens'

function ActivityBars({ report, metric, selected, pick }: {
  report: FlowAnalysis
  metric: TrendMetric
  selected: number | undefined
  pick: (index: number | undefined) => void
}) {
  const { t } = useTranslation()
  const { series } = report
  const current = selected === undefined ? undefined : series[selected]
  const start = current?.start ?? report.since
  const end = current?.end ?? report.until
  const [measure, width] = useContainerWidth<HTMLDivElement>()
  const [watch, edges, recheck] = useScrollEdges<HTMLDivElement>()
  const overflow = edges.left || edges.right
  const chart = useRef<HTMLDivElement | null>(null)
  const [cursor, setCursor] = useState(series.length - 1)
  const max = Math.max(1, ...series.map((row) => row.metrics[metric]))

  const attach = useCallback((el: HTMLDivElement | null) => {
    chart.current = el
    measure(el)
    watch(el)
  }, [measure, watch])

  useLayoutEffect(() => {
    const strip = chart.current
    const bar = strip?.children.item(cursor)
    if (strip && bar instanceof HTMLElement) revealChip(strip, bar, true)
    recheck()
  }, [cursor, width, recheck])

  function move(event: KeyboardEvent<HTMLButtonElement>, position: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = Math.max(0, position - 1); break
      case 'ArrowRight': next = Math.min(series.length - 1, position + 1); break
      case 'Home': next = 0; break
      case 'End': next = series.length - 1; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    const bar = chart.current?.children.item(next)
    if (bar instanceof HTMLElement) bar.focus({ preventScroll: true })
  }

  function page(direction: -1 | 1) {
    const strip = chart.current
    if (strip) strip.scrollLeft += direction * strip.clientWidth * 0.8
  }

  return (
    <div className="my-3 grid min-w-0 gap-2">
      <div ref={attach} role="toolbar" aria-label={t('flowOps.activity')}
        className="flex h-28 items-end gap-1 overflow-x-auto overscroll-x-contain border-b border-border">
        {series.map((entry, i) => {
          const height = entry.metrics[metric] / max
          const label = fmtDateTime(entry.start * 1000) + ' · ' + fmtNumber(entry.metrics[metric])
          return (
            <Btn key={i} aria-label={label} title={label} aria-pressed={i === selected}
              tabIndex={cursor === i ? 0 : -1} onFocus={() => setCursor(i)}
              onKeyDown={(event) => move(event, i)}
              onClick={() => { setCursor(i); pick(i === selected ? undefined : i) }}
              className="group h-full min-w-6 flex-1 items-end justify-center rounded-none border-0 p-0 hover:bg-accent-subtle focus-visible:ring-inset pointer-coarse:min-w-11">
              <span className={'w-full max-w-20 rounded-t bg-accent transition-opacity group-hover:opacity-100 motion-reduce:transition-none ' +
                (selected === undefined || selected === i ? 'opacity-90' : 'opacity-35')}
                style={{ height: height ? Math.max(3, height * 95) + '%' : '1px' }} />
            </Btn>
          )
        })}
      </div>
      <div className="flex items-center justify-between gap-2">
        {overflow && (
          <Btn className="min-h-11 min-w-11 justify-center" aria-label={t('flowOps.earlierIntervals')} disabled={!edges.left} onClick={() => page(-1)}>
            <ChevronLeft size={16} />
          </Btn>
        )}
        <div role="status" aria-live="polite" className={'flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 ' +
          (overflow ? 'flex-col text-center' : 'justify-between')}>
          <strong className="tabular-nums break-words">
            {t(metric === 'attempts' ? 'flowOps.sim_turns' : 'flowOps.tokens')} · {fmtNumber((current?.metrics ?? report.totals)[metric])}
          </strong>
          <div className="flex flex-wrap justify-center gap-x-1 text-muted">
            <span>{fmtDateTime(start * 1000)}</span>
            <span>– {fmtDateTime(end * 1000)}</span>
          </div>
        </div>
        {overflow && (
          <Btn className="min-h-11 min-w-11 justify-center" aria-label={t('flowOps.laterIntervals')} disabled={!edges.right} onClick={() => page(1)}>
            <ChevronRight size={16} />
          </Btn>
        )}
      </div>
    </div>
  )
}

function Trend({ report }: { report: FlowAnalysis }) {
  const { t } = useTranslation()
  const [metric, choose] = useState<TrendMetric>('attempts')
  const [index, pick] = useState<number>()
  const selected = index === undefined ? undefined : report.series[index]
  return (
    <Card className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-base font-semibold">{t('flowOps.activity')}</strong>
        <div className="flex gap-1">
          {(['attempts', 'tokens'] as const).map((key) => (
            <Btn key={key} aria-pressed={metric === key} className={metric === key ? 'bg-accent-subtle text-accent' : ''}
              onClick={() => choose(key)}>{t(key === 'attempts' ? 'flowOps.sim_turns' : 'flowOps.tokens')}</Btn>
          ))}
        </div>
      </div>
      <ActivityBars report={report} metric={metric} selected={index} pick={pick} />
      <Details metrics={selected?.metrics ?? report.totals} />
    </Card>
  )
}

type Props = { data: EventFlowResponse; edit: (flow: EventFlow) => void }

function Budgets({ report, data, edit }: Props & { report: FlowAnalysis }) {
  const { t } = useTranslation()
  if (!report.budgets.length) return null
  return (
    <section className="grid gap-3">
      <PanelSectionHeader label={t('flowOps.budgetNow')} count={report.budgets.length} />
      {report.budgets.map((budget) => {
        const flow = data.flows.find((entry) => entry.id === budget.flow)
        const available = Math.min(budget.dailyUsd - budget.dayUsd, budget.monthlyUsd - budget.monthUsd)
        return (
          <div className="grid gap-3 sm:grid-cols-3 items-center" key={budget.flow}>
            <div className="min-w-0">
              <Btn className="max-w-full border-0 px-0 text-accent" disabled={!flow} onClick={() => flow && edit(flow)}>
                <span className="truncate">{flow?.name ?? budget.flow}</span><ChevronRight size={14} />
              </Btn>
              {available + 1e-9 < budget.reserveUsd && <p className="text-warn-text">{t('flowOps.budgetStop')}</p>}
            </div>
            {([['dailyCents', budget.dayUsd, budget.dailyUsd], ['monthlyCents', budget.monthUsd, budget.monthlyUsd]] as const).map(([label, used, total]) => {
              const percent = Math.min(100, used / total * 100)
              return (
                <div key={label} className="grid gap-2">
                  <div className="flex flex-wrap justify-between gap-1">
                    <span className="text-muted">{t(budgetKeys[label])}</span>
                    <span className="tabular-nums">{usd(used)} / {usd(total)}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-bg-hover">
                    <div className={'h-full rounded-full ' + (percent >= 90 ? 'bg-warn' : 'bg-accent')} style={{ width: percent + '%' }} />
                  </div>
                </div>
              )
            })}
          </div>
        )
      })}
      <span className="text-muted">{t('flowOps.reserved')}</span>
    </section>
  )
}

function Breakdown({ data, report }: { data: EventFlowResponse; report: FlowAnalysis }) {
  const { t } = useTranslation()
  const [group, pick] = useState<typeof groupings[number]>(report.bots.length ? 'bots' : 'flows')
  const rows = [...report[group]].sort((a, b) => b.metrics.attempts - a.metrics.attempts)
  return (
    <section className="grid min-w-0 gap-2">
      <div className="flex flex-wrap gap-1">
        {groupings.map((key) => <Btn key={key} onClick={() => pick(key)} aria-pressed={key === group}
          className={key === group ? 'bg-accent-subtle text-accent' : ''}>{t(groupKeys[key])}</Btn>)}
      </div>
      {!rows.length && <p className="py-3 text-muted">{t('flowOps.noTurns')}</p>}
      {rows.map((row) => {
        const name = 'account' in row ? [row.backend, row.account, row.model].filter(Boolean).join(' · ') || t('flowOps.missingAttribution')
          : 'runs' in row ? data.flows.find((flow) => flow.id === row.id)?.name : data.bots[row.id]
        const m = row.metrics
        return (
          <details key={group + row.id} className="border-b border-border py-2">
            <summary className="cursor-pointer">
              <strong className="break-all">{name ?? row.id}</strong>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-muted">
                {'runs' in row ? (
                  <>
                    <span>{t('flows.completed')} · {fmtNumber(row.runs.completed)}</span>
                    {row.runs.active > 0 && <span>{t('flowOps.inProgress')} · {fmtNumber(row.runs.active)}</span>}
                    {row.runs.failed > 0 && <span className="text-warn-text">{t('flows.failed')} · {fmtNumber(row.runs.failed)}</span>}
                  </>
                ) : (['completed', 'degraded', 'running', 'failed', 'interrupted'] as const).map((state) => (
                  m[state] > 0 && <span key={state}>{t(flowLabelKey(state))} · {fmtNumber(m[state])}</span>
                ))}
                <span>{t('flowOps.sim_turns')} · {fmtNumber(m.attempts)}</span>
                {m.reported > 0 && <span>{t('flowOps.provider')} · {usd(m.reportedUsd)}</span>}
                {m.estimated > 0 && <span>{t('flowOps.catalog')} · {usd(m.estimatedUsd)}</span>}
                {m.unknown > 0 && <span>{t('flowOps.unpricedCalls')} · {fmtNumber(m.unknown)}</span>}
              </div>
            </summary>
            {'runs' in row && <RunCounts runs={row.runs} />}
            <Details metrics={m} />
          </details>
        )
      })}
    </section>
  )
}

export function FlowAnalytics({ data, edit }: Props) {
  const { t } = useTranslation()
  const [days, setDays] = useState<number>(7)
  const [filter, setFilter] = useState('')
  const flows = data.flows.filter((item) => item.id && item.source !== 'sketch')
  const flowId = flows.some((item) => item.id === filter) ? filter : ''
  const query = useQuery({
    queryKey: ['event-flows', 'analytics', days, flowId],
    queryFn: () => api.eventFlows({ op: 'analytics', days, flowId }),
    gcTime: 0,
    refetchInterval: 60000,
  })
  const report = query.data?.analytics
  const metrics = report?.totals
  const hasRuns = report && Object.values(report.runs).some((value) => value > 0)
  return (
    <div className="grid min-w-0 gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="w-full min-w-0 sm:max-w-72">
          <SimpleSelect aria-label={t('flowOps.allFlows')} options={['', ...flows.map((flow) => flow.id ?? '')]}
            optionLabels={[t('flowOps.allFlows'), ...flows.map((flow) => flow.name)]} value={flowId} onChange={setFilter} />
        </div>
        <div className="flex flex-wrap gap-1">
          {periods.map((window) => (
            <Btn key={window} aria-pressed={days === window} className={days === window ? 'text-accent bg-accent-subtle' : ''}
              onClick={() => setDays(window)}>{t(periodKeys[window])}</Btn>
          ))}
        </div>
      </div>
      {query.isError ? <ErrorNotice message={t('flows.error')} /> : !report || !metrics ? <p role="status">{t('flowOps.loading')}</p> : (
        <>
          {!metrics.attempts && !hasRuns ? <EmptyState icon={<ChartColumn />} title={t('flowOps.emptyPeriod')} /> : (
            <>
              <PanelSectionHeader label={t('flowOps.flowResults')} />
              <RunCounts runs={report.runs} />
              <CallSummary metrics={metrics} />
              {!!metrics.attempts && <Trend key={'trend-' + days + flowId} report={report} />}
              <Breakdown key={'breakdown-' + days + flowId} data={data} report={report} />
            </>
          )}
          <Budgets data={data} edit={edit} report={report} />
        </>
      )}
    </div>
  )
}
