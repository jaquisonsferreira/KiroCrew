import { useFlowList } from './useFlowList'
import { withBase } from '../lib/basePath'
import ErrorNotice from '../components/ErrorNotice'
import { useQuery } from '@tanstack/react-query'
import { membersRosterQuery } from '../api/membersQuery'
import type { MemberRosterRow } from '../api/client'
import { crewDisplayName } from '../components/AgentSelector'
import CrewAvatar from '../components/CrewAvatar'
import { TriggerFields } from './FlowForm'
import { FlowGithub } from './FlowGithub'
import { StepFields, validStep, RunSteps } from './FlowSteps'
import { BotComputer } from '../components/crew/BotComputer'
import { Clock, GitBranch, ShieldCheck, Blocks, Sparkles } from 'lucide-react'
import { newSketch, implement } from './sketch'
import EventBoard from './EventCanvas'
import { appendBot, connect, layout, removeBot } from './eventGraph'
import SimpleSelect from '../components/SimpleSelect'
import { useConfirm } from '../components/ConfirmDialog'
import { useState, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  PencilRuler,
  Check,
  X,
  Copy,
  Filter,
  GitPullRequest,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Webhook,
  Workflow,
  Zap,
} from 'lucide-react'
import { api } from '../api/client'
import type { EventFlow as Flow, EventFlowResponse } from '../api/client/config'

const events = [
  'pr.opened',
  'pr.merged',
  'pr.updated',
  'pr.reviewRequested',
  'pr.ready',
  'pr.closed',
  'issue.opened',
  'issue.closed',
  'issue.labeled',
  'comment',
  'ci.failed',
]
const field = 'rounded-lg bg-bg border border-border px-3 py-2 w-full text-sm focus:border-accent'
const button =
  'inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 font-medium hover:bg-accent-subtle disabled:opacity-40 cursor-pointer disabled:cursor-default'
const primary = button + ' bg-accent text-accent-fg hover:bg-accent-hover'
const eventKey = (key: string) => 'flows.' + key.replace('.', '_')
const parseList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

export function newFlow(bot: string): Flow {
  return {
    name: '',
    source: 'github',
    event: 'pr.opened',
    repos: [],
    branch: '',
    labels: [],
    humans: true,
    ready: true,
    active: false,
    path: '',
    equals: '',
    steps: [{ bot, prompt: '' }],
  }
}

function Source({ source }: { source: Flow['source'] }) {
  const Icon =
    source === 'sketch' ? PencilRuler : source === 'manual' ? Play : source === 'webhook' ? Webhook : GitPullRequest
  return <Icon size={18} />
}

function example(flow: Flow) {
  const repo = { full_name: flow.repos[0] || 'org/repo' }
  const user = { type: 'User' }
  const labels = flow.labels.map((name) => ({ name }))
  const action =
    (
      {
        'pr.merged': 'closed',
        'pr.updated': 'synchronize',
        'pr.reviewRequested': 'review_requested',
        'pr.ready': 'ready_for_review',
        'pr.closed': 'closed',
        'issue.closed': 'closed',
        'issue.labeled': 'labeled',
      } as Record<string, string>
    )[flow.event] || 'opened'
  const item = { number: 42, user, labels }
  const base = { repository: repo, sender: user, action }
  if (flow.source === 'webhook' || flow.source === 'manual') return { type: flow.event, id: 'sample-1', data: {} }
  if (flow.event === 'ci.failed')
    return {
      ...base,
      action: 'completed',
      workflow_run: { id: 42, head_branch: flow.branch || 'main', conclusion: 'failure' },
    }
  if (flow.event === 'comment') return { ...base, action: 'created', issue: item, comment: { body: 'Review' } }
  if (flow.event.startsWith('issue.')) return { ...base, issue: item }
  return {
    ...base,
    pull_request: { ...item, base: { ref: flow.branch || 'main' }, draft: false, merged: flow.event === 'pr.merged' },
  }
}

function kindFor(flow: Flow) {
  if (flow.event === 'comment') return 'issue_comment'
  if (flow.event === 'ci.failed') return 'workflow_run'
  return flow.event.startsWith('issue.') ? 'issues' : 'pull_request'
}

function Clipboard({ value }: { value: string }) {
  const { t } = useTranslation()
  const [status, set] = useState('')
  return (
    <div className="flex items-center gap-1">
      <input
        aria-label={t('flows.copy')}
        readOnly
        className={field + ' font-mono'}
        value={value}
        onFocus={(e) => e.target.select()}
      />
      <button
        className={button}
        aria-label={t('flows.copy')}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            set('ok')
          } catch {
            set('error')
          }
        }}
      >
        {status === 'ok' ? <Check size={16} /> : <Copy size={16} />}
      </button>
      {status === 'error' && <ErrorNotice message={t('flows.error')} />}
    </div>
  )
}

