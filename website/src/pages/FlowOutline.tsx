import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useKeyboardLift } from '../hooks/useKeyboardLift'
import { flowLabelKey, simulationLabelKey } from './flowLabels'
import { ArrowDown, CornerDownRight, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Btn } from '../components/ui'
import type { Block } from './EventCanvas'
import { stepKey } from './FlowNodes'
import type { StepKind } from './flowStepFactory'

type FrameProps = { editing: boolean; compact: boolean; children: ReactNode }

export function FlowEditorFrame({ editing, compact, children }: FrameProps) {
  const frame = useRef<HTMLDivElement>(null)
  const lift = useKeyboardLift(frame, editing)
  useLayoutEffect(() => {
    const focused = document.activeElement
    if (!lift || !focused || !frame.current?.contains(focused)) return
    const target = focused.closest('[data-flow-suggestions]') ?? focused
    target.scrollIntoView?.({ block: 'nearest' })
  }, [lift])
  return (
    <div ref={frame} className="h-full min-h-0 text-sm" style={lift ? { paddingBottom: lift } : undefined}>
      <div className={compact ? 'h-full overflow-y-auto' : 'flex flex-col h-full min-h-0'}>{children}</div>
    </div>
  )
}

type Props = {
  blocks: Block[]
  parents: number[]
  selected: number
  open: (id: number) => void
  add: () => void
}

export function FlowOutline({ blocks, parents, selected, open, add }: Props) {
  const { t } = useTranslation()
  return (
    <section className="h-full overflow-auto bg-bg">
      <div className="mx-auto max-w-3xl px-3 sm:px-6">
        <div className="sticky top-0 z-10 bg-bg flex flex-wrap items-center justify-between gap-2 py-3 border-b border-border">
          <h2 className="font-semibold">{t('flowOps.outline')}</h2>
          <Btn disabled={blocks.length >= 18} onClick={add}><Plus size={16} />{t('flowOps.addStep')}</Btn>
        </div>
        <ol className="grid gap-1 py-3" aria-label={t('flowOps.outline')}>
          {blocks.map((block, id) => {
            const parent = parents[id - 2]
            const status = block.simulated ? t(simulationLabelKey(block.simulated)) : block.status ? t(flowLabelKey(block.status)) : ''
            const sources = [parent, ...(block.inputs ?? [])].filter((source) => source > 0)
            const redirected = block.branch || block.inputs?.length || (parent && parent !== id - 1)
            return (
              <li key={id} className="min-w-0">
                {id > 0 && (
                  <div className="flex items-center gap-2 text-muted px-4 py-1">
                    {redirected ? <CornerDownRight size={15} /> : <ArrowDown size={14} />}
                    {redirected && <span>{sources.map((source) => blocks[source]?.kind).join(' · ')}{block.branch && ' · ' + block.branch}</span>}
                  </div>
                )}
                <Btn className={'w-full min-w-0 justify-start text-left p-3 ' + (selected === id ? 'border-accent bg-accent-subtle' : 'bg-card')}
                  aria-pressed={selected === id} onClick={() => open(id)}>
                  <span className="shrink-0 text-accent">{block.icon}</span>
                  <span className="min-w-0 flex-1 grid gap-1">
                    <span className="flex flex-wrap gap-x-2 items-baseline">
                      {block.kind !== block.title && <span className="text-muted">{block.kind}</span>}
                      <strong className="truncate">{block.title}</strong>
                      {status && <span className={'font-medium ' + (block.status === 'approval' ? 'text-warn-text' : 'text-accent')}>{status}</span>}
                    </span>
                    {block.detail && block.detail !== block.kind && <span className="truncate font-normal text-muted">{block.detail}</span>}
                  </span>
                </Btn>
              </li>
            )
          })}
        </ol>
      </div>
    </section>
  )
}

const groups = [
  ['flowOps.actions', ['bot', 'approval', 'desktop', 'composio', 'kas', 'subflow']],
  ['flowOps.control', ['decision', 'condition', 'wait', 'each', 'join']],
  ['flowOps.automationData', ['transform', 'remember', 'recall']],
] as const

export function StepPicker({ parent, choose, permitted }: {
  parent: string
  choose: (kind: StepKind) => void
  permitted: (kind: StepKind) => boolean
}) {
  const { t } = useTranslation()
  return (
    <>
      <h2 className="font-semibold text-base">{t('flowOps.addStep')}</h2>
      <p className="text-muted">{t('flows.inputFrom')} · {parent}</p>
      {groups.map(([label, kinds]) => (
        <fieldset key={label} className="grid min-w-0 gap-1.5">
          <legend className="mb-2 font-semibold">{t(label)}</legend>
          {kinds.map((kind) => (
            <Btn key={kind} className="justify-start" disabled={!permitted(kind)} onClick={() => choose(kind)}>
              <Plus size={15} />{t(stepKey(kind))}
            </Btn>
          ))}
        </fieldset>
      ))}
    </>
  )
}
