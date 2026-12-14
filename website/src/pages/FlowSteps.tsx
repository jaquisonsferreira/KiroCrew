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
const button = 'px-3 py-2 rounded-lg border border-border hover:bg-accent-subtle disabled:opacity-50'
const kinds = ['bot', 'condition', 'wait', 'approval', 'composio', 'each', 'join', 'subflow'] as const
export function validStep(s: FlowStep, bots: Record<string, string>, accounts: FlowAccount[]) {
  if (s.kind === 'join') return !!s.inputs?.length
  if (s.kind === 'subflow') return !!s.flow && !!s.revision
  if (s.kind === 'each' && !s.path?.trim()) return false
  if (s.kind === 'wait') return Number.isInteger(s.seconds) && !!s.seconds && s.seconds >= 1 && s.seconds <= 86400
  if (s.kind === 'condition') return !!s.path?.trim()
  if (s.kind === 'approval') return !!s.prompt?.trim()
  if (!s.bot || !bots[s.bot]) return false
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
  childrenFlows,
  extra,
  step,
  botOptions,
  accounts,
  change,
}: {
  childrenFlows: EventFlow[]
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
  const select = (key: string, options: string[], labels: string[], value: string, onChange: (v: string) => void) => (
    <label>
      {t('flows.' + key)}
      <SimpleSelect
        aria-label={t('flows.' + key)}
        options={options}
        optionLabels={labels}
        value={value}
        onChange={onChange}
      />
    </label>
  )
  const action = (a?: FlowAccount) => ({
    kind: 'composio' as const,
    bot: a?.bot || bot,
    app: a?.app,
    account: a?.id,
    tool: a?.tools[0],
    arguments: '{}',
  })
  return (
    <>
      {select(
        'stepType',
        [...kinds],
        kinds.map((k) => t('flows.kind_' + k)),
        kind,
        (v) => {
          if (v === kind) return
          const defaults: Record<string, FlowStep> = {
            bot: { bot, prompt: step.prompt || '' },
            condition: { kind: 'condition', path: 'event.action', value: 'opened' },
            wait: { kind: 'wait', seconds: 60 },
            approval: { kind: 'approval', prompt: step.prompt || '' },
            composio: action(actions[0]),
            each: { kind: 'each', bot, path: 'event.items', prompt: step.prompt || '' },
            join: { kind: 'join', inputs: extra.slice(0, 1) },
            subflow: { kind: 'subflow', flow: childrenFlows[0]?.id, revision: childrenFlows[0]?.revision },
          }
          change({ ...defaults[v], branch: step.branch })
        },
      )}
      {step.branch &&
        select('onBranch', ['yes', 'no'], [t('flows.yes'), t('flows.no')], step.branch, (v) =>
          patch({ branch: v === 'yes' ? 'yes' : 'no' }),
        )}
      {kind === 'join' && (
        <>
          <p className="text-xs text-muted">{t('flows.joinHelp')}</p>
          {extra.map((i) => (
            <label key={i} className="grid-cols-[auto_1fr]">
              <input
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
              'childFlow',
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
        <label>
          {t('flows.eachPath')}
          <input className={field} value={step.path} onChange={(e) => patch({ path: e.target.value })} />
        </label>
      )}
      {(kind === 'each' || kind === 'bot') && (
        <>
          <label>
            {t('flows.retries')}
            <input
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
      {(kind === 'each' || kind === 'bot' || kind === 'composio') && (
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
          <label>
            {t('flows.variable')}
            <input
              className={field}
              value={step.path}
              maxLength={180}
              onChange={(e) => patch({ path: e.target.value })}
            />
          </label>
          <label>
            {t('flows.equals')}
            <input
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
          <input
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
              'account',
              actions.map((a) => a.id),
              actions.map((a) => a.app + ' · ' + a.alias),
              step.account || '',
              (v) => patch(action(actions.find((a) => a.id === v))),
            )
          ) : (
            <p>{t('flows.noAccount')}</p>
          )}
          {tools.length > 0 && select('action', tools, tools, step.tool || '', (v) => patch({ tool: v }))}
          <ActionFields
            key={[step.bot, step.account, step.tool].join(':')}
            step={step}
            change={(args) => patch({ arguments: args })}
          />
          <p className="text-xs text-muted">{t('flows.actionHelp')}</p>
        </>
      )}
      {(kind === 'each' || kind === 'bot' || kind === 'approval') && (
        <label>
          {t(kind === 'approval' ? 'flows.approvalText' : 'flows.instructions')}
          <textarea
            className={field}
            rows={7}
            maxLength={4000}
            value={step.prompt}
            onChange={(e) => patch({ prompt: e.target.value })}
          />
        </label>
      )}
      {!['wait', 'join', 'subflow', 'composio'].includes(kind) && (
        <div className="flex flex-wrap gap-1 text-xs">
          {['event.action', 'event.pull_request.number', 'previous', ...(kind === 'each' ? ['item', 'index'] : [])].map(
            (path) => (
              <button
                className={button}
                key={path}
                onClick={() => {
                  const token = '{{' + path + '}}'
                  if (kind === 'condition') patch({ path })
                  else patch({ prompt: (step.prompt || '') + ' ' + token })
                }}
              >
                {path}
              </button>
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
}: {
  askAgent: boolean
  run: number
  node: number
  session: string
  status: string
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
  return (
    <details className="mt-2 text-xs" onToggle={(event) => toggle(event.currentTarget.open)}>
      <summary className="cursor-pointer text-accent">{t('flows.sessionHistory')}</summary>
      {error ? (
        <ErrorNotice message={t('flows.error')} askAgent={askAgent} />
      ) : !turns ? (
        '…'
      ) : !turns.length ? (
        t('flows.noHistory')
      ) : (
        turns.map((turn) => (
          <section key={turn.session} className="grid gap-2 border-t border-border py-3">
            <strong>
              {new Date(turn.started * 1000).toLocaleString()} · {t('flows.' + turn.status)}
            </strong>
            <span className="break-all text-muted">{turn.session}</span>
            <strong>{t('flows.requestText')}</strong>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{turn.prompt}</pre>
            {turn.answer && (
              <>
                <strong>{t('flows.answerText')}</strong>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words">{turn.answer}</pre>
                {turn.truncated && <span>{t('flows.answerLimit')}</span>}
              </>
            )}
          </section>
        ))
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
  const [inspection, inspect] = useState<EventFlowResponse['inspection']>()
  return (
    <div className="grid gap-2 my-2">
      {confirmDialog}
      {error && <ErrorNotice message={t('flows.error')} askAgent={askAgent} />}
      <button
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
      </button>
      {Object.entries(run.nodes || {}).map(([id, state]) => {
        const actions =
          state.status === 'approval' && ['waiting', 'approval', 'failed'].includes(run.status)
            ? ['approve', 'reject']
            : (state.status === 'failed' && run.status === 'failed') ||
                (state.status === 'running' && run.status === 'interrupted')
              ? ['retry']
              : []
        return (
          <div key={id} className="rounded-xl bg-bg border border-border p-3 text-sm">
            <strong>
              {t('flows.step')} {Number(id) - 1} · {t('flows.' + state.status)}{' '}
              {state.branch && t('flows.' + state.branch)}
            </strong>
            {state.wake && <div>{new Date(state.wake * 1000).toLocaleString()}</div>}
            {state.session && (
              <SessionHistory
                askAgent={askAgent}
                key={run.id}
                run={run.id}
                node={Number(id)}
                session={state.session}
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
            <div className="flex gap-2">
              {actions.map((op) => (
                <button
                  key={op}
                  disabled={busy}
                  className={button + ' mt-2'}
                  onClick={async () => {
                    if (!(await confirm({ title: t('flows.' + op + 'Confirm'), confirmLabel: t('flows.' + op) })))
                      return
                    fail(false)
                    lock(true)
                    fail(false)
                    try {
                      await api.eventFlows({ op, run: run.id, node: Number(id) })
                      await refresh()
                    } catch {
                      fail(true)
                    } finally {
                      lock(false)
                    }
                  }}
                >
                  {t('flows.' + op)}
                </button>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
