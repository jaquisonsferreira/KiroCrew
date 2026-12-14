import { Lock } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { NodeResizeControl, Panel, useReactFlow, type Node, type NodeProps } from '@xyflow/react'
import {
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  Eraser,
  Highlighter,
  MessageSquare,
  Minus,
  MousePointer2,
  Pencil,
  Shapes,
  Sticker,
  StickyNote,
  Trash2,
  Type,
  X,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { EventCanvas, SketchItem, SketchColor, SketchKind } from '../api/client/config'
import { createItem, shapes, strokes, tones, type Point } from './sketch'

type Tool = SketchKind | 'select' | 'erase'
const palette = Object.keys(tones) as SketchColor[]
const stickers = [
  '💡',
  '✅',
  '🎯',
  '🚀',
  '❤️',
  '👍',
  '🔥',
  '👀',
  '🤔',
  '⚠️',
  '⏳',
  '❓',
  '❌',
  '🔒',
  '⚡',
  '📌',
  '⭐',
  '🎉',
]
const polygons: Partial<Record<SketchKind, string>> = {
  diamond: '50,1 99,50 50,99 1,50',
  triangle: '50,1 99,99 1,99',
  inverted: '1,1 99,1 50,99',
  star: '50,2 64,34 98,37 72,60 80,96 50,77 20,96 28,60 2,37 36,34',
}
const panel = 'bg-card text-text rounded-xl shadow-md border border-border p-1'
const iconButton =
  'grid shrink-0 place-items-center rounded-lg w-8 h-8 hover:bg-accent-subtle hover:text-accent disabled:opacity-40'
const canWrite = (it: SketchItem) => !strokes.includes(it.kind) && it.kind !== 'sticker'
export type ArtNode = Node<
  {
    locked?: boolean
    item: SketchItem
    choose: () => void
    resize: (item: SketchItem, end: boolean) => void
    erase: boolean
  },
  'art'
>

function Shape({ kind, fill, ink }: { kind: SketchKind; fill: string; ink: string }) {
  const style = { fill, stroke: ink, strokeWidth: 2, vectorEffect: 'non-scaling-stroke' } as const
  return (
    <svg
      width="100%"
      height="100%"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="absolute inset-0 overflow-visible"
      aria-hidden
    >
      {polygons[kind] ? (
        <polygon points={polygons[kind]} {...style} />
      ) : kind === 'rectangle' ? (
        <rect x="1" y="1" width="98" height="98" rx="6" {...style} />
      ) : (
        <ellipse cx="50" cy="50" rx="49" ry="49" {...style} />
      )}
    </svg>
  )
}

function Artwork({ item }: { item: SketchItem }) {
  const { t } = useTranslation()
  const { width, height, color, kind, text } = item
  const [fill, ink] = tones[color]
  if (strokes.includes(kind)) {
    const points = item.points.map(([x, y]) => [x * width, y * height])
    const [start, end] = points
    const angle = (Math.atan2(end[1] - start[1], end[0] - start[0]) * 180) / Math.PI
    return (
      <svg width={width} height={height} style={{ overflow: 'visible', pointerEvents: 'none' }} aria-hidden>
        <polyline
          points={points.join(' ')}
          fill="none"
          stroke="transparent"
          strokeWidth={20}
          style={{ pointerEvents: 'stroke' }}
        />
        <polyline
          points={points.join(' ')}
          fill="none"
          stroke={ink}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={kind === 'marker' ? 20 : 3}
          opacity={kind === 'marker' ? 0.38 : 1}
        />
        {kind === 'arrow' && (
          <path
            d="M-14,-7 L0,0 L-14,7"
            transform={'translate(' + end.join(' ') + ') rotate(' + angle + ')'}
            fill="none"
            stroke={ink}
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>
    )
  }
  if (kind === 'sticker')
    return (
      <span
        style={{ fontSize: Math.min(width, height) * 0.79 }}
        className="grid w-full h-full place-items-center leading-none"
      >
        {text}
      </span>
    )
  const note = kind === 'note',
    plain = kind === 'text'
  return (
    <div
      style={{
        background: note ? fill : undefined,
        color: plain ? ink : color === 'ink' ? 'var(--text)' : '#30283b',
        fontSize: plain ? Math.min(48, Math.max(16, height / 3)) : 16,
      }}
      className={'relative h-full w-full overflow-hidden ' + (note ? 'shadow-md rounded-sm' : '')}
    >
      {!note && !plain && <Shape kind={kind} fill={fill} ink={ink} />}
      <div
        style={{
          padding: note ? 16 : plain ? 2 : kind === 'rectangle' ? '8%' : '20%',
          ...(kind === 'triangle' ? { paddingTop: '32%' } : {}),
        }}
        className={
          'relative w-full h-full flex whitespace-pre-wrap break-words overflow-hidden leading-snug ' +
          (plain || note ? 'text-left' : 'items-center justify-center text-center font-medium')
        }
      >
        <span className="max-w-full">
          {text || ((note || plain) && <span className="opacity-50">{t('flows.write')}</span>)}
        </span>
      </div>
    </div>
  )
}

export function SketchNode({ data, selected }: NodeProps<ArtNode>) {
  const { t } = useTranslation()
  const { item, choose, resize } = data
  const stroke = strokes.includes(item.kind)
  const resizing = (x: number, y: number, width: number, height: number, end: boolean) =>
    resize({ ...item, x, y, width, height }, end)
  return (
    <div
      className={'relative h-full w-full ' + (selected ? 'outline-2 outline-accent outline-offset-4' : '')}
      style={{ pointerEvents: stroke ? 'none' : 'auto' }}
    >
      <button
        type="button"
        onClick={choose}
        aria-label={t('flows.itemLabel', { kind: t('flows.' + item.kind) }) + ' ' + item.text}
        className={'relative block h-full w-full ' + (data.erase ? 'cursor-crosshair' : 'cursor-grab')}
      >
        <Artwork item={item} />
      </button>
      {data.locked && (
        <Lock size={15} className="absolute top-1 right-1 rounded bg-card text-muted p-0.5 pointer-events-none" />
      )}
      {!!item.comments.length && (
        <span className="absolute -top-3 -right-2 bg-accent text-accent-fg text-xs rounded-full px-2 py-1 inline-flex items-center gap-1 pointer-events-none">
          <MessageSquare size={13} />
          {item.comments.length}
        </span>
      )}
      {selected && !stroke && !data.locked && (
        <NodeResizeControl
          position="bottom-right"
          minWidth={62}
          minHeight={44}
          maxWidth={5000}
          maxHeight={5000}
          keepAspectRatio={item.kind === 'circle' || item.kind === 'sticker'}
          style={{
            width: 14,
            height: 14,
            background: 'var(--accent)',
            borderRadius: 5,
            border: '2px solid var(--card)',
          }}
          onResize={(_, p) => resizing(p.x, p.y, p.width, p.height, false)}
          onResizeEnd={(_, p) => resizing(p.x, p.y, p.width, p.height, true)}
        />
      )}
    </div>
  )
}

type Options = {
  graph: EventCanvas
  commit: (g: EventCanvas) => void
  change: (g: EventCanvas) => void
  open: (id: number) => void
  promote: (item?: SketchItem) => void
  blank: boolean
  selected: number
  canAdd: boolean
}
export function useSketch({ graph, commit, change, open, promote, blank, selected, canAdd }: Options) {
  const { t } = useTranslation()
  const { screenToFlowPosition } = useReactFlow()
  const [tool, pick] = useState<Tool>('select')
  const [color, paint] = useState<SketchColor>('lemon')
  const [symbol, stamp] = useState(stickers[0])
  const [menu, show] = useState<'shapes' | 'stickers' | 'colors'>()
  const [id, focus] = useState('')
  const [comment, write] = useState('')
  const [preview, draw] = useState<SketchItem>()
  const [moving, move] = useState<SketchItem>()
  const path = useRef<Point[]>([])
  const edited = useRef('')
  const items = graph.items ?? []
  const current = items.find((it) => it.id === id)
  const clear = () => {
    focus('')
    show(undefined)
    pick('select')
    draw(undefined)
    path.current = []
  }
  const choose = (item: SketchItem) => {
    open(-2)
    focus(item.id)
    write('')
    show(undefined)
    pick('select')
    paint(item.color)
    edited.current = ''
  }
  const update = (item: SketchItem, live = false) => {
    const next = { ...graph, items: items.map((it) => (it.id === item.id ? item : it)) }
    if (live && edited.current === item.id) change(next)
    else commit(next)
    edited.current = live ? item.id : ''
  }
  const remove = (target: string) => {
    if (graph.locked?.includes('art-' + target)) return
    commit({
      ...graph,
      layers: graph.layers?.filter((key) => key !== 'art-' + target),
      items: items.filter((it) => it.id !== target),
    })
    focus('')
  }
  const add = (item: SketchItem) => {
    if (items.length >= 300) return
    commit({ ...graph, items: [...items, item] })
    if (!strokes.includes(item.kind)) choose(item)
  }
  const drag = (item: SketchItem, end: boolean) => {
    move(end ? undefined : item)
    if (end) update(item)
  }
  const selectTool = (next: Tool) => {
    clear()
    open(-2)
    pick(next)
    if (next === 'text' || (strokes.includes(next as SketchKind) && color === 'lemon')) paint('ink')
  }
  useEffect(() => {
    if (selected !== -2) {
      focus('')
      show(undefined)
      pick('select')
    }
  }, [selected])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,[contenteditable=true]')) return
      if (event.key === 'Escape') clear()
      if ((event.key === 'Delete' || event.key === 'Backspace') && current) {
        event.preventDefault()
        remove(current.id)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const nodes: ArtNode[] = items.map((it) => {
    const item = moving?.id === it.id ? moving : it
    return {
      id: 'art-' + it.id,
      type: 'art',
      position: { x: item.x, y: item.y },
      width: item.width,
      height: item.height,
      selected: it.id === id,
      draggable: tool !== 'erase',
      style: { pointerEvents: strokes.includes(it.kind) ? 'none' : undefined },
      data: {
        item,
        choose: () => (tool === 'erase' ? remove(item.id) : choose(item)),
        resize: drag,
        erase: tool === 'erase',
      },
    }
  })
  function trace(e: PointerEvent<HTMLDivElement>, end: boolean) {
    if (!path.current.length || tool === 'select' || tool === 'erase') return
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY })
    const points = path.current
    const last = points[points.length - 1]
    if ((tool === 'pen' || tool === 'marker') && points.length < 2048) {
      if (Math.hypot(last.x - p.x, last.y - p.y) > 1.5 || points.length === 1) points.push(p)
    } else if (tool === 'pen' || tool === 'marker') points[points.length - 1] = p
    else points[1] = p
    const item = createItem(tool, color, points, tool === 'sticker' ? symbol : '')
    if (end) {
      path.current = []
      draw(undefined)
      if (item.width <= 12000 && item.height <= 12000) add(item)
    } else draw(item)
  }
  const icon = (key: string, child: ReactNode, click: () => void, active = false) => (
    <button
      key={key}
      type="button"
      title={t('flows.' + key)}
      aria-label={t('flows.' + key)}
      aria-pressed={active}
      onClick={click}
      className={iconButton + (active ? ' bg-accent-subtle text-accent' : '')}
    >
      {child}
    </button>
  )
  const colors = palette.map((c) =>
    icon(
      c,
      <span style={{ background: tones[c][1] }} className="w-4 h-4 rounded-full" />,
      () => {
        paint(c)
        if (current) update({ ...current, color: c })
        show(undefined)
      },
      color === c,
    ),
  )
  const tools = (
    <>
      {tool !== 'select' && tool !== 'erase' && (
        <div
          className="absolute inset-0 z-[4] cursor-crosshair touch-none"
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            path.current = [screenToFlowPosition({ x: e.clientX, y: e.clientY })]
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) trace(e, false)
          }}
          onPointerUp={(e) => {
            if (e.isPrimary) trace(e, true)
          }}
          onPointerCancel={() => {
            path.current = []
            draw(undefined)
          }}
        />
      )}
      <div className="absolute z-[6] left-3 top-16 bottom-16 flex items-center pointer-events-none">
        <div className={panel + ' pointer-events-auto flex flex-col gap-0.5 max-h-full overflow-auto'}>
          {icon('select', <MousePointer2 size={17} />, () => selectTool('select'), tool === 'select')}
          {icon('note', <StickyNote size={17} />, () => selectTool('note'), tool === 'note')}
          {icon('text', <Type size={17} />, () => selectTool('text'), tool === 'text')}
          {icon(
            'sticker',
            <Sticker size={17} />,
            () => show(menu === 'stickers' ? undefined : 'stickers'),
            tool === 'sticker' || menu === 'stickers',
          )}
          {icon(
            'shapes',
            <Shapes size={17} />,
            () => show(menu === 'shapes' ? undefined : 'shapes'),
            menu === 'shapes' || shapes.includes(tool as SketchKind),
          )}
          {icon('arrow', <ArrowUpRight size={19} />, () => selectTool('arrow'), tool === 'arrow')}
          {icon('line', <Minus size={18} />, () => selectTool('line'), tool === 'line')}
          {icon('pen', <Pencil size={16} />, () => selectTool('pen'), tool === 'pen')}
          {icon('marker', <Highlighter size={17} />, () => selectTool('marker'), tool === 'marker')}
          {icon('erase', <Eraser size={17} />, () => selectTool('erase'), tool === 'erase')}
          {icon(
            'colors',
            <span style={{ background: tones[color][1] }} className="w-5 h-5 rounded-full" />,
            () => show(menu === 'colors' ? undefined : 'colors'),
            menu === 'colors',
          )}
        </div>
        {menu && (
          <div
            className={
              panel + ' ml-2 pointer-events-auto grid gap-1 ' + (menu === 'stickers' ? 'grid-cols-5' : 'grid-cols-4')
            }
          >
            {menu === 'colors'
              ? colors
              : menu === 'stickers'
                ? stickers.map((s) => (
                    <button
                      className={iconButton + ' text-xl'}
                      key={s}
                      onClick={() => {
                        stamp(s)
                        selectTool('sticker')
                      }}
                    >
                      {s}
                    </button>
                  ))
                : shapes.map((k) =>
                    icon(
                      k,
                      <span className={'relative w-5 ' + (k === 'ellipse' ? 'h-3' : 'h-5')}>
                        <Shape kind={k} fill={tones[color][0]} ink={tones[color][1]} />
                      </span>,
                      () => selectTool(k),
                    ),
                  )}
          </div>
        )}
      </div>
      {blank && items.length === 0 && tool === 'select' && !menu && (
        <div className="absolute inset-0 pointer-events-none flex flex-col justify-center items-center gap-2 text-center text-muted px-16">
          <StickyNote size={30} />
          <strong className="text-text">{t('flows.blank')}</strong>
          <span className="max-w-xs text-sm">{t('flows.blankHelp')}</span>
        </div>
      )}
      {tool !== 'select' && (
        <Panel
          position="bottom-center"
          style={{ bottom: 48, pointerEvents: 'none' }}
          className={panel + ' text-xs px-3'}
        >
          {t('flows.' + tool)} · {t(tool === 'erase' ? 'flows.eraseHelp' : 'flows.place')}
        </Panel>
      )}
      {current && (
        <div
          key={current.id}
          className={
            panel +
            ' absolute z-[5] right-3 top-16 max-w-[calc(100%-76px)] w-64 overflow-auto max-h-[calc(100%-132px)] p-3 grid gap-2 text-sm'
          }
        >
          <div className="flex items-center justify-between">
            <strong>{t('flows.' + current.kind)}</strong>
            <div className="flex">
              {icon('duplicate', <Copy size={15} />, () =>
                add({ ...current, id: crypto.randomUUID(), x: current.x + 38, y: current.y + 38, comments: [] }),
              )}
              {icon('remove', <Trash2 size={15} />, () => remove(current.id))}
              {icon('closePanel', <X size={15} />, clear)}
            </div>
          </div>
          {current.kind !== 'sticker' && <div className="flex justify-between">{colors}</div>}
          {canWrite(current) && (
            <textarea
              aria-label={t('flows.write')}
              rows={4}
              className="w-full bg-bg rounded-lg p-2 border border-border"
              placeholder={t('flows.write')}
              value={current.text}
              maxLength={2000}
              onChange={(e) => update({ ...current, text: e.target.value }, true)}
              onBlur={() => {
                edited.current = ''
              }}
            />
          )}
          {canAdd && current.text.trim() && canWrite(current) && (
            <button
              className="flex gap-2 p-2 rounded-lg bg-accent-subtle text-accent items-center"
              onClick={() => {
                promote(current)
                clear()
              }}
            >
              <Bot size={16} />
              {t('flows.promote')}
            </button>
          )}
          <strong className="flex gap-2 items-center text-xs pt-2 border-t border-border">
            <MessageSquare size={14} />
            {t('flows.comments')}
          </strong>
          {current.comments.map((c, i) => (
            <div className="flex items-start justify-between rounded-lg bg-bg p-2 gap-1" key={i}>
              <p className="break-words min-w-0 whitespace-pre-wrap">{c}</p>
              {icon('removeComment', <X size={13} />, () =>
                update({ ...current, comments: current.comments.filter((_, n) => n !== i) }),
              )}
            </div>
          ))}
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault()
              if (comment.trim() && current.comments.length < 50) {
                update({ ...current, comments: [...current.comments, comment.trim()] })
                write('')
              }
            }}
          >
            <input
              className="min-w-0 flex-1 border border-border rounded-lg px-2"
              aria-label={t('flows.commentAdd')}
              placeholder={t('flows.commentAdd')}
              maxLength={1000}
              value={comment}
              onChange={(e) => write(e.target.value)}
            />
            <button
              className={iconButton}
              aria-label={t('flows.post')}
              disabled={!comment.trim() || current.comments.length >= 50}
            >
              <Check size={16} />
            </button>
          </form>
        </div>
      )}
    </>
  )
  return {
    nodes,
    choose,
    add,
    remove,
    drag,
    clear,
    tools,
    preview: preview && (
      <div
        className="absolute pointer-events-none"
        style={{ left: preview.x, top: preview.y, width: preview.width, height: preview.height }}
      >
        <Artwork item={preview} />
      </div>
    ),
  }
}
