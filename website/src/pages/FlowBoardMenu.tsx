import { Btn } from '../components/ui'
import { ESCAPE_PRIORITY, useEscapeLayer } from '../hooks/useEscapeLayer'
import { shouldYieldFlowKey, useFlowDismissal } from './useFlowDismissal'
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useImeGuard } from '../hooks/useImeGuard'
import { includesFolded } from '../utils/fuzzyMatch'
import {
  Play,
  Copy,
  CopyPlus,
  BringToFront,
  SendToBack,
  Lock,
  Unlock,
  Trash2,
  Eye,
  EyeOff,
  Maximize,
  MousePointer2,
  Network,
  Plus,
  Search,
  X,
} from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '../components/ui/context-menu'

type Result = { id: string; label: string; select: () => void }
export type NodeActions = {
  locked: boolean
  run?: () => void
  copy: () => void
  duplicate?: () => void
  front: () => void
  back: () => void
  lock: () => void
  remove?: () => void
}
type Props = {
  selectedId?: string
  actions: (id: string) => NodeActions | undefined
  children: ReactNode
  hidden: boolean
  canAdd: boolean
  results: Result[]
  add: (x: number, y: number) => void
  selectAll: () => void
  fit: () => void
  tidy: () => void
  toggle: () => void
  escape?: () => void
}
const editable = 'input,textarea,select,[contenteditable=true],[role=textbox]'
export function FlowBoardMenu({
  actions,
  selectedId,
  children,
  hidden,
  canAdd,
  results,
  add,
  selectAll,
  fit,
  tidy,
  toggle,
  escape,
}: Props) {
  const { t } = useTranslation()
  const ime = useImeGuard()
  const [query, search] = useState<string>()
  const [index, highlight] = useState(0)
  const point = useRef({ x: 0, y: 0 })
  const input = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const closeSearch = useCallback(() => search(undefined), [])
  useFlowDismissal(panel, query !== undefined, closeSearch)
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
  const term = query?.trim()
  const matches = term ? results.filter((r) => includesFolded(r.label, term)) : results
  const find = () => {
    highlight(0)
    search('')
    requestAnimationFrame(() => input.current?.focus())
  }
  const [target, setTarget] = useState<string>()
  const nodeCommands = (id?: string) => {
    const node = id ? actions(id) : undefined
    if (!node) return []
    return [
      ...(node.run ? [{ name: 'flows.runTrigger', icon: Play, run: node.run, keys: [], disabled: false }] : []),
      { name: 'flows.copy', icon: Copy, run: node.copy, keys: [mod, 'C'], disabled: false },
      { name: 'flows.duplicate', icon: CopyPlus, run: node.duplicate, keys: [mod, 'D'], disabled: !node.duplicate },
      { name: 'flows.front', icon: BringToFront, run: node.front, keys: [], disabled: node.locked },
      { name: 'flows.backLayer', icon: SendToBack, run: node.back, keys: [], disabled: node.locked },
      {
        name: node.locked ? 'flows.unlockNode' : 'flows.lockNode',
        icon: node.locked ? Unlock : Lock,
        run: node.lock,
        keys: ['⇧', mod, 'L'],
        disabled: false,
      },
      { name: 'flows.remove', icon: Trash2, run: node.remove, keys: ['⌫'], disabled: node.locked || !node.remove },
    ]
  }
  const boardCommands = [
    { name: 'flows.addNode', icon: Plus, run: () => add(point.current.x, point.current.y), disabled: !canAdd, keys: [] },
    { name: 'flows.selectAll', icon: MousePointer2, run: selectAll, disabled: !results.length, keys: [mod, 'A'] },
    { name: 'flows.searchBoard', icon: Search, run: find, keys: [mod, 'F'] },
    { name: 'flows.zoomToFit', icon: Maximize, run: fit, disabled: !results.length, keys: ['⇧', '1'] },
    { name: 'flows.tidyBoard', icon: Network, run: tidy, disabled: !results.length, keys: ['⇧', 'T'] },
    { name: hidden ? 'flows.showInterface' : 'flows.hideInterface', icon: hidden ? Eye : EyeOff, run: toggle, keys: [mod, '/'] },
  ]
  const commands = target ? nodeCommands(target) : boardCommands
  useEscapeLayer(!!escape, (event) => {
    if (shouldYieldFlowKey(event)) return 'yield'
    escape?.()
  }, ESCAPE_PRIORITY.panel)
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (shouldYieldFlowKey(e)) return
      const modifier = e.metaKey || e.ctrlKey
      const key = e.code === 'Digit1' ? '1' : e.code === 'Slash' ? '/' : e.key.toUpperCase()
      if (((modifier && key === 'C') || key === 'BACKSPACE' || key === 'DELETE') && window.getSelection()?.toString())
        return
      const combo =
        !modifier && !e.shiftKey && (key === 'DELETE' || key === 'BACKSPACE')
          ? '⌫'
          : (e.shiftKey ? '⇧' : '') + (modifier ? mod : '') + key
      const command = [...nodeCommands(selectedId), ...boardCommands].find(
        (c) => c.keys.length && c.keys.join('') === combo,
      )
      if (!command) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!e.repeat && !command.disabled) {
        search(undefined)
        command.run?.()
      }
    }
    document.addEventListener('keydown', keydown, true)
    return () => document.removeEventListener('keydown', keydown, true)
  })
  const choose = (result: Result) => {
    search(undefined)
    result.select()
  }
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger
          asChild
          onContextMenu={(e) => {
            if (e.target instanceof Element && e.target.closest(editable)) return
            setTarget(
              e.target instanceof Element ? e.target.closest<HTMLElement>('.react-flow__node')?.dataset.id : undefined,
            )
            point.current = { x: e.clientX, y: e.clientY }
            search(undefined)
          }}
        >
          <div
            className="h-full w-full"
            onContextMenuCapture={(e) => {
              if (e.target instanceof Element && e.target.closest(editable)) e.stopPropagation()
            }}
          >
            {children}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          className="min-w-56 rounded-xl p-1.5 shadow-xl"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          {commands.map(({ name, icon: Icon, run, disabled, keys }, i) => (
            <Fragment key={name}>
              {(target ? i > 0 && ['flows.copy', 'flows.front', 'flows.remove'].includes(name) : i === 2) && <ContextMenuSeparator />}
              <ContextMenuItem
                disabled={disabled}
                onSelect={run}
                className={name === 'flows.remove' ? 'gap-2.5 rounded-lg px-3 py-2 text-sm text-danger' : 'gap-2.5 rounded-lg px-3 py-2 text-sm'}
              >
                <Icon size={16} className={name === 'flows.remove' ? 'text-danger' : 'text-muted'} />
                <span className="flex-1">{t(name)}</span>
                <span className="flex gap-1 pl-3" aria-hidden>
                  {keys.map((k) => (
                    <kbd
                      key={k}
                      className="min-w-5 px-1 rounded bg-bg-hover text-muted text-center text-xs font-sans leading-5"
                    >
                      {k}
                    </kbd>
                  ))}
                </span>
              </ContextMenuItem>
            </Fragment>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      {query !== undefined && (
        <div
          ref={panel}
          role="search"
          aria-label={t('flows.searchBoard')}
          className="absolute top-3 left-1/2 -translate-x-1/2 z-30 w-80 max-w-[94%] rounded-xl border border-border shadow-lg bg-card p-2"
        >
          <div className="flex items-center gap-2 p-1">
            <Search size={16} />
            <input
              ref={input}
              {...ime.bindComposition<HTMLInputElement>()}
              autoFocus
              type="search"
              className="flex-1 min-w-0"
              aria-label={t('flows.searchBoard')}
              placeholder={t('flows.searchBoard')}
              value={query}
              onChange={(e) => {
                search(e.target.value)
                highlight(0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (!ime.claimKey(e)) return
                  e.preventDefault()
                  e.stopPropagation()
                  search(undefined)
                }
                if (e.key === 'Enter' && matches[index] && ime.claimEnter(e)) choose(matches[index])
                if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && matches.length) {
                  if (!ime.claimKey(e)) return
                  e.preventDefault()
                  const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length
                  highlight(next)
                  panel.current?.querySelectorAll('button[data-match]')[next]?.scrollIntoView({ block: 'nearest' })
                }
              }}
            />
            <Btn className="p-1 border-transparent" aria-label={t('flows.closePanel')} onClick={() => search(undefined)}>
              <X size={16} />
            </Btn>
          </div>
          <div className="max-h-[min(36vh,16rem)] overflow-y-auto mt-1">
            {!matches.length && <p className="px-2 py-3 text-muted">{t('flows.noMatches')}</p>}
            {matches.map((r, i) => (
              <Btn
                data-match
                key={r.id}
                className={
                  'block truncate w-full text-left border-0 rounded-lg px-2 py-2 hover:bg-accent-subtle ' +
                  (i === index ? 'bg-accent-subtle text-accent' : '')
                }
                onClick={() => choose(r)}
              >
                {r.label}
              </Btn>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
