import { reasonLabelKey } from './flowLabels'
import { FlowVariableField } from './FlowVariableField'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { FlowStep } from '../api/client/config'
import SimpleSelect from '../components/SimpleSelect'
import { Btn } from '../components/ui'
import ErrorNotice from '../components/ErrorNotice'

export function NativeFields({ step, patch }: { step: FlowStep; patch: (step: Partial<FlowStep>) => void }) {
  const { t } = useTranslation()
  const catalog = useQuery({
    queryKey: ['event-flows', 'nativeOptions', step.slot],
    queryFn: () => api.eventFlows({ op: 'nativeOptions', slot: step.slot || undefined }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const chats = catalog.data?.chats ?? []
  const selected = chats.find((chat) => chat.slot === step.slot && chat.project === step.project)
  const recipes = selected ? catalog.data?.recipes ?? [] : []
  const recipe = recipes.find((item) => item.source === step.source)
  const status = catalog.data?.status === 'ok' && step.slot && !selected ? 'kas_chat' : catalog.data?.status
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-sm text-muted">{t('flowOps.kas_launch')}</p>
      {catalog.isError && <ErrorNotice message={t('flows.error')} />}
      {status && status !== 'ok' && <p className="text-warn-text">{t(reasonLabelKey(status))}</p>}
      {!!chats.length && (
        <label>
          {t('flowOps.nativeChat')}
          <SimpleSelect aria-label={t('flowOps.nativeChat')} value={selected?.slot ?? ''}
            options={['', ...chats.map((entry) => entry.slot)]}
            optionLabels={[t('flowOps.pickChat'), ...chats.map((entry) => entry.title)]}
            onChange={(slot) => patch({ slot, project: chats.find((entry) => entry.slot === slot)?.project ?? '', source: '', arguments: '{}' })} />
        </label>
      )}
      {step.project && <span className="text-sm break-all text-muted">{step.project}</span>}
      {selected && (
        <label>
          {t('flowOps.recipe')}
          <SimpleSelect aria-label={t('flowOps.recipe')} value={recipe?.source ?? ''}
            options={['', ...recipes.map((entry) => entry.source)]}
            optionLabels={[t('flowOps.pickRecipe'), ...recipes.map((entry) => entry.name)]}
            onChange={(source) => {
              const keys = recipes.find((entry) => entry.source === source)?.inputs ?? []
              patch({ source, arguments: JSON.stringify(Object.fromEntries(keys.map((key) => [key, ''])), null, 2) })
            }} />
        </label>
      )}
      {selected && !catalog.isFetching && status === 'ok' && (!recipes.length || (step.source && !recipe)) && <p className="text-warn-text">{t('flowOps.kas_recipe')}</p>}
      {step.source && (
        <div>
          {!!recipe?.inputs.length && <span className="block text-sm text-muted break-words">{recipe.inputs.join(', ')}</span>}
          <FlowVariableField mode="json" picker label={t('flows.arguments')} className="w-full rounded-lg border border-border bg-bg p-2 text-sm"
            rows={4} maxLength={16000} value={step.arguments ?? ''} change={(value) => patch({ arguments: value })} />
        </div>
      )}
      <Btn disabled={catalog.isFetching} onClick={() => void catalog.refetch()}>{t(catalog.isFetching ? 'flowOps.loading' : 'flows.refresh')}</Btn>
    </div>
  )
}
