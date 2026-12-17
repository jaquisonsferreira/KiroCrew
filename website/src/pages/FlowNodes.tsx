import { FlowVariableField } from './FlowVariableField'
import { useTranslation } from 'react-i18next'
import type { StepKind } from './flowStepFactory'
import type { FlowStep } from '../api/client/config'
import { Btn, Toggle } from '../components/ui'
import { fmtNumber } from '../i18n/format'

const field = 'mt-1 rounded-lg bg-bg border border-border px-3 py-2 w-full text-sm focus:border-accent'
const stepKeys = {
  bot: 'flows.kind_bot',
  condition: 'flows.kind_condition',
  decision: 'flowOps.decision',
  transform: 'flowOps.transform',
  recall: 'flowOps.recall',
  remember: 'flowOps.remember',
  desktop: 'flowOps.desktop',
  kas: 'flowOps.kas',
  wait: 'flows.kind_wait',
  approval: 'flows.kind_approval',
  composio: 'flows.kind_composio',
  each: 'flows.kind_each',
  join: 'flows.kind_join',
  subflow: 'flows.kind_subflow',
} as const satisfies Record<StepKind, string>

export const stepKinds = Object.keys(stepKeys) as StepKind[]

export function stepKey(kind: string) {
  return stepKeys[kind as keyof typeof stepKeys] ?? stepKeys.bot
}

export function branchesFor(step?: FlowStep): string[] {
  if (step?.kind === 'condition') return ['yes', 'no']
  if (step?.kind === 'decision') return (step.choices ?? []).map((_, i) => 'choice_' + i)
  return step?.onError === 'branch' ? ['success', 'failure'] : []
}

export function branchName(step: FlowStep | undefined, id: string, t: (key: string) => string) {
  if (id.startsWith('choice_')) return step?.choices?.[Number(id.slice(7))] || t('flowOps.outcome')
  if (id === 'yes' || id === 'no') return t(id === 'yes' ? 'flows.yes' : 'flows.no')
  if (id === 'success' || id === 'failure') return t(id === 'success' ? 'flowOps.success' : 'flowOps.failure')
  return t('flowOps.outcome')
}

export function extraValid(step: FlowStep) {
  const pathValid = /^(event|previous)(\.[\p{L}\p{N}_-]+)*$/u.test(step.path || '')
  if (step.kind === 'decision') {
    const choices = (step.choices || []).map((value) => value.trim().toLowerCase())
    const threshold = step.threshold ?? -1
    return pathValid && !!step.prompt?.trim() && choices.length >= 2 && choices.length <= 8 &&
      choices.every((value) => value.length > 0 && value.length <= 120) &&
      choices.length === new Set(choices).size && Number.isInteger(threshold) && threshold >= 0 && threshold <= 100
  }
  if (step.kind === 'remember' || step.kind === 'recall')
    return /^[A-Za-z0-9_.-]{1,80}$/.test(step.key || '') && (step.kind === 'recall' || pathValid)
  if (step.kind === 'transform' || step.kind === 'kas') {
    try {
      const value: unknown = JSON.parse(step.arguments || '')
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false
      return step.kind !== 'kas' || (!!step.slot && !!step.project && !!step.source &&
        Object.entries(value).every(([key, v]) => !!key.trim() && typeof v === 'string'))
    } catch (error) {
      if (error instanceof SyntaxError) return false
      throw error
    }
  }
  return undefined
}

type Props = {
  step: FlowStep
  bots: string[]
  patch: (changes: Partial<FlowStep>) => void
  addBranches?: () => void
}

