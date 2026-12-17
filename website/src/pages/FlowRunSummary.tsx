import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { FlowRun } from '../api/client/config'
import { fmtDateTimeNumeric, fmtNumber } from '../i18n/format'
import { flowLabelKey } from './flowLabels'

type Props = { run: FlowRun; name?: string; attention?: boolean }

export function FlowRunSummary({ run, name, attention }: Props) {
  const { t } = useTranslation()
  const created = new Date(run.created * 1000)
  const tone = attention ? 'text-warn-text' : run.status === 'completed' ? 'text-ok-text' : 'text-accent'
  return (
    <summary className="list-none flex items-start cursor-pointer gap-2 [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden size={16} className="mt-0.5 shrink-0 text-muted group-open/run:rotate-90" />
      <span className="flex flex-wrap min-w-0 flex-1 gap-x-3 gap-y-1 [overflow-wrap:anywhere]">
        <span className="flex-1 min-w-0 basis-full sm:basis-56">
          <strong className="line-clamp-2 group-open/run:line-clamp-none">{name || run.flow}</strong>
          <span className="flex gap-x-2 flex-wrap mt-1 text-xs text-muted">
            <span>#{fmtNumber(run.id)}</span>
            {run.ref && <span>{run.ref === 'manual' ? t('flows.manual') : run.ref}</span>}
            <time dateTime={Number.isFinite(created.getTime()) ? created.toISOString() : undefined}>
              {fmtDateTimeNumeric(created)}
            </time>
          </span>
        </span>
        <span className={tone}>{t(flowLabelKey(run.status))}</span>
      </span>
    </summary>
  )
}
