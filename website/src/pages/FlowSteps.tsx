import { flowLabelKey, reasonLabelKey } from './flowLabels'
import { FlowVariableField } from './FlowVariableField'
import { composioStep, createStep } from './flowStepFactory'
import { TurnMetrics } from './FlowRouting'
import { NativeFields } from './FlowNative'
import { DesktopFields } from './FlowDesktop'
import { Btn } from '../components/ui'
import { branchName, branchesFor, DataFields, extraValid, stepKey, stepKinds } from './FlowNodes'
import { fmtDateTime, fmtNumber } from '../i18n/format'
import ErrorNotice from '../components/ErrorNotice'
import { ActionFields } from './FlowForm'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { EventFlow, EventFlowResponse, FlowStep, FlowAccount, FlowRun } from '../api/client/config'
import SimpleSelect, { type SimpleSelectProps } from '../components/SimpleSelect'
import { useConfirm } from '../components/ConfirmDialog'

const field = 'rounded-lg bg-bg border border-border px-3 py-2 w-full text-sm focus:border-accent'
const button = 'justify-center px-3 py-2 rounded-lg hover:bg-accent-subtle disabled:opacity-50'
const actionText = {
  acceptPartial: ['flowOps.acceptPartial', 'flowOps.acceptPartialConfirm'],
  retryConfirmed: ['flowOps.retryConfirmed', 'flowOps.retryConfirmedConfirm'],
  startNative: ['flowOps.startNative', 'flowOps.startNativeConfirm'],
  approve: ['flows.approve', 'flows.approveConfirm'],
  reject: ['flows.reject', 'flows.rejectConfirm'],
  retry: ['flows.retry', 'flows.retryConfirm'],
} as const
export function validStep(s: FlowStep, bots: Record<string, string>, accounts: FlowAccount[]) {
  const extra = extraValid(s)
  if (extra !== undefined) return extra
  if (s.kind === 'join') return !!s.inputs?.length
  if (s.kind === 'subflow') return !!s.flow && !!s.revision
  if (s.kind === 'each' && !s.path?.trim()) return false
  if (s.kind === 'wait') return Number.isInteger(s.seconds) && !!s.seconds && s.seconds >= 1 && s.seconds <= 86400
  if (s.kind === 'condition') return !!s.path?.trim()
  if (s.kind === 'approval') return !!s.prompt?.trim()
  if (!s.bot || !bots[s.bot]) return false
  if (s.kind === 'desktop' && !s.check?.trim()) return false
  if (s.kind === 'composio') {
    try {
      const args: unknown = JSON.parse(s.arguments || '')
      return (
        !!args &&
        typeof args === 'object' &&
        !Array.isArray(args) &&
        accounts.some((a) => a.bot === s.bot && a.app === s.app && a.id === s.account && a.tools.includes(s.tool || ''))
      )
    } catch (error) {
      if (error instanceof SyntaxError) return false
      throw error
    }
  }
  return !!s.prompt?.trim()
}

