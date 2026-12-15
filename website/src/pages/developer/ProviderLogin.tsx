import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ExternalLink, LogIn } from 'lucide-react'

import { apiErrorCode } from '../../api/apiError'
import { api } from '../../api/client'
import type { AccountBackend, AccountLoginResult } from '../../api/client/config'
import ErrorNotice from '../../components/ErrorNotice'
import { CopyCommand } from '../../components/agentHarness/CopyCommand'
import { Badge, Btn, Input } from '../../components/ui'
import { safeHttpUrl } from '../../lib/safeUrl'

const active = (state?: AccountLoginResult['state']) =>
  state === 'starting' || state === 'waiting' || state === 'submitted' || state === 'verifying'

function providerLink(backend: AccountBackend, value?: string) {
  if (!value || !safeHttpUrl(value)) return null
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.port) return null
  const allowed = backend === 'codex' ? url.hostname === 'auth.openai.com'
    : /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(url.hostname)
  return allowed ? value : null
}

export function ProviderLogin({ backend, id, disabled = false, primaryConnected, local }: {
  local?: boolean
  backend: AccountBackend
  id: string
  disabled?: boolean
  primaryConnected?: boolean | null
}) {
  const { t } = useTranslation()
  const cache = useQueryClient()
  const [loginId, setLoginId] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)
  const current = useRef('')
  const queryKey = ['providerLogin', backend, id, loginId]
  const status = useQuery({
    queryKey,
    enabled: Boolean(loginId),
    queryFn: () => api.accountLogin(backend, { action: 'status', id, loginId }),
    refetchInterval: q => !q.state.error && active(q.state.data?.state) ? 1500 : false,
    refetchOnWindowFocus: false,
    retry: (count, error) => count < 1 && apiErrorCode(error) !== 'expired',
    gcTime: 0,
  })
  const result = status.data
  const state = result?.state
  const connected = id === 'primary' ? primaryConnected ?? (state === 'connected') : state === 'connected'
  const expired = apiErrorCode(status.error) === 'expired'
  const running = Boolean(loginId) && !expired && (!result || active(state))
  const link = providerLink(backend, result?.url)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const token = current.current
      if (token) void api.accountLogin(backend, { action: 'cancel', id, loginId: token }).catch(() => {})
    }
  }, [backend, id])

  useEffect(() => {
    if (!state || active(state)) return
    current.current = ''
    if (state === 'connected') {
      void cache.invalidateQueries({ queryKey: ['accountProfiles', backend] })
      void cache.invalidateQueries({ queryKey: ['accountLimits', backend] })
      void cache.invalidateQueries({ queryKey: ['acpBackends'] })
    }
  }, [state, backend, cache])

  const action = useMutation({
    gcTime: 0,
    mutationFn: async (kind: 'start' | 'cancel' | 'submit') => {
      if (kind === 'start') return api.accountLogin(backend, { action: kind, id })
      await cache.cancelQueries({ queryKey })
      if (kind === 'cancel') return api.accountLogin(backend, { action: kind, id, loginId })
      // Keep the authorization code out of mutation variables and query keys.
      const code = field.current?.value.trim() ?? ''
      if (field.current) field.current.value = ''
      return api.accountLogin(backend, { action: kind, id, loginId, code })
    },
    onSuccess: (reply, kind) => {
      if (kind === 'start') {
        if (!mounted.current) {
          void api.accountLogin(backend, { action: 'cancel', id, loginId: reply.loginId }).catch(() => {})
          return
        }
        current.current = reply.loginId
        setLoginId(reply.loginId)
      } else {
        cache.setQueryData(queryKey, reply)
      }
    },
  })

  const error = apiErrorCode(action.error ?? status.error)
  const failed = action.isError || status.isError || state === 'failed' || state === 'expired'
    || (state === 'waiting' && !link)
  return (
    <div className="space-y-2 text-[13px]">
      {!running ? (
        <div className="flex flex-wrap items-center gap-2">
          {id === 'primary' && connected && <span className="font-medium">{local ? t('providerQueue.local') : t('providerLimits.primary')}</span>}
          {connected && <Badge variant="ok">{t('accountLogin.connected')}</Badge>}
          {primaryConnected === null && !connected && (
            <ErrorNotice message={t('accountLogin.statusUnavailable')} variant="inline" noHandoffReason="Account setup may be needed to start the agent." />
          )}
          <Btn type="button" primary={id !== 'primary'} disabled={disabled || action.isPending}
            busy={action.isPending} onClick={() => action.mutate('start')}>
            <LogIn size={14} />
            {id !== 'primary' ? t('accountLogin.connect')
              : connected ? t('pages.developer.kiroSignInCard.switch_account') : local ? t('accountLogin.connect') : t('accountLogin.primary')}
          </Btn>
        </div>
      ) : (
        <>
          <p role="status" className="text-muted">
            {state === 'waiting' ? t('accountLogin.waiting') : t('accountLogin.working')}
          </p>
          {state === 'waiting' && link && (
            <>
              {backend === 'codex' && result?.deviceCode && (
                <div>
                  <p>{t('accountLogin.device')}</p>
                  <CopyCommand>{result.deviceCode}</CopyCommand>
                </div>
              )}
              <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent underline">
                {t('accountLogin.open')} <ExternalLink size={14} />
              </a>
              {backend === 'claude' && (
                <form className="flex flex-wrap gap-2" onSubmit={event => {
                  event.preventDefault()
                  if (!action.isPending && field.current?.value.trim()) action.mutate('submit')
                }}>
                  <Input ref={field} type="password" autoComplete="off" maxLength={2048} required
                    className="min-w-0 flex-1 basis-40" aria-label={t('accountLogin.code')} placeholder={t('accountLogin.code')} />
                  <Btn type="submit" primary disabled={action.isPending}>{t('accountLogin.submit')}</Btn>
                </form>
              )}
            </>
          )}
          <div>
            <Btn type="button" disabled={action.isPending || state === 'verifying'} onClick={() => action.mutate('cancel')}>
              {t('crewWorkerKit.cancel')}
            </Btn>
          </div>
        </>
      )}
      {failed && (
        <ErrorNotice variant="inline" noHandoffReason="The agent cannot start without provider authentication."
          message={error === 'login_busy' ? t('accountLogin.busy')
            : error === 'override' ? t('backupAccounts.override')
              : error === 'expired' || state === 'expired' ? t('accountLogin.expired')
                : t('backupAccounts.loginError')} />
      )}
    </div>
  )
}
