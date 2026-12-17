import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { FlowStep } from '../api/client/config'
import { Btn, Toggle } from '../components/ui'
import SimpleSelect from '../components/SimpleSelect'
import ErrorNotice from '../components/ErrorNotice'

const field = 'rounded-lg bg-bg border border-border px-3 py-2 w-full text-sm focus:border-accent'

export function DesktopFields({ step, patch }: { step: FlowStep; patch: (step: Partial<FlowStep>) => void }) {
  const { t } = useTranslation()
  const [open, toggle] = useState(false)
  const smart = step.review === 'smart'
  return (
    <>
      <label>
        {t('flowOps.environment')}
        <SimpleSelect options={['browser', 'computer']} optionLabels={[t('flowOps.browser'), t('flowOps.computer')]}
          aria-label={t('flowOps.environment')} value={step.mode || 'browser'} onChange={(v) => patch({ mode: v === 'computer' ? v : 'browser' })} />
      </label>
      <label>
        {t('flowOps.criterion')}
        <textarea aria-label={t('flowOps.criterion')} className={field} rows={3} value={step.check || ''} maxLength={1000} onChange={(e) => patch({ check: e.target.value })} />
      </label>
      <div className="grid gap-2">
        <div className="flex gap-2 justify-between items-center">
          <span>{t('flowOps.smartCheck')}</span>
          <Toggle label={t('flowOps.smartCheck')} checked={smart} onChange={(on) => patch({ review: on ? 'smart' : 'owner' })} />
        </div>
        <p className="text-sm text-muted">{t(smart ? 'flowOps.checkHint' : 'flowOps.ownerCheck')}</p>
      </div>
      {step.bot && (
        <details className="grid gap-2" onToggle={(e) => toggle(e.currentTarget.open)}>
          <summary className="cursor-pointer font-medium">{t('flowOps.notes')}</summary>
          {open && <DesktopNote key={step.bot} bot={step.bot} />}
        </details>
      )}
    </>
  )
}

function DesktopNote({ bot }: { bot: string }) {
  const { t } = useTranslation()
  const key = ['event-flows', 'desktopNote', bot]
  const client = useQueryClient()
  const [draft, setDraft] = useState<string>()
  const note = useQuery({ queryKey: key, gcTime: 0, queryFn: () => api.eventFlows({ op: 'desktopNote', bot }) })
  const save = useMutation({
    mutationFn: (value: string) => api.eventFlows({ op: 'saveDesktopNote', bot, note: value }),
    onSuccess: (result) => {
      client.setQueryData(key, result)
      setDraft(undefined)
    },
  })
  return (
    <div className="mt-3 grid gap-2">
      <p className="text-muted">{t('flowOps.notesHint')}</p>
      <textarea className={field} rows={4} maxLength={2000} aria-label={t('flowOps.notes')}
        disabled={!note.data || save.isPending} value={draft ?? note.data?.note ?? ''} onChange={(e) => setDraft(e.target.value)} />
      {(save.isError || note.isError) && <ErrorNotice message={t('flows.error')} />}
      <Btn disabled={draft === undefined || save.isPending} onClick={() => save.mutate(draft ?? '')}>{t('flows.save')}</Btn>
      {save.isSuccess && draft === undefined && <span role="status">{t('flows.saved')}</span>}
    </div>
  )
}
