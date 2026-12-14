import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import type { FlowStep, FlowAccount, FlowRun } from '../api/client/config'
import SimpleSelect from '../components/SimpleSelect'
import { useConfirm } from '../components/ConfirmDialog'

const field = 'rounded-lg bg-bg border border-border px-3 py-2 w-full text-sm focus:border-accent'
const button = 'px-3 py-2 rounded-lg border border-border hover:bg-accent-subtle disabled:opacity-50'
const kinds = ['bot', 'condition', 'wait', 'approval', 'composio'] as const
export function validStep(s: FlowStep, bots: Record<string, string>, accounts: FlowAccount[]) {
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
  step,
  bots,
  accounts,
  change,
}: {
  step: FlowStep
  bots: Record<string, string>
  accounts: FlowAccount[]
  change: (s: FlowStep) => void
}) {
  const { t } = useTranslation()
  const kind = step.kind || 'bot'
  const bot = step.bot || Object.keys(bots)[0] || ''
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
          }
          change({ ...defaults[v], branch: step.branch })
        },
      )}
      {step.branch &&
        select('onBranch', ['yes', 'no'], [t('flows.yes'), t('flows.no')], step.branch, (v) =>
          patch({ branch: v === 'yes' ? 'yes' : 'no' }),
        )}
      {(kind === 'bot' || kind === 'composio') &&
        select('botName', Object.keys(bots), Object.values(bots), bot, (v) =>
          patch(kind === 'bot' ? { bot: v } : { ...action(accounts.find((a) => a.bot === v)), bot: v }),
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
          <label>
            {t('flows.arguments')}
            <textarea
              className={field + ' font-mono'}
              rows={6}
              value={step.arguments}
              maxLength={16000}
              onChange={(e) => patch({ arguments: e.target.value })}
            />
          </label>
          <p className="text-xs text-muted">{t('flows.actionHelp')}</p>
        </>
      )}
      {(kind === 'bot' || kind === 'approval') && (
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
      {kind !== 'wait' && (
        <div className="flex flex-wrap gap-1 text-xs">
          {['event.action', 'event.pull_request.number', 'previous'].map((path) => (
            <button
              className={button}
              key={path}
              onClick={() => {
                const token = '{{' + path + '}}'
                if (kind === 'condition') patch({ path })
                else if (kind === 'composio') {
                  const args = step.arguments?.trim() || '{}'
                  if (args.endsWith('}'))
                    patch({
                      arguments:
                        args.slice(0, -1) +
                        (args.slice(1, -1).trim() ? ',' : '') +
                        '"' +
                        path.split('.').pop() +
                        '":"' +
                        token +
                        '"}',
                    })
                } else patch({ prompt: (step.prompt || '') + ' ' + token })
              }}
            >
              {path}
            </button>
          ))}
        </div>
      )}
      {kind === 'bot' && <p className="text-xs text-muted">{t('flows.inputs')}</p>}
    </>
  )
}

export function RunSteps({ run, refresh }: { run: FlowRun; refresh: () => Promise<void> }) {
  const { t } = useTranslation()
  const { confirm, confirmDialog } = useConfirm()
  const [busy, lock] = useState(false)
  const [error, fail] = useState(false)
  return (
    <div className="grid gap-2 my-2">
      {confirmDialog}
      {error && <p role="alert">{t('flows.error')}</p>}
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
            {state.session && <div className="mt-1 break-all text-xs text-muted">{state.session}</div>}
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