export function StepFields({
  shortcuts = ['event.action', 'event.pull_request.number'],
  childrenFlows,
  parent,
  addBranches,
  extra,
  step,
  botOptions,
  accounts,
  change,
}: {
  shortcuts?: string[]
  childrenFlows: EventFlow[]
  parent?: FlowStep
  addBranches?: () => void
  extra: number[]
  step: FlowStep
  botOptions: Pick<SimpleSelectProps, 'options' | 'optionLabels' | 'optionIcons'>
  accounts: FlowAccount[]
  change: (s: FlowStep) => void
}) {
  const { t } = useTranslation()
  const kind = step.kind || 'bot'
  const bot = step.bot || botOptions.options[0] || ''
  const patch = (p: Partial<FlowStep>) => change({ ...step, ...p })
  const actions = accounts.filter((a) => a.bot === bot)
  const tools = actions.find((a) => a.id === step.account)?.tools || []
  const select = (key: `flows.${string}`, options: string[], labels: string[], value: string, onChange: (v: string) => void) => (
    <label>
      {t(key)}
      <SimpleSelect
        aria-label={t(key)}
        options={options}
        optionLabels={labels}
        value={value}
        onChange={onChange}
      />
    </label>
  )
  const action = (a?: FlowAccount) => composioStep(bot, a)
  return (
    <>
      {select(
        'flows.stepType',
        stepKinds,
        stepKinds.map((k) => t(stepKey(k))),
        kind,
        (v) => {
          if (v === kind) return
          const selected = stepKinds.find((value) => value === v)
          if (!selected) return
          const next = createStep(selected, {
            eventPath: shortcuts[0] ?? '',
            bot, account: actions[0], parent, extra, child: childrenFlows[0], prompt: step.prompt,
          }, t)
          change({ ...next, branch: step.branch })
        },
      )}
      {step.branch &&
        select('flows.onBranch', branchesFor(parent), branchesFor(parent).map((id) => branchName(parent, id, t)), step.branch, (branch) =>
          patch({ branch }),
        )}
      <DataFields step={step} patch={patch} bots={botOptions.optionLabels || botOptions.options} addBranches={addBranches} />
      {kind === 'join' && (
        <>
          <p className="text-xs text-muted">{t('flows.joinHelp')}</p>
          {extra.map((i) => (
            <label key={i} className="grid-cols-[auto_1fr]">
              <input aria-label={t('flows.step') + ' ' + fmtNumber(i - 1)}
                type="checkbox"
                checked={step.inputs?.includes(i) || false}
                onChange={(e) =>
                  patch({
                    inputs: e.target.checked ? [...(step.inputs || []), i] : step.inputs?.filter((n) => n !== i),
                  })
                }
              />
              {t('flows.step')} {i - 1}
            </label>
          ))}
        </>
      )}
      {kind === 'subflow' &&
        (childrenFlows.length ? (
          <>
            {select(
              'flows.childFlow',
              childrenFlows.map((f) => f.id || ''),
              childrenFlows.map((f) => f.name),
              childrenFlows.find((f) => f.id === step.flow && f.revision === step.revision)?.id || '',
              (v) => patch({ flow: v, revision: childrenFlows.find((f) => f.id === v)?.revision }),
            )}
            {!childrenFlows.some((f) => f.id === step.flow && f.revision === step.revision) && (
              <p>{t('flows.childChanged')}</p>
            )}
          </>
        ) : (
          <p>{t('flows.childHelp')}</p>
        ))}
      {kind === 'each' && (
        <FlowVariableField mode="path" label={t('flows.eachPath')} className={field} maxLength={180}
          value={step.path ?? ''} change={(path) => patch({ path })} />
      )}
      {(kind === 'each' || kind === 'bot') && (
        <>
          <label>
            {t('flows.retries')}
            <input aria-label={t('flows.retries')}
              type="number"
              min={0}
              max={3}
              className={field}
              value={step.retries || 0}
              onChange={(e) => patch({ retries: Number(e.target.value) })}
            />
          </label>
          {!!step.retries && <p className="text-xs text-muted">{t('flows.retryHelp')}</p>}
        </>
      )}
      {(kind === 'each' || kind === 'bot' || kind === 'desktop' || kind === 'composio') && (
        <label>
          {t('flows.botName')}
          <SimpleSelect
            aria-label={t('flows.botName')}
            {...botOptions}
            value={bot}
            onChange={(v) =>
              patch(kind !== 'composio' ? { bot: v } : { ...action(accounts.find((a) => a.bot === v)), bot: v })
            }
          />
        </label>
      )}
      {kind === 'condition' && (
        <>
          <FlowVariableField mode="path" label={t('flows.variable')} className={field} maxLength={180}
            value={step.path ?? ''} change={(path) => patch({ path })} />
          <label>
            {t('flows.equals')}
            <input aria-label={t('flows.equals')}
              className={field}
              value={step.value}
              maxLength={500}
              onChange={(e) => patch({ value: e.target.value })}
            />
          </label>
          <p className="text-xs text-muted">{t('flows.conditionHelp')}</p>
        </>
      )}
      {kind === 'wait' && (
        <label>
          {t('flows.seconds')}
          <input aria-label={t('flows.seconds')}
            className={field}
            type="number"
            min={1}
            max={86400}
            value={step.seconds || ''}
            onChange={(e) => patch({ seconds: Number(e.target.value) })}
          />
        </label>
      )}
      {kind === 'composio' && (
        <>
          {actions.length ? (
            select(
              'flows.account',
              actions.map((a) => a.id),
              actions.map((a) => a.app + ' · ' + a.alias),
              step.account || '',
              (v) => patch(action(actions.find((a) => a.id === v))),
            )
          ) : (
            <p>{t('flows.noAccount')}</p>
          )}
          {tools.length > 0 && select('flows.action', tools, tools, step.tool || '', (v) => patch({ tool: v, automatic: undefined, arguments: '{}' }))}
          <ActionFields
            key={[step.bot, step.account, step.tool].join(':')}
            step={step}
            change={(args) => patch({ arguments: args })}
            grant={(automatic) => patch({ automatic })}
          />
        </>
      )}
      {(kind === 'each' || kind === 'bot' || kind === 'desktop' || kind === 'approval') && (
        <FlowVariableField mode="text" label={t(kind === 'approval' ? 'flows.approvalText' : 'flows.instructions')}
          className={field} rows={7} maxLength={4000} value={step.prompt ?? ''} change={(prompt) => patch({ prompt })} />
      )}
      {kind === 'kas' && <NativeFields step={step} patch={patch} />}
      {kind === 'desktop' && <DesktopFields step={step} patch={patch} />}
      {!['wait', 'join', 'subflow', 'composio', 'recall', 'transform', 'kas'].includes(kind) && (
        <div className="flex flex-wrap gap-1 text-xs">
          {[...shortcuts, 'previous', ...(kind === 'each' ? ['item', 'index'] : [])].map(
            (path) => (
              <Btn
                className={button}
                key={path}
                onClick={() => {
                  const token = '{{' + path + '}}'
                  if (['condition', 'decision', 'remember'].includes(kind)) patch({ path })
                  else patch({ prompt: (step.prompt || '') + ' ' + token })
                }}
              >
                {path}
              </Btn>
            ),
          )}
        </div>
      )}
      {kind === 'bot' && <p className="text-xs text-muted">{t('flows.inputs')}</p>}
    </>
  )
}

