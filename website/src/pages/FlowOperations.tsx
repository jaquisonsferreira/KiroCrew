import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Monitor } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { EventFlow, EventFlowResponse } from '../api/client/config'
import ErrorNotice from '../components/ErrorNotice'
import { BotComputer } from '../components/crew/BotComputer'
import CrewAvatar from '../components/CrewAvatar'
import { Btn } from '../components/ui'
import { compareText, fmtDateTime, fmtNumber, fmtUnit } from '../i18n/format'
import { includesFolded } from '../utils/fuzzyMatch'
import { flowLabelKey } from './flowLabels'
import { FlowRunSummary } from './FlowRunSummary'
import { RunSteps } from './FlowSteps'
import { TurnMetrics, usd } from './FlowRouting'

type Props = {
  data: EventFlowResponse
  edit: (flow: EventFlow) => void
  refresh: () => Promise<void>
  initialBot?: string
}

export function FlowOperations({ data, edit, refresh, initialBot }: Props) {
  const { t } = useTranslation()
  const [filter, search] = useState('')
  const [expanded, expand] = useState(initialBot || '')
  const [desktop, watch] = useState('')
  const { data: report, isError, refetch } = useQuery({
    queryKey: ['event-flows', 'operations'],
    queryFn: () => api.eventFlows({ op: 'operations' }),
    refetchInterval: 5000,
    gcTime: 0,
  })
  if (isError) return <ErrorNotice message={t('flows.error')} />
  const live = report?.operations
  if (!live) return <p role="status">{t('flowOps.loading')}</p>
  const flows = new Map(data.flows.map((flow) => [flow.id, flow]))
  const queue = data.runs.filter((run) => live.attention.includes(run.id))
  const query = filter.trim()
  const rows = Object.entries(live.bots)
    .filter(([bot]) => data.bots[bot] && (!query || includesFolded(data.bots[bot], query)))
    .sort(([a, first], [b, second]) =>
      Number(second.busy) - Number(first.busy) || second.queued - first.queued || compareText(data.bots[a], data.bots[b]),
    )
  const bots = Object.values(live.bots)
  const totals = [
    [t('flowOps.busy'), bots.filter((item) => item.busy).length],
    [t('flowOps.queued'), live.queued ?? 0],
    [t('flowOps.attention'), live.attention.length],
  ] as const
  return (
    <section className="grid gap-4 min-w-0">
      <div className="grid sm:grid-cols-3 rounded-xl border border-border bg-card divide-y sm:divide-y-0 sm:divide-x divide-border">
        {totals.map(([name, count]) => (
          <div className="flex justify-between items-center px-4 py-3 gap-3" key={name}>
            <span className="text-muted">{name}</span>
            <strong className="text-xl tabular-nums">{fmtNumber(count)}</strong>
          </div>
        ))}
      </div>
      {queue.length > 0 && (
        <div className="grid gap-2">
          <h2 className="font-semibold">{t('flowOps.pendingReviews')}</h2>
          {queue.map((run) => (
            <details key={run.id} className="group/run bg-card border border-border px-4 py-3 rounded-xl">
              <FlowRunSummary run={run} name={flows.get(run.flow)?.name} attention />
              <RunSteps run={run} refresh={async () => { await refresh(); await refetch() }} />
            </details>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">{t('flowOps.botsDay')}</h2>
        <input type="search" className="rounded-lg bg-bg border border-border px-3 py-2 max-w-full"
          value={filter} onChange={(event) => search(event.target.value)}
          placeholder={t('flowOps.findBot')} aria-label={t('flowOps.findBot')} />
      </div>
      {!rows.length && <p className="text-muted">{t('flows.noBot')}</p>}
      <div className="divide-y divide-border min-w-0">
        {rows.map(([id, item]) => {
          const name = data.bots[id]
          const open = id === expanded
          const latest = item.activity[0]?.metrics
          const cost = item.costUsd === undefined ? t('flowOps.unknown') : usd(item.costUsd)
          return (
            <section key={id} className="py-3 grid gap-3 min-w-0">
              <div className="grid sm:grid-cols-[minmax(0,2fr)_1fr_1fr_1fr] items-center gap-3">
                <Btn aria-expanded={open} onClick={() => expand(open ? '' : id)} className="min-w-0 justify-start">
                  {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  <CrewAvatar seed={name} size={28} />
                  <span className="text-left truncate">
                    <strong className="block truncate">{name}</strong>
                    <span className={item.busy ? 'text-ok-text' : 'text-muted'}>{t(item.busy ? 'flowOps.busyBot' : 'flowOps.ready')}</span>
                  </span>
                </Btn>
                {!item.attempts && !item.current && !item.queued ? (
                  <span className="sm:col-span-3 text-muted">{t('flowOps.noTurns')}</span>
                ) : <>
                <div className="grid min-w-0">
                  <span className="truncate">{flows.get(item.current ?? '')?.name || latest?.model || latest?.account || '—'}</span>
                  <span className="text-muted">{t('flows.queued')} · {fmtNumber(item.queued)}</span>
                </div>
                <div className="grid">
                  <span>{fmtNumber(item.attempts)} {t('flowOps.attempts')}</span>
                  <span className="text-muted">{fmtNumber(item.tokens)} {t('flowOps.tokens')}</span>
                </div>
                <div className="grid">
                  <span>{cost}</span>
                  {!!item.estimated && <span className="text-muted">{t('flowOps.catalog')}</span>}
                  {!!item.unknown && item.costUsd !== undefined && <span className="text-muted">{t('flowOps.incomplete')}</span>}
                  {!!item.credits && <span>{fmtNumber(item.credits)} {t('flowOps.credits')}</span>}
                </div>
                </>}
              </div>
              {open && (
                <div className="rounded-xl bg-card border border-border p-4 grid gap-4 min-w-0">
                  <div className="flex gap-2 flex-wrap items-center justify-between">
                    <span>{t('flowOps.next')} · {item.next ? fmtDateTime(item.next * 1000) : '—'}</span>
                    <Btn aria-expanded={desktop === id} onClick={() => watch(desktop === id ? '' : id)}>
                      <Monitor size={16} /> {t('botDesktop.tab')}
                    </Btn>
                  </div>
                  {desktop === id && <BotComputer key={id} name={name} compact />}
                  <div className="flex gap-2 flex-wrap">
                    {!item.flows.length && <span className="text-muted">{t('flows.noFlows')}</span>}
                    {item.flows.map((key) => {
                      const flow = flows.get(key)
                      return flow && <Btn key={key} onClick={() => edit(flow)}>{flow.name}</Btn>
                    })}
                  </div>
                  {item.activity.map((turn, index) => (
                    <div className="border-t border-border pt-3 grid sm:grid-cols-2 gap-2" key={turn.run + '-' + turn.node + '-' + turn.started + '-' + index}>
                      <div>
                        <strong>#{fmtNumber(turn.run)} · {t('flows.step')} {fmtNumber(turn.node - 1)} · {t(flowLabelKey(turn.status))}</strong>
                        <p className="text-muted">{fmtDateTime(turn.started * 1000)}</p>
                        {turn.metrics.firstVisibleMs !== undefined && <p>{t('flowOps.firstText')} · {fmtUnit(turn.metrics.firstVisibleMs, 'millisecond')}</p>}
                      </div>
                      <TurnMetrics value={turn.metrics} />
                    </div>
                  ))}
                </div>
              )}
            </section>
          )
        })}
      </div>
    </section>
  )
}
