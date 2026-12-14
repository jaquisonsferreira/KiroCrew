import ErrorNotice from '../components/ErrorNotice'
import { Lock } from 'lucide-react'
import type { NodeActions } from './FlowBoardMenu'
import { FlowBoardMenu } from './FlowBoardMenu'
import type { Point } from './sketch'
import { saveBlob } from '../utils/download'
import { SketchNode, useSketch, type ArtNode } from './SketchBoard'
import type { SketchItem } from '../api/client/config'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Background,
  ViewportPortal,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Download, LayoutGrid, Maximize, Minus, Plus, Map as MapIcon, Undo2, Redo2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { EventCanvas } from '../api/client/config'
import { connect, layout } from './eventGraph'

type Block = {
  inputs?: number[]
  locked?: boolean
  status?: string
  branch?: string
  title: string
  detail: string
  icon: ReactNode
  kind: string
}
type FlowNode = Node<Block & { open: () => void; add?: () => void }, 'block'>
const control =
  'grid place-items-center rounded-lg w-8 h-8 hover:bg-accent-subtle hover:text-accent disabled:opacity-35 disabled:cursor-default'
const toolbar = 'flex items-center gap-1 bg-card p-1 border border-border rounded-xl shadow-sm text-text'
const fitOptions = { padding: 0.19, maxZoom: 1.1 }
const width = 236
const height = 112

function Card({ id, data, selected }: NodeProps<FlowNode>) {
  const { t } = useTranslation()
  const index = Number(id)
  return (
    <div
      className={
        'relative h-full rounded-2xl border bg-card shadow-sm transition-colors ' +
        (data.status === 'running'
          ? 'ring-4 ring-accent/40 animate-pulse '
          : data.status === 'failed'
            ? 'ring-2 ring-red-400 '
            : data.status === 'approval'
              ? 'ring-2 ring-amber-400 '
              : '') +
        (selected ? 'border-accent ring-[3px] ring-accent/15' : 'border-border-strong hover:border-accent')
      }
    >
      {index > 0 && (
        <Handle
          id="in"
          type="target"
          position={Position.Left}
          isConnectable={index > 1}
          style={{ width: 14, height: 14, background: 'var(--card)', border: '3px solid var(--accent)' }}
        />
      )}
      <button
        aria-pressed={selected}
        aria-label={data.title + ' ' + data.detail}
        onClick={data.open}
        className="flex flex-col w-full h-full cursor-grab active:cursor-grabbing text-left px-4 py-3 rounded-2xl text-text"
      >
        <span className="flex items-center gap-2 w-full text-[11px] font-semibold tracking-wide text-muted">
          <span
            className={
              'p-1.5 rounded-lg ' +
              (index === 0
                ? 'bg-ok-subtle text-ok-text'
                : index === 1
                  ? 'bg-warn-subtle text-warn'
                  : 'bg-accent-subtle text-accent')
            }
          >
            {data.icon}
          </span>
          {data.locked && <Lock size={13} />} {data.kind}{' '}
          {data.status && <span className="text-accent truncate">{t('flows.' + data.status)}</span>}
        </span>
        <strong className="truncate max-w-full text-[15px] mt-2">{data.title}</strong>
        <span className="truncate max-w-full text-[12px] mt-0.5 text-muted">{data.detail}</span>
      </button>
      {data.add && (
        <button
          className="cursor-pointer absolute top-3 right-3 rounded-lg border border-border bg-bg p-1 hover:border-accent hover:text-accent"
          onClick={data.add}
          title={t('flows.branchAfter', { name: data.title })}
          aria-label={t('flows.branchAfter', { name: data.title })}
        >
          <Plus size={15} />
        </button>
      )}
      <Handle
        id="out"
        type="source"
        position={Position.Right}
        isConnectable={index > 0}
        style={{ width: 14, height: 14, border: '2px solid var(--card)', background: 'var(--accent)' }}
      />
    </div>
  )
}
const nodeTypes = { block: Card, art: SketchNode }
type Props = {
  runTrigger: () => void
  duplicateStep: (id: number) => void
  removeStep: (id: number) => void
  blockData: (id: number) => unknown
  blocks: Block[]
  promote: (item?: SketchItem) => void
  canAdd: boolean
  graph: EventCanvas
  selected: number
  open: (id: number) => void
  hidden: boolean
  toggle: () => void
  add: (from: number, point?: Point) => void
  change: (graph: EventCanvas) => void
}

