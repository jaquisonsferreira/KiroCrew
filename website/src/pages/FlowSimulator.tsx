import { profileKeys, simulationLabelKey } from './flowLabels'
import { useMutation } from '@tanstack/react-query'
import { api } from '../api/client'
import ErrorNotice from '../components/ErrorNotice'
import { useTranslation } from 'react-i18next'
import { FlaskConical, CornerDownRight } from 'lucide-react'
import type { EventFlow, EventFlowResponse, FlowExamples } from '../api/client/config'
import SimpleSelect from '../components/SimpleSelect'
import { Btn, Toggle } from '../components/ui'
import { fmtNumber } from '../i18n/format'
import { branchName, stepKey } from './FlowNodes'

const acceptsOutput = new Set(['bot', 'each', 'composio', 'desktop', 'kas', 'subflow', 'recall'])

export function EventShape({ run, apply }: { run: number; apply: (value: string) => void }) {
  const { t } = useTranslation()
  const preview = useMutation({
    mutationFn: async () => (await api.eventFlows({ op: 'eventShape', run })).eventShape,
    gcTime: 0,
    retry: false,
  })
  const template = preview.data && JSON.stringify(preview.data, null, 2)
  return (
    <div className="grid gap-2 min-w-0">
      <Btn busy={preview.isPending} onClick={() => preview.mutate()}>
        {t(preview.isPending ? 'flowOps.loading' : 'flowOps.loadEvent')}
      </Btn>
      {preview.isError && <ErrorNotice message={t('flows.error')} />}
      {preview.isSuccess && !template && <p role="status" className="text-muted">{t('flowOps.emptyShape')}</p>}
      {template && (
        <div className="grid gap-2 min-w-0">
          <strong>{t('flowOps.shapePreview')}</strong>
          <pre className="max-h-36 p-2 text-xs bg-bg rounded-lg overflow-auto whitespace-pre-wrap break-all">{template}</pre>
          <Btn className="justify-self-start" onClick={() => {
            apply(template)
            preview.reset()
          }}>{t('flowOps.useShape')}</Btn>
        </div>
      )}
    </div>
  )
}

export function FlowSimulator({ flow, examples, change, report, disabled, run }: {
  flow: EventFlow
  examples: FlowExamples
  change: (examples: FlowExamples) => void
  report?: EventFlowResponse
  disabled: boolean
  run: () => void
}) {
  const { t } = useTranslation()
  const stats = report?.simulation
  const update = (node: number, value: FlowExamples[number] | undefined) => {
    const next = { ...examples }
    if (value) next[node] = value
    else delete next[node]
    change(next)
  }
  const controls = flow.steps.flatMap((step, index) => {
    const kind = step.kind ?? 'bot'
    const node = index + 2
    const label = fmtNumber(index + 1)
    const sample = examples[node]
    if (!acceptsOutput.has(kind) && kind !== 'decision' && !step.onError) return []
    return [
      <div key={node} className="grid gap-2 border-b border-border py-3 last:border-0">
        <strong className="break-words">{label} · {t(stepKey(kind))}</strong>
        {step.onError && (
          <div className="flex items-center justify-between gap-2">
            <span>{t('flowOps.simFail')}</span>
            <Toggle label={t('flowOps.simFail') + ' · ' + label} checked={!!sample?.failure}
              onChange={(on) => update(node, on ? { failure: true } : undefined)} />
          </div>
        )}
        {kind === 'decision' && (
          <SimpleSelect aria-label={t('flowOps.outcome') + ' · ' + label}
            options={['', ...(step.choices ?? []).map((_, i) => 'choice_' + i)]}
            optionLabels={[t('flowOps.choose'), ...(step.choices ?? [])]}
            value={sample?.choice ?? ''} onChange={(choice) => update(node, choice ? { choice } : undefined)} />
        )}
        {!sample?.failure && acceptsOutput.has(kind) && (
          <textarea className="w-full rounded-lg border border-border bg-bg p-2 text-sm"
            rows={2} spellCheck={false} maxLength={6000}
            aria-label={t('flowOps.exampleReply') + ' · ' + label}
            placeholder={t(kind === 'each' ? 'flowOps.eachExample' : 'flowOps.exampleReply')}
            value={sample?.answer ?? ''} onChange={(e) => update(node, e.target.value ? { answer: e.target.value } : undefined)} />
        )}
      </div>,
    ]
  })
  return (
    <div className="grid min-w-0 gap-3">
      {!!controls.length && (
        <details className="min-w-0 rounded-lg border border-border p-3">
          <summary className="cursor-pointer font-medium text-accent">{t('flowOps.mockValues')}</summary>
          {controls}
        </details>
      )}
      <Btn primary disabled={disabled} onClick={run}><FlaskConical size={16} />{t('flowOps.simulate')}</Btn>
      <p className="text-sm text-muted">{t('flowOps.simSafe')}</p>
      {stats && report?.status === 'queued' && (
        <section className="grid min-w-0 gap-3" aria-live="polite">
          <h3 className="font-semibold">{t('flowOps.results')}</h3>
          {report.sampleAccount && <p className="text-sm text-muted">{t('flowOps.sampleAccount')}</p>}
          <dl className="grid grid-cols-2 gap-2 rounded-xl bg-bg p-3 text-sm">
            {([
              ['turns', 'flowOps.sim_turns'],
              ['seconds', 'flowOps.sim_seconds'],
              ['approvals', 'flowOps.sim_approvals'],
              ['unresolved', 'flowOps.sim_unresolved'],
            ] as const).map(([metric, label]) => (
              <div key={metric}>
                <dt className="text-muted">{t(label)}</dt>
                <dd className="font-semibold tabular-nums">{fmtNumber(stats[metric])}</dd>
              </div>
            ))}
          </dl>
          <ol className="grid min-w-0 gap-2">
            {report.trace?.map((entry) => {
              const step = flow.steps[entry.node - 2]
              if (!step) return null
              const label = t(simulationLabelKey(entry.status))
              return (
                <li key={entry.node} className="grid min-w-0 gap-1 rounded-lg border border-border p-3">
                  <strong>{fmtNumber(entry.node - 1)} · {t(stepKey(step.kind ?? 'bot'))}</strong>
                  <div className={entry.status === 'error' || entry.status === 'pending' ? 'text-warn-text' : 'text-muted'}>{label}</div>
                  {entry.branch && <div className="flex items-center gap-1"><CornerDownRight size={15} />{branchName(step, entry.branch, t)}</div>}
                  {entry.reason === 'missing_input' && <p>{t('flowOps.missing')}</p>}
                  {entry.reason === 'input_limit' && <p>{t('flowOps.tooLong')}</p>}
                  {entry.review && <span>{t('flows.kind_approval')}</span>}
                  {entry.profile && <span>{t(profileKeys[entry.profile] ?? 'flowOps.unknownStatus')}</span>}
                  {entry.detail && <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all text-sm">{entry.detail}</pre>}
                  {entry.output && (
                    <details>
                      <summary className="cursor-pointer text-accent">{t('flows.outputData')}</summary>
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all text-sm">{entry.output}</pre>
                    </details>
                  )}
                  {entry.truncated && <span className="text-muted">{t('flowOps.clipped')}</span>}
                </li>
              )
            })}
          </ol>
        </section>
      )}
    </div>
  )
}
