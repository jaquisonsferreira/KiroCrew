import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus } from 'lucide-react'
import { apiErrorCode } from '../../api/apiError'
import { api } from '../../api/client'
import type { ProviderAccount, ProviderChange, ProviderDraft } from '../../api/client/config'
import { useConfirm } from '../../components/ConfirmDialog'
import SimpleSelect from '../../components/SimpleSelect'
import ErrorNotice from '../../components/ErrorNotice'
import { Badge, Btn } from '../../components/ui'
import { AccountPriority } from './AccountPriority'
import { OpenRouterCard } from './OpenRouterCard'

const queryKey = ['opencode', 'providers']
const field = 'block w-full min-w-0 rounded-lg border border-border bg-bg px-2 py-1.5 text-sm text-text'
const regions = ['cn', 'sgp', 'ams'].map(region => 'https://token-plan-' + region + '.xiaomimimo.com/v1')

function ProviderEditor({ row, presets, names, busy, save, close }: {
  row: ProviderAccount | null
  names: Record<string, string>
  presets: Record<string, string>
  busy: boolean
  save: (change: ProviderChange) => Promise<void>
  close: () => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<ProviderDraft>(() => ({
    id: row?.id ?? '', name: row?.name ?? '', provider: row?.provider ?? 'mimo',
    url: row?.url ?? presets.mimo, model: row?.model ?? '', key: '', legacy: row?.legacy ?? '',
  }))
  const [models, setModels] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [issue, setIssue] = useState('')
  const suggest = issue && draft.provider === 'mimo' && [presets.mimo, ...regions].includes(draft.url.trim().replace(/\/+$/, ''))
  const choices = suggest ? ['mimo-v2.6-pro', 'mimo-v2.6-flash'] : models
  const legacy = useQuery({ queryKey: ['openrouter', 'accounts'], queryFn: () => api.openRouterAccounts(), enabled: draft.provider === 'openrouter', retry: false })
  function update(values: Partial<ProviderDraft>) {
    if ('url' in values || 'legacy' in values || 'key' in values) {
      setModels([])
      setIssue('')
    }
    setDraft({ ...draft, ...values })
  }
  async function discover() {
    setLoading(true)
    setIssue('')
    setModels([])
    try {
      const result = await api.discoverOpenCodeModels(draft)
      setModels(result.models)
      if (!result.models.length) setIssue('provider_catalog_unavailable')
    } catch (error) {
      setIssue(apiErrorCode(error) || 'provider_catalog_unavailable')
    } finally {
      setLoading(false)
    }
  }
  return <form onSubmit={event => {
    event.preventDefault()
    void save({ ...draft, action: row ? 'edit' : 'add' })
  }}>
    <fieldset disabled={busy || loading} className="grid min-w-0 grid-cols-2 gap-3 rounded-xl border border-border p-3">
      <div>{t('providerQueue.provider')}
        <SimpleSelect aria-label={t('providerQueue.provider')} options={Object.keys(presets)}
          optionLabels={Object.keys(presets).map(id => names[id] ?? t('providerQueue.custom'))}
          value={draft.provider} disabled={busy || loading}
          onChange={provider => update({ provider, url: presets[provider], key: '', legacy: '', model: '' })} />
      </div>
      <label>{t('openRouter.name')}<input aria-label={t('openRouter.name')} className={field} required maxLength={48} value={draft.name} onChange={event => update({ name: event.target.value })} /></label>
      <label className="col-span-2">{t('providerQueue.url')}<input aria-label={t('providerQueue.url')} type="url" required className={field} readOnly={draft.provider === 'openrouter'} value={draft.url} onChange={event => update({ url: event.target.value, key: '' })} /></label>
      {draft.provider === 'mimo' && <div className="col-span-2 flex flex-wrap gap-1">
        {[presets.mimo, ...regions].map(url => <Btn key={url} type="button" aria-pressed={draft.url === url} disabled={draft.url === url}
          title={url} onClick={() => update({ url, key: '' })}>{new URL(url).hostname.split('.')[0]}</Btn>)}
      </div>}
      {draft.provider === 'openrouter' && Boolean(legacy.data?.accounts.length) && <div className="col-span-2">{t('providerQueue.existing')}
        <SimpleSelect aria-label={t('providerQueue.existing')} options={legacy.data?.accounts ?? []}
          clearLabel={t('providerQueue.key')} value={draft.legacy} disabled={busy || loading}
          onChange={value => update({ legacy: value, key: '' })} />
      </div>}
      {!draft.legacy && <label className="col-span-2">{t('providerQueue.key')}<input aria-label={t('providerQueue.key')} type="password" autoComplete="new-password" className={field} placeholder={row && !row.legacy && row.url === draft.url && row.provider === draft.provider ? t('providerQueue.existing') : ''} value={draft.key} onChange={event => update({ key: event.target.value })} /></label>}
      <div className="col-span-2 flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1">{t('providerQueue.model')}<input aria-label={t('providerQueue.model')} className={field} required value={draft.model} onChange={event => update({ model: event.target.value })} /></label>
        <Btn type="button" disabled={!draft.url || loading} onClick={() => void discover()}>{t('providerQueue.discover')}</Btn>
      </div>
      {issue && <div className="col-span-2 space-y-1">
        <ErrorNotice variant="inline" noHandoffReason="Account details must stay in this form." message={
          issue === 'provider_auth_failed' ? t('providerQueue.auth')
            : issue === 'provider_rate_limited' ? t('providerQueue.rate')
              : issue === 'provider_tls_failed' || issue === 'provider_connection_failed' ? t('providerQueue.network')
                : t('providerQueue.manual')
        } />
        {suggest && <p className="text-muted">{t('providerQueue.suggestions')}</p>}
      </div>}
      {choices.length > 0 && <div className="col-span-2 max-h-32 overflow-y-auto rounded-lg border border-border">
        {choices.filter(model => suggest || model.toLowerCase().includes(draft.model.toLowerCase())).map(model => <Btn key={model} type="button" className="w-full justify-start break-all text-left" onClick={() => update({ model })}>{model}</Btn>)}
      </div>}
      <div className="col-span-2 flex justify-end gap-2"><Btn type="button" onClick={close}>{t('providerQueue.cancel')}</Btn><Btn type="submit" primary>{t('providerQueue.save')}</Btn></div>
    </fieldset>
  </form>
}

export function OpenCodeProviders({ current }: { current: boolean }) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const { confirm, confirmDialog } = useConfirm()
  const list = useQuery({ queryKey, queryFn: () => api.openCodeProviders(), retry: false })
  const [editing, setEditing] = useState<ProviderAccount | null>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(false)
  const rows = list.data?.accounts ?? []
  const primary = rows.find(account => account.enabled)
  async function save(change: ProviderChange) {
    setBusy(true)
    setFailure(false)
    try {
      await cache.cancelQueries({ queryKey })
      cache.setQueryData(queryKey, await api.changeOpenCodeProvider(change))
      setEditing(undefined)
      void cache.invalidateQueries({ queryKey: ['opencode', 'balance'] })
    } catch {
      setFailure(true)
    } finally {
      setBusy(false)
    }
  }
  return <section className="space-y-3 border-t border-border pt-3 text-[13px]">
    <strong>{t('providerQueue.title')}</strong>
    <p className="text-muted">{t('providerQueue.warning')}</p>
    {list.isError && <ErrorNotice variant="inline" message={t('openRouter.accountsError')} noHandoffReason="The provider registry is owner-only." />}
    <ol className="space-y-2">{rows.map((row, index) => {
      const disabled = busy || editing !== undefined
      return <li key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3">
        <div className="min-w-0 flex-auto break-all">
          <strong>{index + 1}. {row.name}</strong> {primary === row && <Badge variant="ok">{t('providerLimits.primary')}</Badge>}
          <div className="text-muted">{list.data?.names[row.provider] ?? t('providerQueue.custom')} · {row.model}</div>
        </div>
        <div role="group" aria-label={row.name} className="flex flex-wrap gap-1">
          <AccountPriority index={index} count={rows.length} primary={primary === row} enabled={row.enabled} busy={disabled} move={action => void save({ action, id: row.id })} />
          <Btn disabled={disabled} onClick={() => setEditing(row)}>{t('providerQueue.edit')}</Btn>
          <Btn disabled={disabled} onClick={() => void save({ action: row.enabled ? 'pause' : 'enable', id: row.id })}>{row.enabled ? t('backupAccounts.pause') : t('providerQueue.enable')}</Btn>
          <Btn danger disabled={disabled} onClick={async () => {
            if (await confirm({ title: t('backupAccounts.remove') + ' · ' + row.name, confirmLabel: t('backupAccounts.remove') })) await save({ action: 'remove', id: row.id })
          }}>{t('backupAccounts.remove')}</Btn>
        </div>
      </li>
    })}</ol>
    {list.data && (editing === undefined
      ? <Btn disabled={busy} onClick={() => setEditing(null)}><Plus size={14} />{t('backupAccounts.add')}</Btn>
      : <ProviderEditor row={editing} presets={list.data.presets} names={list.data.names} busy={busy} save={save} close={() => { setEditing(undefined); setFailure(false) }} />)}
    {failure && <ErrorNotice variant="inline" message={t('openRouter.updateError')} noHandoffReason="Only the owner can edit these credentials." />}
    {confirmDialog}
    {!primary && editing === undefined && <OpenRouterCard current={current} />}
  </section>
}
