import { useIsNarrowViewport } from '../hooks/useIsMobile'
import { pinchZoomed, useVisualViewport } from '../hooks/useVisualViewport'
import { fmtDateTimeNumeric, fmtNumber, fmtUnit } from '../i18n/format'
import { FlowEditorFrame, FlowOutline, StepPicker } from './FlowOutline'
import { createStep, type StepKind } from './flowStepFactory'
import { FlowAnalytics } from './FlowAnalytics'
import { fieldOptions, quickPaths } from './flowCompletion'
import { FlowEventSource } from './FlowVariableField'
import { EventShape, FlowSimulator } from './FlowSimulator'
import { FlowOperations } from './FlowOperations'
import { FlowRunSummary } from './FlowRunSummary'
import { Btn } from '../components/ui'
import { RouteFields, BudgetFields, validRouting } from './FlowRouting'
import { useFlowList } from './useFlowList'
import { flowLabelKey } from './flowLabels'
import { withBase } from '../lib/basePath'
import ErrorNotice from '../components/ErrorNotice'
import { useQuery } from '@tanstack/react-query'
import { membersRosterQuery } from '../api/membersQuery'
import type { MemberRosterRow } from '../api/client'
import { crewDisplayName } from '../components/AgentSelector'
import CrewAvatar from '../components/CrewAvatar'
import { TriggerFields } from './FlowForm'
import { FlowGithub } from './FlowGithub'
import { branchesFor, branchName, stepKey } from './FlowNodes'
import { StepFields, validStep, RunSteps } from './FlowSteps'
import { WakeFields } from './FlowWake'
import { BotComputer } from '../components/crew/BotComputer'
import { Clock, GitBranch, ShieldCheck, Blocks, Sparkles } from 'lucide-react'
import { newSketch, implement } from './sketch'
import EventBoard from './EventCanvas'
import { appendBot, connect, layout, removeBot } from './eventGraph'
import SimpleSelect from '../components/SimpleSelect'
import { useConfirm } from '../components/ConfirmDialog'
import { useState, useEffect, useRef, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  CalendarClock,
  List,
  Plug,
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
import type { EventFlow as Flow, EventFlowResponse, FlowExamples } from '../api/client/config'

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
const actionSize = 'justify-center gap-2 rounded-lg px-3 py-2 font-medium'
const createAction = ' flex-auto min-w-0 px-2 gap-1 sm:px-3 sm:gap-2'
const button = actionSize + ' border-transparent hover:bg-accent-subtle disabled:opacity-40'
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

const sourceIcons = {
  wake: Zap,
  sketch: PencilRuler,
  manual: Play,
  webhook: Webhook,
  schedule: CalendarClock,
  composio: Plug,
  github: GitPullRequest,
  githubApp: GitPullRequest,
  poll: GitPullRequest,
} satisfies Record<Flow['source'], typeof Play>

function Source({ source }: { source: Flow['source'] }) {
  const Icon = sourceIcons[source]
  return <Icon size={18} />
}

function example(flow: Flow) {
  if (flow.source === 'composio') return {
    type: 'composio.trigger.message',
    metadata: { trigger_slug: flow.event, connected_account_id: 'sample-account' },
    data: {},
  }
  if (flow.source === 'wake') return { bot: flow.wakeBot, ref: 'sample-1' }
  if (flow.source === 'schedule') return { scheduled_at: Math.floor(Date.now() / 1000) }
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
  const item = { number: 42, title: flow.name || flow.event, user, labels }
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
      <Btn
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
      </Btn>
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
  onSave: (flow: Flow, rotate: boolean, authorizeAutonomy?: boolean) => Promise<EventFlowResponse | undefined>
}) {
  const { t } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()
  const sources = ['github', 'poll', 'webhook', 'manual', 'composio', 'githubApp', 'schedule', 'wake']
  const [flow, set] = useState(initial)
  const edits = useRef(0)
  const choices = events.slice(0, flow.source === 'poll' ? 2 : undefined)
  const sketch = flow.source === 'sketch'
  const narrow = useIsNarrowViewport()
  const [node, setNode] = useState(narrow || initial.id || initial.source === 'sketch' ? -2 : 0)
  const [returnStep, setReturnStep] = useState<number>()
  const select = (next: number) => {
    setReturnStep(undefined)
    setNode(next)
  }
  const [outlineChoice, chooseOutline] = useState<boolean>()
  const outline = !sketch && (outlineChoice ?? narrow)
  const [after, insertAfter] = useState(1)
  const [sample, setSample] = useState<string>()
  const [examples, setExamples] = useState<FlowExamples>({})
  const [simulation, report] = useState<EventFlowResponse>()
  const scenario = useRef(0)
  const invalidate = () => {
    scenario.current++
    report(undefined)
    notify('')
  }
  const input = (text?: string) => {
    invalidate()
    setSample(text)
  }
  const [feedback, notify] = useState('')
  const [busy, lock] = useState(false)
  const [secret, reveal] = useState('')
  const [dirty, mark] = useState(!initial.id)
  const github = flow.source === 'githubApp' || flow.source === 'github' || flow.source === 'poll'
  const external = flow.source === 'github' || flow.source === 'webhook' || flow.source === 'composio'
  const accounts = data?.accounts || []
  const uniqueAccounts = [...new Map(accounts.map((a) => [a.id, a])).values()]
  const runs = data?.runs.filter((r) => r.flow === flow.id && r.revision === flow.revision) || []
  const saved = data?.flows.find((item) => item.id === flow.id && item.revision === flow.revision)
  const eventRun = saved && saved.source === flow.source && saved.event === flow.event &&
    saved.triggerAccount === flow.triggerAccount && saved.wakeBot === flow.wakeBot &&
    runs.find((run) => run.nodes && Object.keys(run.nodes).length)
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
      const options = branchesFor(next.steps[parent - 2])
      if (!options.length) return rest
      if (branch && options.includes(branch)) return s
      const free = options.find((id) => !next.steps.some((other, j) =>
        j !== i && (next.canvas?.parents[j] ?? j + 1) === parent && other.branch === id))
      return { ...rest, branch: free ?? options[0] }
    })
    if (next.botRoutes) {
      next.botRoutes = Object.fromEntries(Object.entries(next.botRoutes).filter(([id]) =>
        next.steps.some((step) => step.bot === id)))
    }
    invalidate()
    if (patch.steps || patch.source) setExamples({})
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
    flow.name.trim() && validRouting(flow) &&
    (!github || flow.repos.length) &&
    (flow.source !== 'wake' || (flow.wakeBot && bots[flow.wakeBot] && flow.wakeCaller)) &&
    (flow.source !== 'composio' || (flow.event.trim() && flow.triggerAccount)) &&
    flow.steps.every((s, index) => validStep(s, bots, accounts) && (!s.onError || flow.steps.some((child, j) =>
      (flow.canvas?.parents[j] ?? j + 1) === index + 2 && child.branch === 'failure')))
  const stepChange = (replacement: Flow['steps'][number]) =>
    update({ steps: flow.steps.map((s, i) => (i === node - 2 ? replacement : s)) })
  const graph = flow.canvas ?? layout(flow.steps.map((_, i) => i + 1))
  const childrenFlows = (data?.flows || []).filter(
    (f) => f.id !== flow.id && f.source === 'manual' && !f.steps.some((s) => s.kind === 'subflow'),
  )
  const others = flow.steps.map((_, i) => i + 2).filter((id) => id !== after)
  const permitted = (kind: StepKind) => {
    if (['bot', 'each', 'desktop'].includes(kind)) return !!botNames.length
    if (kind === 'composio') return !!accounts.length
    if (kind === 'join') return !!others.length
    if (kind === 'subflow') return !!childrenFlows.length
    return true
  }
  const sampleValue = sample ?? JSON.stringify(example(flow), null, 2)
  const fields = useMemo(() => fieldOptions(sampleValue), [sampleValue])
  const shortcuts = useMemo(() => quickPaths(fields), [fields])
  const append = (kind: StepKind) => {
    if (flow.steps.length >= 16 || !permitted(kind) || !graph.positions[after]) return
    const added = createStep(kind, {
      eventPath: shortcuts[0] ?? '',
      bot: botNames[0] || '', parent: flow.steps[after - 2], extra: others, child: childrenFlows[0], account: accounts[0],
    }, t)
    update({ steps: [...flow.steps, added], canvas: appendBot(graph, after) })
    select(flow.steps.length + 2)
  }
  const paths = branchesFor(step).filter((branch) => !flow.steps.some((s, index) =>
    graph.parents[index] === node && s.branch === branch))
  const addBranches = () => {
    let canvas = graph
    const steps = [...flow.steps]
    for (const branch of paths) {
      const name = branchName(step, branch, t)
      const bot = botNames.find((id) => profiles.get(id)?.name === name) || botNames[0]
      canvas = appendBot(canvas, node)
      steps.push(bot ? { bot, prompt: '', branch } : { kind: 'approval', prompt: name, branch })
    }
    update({ canvas, steps })
  }
  const blocks = [
    {
      kind: t('flows.trigger'),
      title: t(flowLabelKey(flow.source)),
      icon: <Source source={flow.source} />,
      detail: flow.source === 'wake' ? bots[flow.wakeBot ?? ''] : github ? t(flowLabelKey(flow.event)) : flow.event || t('flows.trigger'),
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
      kind: t('flows.step') + ' ' + fmtNumber(i + 1),
      title:
        s.kind && s.kind !== 'bot' ? t(stepKey(s.kind)) : profiles.get(s.bot || '')?.name || t('flows.botName'),
      icon:
        s.bot && bots[s.bot] ? (
          botAvatar(s.bot, 20)
        ) : s.kind === 'wait' ? (
          <Clock size={18} />
        ) : s.kind === 'condition' || s.kind === 'decision' ? (
          <GitBranch size={18} />
        ) : s.kind === 'approval' ? (
          <ShieldCheck size={18} />
        ) : s.kind === 'composio' ? (
          <Blocks size={18} />
        ) : (
          <Workflow size={18} />
        ),
      detail:
        s.kind === 'kas' ? s.source?.split('/').pop() || t('flowOps.recipe') : s.kind === 'join'
          ? String(1 + (s.inputs?.length || 0)) + ' · ' + t('flows.inputData')
          : s.kind === 'subflow'
            ? data?.flows.find((f) => f.id === s.flow)?.name || t('flows.childFlow')
            : s.kind === 'wait'
              ? fmtUnit(s.seconds ?? 0, 'second')
              : s.kind === 'condition'
                ? s.path + ' = ' + s.value
                : s.kind === 'composio'
                  ? s.tool || t('flows.action')
                  : s.key || s.arguments || s.prompt || t('flows.instructions'),
      branch: s.branch ? branchName(flow.steps[graph.parents[i] - 2], s.branch, t) : undefined,
      status: dirty || (node === -1 && simulation) ? undefined : latest?.nodes?.[String(i + 2)]?.status,
      simulated: node === -1 ? simulation?.trace?.find((entry) => entry.node === i + 2)?.status : undefined,
    })),
  ]
  const fullPanel = narrow && outline && !hidden && node !== -2
  const viewport = useVisualViewport()
  const editing = narrow && !hidden && node !== -2
  const compact = editing && viewport.height < 640 && !pinchZoomed()
  const pickStep = () => {
    insertAfter(node >= 1 ? node : blocks.length - 1)
    select(-5)
  }
  const addStep = (
    <Btn disabled={flow.steps.length >= 16} onClick={pickStep} className="py-2">
      <Plus size={15} />{t('flowOps.addStep')}
    </Btn>
  )
  const inputs = blocks.flatMap((_, i) =>
    i > 0 && (graph.parents[node - 2] === i || connect(graph, i, node) !== graph) ? [String(i)] : [],
  )
  const activate = async (op: 'save' | 'rotate' | 'preview' | 'run') => {
    lock(true)
    notify('')
    try {
      if (op === 'save' || op === 'rotate') {
        const submitted = edits.current
        const automatic = flow.steps.filter((step) => step.automatic)
        if (automatic.length && !(await confirm({
          title: t('flowOps.authorize'),
          body: <div className="grid gap-2">
            <p>{t('flowOps.reviewAuto')}</p>
            {automatic.map((s, i) => (
              <div key={i} className="rounded-lg bg-bg p-3 text-sm break-all">
                <strong>{s.bot && bots[s.bot]} · {accounts.find((a) => a.id === s.account && a.bot === s.bot)?.alias}</strong>
                <p>{s.tool}</p>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{s.arguments}</pre>
              </div>
            ))}
            <p>{t('flowOps.autoScope')}</p>
          </div>,
          confirmLabel: t('flowOps.authorize'), primary: true, danger: false,
        }))) return
        if (submitted !== edits.current) return
        const result = automatic.length ? await onSave(flow, op === 'rotate', true) : await onSave(flow, op === 'rotate')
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
        const version = scenario.current
        const payload: unknown = JSON.parse(sample ?? JSON.stringify(example(flow)))
        const result = await api.eventFlows({
          op,
          flow,
          id: flow.id,
          revision: flow.revision,
          kind: kindFor(flow),
          sample: payload,
          ...(op === 'preview' ? { examples } : {}),
        })
        if (op === 'preview') {
          if (scenario.current !== version) return
          report(result)
        }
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
    if (!busy && !dirty && (await confirm({ title: t('flows.run'), body: t('flows.runHelp'), confirmLabel: t('flows.run') })))
      void activate('run')
  }
  return (
    <FlowEditorFrame editing={editing} compact={compact}>
      {confirmDialog}
      {!hidden && (
        <>
          <header className="flex items-center gap-2 flex-wrap p-3 border-b border-border">
            <Btn
              aria-label={t('flows.back')}
              className={button}
              onClick={async () => {
                if (!dirty || (await confirm({ title: t('flows.back'), body: t('flows.discard'), confirmLabel: t('flows.back') }))) onBack()
              }}
            >
              <ArrowLeft size={18} />
            </Btn>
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
              <Btn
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
              </Btn>
            )}
            {!sketch && (
              <Btn
                className="gap-1.5 py-2"
                onClick={() => {
                  if (node === -5) select(-2)
                  chooseOutline(!outline)
                }}
              >
                {outline ? <Workflow size={15} /> : <List size={15} />}
                {t(outline ? 'flowOps.showBoard' : 'flowOps.showSteps')}
              </Btn>
            )}
            {!sketch && !outline && addStep}
            {botNames.length > 0 && (
              <Btn
                className={button}
                aria-label={t('flows.suggest')}
                title={t('flows.suggest')}
                onClick={() => select(-3)}
              >
                <Sparkles size={16} />
              </Btn>
            )}
            {!sketch && (
              <Btn className={button} onClick={() => select(-1)}>
                <Play size={15} />
                {t('flows.test')}
              </Btn>
            )}
            <Btn disabled={!canSave || busy} primary className={actionSize} onClick={() => void activate('save')}>
              {t(proposal ? 'flows.acceptProposal' : 'flows.save')}
            </Btn>
          </header>
          {latest && !dirty && refresh && (
            <details key={latest.id} className="px-5 py-2 max-h-64 overflow-auto border-b border-border shrink-0">
              <summary className="cursor-pointer text-accent">
                #{latest.id} · {t(flowLabelKey(latest.status))}
              </summary>
              <RunSteps run={latest} refresh={refresh} />
            </details>
          )}
          {feedback === 'error' || feedback === 'invalidJson' ? (
            <ErrorNotice message={t(flowLabelKey(feedback))} />
          ) : (
            feedback && (
              <div className="px-5 py-2 bg-accent-subtle" role="status">
                {t(flowLabelKey(feedback))}
              </div>
            )
          )}
        </>
      )}
      <div className={compact ? 'min-w-0' : 'flex flex-col md:flex-row flex-1 min-h-0 overflow-hidden'}>
        <div hidden={fullPanel} className={compact ? 'relative h-64' : 'min-w-0 flex-1 min-h-0 relative'}>
          {outline ? (
            <FlowOutline blocks={blocks} parents={graph.parents} selected={node} open={select} add={pickStep} />
          ) : (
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
          )}
        </div>
        {!hidden && node !== -2 && (
          <aside
            key={node}
            className={'relative min-h-0 border-border bg-card ' + (compact
              ? 'w-full px-3 pb-5' + (fullPanel ? '' : ' border-t pt-5')
              : fullPanel
                ? 'overflow-auto flex-1 w-full px-3 pb-5'
                : 'overflow-auto border-t md:border-t-0 md:border-l p-5 md:w-[clamp(340px,31vw,448px)] max-h-[55%] md:max-h-none shrink-0')}
          >
            {fullPanel ? (
              <div className={'bg-card py-2 flex flex-wrap gap-2 justify-between items-center border-b border-border mb-3' + (compact ? '' : ' sticky top-0 z-10')}>
                <Btn className="py-2 border-transparent" onClick={() => select(-2)}>
                  <ArrowLeft size={16} />{t('flowOps.showSteps')}
                </Btn>
                {node >= 1 && addStep}
              </div>
            ) : (
              <Btn
                className="absolute top-3 right-3 p-2 rounded-lg border-transparent"
                aria-label={t('flows.closePanel')}
                onClick={() => select(-2)}
              >
                <X size={16} />
              </Btn>
            )}
            <div className="grid gap-4 [&_label]:grid [&_label]:gap-2">
              {node === -5 && (
                <StepPicker parent={blocks[after]?.kind} choose={append} permitted={permitted} />
              )}
              {node === -4 && (
                <>
                  <h2>{t('flows.versions')}</h2>
                  {!versions?.length && <p>{t('flows.noVersions')}</p>}
                  {versions?.map((version, i) => (
                    <div className="border-b border-border py-2 grid gap-1" key={i}>
                      <strong>{version.flow.name}</strong>
                      {fmtDateTimeNumeric(version.created * 1000)}
                      <Btn
                        className={button}
                        onClick={() => {
                          edits.current++
                          invalidate()
                          setExamples({})
                          set({ ...version.flow, revision: flow.revision, active: false })
                          mark(true)
                          review(true)
                          select(-2)
                          notify('reviewProposal')
                        }}
                      >
                        {t('flows.restore')}
                      </Btn>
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
                    <Btn className={button} onClick={() => talk([])}>
                      {t('flows.clearTalk')}
                    </Btn>
                  )}
                  <label>
                    {t('flows.suggestRequest')}
                    <textarea aria-label={t('flows.suggestRequest')}
                      className={field}
                      rows={4}
                      maxLength={3000}
                      value={request}
                      onChange={(e) => describe(e.target.value)}
                    />
                  </label>
                  <div className="flex gap-2">
                    {['discuss', 'propose'].map((op) => (
                      <Btn
                        key={op}
                        primary={op === 'propose'}
                        className={op === 'discuss' ? button : actionSize}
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
                      </Btn>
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
                      optionLabels={sources.map((x) => t(flowLabelKey(x)))}
                      value={flow.source}
                      onChange={(value) => {
                        const source = value as Flow['source']
                        update({
                          source,
                          wakeBot: source === 'wake' ? botNames[0] : undefined,
                          wakeCaller: source === 'wake' ? 'owner' : undefined,
                          minutes: source === 'schedule' ? 60 : undefined,
                          triggerAccount: source === 'composio' ? uniqueAccounts[0]?.id : undefined,
                          installation: source === 'githubApp' ? '' : undefined,
                          repos: [],
                          event: source === 'githubApp' || source === 'github' || source === 'poll' ? 'pr.opened' : '',
                          active: false,
                          branch: '',
                          labels: [],
                        })
                        input()
                      }}
                    />
                  </label>
                  {flow.source === 'wake' && (
                    <WakeFields bot={flow.wakeBot ?? ''} caller={flow.wakeCaller ?? ''} bots={bots} update={(patch) => {
                      update(patch)
                      input()
                    }} />
                  )}
                  {flow.source === 'schedule' && (
                    <label>
                      {t('flows.interval')}
                      <input aria-label={t('flows.interval')}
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
                          optionLabels={choices.map((x) => t(flowLabelKey(x)))}
                          value={flow.event}
                          onChange={(value) => {
                            update({ event: value, branch: '', labels: [] })
                            input()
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
                              <Btn className={button} onClick={() => reveal('')}>
                                {t('flows.hide')}
                              </Btn>
                            </>
                          )}
                          {flow.source !== 'composio' && (
                            <Btn
                              className={button}
                              disabled={busy}
                              onClick={async () => {
                                if (await confirm({ title: t('flows.rotate'), body: t('flows.rotateConfirm'), confirmLabel: t('flows.rotate') }))
                                  void activate('rotate')
                              }}
                            >
                              {t('flows.rotate')}
                            </Btn>
                          )}
                        </>
                      ) : (
                        <span>{t('flows.saveFirst')}</span>
                      )}
                    </div>
                  )}
                  <RouteFields value={flow.routing} onChange={(routing) => update({ routing })} />
                  <BudgetFields value={flow.budget} onChange={(budget) => update({ budget })} />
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
                    {t('flows.step')} {fmtNumber(node - 1)}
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
                  <FlowEventSource key={node} compact={compact} fields={fields} edit={() => {
                    setReturnStep(node)
                    setNode(-1)
                  }}>
                    <StepFields
                      shortcuts={shortcuts}
                      parent={flow.steps[graph.parents[node - 2] - 2]}
                      addBranches={paths.length && paths.length + flow.steps.length <= 16 ? addBranches : undefined}
                      extra={inputs.map(Number).filter((i) => i > 1 && i !== graph.parents[node - 2])}
                      childrenFlows={childrenFlows}
                      step={step}
                      botOptions={botOptions}
                      accounts={accounts}
                      change={stepChange}
                    />
                  </FlowEventSource>
                  {step.bot && (!step.kind || ['bot', 'each', 'desktop'].includes(step.kind)) && (
                    <RouteFields value={flow.botRoutes?.[step.bot]} bot={bots[step.bot]} onChange={(policy) => {
                      if (!step.bot) return
                      const botRoutes = { ...flow.botRoutes }
                      if (policy) botRoutes[step.bot] = policy
                      else delete botRoutes[step.bot]
                      update({ botRoutes })
                    }} />
                  )}
                  {step.bot && bots[step.bot] && (
                    <>
                      <Btn className={button} onClick={() => watch(!desktop)}>
                        {t('botDesktop.tab')}
                      </Btn>
                      {desktop && <BotComputer key={step.bot} name={bots[step.bot]} compact />}
                    </>
                  )}
                  <div className="flex gap-2">
                    <Btn
                      disabled={flow.steps.length === 1 || graph.locked?.includes(String(node))}
                      className={button}
                      onClick={() => removeStep(node)}
                    >
                      <Trash2 size={15} />
                      {t('flows.remove')}
                    </Btn>
                  </div>
                </>
              )}
              {node === -1 && (
                <>
                  {returnStep !== undefined && flow.steps[returnStep - 2] && (
                    <Btn className="justify-self-start" onClick={() => select(returnStep)}>
                      {t('flowOps.backStep', { step: fmtNumber(returnStep - 1) })}
                    </Btn>
                  )}
                  <label>
                    {t('flows.sample')}
                    <textarea
                      aria-label={t('flows.sample')}
                      rows={6}
                      className={field + ' font-mono'}
                      value={sampleValue}
                      onChange={(e) => input(e.target.value)}
                    />
                  </label>
                  <Btn className={button} onClick={() => input()}>
                    {t('flows.reset')}
                  </Btn>
                  {eventRun && <EventShape key={eventRun.id} run={eventRun.id} apply={input} />}
                  <FlowSimulator flow={flow} examples={examples} report={simulation} disabled={busy || !canSave}
                    change={(values) => {
                      invalidate()
                      setExamples(values)
                    }} run={() => void activate('preview')} />
                  <p className="border-t border-border pt-4 text-sm text-muted">{t('flows.runHelp')}</p>
                  <Btn className={button + ' border border-border'} disabled={busy || dirty} onClick={requestRun}>
                    <Play size={15} />
                    {t('flows.run')}
                  </Btn>
                </>
              )}
              {!botNames.length && <p>{t('flows.noBot')}</p>}
            </div>
          </aside>
        )}
      </div>
    </FlowEditorFrame>
  )
}

export default function EventFlows() {
  const { t } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()
  const { data: roster = [] } = useQuery(membersRosterQuery)
  const { data, isError, refresh: invalidate } = useFlowList()
  const [draft, edit] = useState<Flow>()
  const [section, view] = useState(new URLSearchParams(window.location.search).has('operations') ? 'operations' : 'library')
  const [initialBot] = useState(() => new URLSearchParams(window.location.search).get('operations') || '')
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
        onSave={async (flow, rotate, authorizeAutonomy) => api.eventFlows({ op: rotate ? 'rotate' : 'save', flow, authorizeAutonomy })}
      />
    )
  return (
    <div className="h-full overflow-auto text-sm">
      <div className="max-w-5xl mx-auto p-3 sm:p-5 md:p-8 grid grid-cols-1 gap-5 [overflow-wrap:anywhere]">
        {confirmDialog}
        <header className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="flex gap-3 items-center min-w-0 flex-1 text-xl font-semibold">
            <Workflow className="text-accent" />
            {t('pages.capabilitiesPage.workflows_label')}
          </h1>
          <Btn className={button + ' ml-auto sm:ml-0 sm:order-last'} aria-label={t('flows.refresh')} onClick={() => void refresh()}>
            <RefreshCw size={15} />
          </Btn>
          <div className="flex w-full gap-2 sm:w-auto">
            <Btn
              className={button + createAction + ' border border-border'}
              disabled={!data}
              onClick={() => edit(newSketch(t('flows.untitled')))}
            >
              <PencilRuler className="shrink-0" size={16} />
              {t('flows.blank')}
            </Btn>
            <Btn
              primary
              className={actionSize + createAction}
              disabled={!data}
              onClick={() => edit(newFlow(Object.keys(data?.bots || {})[0] || ''))}
            >
              <Plus className="shrink-0" size={16} />
              {t('flows.new')}
            </Btn>
          </div>
        </header>
        <nav
          aria-label={t('pages.capabilitiesPage.workflows_label')}
          className="grid grid-cols-2 sm:flex sm:flex-wrap gap-1 border-b border-border pb-2"
        >
          {([
            ['library', 'flows.library'],
            ['operations', 'flowOps.operations'],
            ['analytics', 'flowOps.analytics'],
            ['history', 'flows.history'],
          ] as const).map(([v, label]) => (
            <Btn
              key={v}
              aria-pressed={section === v}
              className={button + ' min-w-0 px-1.5 sm:px-3' + (section === v ? ' bg-accent-subtle text-accent' : ' text-muted')}
              onClick={() => view(v)}
            >
              {t(label)}
            </Btn>
          ))}
        </nav>
        {(error || isError) && <ErrorNotice message={t('flows.error')} askAgent />}
        {data && !data.enabled && <p>{t('flows.off')}</p>}
        {data && section === 'analytics' && <FlowAnalytics data={data} edit={edit} />}
        {data && section === 'operations' && <FlowOperations data={data} initialBot={initialBot} edit={edit} refresh={refresh} />}
        {data && section === 'library' && !flows.length && (
          <div className="grid sm:grid-cols-3 gap-3">
            {['pr.opened', 'pr.merged', 'webhook'].map((e) => (
              <Btn
                key={e}
                className="grid gap-3 rounded-xl border border-border bg-card p-5 hover:border-accent text-left"
                onClick={() =>
                  edit({
                    ...newFlow(Object.keys(data.bots)[0] || ''),
                    source: e === 'webhook' ? 'webhook' : 'github',
                    event: e === 'webhook' ? '' : e,
                    name: t(flowLabelKey(e)),
                  })
                }
              >
                <span className="text-accent">{e === 'webhook' ? <Webhook /> : <GitPullRequest />}</span>
                <strong>{t(flowLabelKey(e))}</strong>
                <span className="text-xs text-muted">{t('flows.template')}</span>
              </Btn>
            ))}
          </div>
        )}
        {data &&
          section === 'library' &&
          flows.map((f) => (
            <div
              key={f.id}
              className="grid grid-cols-[auto_minmax(0,1fr)_auto] sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 border-b border-border pb-4"
            >
              <Source source={f.source} />
              <Btn className="block text-left min-w-0 p-0 border-0 hover:bg-transparent hover:text-accent" onClick={() => edit(f)}>
                <strong id={'flow-name-' + f.id} className="line-clamp-2 sm:block sm:truncate">{f.name}</strong>
                <span className="text-muted block truncate mt-1">
                  {f.source === 'sketch' ? (
                    t('flows.sketch')
                  ) : (
                    <>
                      {f.source !== 'manual' && (
                        (f.source === 'github' || f.source === 'poll' ? t(flowLabelKey(f.event)) : t(flowLabelKey(f.source))) + ' → '
                      )}
                      {f.steps
                        .map((s) =>
                          s.bot ? profiles.get(s.bot)?.name || t('flows.botName') : t(stepKey(s.kind || 'bot')),
                        )
                        .join(' → ')}
                    </>
                  )}
                </span>
              </Btn>
              <span className={'col-start-2 row-start-2 text-xs sm:col-start-auto sm:row-start-auto sm:text-sm ' + (f.active ? 'text-ok-text' : 'text-muted')}>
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
              <Btn
                className={button}
                aria-label={t('flows.remove')}
                aria-describedby={'flow-name-' + f.id}
                onClick={async () => {
                  if (await confirm({
                    title: t('flows.remove'),
                    body: <><p>{t('flows.deleteConfirm')}</p><strong className="block mt-2 [overflow-wrap:anywhere]">{f.name}</strong></>,
                    confirmLabel: t('flows.remove'),
                  })) {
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
              </Btn>
              {f.id && data.errors[f.id] && (
                <div className="col-span-full"><ErrorNotice message={t('flows.pollError')} askAgent /></div>
              )}
            </div>
          ))}
        {data && section === 'history' && !data.runs.length && <p className="text-muted">{t('flows.empty')}</p>}
        {data &&
          section === 'history' &&
          data.runs.map((r) => (
            <details key={r.id} className="group/run pb-3 border-b border-border">
              <FlowRunSummary run={r} name={flows.find((f) => f.id === r.flow)?.name} />
              <p className="mt-3 whitespace-pre-wrap break-words">
                {r.step > 0 && (
                  <strong>
                    {t('flows.step')} {fmtNumber(r.step)} ·{' '}
                  </strong>
                )}
                {r.result || t(flowLabelKey(r.status))}
              </p>
              <RunSteps run={r} refresh={refresh} askAgent />
            </details>
          ))}
      </div>
    </div>
  )
}
