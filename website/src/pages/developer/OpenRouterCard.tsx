import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useConfirm } from '../../components/ConfirmDialog'
import { Btn, Input } from '../../components/ui'
import ErrorNotice from '../../components/ErrorNotice'
import { fmtCurrency, fmtNumber } from '../../i18n/format'
import { api } from '../../api/client'
import type { OpenRouterChange } from '../../api/client/config'

const provider = { name: 'OpenRouter', abbreviation: 'OR' } as const
const accountsKey = ['openrouter', 'accounts']

function useAccounts() {
  return useQuery({ queryKey: accountsKey, queryFn: () => api.openRouterAccounts(), retry: false, staleTime: 60_000 })
}

export function OpenRouterMeter({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation()
  const active = useAccounts().data?.active
  const { data, isError } = useQuery({
    queryKey: ['openrouter', 'balance', active], queryFn: () => api.openRouterBalance(),
    enabled: Boolean(active), refetchInterval: 300_000, retry: false,
  })
  if (!active) return null
  const used = data?.remaining == null
  const amount = data?.remaining ?? data?.usage
  const value = isError || amount == null ? '—' : fmtCurrency(amount, 'USD', { minimumFractionDigits: 2, maximumFractionDigits: amount > 0 && amount < 0.01 ? 6 : 2 })
  const label = isError ? t('openRouter.unavailable') : used ? t('openRouter.usage') : t('openRouter.remaining')
  return <div title={t('openRouter.meter', { name: active, label, value })} className={`flex items-center gap-1 py-1 tabular-nums ${collapsed ? 'flex-col text-[10px]' : 'text-[13px]'}`}>
    <span aria-label={provider.name}>{collapsed ? provider.abbreviation : provider.name}</span>
    <span>{used && data && !isError ? t('openRouter.spent', { value }) : value}</span>
  </div>
}

export function OpenRouterCard({ current }: { current: boolean }) {
  const { t } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()
  const qc = useQueryClient()
  const accounts = useAccounts()
  const active = accounts.data?.active
  const [busy, setBusy] = useState(false)
  const [success, setSuccess] = useState<{ model?: string } | null>(null)
  const [failure, setFailure] = useState<'account' | 'model' | null>(null)
  const [search, setSearch] = useState('')
  const [exploring, setExploring] = useState(false)
  const canSelect = Boolean(active && current)
  const showCatalog = canSelect || exploring
  const models = useQuery({
    queryKey: ['openrouter', 'models'],
    queryFn: () => api.openRouterModels(),
    staleTime: 300_000,
    enabled: showCatalog,
    retry: false,
  })
  const terms = search.trim().toLowerCase().split(/\s+/)
  const results = (models.data?.models ?? []).filter(m => {
    const label = (m.display_name + ' ' + m.model_name).toLowerCase()
    return terms.every(term => label.includes(term))
  })
  async function update(change: OpenRouterChange | string): Promise<boolean> {
    setBusy(true)
    setSuccess(null)
    setFailure(null)
    try {
      if (typeof change === 'string') {
        await api.patchConfig('agent.model', change)
        await qc.invalidateQueries({ queryKey: ['kirocrewConfig'] })
        void qc.invalidateQueries({ queryKey: ['resolved-model'] })
        void qc.invalidateQueries({ queryKey: ['available-models'] })
        setSuccess({ model: change })
      } else {
        const next = await api.changeOpenRouter(change)
        qc.setQueryData(accountsKey, next)
        void qc.invalidateQueries({ queryKey: ['openrouter', 'balance'] })
        void qc.invalidateQueries({ queryKey: ['available-models'] })
        setSuccess({})
      }
      return true
    } catch {
      setFailure(typeof change === 'string' ? 'model' : 'account')
      return false
    } finally {
      setBusy(false)
    }
  }
  return <section className="mt-3 space-y-2 border-t border-border pt-3 text-sm">
    <strong>{provider.name}</strong>
    <p>{t('openRouter.billing')}</p>
    {accounts.isError && <ErrorNotice message={t('openRouter.accountsError')} noHandoffReason="The provider account may be unavailable." />}
    {accounts.data?.accounts.map(name => <div key={name} className="flex items-center gap-2">
      {active === name ? <span>{t('openRouter.active', { name })}</span> : <Btn type="button" disabled={busy} onClick={() => void update({ action: 'select', name })}>{t('openRouter.use', { name })}</Btn>}
      <Btn type="button" disabled={busy} onClick={async () => {
        if (await confirm({ title: t('openRouter.confirm', { name }), confirmLabel: t('openRouter.remove') })) {
          await update({ action: 'remove', name })
        }
      }}>{t('openRouter.remove')}</Btn>
    </div>)}
    <form className="flex flex-wrap gap-2" onSubmit={async event => {
      event.preventDefault()
      if (busy) return
      const form = event.currentTarget
      const data = new FormData(form)
      const saved = await update({ action: 'add', name: String(data.get('name')), key: String(data.get('key')).trim() })
      if (saved) form.reset()
    }}>
      <Input required readOnly={busy} name="name" pattern="[a-zA-Z0-9_]{1,32}" title={t('openRouter.nameHint')} aria-label={t('openRouter.name')} placeholder={t('openRouter.name')} />
      <Input required readOnly={busy} name="key" type="password" autoComplete="off" aria-label={t('openRouter.key')} placeholder={t('openRouter.key')} />
      <Btn type="submit" primary busy={busy}>{t('openRouter.add')}</Btn>
    </form>
    {active && !current && <p>{t('openRouter.enable')}</p>}
    {!showCatalog && <Btn type="button" onClick={() => setExploring(true)}>{t('openRouter.browse')}</Btn>}
    {showCatalog && <>
      {!active && <p>{t('openRouter.activate')}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" aria-label={t('openRouter.search')} placeholder={t('openRouter.search')} value={search} onChange={e => setSearch(e.target.value)} />
        <Btn type="button" busy={models.isFetching} onClick={() => void models.refetch()}>{t('openRouter.refresh')}</Btn>
      </div>
      {models.isError && !models.data && <ErrorNotice message={t('openRouter.catalogError')} noHandoffReason="Opening another chat would discard the account form." />}
      {(models.data?.stale || (models.isError && models.data)) && <ErrorNotice impact="partial" message={t('openRouter.stale')} noHandoffReason="Opening another chat would discard the account form." />}
      <div role="status" className="text-[13px]">
        {models.isFetching && <p>{t('openRouter.loading')}</p>}
        {models.data && <p>{results.length ? t('openRouter.results', { shown: fmtNumber(results.length), total: fmtNumber(models.data.models.length) }) : t('openRouter.empty')}</p>}
      </div>
      <div className="flex max-h-60 flex-col gap-1 overflow-y-auto">
        {results.map(m => <Btn key={m.model_name} type="button" className="h-auto shrink-0 flex-col items-start gap-0 text-left" disabled={busy || !canSelect} onClick={() => void update(m.model_name)}>
          <span className="block font-medium">{m.display_name}</span>
          <span className="block break-all text-[13px] opacity-75">{m.model_name}</span>
        </Btn>)}
      </div>
    </>}
    {failure && <ErrorNotice message={failure === 'model' ? t('openRouter.saveError') : t('openRouter.updateError')} noHandoffReason="The selected provider or its credentials may not work." />}
    {success && <p role="status">{success.model ? t('openRouter.saved', { model: success.model }) : t('openRouter.updated')}</p>}
    {confirmDialog}
  </section>
}
