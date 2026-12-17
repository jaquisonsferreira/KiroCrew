import { useState } from 'react'
import { DECISIONS_FLOW_POINT } from './decisionsPreview'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '../../api/client'
import type { DecisionBenchmark } from '../../api/client/decisions'
import { useConfirm } from '../../components/ConfirmDialog'
import { Btn, Toggle } from '../../components/ui'
import ErrorNotice from '../../components/ErrorNotice'
import { fmtNumber, fmtUnit } from '../../i18n/format'

const resultKeys = {
  correct: 'flowOps.result_correct',
  incorrect: 'flowOps.result_incorrect',
  timeout: 'flowOps.result_timeout',
  error: 'flowOps.result_error',
} as const satisfies Record<DecisionBenchmark['cases'][number]['outcome'], string>

type Props = {
  active: string
  endpoint: string
  points: string[]
  local: boolean
  allowed: boolean
  disabled?: boolean
}

export function DecisionRouting({ active, endpoint, points, local, allowed, disabled }: Props) {
  const { t } = useTranslation()
  const hostedName = t('flowOps.hostedModel')
  const client = useQueryClient()
  const { confirm, confirmDialog } = useConfirm()
  const [draft, setDraft] = useState(points)
  const targets = useQuery({
    queryKey: ['decisionDestinations', endpoint, allowed],
    queryFn: () => api.decisionDestinations(endpoint),
    enabled: local && (allowed || points.length > 0),
    gcTime: 0,
    retry: false,
  })
  const hosted = targets.data?.hosted ?? ''
  const [reports, setReports] = useState<Record<string, DecisionBenchmark>>({})
  const labels: Record<string, string> = {
    [DECISIONS_FLOW_POINT]: t('flowOps.decision'),
    'skills.select': t('pages.developer.featurePreviewsTab.decisions_point_skills_select'),
    'model.route': t('pages.developer.featurePreviewsTab.decisions_point_model_route'),
    'message.steer': t('pages.developer.featurePreviewsTab.decisions_point_message_steer'),
  }
  const save = useMutation({
    mutationFn: (selection: string[]) => api.saveDecisionRoutes(endpoint, hosted, selection),
    onSuccess: async (result) => {
      setDraft(result.points)
      await client.invalidateQueries({ queryKey: ['decisionsConsent'] })
    },
  })
  const benchmark = useMutation({
    mutationFn: (target: 'active' | 'hosted') => api.benchmarkDecisionModel(endpoint, target),
    onSuccess: (report) => setReports((current) => ({ ...current, [report.model]: report })),
  })
  const modified = points.length !== draft.length || draft.some((point) => !points.includes(point))
  const busy = disabled || save.isPending || benchmark.isPending || targets.isFetching
  const review = async () => {
    if (await confirm({
      title: t('flowOps.sendToJev'),
      body: <div className="grid gap-3">
        {draft.length > 0 ? (
          <>
            <strong className="break-all">{hosted}</strong>
            <span>{t('flowOps.hybridNotice')}</span>
            <ul className="list-disc pl-4">{draft.map((p) => <li key={p}>{labels[p]}</li>)}</ul>
          </>
        ) : <strong>{active}</strong>}
      </div>,
      danger: false, primary: true, confirmLabel: t('flowOps.saveTargets'),
    })) save.mutate(draft)
  }
  return (
    <div className="grid min-w-0 gap-3 text-sm">
      {confirmDialog}
      {local && (allowed || points.length > 0) && (
        <>
          <h3 className="font-semibold">{t('flowOps.destinations')}</h3>
          <p className="text-muted">{t('flowOps.hybridNotice')}</p>
          {targets.isError && <ErrorNotice message={t('flowOps.unavailable')} />}
          {Object.entries(labels).map(([point, label]) => {
            const selected = draft.includes(point)
            return (
              <div className="flex gap-3 items-center justify-between" key={point}>
                <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
                <div className="flex max-w-[48%] shrink-0 gap-2 items-center">
                  <span className={`min-w-0 text-right [overflow-wrap:anywhere] ${selected ? 'text-accent' : 'text-muted'}`}>{selected ? hostedName : active}</span>
                  <Toggle label={label + ' · ' + hostedName} checked={selected} disabled={busy || !hosted || ((!allowed || !targets.data?.allowed.includes(point)) && !selected)}
                    onChange={(on) => setDraft(on ? [...draft, point] : draft.filter((p) => p !== point))} />
                </div>
              </div>
            )
          })}
          {modified && <Btn disabled={busy} onClick={() => void review()}>{t('flowOps.reviewTargets')}</Btn>}
        </>
      )}
      <strong>{t('flowOps.benchmark')}</strong>
      <p className="text-muted">{t('flowOps.sampleNotice')}</p>
      <div className="flex flex-wrap gap-2">
        <Btn disabled={busy || modified} onClick={() => benchmark.mutate('active')}>{t('flowOps.test')} · {active}</Btn>
        {local && allowed && points.length > 0 && (
          <Btn disabled={busy || modified} onClick={() => benchmark.mutate('hosted')}>{t('flowOps.test')} · {t('pages.developer.featurePreviewsTab.decisions_provider_jev')}</Btn>
        )}
      </div>
      {benchmark.isPending && <p role="status">{t('flowOps.testing')}</p>}
      {(benchmark.isError || save.isError) && <ErrorNotice message={t('flowOps.unavailable')} />}
      {Object.values(reports).map((report) => (
        <details key={report.model} className="border-t border-border pt-3">
          <summary className="cursor-pointer">
            <strong>{report.model} · {fmtNumber(report.correct)} / {fmtNumber(report.total)} {t('flowOps.correct')}</strong>
            <span className="block mt-1 text-muted">
              {t('flowOps.latencyStats', { median: fmtUnit(report.medianMs, 'millisecond'), p95: fmtUnit(report.p95Ms, 'millisecond') })}
              {report.rssMb !== null && <span className="block">{t('flowOps.resident')} · {fmtUnit(report.rssMb, 'megabyte', { maximumFractionDigits: 1 })}</span>}
            </span>
            <span className="block mt-1">{t('flowOps.timeouts')} · {fmtNumber(report.timeouts)} · {t('flowOps.errors')} · {fmtNumber(report.errors)}</span>
          </summary>
          {report.cases.map((entry, i) => (
            <div className="border-t border-border mt-2 pt-2 grid gap-1" key={i}>
              <p>{entry.input}</p>
              <span className={entry.outcome === 'correct' ? 'text-ok-text' : 'text-warn-text'}>{t(resultKeys[entry.outcome])} · {fmtUnit(entry.ms, 'millisecond')}</span>
            </div>
          ))}
        </details>
      ))}
    </div>
  )
}
