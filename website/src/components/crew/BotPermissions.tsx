import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '../../api/client'
import type { BotPolicy, BotAccess } from '../../api/client/config'
import { MEMBERS_ROSTER_QUERY_KEY } from '../../api/membersQuery'
import ErrorNotice from '../ErrorNotice'
import SimpleSelect from '../SimpleSelect'
import { Btn } from '../ui'

type Props = { name: string; onDirtyChange?: (dirty: boolean) => void; onBusyChange?: (busy: boolean) => void }

export function BotPermissions(props: Props) {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: ['bot-permissions', props.name],
    queryFn: () => api.botPermissions(props.name),
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  })
  if (query.isError)
    return (
      <ErrorNotice
        message={t('botAccess.error')}
        askAgent
        actions={
          <Btn type="button" onClick={() => void query.refetch()}>
            {t('pages.sessionsTab.retry')}
          </Btn>
        }
      />
    )
  if (!query.data) return <p>{t('settings.secrets.loading')}</p>
  return <PermissionForm {...props} initial={query.data} />
}

function PermissionForm({ name, initial, onDirtyChange, onBusyChange }: Props & { initial: BotAccess }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [record, setRecord] = useState(initial)
  const [policy, setPolicy] = useState(record.policy)
  const [selectPeers, setSelectPeers] = useState(Boolean(record.policy.peers?.length))
  const [approval, setApproval] = useState(record.approval)
  const dirty = JSON.stringify(policy) !== JSON.stringify(record.policy) || approval !== record.approval
  const save = useMutation({
    mutationFn: async () => {
      let current = record
      if (JSON.stringify(policy) !== JSON.stringify(current.policy)) {
        current = { ...current, ...(await api.saveBotPermissions(current.bot, policy, current.revision)) }
        setRecord(current)
        client.setQueryData(['bot-permissions', name], current)
      }
      if (approval !== current.approval) {
        await api.updateKirocrewAgent(name, { approval_mode: approval, expected_approval_mode: current.approval })
        current = { ...current, approval }
        setRecord(current)
        client.setQueryData(['bot-permissions', name], current)
        void client.invalidateQueries({ queryKey: MEMBERS_ROSTER_QUERY_KEY })
        void client.invalidateQueries({ queryKey: ['kirocrew-agents'] })
      }
    },
  })
  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])
  useEffect(() => {
    onBusyChange?.(save.isPending)
    return () => onBusyChange?.(false)
  }, [save.isPending, onBusyChange])
  const canAsk = (value: BotPolicy) =>
    value.live === 'read' && value.history === 'all' && value.workers === 'manage'
  const change = (patch: Partial<BotPolicy>) => {
    const next = { ...policy, ...patch }
    if (!canAsk(next)) next.owner = 'off'
    if (next.workers !== 'manage') next.create = false
    if (next.history === 'own' && next.peers === null) {
      next.peers = []
      setSelectPeers(false)
    }
    setPolicy(next)
    save.reset()
  }
  const labels = {
    all: t('botAccess.all'),
    off: t('composio.off'),
    read: t('composio.read'),
    own: t('botAccess.own'),
    ask: t('botAccess.ask'),
    selected: t('botAccess.selected'),
    manage: t('composio.manage'),
    allow: t('botAccess.allow'),
    normal: t('components.approvalModePicker.normal_label'),
    trust_reads: t('components.approvalModePicker.reads_label'),
    trust: t('components.approvalModePicker.trust_label'),
  }
  function row<K extends keyof typeof labels>(
    label: string,
    value: string,
    options: K[],
    select: (key: K) => void,
    disabled = false,
    hint?: string,
  ) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2">
        <div className="min-w-0 flex-1 basis-48">
          <span className="font-medium">{label}</span>
          {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
        </div>
        <SimpleSelect
          aria-label={label}
          options={options}
          optionLabels={options.map((key) => labels[key])}
          value={value}
          disabled={disabled || save.isPending}
          onChange={(key) => {
            const item = options.find((opt) => opt === key)
            if (item) select(item)
          }}
        />
      </div>
    )
  }
  function choices(key: 'peers' | 'workspaces', items: Record<string, string>) {
    const values = policy[key]
    if (!values) return null
    return (
      <div className="grid max-h-40 gap-2 overflow-y-auto rounded-md bg-bg-hover p-3 sm:grid-cols-2">
        {Object.entries(items).map(([id, label]) => (
          <label key={id} className="flex min-w-0 items-center gap-2">
            <input
              type="checkbox"
              aria-label={label}
              checked={values.includes(id)}
              disabled={save.isPending}
              onChange={(e) =>
                change({ [key]: e.target.checked ? [...values, id] : values.filter((item) => item !== id) })
              }
            />
            <span className="truncate" title={label}>
              {label}
            </span>
          </label>
        ))}
        {!Object.keys(items).length && <span>{t('composio.off')}</span>}
      </div>
    )
  }
  const peers = Object.fromEntries(Object.entries(record.bots).filter(([id]) => id !== record.bot))
  const mode = approval || 'trust'
  const modeDescription =
    mode === 'normal'
      ? t('pages.membersPage.profile_mode_normal_desc', { name })
      : mode === 'trust_reads'
        ? t('pages.membersPage.profile_mode_reads_desc', { name })
        : t('pages.membersPage.profile_mode_trust_desc', { name })
  return (
    <div className="grid gap-5 text-[13px]">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,390px),1fr))] items-start gap-7">
        <section>
          <h3 className="font-semibold text-accent">{t('botAccess.visibility')}</h3>
          {row(t('botAccess.history'), policy.history, ['off', 'own', 'all'], (history) => change({ history }))}
          {row(
            t('botAccess.live'),
            policy.live,
            ['off', 'read'],
            (live) => change({ live }),
            policy.history === 'off',
          )}
          {row(
            t('botAccess.peers'),
            policy.peers === null ? 'all' : selectPeers ? 'selected' : 'off',
            policy.history === 'own' ? ['off', 'selected'] : ['off', 'selected', 'all'],
            (v) => {
              setSelectPeers(v === 'selected')
              change({ peers: v === 'all' ? null : [] })
            },
            policy.history === 'off',
          )}
          {policy.history !== 'off' && selectPeers && choices('peers', peers)}
          {row(
            t('pages.overview.kiroCrewCfgTab.workspaces'),
            policy.workspaces === null ? 'all' : 'selected',
            ['all', 'selected'],
            (v) => change({ workspaces: v === 'all' ? null : [] }),
          )}
          {choices('workspaces', Object.fromEntries(record.workspaces.map((space) => [space, space])))}
        </section>
        <section>
          <h3 className="font-semibold text-accent">{t('botAccess.actions')}</h3>
          {row(t('botAccess.workers'), policy.workers, ['off', 'read', 'manage'], (workers) =>
            change({ workers }),
          )}
          {row(
            t('botAccess.create'),
            policy.create ? 'allow' : 'off',
            ['off', 'allow'],
            (v) => change({ create: v === 'allow' }),
            policy.workers !== 'manage',
          )}
          {row(
            t('composio.owner'),
            policy.owner,
            ['off', 'ask'],
            (owner) => change({ owner }),
            !canAsk(policy),
            t('botAccess.review'),
          )}
          {row(
            t('components.crewEditor.pane_schedules'),
            policy.schedules,
            ['off', 'read', 'manage'],
            (schedules) => change({ schedules }),
          )}
          {row(
            t('botAccess.commands'),
            mode,
            ['normal', 'trust_reads', 'trust'],
            (value) => {
              setApproval(value)
              save.reset()
            },
            false,
            modeDescription,
          )}
        </section>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 bg-card py-3">
        {save.isError && <ErrorNotice message={t('botAccess.error')} />}
        {save.isSuccess && !dirty && (
          <span role="status" className="mr-auto text-muted">
            {t('pages.overview.agentCfgTab.saved')}
          </span>
        )}
        {dirty && (
          <Btn
            type="button"
            disabled={save.isPending}
            onClick={() => {
              setSelectPeers(Boolean(record.policy.peers?.length))
              setPolicy(record.policy)
              setApproval(record.approval)
              save.reset()
            }}
          >
            {t('settings.secrets.cancel')}
          </Btn>
        )}
        <Btn
          type="button"
          primary
          disabled={!dirty || save.isPending || policy.workspaces?.length === 0}
          onClick={() => save.mutate()}
        >
          {t('settings.secrets.save')}
        </Btn>
      </div>
    </div>
  )
}
