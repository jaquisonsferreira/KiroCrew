import { Btn } from '../components/ui'
import ErrorNotice from '../components/ErrorNotice'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { EventFlow } from '../api/client/config'

export function FlowGithub({ flow, update }: { flow: EventFlow; update: (patch: Partial<EventFlow>) => void }) {
  const { t } = useTranslation()
  const { data: config, isError } = useQuery({
    queryKey: ['event-flows', 'githubConfig'],
    queryFn: () => api.eventFlows({ op: 'githubConfig' }),
  })
  const [repos, set] = useState<string[]>([])
  const [busy, lock] = useState(false)
  const [error, fail] = useState(false)
  const [page, more] = useState(1)
  const [search, filter] = useState('')
  const load = async () => {
    lock(true)
    fail(false)
    try {
      const data = await api.eventFlows({ op: 'repositories', installation: flow.installation, page: page || 1 })
      set(page > 1 ? [...repos, ...(data.repositories || [])] : data.repositories || [])
      more(data.more ? page + 1 : 0)
    } catch {
      fail(true)
    } finally {
      lock(false)
    }
  }
  if (flow.source === 'webhook')
    return isError ? (
      <ErrorNotice message={t('flows.appError')} />
    ) : config?.url && flow.id ? (
      <p className="text-xs break-all">
        Relay · {config.url}/hooks/{flow.id}
      </p>
    ) : null
  return (
    <div className="grid gap-2">
      {config?.install && (
        <a className="text-accent" href={config.install} target="_blank" rel="noreferrer">
          {t('flows.installApp')}
        </a>
      )}
      <p className="text-xs text-muted">{t('flows.appSetup')}</p>
      {config?.url && <code className="text-xs break-all">{config.url}/github</code>}
      <label className="grid gap-1 min-w-0">
        {t('flows.installation')}
        <input
          aria-label={t('flows.installation')}
          className="min-w-0 w-full border border-border rounded-lg p-2"
          disabled={busy}
          value={flow.installation || ''}
          inputMode="numeric"
          onChange={(e) => {
            more(1)
            set([])
            filter('')
            update({ installation: e.target.value.trim(), repos: [], active: false })
          }}
        />
      </label>
      <Btn
        disabled={busy || !flow.installation}
        className="justify-center rounded-lg p-2 disabled:opacity-40"
        onClick={load}
      >
        {t(page > 1 ? 'flows.moreRepos' : 'flows.loadRepos')}
      </Btn>
      {(error || isError) && <ErrorNotice message={t('flows.appError')} />}
      {!!repos.length && (
        <input
          className="min-w-0 w-full border border-border rounded-lg p-2"
          type="search"
          aria-label={t('flows.searchRepositories')}
          placeholder={t('flows.searchRepositories')}
          value={search}
          onChange={(e) => filter(e.target.value)}
        />
      )}
      <div className="overflow-auto max-h-48">
        {Array.from(new Set([...flow.repos, ...repos]))
          .filter((r) => r.toLowerCase().includes(search.toLowerCase()))
          .map((repo) => (
            <label className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 py-1 break-all" key={repo}>
              <input
                type="checkbox"
                aria-label={repo}
                checked={flow.repos.includes(repo)}
                onChange={(e) =>
                  update({ repos: e.target.checked ? [...flow.repos, repo] : flow.repos.filter((r) => r !== repo) })
                }
              />
              {repo}
            </label>
          ))}
      </div>
    </div>
  )
}
