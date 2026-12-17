import { flowLabelKey } from '../flowLabels'
import { useFlowList } from '../useFlowList'
import ErrorNotice from '../../components/ErrorNotice'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

export function BotFlows({ name }: { name: string }) {
  const { t } = useTranslation()
  const { data, isError } = useFlowList()
  const bot = Object.keys(data?.bots || {}).find((key) => data?.bots[key] === name)
  if (isError) return <ErrorNotice message={t('flows.error')} askAgent />
  if (!data || !bot) return <p className="p-4">{data ? t('flows.noBot') : '…'}</p>
  const flows = data.flows.filter(
    (flow) => (flow.source === 'wake' && flow.wakeBot === bot) || flow.steps.some((step) => step.bot === bot),
  )
  return (
    <div className="p-4 grid gap-3 text-sm">
      <Link className="text-accent font-medium" to={'/event-flows?bot=' + encodeURIComponent(bot)}>
        + {t('flows.new')}
      </Link>
      <Link className="text-accent font-medium" to={'/event-flows?operations=' + encodeURIComponent(bot)}>
        {t('flowOps.operations')}
      </Link>
      {flows.length === 0 && <p className="text-muted">{t('flows.noFlows')}</p>}
      {flows.map((f) => {
        const run = data.runs.find((r) => r.flow === f.id)
        return (
          <Link
            key={f.id}
            className="p-4 rounded-xl border border-border hover:border-accent grid gap-1"
            to={'/event-flows?flow=' + f.id}
          >
            <strong>{f.name}</strong>
            <span className="text-muted">
              {t(flowLabelKey(f.source))} · {t(flowLabelKey(run?.status || (f.active ? 'active' : 'paused')))}
            </span>
          </Link>
        )
      })}
    </div>
  )
}