function SessionHistory({
  askAgent,
  run,
  node,
  session,
  status,
  partial,
}: {
  askAgent: boolean
  run: number
  node: number
  session: string
  status: string
  partial: boolean
}) {
  const { t } = useTranslation()
  const [open, toggle] = useState(false)
  const { data: turns, isError: error } = useQuery({
    queryKey: ['event-flows', 'sessions', run, node, session, status],
    enabled: open,
    gcTime: 0,
    queryFn: () => api.eventFlows({ op: 'sessions', run, node }),
    select: (data) => data.sessions,
  })
  const ordered = partial && turns
    ? [...turns].sort((a, b) => Number(b.session === session) - Number(a.session === session))
    : turns
  return (
    <details className="mt-2 text-xs" onToggle={(event) => toggle(event.currentTarget.open)}>
      <summary className="cursor-pointer text-accent">{partial ? t('flowOps.reviewPartial') : t('flows.sessionHistory')}</summary>
      {error ? (
        <ErrorNotice message={t('flows.error')} askAgent={askAgent} />
      ) : !ordered ? (
        '…'
      ) : !ordered.length ? (
        t('flows.noHistory')
      ) : (
        ordered.map((turn) => {
          const pending = partial && turn.session === session
          const answer = turn.answer && (
            <>
              <strong>{t('flows.answerText')}</strong>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words">{turn.answer}</pre>
              {turn.truncated && <span>{t('flows.answerLimit')}</span>}
            </>
          )
          return (
            <section key={turn.session} className="grid gap-2 border-t border-border py-3">
              <strong>
                {fmtDateTime(turn.started * 1000)} · {t(flowLabelKey(turn.status))}
              </strong>
              {pending && answer}
              {turn.metrics && <TurnMetrics value={turn.metrics} />}
              <span className="break-all text-muted">{turn.session}</span>
              <strong>{t('flows.requestText')}</strong>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{turn.prompt}</pre>
              {!pending && answer}
            </section>
          )
        })
      )}
    </details>
  )
}

