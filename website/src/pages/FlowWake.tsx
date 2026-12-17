import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { EventFlow } from '../api/client/config'
import ErrorNotice from '../components/ErrorNotice'
import SimpleSelect from '../components/SimpleSelect'

export function WakeFields({ bot, caller, bots, update }: {
  bot: string
  caller: string
  bots: Record<string, string>
  update: (patch: Partial<EventFlow>) => void
}) {
  const { t } = useTranslation()
  const options = useQuery({
    queryKey: ['event-flows', 'wakeCallers', bot],
    queryFn: () => api.eventFlows({ op: 'wakeCallers', bot }),
    enabled: !!bot,
    gcTime: 0,
    retry: false,
  })
  const callers = options.data?.callers ?? []
  return (
    <>
      <label>
        {t('flows.botName')}
        <SimpleSelect aria-label={t('flows.botName')} options={Object.keys(bots)} optionLabels={Object.values(bots)}
          value={bot} onChange={(value) => update({ wakeBot: value, wakeCaller: 'owner', active: false })} />
      </label>
      <label>
        {t('flowOps.wakeSource')}
        <SimpleSelect aria-label={t('flowOps.wakeSource')}
          options={['owner', ...callers.map((entry) => entry.id)]}
          optionLabels={[t('flowOps.ownerOnly'), ...callers.map((entry) => entry.name + ' · ' + entry.id.slice(0, 6))]}
          value={caller} onChange={(value) => update({ wakeCaller: value, active: false })} />
      </label>
      {options.isError && <ErrorNotice message={t('flows.error')} />}
      {caller !== 'owner' && options.isSuccess && !callers.some((entry) => entry.id === caller) && <p className="text-warn-text">{t('flowOps.wake_lost')}</p>}
      <p className="text-sm text-muted">{t(caller === 'owner' ? 'flowOps.wakeHint' : 'flowOps.wake_review')}</p>
      <code className="break-all text-sm">{'{{event.ref}}'}</code>
    </>
  )
}
