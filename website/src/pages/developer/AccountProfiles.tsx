import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, Plus, Users } from 'lucide-react'

import { AccountPriority } from './AccountPriority'
import { ProviderLogin } from './ProviderLogin'
import { apiErrorCode } from '../../api/apiError'
import { api } from '../../api/client'
import type { AccountBackend, ProfileChange } from '../../api/client/config'
import ErrorNotice from '../../components/ErrorNotice'
import RunInTerminalBtn from '../../components/RunInTerminalBtn'
import { CopyCommand } from '../../components/agentHarness/CopyCommand'
import { Badge, Btn, Input } from '../../components/ui'

export function AccountProfiles({ backend }: { backend: AccountBackend }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const cache = useQueryClient()
  const queryKey = ['accountProfiles', backend]
  const list = useQuery({
    queryKey,
    queryFn: () => api.accountProfiles(backend),
    refetchOnWindowFocus: true,
    staleTime: 15_000,
    retry: false,
  })
  const edit = useMutation({
    mutationFn: (change: ProfileChange) => api.updateAccountProfile(backend, change),
    onMutate: () => cache.cancelQueries({ queryKey }),
    onSuccess: (data, change) => {
      cache.setQueryData(queryKey, data)
      void cache.invalidateQueries({ queryKey: ['accountLimits', backend] })
      if (change.action === 'add') setLabel('')
    },
  })
  const terminalLogin = backend === 'kiro' || backend === 'kas'
  const busy = edit.isPending
  const data = list.data
  const rows = data?.order?.flatMap(id => id === 'primary'
    ? [{ id, label: t('providerQueue.local'), enabled: true, command: null }]
    : data.accounts.filter(account => account.id === id)) ?? data?.accounts ?? []
  const first = data?.order && rows.find(row => row.enabled)?.id
  const code = apiErrorCode(edit.error)
  const error = code === 'login' ? t('backupAccounts.loginError')
    : code === 'label' ? t('backupAccounts.labelError') : t('backupAccounts.error')

  return (
    <section className="space-y-3 border-t border-border pt-3">
      {list.isPending ? (
        <p role="status" className="text-sm text-muted">{t('pages.developer.kiroSignInCard.checking')}</p>
      ) : data?.overridden ? (
        <p role="status" className="text-sm text-muted">{t('backupAccounts.override')}</p>
      ) : terminalLogin ? null : (
        <ProviderLogin backend={backend} id="primary" local={Boolean(first && first !== 'primary')} primaryConnected={list.isError ? null : data?.primaryConnected} />
      )}
      <details open={open}>
        <summary className="cursor-pointer text-sm font-medium text-text" onClick={event => {
          event.preventDefault()
          setOpen(value => !value)
        }}>
          <Users className="lucide-inline" size={16} /> {data?.order ? t('providerQueue.title') : t('backupAccounts.title')}
        </summary>
        <div className="mt-3 space-y-3 text-[13px]" aria-busy={list.isLoading || busy}>
          {list.isLoading && <p role="status">{t('crewWorkerKit.loading')}</p>}
          {list.isError && (
            <div>
              <ErrorNotice message={t('backupAccounts.error')} variant="inline" noHandoffReason="Account setup may be needed to start the agent." />
              <Btn onClick={() => void list.refetch()}>{t('crewWorkerKit.retry')}</Btn>
            </div>
          )}
          {data && (
            <>
              <p className="text-muted">{data.order ? t('providerQueue.warning') : t('backupAccounts.order')}</p>
              <ol className="space-y-2">
                {rows.map(({ id, label: name, enabled, command }, index) => (
                  <li key={id} className="space-y-2 rounded-lg border border-border p-3">
                    <div role="group" aria-label={name} className="flex flex-wrap items-center gap-2">
                      <strong className="min-w-0 break-all">{name}</strong>
                      {enabled && <Badge variant="ok">{id === first ? t('providerLimits.primary') : t('backupAccounts.enabled')}</Badge>}
                      <div className="ml-auto flex flex-wrap items-center gap-1">
                        <AccountPriority index={index} count={rows.length} enabled={enabled} primary={id === first}
                          busy={busy || data.overridden} move={action => edit.mutate({ action, id })} />
                        {id !== 'primary' && enabled && (
                          <Btn disabled={busy} onClick={() => edit.mutate({ action: 'pause', id })}>
                            {t('backupAccounts.pause')}
                          </Btn>
                        )}
                        {id !== 'primary' && <Btn danger disabled={busy} onClick={() => edit.mutate({ action: 'remove', id })}>
                          {t('backupAccounts.remove')}
                        </Btn>}
                      </div>
                    </div>
                    {command && (
                      <>
                        {!terminalLogin && <ProviderLogin backend={backend} id={id} disabled={busy || data.overridden} />}
                        <details open={terminalLogin || undefined} className="space-y-2">
                          <summary className="cursor-pointer text-muted">{t('accountLogin.manual')}</summary>
                          <p className="text-muted">{t('backupAccounts.instructions')}</p>
                          <div className="flex min-w-0 items-center gap-2">
                            <div className="min-w-0 flex-1"><CopyCommand>{command}</CopyCommand></div>
                            <RunInTerminalBtn code={command} />
                          </div>
                          <Btn primary disabled={busy || data.overridden}
                            busy={busy && edit.variables?.action === 'enable' && edit.variables.id === id}
                            onClick={() => edit.mutate({ action: 'enable', id })}>
                            <Check size={14} /> {t('backupAccounts.verify')}
                          </Btn>
                        </details>
                      </>
                    )}
                  </li>
                ))}
              </ol>
              {data.accounts.length < data.limit && (
                <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
                  event.preventDefault()
                  if (label.trim() && !busy) edit.mutate({ action: 'add', label: label.trim() })
                }}>
                  <Input className="min-w-0 flex-1 basis-40" value={label} maxLength={48} disabled={busy}
                    aria-label={t('backupAccounts.label')} placeholder={t('backupAccounts.label')}
                    onChange={event => setLabel(event.target.value)} />
                  <Btn type="submit" disabled={!label.trim() || busy}>
                    <Plus size={14} /> {t('backupAccounts.add')}
                  </Btn>
                </form>
              )}
              {edit.isError && <ErrorNotice message={error} variant="inline" onDismiss={edit.reset}
                noHandoffReason="This profile may be needed to start the agent." />}
            </>
          )}
        </div>
      </details>
    </section>
  )
}
