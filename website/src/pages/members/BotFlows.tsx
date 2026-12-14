import { useFlowUpdates } from '../useFlowUpdates'
import { useState, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api } from '../../api/client'
import type { EventFlowResponse } from '../../api/client/config'

export function BotFlows({ name }: { name: string }) {
  const { t } = useTranslation()
  const [data, set] = useState<EventFlowResponse>()
  const [failed, fail] = useState(false)
  const refresh = useCallback(async () => {
    try {
      set(await api.eventFlows({ op: 'list' }))
      fail(false)
    } catch {
      fail(true)
    }
  }, [])
  useFlowUpdates(refresh)
  const bot = Object.keys(data?.bots || {}).find((key) => data?.bots[key] === name)
  const flows = data?.flows.filter((f) => f.steps.some((s) => s.bot === bot)) || []
  if (failed) return <p className="p-4">{t('flows.error')}</p>
  if (!data || !bot) return <p className="p-4">{data ? t('flows.noBot') : '…'}</p>
  return (
    <div className="p-4 grid gap-3 text-sm">
      <Link className="text-accent font-medium" to={'/event-flows?bot=' + encodeURIComponent(bot)}>
        + {t('flows.new')}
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
              {t('flows.' + f.source)} · {t('flows.' + (run?.status || (f.active ? 'active' : 'paused')))}
            </span>
          </Link>
        )
      })}
    </div>
  )
}