function Board({
  runTrigger,
  duplicateStep,
  removeStep,
  blockData,
  hidden,
  toggle,
  blocks,
  graph,
  selected,
  open,
  add,
  change,
  promote,
  canAdd,
}: Props) {
  const { t, i18n } = useTranslation()
  const { fitView, zoomIn, zoomOut, getNodes, getNodesBounds, screenToFlowPosition } = useReactFlow<
    FlowNode | ArtNode
  >()
  const { zoom } = useViewport()
  const root = useRef<HTMLDivElement>(null)
  const [exporting, rendering] = useState(false)
  const [exportError, report] = useState(false)
  const exportBoard = async () => {
    const viewport = root.current?.querySelector<HTMLElement>('.react-flow__viewport')
    if (!viewport) return
    rendering(true)
    report(false)
    try {
      const { toBlob } = await import('html-to-image')
      const bounds = getNodesBounds(getNodes())
      const scale = Math.min(2, 4096 / (Math.max(bounds.width, bounds.height) + 100))
      const width = Math.ceil((bounds.width + 100) * scale)
      const height = Math.ceil((bounds.height + 100) * scale)
      const blob = await toBlob(viewport, {
        width,
        height,
        pixelRatio: 1,
        skipFonts: true,
        backgroundColor: getComputedStyle(viewport.closest('.react-flow') ?? viewport).backgroundColor,
        style: {
          transformOrigin: 'top left',
          transform: 'scale(' + scale + ') translate(' + (50 - bounds.x) + 'px,' + (50 - bounds.y) + 'px)',
        },
        filter: (el) => !el.classList?.contains('react-flow__resize-control'),
      })
      if (!blob) throw new Error('empty_board_image')
      await saveBlob(blob, 'workflow.png')
    } catch {
      report(true)
    } finally {
      rendering(false)
    }
  }
  const [initialFit] = useState(() => blocks.length > 0 || Boolean(graph.items?.length))
  const [map, toggleMap] = useState(true)
  const [past, remember] = useState<EventCanvas[]>([])
  const [future, redo] = useState<EventCanvas[]>([])
  const [drag, move] = useState<EventCanvas>()
  const [all, selectAll] = useState(false)
  const positions = drag?.positions ?? graph.positions
  const fit = () => void fitView({ ...fitOptions, duration: 240 })
  useEffect(() => {
    selectAll(false)
    remember([])
    redo([])
    move(undefined)
    if (!blocks.length && !initialFit) return
    const timer = setTimeout(() => void fitView({ ...fitOptions, duration: 220 }), 90)
    return () => clearTimeout(timer)
  }, [blocks.length, fitView, initialFit])
  const commit = (next: EventCanvas) => {
    if (next === graph) return
    remember((values) => [...values.slice(-29), graph])
    redo([])
    change(next)
  }
  const blank = blocks.length === 0
  const sketch = useSketch({
    graph,
    commit,
    change,
    open: (id) => {
      selectAll(false)
      open(id)
    },
    promote,
    blank,
    selected,
    canAdd,
  })
  const clear = () => {
    selectAll(false)
    sketch.clear()
    open(-2)
  }
  const locked = (id: string) => graph.locked?.includes(id) ?? false
  const [copyStatus, notice] = useState('')
  useEffect(() => {
    if (!copyStatus) return
    const timer = setTimeout(() => notice(''), 2000)
    return () => clearTimeout(timer)
  }, [copyStatus])
  const ids = [...sketch.nodes.map((n) => n.id), ...blocks.map((_, i) => String(i))]
  const layers = [...(graph.layers || []), ...ids.filter((i) => !graph.layers?.includes(i))]
  const actions = (id: string): NodeActions | undefined => {
    if (!ids.includes(id)) return
    const index = Number(id)
    const item = sketch.nodes.find((n) => n.id === id)?.data.item
    const rest = layers.filter((key) => key !== id)
    const duplicate = item
      ? sketch.nodes.length < 300
        ? () => {
            sketch.add({
              ...item,
              id: crypto.randomUUID(),
              x: Math.min(99000, item.x + 38),
              y: Math.min(99000, item.y + 38),
              comments: [],
            })
          }
        : undefined
      : index >= 2 && blocks.length < 18
        ? () => duplicateStep(index)
        : undefined
    return {
      locked: locked(id),
      run: id === '0' ? runTrigger : undefined,
      copy: async () => {
        try {
          await navigator.clipboard.writeText(JSON.stringify(item ?? blockData(index), null, 2))
          notice('nodeCopied')
        } catch {
          notice('nodeCopyFailed')
        }
      },
      duplicate,
      front: () => commit({ ...graph, layers: [...rest, id] }),
      back: () => commit({ ...graph, layers: [id, ...rest] }),
      lock: () => {
        selectAll(false)
        if (!hidden) {
          if (item) sketch.choose(item)
          else open(index)
        }
        commit({
          ...graph,
          locked: locked(id) ? graph.locked?.filter((key) => key !== id) : [...(graph.locked || []), id],
        })
      },
      remove: item
        ? () => sketch.remove(item.id)
        : index >= 2 && blocks.length > 3
          ? () => removeStep(index)
          : undefined,
    }
  }
  const tidy = () => {
    if (!blank)
      commit({
        ...graph,
        positions: layout(graph.parents).positions.map((p, i) => (locked(String(i)) ? graph.positions[i] : p)),
      })
    else {
      const items = graph.items || []
      const columns = Math.ceil(Math.sqrt(items.length))
      const w = Math.max(...items.map((i) => i.width)) + 44
      const h = Math.max(...items.map((i) => i.height)) + 44
      commit({
        ...graph,
        items: items.map((it, i) =>
          locked('art-' + it.id)
            ? it
            : { ...it, x: Math.min(99000, (i % columns) * w), y: Math.min(99000, Math.floor(i / columns) * h) },
        ),
      })
    }
    requestAnimationFrame(fit)
  }
  const groupDrag = (n: FlowNode | ArtNode, end: boolean) => {
    const start = n.type === 'art' ? n.data.item : graph.positions[Number(n.id)]
    const dx = n.position.x - start.x,
      dy = n.position.y - start.y
    const shift = (p: Point) => ({
      x: Math.max(-99000, Math.min(99000, p.x + dx)),
      y: Math.max(-99000, Math.min(99000, p.y + dy)),
    })
    const next = {
      ...graph,
      positions: blank ? graph.positions : graph.positions.map((p, i) => (locked(String(i)) ? p : shift(p))),
      items: graph.items?.map((item) => (locked('art-' + item.id) ? item : { ...item, ...shift(item) })),
    }
    move(end ? undefined : next)
    if (end) commit(next)
  }
  const reveal = (id: string) => {
    selectAll(false)
    requestAnimationFrame(() => void fitView({ nodes: [{ id }], maxZoom: 1.2, duration: 240, padding: 0.4 }))
  }
  const results = [
    ...blocks.map((b, i) => ({
      id: String(i),
      label: [b.kind, b.title, b.detail].join(' · '),
      select: () => {
        sketch.clear()
        if (!hidden) open(i)
        reveal(String(i))
      },
    })),
    ...sketch.nodes.map((n) => ({
      id: n.id,
      label: [t('flows.' + n.data.item.kind), n.data.item.text, ...n.data.item.comments].filter(Boolean).join(' · '),
      select: () => {
        sketch.clear()
        if (!hidden) sketch.choose(n.data.item)
        reveal(n.id)
      },
    })),
  ]
  const nodes: FlowNode[] = blocks.map((block, i) => ({
    id: String(i),
    type: 'block',
    dragHandle: '.cursor-grab',
    position: positions[i],
    width,
    height,
    selected: all || selected === i,
    draggable: !locked(String(i)),
    style: { pointerEvents: 'auto' },
    zIndex: layers.indexOf(String(i)),
    data: {
      ...block,
      locked: locked(String(i)),
      open: () => {
        selectAll(false)
        if (!hidden) open(i)
      },
      add: i > 0 && blocks.length < 18 ? () => add(i) : undefined,
    },
  }))
  const edges = (blank ? [] : [0, ...graph.parents]).map((parent, i) => ({
    id: parent + '-' + (i + 1),
    source: String(parent),
    target: String(i + 1),
    animated: blocks[i + 1]?.status === 'running',
    label: blocks[i + 1]?.branch,
    labelBgStyle: { fill: 'var(--card)' },
    labelStyle: { fill: 'var(--text)' },
    style: { stroke: selected === i + 1 || selected === parent ? 'var(--accent)' : 'var(--muted)', strokeWidth: 2 },
    markerEnd: {
      type: MarkerType.ArrowClosed,
      color: selected === i + 1 || selected === parent ? 'var(--accent)' : 'var(--muted)',
    },
  }))
  const joins = blocks.flatMap((block, i) =>
    (block.inputs || []).map((n) => ({
      id: 'join-' + n + '-' + i,
      source: String(n),
      target: String(i),
      style: { stroke: 'var(--accent)', strokeDasharray: '6 4', strokeWidth: 2 },
      markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--accent)' },
    })),
  )
  const action = (key: string, icon: ReactNode, fn: () => void, disabled = false) => (
    <button
      className={control}
      aria-label={t('flows.' + key)}
      title={t('flows.' + key)}
      onClick={fn}
      disabled={disabled}
    >
      {icon}
    </button>
  )
  return (
    <FlowBoardMenu
      actions={actions}
      selectedId={
        all ? undefined : (sketch.nodes.find((n) => n.selected)?.id ?? (selected >= 0 ? String(selected) : undefined))
      }
      hidden={hidden}
      toggle={() => {
        clear()
        toggle()
      }}
      canAdd={canAdd}
      fit={fit}
      tidy={tidy}
      results={results}
      escape={() => {
        if (hidden) toggle()
        if (all) clear()
      }}
      selectAll={() => {
        clear()
        selectAll(true)
      }}
      add={(x, y) => {
        const parent = selected >= 1 ? selected : blocks.length - 1
        clear()
        if (hidden) toggle()
        if (blank) promote()
        else add(parent, screenToFlowPosition({ x, y }))
      }}
    >
      <ReactFlow<FlowNode | ArtNode>
        ref={root}
        nodes={[
          ...sketch.nodes.map((n, i) => {
            const item = drag?.items?.[i]
            return {
              ...n,
              selected: all || n.selected,
              draggable: n.draggable && !locked(n.id),
              zIndex: layers.indexOf(n.id),
              position: item ? { x: item.x, y: item.y } : n.position,
              data: {
                ...n.data,
                locked: locked(n.id),
                choose: () => {
                  selectAll(false)
                  if (!hidden) n.data.choose()
                },
              },
            }
          }),
          ...nodes,
        ]}
        edges={[...edges, ...joins]}
        nodeTypes={nodeTypes}
        fitView={initialFit}
        fitViewOptions={fitOptions}
        minZoom={0.12}
        maxZoom={2.5}
        nodeExtent={[
          [-99000, -99000],
          [99000, 99000],
        ]}
        elevateNodesOnSelect={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        deleteKeyCode={null}
        onPaneClick={clear}
        onConnect={({ source, target }) => commit(connect(graph, Number(source), Number(target)))}
        isValidConnection={({ source, target }) => connect(graph, Number(source), Number(target)) !== graph}
        onNodeDrag={(_, n) =>
          all
            ? groupDrag(n, false)
            : n.type === 'art'
              ? sketch.drag({ ...n.data.item, ...n.position }, false)
              : move({ ...graph, positions: graph.positions.map((p, i) => (String(i) === n.id ? n.position : p)) })
        }
        onNodeDragStop={(_, n) => {
          if (all) return groupDrag(n, true)
          if (n.type === 'art') {
            sketch.drag({ ...n.data.item, ...n.position }, true)
            return
          }
          move(undefined)
          commit({ ...graph, positions: graph.positions.map((p, i) => (String(i) === n.id ? n.position : p)) })
        }}
        style={{ background: 'var(--bg)' }}
      >
        {copyStatus && (
          <Panel position="top-center" className={toolbar}>
            <span className="text-sm px-2" role="status">
              {t('flows.' + copyStatus)}
            </span>
          </Panel>
        )}
        {!hidden && sketch.tools}
        <ViewportPortal>{sketch.preview}</ViewportPortal>
        <Background gap={22} size={1.2} color="var(--border-strong)" />
        {!hidden && (
          <>
            {exportError && (
              <Panel position="top-center" className={toolbar}>
                <ErrorNotice message={t('flows.exportError')} />
              </Panel>
            )}
            <Panel position="top-left" className={toolbar}>
              {action(
                'exportBoard',
                <Download size={16} />,
                () => void exportBoard(),
                exporting || (!blocks.length && !sketch.nodes.length),
              )}
              {action(
                'undo',
                <Undo2 size={16} />,
                () => {
                  change(past[past.length - 1])
                  remember(past.slice(0, -1))
                  redo([...future, graph])
                },
                !past.length,
              )}
              {action(
                'redo',
                <Redo2 size={16} />,
                () => {
                  change(future[future.length - 1])
                  redo(future.slice(0, -1))
                  remember([...past, graph])
                },
                !future.length,
              )}
              {!blank && action('tidy', <LayoutGrid size={16} />, tidy)}
            </Panel>
            <Panel position="top-right">
              <button
                disabled={blocks.length >= 18 || !canAdd}
                className="inline-flex items-center gap-2 py-2 px-3 rounded-xl bg-card shadow-sm border border-border hover:text-accent disabled:opacity-40"
                onClick={() => (blank ? promote() : add(selected >= 1 ? selected : blocks.length - 1))}
              >
                <Plus size={16} />
                {t(blank ? 'flows.implement' : 'flows.addBot')}
              </button>
            </Panel>
            <Panel position="bottom-left" className={toolbar}>
              {action('zoomOut', <Minus size={16} />, () => void zoomOut())}
              <span className="w-12 text-center text-xs tabular-nums">
                {zoom.toLocaleString(i18n.language, { style: 'percent' })}
              </span>
              {action('zoomIn', <Plus size={16} />, () => void zoomIn())}
              {action('fit', <Maximize size={16} />, fit)}
              {action('map', <MapIcon size={16} />, () => toggleMap(!map))}
            </Panel>
            {map && (
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                className="hidden md:block shadow-sm border border-border rounded-xl overflow-hidden"
                style={{ width: 142, height: 86, background: 'var(--card)', bottom: 15 }}
                nodeColor="var(--accent)"
                maskColor="var(--accent-subtle)"
              />
            )}
          </>
        )}
      </ReactFlow>
    </FlowBoardMenu>
  )
}

export default function EventBoard(props: Props) {
  return (
    <ReactFlowProvider>
      <Board {...props} />
    </ReactFlowProvider>
  )
}
