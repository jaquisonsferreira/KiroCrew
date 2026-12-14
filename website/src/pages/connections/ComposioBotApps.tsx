import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../../api/client'
import type { ComposioStatus } from '../../api/client/config'
import { Btn } from '../../components/ui'
import { ComposioAccessDialog, modeFor, useAccessLabels } from './ComposioAccessDialog'

export function ComposioBotApps({ name }: { name: string }) {
  const { t } = useTranslation()
  const labels = useAccessLabels()
  const [status, setStatus] = useState<ComposioStatus>()
  const [error, setError] = useState(false)
  const [editing, setEditing] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let live = true
    api
      .composioStatus()
      .then((data) => {
        if (live) setStatus(data)
      })
      .catch(() => {
        if (live) setError(true)
      })
    return () => {
      live = false
    }
  }, [revision])
  const target = Object.entries(status?.targets ?? {}).find(
    ([key, value]) => key.startsWith('bot:') && value === name,
  )?.[0]
  return (
    <div className="grid gap-3 text-sm">
      {error || (status && !target) ? (
        <p role="alert">{t('composio.error')}</p>
      ) : !status ? (
        <p>{t('settings.secrets.loading')}</p>
      ) : null}
      {target &&
        status?.apps.flatMap(
          (row) =>
            row.accounts
              ?.filter((item) => item.status === 'active')
              .map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3"
                >
                  <div className="min-w-0">
                    <strong>{row.name}</strong> · {item.alias}
                    <p className="text-xs text-muted">{labels[modeFor(item, target)]}</p>
                  </div>
                  <Btn type="button" onClick={() => setEditing(item.id)}>
                    {t('composio.configure')}
                  </Btn>
                  {editing === item.id && (
                    <ComposioAccessDialog
                      botOnly
                      row={row}
                      account={item}
                      targets={{ [target]: name }}
                      close={() => setEditing('')}
                      saved={() => {
                        setEditing('')
                        setStatus(undefined)
                        setRevision((value) => value + 1)
                      }}
                    />
                  )}
                </div>
              )) ?? [],
        )}
      <a
        className="justify-self-start text-accent underline"
        href="/settings/connections"
        target="_blank"
        rel="noopener noreferrer"
      >
        {t('composio.connectApp')}
      </a>
    </div>
  )
}