export function RunSteps({
  run,
  refresh,
  askAgent = false,
}: {
  askAgent?: boolean
  run: FlowRun
  refresh: () => Promise<void>
}) {
  const { t } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()
  const [busy, lock] = useState(false)
  const [error, fail] = useState(false)
  const [nativeError, setNativeError] = useState('')
  const [inspection, inspect] = useState<EventFlowResponse['inspection']>()
  return (
    <div className="grid gap-2 my-2">
      {confirmDialog}
      {nativeError && <ErrorNotice message={t(reasonLabelKey(nativeError))} askAgent={askAgent} />}
      {error && <ErrorNotice message={t('flows.error')} askAgent={askAgent} />}
      <Btn
        className={button}
        onClick={async () => {
          try {
            fail(false)
            inspect((await api.eventFlows({ op: 'inspect', run: run.id })).inspection)
          } catch {
            fail(true)
          }
        }}
      >
        {t('flows.inspect')}
      </Btn>
      {Object.entries(run.nodes || {}).map(([id, state]) => {
        const title = id === '1' ? t('flows.trigger') : t('flows.step') + ' ' + fmtNumber(Number(id) - 1)
        const pending = ['waiting', 'approval', 'failed', 'interrupted'].includes(run.status)
        const partial = state.status === 'approval' && state.reason === 'degraded'
        const interrupted = state.status === 'running' && run.status === 'interrupted'
        const uncertain = state.uncertain || interrupted
        const choices = pending && state.status === 'approval' ? state.choices : undefined
        const actions: (keyof typeof actionText)[] = !pending ? [] : choices ? ['reject'] : partial ? ['acceptPartial', 'reject', 'retryConfirmed']
          : state.status === 'approval' ? [state.reason === 'kas_launch' ? 'startNative' : 'approve', 'reject']
          : state.status === 'failed' || interrupted ? [uncertain ? 'retryConfirmed' : 'retry', 'reject'] : []
        return (
          <div key={id} className="rounded-xl bg-bg border border-border p-3 text-sm">
            <strong>
              {title} · {partial ? t('flowOps.partial') : t(flowLabelKey(interrupted ? 'interrupted' : state.status))}{' '}
              {!state.selected && state.branch && branchName(undefined, state.branch, t)}
            </strong>
            {state.selected && (
              <p className="break-words">
                {state.origin === 'owner' && t('flowOps.ownerChoice') + ' · '}
                {state.origin === 'model' && t('flowOps.modelChoice') + ' · '}
                {state.selected}
              </p>
            )}
            {state.score !== undefined && state.origin !== 'owner' && <p>{state.suggestion} {fmtNumber(state.score / 100, { style: 'percent', maximumFractionDigits: 1 })}</p>}
            {state.reason?.startsWith('wake_') && <p className="text-warn-text">{t(reasonLabelKey(state.reason))}</p>}
            {state.reason?.startsWith('kas_') && <p className="my-1">{t(reasonLabelKey(state.reason))}</p>}
            {state.slot && <a className="text-accent break-all" href={'/chat?sid=' + encodeURIComponent(state.slot)}>{t('flowOps.nativeChat')} · {state.slot}</a>}
            {state.workflowId && <p className="break-all text-sm text-muted">{state.workflowId}</p>}
            {state.status === 'approval' && state.reason === 'missing_input' && <p>{t('flowOps.missing')}</p>}
            {state.status === 'approval' && state.reason === 'input_limit' && <p>{t('flowOps.tooLong')}</p>}
            {state.reason === 'usage_limit' && <p>{t('flowOps.limit')}</p>}
            {state.status !== 'completed' && state.reason?.startsWith('desktop_') && <p className="text-warn-text">{t(reasonLabelKey(state.reason))}</p>}
            {state.evidence && <p>{t('flowOps.actions')} · {fmtNumber(state.evidence.actions)} · {t('flowOps.screens')} · {fmtNumber(state.evidence.screens)}{state.evidence.held && ' · ' + t('flowOps.takeover')}</p>}
            {state.reason === 'permission_changed' && <p className="text-warn-text">{t('flowOps.changed')}</p>}
            {state.authorization && state.authorization !== 'owner' && <p>{t(state.authorization === 'read' ? 'flowOps.autoRead' : 'flowOps.autoDraft')}</p>}
            {state.reason === 'budget' && <p>{t('flowOps.budgetStop')}</p>}
            {state.reason === 'route_unavailable' && <p>{t('flowOps.noRoute')}</p>}
            {state.reason === 'incomplete' && <p>{t('flowOps.incomplete')}</p>}
            {state.reason === 'timeout' && <p>{t('flowOps.timeout')}</p>}
            {uncertain && <p className="my-1 text-sm text-warn-text">{t('flowOps.uncertain')}</p>}
            {state.wake && <div>{fmtDateTime(state.wake * 1000)}</div>}
            {state.session && (
              <SessionHistory
                askAgent={askAgent}
                key={run.id}
                run={run.id}
                node={Number(id)}
                session={state.session}
                partial={partial}
                status={state.status}
              />
            )}
            {inspection?.[id] && (
              <div className="text-xs grid gap-1 mt-2">
                <strong>{t('flows.inputData')}</strong>
                <pre className="whitespace-pre-wrap break-all">{inspection[id].input}</pre>
                <strong>{t('flows.outputData')}</strong>
                <pre className="whitespace-pre-wrap break-all">{inspection[id].output}</pre>
              </div>
            )}
            {state.detail && (
              <pre className="max-h-64 overflow-auto my-2 text-xs whitespace-pre-wrap break-words">{state.detail}</pre>
            )}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2">
              {choices && <strong className="col-span-full">{t('flowOps.choose')}</strong>}
              {choices?.map((choice, i) => (
                <Btn key={i} disabled={busy} className="break-words" onClick={async () => {
                  fail(false)
                  lock(true)
                  try {
                    await api.eventFlows({ op: 'resolveDecision', run: run.id, node: Number(id), choice: 'choice_' + i })
                    await refresh()
                  } catch {
                    fail(true)
                  } finally {
                    lock(false)
                  }
                }}>{choice}</Btn>
              ))}
              {actions.map((op) => (
                <Btn
                  danger={op === 'reject'}
                  primary={op === 'acceptPartial'}
                  key={op}
                  disabled={busy}
                  className={button + ' mt-2'}
                  onClick={async () => {
                    const primary = op === 'acceptPartial' || op === 'startNative'
                    if (!(await confirm({
                      title,
                      body: t(actionText[op][1]),
                      confirmLabel: t(actionText[op][0]),
                      primary,
                      danger: !primary,
                    }))) return
                    fail(false)
                    lock(true)
                    try {
                      setNativeError('')
                      const response = await api.eventFlows({ op, run: run.id, node: Number(id) })
                      if (op === 'startNative' && response.status?.startsWith('kas_')) setNativeError(response.status)
                      await refresh()
                    } catch {
                      fail(true)
                    } finally {
                      lock(false)
                    }
                  }}
                >
                  {t(actionText[op][0])}
                </Btn>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