export function DataFields({ step, bots, patch, addBranches }: Props) {
  const { t } = useTranslation()
  const choices = step.choices ?? []
  const kind = step.kind || 'bot'
  const errorPath = ['bot', 'each', 'recall', 'transform', 'composio', 'subflow'].includes(kind)
  const preset = (prompt: string, choices: string[]) => patch({ prompt, choices })
  return (
    <>
      {(kind === 'remember' || kind === 'recall') && (
        <label>
          {t('flowOps.memoryKey')}
          <input aria-label={t('flowOps.memoryKey')} className={field} maxLength={80} value={step.key || ''} onChange={(e) => patch({ key: e.target.value })} />
          <span className="block mt-1 text-sm text-muted">{t(kind === 'remember' ? 'flowOps.writeHint' : 'flowOps.readHint')}</span>
        </label>
      )}
      {kind === 'decision' && (
        <div className="flex flex-wrap gap-2">
          <Btn onClick={() => preset(t('flowOps.classifyPrompt'), [t('flowOps.sales'), t('flowOps.support'), t('flowOps.other')])}>{t('flowOps.classifier')}</Btn>
          <Btn onClick={() => patch({ path: 'previous', prompt: t('flowOps.validatePrompt'), choices: [t('flows.yes'), t('flows.no')] })}>{t('flowOps.validator')}</Btn>
          {bots.length >= 2 && <Btn onClick={() => preset(t('flowOps.botPrompt'), bots.slice(0, 8))}>{t('flowOps.pickBot')}</Btn>}
        </div>
      )}
      {(kind === 'decision' || kind === 'remember') && (
        <div>
          <FlowVariableField mode="path" label={t('flowOps.field')} className={field} maxLength={180}
            value={step.path || ''} change={(path) => patch({ path })} />
          {kind === 'decision' && <span className="block mt-1 text-sm text-muted">{t('flowOps.limitInput')}</span>}
        </div>
      )}
      {kind === 'decision' && (
        <>
          <label>
            {t('flowOps.question')}
            <textarea aria-label={t('flowOps.question')} rows={3} className={field} maxLength={4000} value={step.prompt || ''} onChange={(e) => patch({ prompt: e.target.value })} />
          </label>
          <fieldset className="grid gap-1 min-w-0">
            <legend className="mb-1">{t('flowOps.outcomes')}</legend>
            {choices.map((item, i) => (
              <div key={i} className="flex gap-2 items-center">
                <span className="text-muted">{fmtNumber(i + 1)}</span>
                <input className={field} maxLength={120} aria-label={t('flowOps.outcome') + ' ' + fmtNumber(i + 1)} value={item}
                  onChange={(e) => patch({ choices: choices.map((v, n) => n === i ? e.target.value : v) })} />
              </div>
            ))}
            <div className="flex flex-wrap gap-2 mt-1">
              <Btn disabled={choices.length === 8} onClick={() => patch({ choices: [...choices, ''] })}>{t('flowOps.add')}</Btn>
              <Btn disabled={choices.length <= 2} onClick={() => patch({ choices: choices.slice(0, -1) })}>{t('flowOps.remove')}</Btn>
            </div>
          </fieldset>
          <label>
            {t('flowOps.threshold')}
            <input aria-label={t('flowOps.threshold')} type="number" min={0} max={100} step={1} className={field} value={step.threshold ?? ''}
              onChange={(e) => patch({ threshold: e.target.value === '' ? undefined : Number(e.target.value) })} />
            <span className="block mt-1 text-sm text-muted">{t('flowOps.reviewHint')}</span>
          </label>
        </>
      )}
      {kind === 'transform' && (
        <div>
          <FlowVariableField picker mode="json" label={t('flowOps.object')} rows={6} className={field + ' font-mono'}
            maxLength={16000} value={step.arguments || ''} change={(value) => patch({ arguments: value })} />
          {extraValid(step) === false && <span className="text-danger-text">{t('flows.invalidJson')}</span>}
        </div>
      )}
      {errorPath && (
        <div className="flex items-center justify-between gap-2">
          <span>{t('flowOps.handleError')}</span>
          <Toggle label={t('flowOps.handleError')} checked={step.onError === 'branch'}
            onChange={(checked) => patch({ onError: checked ? 'branch' : undefined })} />
        </div>
      )}
      {addBranches && <Btn onClick={addBranches}>{t('flowOps.addPaths')}</Btn>}
    </>
  )
}