type FlowMember = Pick<MemberRosterRow, 'name' | 'display_name'> & { avatar?: unknown }

function botProfiles(bots: Record<string, string>, roster: readonly FlowMember[]) {
  const members = new Map(roster.map((row) => [row.name, row]))
  return new Map(
    Object.entries(bots).map(([id, name]) => {
      const member = members.get(name)
      return [id, { name: crewDisplayName(member ?? { name }), avatar: member?.avatar }]
    }),
  )
}

export function Editor({
  roster = [],
  initial,
  bots,
  data,
  refresh,
  onBack,
  onSave,
}: {
  initial: Flow
  roster?: readonly FlowMember[]
  data?: EventFlowResponse
  refresh?: () => Promise<void>
  bots: Record<string, string>
  onBack: () => void
  onSave: (flow: Flow, rotate: boolean) => Promise<EventFlowResponse | undefined>
}) {
  const { t } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()
  const sources = ['github', 'poll', 'webhook', 'manual', 'composio', 'githubApp', 'schedule']
  const [flow, set] = useState(initial)
  const edits = useRef(0)
  const choices = events.slice(0, flow.source === 'poll' ? 2 : undefined)
  const sketch = flow.source === 'sketch'
  const [node, select] = useState(initial.id || initial.source === 'sketch' ? -2 : 0)
  const [sample, input] = useState('')
  const [feedback, notify] = useState('')
  const [busy, lock] = useState(false)
  const [secret, reveal] = useState('')
  const [dirty, mark] = useState(!initial.id)
  const github = flow.source === 'githubApp' || flow.source === 'github' || flow.source === 'poll'
  const external = flow.source === 'github' || flow.source === 'webhook' || flow.source === 'composio'
  const accounts = data?.accounts || []
  const uniqueAccounts = [...new Map(accounts.map((a) => [a.id, a])).values()]
  const runs = data?.runs.filter((r) => r.flow === flow.id && r.revision === flow.revision) || []
  const latest =
    runs.find((r) => ['approval', 'waiting', 'running', 'failed', 'interrupted'].includes(r.status)) ||
    runs.find((r) => r.nodes && Object.keys(r.nodes).length)
  const [history, talk] = useState<{ question: string; answer: string }[]>([])
  const [author, choose] = useState(Object.keys(bots)[0] || '')
  const [request, describe] = useState('')
  const [hidden, hide] = useState(false)
  const [desktop, watch] = useState(false)
  const [versions, listVersions] = useState<EventFlowResponse['versions']>([])
  const [proposal, review] = useState(false)
  const update = (patch: Partial<Flow>) => {
    const next = { ...flow, ...patch }
    next.steps = next.steps.map((s, i) => {
      if (s.kind === 'join') s = { ...s, inputs: s.inputs?.filter((n) => n !== (next.canvas?.parents[i] ?? i + 1)) }
      const parent = next.canvas?.parents[i] ?? i + 1
      const { branch, ...rest } = s
      if (next.steps[parent - 2]?.kind !== 'condition') return rest
      return {
        ...rest,
        branch:
          branch ||
          (next.canvas?.parents.some((p, j) => p === parent && j !== i && next.steps[j]?.branch === 'yes')
            ? 'no'
            : 'yes'),
      }
    })
    edits.current++
    set(next)
    mark(true)
    notify('')
    reveal('')
  }
  const step = flow.steps[node - 2]
  const profiles = botProfiles(bots, roster)
  const botNames = Object.keys(bots)
  const botAvatar = (id: string, size: number) => (
    <CrewAvatar key={id} seed={bots[id]} avatar={profiles.get(id)?.avatar} size={size} />
  )
  const botOptions = {
    options: botNames,
    optionLabels: botNames.map((id) => profiles.get(id)!.name),
    optionIcons: botNames.map((id) => botAvatar(id, 20)),
  }
  const canSave =
    flow.name.trim() &&
    (!github || flow.repos.length) &&
    (flow.source !== 'composio' || (flow.event.trim() && flow.triggerAccount)) &&
    flow.steps.every((s) => validStep(s, bots, accounts))
  const stepChange = (replacement: Flow['steps'][number]) =>
    update({ steps: flow.steps.map((s, i) => (i === node - 2 ? replacement : s)) })
  const graph = flow.canvas ?? layout(flow.steps.map((_, i) => i + 1))
  const blocks = [
    {
      kind: t('flows.trigger'),
      title: t(eventKey(flow.source)),
      icon: <Source source={flow.source} />,
      detail: github ? t(eventKey(flow.event)) : flow.event || t('flows.trigger'),
    },
    {
      kind: t('flows.filters'),
      title: t('flows.filters'),
      icon: <Filter size={18} />,
      detail:
        [flow.branch, ...flow.labels, flow.path, github && flow.humans && t('flows.humans')]
          .filter(Boolean)
          .join(' · ') || t('flows.all'),
    },
    ...flow.steps.map((s, i) => ({
      inputs: s.inputs,
      kind: t('flows.step') + ' ' + (i + 1),
      title:
        s.kind && s.kind !== 'bot' ? t('flows.kind_' + s.kind) : profiles.get(s.bot || '')?.name || t('flows.botName'),
      icon:
        s.bot && bots[s.bot] ? (
          botAvatar(s.bot, 20)
        ) : s.kind === 'wait' ? (
          <Clock size={18} />
        ) : s.kind === 'condition' ? (
          <GitBranch size={18} />
        ) : s.kind === 'approval' ? (
          <ShieldCheck size={18} />
        ) : s.kind === 'composio' ? (
          <Blocks size={18} />
        ) : (
          <Workflow size={18} />
        ),
      detail:
        s.kind === 'join'
          ? String(1 + (s.inputs?.length || 0)) + ' · ' + t('flows.inputData')
          : s.kind === 'subflow'
            ? data?.flows.find((f) => f.id === s.flow)?.name || t('flows.childFlow')
            : s.kind === 'wait'
              ? s.seconds + ' s'
              : s.kind === 'condition'
                ? s.path + ' = ' + s.value
                : s.kind === 'composio'
                  ? s.tool || t('flows.action')
                  : s.prompt || t('flows.instructions'),
      branch: s.branch ? t('flows.' + s.branch) : undefined,
      status: dirty ? undefined : latest?.nodes?.[String(i + 2)]?.status,
    })),
  ]
  const inputs = blocks.flatMap((_, i) =>
    i > 0 && (graph.parents[node - 2] === i || connect(graph, i, node) !== graph) ? [String(i)] : [],
  )
  const activate = async (op: 'save' | 'rotate' | 'preview' | 'run') => {
    lock(true)
    notify('')
    try {
      if (op === 'save' || op === 'rotate') {
        const submitted = edits.current
        const result = await onSave(flow, op === 'rotate')
        if (result?.flow) {
          const saved = result.flow
          const changed = submitted !== edits.current
          set((current) => (changed ? { ...current, id: saved.id, revision: saved.revision } : saved))
          reveal(result.secret || '')
          mark(changed)
          review(false)
          if (!changed) notify('saved')
          void refresh?.()
          if (result.secret) select(0)
        }
      } else {
        const payload: unknown = JSON.parse(sample || JSON.stringify(example(flow)))
        const result = await api.eventFlows({
          op,
          flow,
          id: flow.id,
          revision: flow.revision,
          kind: kindFor(flow),
          sample: payload,
        })
        if (op === 'run') void refresh?.()
        notify(op === 'preview' && result.status === 'queued' ? 'matched' : result.status || 'error')
      }
    } catch (e) {
      notify(e instanceof SyntaxError ? 'invalidJson' : 'error')
    } finally {
      lock(false)
    }
  }
  const removeStep = (id: number) => {
    if (id < 2 || flow.steps.length <= 1 || graph.locked?.includes(String(id))) return
    update({
      canvas: removeBot(graph, id),
      steps: flow.steps
        .filter((_, i) => i !== id - 2)
        .map((s) =>
          s.kind === 'join' ? { ...s, inputs: s.inputs?.filter((n) => n !== id).map((n) => (n > id ? n - 1 : n)) } : s,
        ),
    })
    select(-2)
  }
  const requestRun = async () => {
    hide(false)
    select(-1)
    if (!busy && !dirty && (await confirm({ title: t('flows.runHelp'), confirmLabel: t('flows.run') })))
      void activate('run')
  }
  const sampleValue = sample || JSON.stringify(example(flow), null, 2)
  return (
    <div className="flex flex-col h-full min-h-0 text-sm">
      {confirmDialog}
      {!hidden && (
        <>
          <header className="flex items-center gap-2 flex-wrap p-3 border-b border-border">
            <button
              aria-label={t('flows.back')}
              className={button}
              onClick={async () => {
                if (!dirty || (await confirm({ title: t('flows.discard'), confirmLabel: t('flows.back') }))) onBack()
              }}
            >
              <ArrowLeft size={18} />
            </button>
            <input
              aria-label={t('flows.name')}
              className="font-semibold text-base px-2 flex-1 min-w-32"
              placeholder={t('flows.name')}
              value={flow.name}
              maxLength={180}
              onChange={(e) => update({ name: e.target.value })}
            />
            {!sketch && flow.source !== 'manual' && (
              <label className="flex items-center gap-2">
                <input
                  aria-label={t('flows.active')}
                  type="checkbox"
                  disabled={proposal}
                  checked={flow.active}
                  onChange={(e) => update({ active: e.target.checked })}
                />
                {t('flows.active')}
              </label>
            )}
            {flow.id && (
              <button
                className={button}
                disabled={busy || dirty}
                onClick={async () => {
                  try {
                    listVersions(
                      (await api.eventFlows({ op: 'versions', id: flow.id, revision: flow.revision })).versions,
                    )
                    select(-4)
                  } catch {
                    notify('error')
                  }
                }}
              >
                {t('flows.versions')}
              </button>
            )}
            {botNames.length > 0 && (
              <button
                className={button}
                aria-label={t('flows.suggest')}
                title={t('flows.suggest')}
                onClick={() => select(-3)}
              >
                <Sparkles size={16} />
              </button>
            )}
            {!sketch && (
              <button className={button} onClick={() => select(-1)}>
                <Play size={15} />
                {t('flows.test')}
              </button>
            )}
            <button disabled={!canSave || busy} className={primary} onClick={() => void activate('save')}>
              {t(proposal ? 'flows.acceptProposal' : 'flows.save')}
            </button>
          </header>
          {latest && !dirty && refresh && (
            <details key={latest.id} className="px-5 py-2 max-h-64 overflow-auto border-b border-border shrink-0">
              <summary className="cursor-pointer text-accent">
                #{latest.id} · {t(eventKey(latest.status))}
              </summary>
              <RunSteps run={latest} refresh={refresh} />
            </details>
          )}
          {feedback === 'error' || feedback === 'invalidJson' ? (
            <ErrorNotice message={t(eventKey(feedback))} />
          ) : (
            feedback && (
              <div className="px-5 py-2 bg-accent-subtle" role="status">
                {t(eventKey(feedback))}
              </div>
            )
          )}
        </>
      )}
      <div className="flex flex-col md:flex-row flex-1 min-h-0 overflow-hidden">
        <div className="min-w-0 flex-1 min-h-0 relative">
          <EventBoard
            runTrigger={requestRun}
            removeStep={removeStep}
            duplicateStep={(id) => {
              const canvas = appendBot(graph, graph.parents[id - 2])
              update({ steps: [...flow.steps, { ...flow.steps[id - 2] }], canvas })
              select(flow.steps.length + 2)
            }}
            blockData={(id) =>
              id === 0
                ? { source: flow.source, event: flow.event, repos: flow.repos }
                : id === 1
                  ? {
                      branch: flow.branch,
                      labels: flow.labels,
                      humans: flow.humans,
                      ready: flow.ready,
                      path: flow.path,
                      equals: flow.equals,
                    }
                  : flow.steps[id - 2]
            }
            hidden={hidden}
            toggle={() => hide(!hidden)}
            blocks={sketch ? [] : blocks}
            canAdd={!!botNames.length && flow.steps.length < 16}
            promote={(item) => {
              update(implement(flow, botNames[0], item))
              select(flow.steps.length + 2)
            }}
            graph={graph}
            selected={node}
            open={select}
            change={(canvas) => update({ canvas })}
            add={(from, point) => {
              const canvas = appendBot(graph, from)
              if (point && Math.abs(point.x) < 99000 && Math.abs(point.y) < 99000)
                canvas.positions[canvas.positions.length - 1] = point
              update({ steps: [...flow.steps, { bot: botNames[0] || '', prompt: '' }], canvas })
              select(flow.steps.length + 2)
            }}
          />
        </div>
        {!hidden && node !== -2 && (
          <aside
            key={node}
            className="relative border-t md:border-t-0 md:border-l border-border p-5 overflow-auto bg-card md:w-[340px] max-h-[44%] md:max-h-none shrink-0"
          >
            <button
              className="absolute top-3 right-3 p-2 rounded-lg hover:bg-bg-hover"
              aria-label={t('flows.closePanel')}
              onClick={() => select(-2)}
            >
              <X size={16} />
            </button>
            <div className="grid gap-4 [&_label]:grid [&_label]:gap-2">
              {node === -4 && (
                <>
                  <h2>{t('flows.versions')}</h2>
                  {!versions?.length && <p>{t('flows.noVersions')}</p>}
                  {versions?.map((version, i) => (
                    <div className="border-b border-border py-2 grid gap-1" key={i}>
                      <strong>{version.flow.name}</strong>
                      {new Date(version.created * 1000).toLocaleString()}
                      <button
                        className={button}
                        onClick={() => {
                          edits.current++
                          set({ ...version.flow, revision: flow.revision, active: false })
                          mark(true)
                          review(true)
                          select(-2)
                          notify('reviewProposal')
                        }}
                      >
                        {t('flows.restore')}
                      </button>
                    </div>
                  ))}
                </>
              )}
              {node === -3 && (
                <>
                  <h2 className="font-semibold">{t('flows.suggest')}</h2>
                  <SimpleSelect
                    aria-label={t('flows.botName')}
                    {...botOptions}
                    value={author}
                    onChange={(v) => {
                      choose(v)
                      talk([])
                    }}
                  />
                  <p className="text-xs text-muted">{t('flows.shareBoard')}</p>
                  {history.map(({ question, answer }, i) => (
                    <div key={i} className="text-sm whitespace-pre-wrap break-words">
                      <strong>{question}</strong>
                      <p className="mt-2">{answer}</p>
                    </div>
                  ))}
                  {!!history.length && (
                    <button className={button} onClick={() => talk([])}>
                      {t('flows.clearTalk')}
                    </button>
                  )}
                  <label>
                    {t('flows.suggestRequest')}
                    <textarea
                      className={field}
                      rows={4}
                      maxLength={3000}
                      value={request}
                      onChange={(e) => describe(e.target.value)}
                    />
                  </label>
                  <div className="flex gap-2">
                    {['discuss', 'propose'].map((op) => (
                      <button
                        key={op}
                        className={op === 'discuss' ? button : primary}
                        disabled={busy || !request.trim() || (op === 'propose' && github && !flow.repos.length)}
                        onClick={async () => {
                          lock(true)
                          try {
                            const result = await api.eventFlows({ op, bot: author, request, flow, history })
                            if (result.answer) {
                              talk([...history.slice(-5), { question: request, answer: result.answer }])
                              describe('')
                            } else if (result.flow?.canvas) {
                              const canvas = result.flow.canvas
                              const arranged = layout(canvas.parents)
                              const y = Math.max(0, ...(canvas.items || []).map((item) => item.y + item.height + 100))
                              update({
                                ...result.flow,
                                canvas: {
                                  ...canvas,
                                  positions: arranged.positions.map((p) => ({ ...p, y: Math.min(99000, p.y + y) })),
                                },
                              })
                              select(2)
                              review(true)
                              notify('reviewProposal')
                            } else notify('error')
                          } catch {
                            notify('error')
                          } finally {
                            lock(false)
                          }
                        }}
                      >
                        {t(op === 'discuss' ? 'flows.discuss' : 'flows.makePlan')}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {node === 0 && (
                <>
                  <h2 className="font-semibold text-base">{t('flows.trigger')}</h2>
                  <label>
                    {t('flows.source')}
                    <SimpleSelect
                      aria-label={t('flows.source')}
                      options={sources}
                      optionLabels={sources.map((x) => t(eventKey(x)))}
                      value={flow.source}
                      onChange={(value) => {
                        const source = value as Flow['source']
                        update({
                          source,
                          minutes: source === 'schedule' ? 60 : undefined,
                          triggerAccount: source === 'composio' ? uniqueAccounts[0]?.id : undefined,
                          installation: source === 'githubApp' ? '' : undefined,
                          repos: [],
                          event: source === 'githubApp' || source === 'github' || source === 'poll' ? 'pr.opened' : '',
                          active: false,
                          branch: '',
                          labels: [],
                        })
                        input('')
                      }}
                    />
                  </label>
                  {flow.source === 'schedule' && (
                    <label>
                      {t('flows.interval')}
                      <input
                        className={field}
                        type="number"
                        min={1}
                        max={43200}
                        value={flow.minutes || ''}
                        onChange={(e) => update({ minutes: Number(e.target.value) })}
                      />
                    </label>
                  )}
                  {github && (
                    <>
                      {flow.source === 'githubApp' ? (
                        <FlowGithub flow={flow} update={update} />
                      ) : (
                        <label>
                          {t('flows.repos')}
                          <input
                            aria-label={t('flows.repos')}
                            className={field}
                            placeholder="org/repo, org/web"
                            defaultValue={flow.repos.join(', ')}
                            onChange={(e) => update({ repos: parseList(e.target.value) })}
                          />
                        </label>
                      )}
                      <label>
                        {t('flows.eventName')}
                        <SimpleSelect
                          aria-label={t('flows.eventName')}
                          options={choices}
                          optionLabels={choices.map((x) => t(eventKey(x)))}
                          value={flow.event}
                          onChange={(value) => {
                            update({ event: value, branch: '', labels: [] })
                            input('')
                          }}
                        />
                      </label>
                      {flow.source === 'poll' && <p className="text-muted text-xs">{t('flows.pollHelp')}</p>}
                    </>
                  )}
                  {flow.source === 'composio' &&
                    (uniqueAccounts.length ? (
                      <label>
                        {t('flows.account')}
                        <SimpleSelect
                          aria-label={t('flows.account')}
                          options={uniqueAccounts.map((a) => a.id)}
                          optionLabels={uniqueAccounts.map((a) => a.app + ' · ' + a.alias)}
                          value={flow.triggerAccount || ''}
                          onChange={(triggerAccount) => update({ triggerAccount, event: '', active: false })}
                        />
                      </label>
                    ) : (
                      <p>{t('flows.noAccount')}</p>
                    ))}
                  {flow.source === 'composio' && (
                    <TriggerFields key={flow.triggerAccount} flow={flow} dirty={dirty} update={update} />
                  )}
                  {flow.source === 'webhook' && (
                    <label>
                      {t('flows.type')}
                      <input
                        aria-label={t('flows.type')}
                        className={field}
                        value={flow.event}
                        onChange={(e) => update({ event: e.target.value })}
                      />
                    </label>
                  )}
                  {flow.source === 'webhook' && <FlowGithub flow={flow} update={update} />}
                  {external && (
                    <div className="border-t border-border pt-4 grid gap-3">
                      <p className="text-muted text-xs leading-relaxed">
                        {t(
                          github
                            ? 'flows.ghHelp'
                            : flow.source === 'composio'
                              ? 'flows.composioHelp'
                              : 'flows.hookHelp',
                        )}{' '}
                        {github && <code>{kindFor(flow)}</code>}
                      </p>
                      {flow.id && !dirty ? (
                        <>
                          <Clipboard value={window.location.origin + withBase('/api/flow-events?id=' + flow.id)} />
                          {secret && (
                            <>
                              <strong>{t('flows.secret')}</strong>
                              <Clipboard value={secret} />
                              <button className={button} onClick={() => reveal('')}>
                                {t('flows.hide')}
                              </button>
                            </>
                          )}
                          {flow.source !== 'composio' && (
                            <button
                              className={button}
                              disabled={busy}
                              onClick={async () => {
                                if (await confirm({ title: t('flows.rotateConfirm'), confirmLabel: t('flows.rotate') }))
                                  void activate('rotate')
                              }}
                            >
                              {t('flows.rotate')}
                            </button>
                          )}
                        </>
                      ) : (
                        <span>{t('flows.saveFirst')}</span>
                      )}
                    </div>
                  )}
                </>
              )}
              {node === 1 && (
                <>
                  <h2 className="font-semibold text-base">{t('flows.filters')}</h2>
                  {github && (
                    <>
                      {(flow.event.startsWith('pr.') || flow.event === 'ci.failed') && (
                        <label>
                          {t('flows.branch')}
                          <input
                            aria-label={t('flows.branch')}
                            className={field}
                            value={flow.branch}
                            onChange={(e) => update({ branch: e.target.value })}
                          />
                        </label>
                      )}
                      {flow.event !== 'ci.failed' && (
                        <label>
                          {t('flows.labels')}
                          <input
                            aria-label={t('flows.labels')}
                            className={field}
                            defaultValue={flow.labels.join(', ')}
                            onChange={(e) => update({ labels: parseList(e.target.value) })}
                          />
                        </label>
                      )}
                      <label className="grid-cols-[auto_1fr]">
                        <input
                          aria-label={t('flows.humans')}
                          type="checkbox"
                          checked={flow.humans}
                          onChange={(e) => update({ humans: e.target.checked })}
                        />
                        {t('flows.humans')}
                      </label>
                      {flow.event.startsWith('pr.') && (
                        <label className="grid-cols-[auto_1fr]">
                          <input
                            aria-label={t('flows.ready')}
                            type="checkbox"
                            checked={flow.ready}
                            onChange={(e) => update({ ready: e.target.checked })}
                          />
                          {t('flows.ready')}
                        </label>
                      )}
                    </>
                  )}
                  <label>
                    {t('flows.path')}
                    <input
                      aria-label={t('flows.path')}
                      placeholder="data.plan"
                      className={field}
                      value={flow.path}
                      onChange={(e) => update({ path: e.target.value })}
                    />
                  </label>
                  <label>
                    {t('flows.equals')}
                    <input
                      aria-label={t('flows.equals')}
                      className={field}
                      value={flow.equals}
                      onChange={(e) => update({ equals: e.target.value })}
                    />
                  </label>
                </>
              )}
              {step && (
                <>
                  <h2 className="font-semibold text-base">
                    {t('flows.step')} {node - 1}
                  </h2>
                  <label>
                    {t('flows.inputFrom')}
                    <SimpleSelect
                      aria-label={t('flows.inputFrom')}
                      value={String(graph.parents[node - 2])}
                      options={inputs}
                      optionLabels={inputs.map((id) =>
                        Number(id) === 1
                          ? t('flows.filters')
                          : blocks[Number(id)].kind + ' · ' + blocks[Number(id)].title,
                      )}
                      onChange={(value) => update({ canvas: connect(graph, Number(value), node) })}
                    />
                  </label>
                  <StepFields
                    extra={inputs.map(Number).filter((i) => i > 1 && i !== graph.parents[node - 2])}
                    childrenFlows={(data?.flows || []).filter(
                      (f) => f.id !== flow.id && f.source === 'manual' && !f.steps.some((s) => s.kind === 'subflow'),
                    )}
                    step={step}
                    botOptions={botOptions}
                    accounts={accounts}
                    change={stepChange}
                  />
                  {step.bot && bots[step.bot] && (
                    <>
                      <button className={button} onClick={() => watch(!desktop)}>
                        {t('botDesktop.tab')}
                      </button>
                      {desktop && <BotComputer key={step.bot} name={bots[step.bot]} compact />}
                    </>
                  )}
                  <div className="flex gap-2">
                    <button
                      disabled={flow.steps.length === 1 || graph.locked?.includes(String(node))}
                      className={button}
                      onClick={() => removeStep(node)}
                    >
                      <Trash2 size={15} />
                      {t('flows.remove')}
                    </button>
                  </div>
                </>
              )}
              {node === -1 && (
                <>
                  <label>
                    {t('flows.sample')}
                    <textarea
                      aria-label={t('flows.sample')}
                      rows={13}
                      className={field + ' font-mono text-xs'}
                      value={sampleValue}
                      onChange={(e) => input(e.target.value)}
                    />
                  </label>
                  <button className={button} onClick={() => input('')}>
                    {t('flows.reset')}
                  </button>
                  <button className={primary} disabled={busy || !canSave} onClick={() => void activate('preview')}>
                    {t('flows.preview')}
                  </button>
                  <p className="text-xs text-muted">{t('flows.runHelp')}</p>
                  <button className={button + ' border border-border'} disabled={busy || dirty} onClick={requestRun}>
                    <Play size={15} />
                    {t('flows.run')}
                  </button>
                </>
              )}
              {!botNames.length && <p>{t('flows.noBot')}</p>}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}

export default function EventFlows() {
  const { t, i18n } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()
  const { data: roster = [] } = useQuery(membersRosterQuery)
  const { data, isError, refresh: invalidate } = useFlowList()
  const [draft, edit] = useState<Flow>()
  const [history, view] = useState(false)
  const [error, fail] = useState(false)
  const refresh = async () => {
    fail(false)
    await invalidate()
  }
  const [target, clear] = useState(new URLSearchParams(window.location.search))
  useEffect(() => {
    if (!data || draft || !target.size) return
    const bot = target.get('bot')
    const selected = data.flows.find((f) => f.id === target.get('flow'))
    if (selected) edit(selected)
    else if (bot && data.bots[bot]) edit(newFlow(bot))
    clear(new URLSearchParams())
  }, [data, target, draft])
  const profiles = botProfiles(data?.bots || {}, roster)
  const flows = data?.flows || []
  if (draft && data)
    return (
      <Editor
        initial={draft}
        bots={data.bots}
        roster={roster}
        data={data}
        refresh={refresh}
        onBack={() => edit(undefined)}
        onSave={async (flow, rotate) => api.eventFlows({ op: rotate ? 'rotate' : 'save', flow })}
      />
    )
  return (
    <div className="h-full overflow-auto text-sm">
      <div className="max-w-5xl mx-auto p-5 md:p-8 grid gap-5">
        {confirmDialog}
        <header className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="flex gap-3 items-center text-xl font-semibold">
            <Workflow className="text-accent" />
            {t('pages.capabilitiesPage.workflows_label')}
          </h1>
          <button
            className={button + ' ml-auto border border-border'}
            disabled={!data}
            onClick={() => edit(newSketch(t('flows.untitled')))}
          >
            <PencilRuler size={16} />
            {t('flows.blank')}
          </button>
          <button
            className={primary}
            disabled={!data}
            onClick={() => edit(newFlow(Object.keys(data?.bots || {})[0] || ''))}
          >
            <Plus size={16} />
            {t('flows.new')}
          </button>
        </header>
        <nav className="flex gap-1 border-b border-border pb-2">
          {[false, true].map((v) => (
            <button
              key={String(v)}
              className={button + (history === v ? ' bg-accent-subtle text-accent' : ' text-muted')}
              onClick={() => view(v)}
            >
              {t(v ? 'flows.history' : 'flows.library')}
            </button>
          ))}
          <button className={button + ' ml-auto'} aria-label={t('flows.refresh')} onClick={() => void refresh()}>
            <RefreshCw size={15} />
          </button>
        </nav>
        {(error || isError) && <ErrorNotice message={t('flows.error')} askAgent />}
        {data && !data.enabled && <p>{t('flows.off')}</p>}
        {data && !history && !flows.length && (
          <div className="grid sm:grid-cols-3 gap-3">
            {['pr.opened', 'pr.merged', 'webhook'].map((e) => (
              <button
                key={e}
                className="grid gap-3 rounded-xl border border-border bg-card p-5 hover:border-accent text-left"
                onClick={() =>
                  edit({
                    ...newFlow(Object.keys(data.bots)[0] || ''),
                    source: e === 'webhook' ? 'webhook' : 'github',
                    event: e === 'webhook' ? '' : e,
                    name: t(eventKey(e)),
                  })
                }
              >
                <span className="text-accent">{e === 'webhook' ? <Webhook /> : <GitPullRequest />}</span>
                <strong>{t(eventKey(e))}</strong>
                <span className="text-xs text-muted">{t('flows.template')}</span>
              </button>
            ))}
          </div>
        )}
        {data &&
          !history &&
          flows.map((f) => (
            <div key={f.id} className="flex items-center gap-3 border-b border-border pb-4">
              <Source source={f.source} />
              <button className="text-left flex-1 min-w-0" onClick={() => edit(f)}>
                <strong className="block truncate">{f.name}</strong>
                <span className="text-muted block truncate mt-1">
                  {f.source === 'sketch' ? (
                    t('flows.sketch')
                  ) : (
                    <>
                      {f.source === 'github' || f.source === 'poll' ? t(eventKey(f.event)) : t(eventKey(f.source))} →{' '}
                      {f.steps
                        .map((s) =>
                          s.bot ? profiles.get(s.bot)?.name || t('flows.botName') : t('flows.kind_' + s.kind),
                        )
                        .join(' → ')}
                    </>
                  )}
                </span>
              </button>
              {f.id && data.errors[f.id] && <ErrorNotice message={t('flows.pollError')} askAgent />}
              <span className={f.active ? 'text-ok-text' : 'text-muted'}>
                {t(
                  f.source === 'sketch'
                    ? 'flows.draftBoard'
                    : f.source === 'manual'
                      ? 'flows.manual'
                      : f.active
                        ? 'flows.active'
                        : 'flows.paused',
                )}
              </span>
              <button
                className={button}
                aria-label={t('flows.remove')}
                onClick={async () => {
                  if (await confirm({ title: t('flows.deleteConfirm'), confirmLabel: t('flows.remove') })) {
                    try {
                      await api.eventFlows({ op: 'remove', id: f.id, revision: f.revision })
                      await refresh()
                    } catch {
                      fail(true)
                    }
                  }
                }}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        {data && history && !data.runs.length && <p className="text-muted">{t('flows.empty')}</p>}
        {data &&
          history &&
          data.runs.map((r) => (
            <details key={r.id} className="pb-3 border-b border-border">
              <summary className="cursor-pointer">
                <span className="inline-flex gap-2 flex-wrap items-center">
                  <Zap size={14} className="text-accent" />
                  <strong>{flows.find((f) => f.id === r.flow)?.name}</strong>
                  {r.ref === 'manual' ? t('flows.manual') : r.ref}
                  <span className="text-muted">{new Date(r.created * 1000).toLocaleString(i18n.language)}</span>
                  <span className={r.status === 'completed' ? 'text-ok-text' : 'text-accent'}>
                    {t(eventKey(r.status))}
                  </span>
                </span>
              </summary>
              <p className="mt-3 whitespace-pre-wrap break-words">
                {r.step > 0 && (
                  <strong>
                    {t('flows.step')} {r.step} ·{' '}
                  </strong>
                )}
                {r.result || t(eventKey(r.status))}
              </p>
              <RunSteps run={r} refresh={refresh} askAgent />
            </details>
          ))}
      </div>
    </div>
  )
}
